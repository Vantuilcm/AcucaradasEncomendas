/**
 * 🛡️ RellBuild Explainable Guard: Sistema de Explicabilidade e Transparência
 * Traduz logs técnicos em justificativas legíveis para humanos.
 */

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

if (!admin.apps.length) {
  admin.initializeApp();
}

function getStripeSecret() {
  // 1. Secret Manager binding (firebase-functions v7 / runWith secrets)
  let secretKey = process.env.STRIPE_SECRET_KEY || null;

  // 2. Fallback legado — functions.config() removido em firebase-functions v7
  if (!secretKey) {
    try {
      secretKey = functions.config().stripe?.secret;
    } catch (e) {
      // Ignora erro se functions.config() não estiver disponível
    }
  }

  // 3. Validação rígida de segurança
  if (!secretKey) {
    console.error('🚨 [STRIPE_ENV] ERRO CRÍTICO: STRIPE_SECRET_KEY não configurada no ambiente.');
    throw new functions.https.HttpsError(
      'internal',
      'Configuração financeira ausente. Contate o administrador.'
    );
  }

  return secretKey;
}

function getWebhookSecret() {
  // 1. Secret Manager binding (firebase-functions v7 / runWith secrets)
  let webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || null;

  // 2. Fallback legado — functions.config() removido em firebase-functions v7
  if (!webhookSecret) {
    try {
      webhookSecret = functions.config().stripe?.webhook_secret;
    } catch (e) {
      // Ignora erro se functions.config() não estiver disponível
    }
  }

  return webhookSecret;
}

const db = admin.firestore();

// ======================================================
// ⚙️ CONFIGURAÇÕES E GUARDRAILS
// ======================================================

const DEFAULT_CONFIG = {
  orderRateLimit: 5,
  loginRateLimit: 10,
  authRiskWeight: 20,
  orderSpamWeight: 25,
  minOrderLimit: 2,
  maxOrderLimit: 10,
  mode: 'auto',      // 'auto' | 'manual'
  isFrozen: false    // se true, impede qualquer alteração (auto ou manual)
};

async function getSystemConfig() {
  const configDoc = await db.collection('system_config').doc('current').get();
  return configDoc.exists ? configDoc.data() : DEFAULT_CONFIG;
}

// ======================================================
// 🔐 CONTROLE DE ACESSO
// ======================================================

async function validateAdmin(uid) {
  const userDoc = await db.collection('users').doc(uid).get();
  if (!userDoc.exists || userDoc.data().role !== 'admin') {
    throw new functions.https.HttpsError('permission-denied', 'Acesso exclusivo para administradores.');
  }
}

// ======================================================
// 🧠 MÓDULO DE EXPLICABILIDADE (NOVO)
// ======================================================

/**
 * Traduz motivos técnicos em linguagem amigável
 */
function translateReason(reason, points) {
  const mapping = {
    'DYNAMIC_RATE_LIMIT_EXCEEDED': `Pedidos rápidos demais (+${points})`,
    'EXCESSIVE_LOGIN_ATTEMPTS': `Tentativas de login excessivas (+${points})`,
    'API_ERROR_4XX_SPIKE': `Erros frequentes de navegação (+${points})`,
    'SUSPICIOUS_DEVICE_CHANGE': `Troca suspeita de dispositivo (+${points})`
  };
  return mapping[reason] || `${reason} (+${points})`;
}

/**
 * Gera uma explicação detalhada e legível sobre a decisão de risco
 */
