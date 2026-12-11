import { f, getAuth } from '../config/firebase';
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { Store } from '../types/Store';
import { loggingService } from './LoggingService';

type StoreGeoPayload = {
  address?: unknown;
  coordinates?: unknown;
  latitude?: unknown;
  longitude?: unknown;
};

export class StoreService {
  private readonly collectionName = 'stores';

  private getAuthUid(): string {
    const uid = getAuth().currentUser?.uid;
    if (!uid) {
      throw new Error('Usuário não autenticado no Firebase Auth');
    }
    return uid;
  }

  private hasLocationFields(data: StoreGeoPayload): boolean {
    return !!data && Object.keys(data).some(key =>
      ['address', 'coordinates', 'latitude', 'longitude'].some(field => key === field || key.startsWith(field + '.'))
    );
  }

  private async enrichStoreDataWithCoordinates<T extends StoreGeoPayload>(storeData: T) {
    if (Object.keys(storeData).some(key => key === 'id' || key.includes('.') || ['coordinates', 'latitude', 'longitude'].includes(key)) ||
        typeof storeData.address !== 'string') {
      throw new Error('Endereco comercial invalido');
    }
    // Explicit Brazilian commercial address: street, number, district, city, UF, CEP.
    const parts = storeData.address.trim().split(',').map(part => part.trim());
    const hasLetters = (value: string) => /[A-Za-z\u00C0-\u024F]/.test(value);
    if (parts.length !== 6 || !hasLetters(parts[0]) || !/^\d+\s*[A-Za-z]?$/.test(parts[1]) ||
        !hasLetters(parts[2]) || !hasLetters(parts[3]) ||
        !/^(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/i.test(parts[4]) ||
        !/^\d{5}-?\d{3}$/.test(parts[5])) {
      throw new Error('Informe rua, numero, bairro, cidade, UF e CEP');
    }
    const address = parts.join(', ');
    if (Platform.OS === 'android' && !(await Location.getForegroundPermissionsAsync()).granted) {
      throw new Error('Permissao de localizacao necessaria');
    }
    const results = await Location.geocodeAsync(address + ', Brasil');
    if (!Array.isArray(results) || results.length !== 1 || !results[0]) {
      throw new Error('Endereco sem resultado unico');
    }
    const { latitude, longitude } = results[0];
    if (typeof latitude !== 'number' || typeof longitude !== 'number' ||
        !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      throw new Error('Coordenadas invalidas');
    }
    return { ...storeData, address, coordinates: { latitude, longitude } };
  }

  async getStoreById(storeId: string): Promise<Store | null> {
    if (typeof storeId !== 'string' || !storeId || storeId.trim() !== storeId || storeId.includes('/') || storeId === 'default_store') {
      throw new Error('Identidade da loja invalida');
    }
    const snapshot = await f.getDoc(f.doc(this.collectionName, storeId));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    if (snapshot.id !== storeId || !data) throw new Error('Documento da loja invalido');
    const owner = data.producerId;
    if (typeof owner !== 'string' || !owner || owner.trim() !== owner || owner === 'default_producer' ||
        ['ownerId', 'userId'].some(key => data[key] !== undefined && data[key] !== owner)) {
      throw new Error('Identidade do proprietario invalida');
    }
    return { ...data, id: snapshot.id, producerId: owner } as Store;
  }

  async getStoreByProducerId(producerId: string): Promise<Store | null> {
    try {
      const uid = producerId || this.getAuthUid();
      const q = f.query(
        f.collection(this.collectionName),
        f.where('ownerId', '==', uid),
        f.limit(1)
      );
      
      const snapshot = await f.getDocs(q);
      if (!snapshot.empty) {
        const doc = snapshot.docs[0];
        return { id: doc.id, ...doc.data() } as Store;
      }

      // Fallback para producerId se ownerId não retornar nada
      const q2 = f.query(
        f.collection(this.collectionName),
        f.where('producerId', '==', uid),
        f.limit(1)
      );
      const snapshot2 = await f.getDocs(q2);
      if (!snapshot2.empty) {
        const doc = snapshot2.docs[0];
        return { id: doc.id, ...doc.data() } as Store;
      }

      return null;
    } catch (error) {
      loggingService.error('Erro ao buscar loja', { producerId, error });
      return null;
    }
  }

  async updateStore(storeId: string, storeData: Partial<Store>): Promise<void> {
    const geoData = storeData as Partial<Store> & StoreGeoPayload;
    const writesLocation = this.hasLocationFields(geoData);
    try {
      const uid = this.getAuthUid();
      const storeRef = f.doc(this.collectionName, storeId);
      if (writesLocation) {
        if (uid === 'default_producer' || (storeData.producerId !== undefined && storeData.producerId !== uid)) {
          throw new Error('Identidade do proprietario invalida');
        }
        const existing = await this.getStoreById(storeId);
        if (!existing || existing.producerId !== uid || this.getAuthUid() !== uid) {
          throw new Error('Loja nao pertence ao produtor');
        }
        // Lazy SDK access, using the exact database of the existing adapter's document reference.
        const { DocumentReference, runTransaction } = require('firebase/firestore') as typeof import('@firebase/firestore');
        if (!(storeRef instanceof DocumentReference)) {
          throw new Error('Referencia Firestore incompativel');
        }
        const withCoordinates = await this.enrichStoreDataWithCoordinates(geoData);
        if (this.getAuthUid() !== uid) throw new Error('Sessao alterada');
        await runTransaction(storeRef.firestore, async transaction => {
          if (this.getAuthUid() !== uid) throw new Error('Sessao alterada');
          const snapshot = await transaction.get(storeRef);
          const data = snapshot.data();
          if (!snapshot.exists() || snapshot.id !== storeId || !data || data.producerId !== uid ||
              ['ownerId', 'userId'].some(key => data[key] !== undefined && data[key] !== uid) ||
              data.address !== (existing as Store & StoreGeoPayload).address) {
            throw new Error('Loja ou endereco alterado durante a operacao');
          }
          if (this.getAuthUid() !== uid) throw new Error('Sessao alterada');
          transaction.update(storeRef, {
            ...withCoordinates,
            // Keep legacy top-level coordinates consistent when the old document uses them.
            ...(data.latitude !== undefined || data.longitude !== undefined ? withCoordinates.coordinates : {}),
            ownerId: uid,
            userId: uid,
            producerId: uid,
            active: true,
            updatedAt: new Date().toISOString()
          });
        });
        return;
      }
      
      // ETAPA 3 — PADRONIZAÇÃO STORES NO UPDATE (BUILD 1161)
      const updatedData = {
        ...storeData,
        ownerId: uid,
        userId: uid,
        producerId: uid,
        active: true,
        updatedAt: new Date().toISOString()
      };

      await f.updateDoc(storeRef, updatedData);
      loggingService.info('Loja atualizada com sucesso', { storeId, ownerId: uid });
    } catch (error) {
      if (writesLocation) throw new Error('Nao foi possivel confirmar a localizacao comercial. Verifique endereco, permissao e titularidade da loja.');
      loggingService.error('Erro ao atualizar loja', { storeId, error });
      throw error;
    }
  }

  async createStore(storeData: Omit<Store, 'id'>): Promise<string> {
    const geoData = storeData as Omit<Store, 'id'> & StoreGeoPayload;
    const writesLocation = this.hasLocationFields(geoData);
    try {
      const uid = this.getAuthUid();
      if (writesLocation && (uid === 'default_producer' || storeData.producerId !== uid)) {
        throw new Error('Identidade do proprietario invalida');
      }
      const withCoordinates = writesLocation ? await this.enrichStoreDataWithCoordinates(geoData) : storeData;
      if (writesLocation && this.getAuthUid() !== uid) throw new Error('Sessao alterada');
      // ETAPA 3 — PADRONIZAÇÃO STORES NA CRIAÇÃO (BUILD 1161)
      const normalizedData = {
        ...withCoordinates,
        ownerId: uid,
        userId: uid,
        producerId: uid,
        active: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      const docRef = await f.addDoc(f.collection(this.collectionName), normalizedData);
      if (!writesLocation) loggingService.info('Nova loja criada', { storeId: docRef.id, ownerId: uid });
      return docRef.id;
    } catch (error) {
      if (writesLocation) throw new Error('Nao foi possivel confirmar a localizacao comercial. Verifique endereco, permissao e titularidade da loja.');
      loggingService.error('Erro ao criar loja', { error });
      throw error;
    }
  }

  // Método para obter uma loja "padrão" se não houver producerId (para compatibilidade com itens antigos)
  async getDefaultStore(): Promise<Store | null> {
    try {
      const q = f.query(f.collection(this.collectionName), f.limit(1));
      const snapshot = await f.getDocs(q);
      if (!snapshot.empty) {
        const firstDoc = snapshot.docs[0];
        return { id: firstDoc.id, ...firstDoc.data() } as Store;
      }
      
      return {
        id: 'default_store',
        producerId: 'default_producer',
        name: 'Açucaradas Encomendas',
        isOpen: true,
        leadTime: 60,
        cutoffTime: '18:00',
        businessHours: {
          0: { open: '08:00', close: '12:00', isClosed: false },
          1: { open: '08:00', close: '18:00', isClosed: false },
          2: { open: '08:00', close: '18:00', isClosed: false },
          3: { open: '08:00', close: '18:00', isClosed: false },
          4: { open: '08:00', close: '18:00', isClosed: false },
          5: { open: '08:00', close: '18:00', isClosed: false },
          6: { open: '08:00', close: '14:00', isClosed: false },
        }
      };
    } catch (error) {
      loggingService.error('Erro ao buscar loja padrão', { error });
      return null;
    }
  }
}
