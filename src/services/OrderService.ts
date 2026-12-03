import { dbFunctions as f } from '../config/firebase';
import { Order, OrderFilters, OrderSummary, OrderStatus } from '../types/Order';
import { loggingService } from './LoggingService';
// import { DeliveryService } from './DeliveryService';
import { NotificationService } from './NotificationService';
import { GrowthService } from './GrowthService';

const COURIER_RELEASE_LEAD_MINUTES = 30;

export class OrderService {
  private readonly collectionName = 'orders';
  private readonly pageSize = 10;

  private static instance: OrderService;

  private constructor() {
    // Inicialização do serviço
    loggingService.info('OrderService inicializado');
  }

  private isOrderReleasedForCourier(
    order: Pick<Order, 'isScheduledOrder' | 'scheduledDelivery'>,
    now: Date = new Date()
  ): boolean {
    if (!order.isScheduledOrder) return true;

    const schedule = order.scheduledDelivery;
    if (!schedule?.date) return false;

    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(schedule.date);
    if (!dateMatch) return false;

    const rawTime =
      schedule.type === 'scheduled'
        ? schedule.timeSlot?.split(' - ')[0]?.trim()
        : schedule.type === 'custom'
          ? schedule.customTime?.trim()
          : undefined;

    if (!rawTime || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(rawTime)) return false;

    const [hours, minutes] = rawTime.split(':').map(Number);
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const scheduledStart = new Date(year, month - 1, day);

    if (
      Number.isNaN(scheduledStart.getTime()) ||
      scheduledStart.getFullYear() !== year ||
      scheduledStart.getMonth() !== month - 1 ||
      scheduledStart.getDate() !== day
    ) {
      return false;
    }

    scheduledStart.setHours(hours, minutes, 0, 0);
    const releaseAt = new Date(
      scheduledStart.getTime() - COURIER_RELEASE_LEAD_MINUTES * 60 * 1000
    );

    return now.getTime() >= releaseAt.getTime();
  }

  public static getInstance(): OrderService {
    if (!OrderService.instance) {
      OrderService.instance = new OrderService();
    }
    return OrderService.instance;
  }

  private assertValidId(id: string, name: string): boolean {
    const isValid = typeof id === 'string' && id.trim().length > 0;
    if (!isValid) {
      loggingService.warn('OrderService recebeu ID inválido', { name, value: id });
    }
    return isValid;
  }