async function generateDecisionExplanation(userId) {
  const logsSnap = await db.collection('security_logs')
    .where('uid', '==', userId)
    .orderBy('timestamp', 'desc')
    .limit(10)
    .get();

  if (logsSnap.empty) return null;

  const logs = logsSnap.docs.map(doc => doc.data());
  const latestLog = logs[0];
  
  const events = logs.map(l => ({
    label: translateReason(l.reason, l.points),
    timestamp: l.timestamp
  }));

  const timeline = logs.map(l => ({
    score: l.newScore,
    timestamp: l.timestamp
  })).reverse();

  const threshold = latestLog.newScore > 60 ? 60 : 30;
  const statusLabel = latestLog.newScore > 60 ? 'Bloqueado' : 'Suspeito';

  const explanation = {
    userId,
    currentScore: latestLog.newScore,
    status: statusLabel,
    finalReason: `Usuário atingiu nível ${statusLabel.toLowerCase()} (${latestLog.newScore} > ${threshold})`,
    events,
    timeline,
    generatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  // Persistência para auditoria
  await db.collection('decision_explanations').doc(userId).set(explanation);
  
  return explanation;
}

// ======================================================
// 🧠 MÓDULO DE APRENDIZADO
// ======================================================

async function evaluateAdjustmentEffectiveness(lastHistoryDoc) {
  const data = lastHistoryDoc.data();
  const startTime = data.timestamp.toDate();
  
  const usersSnap = await db.collection('users').get();
  let totalScore = 0;
  usersSnap.forEach(doc => totalScore += (doc.data().riskScore || 0));
  const currentAvgRisk = usersSnap.size > 0 ? totalScore / usersSnap.size : 0;
  const riskReduction = data.avgRiskScore - currentAvgRisk;

  const ordersSnap = await db.collection('orders').where('createdAt', '>=', startTime).get();
  const blocksSnap = await db.collection('security_logs').where('timestamp', '>=', startTime).where('reason', '==', 'DYNAMIC_RATE_LIMIT_EXCEEDED').get();
  
  const conversionRate = ordersSnap.size > 0 ? (ordersSnap.size / (ordersSnap.size + blocksSnap.size)) * 100 : 100;

  return {
    riskReduction,
    conversionRate,
    effectivenessScore: (riskReduction * 0.6) + (conversionRate * 0.4)
  };
}

// ======================================================
// 🚀 MOTOR DE AUTO-AJUSTE COM GOVERNANÇA
// ======================================================

exports.autoAdjustSystem = functions.pubsub.schedule('every 30 minutes').onRun(async (context) => {
  const config = await getSystemConfig();

  if (config.mode === 'manual' || config.isFrozen) {
    console.info(`ℹ️ [Governance-Guard] Auto-ajuste ignorado. Modo: ${config.mode}, Frozen: ${config.isFrozen}`);
    return { success: true, message: 'Skipped due to governance settings' };
  }

  const now = new Date();
  const currentHour = now.getHours();
  const currentDay = now.getDay();

  const usersSnap = await db.collection('users').get();
  let totalScore = 0;
  usersSnap.forEach(doc => totalScore += (doc.data().riskScore || 0));
  const avgRiskScore = usersSnap.size > 0 ? totalScore / usersSnap.size : 0;

  const lastHour = new Date(Date.now() - 60 * 60 * 1000);
  const recentLogs = await db.collection('security_logs').where('timestamp', '>=', lastHour).get();
  const attackVolume = recentLogs.size;

  const lastHistory = await db.collection('system_config_history').orderBy('timestamp', 'desc').limit(1).get();
  if (!lastHistory.empty) {
    const effectiveness = await evaluateAdjustmentEffectiveness(lastHistory.docs[0]);
    await lastHistory.docs[0].ref.update({ effectiveness });
  }

  const similarContexts = await db.collection('system_config_history')
    .where('hour', '==', currentHour)
    .orderBy('effectiveness.effectivenessScore', 'desc')
    .limit(3)
    .get();

  let newConfig = { ...config };
  let adjustments = [];
  let learningApplied = false;

  if (!similarContexts.empty) {
    const bestMatch = similarContexts.docs[0].data();
    if (bestMatch.effectiveness && bestMatch.effectiveness.effectivenessScore > 50) {
      newConfig = { ...bestMatch.newConfig };
      adjustments.push(`LEARNING_APPLIED: Reusing config from hour ${currentHour}`);
      learningApplied = true;
    }
  }

  if (!learningApplied) {
    if (avgRiskScore > 40 || attackVolume > 50) {
      if (newConfig.orderRateLimit > config.minOrderLimit) newConfig.orderRateLimit -= 1;
      newConfig.orderSpamWeight += 5;
      adjustments.push("HEURISTIC_HARDENING: Risk spike");
    } else if (avgRiskScore < 15 && attackVolume < 10) {
      if (newConfig.orderRateLimit < config.maxOrderLimit) newConfig.orderRateLimit += 1;
      newConfig.orderSpamWeight = Math.max(newConfig.orderSpamWeight - 2, DEFAULT_CONFIG.orderSpamWeight);
      adjustments.push("HEURISTIC_RELAX: Stable environment");
    }
  }

  if (adjustments.length > 0) {
    const batch = db.batch();
    batch.set(db.collection('system_config').doc('current'), {
      ...newConfig,
      lastAdjustedAt: admin.firestore.FieldValue.serverTimestamp(),
      lastAdjustments: adjustments
    });

    batch.set(db.collection('system_config_history').doc(), {
      oldConfig: config,
      newConfig: newConfig,
      adjustments,
      avgRiskScore,
      attackVolume,
      hour: currentHour,
      day: currentDay,
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    await batch.commit();
  }

  return { success: true, adjustments, learningApplied };
});

// ======================================================
// 🛠️ ADMIN OVERRIDES E AUDITORIA
// ======================================================

exports.updateSystemConfigAdmin = functions.https.onCall(async (data, context) => {
  await validateAdmin(context.auth.uid);

  const currentConfig = await getSystemConfig();
  
  if (data.orderRateLimit && (data.orderRateLimit < currentConfig.minOrderLimit || data.orderRateLimit > currentConfig.maxOrderLimit)) {
    throw new functions.https.HttpsError('invalid-argument', `Threshold fora dos limites seguros (${currentConfig.minOrderLimit}-${currentConfig.maxOrderLimit})`);
  }

  const newConfig = {
    ...currentConfig,
    ...data,
    lastManualIntervention: {
      adminUid: context.auth.uid,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      action: data.action || 'MANUAL_UPDATE'
    }
  };

  await db.collection('system_config').doc('current').set(newConfig);

  await db.collection('manual_audit_logs').add({
    adminUid: context.auth.uid,
    oldConfig: currentConfig,
    newConfig: newConfig,
    reason: data.reason || 'No reason provided',
    timestamp: admin.firestore.FieldValue.serverTimestamp()
  });

  return { success: true, newConfig };
});

// ======================================================
// 🔗 DASHBOARD EXECUTIVO COM EXPLICABILIDADE
// ======================================================

exports.getExecutiveDashboard = functions.https.onCall(async (data, context) => {
  await validateAdmin(context.auth.uid);

  const config = await getSystemConfig();
  const usersSnap = await db.collection('users').get();
  
  let securityStats = { active: 0, suspicious: 0, blocked: 0, totalScore: 0 };
  let problematicUsers = [];

  usersSnap.forEach(doc => {
    const d = doc.data();
    const status = d.status || 'active';
    securityStats[status]++;
    securityStats.totalScore += (d.riskScore || 0);

    if (status !== 'active') {
      problematicUsers.push({
        uid: doc.id,
        score: d.riskScore,
        status: status
      });
    }
  });

  return {
    governance: {
      mode: config.mode,
      isFrozen: config.isFrozen,
      lastIntervention: config.lastManualIntervention || null
    },
    security: {
      users: securityStats,
      avgScore: (securityStats.totalScore / usersSnap.size).toFixed(2),
      problematicUsers: problematicUsers.sort((a, b) => b.score - a.score).slice(0, 5)
    },
    config: {
      orderRateLimit: config.orderRateLimit,
      orderSpamWeight: config.orderSpamWeight
    }
  };
});

/**
 * Endpoint para obter a explicação de uma decisão específica
 */
exports.getDecisionExplanation = functions.https.onCall(async (data, context) => {
  await validateAdmin(context.auth.uid);
  if (!data.userId) throw new functions.https.HttpsError('invalid-argument', 'userId é obrigatório');

  const explanation = await db.collection('decision_explanations').doc(data.userId).get();
  if (explanation.exists) return explanation.data();

  // Se não existir, tenta gerar agora
  return generateDecisionExplanation(data.userId);
});

// ======================================================
// 💳 PAGAMENTOS E STRIPE CONNECT (Fase 1/2)
// ======================================================

/**
 * Cria ou recupera um Customer no Stripe
 */
exports.createStripeCustomer = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Requer autenticação.');
  
  const stripe = require('stripe')(getStripeSecret());
  const { email, name } = data;
  const uid = context.auth.uid;

  if (!email || !name) {
    throw new functions.https.HttpsError('invalid-argument', 'Email e Nome são obrigatórios.');
  }

  try {
    const userRef = db.collection('users').doc(uid);
    const userDoc = await userRef.get();
    
    if (userDoc.exists && userDoc.data().stripeCustomerId) {
      return { customerId: userDoc.data().stripeCustomerId };
    }

    const customer = await stripe.customers.create({
      email,
      name,
      metadata: { uid }
    });

    await userRef.set({ stripeCustomerId: customer.id }, { merge: true });

    return { customerId: customer.id };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao criar Customer:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
  });

/**
 * Cria um SetupIntent para salvar cartão do cliente
 */
exports.createSetupIntent = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Requer autenticação.');
  
  const stripe = require('stripe')(getStripeSecret());
  const { customerId } = data;

  if (!customerId) throw new functions.https.HttpsError('invalid-argument', 'CustomerId é obrigatório.');

  try {
    const setupIntent = await stripe.setupIntents.create({
      customer: customerId,
      payment_method_types: ['card'],
    });

    return { clientSecret: setupIntent.client_secret };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao criar SetupIntent:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
  });

/**
 * Normaliza paymentMethod do client para whitelist interna (card | pix).
 */
function normalizeCreatePaymentIntentMethod(paymentMethod) {
  if (paymentMethod == null || paymentMethod === '') {
    return 'card';
  }

  const normalized = String(paymentMethod).trim().toLowerCase();

  if (normalized === 'card' || normalized === 'creditcard' || normalized === 'credit_card') {
    return 'card';
  }

  if (normalized === 'pix') {
    return 'pix';
  }

  throw new functions.https.HttpsError(
    'invalid-argument',
    'paymentMethod inválido. Valores aceitos: card, creditCard ou pix.'
  );
}

/**
 * Cria um PaymentIntent com suporte a transfer_group para split futuro
 * STRIPE_SECRET_KEY injetada via Secret Manager (mesmo padrão Connect/onboarding).
 */
exports.createPaymentIntent = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Requer autenticação.');

  const stripe = require('stripe')(getStripeSecret());
  const { amount, currency = 'brl', orderId, customerId, paymentMethod } = data;

  if (typeof orderId !== 'string' || !orderId.trim()) {
    throw new functions.https.HttpsError('invalid-argument', 'OrderId é obrigatório.');
  }
  const resolvedOrderId = orderId.trim();
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new functions.https.HttpsError('invalid-argument', 'Amount (inteiro em centavos maior que 0) é obrigatório.');
  }
  if (typeof currency !== 'string' || currency.toLowerCase() !== 'brl') {
    throw new functions.https.HttpsError('invalid-argument', 'Apenas a moeda BRL é suportada para transações.');
  }

  const resolvedPaymentMethod = normalizeCreatePaymentIntentMethod(paymentMethod);

  try {
    const idempotencyKey = `pi_${resolvedOrderId}`;
    const uid = context.auth.uid;

    const toExactCents = (value, allowZero) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new functions.https.HttpsError('failed-precondition', 'Valor monetário do pedido inválido.');
      }
      const raw = String(value);
      if (/e/i.test(raw) || !/^\d+(\.\d{1,2})?$/.test(raw)) {
        throw new functions.https.HttpsError('failed-precondition', 'Valor monetário do pedido inválido.');
      }
      const [whole, fraction = ''] = raw.split('.');
      const cents = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
      if (!Number.isSafeInteger(cents) || cents < 0 || (!allowZero && cents === 0)) {
        throw new functions.https.HttpsError('failed-precondition', 'Valor monetário do pedido inválido.');
      }
      return cents;
    };

    const orderSnap = await db.collection('orders').doc(resolvedOrderId).get();
    if (!orderSnap.exists) throw new functions.https.HttpsError('not-found', 'Pedido não encontrado.');
    const orderData = orderSnap.data() || {};
    if (typeof orderData.userId !== 'string' || !orderData.userId || orderData.userId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Pedido não pertence ao usuário autenticado.');
    }
    const allowedStatus = resolvedPaymentMethod === 'pix' ? 'pending_payment' : 'pending';
    if (orderData.status !== allowedStatus) {
      throw new functions.https.HttpsError('failed-precondition', 'Pedido em estado inválido para pagamento.');
    }
    const paymentStatus = orderData.paymentStatus;
    if (paymentStatus != null && paymentStatus !== 'pending') {
      throw new functions.https.HttpsError('failed-precondition', 'Pedido em estado inválido para pagamento.');
    }
    if (resolvedPaymentMethod === 'pix' && paymentStatus !== 'pending') {
      throw new functions.https.HttpsError('failed-precondition', 'Pedido em estado inválido para pagamento.');
    }
    for (const field of ['paymentIntentId', 'stripePaymentIntentId', 'clientSecret', 'producerTransferId', 'courierTransferId']) {
      if (orderData[field] != null && orderData[field] !== '') {
        throw new functions.https.HttpsError('failed-precondition', 'Pedido já possui referência financeira.');
      }
    }
    if (typeof orderData.producerId !== 'string' || !orderData.producerId) {
      throw new functions.https.HttpsError('failed-precondition', 'Produtor do pedido inválido.');
    }
    const producerSnap = await db.collection('users').doc(orderData.producerId).get();
    if (!producerSnap.exists) {
      throw new functions.https.HttpsError('failed-precondition', 'Produtor do pedido inválido.');
    }
    const producerStripeAccountId = producerSnap.data()?.stripeAccountId;
    if (typeof producerStripeAccountId !== 'string' || !producerStripeAccountId.startsWith('acct_')) {
      throw new functions.https.HttpsError('failed-precondition', 'Conta Connect do produtor inválida.');
    }
    const subtotalCents = toExactCents(orderData.subtotalProducts, false);
    const deliveryFeeCents = toExactCents(orderData.deliveryFee, true);
    const totalAmountCents = toExactCents(orderData.totalAmount, false);
    if (!Number.isSafeInteger(subtotalCents + deliveryFeeCents) || subtotalCents + deliveryFeeCents !== totalAmountCents) {
      throw new functions.https.HttpsError('failed-precondition', 'Totais do pedido inconsistentes.');
    }
    if (amount !== totalAmountCents) {
      throw new functions.https.HttpsError('invalid-argument', 'Amount diverge do total do pedido.');
    }

    let stripeCustomerId = customerId || null;
    if (!stripeCustomerId) {
      const userDoc = await db.collection('users').doc(uid).get();
      if (userDoc.exists && userDoc.data().stripeCustomerId) {
        stripeCustomerId = userDoc.data().stripeCustomerId;
      }
    }

    const paymentIntentParams = {
      amount: totalAmountCents,
      currency: 'brl',
      transfer_group: resolvedOrderId, // Vincula o pagamento ao pedido para o split (Fase 2)
      metadata: {
        orderId: resolvedOrderId,
        userId: uid,
        app: 'acucaradas-encomendas',
        paymentMethod: resolvedPaymentMethod,
      },
    };

    if (resolvedPaymentMethod === 'pix') {
      paymentIntentParams.payment_method_types = ['pix'];
    }

    let ephemeralKeySecret = null;
    if (stripeCustomerId) {
      paymentIntentParams.customer = stripeCustomerId;
      const ephemeralKey = await stripe.ephemeralKeys.create(
        { customer: stripeCustomerId },
        { apiVersion: '2024-06-20' }
      );
      ephemeralKeySecret = ephemeralKey.secret;
    }

    const paymentIntent = await stripe.paymentIntents.create(
      paymentIntentParams,
      {
        idempotencyKey,
      }
    );

    const response = {
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
    };

    if (stripeCustomerId && ephemeralKeySecret) {
      response.customer = stripeCustomerId;
      response.ephemeralKey = ephemeralKeySecret;
    }

    return response;
  } catch (error) {
    if (error instanceof functions.https.HttpsError) {
      throw error;
    }
    console.error('❌ [Stripe] Erro ao criar PaymentIntent:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
  });

/**
 * Estados operacionais em que o pedido já foi pago ou avançou no fluxo.
 */
const ADVANCED_ORDER_STATUSES = ['confirmed', 'preparing', 'ready', 'delivering', 'delivered', 'paid', 'completed'];

function isOrderPaymentSettled(orderData) {
  return (
    orderData.paymentStatus === 'completed' ||
    ADVANCED_ORDER_STATUSES.includes(orderData.status)
  );
}

function isOrderPaymentTerminalFailure(orderData) {
  return (
    orderData.paymentStatus === 'failed' ||
    orderData.paymentStatus === 'expired' ||
    orderData.status === 'cancelled' ||
    orderData.status === 'payment_failed'
  );
}

function extractPaymentMethodType(paymentIntent) {
  const fromMetadata = paymentIntent.metadata?.paymentMethod;
  if (fromMetadata === 'pix') return 'pix';
  if (fromMetadata === 'card') return 'credit_card';

  const types = paymentIntent.payment_method_types;
  if (Array.isArray(types) && types.length > 0) {
    if (types[0] === 'pix') return 'pix';
    if (types[0] === 'card') return 'credit_card';
  }

  return null;
}

/**
 * Stripe Webhook: Ouve eventos assíncronos de pagamento
 * IMPORTANTE: É onRequest (HTTP puro), não onCall.
 * STRIPE_SECRET_KEY e STRIPE_WEBHOOK_SECRET injetadas via Secret Manager.
 */
