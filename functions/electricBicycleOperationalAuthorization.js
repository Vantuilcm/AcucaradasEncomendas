/**
 * M299 — Privileged operational authorization for electric_bicycle (initial source only).
 * Distinct from M285/M289 classification. Does not initialize Admin SDK.
 * Transition auth lives in modalityChangeDecision.js electric branch.
 */
'use strict';

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

const {
  CRITERIA_VERSION,
  canonicalizeVehicleIdentity,
  cloneTechnicalDeclaration,
  vehicleIdentitiesEqual,
  verifyReviewedSelfieAgainstDriver,
  cloneReviewedSelfieEvidence,
} = require('./electricBicycleClassificationDecision');

const {
  technicalDeclarationFingerprint,
} = require('./secureModalityProposalSelfieRead');

const {
  parseInitialRegistrationFaceReference,
  assertCanonicalInitialFacePath,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
} = require('./initialRegistrationDocumentRead');

const ALLOWED_INPUT_KEYS = new Set([
  'driverId',
  'decisionId',
  'source',
  'expectedVehicleIdentity',
  'expectedTechnicalDeclaration',
  'expectedClassificationDecisionId',
]);

const ACTIVE_ORDER_STATUSES = new Set(['ready', 'delivering']);
const OPS_STORAGE_LOCK_COLLECTION = 'electric_ops_storage_locks';

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function rejectUnexpectedInputFields(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw httpsError('invalid-argument', 'Invalid payload');
  }
  for (const key of Object.keys(data)) {
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected field: ${key}`);
    }
  }
}

function assertAdminAuthorized(adminData) {
  if (!adminData || adminData.role !== 'admin') {
    throw httpsError('permission-denied', 'Administrative authority required');
  }
  if (adminData.status === 'blocked') {
    throw httpsError('permission-denied', 'Administrator blocked');
  }
}

function assertFingerprintHex(fp) {
  return typeof fp === 'string' && /^[a-f0-9]{64}$/.test(fp);
}

function buildOperationalMarker({
  decisionId,
  source,
  sourceId,
  vehicleIdentity,
  declarationFingerprint,
  classificationDecisionId,
  authorizedBy,
  authorizedAt,
  boundTechnicalDeclaration,
}) {
  return {
    decisionId,
    source,
    sourceId,
    vehicleIdentity,
    declarationFingerprint,
    classificationDecisionId,
    criteriaVersion: CRITERIA_VERSION,
    authorizedBy,
    authorizedAt,
    boundTechnicalDeclaration,
  };
}

function operationalMarkerValidAgainstDriver(marker, driver) {
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false;
  if (marker.criteriaVersion !== CRITERIA_VERSION) return false;
  if (marker.source !== 'initial' && marker.source !== 'modality_request') return false;
  if (typeof marker.decisionId !== 'string' || !marker.decisionId) return false;
  if (typeof marker.sourceId !== 'string' || !marker.sourceId) return false;
  if (typeof marker.classificationDecisionId !== 'string' || !marker.classificationDecisionId) {
    return false;
  }
  if (!assertFingerprintHex(marker.declarationFingerprint)) return false;
  if (!marker.vehicleIdentity || marker.vehicleIdentity.type !== 'electric_bicycle') return false;
  if (!driver || !driver.vehicle) return false;
  let liveIdentity;
  try {
    liveIdentity = canonicalizeVehicleIdentity(driver.vehicle);
  } catch (_) {
    return false;
  }
  if (!vehicleIdentitiesEqual(marker.vehicleIdentity, liveIdentity)) return false;
  if (!driver.electricBicycleTechnicalDeclaration) return false;
  if (
    JSON.stringify(marker.boundTechnicalDeclaration) !==
    JSON.stringify(driver.electricBicycleTechnicalDeclaration)
  ) {
    return false;
  }
  const liveFp = technicalDeclarationFingerprint(driver.electricBicycleTechnicalDeclaration);
  if (liveFp !== marker.declarationFingerprint) return false;

  if (marker.source === 'initial') {
    const c = driver.electricBicycleClassification;
    if (!c || c.decision !== 'approved') return false;
    if (c.decisionId !== marker.classificationDecisionId) return false;
  }
  return true;
}

function orderAssignedToDriver(order, driverId, driverUserId) {
  if (!order || typeof order !== 'object') return false;
  const ids = [];
  if (order.deliveryDriver && typeof order.deliveryDriver === 'object' && order.deliveryDriver.id) {
    ids.push(String(order.deliveryDriver.id));
  }
  if (order.deliveryDriverId) ids.push(String(order.deliveryDriverId));
  if (order.courierId) ids.push(String(order.courierId));
  if (ids.length === 0) return false;
  const match = ids.some((id) => id === driverId || (driverUserId && id === driverUserId));
  if (!match) return false;
  // Fail-closed on contradictory aliases that point to different parties.
  const unique = [...new Set(ids)];
  if (unique.length > 1) {
    const onlySelf = unique.every((id) => id === driverId || id === driverUserId);
    if (!onlySelf) return true; // treat as assigned-conflict for blocker
  }
  return true;
}

function isActiveAssignedOrder(order, driverId, driverUserId) {
  if (!ACTIVE_ORDER_STATUSES.has(order.status)) return false;
  return orderAssignedToDriver(order, driverId, driverUserId);
}

/**
 * Query + re-get inside transaction for active deliveries.
 * @param {FirebaseFirestore.Transaction} tx
 * @param {FirebaseFirestore.Firestore} db
 */
async function assertNoActiveOrdersInTxn(tx, db, driverId, driverUserId) {
  const ordersCol = db.collection('orders');
  const snaps = [];
  // Nested deliveryDriver.id
  snaps.push(
    await tx.get(ordersCol.where('deliveryDriver.id', '==', driverId).where('status', 'in', ['ready', 'delivering']))
  );
  snaps.push(
    await tx.get(ordersCol.where('deliveryDriverId', '==', driverId).where('status', 'in', ['ready', 'delivering']))
  );
  if (driverUserId && driverUserId !== driverId) {
    snaps.push(
      await tx.get(
        ordersCol.where('deliveryDriverId', '==', driverUserId).where('status', 'in', ['ready', 'delivering'])
      )
    );
    snaps.push(
      await tx.get(ordersCol.where('courierId', '==', driverUserId).where('status', 'in', ['ready', 'delivering']))
    );
  }
  snaps.push(
    await tx.get(ordersCol.where('courierId', '==', driverId).where('status', 'in', ['ready', 'delivering']))
  );

  const seen = new Set();
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      const data = doc.data() || {};
      if (isActiveAssignedOrder(data, driverId, driverUserId)) {
        throw httpsError('failed-precondition', 'Active delivery blocks operational authorization');
      }
    }
  }
}

async function authorizeElectricBicycleOperationalEligibilityCore(db, input, deps = {}) {
  const {
    uid,
    driverId,
    decisionId,
    source,
    expectedVehicleIdentity,
    expectedTechnicalDeclaration,
    expectedClassificationDecisionId,
  } = input;

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (source !== 'initial') {
    throw httpsError('invalid-argument', 'Only source=initial supported by this callable');
  }
  if (!driverId || typeof driverId !== 'string') {
    throw httpsError('invalid-argument', 'driverId required');
  }
  if (!decisionId || typeof decisionId !== 'string') {
    throw httpsError('invalid-argument', 'decisionId required');
  }
  if (!expectedClassificationDecisionId || typeof expectedClassificationDecisionId !== 'string') {
    throw httpsError('invalid-argument', 'expectedClassificationDecisionId required');
  }

  const expectedDecl = cloneTechnicalDeclaration(expectedTechnicalDeclaration);
  const expectedIdentity = canonicalizeVehicleIdentity(expectedVehicleIdentity);
  if (expectedIdentity.type !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Expected identity must be electric_bicycle');
  }

  const driverRef = db.collection('delivery_drivers').doc(driverId);
  const adminUserRef = db.collection('users').doc(uid);

  // Storage re-stat BEFORE txn (Storage ⊄ Firestore txn).
  const preDriverSnap = await driverRef.get();
  if (!preDriverSnap.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  const preDriver = preDriverSnap.data() || {};

  // Idempotent replay: same decisionId already present → return without rewriting revoked-absent.
  const existingMarker = preDriver.electricBicycleOperationalAuthorization;
  if (
    existingMarker &&
    typeof existingMarker === 'object' &&
    existingMarker.decisionId === decisionId &&
    existingMarker.source === 'initial'
  ) {
    return {
      idempotent: true,
      driverId,
      decisionId,
      source: 'initial',
      status: preDriver.status,
    };
  }
  if (existingMarker && typeof existingMarker === 'object') {
    throw httpsError('failed-precondition', 'Operational authorization already present');
  }

  const classification = preDriver.electricBicycleClassification;
  if (!classification || classification.decision !== 'approved') {
    throw httpsError('failed-precondition', 'Approved initial classification required');
  }
  if (classification.decisionId !== expectedClassificationDecisionId) {
    throw httpsError('failed-precondition', 'Classification decisionId mismatch');
  }
  if (classification.criteriaVersion !== CRITERIA_VERSION) {
    throw httpsError('failed-precondition', 'Classification criteriaVersion mismatch');
  }

  const liveIdentity = canonicalizeVehicleIdentity(preDriver.vehicle);
  if (!vehicleIdentitiesEqual(liveIdentity, expectedIdentity)) {
    throw httpsError('failed-precondition', 'Vehicle identity diverged');
  }
  if (
    classification.analyzedVehicleIdentity &&
    !vehicleIdentitiesEqual(liveIdentity, canonicalizeVehicleIdentity(classification.analyzedVehicleIdentity))
  ) {
    throw httpsError('failed-precondition', 'Classification vehicle identity stale');
  }

  if (!preDriver.electricBicycleTechnicalDeclaration) {
    throw httpsError('failed-precondition', 'Technical declaration missing');
  }
  const liveDecl = cloneTechnicalDeclaration(preDriver.electricBicycleTechnicalDeclaration);
  if (JSON.stringify(liveDecl) !== JSON.stringify(expectedDecl)) {
    throw httpsError('failed-precondition', 'Technical declaration diverged from expected');
  }
  if (
    classification.technicalDeclaration &&
    JSON.stringify(cloneTechnicalDeclaration(classification.technicalDeclaration)) !==
      JSON.stringify(liveDecl)
  ) {
    throw httpsError('failed-precondition', 'Declaration diverged from classification record');
  }

  const declarationFingerprint = technicalDeclarationFingerprint(liveDecl);
  if (!assertFingerprintHex(declarationFingerprint)) {
    throw httpsError('internal', 'Fingerprint generation failed');
  }

  // Bind selfie evidence from classification; re-stat live generation.
  const evidenceRaw = classification.reviewedSelfieEvidence;
  if (!evidenceRaw || typeof evidenceRaw !== 'object') {
    throw httpsError('failed-precondition', 'Classification selfie evidence missing');
  }
  const reviewed = cloneReviewedSelfieEvidence({
    storagePath: evidenceRaw.storagePath,
    contentGeneration: generationToString(evidenceRaw.contentGeneration),
  });
  await verifyReviewedSelfieAgainstDriver(preDriver, reviewed, deps);

  // Canonical path check vs owner.
  const faceRef =
    preDriver.documents && typeof preDriver.documents.faceImage === 'string'
      ? preDriver.documents.faceImage.trim()
      : '';
  if (!faceRef) {
    throw httpsError('failed-precondition', 'Selfie required');
  }
  let trustedBucket;
  try {
    trustedBucket = admin.storage().bucket().name;
  } catch (_) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unavailable');
  }
  const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
  assertCanonicalInitialFacePath(parsed.objectPath, preDriver.userId);
  assertGenerationPrecisionForInstalledSdk(reviewed.contentGeneration);

  const ownerUserId = preDriver.userId;
  if (!ownerUserId || typeof ownerUserId !== 'string') {
    throw httpsError('failed-precondition', 'Driver ownership missing');
  }
  if (ownerUserId === uid) {
    throw httpsError('permission-denied', 'Self-authorization forbidden');
  }

  const result = await db.runTransaction(async (tx) => {
    const [adminSnap, driverSnap] = await Promise.all([tx.get(adminUserRef), tx.get(driverRef)]);
    if (!adminSnap.exists) {
      throw httpsError('permission-denied', 'Administrative identity missing');
    }
    assertAdminAuthorized(adminSnap.data() || {});

    if (!driverSnap.exists) {
      throw httpsError('not-found', 'Driver registration not found');
    }
    const driver = driverSnap.data() || {};

    const markerNow = driver.electricBicycleOperationalAuthorization;
    if (
      markerNow &&
      typeof markerNow === 'object' &&
      markerNow.decisionId === decisionId &&
      markerNow.source === 'initial'
    ) {
      return {
        idempotent: true,
        driverId,
        decisionId,
        source: 'initial',
        status: driver.status,
      };
    }
    if (markerNow && typeof markerNow === 'object') {
      throw httpsError('failed-precondition', 'Operational authorization already present');
    }

    const c = driver.electricBicycleClassification;
    if (!c || c.decision !== 'approved' || c.decisionId !== expectedClassificationDecisionId) {
      throw httpsError('failed-precondition', 'Approved classification required in transaction');
    }

    const txnIdentity = canonicalizeVehicleIdentity(driver.vehicle);
    if (!vehicleIdentitiesEqual(txnIdentity, expectedIdentity)) {
      throw httpsError('failed-precondition', 'Vehicle identity changed during authorization');
    }
    if (!driver.electricBicycleTechnicalDeclaration) {
      throw httpsError('failed-precondition', 'Technical declaration missing in transaction');
    }
    const txnDecl = cloneTechnicalDeclaration(driver.electricBicycleTechnicalDeclaration);
    if (JSON.stringify(txnDecl) !== JSON.stringify(expectedDecl)) {
      throw httpsError('failed-precondition', 'Technical declaration changed during authorization');
    }
    if (driver.userId !== ownerUserId) {
      throw httpsError('failed-precondition', 'Driver ownership changed');
    }
    if (driver.status === 'blocked') {
      throw httpsError('failed-precondition', 'Driver blocked');
    }

    await assertNoActiveOrdersInTxn(tx, db, driverId, ownerUserId);

    const nowIso = new Date().toISOString();
    const marker = buildOperationalMarker({
      decisionId,
      source: 'initial',
      sourceId: driverId,
      vehicleIdentity: txnIdentity,
      declarationFingerprint,
      classificationDecisionId: expectedClassificationDecisionId,
      authorizedBy: uid,
      authorizedAt: nowIso,
      boundTechnicalDeclaration: txnDecl,
    });

    const update = {
      electricBicycleOperationalAuthorization: marker,
      updatedAt: nowIso,
    };
    // Activate pending → active only; never flip availability offline→online.
    if (driver.status === 'pending') {
      update.status = 'active';
    }

    tx.update(driverRef, update);

    const storageLockRef = db.collection(OPS_STORAGE_LOCK_COLLECTION).doc(ownerUserId);
    tx.set(storageLockRef, {
      driverId,
      authorized: true,
      decisionId,
      source: 'initial',
      lockedAt: nowIso,
    });

    return {
      idempotent: false,
      driverId,
      decisionId,
      source: 'initial',
      status: update.status || driver.status,
      authorizedAt: nowIso,
    };
  });

  return result;
}

const authorizeElectricBicycleOperationalEligibility = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  rejectUnexpectedInputFields(data || {});
  const db = admin.firestore();
  return authorizeElectricBicycleOperationalEligibilityCore(db, {
    uid: context.auth.uid,
    driverId: data && data.driverId,
    decisionId: data && data.decisionId,
    source: data && data.source,
    expectedVehicleIdentity: data && data.expectedVehicleIdentity,
    expectedTechnicalDeclaration: data && data.expectedTechnicalDeclaration,
    expectedClassificationDecisionId: data && data.expectedClassificationDecisionId,
  });
});

module.exports = {
  authorizeElectricBicycleOperationalEligibility,
  authorizeElectricBicycleOperationalEligibilityCore,
  buildOperationalMarker,
  operationalMarkerValidAgainstDriver,
  assertNoActiveOrdersInTxn,
  isActiveAssignedOrder,
  orderAssignedToDriver,
  OPS_STORAGE_LOCK_COLLECTION,
  ACTIVE_ORDER_STATUSES,
  ALLOWED_INPUT_KEYS,
};