  /**
   * Busca os pedidos de um usuário com paginação e filtros
   * @param userId ID do usuário
   * @param filters Filtros opcionais
   * @param lastOrder Último pedido para paginação
   * @returns Lista de pedidos
   */
  async getUserOrders(userId: string, _filters?: OrderFilters, lastOrder?: Order): Promise<Order[]> {
    try {
      if (!this.assertValidId(userId, 'userId')) {
        return [];
      }

      const ordersRef = f.collection(this.collectionName);
      let q = f.query(
        ordersRef,
        f.where('userId', '==', userId),
        f.orderBy('createdAt', 'desc'),
        f.limit(this.pageSize)
      );

      if (lastOrder) {
        q = f.query(q, f.startAfter(new Date(lastOrder.createdAt)));
      }

      const querySnapshot = await f.getDocs(q);
      return querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];
    } catch (error) {
      loggingService.error('Erro ao buscar pedidos do usuário', { error, userId });
      throw error;
    }
  }

  /**
   * Monitora os pedidos de um usuário em tempo real
   * @param userId ID do usuário
   * @param callback Função chamada sempre que os dados mudarem
   * @returns Função para cancelar o monitoramento
   */
  public subscribeToUserOrders(userId: string, callback: (orders: Order[]) => void): () => void {
    if (!this.assertValidId(userId, 'userId')) {
      loggingService.warn('subscribeToUserOrders evitou listener inválido', { userId });
      return () => {};
    }

    const ordersRef = f.collection(this.collectionName);
    const q = f.query(
      ordersRef,
      f.where('userId', '==', userId),
      f.orderBy('createdAt', 'desc')
    );

    return f.onSnapshot(q, (querySnapshot: any) => {
      const orders = querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];
      callback(orders);
    }, (error: any) => {
      loggingService.error('Erro ao monitorar pedidos do usuário', { error, userId });
    });
  }

  /**
   * Busca os pedidos de um entregador
   * @param driverId ID do entregador
   * @param filters Filtros opcionais
   * @param lastOrder Último pedido para paginação
   * @returns Lista de pedidos
   */
  async getOrdersByDeliveryDriver(
    driverId: string,
    _filters?: OrderFilters,
    lastOrder?: Order
  ): Promise<Order[]> {
    try {
      if (!this.assertValidId(driverId, 'driverId')) {
        return [];
      }

      const ordersRef = f.collection(this.collectionName);
      let q = f.query(
        ordersRef,
        f.where('deliveryDriver.id', '==', driverId),
        f.orderBy('createdAt', 'desc'),
        f.limit(this.pageSize)
      );

      if (lastOrder) {
        q = f.query(q, f.startAfter(new Date(lastOrder.createdAt)));
      }

      const querySnapshot = await f.getDocs(q);
      return querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];
    } catch (error) {
      loggingService.error('Erro ao buscar pedidos do entregador', { error, driverId });
      throw error;
    }
  }

  /**
   * Busca todos os pedidos financeiros vinculados ao entregador.
   * Leitura isolada para o resumo de ganhos: sem orderBy e sem limit remoto.
   * Compatibilidade R33_R8: consulta flat (deliveryDriverId) + nested (deliveryDriver.id),
   * com deduplicação determinística por document ID.
   */
  async getOrdersForDriverEarnings(driverId: string): Promise<Order[]> {
    try {
      if (!this.assertValidId(driverId, 'driverId')) {
        return [];
      }

      const ordersRef = f.collection(this.collectionName);
      const flatQuery = f.query(
        ordersRef,
        f.where('deliveryDriverId', '==', driverId)
      );
      const nestedQuery = f.query(
        ordersRef,
        f.where('deliveryDriver.id', '==', driverId)
      );

      const [flatSnapshot, nestedSnapshot] = await Promise.all([
        f.getDocs(flatQuery),
        f.getDocs(nestedQuery),
      ]);

      const byDocId = new Map<string, Order>();
      const ingest = (docs: any[]) => {
        for (const docSnapshot of docs) {
          if (byDocId.has(docSnapshot.id)) {
            continue;
          }
          byDocId.set(docSnapshot.id, {
            id: docSnapshot.id,
            ...docSnapshot.data(),
          } as Order);
        }
      };

      ingest(flatSnapshot.docs);
      ingest(nestedSnapshot.docs);

      return Array.from(byDocId.values());
    } catch (error) {
      loggingService.error('Erro ao buscar pedidos financeiros do entregador', { error, driverId });
      throw error;
    }
  }

  /**
   * Busca um pedido por ID
   * @param orderId ID do pedido
   * @returns O pedido ou null se não encontrado
   */
  async getOrderById(orderId: string): Promise<Order | null> {
    try {
      if (!this.assertValidId(orderId, 'orderId')) {
        return null;
      }

      const orderRef = f.doc(this.collectionName, orderId);
      const orderDoc = await f.getDoc(orderRef);

      if (!orderDoc.exists()) {
        return null;
      }

      return {
        id: orderDoc.id,
        ...orderDoc.data(),
      } as Order;
    } catch (error) {
      loggingService.error('Erro ao buscar pedido por ID', { error, orderId });
      throw error;
    }
  }

  /**
   * Cria um novo pedido
   * @param orderData Dados do pedido
   * @returns O pedido criado
   */
  async createOrder(orderData: Omit<Order, 'id' | 'createdAt' | 'updatedAt'>): Promise<Order> {
    try {
      // Criar pedido no Firestore
      const ordersRef = f.collection(this.collectionName);
      const createdAt = new Date();
      
      const newOrderData = {
        ...orderData,
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        status: orderData.status || 'pending'
      };
      
      const docRef = await f.addDoc(ordersRef, newOrderData);

      const createdOrder = {
        id: docRef.id,
        ...newOrderData,
      } as Order;

      // Enviar notificações usando o método genérico createNotification
      await NotificationService.getInstance().createNotification({
        userId: createdOrder.userId,
        type: 'order_status' as any,
        title: 'Pedido Recebido! 🍰',
        message: `Seu pedido #${createdOrder.id.substring(0, 6)} foi recebido com sucesso.`,
        priority: 'high',
        read: false
      });
      
      // Registrar no serviço de crescimento via loop de crescimento
      await GrowthService.getInstance().triggerGrowthLoop(createdOrder);

      return createdOrder;
    } catch (error) {
      loggingService.error('Erro ao criar pedido', { error });
      throw error;
    }
  }

  /**
   * Obtém o resumo de pedidos de um usuário
   * @param userId ID do usuário
   * @returns Resumo de pedidos
   */
  async getOrderSummary(userId: string): Promise<OrderSummary> {
    try {
      if (!this.assertValidId(userId, 'userId')) {
        return {
          total: 0,
          pending: 0,
          confirmed: 0,
          preparing: 0,
          ready: 0,
          delivering: 0,
          delivered: 0,
          cancelled: 0,
          scheduledOrders: 0,
        };
      }

      const ordersRef = f.collection(this.collectionName);
      const q = f.query(ordersRef, f.where('userId', '==', userId), f.orderBy('createdAt', 'desc'));
      const querySnapshot = await f.getDocs(q);
      
      const orders = querySnapshot.docs.map((docSnapshot: any) => docSnapshot.data()) as Order[];
      
      return {
        total: orders.length,
        pending: orders.filter(o => o.status === 'pending').length,
        confirmed: orders.filter(o => o.status === 'confirmed').length,
        preparing: orders.filter(o => o.status === 'preparing').length,
        ready: orders.filter(o => o.status === 'ready').length,
        delivering: orders.filter(o => o.status === 'delivering').length,
        delivered: orders.filter(o => o.status === 'delivered').length,
        cancelled: orders.filter(o => o.status === 'cancelled').length,
        scheduledOrders: orders.filter(o => o.isScheduledOrder).length
      };
    } catch (error) {
      loggingService.error('Erro ao obter resumo de pedidos', { error, userId });
      throw error;
    }
  }

  /**
   * Atualiza o status de um pedido
   * @param orderId ID do pedido
   * @param status Novo status
   * @returns O pedido atualizado
   */
  async updateOrderStatus(orderId: string, status: OrderStatus): Promise<Order> {
    try {
      if (!this.assertValidId(orderId, 'orderId')) {
        throw new Error('ID de pedido inválido');
      }
      const orderRef = f.doc(this.collectionName, orderId);
      const orderDoc = await f.getDoc(orderRef);

      if (!orderDoc.exists()) {
        throw new Error('Pedido não encontrado');
      }

      const orderData = orderDoc.data() as any;
      const fulfillmentAdvancingStatuses: OrderStatus[] = [
        'confirmed',
        'preparing',
        'ready',
        'delivering',
        'delivered',
      ];
      if (
        fulfillmentAdvancingStatuses.includes(status) &&
        orderData?.paymentStatus !== 'completed'
      ) {
        throw new Error('Pagamento não confirmado; não é possível avançar o fulfillment');
      }

      const updatedAt = new Date().toISOString();
      await f.updateDoc(orderRef, { status, updatedAt });

      const updatedOrder = {
        id: orderId,
        ...orderDoc.data(),
        status,
        updatedAt,
      } as Order;

      // Notificar mudança de status
      try {
        await NotificationService.getInstance().createNotification({
          userId: updatedOrder.userId,
          type: 'order_status' as any,
          title: 'Status do Pedido Atualizado',
          message: `Seu pedido agora está: ${status}`,
          priority: 'normal',
          read: false
        });
      } catch (notificationError: any) {
        try {
          loggingService.warn('Falha secundaria de notificacao apos atualizar status do pedido', {
            orderId,
            status,
            notificationError,
          });
        } catch {
          // Secondary diagnostic failure must not replace the committed result.
        }
      }
      
      // Se concluído, atualizar serviço de entrega
      if (status === 'delivered' || status === 'cancelled') {
        // Nota: O DeliveryService original não tinha completeDelivery, 
        // mas tinha updateDeliveryStatus. Como o ID da entrega pode ser diferente do ID do pedido,
        // aqui precisaríamos buscar a entrega vinculada ao pedido.
        loggingService.info('Status final do pedido atingido', { orderId, status });
      }

      return updatedOrder;
    } catch (error) {
      loggingService.error('Erro ao atualizar status do pedido', { error, orderId, status });
      throw error;
    }
  }

  /**
   * Aceita uma corrida de forma ATÔMICA usando runTransaction
   * Impede que dois entregadores aceitem o mesmo pedido simultaneamente.
   * @param orderId ID do pedido
   * @param driverData Dados do entregador
   * @returns O pedido atualizado se a transação for bem sucedida
   */
  async acceptOrderAtomic(orderId: string, driverData: any): Promise<Order> {
    try {
      if (!this.assertValidId(orderId, 'orderId')) {
        throw new Error('ID de pedido inválido');
      }

      // G06_R3: require Auth UID on driverData.userId — never fall back to cadastro auto-id.
      const validatedUserId =
        typeof driverData?.userId === 'string' ? driverData.userId.trim() : '';
      if (!validatedUserId) {
        throw new Error('DRIVER_USERID_REQUIRED');
      }

      // M299: resolve authoritative delivery_drivers doc id (never assume UID == driverDocId).
      const driverDocId =
        typeof driverData?.id === 'string' ? driverData.id.trim() : '';
      if (!driverDocId) {
        throw new Error('DRIVER_DOC_ID_REQUIRED');
      }

      const orderRef = f.doc(this.collectionName, orderId);
      const driverRef = f.doc('delivery_drivers', driverDocId);

      const result = await f.runTransaction(async (transaction: any) => {
        // Contended reads first: order + driver (serializes vs modality/ops-auth writes).
        const [orderDoc, driverDoc] = await Promise.all([
          transaction.get(orderRef),
          transaction.get(driverRef),
        ]);

        if (!orderDoc.exists()) {
          throw new Error('Pedido não encontrado.');
        }
        if (!driverDoc.exists()) {
          throw new Error('DRIVER_NOT_FOUND');
        }

        const data = orderDoc.data();
        const driver = driverDoc.data() || {};

        if (driver.userId !== validatedUserId) {
          throw new Error('DRIVER_OWNERSHIP_MISMATCH');
        }
        if (driver.status !== 'active') {
          throw new Error('DRIVER_NOT_ELIGIBLE');
        }

        const vehicleType =
          driver.vehicle && typeof driver.vehicle === 'object' ? driver.vehicle.type : null;
        if (vehicleType === 'electric_bicycle') {
          const marker = driver.electricBicycleOperationalAuthorization;
          if (!marker || typeof marker !== 'object') {
            throw new Error('DRIVER_ELECTRIC_UNAUTHORIZED');
          }
          if (marker.criteriaVersion !== 'CONTRAN_996_2023_COMMON_EBIKE_V1') {
            throw new Error('DRIVER_ELECTRIC_UNAUTHORIZED');
          }
          if (
            !marker.vehicleIdentity ||
            marker.vehicleIdentity.type !== 'electric_bicycle' ||
            marker.vehicleIdentity.brand !== driver.vehicle.brand ||
            marker.vehicleIdentity.model !== driver.vehicle.model ||
            marker.vehicleIdentity.year !== driver.vehicle.year ||
            marker.vehicleIdentity.color !== driver.vehicle.color
          ) {
            throw new Error('DRIVER_ELECTRIC_UNAUTHORIZED');
          }
          if (
            !driver.electricBicycleTechnicalDeclaration ||
            JSON.stringify(driver.electricBicycleTechnicalDeclaration) !==
              JSON.stringify(marker.boundTechnicalDeclaration)
          ) {
            throw new Error('DRIVER_ELECTRIC_UNAUTHORIZED');
          }
        }

        // VALIDAÇÃO DE CONCORRÊNCIA (AQUI É ONDE O SEGUNDO ENTREGADOR É BARRADO)
        if (data.deliveryDriver && data.deliveryDriver.id) {
          throw new Error('ORDER_ALREADY_ACCEPTED');
        }

        // Se o status não for mais 'ready' (pode ter sido cancelado, etc)
        if (data.status !== 'ready') {
          throw new Error('ORDER_NOT_AVAILABLE');
        }

        if (!this.isOrderReleasedForCourier(data)) {
          throw new Error('ORDER_NOT_AVAILABLE');
        }

        const updatedAt = new Date().toISOString();
        const updatePayload = {
          deliveryDriver: driverData,
          deliveryDriverId: validatedUserId,
          updatedAt
        };

        transaction.update(orderRef, updatePayload);

        return {
          id: orderId,
          ...data,
          ...updatePayload
        } as Order;
      });

      loggingService.info('[DELIVERY_TRANSACTION] Aceite atômico com sucesso', { orderId, driverId: driverData.id });
      return result;

    } catch (error: any) {
      if (error.message === 'ORDER_ALREADY_ACCEPTED') {
        loggingService.warn('[DELIVERY_TRANSACTION] Conflito evitado: Pedido já aceito por outro', { orderId });
        throw new Error('Esta entrega acabou de ser aceita por outro entregador 🛵');
      }
      if (error.message === 'ORDER_NOT_AVAILABLE') {
        loggingService.warn('[DELIVERY_TRANSACTION] Pedido não está mais disponível', { orderId });
        throw new Error('Esta entrega não está mais disponível para retirada.');
      }
      if (error.message === 'DRIVER_USERID_REQUIRED') {
        loggingService.warn('[DELIVERY_TRANSACTION] Aceite bloqueado: userId ausente', { orderId });
        throw new Error(
          'Identidade do entregador incompleta (userId). Não é possível aceitar a entrega.'
        );
      }
      if (
        error.message === 'DRIVER_DOC_ID_REQUIRED' ||
        error.message === 'DRIVER_NOT_FOUND' ||
        error.message === 'DRIVER_OWNERSHIP_MISMATCH' ||
        error.message === 'DRIVER_NOT_ELIGIBLE' ||
        error.message === 'DRIVER_ELECTRIC_UNAUTHORIZED'
      ) {
        loggingService.warn('[DELIVERY_TRANSACTION] Aceite bloqueado: elegibilidade do entregador', {
          orderId,
          code: error.message,
        });
        throw new Error('Entregador não elegível para aceitar esta entrega.');
      }
      
      loggingService.error('[DELIVERY_TRANSACTION] Falha na transação de aceite', { error, orderId });
      throw error;
    }
  }

  /**
   * Atualiza dados de um pedido
   * @param orderId ID do pedido
   * @param orderData Novos dados
   * @returns O pedido atualizado
   */
  async updateOrder(orderId: string, orderData: Partial<Order>): Promise<Order> {
    try {
      if (!this.assertValidId(orderId, 'orderId')) {
        throw new Error('ID de pedido inválido');
      }
      const orderRef = f.doc(this.collectionName, orderId);
      const orderDoc = await f.getDoc(orderRef);

      if (!orderDoc.exists()) {
        throw new Error('Pedido não encontrado');
      }

      const updatedAt = new Date().toISOString();
      await f.updateDoc(orderRef, { ...orderData, updatedAt });

      return {
        id: orderId,
        ...orderDoc.data(),
        ...orderData,
        updatedAt,
      } as Order;
    } catch (error) {
      loggingService.error('Erro ao atualizar pedido', { error, orderId });
      throw error;
    }
  }

  /**
   * Cancela um pedido
   * @param orderId ID do pedido
   * @param reason Motivo do cancelamento
   * @returns O pedido cancelado
   */
  async cancelOrder(orderId: string, reason?: string): Promise<Order> {
    try {
      if (!this.assertValidId(orderId, 'orderId')) {
        throw new Error('ID de pedido inválido');
      }
      const orderRef = f.doc(this.collectionName, orderId);
      const orderDoc = await f.getDoc(orderRef);

      if (!orderDoc.exists()) {
        throw new Error('Pedido não encontrado');
      }

      const updatedAt = new Date().toISOString();
      await f.updateDoc(orderRef, { 
        status: 'cancelled', 
        updatedAt,
        cancellationReason: reason 
      });

      const cancelledOrder = {
        id: orderId,
        ...orderDoc.data(),
        status: 'cancelled' as OrderStatus,
        updatedAt,
        cancellationReason: reason
      } as Order;

      await NotificationService.getInstance().createNotification({
        userId: cancelledOrder.userId,
        type: 'order_status' as any,
        title: 'Pedido Cancelado',
        message: `Seu pedido foi cancelado. Motivo: ${reason || 'Não informado'}`,
        priority: 'high',
        read: false
      });

      return cancelledOrder;
    } catch (error) {
      loggingService.error('Erro ao cancelar pedido', { error, orderId });
      throw error;
    }
  }

  /**
   * Monitora todos os pedidos (para administradores ou produtores)
   * @param callback Função chamada sempre que os dados mudarem
   * @returns Função para cancelar o monitoramento
   */
  public subscribeToAllOrders(callback: (orders: Order[]) => void): () => void {
    const ordersRef = f.collection(this.collectionName);
    const q = f.query(ordersRef, f.orderBy('createdAt', 'desc'));

    return f.onSnapshot(q, (querySnapshot: any) => {
      const orders = querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];
      callback(orders);
    }, (error: any) => {
      loggingService.error('Erro ao monitorar todos os pedidos', { error });
    });
  }

  /** Producer-scoped query; historical eee0cbd0. */
  async getProducerOrders(producerId: string): Promise<Order[]> {
    try {
      if (!this.assertValidId(producerId, 'producerId')) {
        return [];
      }

      const ordersRef = f.collection(this.collectionName);
      const q = f.query(ordersRef, f.where('producerId', '==', producerId));
      const querySnapshot = await f.getDocs(q);

      const orders = querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];

      const createdAtMs = (order: Order): number => {
        const value: any = order.createdAt;
        if (!value) return 0;
        if (typeof value?.toDate === 'function') {
          return value.toDate().getTime();
        }
        if (value instanceof Date) {
          return value.getTime();
        }
        const parsed = new Date(value).getTime();
        return Number.isNaN(parsed) ? 0 : parsed;
      };

      return orders.sort((a, b) => createdAtMs(b) - createdAtMs(a));
    } catch (error) {
      loggingService.error('Erro ao buscar pedidos do produtor', { error, producerId });
      throw error;
    }
  }

  /**
   * Obtém todos os pedidos uma única vez
   */
  async getOrders(): Promise<Order[]> {
    try {
      const ordersRef = f.collection(this.collectionName);
      const q = f.query(ordersRef, f.orderBy('createdAt', 'desc'));
      const querySnapshot = await f.getDocs(q);
      
      return querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];
    } catch (error) {
      loggingService.error('Erro ao buscar todos os pedidos', { error });
      throw error;
    }
  }

  /**
   * Obtém estatísticas gerais de pedidos
   * @returns Estatísticas de pedidos
   */
  async getOrderStats(): Promise<any> {
    try {
      const ordersRef = f.collection(this.collectionName);
      const querySnapshot = await f.getDocs(ordersRef);
      const orders = querySnapshot.docs.map((docSnapshot: any) => ({
        id: docSnapshot.id,
        ...docSnapshot.data(),
      })) as Order[];

      // Calcular estatísticas
      const today = new Date();
      const lastMonth = new Date();
      lastMonth.setMonth(today.getMonth() - 1);

      const completedOrders = orders.filter(o => o.status === 'delivered');
      const totalRevenue = completedOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
      
      const lastMonthOrders = completedOrders.filter(o => new Date(o.createdAt) >= lastMonth);
      const lastMonthRevenue = lastMonthOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);

      return {
        totalOrders: orders.length,
        completedOrders: completedOrders.length,
        totalRevenue,
        lastMonthRevenue,
        averageOrderValue: completedOrders.length > 0 ? totalRevenue / completedOrders.length : 0,
        growth: lastMonthRevenue > 0 ? ((totalRevenue - lastMonthRevenue) / lastMonthRevenue) * 100 : 0
      };
    } catch (error) {
      loggingService.error('Erro ao obter estatísticas de pedidos', { error });
      throw error;
    }
  }

  /**
   * Monitora estatísticas gerais de pedidos em tempo real
   * @param callback Função chamada sempre que os dados mudarem
   * @returns Função para cancelar o monitoramento
   */
  public subscribeToOrderStats(callback: (stats: any) => void): () => void {
    const ordersRef = f.collection(this.collectionName);
    const q = f.query(ordersRef, f.orderBy('createdAt', 'desc'));

    return f.onSnapshot(q, (querySnapshot: any) => {
      const orders = querySnapshot.docs.map((item: any) => {
        const data = item.data();
        // Converter timestamps do Firestore para strings ISO para compatibilidade com o tipo Order
        const createdAt = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt;
        const updatedAt = data.updatedAt?.toDate ? data.updatedAt.toDate().toISOString() : data.updatedAt;
        
        return {
          id: item.id,
          ...data,
          createdAt,
          updatedAt
        };
      }) as Order[];
      
      // Recalcular estatísticas detalhadas (BUILD 1127)
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      
      const completedOrders = orders.filter(o => o.status === 'delivered');
      const todayOrders = orders.filter(o => {
        const date = o.createdAt ? new Date(o.createdAt).getTime() : 0;
        return date >= startOfDay;
      });
      
      const todayRevenue = todayOrders
        .filter(o => o.status === 'delivered')
        .reduce((sum, o) => sum + (o.totalAmount || 0), 0);
      
      const totalRevenue = completedOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
      
      const statusCounts = {
        pending: orders.filter(o => o.status === 'pending').length,
        confirmed: orders.filter(o => o.status === 'confirmed').length,
        preparing: orders.filter(o => o.status === 'preparing').length,
        ready: orders.filter(o => o.status === 'ready').length,
        delivering: orders.filter(o => o.status === 'delivering').length,
        delivered: orders.filter(o => o.status === 'delivered').length,
        cancelled: orders.filter(o => o.status === 'cancelled').length,
      };

      const scheduledOrders = orders.filter(o => o.isScheduledOrder).length;
      
      callback({
        totalOrders: orders.length,
        completedOrders: completedOrders.length,
        totalRevenue,
        todayRevenue,
        averageOrderValue: completedOrders.length > 0 ? totalRevenue / completedOrders.length : 0,
        statusCounts,
        scheduledOrders,
      });
    }, (error: any) => {
      loggingService.error('Erro ao monitorar estatísticas de pedidos', { error: error.message });
    });
  }
}