exports.stripeWebhook = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] })
  .https.onRequest(async (req, res) => {
  const stripe = require('stripe')(getStripeSecret());
  const endpointSecret = getWebhookSecret();

  let event;

  if (endpointSecret) {
    const signature = req.headers['stripe-signature'];
    try {
      event = stripe.webhooks.constructEvent(req.rawBody, signature, endpointSecret);
    } catch (err) {
      console.error(`⚠️ [Stripe Webhook] Erro de assinatura: ${err.message}`);
      await db.collection('stripe_webhook_errors').add({
        error: err.message,
        type: 'signature_validation',
        timestamp: admin.firestore.FieldValue.serverTimestamp()
      });
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }
  } else {
    // Fail-closed (M033): sem webhook secret não processar evento sem assinatura.
    console.error('⚠️ [Stripe Webhook] STRIPE_WEBHOOK_SECRET ausente; rejeitando evento sem assinatura');
    await db.collection('stripe_webhook_errors').add({
      error: 'webhook_secret_missing',
      type: 'configuration',
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
    return res.status(500).send('Webhook Error: configuration');
  }

  try {
    const eventId = event.id;
    if (!eventId) {
      return res.status(400).send('Event ID missing');
    }

    const eventRef = db.collection('stripe_events').doc(eventId);
    const eventDoc = await eventRef.get();

    // Deduplicação: ignora se já processou
    if (eventDoc.exists) {
      console.log(`ℹ️ [Stripe Webhook] Evento ${eventId} já processado. Ignorando.`);
      return res.json({ received: true });
    }

    const paymentIntent = event.data.object;
    const orderId = paymentIntent.metadata?.orderId;

    if (!orderId) {
      console.warn('⚠️ [Stripe Webhook] PaymentIntent sem orderId no metadata.');
      await eventRef.set({
        processedAt: admin.firestore.FieldValue.serverTimestamp(),
        status: 'ignored',
        reason: 'missing_orderId'
      });
      return res.json({ received: true });
    }

    const orderRef = db.collection('orders').doc(orderId);

    // Executa a operação do webhook dentro de uma Transaction para garantir consistência
    await db.runTransaction(async (transaction) => {
      const orderDoc = await transaction.get(orderRef);
      
      if (!orderDoc.exists) {
        console.warn(`⚠️ [Stripe Webhook] Pedido ${orderId} não encontrado no Firestore.`);
        return; // Retorna silenciosamente da transação
      }

      const orderData = orderDoc.data();

      switch (event.type) {
        case 'payment_intent.succeeded':
          // Evita sobrescrever se já foi processado (legado: status paid; atual: status confirmed)
          const splitAlreadyDone =
            orderData.producerTransferId ||
            orderData.payoutStatus === 'paid';

          if (orderData.paymentStatus === 'completed' && splitAlreadyDone) {
            console.log(`ℹ️ [Stripe Webhook] Pedido ${orderId} já pago e split concluído. Ignorando.`);
            break;
          }

          console.log(`✅ [Stripe Webhook] Pagamento confirmado para o pedido ${orderId}. Iniciando Split de Pagamento...`);
          
          let payoutStatus = 'pending';
          const updates = {
            status: 'confirmed',
            paymentStatus: 'completed',
            paymentIntentId: paymentIntent.id,
            paidAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          };

          const paymentMethodType = extractPaymentMethodType(paymentIntent);
          if (paymentMethodType) {
            updates.paymentMethodType = paymentMethodType;
          }

          // 1. Extração de Valores e Identificadores do Pedido
          const { producerId, deliveryDriverId, courierId, subtotalProducts, deliveryFee, totalAmount } = orderData;
          const targetCourierId = deliveryDriverId || courierId; // Aceita ambas as nomenclaturas

          // 2. Validações para executar o Split (Apenas se houver valores válidos)
          if (producerId && subtotalProducts > 0) {
            try {
              // Buscar Conta Conectada do Produtor
              const producerDoc = await transaction.get(db.collection('users').doc(producerId));
              const producerStripeAccountId = producerDoc.data()?.stripeAccountId;

              // Buscar Conta Conectada do Entregador (Logística do Repasse)
              // OBS: Entregador não recebe agora! Ficará retido até 'delivered'.
              // Apenas sinalizamos no pedido que o dinheiro está reservado.

              // Validação de Integridade do Connect (Apenas Produtor neste momento)
              if (!producerStripeAccountId) {
                payoutStatus = 'missing_connected_account';
                console.warn(`⚠️ [Split] Produtor ${producerId} não possui stripeAccountId. Repasse manual necessário.`);
              } else {
                // Executar Transferências
                const netSubtotal = subtotalProducts; // O subtotal não inclui a taxa de entrega
                const producerPayoutAmount = Math.floor(netSubtotal * 0.90 * 100); // 90% em centavos
                const platformFeeAmount = Math.floor(netSubtotal * 0.10 * 100);    // 10% retido

                const chargeId = typeof paymentIntent.latest_charge === 'string'
                  ? paymentIntent.latest_charge
                  : paymentIntent.latest_charge?.id;

                if (!chargeId) {
                  throw new Error(`Charge ID indisponível para transfer BR do pedido ${orderId}`);
                }

                const transfersToExecute = [];

                // Repasse do Produtor (Imediato)
                transfersToExecute.push(
                  stripe.transfers.create({
                    amount: producerPayoutAmount,
                    currency: 'brl',
                    destination: producerStripeAccountId,
                    source_transaction: chargeId,
                    transfer_group: orderId,
                    metadata: { role: 'producer', orderId }
                  }, {
                    idempotencyKey: `payout_producer_${orderId}`
                  })
                );

                // Dispara o transfer do Produtor assincronamente mas aguarda
                const transferResults = await Promise.all(transfersToExecute);
                payoutStatus = 'paid';

                // Registrar rastreabilidade na order
                updates.platformFeeAmount = platformFeeAmount / 100;
                updates.producerPayoutAmount = producerPayoutAmount / 100;
                updates.producerTransferId = transferResults[0].id;
                
                // --- NOVA REGRA DO MARKETPLACE PARA ENTREGADORES ---
                // O dinheiro da entrega fica RETIDO. O repasse só ocorre no onOrderDelivered.
                if (deliveryFee > 0) {
                  updates.deliveryFeeHeld = true;
                  updates.courierPayoutStatus = 'pending_delivery';
                  updates.courierPayoutAmount = deliveryFee;
                }

                console.log(`✅ [Split] Produtor Pago! Plataforma: ${updates.platformFeeAmount} | Produtor: ${updates.producerPayoutAmount}. Taxa de entrega (${deliveryFee}) retida aguardando entrega.`);
              }
            } catch (splitError) {
              console.error(`❌ [Split] Erro crítico ao repassar fundos para o pedido ${orderId}:`, splitError);
              // Fail-closed (M031): abort transaction so order is not marked paid and
              // stripe_events is not finalized; top-level catch returns 5xx for Stripe retry.
              throw splitError;
            }
          } else {
             // Caso seja um pedido legado sem os campos novos
             payoutStatus = 'pending';
             console.info(`ℹ️ [Split] Pedido legado ${orderId} sem estrutura de split (subtotalProducts/producerId). Repasse manual.`);
          }

          updates.payoutStatus = payoutStatus;
          updates.payoutProcessedAt = admin.firestore.FieldValue.serverTimestamp();

          transaction.update(orderRef, updates);
          break;

        case 'payment_intent.payment_failed':
          if (isOrderPaymentSettled(orderData)) {
            console.log(`ℹ️ [Stripe Webhook] Pedido ${orderId} já pago/operacional (${orderData.status}). Ignorando falha tardia.`);
            break;
          }

          if (isOrderPaymentTerminalFailure(orderData)) {
            console.log(`ℹ️ [Stripe Webhook] Pedido ${orderId} já marcado como falha/cancelado. Ignorando.`);
            break;
          }

          console.error(`❌ [Stripe Webhook] Falha no pagamento do pedido ${orderId}`);
          const lastError = paymentIntent.last_payment_error?.message || 'Erro desconhecido';
          transaction.update(orderRef, {
            status: 'payment_failed',
            paymentStatus: 'failed',
            paymentIntentId: paymentIntent.id,
            paymentError: lastError,
            paymentFailedAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          break;

        case 'payment_intent.canceled':
          if (isOrderPaymentSettled(orderData)) {
            console.log(`ℹ️ [Stripe Webhook] Pedido ${orderId} já pago/operacional (${orderData.status}). Ignorando cancelamento tardio.`);
            break;
          }

          if (isOrderPaymentTerminalFailure(orderData)) {
            console.log(`ℹ️ [Stripe Webhook] Pedido ${orderId} já marcado como falha/cancelado. Ignorando cancelamento duplicado.`);
            break;
          }

          {
            const canceledMethodType = extractPaymentMethodType(paymentIntent);
            const isPixCancellation = canceledMethodType === 'pix';
            console.warn(`⚠️ [Stripe Webhook] PaymentIntent cancelado para pedido ${orderId} (${isPixCancellation ? 'PIX' : 'pagamento'})`);

            const cancelUpdates = {
              status: 'cancelled',
              paymentStatus: isPixCancellation ? 'expired' : 'failed',
              paymentIntentId: paymentIntent.id,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };

            if (isPixCancellation) {
              cancelUpdates.expiredAt = admin.firestore.FieldValue.serverTimestamp();
            } else {
              cancelUpdates.cancelledAt = admin.firestore.FieldValue.serverTimestamp();
            }

            const cancelReason = paymentIntent.cancellation_reason;
            if (cancelReason) {
              cancelUpdates.paymentError = cancelReason;
            }

            transaction.update(orderRef, cancelUpdates);
          }
          break;

        default:
          console.log(`Unhandled event type ${event.type}`);
      }

      // Marca o evento como processado dentro da mesma transação (Atomicidade Total)
      transaction.set(eventRef, {
        type: event.type,
        orderId: orderId,
        processedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    });

    res.json({ received: true });
  } catch (error) {
    console.error(`❌ [Stripe Webhook] Erro no processamento:`, error);
    await db.collection('stripe_webhook_errors').add({
      error: error.message,
      stack: error.stack,
      eventId: event?.id || 'unknown',
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
    res.status(500).send('Internal Server Error');
  }
});

/**
 * Realiza o split de pagamento (Transfer) para produtor e entregador
 * Regra: 90% Produtor | 10% Plataforma | 100% Taxa de Entrega para Entregador
 */
exports.executePaymentSplit = functions.https.onCall(async (data, context) => {
  await validateAdmin(context.auth.uid); // Apenas o sistema/admin dispara o split final

  const stripe = require('stripe')(getStripeSecret());
  const { orderId, amountTotal, deliveryFee, producerAccountId, courierAccountId } = data;

  if (!orderId || !amountTotal || !producerAccountId) {
    throw new functions.https.HttpsError('invalid-argument', 'Parâmetros de split incompletos.');
  }

  try {
    const netAmount = amountTotal - (deliveryFee || 0);
    const producerAmount = Math.floor(netAmount * 0.90); // 90% para o produtor
    
    const transfers = [];

    // 1. Transfer para o Produtor (90% do valor dos produtos)
    const orderSnapshot = await db
      .collection('orders')
      .doc(orderId)
      .get();

    if (!orderSnapshot.exists) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Pedido inválido para processamento do repasse.'
      );
    }

    const orderData = orderSnapshot.data() || {};
    const paymentIntentId =
      typeof orderData.paymentIntentId === 'string' &&
      orderData.paymentIntentId
        ? orderData.paymentIntentId
        : typeof orderData.stripePaymentIntentId === 'string'
          ? orderData.stripePaymentIntentId
          : null;

    if (!paymentIntentId || !paymentIntentId.startsWith('pi_')) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Pagamento indisponível para processamento do repasse.'
      );
    }

    const paymentIntent = await stripe.paymentIntents.retrieve(
      paymentIntentId,
      { expand: ['latest_charge'] }
    );
    const sourceChargeId =
      typeof paymentIntent.latest_charge === 'string'
        ? paymentIntent.latest_charge
        : paymentIntent.latest_charge &&
            typeof paymentIntent.latest_charge.id === 'string'
          ? paymentIntent.latest_charge.id
          : null;

    if (!sourceChargeId || !sourceChargeId.startsWith('ch_')) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Cobrança indisponível para processamento do repasse.'
      );
    }

    transfers.push(stripe.transfers.create({
      amount: producerAmount,
      currency: 'brl',
      destination: producerAccountId,
      source_transaction: sourceChargeId,
      transfer_group: orderId,
      metadata: { role: 'producer', orderId }
    }));

    // Courier payout ocorre após a entrega via stripeWebhook/onOrderDelivered.

    const results = await Promise.all(transfers);

    // Registrar no Firestore para auditoria
    await db.collection('payment_splits').doc(orderId).set({
      orderId,
      total: amountTotal,
      producerShare: producerAmount,
      deliveryShare: deliveryFee || 0,
      platformShare: amountTotal - producerAmount - (deliveryFee || 0),
      status: 'completed',
      results: results.map(r => r.id),
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
    return { success: true, splitId: orderId };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao executar split:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ======================================================
// 🍰 MOTOR DE CRESCIMENTO (GROWTH ENGINE)
// ======================================================

/**
 * Gera código de indicação (ex.: JOAO1A2) a partir do nome do perfil.
 */
function generateReferralCodeFromName(name) {
  const prefix = (name || 'DOCE').substring(0, 4).toUpperCase().replace(/\s/g, '') || 'DOCE';
  const suffix = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `${prefix}${suffix}`;
}

/**
 * Complementa users/{uid} apenas com campos de growth/referral (merge seguro).
 */
async function mergeGrowthReferralFields(uid, nameForCode) {
  const referralCode = generateReferralCodeFromName(nameForCode);
  const update = {
    referralCode,
    referralCount: 0,
    totalReferralValue: 0,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  await db.collection('users').doc(uid).set(update, { merge: true });

  try {
    await db.collection('usuarios').doc(uid).set(update, { merge: true });
  } catch (e) {
    // Ignora erros na coleção legada
  }

  return referralCode;
}

/**
 * AUTH onCreate — não grava mais users/{uid} (evita race com AuthContext.register).
 * Referral é aplicado em onUserProfileCreateGrowth após o perfil completo existir.
 */
exports.onUserCreateGrowth = functions.auth.user().onCreate(async (user) => {
  const name = user.displayName || 'DOCE';
  const prefix = name.substring(0, 4).toUpperCase().replace(/\s/g, '');
  const suffix = Math.random().toString(36).substring(2, 5).toUpperCase();
  const referralCode = `${prefix}${suffix}`;

  const userRef = db.collection('users').doc(user.uid);

  const update = {
    referralCode,
    referralCount: 0,
    totalReferralValue: 0,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  };

  await userRef.set(update, { merge: true });

  // Opcional: manter compatibilidade com coleção legada se necessário
  try {
    await db.collection('usuarios').doc(user.uid).set(update, { merge: true });
  } catch (e) {
    // Ignora erros na coleção legada
  }

  console.log(`🍰 [Growth] Referral code ${referralCode} gerado para ${user.uid}`);
});

/**
 * TRIGGER: Growth Loop e Ciclo de Indicação após entrega
 */
exports.onOrderUpdateGrowth = functions.firestore
  .document('orders/{orderId}')
  .onUpdate(async (change, context) => {
    const newData = change.after.data();
    const oldData = change.before.data();

    // Apenas disparar quando mudar para 'delivered'
    if (newData.status === 'delivered' && oldData.status !== 'delivered') {
      const userId = newData.userId;
      const orderId = context.params.orderId;
      const totalAmount = newData.totalAmount;

      // 1. Verificar se o usuário foi indicado por alguém
      const userDoc = await db.collection('users').doc(userId).get();
      const userData = userDoc.data();

      if (userData && userData.referredBy) {
        const referrerId = userData.referredBy;

        // Buscar log de indicação pendente
        const referralSnap = await db.collection('referrals')
          .where('referrerId', '==', referrerId)
          .where('referredId', '==', userId)
          .where('status', '==', 'pending')
          .limit(1)
          .get();

        if (!referralSnap.empty) {
          const referralDoc = referralSnap.docs[0];
          
          // Finalizar ciclo de indicação
          await referralDoc.ref.update({
            status: 'completed',
            orderId: orderId,
            valueGenerated: totalAmount,
            completedAt: admin.firestore.FieldValue.serverTimestamp()
          });

          // Premiar quem indicou (Estatísticas + Notificação via log para o app processar ou enviar direto via OneSignal se integrado)
          const referrerRef = db.collection('users').doc(referrerId);
          await referrerRef.update({
            referralCount: admin.firestore.FieldValue.increment(1),
            totalReferralValue: admin.firestore.FieldValue.increment(totalAmount)
          });

          // Sincronizar com a coleção legada se necessário
          try {
            await db.collection('usuarios').doc(referrerId).update({
              referralCount: admin.firestore.FieldValue.increment(1),
              totalReferralValue: admin.firestore.FieldValue.increment(totalAmount)
            });
          } catch (e) {
            // Ignora erro na coleção legada
          }

          console.log(`🍰 [Growth] Ciclo de indicação finalizado para referrer ${referrerId}`);
        }
      }

      // 2. Growth Loop: Enviar convite de indicação via log de automação
      await db.collection('sales_automation_events').add({
        userId,
        eventType: 'GROWTH_LOOP_TRIGGER',
        triggeredAt: admin.firestore.FieldValue.serverTimestamp(),
        status: 'pending',
        metadata: { orderId, referralCode: userData?.referralCode }
      });
    }
  });

/**
 * TRIGGER: Repasse ao Entregador (Split do Marketplace)
 * Disparado apenas quando a entrega é concluída com sucesso.
 */
exports.retryCourierMissingConnectPayout = functions.runWith({ secrets: ['STRIPE_SECRET_KEY'] }).https.onCall(async (data, context) => {
  if (!context || !context.auth || !context.auth.uid) {
    throw new functions.https.HttpsError(
      'unauthenticated',
      'Authentication required.'
    );
  }

  await validateAdmin(context.auth.uid);

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new functions.https.HttpsError('invalid-argument', 'Invalid request payload.');
  }

  const inputKeys = Object.keys(data);
  if (
    inputKeys.length !== 1 ||
    inputKeys[0] !== 'orderId' ||
    typeof data.orderId !== 'string' ||
    data.orderId.trim() === ''
  ) {
    throw new functions.https.HttpsError('invalid-argument', 'Only orderId is accepted.');
  }

  const orderId = data.orderId.trim();
  const orderRef = db.collection('orders').doc(orderId);

  const resolveOrderState = (snapshot, staleCheck = false) => {
    if (!snapshot.exists) {
      throw new functions.https.HttpsError(
        staleCheck ? 'aborted' : 'not-found',
        staleCheck ? 'Order state changed.' : 'Order not found.'
      );
    }

    const order = snapshot.data() || {};
    if (
      order.status !== 'delivered' ||
      order.deliveryFeeHeld !== true ||
      order.courierPayoutStatus !== 'missing_connected_account' ||
      order.courierTransferId
    ) {
      throw new functions.https.HttpsError(
        staleCheck ? 'aborted' : 'failed-precondition',
        staleCheck ? 'Order state changed.' : 'Order is not eligible for retry.'
      );
    }

    const courierId = order.deliveryDriverId || order.courierId;
    if (typeof courierId !== 'string' || courierId.trim() === '') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Courier identity is unavailable.'
      );
    }

    const deliveryFee = order.deliveryFee || order.courierPayoutAmount;
    const amountInCents = Math.floor(deliveryFee * 100);
    if (
      !Number.isFinite(deliveryFee) ||
      deliveryFee <= 0 ||
      !Number.isSafeInteger(amountInCents) ||
      amountInCents <= 0
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Courier payout amount is invalid.'
      );
    }

    return { courierId: courierId.trim(), deliveryFee, amountInCents };
  };

  const initialOrderSnapshot = await orderRef.get();
  const initialState = resolveOrderState(initialOrderSnapshot);
  const courierRef = db.collection('users').doc(initialState.courierId);
  const initialCourierSnapshot = await courierRef.get();
  const initialStripeAccountId = initialCourierSnapshot.exists
    ? initialCourierSnapshot.data()?.stripeAccountId
    : null;

  if (
    typeof initialStripeAccountId !== 'string' ||
    !initialStripeAccountId.startsWith('acct_')
  ) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Courier connected account is unavailable.'
    );
  }

  const [currentOrderSnapshot, currentCourierSnapshot] = await Promise.all([
    orderRef.get(),
    courierRef.get(),
  ]);
  const currentState = resolveOrderState(currentOrderSnapshot, true);
  const currentStripeAccountId = currentCourierSnapshot.exists
    ? currentCourierSnapshot.data()?.stripeAccountId
    : null;

  if (
    currentState.courierId !== initialState.courierId ||
    currentState.deliveryFee !== initialState.deliveryFee ||
    currentState.amountInCents !== initialState.amountInCents ||
    typeof currentStripeAccountId !== 'string' ||
    !currentStripeAccountId.startsWith('acct_') ||
    currentStripeAccountId !== initialStripeAccountId
  ) {
    throw new functions.https.HttpsError('aborted', 'Payout state changed.');
  }

  const stripe = require('stripe')(getStripeSecret());

  // Resolve source_transaction from PaymentIntent.latest_charge
  // (same server-side field and extraction semantics as onOrderDelivered).
  const currentOrderData = currentOrderSnapshot.data() || {};
  const paymentIntentId =
    typeof currentOrderData.paymentIntentId === 'string' && currentOrderData.paymentIntentId
      ? currentOrderData.paymentIntentId
      : null;

  if (!paymentIntentId) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'PaymentIntent is unavailable for courier payout recovery.',
      { phase: 'payment_intent_resolve', transferCreated: false }
    );
  }

  let paymentIntent;
  try {
    paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ['latest_charge'],
    });
  } catch (error) {
    throw new functions.https.HttpsError(
      'unavailable',
      'Unable to retrieve PaymentIntent for courier payout recovery.',
      { phase: 'payment_intent_retrieve', transferCreated: false }
    );
  }

  let latestChargeId = null;
  if (typeof paymentIntent.latest_charge === 'string') {
    latestChargeId = paymentIntent.latest_charge;
  } else if (
    paymentIntent.latest_charge &&
    typeof paymentIntent.latest_charge.id === 'string'
  ) {
    latestChargeId = paymentIntent.latest_charge.id;
  }

  if (!latestChargeId || latestChargeId.trim() === '') {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'latest_charge is unavailable; source_transaction cannot be resolved for courier payout recovery.',
      { phase: 'latest_charge_resolve', transferCreated: false }
    );
  }

  let transfer;
  try {
    transfer = await stripe.transfers.create({
      amount: initialState.amountInCents,
      currency: 'brl',
      destination: initialStripeAccountId,
      source_transaction: latestChargeId,
      transfer_group: orderId,
      metadata: { role: 'courier', orderId }
    }, {
      idempotencyKey: `courier_delivery_payout_${orderId}`
    });

    await orderRef.update({
      courierPayoutStatus: 'paid',
      courierTransferId: transfer.id,
      courierPayoutProcessedAt: admin.firestore.FieldValue.serverTimestamp(),
      deliveryFeeHeld: false
    });
  } catch (error) {
    throw new functions.https.HttpsError(
      'internal',
      'Courier payout retry failed.'
    );
  }

  return {
    success: true,
    orderId,
    courierTransferId: transfer.id,
    courierPayoutStatus: 'paid'
  };
});

/**
 * Admin recovery for generic failed courier payout after transfer_group
 * reconciliation finds zero matches.
 *
 * Intentionally separate from retryCourierMissingConnectPayout:
 * does not accept missing_connected_account and always reconciles
 * Stripe transfers by transfer_group before create.
 */
const COURIER_FAILED_RECOVERY_PAGE_LIMIT = 100;
const COURIER_FAILED_RECOVERY_MAX_PAGES = 10;

async function listCourierTransfersByGroup(stripe, orderId) {
  const transfers = [];
  let startingAfter = null;
  let pageCount = 0;
  let complete = true;

  while (pageCount < COURIER_FAILED_RECOVERY_MAX_PAGES) {
    pageCount += 1;
    const params = {
      transfer_group: orderId,
      limit: COURIER_FAILED_RECOVERY_PAGE_LIMIT,
    };
    if (startingAfter) {
      params.starting_after = startingAfter;
    }

    const page = await stripe.transfers.list(params);
    const data = (page && page.data) || [];
    for (let i = 0; i < data.length; i += 1) {
      if (!data[i] || !data[i].metadata || data[i].metadata.role !== 'producer') {
        transfers.push(data[i]);
      }
    }

    if (!page || !page.has_more) {
      complete = true;
      break;
    }
    if (data.length === 0) {
      complete = false;
      break;
    }

    startingAfter = data[data.length - 1].id;
    if (pageCount >= COURIER_FAILED_RECOVERY_MAX_PAGES && page.has_more) {
      complete = false;
    }
  }

  return { transfers, pageCount, complete };
}

function classifyCourierTransferGroupMatches(transfers, expectations) {
  const {
    orderId,
    expectedAmountCents,
    expectedDestination,
  } = expectations;

  let exactActiveCount = 0;
  let divergentCount = 0;
  let reversedCount = 0;
  let partiallyReversedCount = 0;
  let liveModeCount = 0;

  for (let i = 0; i < transfers.length; i += 1) {
    const transfer = transfers[i] || {};
    const metadata = transfer.metadata || {};
    const amountReversed = transfer.amount_reversed || 0;
    const reversed = transfer.reversed === true;
    const livemode = transfer.livemode === true;
    const exactActive =
      transfer.amount === expectedAmountCents &&
      transfer.currency === 'brl' &&
      transfer.destination === expectedDestination &&
      transfer.transfer_group === orderId &&
      metadata.role === 'courier' &&
      metadata.orderId === orderId &&
      reversed === false &&
      amountReversed === 0 &&
      livemode === false;

    if (exactActive) {
      exactActiveCount += 1;
      continue;
    }
    if (livemode) {
      liveModeCount += 1;
    }
    if (reversed && amountReversed > 0 && amountReversed < transfer.amount) {
      partiallyReversedCount += 1;
    } else if (reversed || (amountReversed > 0 && amountReversed === transfer.amount)) {
      reversedCount += 1;
    } else {
      divergentCount += 1;
    }
  }

  return {
    resultCount: transfers.length,
    exactActiveCount,
    divergentCount,
    reversedCount,
    partiallyReversedCount,
    liveModeCount,
  };
}

function isAmbiguousStripeCreateError(error) {
  if (!error) return false;
  const type = error.type || error.rawType || '';
  const statusCode = error.statusCode;
  const stripeErrorCode = error.code || (error.raw && error.raw.code);
  if (stripeErrorCode === 'idempotency_key_in_use') return true;
  if (type === 'StripeConnectionError') return true;
  if (type === 'StripeAPIError' && (statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504)) {
    return true;
  }
  if (statusCode === 408 || statusCode === 429) return true;
  if (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET') return true;
  return false;
}

function hashOrderIdPrefixForCourierRetryLog(orderId) {
  const crypto = require('crypto');
  return crypto
    .createHash('sha256')
    .update(String(orderId), 'utf8')
    .digest('hex')
    .slice(0, 12);
}

function sanitizeCourierRetryStripeErrorMessage(rawMessage) {
  if (rawMessage == null) return null;
  let message = String(rawMessage).replace(/[\r\n]+/g, ' ');
  message = message
    .replace(/acct_[A-Za-z0-9]+/g, 'acct_[REDACTED]')
    .replace(/tr_[A-Za-z0-9]+/g, 'tr_[REDACTED]')
    .replace(/pi_[A-Za-z0-9]+/g, 'pi_[REDACTED]')
    .replace(/ch_[A-Za-z0-9]+/g, 'ch_[REDACTED]')
    .replace(/req_[A-Za-z0-9]+/g, 'req_[REDACTED]')
    .replace(/sk_test_[A-Za-z0-9]+/g, '[REDACTED_SECRET]')
    .replace(/sk_live_[A-Za-z0-9]+/g, '[REDACTED_SECRET]')
    .replace(/pk_test_[A-Za-z0-9]+/g, '[REDACTED_SECRET]')
    .replace(/pk_live_[A-Za-z0-9]+/g, '[REDACTED_SECRET]');
  if (message.length > 300) {
    message = message.slice(0, 300);
  }
  return message;
}

function sanitizeCourierRetryStripeErrorMetaField(value) {
  if (value == null || value === '') return null;
  return sanitizeCourierRetryStripeErrorMessage(value);
}

function stripeRequestIdLast4ForCourierRetryLog(error) {
  if (!error) return null;
  const requestId =
    (typeof error.requestId === 'string' && error.requestId) ||
    (error.raw && typeof error.raw.requestId === 'string' && error.raw.requestId) ||
    null;
  if (!requestId || requestId.length < 4) return null;
  return requestId.slice(-4);
}

function logCourierRetryTransferCreateError(orderId, error, ambiguous) {
  const statusCode = error && typeof error.statusCode === 'number' ? error.statusCode : null;
  console.error('[COURIER_PAYOUT_RETRY_TRANSFER_CREATE_ERROR]', {
    phase: 'transfer_create',
    orderIdHashPrefix: hashOrderIdPrefixForCourierRetryLog(orderId),
    errorType: sanitizeCourierRetryStripeErrorMetaField(
      error && (error.type || error.rawType)
    ),
    errorCode: sanitizeCourierRetryStripeErrorMetaField(
      error && (error.code || (error.raw && error.raw.code))
    ),
    declineCode: sanitizeCourierRetryStripeErrorMetaField(
      error && (error.decline_code || (error.raw && error.raw.decline_code))
    ),
    errorParam: sanitizeCourierRetryStripeErrorMetaField(
      error && (error.param || (error.raw && error.raw.param))
    ),
    stripeRequestIdLast4: stripeRequestIdLast4ForCourierRetryLog(error),
    httpStatusCode: statusCode,
    message: sanitizeCourierRetryStripeErrorMessage(error && error.message),
    ambiguousClassification: ambiguous === true,
  });
}

exports.retryCourierFailedPayout = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .https.onCall(async (data, context) => {
    if (!context || !context.auth || !context.auth.uid) {
      throw new functions.https.HttpsError(
        'unauthenticated',
        'Authentication required.'
      );
    }

    await validateAdmin(context.auth.uid);

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid request payload.');
    }

    const inputKeys = Object.keys(data);
    if (
      inputKeys.length !== 1 ||
      inputKeys[0] !== 'orderId' ||
      typeof data.orderId !== 'string' ||
      data.orderId.trim() === ''
    ) {
      throw new functions.https.HttpsError('invalid-argument', 'Only orderId is accepted.');
    }

    const orderId = data.orderId.trim();
    const orderRef = db.collection('orders').doc(orderId);

    const resolveFailedOrderState = (snapshot, staleCheck = false) => {
      if (!snapshot.exists) {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'not-found',
          staleCheck ? 'Order state changed.' : 'Order not found.'
        );
      }

      const order = snapshot.data() || {};
      if (
        order.status !== 'delivered' ||
        order.deliveryFeeHeld !== true ||
        order.courierPayoutStatus !== 'failed' ||
        order.courierTransferId
      ) {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'failed-precondition',
          staleCheck ? 'Order state changed.' : 'Order is not eligible for failed payout recovery.'
        );
      }

      const courierId = order.deliveryDriverId || order.courierId;
      if (typeof courierId !== 'string' || courierId.trim() === '') {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Courier identity is unavailable.'
        );
      }

      const deliveryFee = order.deliveryFee || order.courierPayoutAmount;
      const amountInCents = Math.floor(deliveryFee * 100);
      if (
        !Number.isFinite(deliveryFee) ||
        deliveryFee <= 0 ||
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
      ) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Courier payout amount is invalid.'
        );
      }

      return { courierId: courierId.trim(), deliveryFee, amountInCents };
    };

    const initialOrderSnapshot = await orderRef.get();
    const initialState = resolveFailedOrderState(initialOrderSnapshot);
    const courierRef = db.collection('users').doc(initialState.courierId);
    const initialCourierSnapshot = await courierRef.get();
    const initialStripeAccountId = initialCourierSnapshot.exists
      ? initialCourierSnapshot.data()?.stripeAccountId
      : null;

    if (
      typeof initialStripeAccountId !== 'string' ||
      !initialStripeAccountId.startsWith('acct_')
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Courier connected account is unavailable.'
      );
    }

    const [currentOrderSnapshot, currentCourierSnapshot] = await Promise.all([
      orderRef.get(),
      courierRef.get(),
    ]);
    const currentState = resolveFailedOrderState(currentOrderSnapshot, true);
    const currentStripeAccountId = currentCourierSnapshot.exists
      ? currentCourierSnapshot.data()?.stripeAccountId
      : null;

    if (
      currentState.courierId !== initialState.courierId ||
      currentState.deliveryFee !== initialState.deliveryFee ||
      currentState.amountInCents !== initialState.amountInCents ||
      typeof currentStripeAccountId !== 'string' ||
      !currentStripeAccountId.startsWith('acct_') ||
      currentStripeAccountId !== initialStripeAccountId
    ) {
      throw new functions.https.HttpsError('aborted', 'Payout state changed.');
    }

    const stripe = require('stripe')(getStripeSecret());

    let listResult;
    try {
      listResult = await listCourierTransfersByGroup(stripe, orderId);
    } catch (error) {
      throw new functions.https.HttpsError(
        'unavailable',
        'Unable to reconcile courier transfers before recovery.',
        { phase: 'transfer_group_list', transferCreated: false }
      );
    }

    if (!listResult.complete) {
      throw new functions.https.HttpsError(
        'aborted',
        'Transfer group reconciliation result set is incomplete.',
        { phase: 'transfer_group_list', transferCreated: false }
      );
    }

    const classification = classifyCourierTransferGroupMatches(listResult.transfers, {
      orderId,
      expectedAmountCents: initialState.amountInCents,
      expectedDestination: initialStripeAccountId,
    });

    if (classification.resultCount > 1) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Multiple transfers found for this transfer_group. Manual reconciliation required.',
        {
          phase: 'transfer_group_classify',
          transferCreated: false,
          classification: 'multiple_matches',
          resultCount: classification.resultCount,
        }
      );
    }

    if (classification.resultCount === 1 && classification.exactActiveCount === 1) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Confirmed courier transfer already exists for this transfer_group. Do not create another transfer.',
        {
          phase: 'transfer_group_classify',
          transferCreated: false,
          classification: 'exact_active_match',
        }
      );
    }

    if (classification.resultCount === 1 && classification.exactActiveCount === 0) {
      const classificationName =
        classification.partiallyReversedCount > 0
          ? 'partially_reversed'
          : classification.reversedCount > 0
            ? 'reversed'
            : classification.liveModeCount > 0
              ? 'live_mode_anomaly'
              : 'divergent_match';
      throw new functions.https.HttpsError(
        'failed-precondition',
        'A divergent transfer already exists for this transfer_group. Manual reconciliation required.',
        {
          phase: 'transfer_group_classify',
          transferCreated: false,
          classification: classificationName,
        }
      );
    }

    // Final pre-create guard after reconciliation: revalidate order and Connect destination.
    const [
      preCreateOrderSnapshot,
      preCreateCourierSnapshot,
    ] = await Promise.all([
      orderRef.get(),
      courierRef.get(),
    ]);
    const preCreateState = resolveFailedOrderState(preCreateOrderSnapshot, true);
    const preCreateStripeAccountId = preCreateCourierSnapshot.exists
      ? preCreateCourierSnapshot.data()?.stripeAccountId
      : null;
    if (
      preCreateState.courierId !== initialState.courierId ||
      preCreateState.amountInCents !== initialState.amountInCents ||
      typeof preCreateStripeAccountId !== 'string' ||
      !preCreateStripeAccountId.startsWith('acct_') ||
      preCreateStripeAccountId !== initialStripeAccountId
    ) {
      const destinationOnlyDrift =
        preCreateState.courierId === initialState.courierId &&
        preCreateState.amountInCents === initialState.amountInCents;
      throw new functions.https.HttpsError('aborted', 'Payout state changed.', {
        phase: 'pre_create_guard',
        transferCreated: false,
        ...(destinationOnlyDrift
          ? { classification: 'destination_drift' }
          : {}),
      });
    }

    // Resolve source_transaction from PaymentIntent.latest_charge
    // (same server-side field and extraction semantics as onOrderDelivered).
    const preCreateOrderData = preCreateOrderSnapshot.data() || {};
    const paymentIntentId =
      typeof preCreateOrderData.paymentIntentId === 'string' && preCreateOrderData.paymentIntentId
        ? preCreateOrderData.paymentIntentId
        : null;

    if (!paymentIntentId) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'PaymentIntent is unavailable for courier payout recovery.',
        { phase: 'payment_intent_resolve', transferCreated: false }
      );
    }

    let paymentIntent;
    try {
      paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, {
        expand: ['latest_charge'],
      });
    } catch (error) {
      throw new functions.https.HttpsError(
        'unavailable',
        'Unable to retrieve PaymentIntent for courier payout recovery.',
        { phase: 'payment_intent_retrieve', transferCreated: false }
      );
    }

    let latestChargeId = null;
    if (typeof paymentIntent.latest_charge === 'string') {
      latestChargeId = paymentIntent.latest_charge;
    } else if (
      paymentIntent.latest_charge &&
      typeof paymentIntent.latest_charge.id === 'string'
    ) {
      latestChargeId = paymentIntent.latest_charge.id;
    }

    if (!latestChargeId || latestChargeId.trim() === '') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'latest_charge is unavailable; source_transaction cannot be resolved for courier payout recovery.',
        { phase: 'latest_charge_resolve', transferCreated: false }
      );
    }

    let transfer;
    try {
      transfer = await stripe.transfers.create({
        amount: initialState.amountInCents,
        currency: 'brl',
        destination: initialStripeAccountId,
        source_transaction: latestChargeId,
        transfer_group: orderId,
        metadata: { role: 'courier', orderId },
      }, {
        idempotencyKey: `courier_delivery_payout_${orderId}`,
      });
    } catch (error) {
      const ambiguous = isAmbiguousStripeCreateError(error);
      logCourierRetryTransferCreateError(orderId, error, ambiguous);
      if (ambiguous) {
        throw new functions.https.HttpsError(
          'unavailable',
          'Courier payout recovery result is ambiguous. Reconcile transfer_group before retrying.',
          {
            phase: 'transfer_create_ambiguous',
            transferCreated: 'unknown',
          }
        );
      }
      throw new functions.https.HttpsError(
        'internal',
        'Courier payout recovery failed before paid write.',
        {
          phase: 'transfer_create',
          transferCreated: false,
        }
      );
    }

    try {
      await orderRef.update({
        courierPayoutStatus: 'paid',
        courierTransferId: transfer.id,
        courierPayoutProcessedAt: admin.firestore.FieldValue.serverTimestamp(),
        deliveryFeeHeld: false,
      });
    } catch (error) {
      // Never write failed after a Transfer may already exist.
      const transferId = typeof transfer.id === 'string' ? transfer.id : '';
      throw new functions.https.HttpsError(
        'internal',
        'Courier payout recovery paid write failed after transfer create.',
        {
          phase: 'paid_write',
          transferCreated: true,
          transferIdLast4: transferId.length >= 4 ? transferId.slice(-4) : null,
        }
      );
    }

    return {
      success: true,
      orderId,
      courierTransferId: transfer.id,
      courierPayoutStatus: 'paid',
      reconciliation: {
        resultCount: 0,
        classification: 'zero_matches_created',
      },
    };
  });

/**
 * Admin read-only reconciliation for ambiguous failed courier payout create.
 * Lists transfers by transfer_group and classifies locally.
 * Never creates, reverses, or writes Firestore.
 */
function mapCourierFailedPayoutReconciliationClassification(classification) {
  if (classification.resultCount === 0) {
    return { classification: 'zero_matches', manualReviewRequired: true };
  }
  if (classification.resultCount > 1) {
    return { classification: 'multiple_matches', manualReviewRequired: true };
  }
  if (classification.exactActiveCount === 1) {
    return { classification: 'exact_active_match', manualReviewRequired: false };
  }
  if (classification.partiallyReversedCount > 0) {
    return { classification: 'partially_reversed', manualReviewRequired: true };
  }
  if (classification.reversedCount > 0) {
    return { classification: 'reversed', manualReviewRequired: true };
  }
  if (classification.liveModeCount > 0) {
    return { classification: 'live_mode_anomaly', manualReviewRequired: true };
  }
  return { classification: 'divergent_match', manualReviewRequired: true };
}

exports.reconcileCourierFailedPayoutTransfer = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .https.onCall(async (data, context) => {
    if (!context || !context.auth || !context.auth.uid) {
      throw new functions.https.HttpsError(
        'unauthenticated',
        'Authentication required.'
      );
    }

    await validateAdmin(context.auth.uid);

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new functions.https.HttpsError('invalid-argument', 'Invalid request payload.');
    }

    const inputKeys = Object.keys(data);
    if (
      inputKeys.length !== 1 ||
      inputKeys[0] !== 'orderId' ||
      typeof data.orderId !== 'string' ||
      data.orderId.trim() === ''
    ) {
      throw new functions.https.HttpsError('invalid-argument', 'Only orderId is accepted.');
    }

    const orderId = data.orderId.trim();
    const orderRef = db.collection('orders').doc(orderId);

    const resolveFailedOrderState = (snapshot, staleCheck = false) => {
      if (!snapshot.exists) {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'not-found',
          staleCheck ? 'Order state changed.' : 'Order not found.',
          staleCheck
            ? {
                phase: 'post_reconciliation_guard',
                classification: 'state_drift',
                transferCreated: 'unknown',
                firestoreWritten: false,
              }
            : { phase: 'order_read' }
        );
      }

      const order = snapshot.data() || {};
      if (
        order.status !== 'delivered' ||
        order.deliveryFeeHeld !== true ||
        order.courierPayoutStatus !== 'failed' ||
        order.courierTransferId
      ) {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'failed-precondition',
          staleCheck
            ? 'Order state changed.'
            : 'Order is not eligible for failed payout reconciliation.',
          staleCheck
            ? {
                phase: 'post_reconciliation_guard',
                classification: 'state_drift',
                transferCreated: 'unknown',
                firestoreWritten: false,
              }
            : { phase: 'order_precondition' }
        );
      }

      const courierId = order.deliveryDriverId || order.courierId;
      if (typeof courierId !== 'string' || courierId.trim() === '') {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'failed-precondition',
          staleCheck ? 'Order state changed.' : 'Courier identity is unavailable.',
          staleCheck
            ? {
                phase: 'post_reconciliation_guard',
                classification: 'state_drift',
                transferCreated: 'unknown',
                firestoreWritten: false,
              }
            : { phase: 'order_precondition' }
        );
      }

      const deliveryFee = order.deliveryFee || order.courierPayoutAmount;
      const amountInCents = Math.floor(Number(deliveryFee) * 100);
      if (
        !Number.isFinite(deliveryFee) ||
        deliveryFee <= 0 ||
        !Number.isSafeInteger(amountInCents) ||
        amountInCents <= 0
      ) {
        throw new functions.https.HttpsError(
          staleCheck ? 'aborted' : 'failed-precondition',
          staleCheck ? 'Order state changed.' : 'Courier payout amount is invalid.',
          staleCheck
            ? {
                phase: 'post_reconciliation_guard',
                classification: 'state_drift',
                transferCreated: 'unknown',
                firestoreWritten: false,
              }
            : { phase: 'order_precondition' }
        );
      }

      return { courierId: courierId.trim(), deliveryFee, amountInCents };
    };

    const initialOrderSnapshot = await orderRef.get();
    const initialState = resolveFailedOrderState(initialOrderSnapshot);
    const courierRef = db.collection('users').doc(initialState.courierId);
    const initialCourierSnapshot = await courierRef.get();
    const initialStripeAccountId = initialCourierSnapshot.exists
      ? initialCourierSnapshot.data()?.stripeAccountId
      : null;

    if (!initialCourierSnapshot.exists) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Courier user is unavailable.',
        { phase: 'courier_read' }
      );
    }

    if (
      typeof initialStripeAccountId !== 'string' ||
      !initialStripeAccountId.startsWith('acct_')
    ) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Courier connected account is unavailable.',
        { phase: 'courier_read' }
      );
    }

    const stripe = require('stripe')(getStripeSecret());

    let listResult;
    try {
      listResult = await listCourierTransfersByGroup(stripe, orderId);
    } catch (error) {
      throw new functions.https.HttpsError(
        'unavailable',
        'Unable to reconcile courier transfers.',
        {
          phase: 'transfer_group_list',
          transferCreated: 'unknown',
          firestoreWritten: false,
        }
      );
    }

    if (!listResult.complete) {
      throw new functions.https.HttpsError(
        'aborted',
        'Transfer group reconciliation result set is incomplete.',
        {
          phase: 'transfer_group_incomplete',
          transferCreated: 'unknown',
          firestoreWritten: false,
          classification: 'incomplete_results',
        }
      );
    }

    const classificationCounts = classifyCourierTransferGroupMatches(listResult.transfers, {
      orderId,
      expectedAmountCents: initialState.amountInCents,
      expectedDestination: initialStripeAccountId,
    });
    const mapped = mapCourierFailedPayoutReconciliationClassification(classificationCounts);

    const [finalOrderSnapshot, finalCourierSnapshot] = await Promise.all([
      orderRef.get(),
      courierRef.get(),
    ]);
    const finalState = resolveFailedOrderState(finalOrderSnapshot, true);
    const finalStripeAccountId = finalCourierSnapshot.exists
      ? finalCourierSnapshot.data()?.stripeAccountId
      : null;

    if (
      finalState.courierId !== initialState.courierId ||
      finalState.amountInCents !== initialState.amountInCents ||
      typeof finalStripeAccountId !== 'string' ||
      !finalStripeAccountId.startsWith('acct_') ||
      finalStripeAccountId !== initialStripeAccountId
    ) {
      throw new functions.https.HttpsError('aborted', 'Payout state changed.', {
        phase: 'post_reconciliation_guard',
        classification: 'state_drift',
        transferCreated: 'unknown',
        firestoreWritten: false,
      });
    }

    const response = {
      success: true,
      orderId,
      reconciliation: {
        classification: mapped.classification,
        resultCount: classificationCounts.resultCount,
        exactActiveCount: classificationCounts.exactActiveCount,
        complete: true,
        manualReviewRequired: mapped.manualReviewRequired,
        safeToCreateTransfer: false,
        safeToRepairFirestore: false,
      },
    };

    if (classificationCounts.resultCount === 1) {
      const onlyTransfer = listResult.transfers[0] || {};
      const transferId = typeof onlyTransfer.id === 'string' ? onlyTransfer.id : '';
      response.transferIdLast4 =
        transferId.length >= 4 ? transferId.slice(-4) : null;
    }

    return response;
  });

exports.onOrderDelivered = functions
  .runWith({ secrets: ['STRIPE_SECRET_KEY'] })
  .firestore
  .document('orders/{orderId}')
  .onUpdate(async (change, context) => {
    const newData = change.after.data();
    const oldData = change.before.data();
    const orderId = context.params.orderId;

    // Apenas agir se o status mudou para 'delivered'
    const becameDelivered =
      newData.status === 'delivered' && oldData.status !== 'delivered';
    const holdBecameReadyAfterDelivery =
      newData.status === 'delivered' &&
      newData.deliveryFeeHeld === true &&
      oldData.deliveryFeeHeld !== true;
    if (!becameDelivered && !holdBecameReadyAfterDelivery) {
      return null;
    }
    if (becameDelivered || holdBecameReadyAfterDelivery) {

      // HARDENING remoto: transição normal deve ser exatamente delivering → delivered.
      // O caminho holdBecameReadyAfterDelivery permanece válido para o webhook tardio.
      if (becameDelivered && oldData.status !== 'delivering') {
        console.log(
          `ℹ️ [Split Entregador] Pedido ${orderId} delivered sem before.status=delivering (era ${oldData.status}). Ignorando repasse.`
        );
        return null;
      }

      // HARDENING remoto: exige hold explícito pending_delivery.
      if (newData.courierPayoutStatus !== 'pending_delivery') {
        console.log(
          `ℹ️ [Split Entregador] Pedido ${orderId} courierPayoutStatus=${newData.courierPayoutStatus || 'undefined'} (exige pending_delivery). Ignorando repasse.`
        );
        return null;
      }

      // HARDENING remoto: se paymentStatus existir, deve ser completed/paid.
      if (
        newData.paymentStatus !== undefined &&
        newData.paymentStatus !== null &&
        newData.paymentStatus !== 'completed' &&
        newData.paymentStatus !== 'paid'
      ) {
        console.log(
          `ℹ️ [Split Entregador] Pedido ${orderId} paymentStatus inválido (${newData.paymentStatus}). Ignorando repasse.`
        );
        return null;
      }

      // 1. Validar se há fundos retidos para o entregador
      if (!newData.deliveryFeeHeld || newData.courierPayoutStatus === 'paid') {
        console.log(`ℹ️ [Split Entregador] Pedido ${orderId} entregue, mas sem taxa retida ou já pago. Ignorando repasse.`);
        return;
      }

      const targetCourierId = newData.deliveryDriverId || newData.courierId;
      const deliveryFee = newData.deliveryFee || newData.courierPayoutAmount;

      if (!targetCourierId || !deliveryFee || deliveryFee <= 0) {
        console.log(`ℹ️ [Split Entregador] Pedido ${orderId} sem identificador de entregador ou valor de taxa. Retenção será mantida na plataforma.`);
        return;
      }

      console.log(`✅ [Split Entregador] Pedido ${orderId} entregue! Iniciando repasse de R$${deliveryFee} para o entregador ${targetCourierId}...`);

      try {
        const stripe = require('stripe')(getStripeSecret());
        
        // 2. Buscar a conta conectada do entregador
        const courierDoc = await db.collection('users').doc(targetCourierId).get();
        const courierStripeAccountId = courierDoc.data()?.stripeAccountId;

        if (!courierStripeAccountId || !courierStripeAccountId.startsWith('acct_')) {
          console.warn(`⚠️ [Split Entregador] Entregador ${targetCourierId} não possui stripeAccountId válido. O valor ficará retido.`);
          await change.after.ref.update({
            courierPayoutStatus: 'missing_connected_account',
            courierPayoutError: 'Entregador não concluiu onboarding no Stripe Connect'
          });
          return;
        }

        // 3. Resolver source_transaction (obrigatório para Transfers BR)
        const courierPayoutAmountInCents = Math.floor(deliveryFee * 100);

        let listResult;
        let classification;
        try {
          listResult = await listCourierTransfersByGroup(stripe, orderId);

          if (!listResult.complete) {
            console.warn(`Courier payout reconciliation incomplete for order ${orderId}; transfer creation blocked.`);
            return null;
          }

          classification = classifyCourierTransferGroupMatches(listResult.transfers, {
            orderId,
            expectedAmountCents: courierPayoutAmountInCents,
            expectedDestination: courierStripeAccountId,
          });
        } catch (reconciliationError) {
          console.warn(`Courier payout reconciliation failed for order ${orderId}; transfer creation blocked.`);
          return null;
        }

        if (classification.resultCount !== 0) {
          console.warn(`Courier payout reconciliation found ${classification.resultCount} transfer-group match(es) for order ${orderId}; transfer creation blocked.`);
          return null;
        }
        const paymentIntentId = newData.paymentIntentId;
        if (!paymentIntentId) {
          console.warn(
            `⚠️ [Split Entregador] Pedido ${orderId} sem paymentIntentId; não foi possível resolver source_transaction.`
          );
          await change.after.ref.update({
            courierPayoutStatus: 'failed',
            courierPayoutError:
              'paymentIntentId ausente; não foi possível resolver source_transaction para repasse courier'
          });
          return null;
        }

        const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
        let chargeId = null;
        if (typeof paymentIntent.latest_charge === 'string') {
          chargeId = paymentIntent.latest_charge;
        } else if (paymentIntent.latest_charge && paymentIntent.latest_charge.id) {
          chargeId = paymentIntent.latest_charge.id;
        }

        if (!chargeId) {
          console.warn(
            `⚠️ [Split Entregador] Pedido ${orderId} PaymentIntent ${paymentIntentId} sem latest_charge; source_transaction não resolvido.`
          );
          await change.after.ref.update({
            courierPayoutStatus: 'failed',
            courierPayoutError:
              'latest_charge ausente no PaymentIntent; source_transaction não resolvido para repasse courier'
          });
          return null;
        }

        // 4. Executar Transferência com Idempotência
        const idempotencyKey = `courier_delivery_payout_${orderId}`;

        const transfer = await stripe.transfers.create({
          amount: courierPayoutAmountInCents,
          currency: 'brl',
          destination: courierStripeAccountId,
          source_transaction: chargeId,
          transfer_group: orderId,
          metadata: { role: 'courier', orderId }
        }, {
          idempotencyKey
        });

        // 5. Confirmar sucesso no Firestore
        await change.after.ref.update({
          courierPayoutStatus: 'paid',
          courierTransferId: transfer.id,
          courierPayoutProcessedAt: admin.firestore.FieldValue.serverTimestamp(),
          deliveryFeeHeld: false
        });

        console.log(`🚀 [Split Entregador] Sucesso! Transferência ${transfer.id} enviada para ${targetCourierId}.`);

      } catch (error) {
        console.error(`❌ [Split Entregador] Erro crítico ao repassar taxa de entrega para o pedido ${orderId}:`, error);
        await change.after.ref.update({
          courierPayoutStatus: 'failed',
          courierPayoutError: error.message
        });
      }
    }
  });

/**
 * SCHEDULE: Reengajamento (7 dias sem comprar) e Recuperação de Carrinho
 */
exports.scheduledGrowthAutomation = functions.pubsub.schedule('every 4 hours').onRun(async (context) => {
  console.log('🍰 [Growth] Iniciando automações agendadas...');
  
  const sevenDaysAgo = admin.firestore.Timestamp.fromDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
  const tenMinutesAgo = admin.firestore.Timestamp.fromDate(new Date(Date.now() - 10 * 60 * 1000));

  // 1. Recuperação de Carrinho (Checkouts parados há mais de 10 min)
  const abandonedSnap = await db.collection('sales_automation_events')
    .where('eventType', '==', 'CHECKOUT_STARTED')
    .where('status', '==', 'pending')
    .where('triggeredAt', '<=', tenMinutesAgo)
    .limit(50)
    .get();

  for (const doc of abandonedSnap.docs) {
    // Aqui enviaríamos notificação via OneSignal REST API ou marcaríamos para o app enviar
    await doc.ref.update({ status: 'processed_server', processedAt: admin.firestore.FieldValue.serverTimestamp() });
  }

  // 2. Reengajamento (Usuários sem pedidos há 7 dias)
  const usersSnap = await db.collection('users')
    .where('role', '==', 'customer')
    .limit(100)
    .get();

  for (const userDoc of usersSnap.docs) {
    const userId = userDoc.id;
    const lastOrderSnap = await db.collection('orders')
      .where('userId', '==', userId)
      .orderBy('createdAt', 'desc')
      .limit(1)
      .get();

    let shouldReengage = false;
    if (lastOrderSnap.empty) {
      const createdAt = userDoc.data().dataCriacao;
      if (createdAt && createdAt.toMillis() < sevenDaysAgo.toMillis()) shouldReengage = true;
    } else {
      const lastOrderDate = lastOrderSnap.docs[0].data().createdAt;
      if (lastOrderDate && lastOrderDate.toMillis() < sevenDaysAgo.toMillis()) shouldReengage = true;
    }

    if (shouldReengage) {
      // Verificar anti-spam de 7 dias
      const antiSpamSnap = await db.collection('growth_events')
        .where('userId', '==', userId)
        .where('eventType', '==', 'REENGAGEMENT_7D')
        .where('timestamp', '>=', sevenDaysAgo)
        .limit(1)
        .get();

      if (antiSpamSnap.empty) {
        await db.collection('sales_automation_events').add({
          userId,
          eventType: 'REENGAGEMENT_TRIGGER',
          triggeredAt: admin.firestore.FieldValue.serverTimestamp(),
          status: 'pending',
          metadata: { type: '7_DAYS_INACTIVE', coupon: 'VOLTOU20' }
        });

        await db.collection('growth_events').add({
          userId,
          eventType: 'REENGAGEMENT_7D',
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }
  }

  return null;
});

/**
 * Cria uma conta conectada (Stripe Connect) para o produtor ou entregador
 */
exports.createConnectedAccount = functions.https.onCall(async (data, context) => {
  const stripe = require('stripe')(getStripeSecret());
  const { email, role } = data;
  const uid = context.auth.uid;

  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'UID ausente.');
  if (!role) throw new functions.https.HttpsError('invalid-argument', 'Role é obrigatória.');

  try {
    // PASSO 1: Validar que o documento users/{uid} existe
    const userRef = db.collection('users').doc(uid);
    const userDoc = await userRef.get();
    
    if (!userDoc.exists()) {
      console.warn('[FS_GUARD] createConnectedAccount: Document users/{uid} does not exist', { uid, email, role });
      // Fallback: Criar documento com dados mínimos
      await userRef.set({
        uid,
        email,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        stripeAccountId: null,
        stripeOnboardingComplete: false
      }, { merge: true });
    }
    
    // PASSO 2: Criar conta no Stripe
    const account = await stripe.accounts.create({
      type: 'express',
      email: email,
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      metadata: { uid, role }
    });

    // PASSO 3: Atualizar documento com accountId (agora com fallback)
    try {
      await userRef.update({
        stripeAccountId: account.id,
        stripeOnboardingComplete: false,
        stripeCreatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (updateError) {
      if (updateError.code === 'permission-denied') {
        console.error('[FS_PERMISSION_DENIED] createConnectedAccount.update', {
          uid,
          path: `users/${uid}`,
          operation: 'update',
          error: updateError.message,
          code: updateError.code,
          build: '1291'
        });
        // Fallback: Retornar accountId mesmo que update falhe (o Stripe já criou a conta)
        console.warn('[FALLBACK] createConnectedAccount: Retornando accountId apesar de erro de permissão');
      } else {
        throw updateError;
      }
    }

    return { accountId: account.id };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao criar conta conectada:', error);
    
    if (error.code === 'permission-denied') {
      console.error('[FS_PERMISSION_DENIED] createConnectedAccount.main', {
        uid,
        path: `users/${uid}`,
        operation: 'createConnectedAccount',
        message: error?.message,
        code: error?.code,
        build: '1291'
      });
    }
    
    throw new functions.https.HttpsError('internal', error.message);
  }
});

/**
 * Gera o link de onboarding para o Stripe Connect
 */
exports.createStripeOnboardingLink = functions.https.onCall(async (data, context) => {
  const stripe = require('stripe')(getStripeSecret());
  const { accountId, refreshUrl, returnUrl } = data;

  if (!accountId) throw new functions.https.HttpsError('invalid-argument', 'AccountId é obrigatório.');

  try {
    const accountLink = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: refreshUrl || 'https://acucaradasencomendas.com.br/stripe-refresh',
      return_url: returnUrl || 'https://acucaradasencomendas.com.br/stripe-success',
      type: 'account_onboarding',
    });

    return { url: accountLink.url };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao criar link de onboarding:', error);
    throw new functions.https.HttpsError('internal', error.message);
  }
});

exports.syncStripeAccountStatus = functions.https.onCall(async (data, context) => {
  const stripe = require('stripe')(getStripeSecret());
  const uid = context.auth.uid;
  const { accountId } = data;

  if (!uid) throw new functions.https.HttpsError('unauthenticated', 'Precisa estar logado.');
  if (!accountId) throw new functions.https.HttpsError('invalid-argument', 'AccountId é obrigatório.');

  try {
    // PASSO 1: Validar que o documento users/{uid} existe
    const userRef = db.collection('users').doc(uid);
    const userDoc = await userRef.get();
    
    if (!userDoc.exists()) {
      console.warn('[FS_GUARD] syncStripeAccountStatus: Document users/{uid} does not exist', { uid, accountId });
      // Fallback: Não sincronizar se documento não existe
      console.log('[FALLBACK] syncStripeAccountStatus: Documento não existe, retornando vazio');
      return { synced: false, reason: 'document_not_found' };
    }
    
    // PASSO 2: Buscar status no Stripe
    const account = await stripe.accounts.retrieve(accountId);
    
    const updates = {
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      detailsSubmitted: account.details_submitted,
      stripeRequirementsDue: account.requirements?.currently_due || [],
      stripeLastSyncAt: admin.firestore.FieldValue.serverTimestamp(),
      stripeOnboardingStatus: account.details_submitted ? (account.payouts_enabled ? 'approved' : 'pending') : 'started'
    };

    // PASSO 3: Atualizar documento com segurança
    try {
      await userRef.update(updates);
    } catch (updateError) {
      if (updateError.code === 'permission-denied') {
        console.error('[FS_PERMISSION_DENIED] syncStripeAccountStatus.update', {
          uid,
          path: `users/${uid}`,
          operation: 'update',
          error: updateError.message,
          code: updateError.code,
          build: '1291'
        });
        // Fallback: Retornar status mesmo que update falhe
        console.warn('[FALLBACK] syncStripeAccountStatus: Retornando updates apesar de erro de permissão');
        return { ...updates, updateFailed: true, reason: 'permission_denied' };
      } else {
        throw updateError;
      }
    }

    return { ...updates, synced: true };
  } catch (error) {
    console.error('❌ [Stripe] Erro ao sincronizar conta:', error);
    
    if (error.code === 'permission-denied') {
      console.error('[FS_PERMISSION_DENIED] syncStripeAccountStatus.main', {
        uid,
        path: `users/${uid}`,
        operation: 'syncStripeAccountStatus',
        message: error?.message,
        code: error?.code,
        build: '1291'
      });
    }
    
    throw new functions.https.HttpsError('internal', error.message);
  }
});

// ======================================================
// 🛡️ GERENCIAMENTO DE ROLES
// ======================================================

exports.setUserRole = functions.https.onCall(async (data, context) => {
  await validateAdmin(context.auth.uid);

  const { targetUid, newRole } = data;
  const validRoles = ['customer', 'producer', 'courier', 'admin'];

  if (!targetUid || !validRoles.includes(newRole)) {
    throw new functions.https.HttpsError('invalid-argument', 'UID ou role inválido.');
  }

  await db.collection('users').doc(targetUid).update({
    role: newRole,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  await db.collection('security_logs').add({
    uid: targetUid,
    action: 'ROLE_UPDATE',
    newRole: newRole,
    adminUid: context.auth.uid,
    timestamp: admin.firestore.FieldValue.serverTimestamp()
  });

  return { success: true, message: `Role atualizada para ${newRole}` };
});

// ======================================================
// 🔗 MOTORES DE SEGURANÇA
// ======================================================

exports.rateLimitOrdersAdaptive = functions.firestore
  .document('orders/{orderId}')
  .onCreate(async (snap, context) => {
    const data = snap.data();
    const uid = data.userId;
    if (!uid) return null;

    const config = await getSystemConfig();
    const oneMinuteAgo = new Date(Date.now() - 60000);
    
    const recentOrders = await db.collection('orders')
      .where('userId', '==', uid)
      .where('createdAt', '>', oneMinuteAgo)
      .get();

    if (recentOrders.size > config.orderRateLimit) {
      return updateRiskScore(uid, config.orderSpamWeight, 'DYNAMIC_RATE_LIMIT_EXCEEDED');
    }
    
    return null;
  });

async function updateRiskScore(uid, points, reason) {
  const userRef = db.collection('users').doc(uid);
  return db.runTransaction(async (transaction) => {
    const userDoc = await transaction.get(userRef);
    const userData = userDoc.data() || {};
    let currentScore = userData.riskScore || 0;
    let newScore = Math.min(Math.max(currentScore + points, 0), 100);
    let newStatus = newScore > 60 ? 'blocked' : (newScore > 30 ? 'suspicious' : 'active');
    
    transaction.update(userRef, { 
      riskScore: newScore, 
      status: newStatus, 
      lastScoreUpdate: admin.firestore.FieldValue.serverTimestamp() 
    });
    
    await db.collection('security_logs').add({
      uid, reason, points, newScore, timestamp: admin.firestore.FieldValue.serverTimestamp()
    });

    // Se mudou de status, gera explicação automática
    if (newStatus !== (userData.status || 'active')) {
      await generateDecisionExplanation(uid);
    }

    return { uid, newScore, newStatus };
  });
}

// ======================================================
// 🍰 AUTOMAÇÃO DE VENDAS (DAEMON)
// ======================================================

/**
 * Helper para enviar notificação via OneSignal REST API
 */
async function sendOneSignalNotification(userId, title, message, data = {}) {
  const https = require('https');
  
  // Obter chaves das configurações do Firebase
  const ONESIGNAL_APP_ID = functions.config().onesignal?.app_id;
  const ONESIGNAL_REST_KEY = functions.config().onesignal?.rest_key;

  if (!ONESIGNAL_APP_ID || !ONESIGNAL_REST_KEY) {
    console.warn('⚠️ [Automation] OneSignal keys não configuradas no Firebase Functions');
    return false;
  }

  const payload = JSON.stringify({
    app_id: ONESIGNAL_APP_ID,
    include_external_user_ids: [userId],
    headings: { en: title, pt: title },
    contents: { en: message, pt: message },
    data: data
  });

  const options = {
    hostname: 'onesignal.com',
    path: '/api/v1/notifications',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Authorization': `Basic ${ONESIGNAL_REST_KEY}`
    }
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', (e) => {
      console.error(`❌ [OneSignal] Erro: ${e.message}`);
      resolve(false);
    });
    req.write(payload);
    req.end();
  });
}

/**
 * Daemon de Automação de Vendas: Roda a cada 5 minutos
 * Processa carrinhos abandonados, falhas de pagamento e promoções
 */
exports.checkSalesAutomation = functions.pubsub.schedule('every 5 minutes').onRun(async (context) => {
  const now = new Date();
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
  const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000);

  let processed = 0;
  let sent = 0;
  let errors = 0;

  try {
    // 1. Buscar CHECKOUT_STARTED pendentes (Carrinho Abandonado)
    const abandonedSnap = await db.collection('sales_automation_events')
      .where('eventType', '==', 'CHECKOUT_STARTED')
      .where('status', '==', 'pending')
      .where('triggeredAt', '<=', tenMinutesAgo)
      .get();

    for (const doc of abandonedSnap.docs) {
      processed++;
      const event = doc.data();
      
      // Anti-spam: Verificar se já recebeu notificação nas últimas 12h
      const recentSentSnap = await db.collection('sales_automation_events')
        .where('userId', '==', event.userId)
        .where('status', '==', 'sent')
        .where('triggeredAt', '>=', twelveHoursAgo)
        .limit(1)
        .get();

      if (!recentSentSnap.empty) {
        await doc.ref.update({ status: 'skipped', reason: 'anti-spam' });
        continue;
      }

      // Enviar Notificação
      const success = await sendOneSignalNotification(
        event.userId,
        "🍰 Seu pedido está te esperando",
        "Finalize agora antes que acabe seu doce favorito!",
        { type: 'CART_RECOVERY', eventId: doc.id }
      );

      if (success) {
        await doc.ref.update({ status: 'sent', processedAt: admin.firestore.FieldValue.serverTimestamp() });
        sent++;
      } else {
        await doc.ref.update({ status: 'failed' });
        errors++;
      }
    }

    // 2. Buscar PAYMENT_FAILED pendentes (Recuperação de Venda)
    const failedPaymentSnap = await db.collection('sales_automation_events')
      .where('eventType', '==', 'PAYMENT_FAILED')
      .where('status', '==', 'pending')
      .get();

    for (const doc of failedPaymentSnap.docs) {
      processed++;
      const event = doc.data();

      // Enviar Notificação de Recuperação de Pagamento
      const success = await sendOneSignalNotification(
        event.userId,
        "⚠️ Problema no seu pagamento",
        "Houve um erro no seu pagamento. Tente novamente com outro cartão ou PIX.",
        { type: 'PAYMENT_RECOVERY', eventId: doc.id }
      );

      if (success) {
        await doc.ref.update({ status: 'sent', processedAt: admin.firestore.FieldValue.serverTimestamp() });
        sent++;
      } else {
        await doc.ref.update({ status: 'failed' });
        errors++;
      }
    }

    // 3. Registrar execução do Daemon
    await db.collection('sales_automation_runs').add({
      executedAt: admin.firestore.FieldValue.serverTimestamp(),
      processed,
      sent,
      errors
    });

    console.info(`✅ [Automation-Daemon] Executado: ${processed} processados, ${sent} enviados.`);
    return { success: true, processed, sent };
  } catch (error) {
    console.error('❌ [Automation-Daemon] Erro crítico:', error);
    return { success: false, error: error.message };
  }
});

// ======================================================
// 🔬 DIAGNÓSTICO TEMPORÁRIO — request.auth proof (read-only)
// ======================================================

/**
 * Callable de diagnóstico: expõe o que o backend Firebase vê em context.auth.
 * Não altera dados. Remover após encerrar a investigação permission-denied.
 */
exports.debugAuthContext = functions.https.onCall(async (data, context) => {
  return {
    authExists: !!context.auth,
    authUid: context.auth?.uid ?? null,
    email: context.auth?.token?.email ?? null,
    projectId: process.env.GCLOUD_PROJECT || 'acucaradas-encomendas',
    timestamp: new Date().toISOString(),
  };
});

// M270 — atomic modality reapproval decision (Admin SDK). Minimal export only.
const {
  decideModalityChangeRequest: decideModalityChangeRequestFn,
} = require('./modalityChangeDecision');
exports.decideModalityChangeRequest = decideModalityChangeRequestFn;

// M275 — generation-bound secure modality document read (Admin SDK). Minimal export only.
const {
  secureModalityDocumentRead: secureModalityDocumentReadFn,
} = require('./modalityDocumentSecureRead');
exports.secureModalityDocumentRead = secureModalityDocumentReadFn;

// M285 — privileged electric_bicycle classification decision (Admin SDK). Minimal export only.
const {
  decideElectricBicycleClassification: decideElectricBicycleClassificationFn,
} = require('./electricBicycleClassificationDecision');
exports.decideElectricBicycleClassification = decideElectricBicycleClassificationFn;

// M288 — generation-bound secure initial-registration selfie read (Admin SDK). Minimal export only.
const {
  secureInitialRegistrationDocumentRead: secureInitialRegistrationDocumentReadFn,
} = require('./initialRegistrationDocumentRead');
exports.secureInitialRegistrationDocumentRead = secureInitialRegistrationDocumentReadFn;

// M295 — generation-bound cadastral selfie read for electric modality proposals (Admin SDK).
const {
  secureModalityProposalSelfieRead: secureModalityProposalSelfieReadFn,
} = require('./secureModalityProposalSelfieRead');
exports.secureModalityProposalSelfieRead = secureModalityProposalSelfieReadFn;

// M296 — privileged classification of proposed electric_bicycle on modality requests.
const {
  decideElectricBicycleModalityProposalClassification:
    decideElectricBicycleModalityProposalClassificationFn,
} = require('./electricBicycleModalityProposalClassification');
exports.decideElectricBicycleModalityProposalClassification =
  decideElectricBicycleModalityProposalClassificationFn;
// M299/M327 — privileged operational authorization for initial electric_bicycle eligibility.
const {
  authorizeElectricBicycleOperationalEligibility:
    authorizeElectricBicycleOperationalEligibilityFn,
} = require('./electricBicycleOperationalAuthorization');
exports.authorizeElectricBicycleOperationalEligibility =
  authorizeElectricBicycleOperationalEligibilityFn;
