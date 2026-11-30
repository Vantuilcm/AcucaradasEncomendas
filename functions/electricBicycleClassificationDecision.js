/**
 * M285 — Privileged administrative electric_bicycle classification decision (callable).
 * Product: M283 acceptance (CONTRAN_996_2023_COMMON_EBIKE_V1). Record lock: M284.
 * Does not initialize Admin SDK (entrypoint owns init). No activation / financial side effects.
 * Does not modify modalityChangeDecision (M273) or modalityDocumentSecureRead (M275).
 */
'use strict';

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

// Reuse M288 path/URL/generation helpers without modifying that module (byte-preserved).
const {
  parseInitialRegistrationFaceReference,
  assertCanonicalInitialFacePath,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
} = require('./initialRegistrationDocumentRead');

const CRITERIA_VERSION = 'CONTRAN_996_2023_COMMON_EBIKE_V1';
const REVIEWED_SELFIE_DOC_KEY = 'faceImage';
const REVIEWED_EVIDENCE_INPUT_KEYS = new Set(['storagePath', 'contentGeneration']);
const ALLOWED_DECISIONS = new Set(['approve', 'reject']);
const TERMINAL_DECISIONS = new Set(['approved', 'rejected']);
const TECH_KEYS = [
  'twoWheels',
  'auxiliaryMotorNominalPowerWattsMax',
  'pedalAssist',
  'electricAssistSpeedLimitKmh',
  'noManualPropulsionThrottle',
  'walkAssistModeMaxKmh',
];
const VEHICLE_IDENTITY_KEYS = ['type', 'brand', 'model', 'year', 'color'];
const FORBIDDEN_INPUT_KEYS = new Set([
  'status',
  'reviewedBy',
  'reviewedAt',
  'vehicle',
  'vehicleType',
  'availability',
  'isAvailable',
  'isOnline',
  'userId',
  'deliveryDriverId',
  'courierId',
  'rating',
  'totalDeliveries',
  'totalEarnings',
  'paymentIntentId',
  'criteriaVersion',
  'electricBicycleClassification',
]);

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function isBlockedStatus(status) {
  return status === 'blocked' || status === 'revoked';
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpsError('invalid-argument', `${label} must be an object`);
  }
}

function assertNoForbiddenInputKeys(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw httpsError('invalid-argument', 'payload must be an object');
  }
  for (const key of Object.keys(data)) {
    if (FORBIDDEN_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected field forbidden: ${key}`);
    }
  }
}

function canonicalizeVehicleIdentity(vehicle) {
  if (!vehicle || typeof vehicle !== 'object' || Array.isArray(vehicle)) {
    throw httpsError('failed-precondition', 'Driver vehicle identity missing');
  }
  if (vehicle.type !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Driver modality is not electric_bicycle');
  }
  const out = {};
  for (const key of VEHICLE_IDENTITY_KEYS) {
    if (!(key in vehicle)) {
      throw httpsError('failed-precondition', `Vehicle identity missing field: ${key}`);
    }
    const val = vehicle[key];
    if (key === 'year') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw httpsError('failed-precondition', 'Vehicle year invalid');
      }
      out.year = val;
    } else if (typeof val !== 'string') {
      throw httpsError('failed-precondition', `Vehicle ${key} invalid`);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function vehicleIdentitiesEqual(a, b) {
  if (!a || !b) return false;
  return VEHICLE_IDENTITY_KEYS.every((k) => a[k] === b[k]);
}

function cloneTechnicalDeclaration(raw) {
  assertPlainObject(raw, 'technicalDeclaration');
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (!TECH_KEYS.includes(k)) {
      throw httpsError('invalid-argument', `Unexpected technicalDeclaration field: ${k}`);
    }
  }
  for (const required of [
    'twoWheels',
    'auxiliaryMotorNominalPowerWattsMax',
    'pedalAssist',
    'electricAssistSpeedLimitKmh',
    'noManualPropulsionThrottle',
  ]) {
    if (!(required in raw)) {
      throw httpsError('invalid-argument', `technicalDeclaration incomplete: ${required}`);
    }
  }
  const out = {
    twoWheels: raw.twoWheels,
    auxiliaryMotorNominalPowerWattsMax: raw.auxiliaryMotorNominalPowerWattsMax,
    pedalAssist: raw.pedalAssist,
    electricAssistSpeedLimitKmh: raw.electricAssistSpeedLimitKmh,
    noManualPropulsionThrottle: raw.noManualPropulsionThrottle,
  };
  if ('walkAssistModeMaxKmh' in raw) {
    out.walkAssistModeMaxKmh = raw.walkAssistModeMaxKmh;
  }
  return out;
}

function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw httpsError('invalid-argument', `${label} invalid`);
  }
}

/**
 * Returns true if declaration qualifies for approve under CONTRAN_996_2023_COMMON_EBIKE_V1.
 * Throws invalid-argument for malformed types; returns false for well-typed non-qualifying values.
 */
function technicalDeclarationQualifies(decl) {
  if (typeof decl.twoWheels !== 'boolean') {
    throw httpsError('invalid-argument', 'twoWheels invalid');
  }
  if (typeof decl.pedalAssist !== 'boolean') {
    throw httpsError('invalid-argument', 'pedalAssist invalid');
  }
  if (typeof decl.noManualPropulsionThrottle !== 'boolean') {
    throw httpsError('invalid-argument', 'noManualPropulsionThrottle invalid');
  }
  assertFiniteNumber(decl.auxiliaryMotorNominalPowerWattsMax, 'auxiliaryMotorNominalPowerWattsMax');
  assertFiniteNumber(decl.electricAssistSpeedLimitKmh, 'electricAssistSpeedLimitKmh');
  if ('walkAssistModeMaxKmh' in decl) {
    assertFiniteNumber(decl.walkAssistModeMaxKmh, 'walkAssistModeMaxKmh');
  }

  if (decl.twoWheels !== true) return false;
  if (decl.pedalAssist !== true) return false;
  if (decl.noManualPropulsionThrottle !== true) return false;
  if (decl.auxiliaryMotorNominalPowerWattsMax < 0) return false;
  if (decl.auxiliaryMotorNominalPowerWattsMax > 1000) return false;
  if (decl.electricAssistSpeedLimitKmh < 0) return false;
  if (decl.electricAssistSpeedLimitKmh > 32) return false;
  if ('walkAssistModeMaxKmh' in decl) {
    if (decl.walkAssistModeMaxKmh < 0) return false;
    if (decl.walkAssistModeMaxKmh > 6) return false;
  }
  return true;
}

function assertCpfSelfiePresent(driver) {
  if (typeof driver.cpf !== 'string' || driver.cpf.trim().length === 0) {
    throw httpsError('failed-precondition', 'CPF required');
  }
  const docs = driver.documents;
  if (!docs || typeof docs !== 'object' || Array.isArray(docs)) {
    throw httpsError('failed-precondition', 'Selfie required');
  }
  if (typeof docs.faceImage !== 'string' || docs.faceImage.trim().length === 0) {
    throw httpsError('failed-precondition', 'Selfie required');
  }
}

function resolveTrustedBucketName() {
  let bucket;
  try {
    bucket = admin.storage().bucket();
  } catch (_) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unavailable');
  }
  if (!bucket || typeof bucket.name !== 'string' || !bucket.name) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unresolved');
  }
  return bucket.name;
}

/**
 * Admin attestation of M288-reviewed selfie identity (client echo).
 * Authoritative object identity is revalidated server-side against live Storage.
 */
function cloneReviewedSelfieEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw httpsError('invalid-argument', 'reviewedSelfieEvidence required');
  }
  for (const key of Object.keys(raw)) {
    if (!REVIEWED_EVIDENCE_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected reviewedSelfieEvidence field: ${key}`);
    }
  }
  if (typeof raw.storagePath !== 'string' || raw.storagePath.trim().length === 0) {
    throw httpsError('invalid-argument', 'reviewedSelfieEvidence.storagePath required');
  }
  if (typeof raw.contentGeneration !== 'string' || raw.contentGeneration.trim().length === 0) {
    throw httpsError('invalid-argument', 'reviewedSelfieEvidence.contentGeneration required');
  }
  const storagePath = raw.storagePath.trim().replace(/^\/+/, '');
  if (storagePath.includes('\0') || storagePath.includes('..') || storagePath.includes('\\')) {
    throw httpsError('invalid-argument', 'reviewedSelfieEvidence.storagePath invalid');
  }
  const contentGeneration = assertGenerationPrecisionForInstalledSdk(
    generationToString(raw.contentGeneration.trim())
  );
  return { storagePath, contentGeneration };
}

function reviewedSelfieEvidenceEqual(a, b) {
  if (!a || !b) return false;
  return a.storagePath === b.storagePath && a.contentGeneration === b.contentGeneration;
}

async function liveGetObjectGeneration({ objectPath }) {
  let bucket;
  try {
    bucket = admin.storage().bucket();
  } catch (_) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unavailable');
  }
  if (!bucket || typeof bucket.name !== 'string' || !bucket.name) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unresolved');
  }
  const file = bucket.file(objectPath);
  let meta;
  try {
    const [m] = await file.getMetadata();
    meta = m;
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Reviewed selfie object missing or unavailable');
    }
    if (code === 408 || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
      throw httpsError('deadline-exceeded', 'Storage metadata timeout');
    }
    throw httpsError('unavailable', 'Storage metadata verification failed');
  }
  if (!meta || typeof meta !== 'object') {
    throw httpsError('unavailable', 'Storage metadata response invalid');
  }
  if (meta.bucket && meta.bucket !== bucket.name) {
    throw httpsError('failed-precondition', 'Object bucket mismatch');
  }
  const liveGen = generationToString(meta.generation);
  if (!liveGen) {
    throw httpsError('failed-precondition', 'Storage object generation missing or unavailable');
  }
  const safeGeneration = assertGenerationPrecisionForInstalledSdk(liveGen);
  const contentType = typeof meta.contentType === 'string' ? meta.contentType : '';
  if (!contentType.startsWith('image/')) {
    throw httpsError('failed-precondition', 'Unsupported selfie contentType');
  }
  return {
    bucket: bucket.name,
    storagePath: objectPath,
    contentGeneration: safeGeneration,
    contentType,
  };
}

/**
 * Bind approve decision to M288-reviewed selfie path+generation.
 * Rejects G1-reviewed/G2-live divergence. No latest fallback.
 */
async function verifyReviewedSelfieAgainstDriver(driver, reviewed, deps = {}) {
  const resolveBucket =
    typeof deps.resolveTrustedBucketName === 'function'
      ? deps.resolveTrustedBucketName
      : resolveTrustedBucketName;
  const getLiveGeneration =
    typeof deps.getLiveObjectGeneration === 'function'
      ? deps.getLiveObjectGeneration
      : liveGetObjectGeneration;

  assertCpfSelfiePresent(driver);
  const trustedBucket = resolveBucket();
  const faceRef = driver.documents.faceImage.trim();
  const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
  const objectPath = assertCanonicalInitialFacePath(parsed.objectPath, driver.userId);

  if (objectPath !== reviewed.storagePath) {
    throw httpsError(
      'failed-precondition',
      'Stale or mismatched reviewed selfie path'
    );
  }

  const live = await getLiveGeneration({ objectPath });
  if (!live || live.storagePath !== objectPath) {
    throw httpsError('failed-precondition', 'Live selfie path mismatch');
  }
  if (live.bucket !== trustedBucket) {
    throw httpsError('failed-precondition', 'Object bucket not trusted');
  }
  if (live.contentGeneration !== reviewed.contentGeneration) {
    throw httpsError(
      'failed-precondition',
      'Stale or mismatched reviewed selfie generation'
    );
  }

  return {
    docKey: REVIEWED_SELFIE_DOC_KEY,
    bucket: live.bucket,
    storagePath: live.storagePath,
    contentGeneration: live.contentGeneration,
  };
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {{
 *   uid: string,
 *   driverId: string,
 *   decision: 'approve'|'reject',
 *   decisionId: string,
 *   technicalDeclaration: object,
 *   expectedVehicleIdentity: object,
 *   expectedAnalyzedVersion?: number|null,
 *   rejectionReason?: string,
 *   reviewedSelfieEvidence?: object,
 *   rawPayload?: object
 * }} input
 * @param {{ resolveTrustedBucketName?: Function, getLiveObjectGeneration?: Function }} [deps]
 */
async function decideElectricBicycleClassificationCore(db, input, deps = {}) {
  const {
    uid,
    driverId,
    decision,
    decisionId,
    technicalDeclaration: rawDecl,
    expectedVehicleIdentity: rawExpectedVehicle,
    expectedAnalyzedVersion,
    rejectionReason,
    reviewedSelfieEvidence: rawReviewedEvidence,
    rawPayload,
  } = input;

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (rawPayload !== undefined) {
    assertNoForbiddenInputKeys(rawPayload);
  }
  if (!ALLOWED_DECISIONS.has(decision)) {
    throw httpsError('invalid-argument', 'decision must be approve or reject');
  }
  if (!driverId || typeof driverId !== 'string') {
    throw httpsError('invalid-argument', 'driverId required');
  }
  if (!decisionId || typeof decisionId !== 'string') {
    throw httpsError('invalid-argument', 'decisionId required');
  }
  if (
    expectedAnalyzedVersion != null &&
    (typeof expectedAnalyzedVersion !== 'number' ||
      !Number.isInteger(expectedAnalyzedVersion) ||
      expectedAnalyzedVersion < 1)
  ) {
    throw httpsError('invalid-argument', 'expectedAnalyzedVersion invalid');
  }

  const technicalDeclaration = cloneTechnicalDeclaration(rawDecl);
  const expectedVehicleIdentity = canonicalizeVehicleIdentity(rawExpectedVehicle);

  let reviewedSelfieEvidence = null;
  if (decision === 'approve') {
    reviewedSelfieEvidence = cloneReviewedSelfieEvidence(rawReviewedEvidence);
  }

  if (decision === 'reject') {
    // Contract: rejectionReason required when decision == rejected.
    // Rejection preserves prior contract — no Storage dependency.
    if (typeof rejectionReason !== 'string' || rejectionReason.trim().length === 0) {
      throw httpsError('invalid-argument', 'rejectionReason required');
    }
  }

  const qualifies = technicalDeclarationQualifies(technicalDeclaration);
  if (decision === 'approve' && !qualifies) {
    throw httpsError(
      'failed-precondition',
      'technicalDeclaration does not meet CONTRAN_996_2023_COMMON_EBIKE_V1'
    );
  }

  const adminUserRef = db.collection('users').doc(uid);
  const driverRef = db.collection('delivery_drivers').doc(driverId);

  const result = await db.runTransaction(async (tx) => {
    const [adminSnap, driverSnap] = await Promise.all([tx.get(adminUserRef), tx.get(driverRef)]);

    if (!adminSnap.exists) {
      throw httpsError('permission-denied', 'Administrative identity missing');
    }
    const adminData = adminSnap.data() || {};
    if (adminData.role !== 'admin') {
      throw httpsError('permission-denied', 'Administrative authority required');
    }
    if (isBlockedStatus(adminData.status)) {
      throw httpsError('permission-denied', 'Administrator blocked or revoked');
    }

    if (!driverSnap.exists) {
      throw httpsError('not-found', 'Driver registration not found');
    }
    const driver = driverSnap.data() || {};
    if (!driver.userId || typeof driver.userId !== 'string') {
      throw httpsError('failed-precondition', 'Driver ownership missing');
    }
    if (driver.userId === uid) {
      throw httpsError('permission-denied', 'Self-approval forbidden');
    }

    if (!('status' in driver) || typeof driver.status !== 'string') {
      throw httpsError('failed-precondition', 'Driver status missing');
    }
    // Initial classification path: pending only (no operational activation).
    if (driver.status !== 'pending') {
      throw httpsError('failed-precondition', 'Driver status incompatible for classification');
    }

    const liveVehicleIdentity = canonicalizeVehicleIdentity(driver.vehicle);
    if (!vehicleIdentitiesEqual(liveVehicleIdentity, expectedVehicleIdentity)) {
      throw httpsError(
        'failed-precondition',
        'Stale or mismatched analyzed vehicle identity'
      );
    }

    assertCpfSelfiePresent(driver);

    const existing =
      driver.electricBicycleClassification &&
      typeof driver.electricBicycleClassification === 'object' &&
      !Array.isArray(driver.electricBicycleClassification)
        ? driver.electricBicycleClassification
        : null;

    if (existing) {
      if (
        existing.decisionId === decisionId &&
        TERMINAL_DECISIONS.has(existing.decision) &&
        ((decision === 'approve' && existing.decision === 'approved') ||
          (decision === 'reject' && existing.decision === 'rejected'))
      ) {
        if (decision === 'approve') {
          const prior = existing.reviewedSelfieEvidence;
          if (
            !prior ||
            typeof prior !== 'object' ||
            !reviewedSelfieEvidenceEqual(
              {
                storagePath: prior.storagePath,
                contentGeneration: prior.contentGeneration,
              },
              reviewedSelfieEvidence
            )
          ) {
            throw httpsError(
              'failed-precondition',
              'Conflicting reviewed selfie evidence for decisionId'
            );
          }
        }
        return {
          idempotent: true,
          decision: existing.decision,
          decisionId: existing.decisionId,
          driverId,
          analyzedVersion: existing.analyzedVersion,
          criteriaVersion: existing.criteriaVersion,
        };
      }
      if (existing.decisionId === decisionId) {
        throw httpsError('failed-precondition', 'Conflicting decision for decisionId');
      }
      throw httpsError('failed-precondition', 'Classification already decided');
    }

    if (expectedAnalyzedVersion != null && expectedAnalyzedVersion !== 1) {
      throw httpsError('failed-precondition', 'Stale analyzed version');
    }

    let persistedReviewedEvidence = null;
    if (decision === 'approve') {
      // Storage verification is outside Firestore atomicity (documented residual window).
      persistedReviewedEvidence = await verifyReviewedSelfieAgainstDriver(
        driver,
        reviewedSelfieEvidence,
        deps
      );
    }

    const nowIso = new Date().toISOString();
    const analyzedVersion = 1;
    const record = {
      criteriaVersion: CRITERIA_VERSION,
      decision: decision === 'approve' ? 'approved' : 'rejected',
      decisionId,
      reviewedBy: uid,
      reviewedAt: nowIso,
      analyzedVersion,
      analyzedVehicleIdentity: liveVehicleIdentity,
      technicalDeclaration,
    };
    if (decision === 'reject') {
      record.rejectionReason = rejectionReason.trim();
    }
    if (persistedReviewedEvidence) {
      record.reviewedSelfieEvidence = persistedReviewedEvidence;
    }

    // Classification only — never status / vehicle.type / availability / financials.
    tx.update(driverRef, {
      electricBicycleClassification: record,
      updatedAt: nowIso,
    });

    return {
      idempotent: false,
      decision: record.decision,
      decisionId,
      driverId,
      analyzedVersion,
      criteriaVersion: CRITERIA_VERSION,
      reviewedBy: uid,
      reviewedAt: nowIso,
    };
  });

  return result;
}

const decideElectricBicycleClassification = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  const db = admin.firestore();
  return decideElectricBicycleClassificationCore(db, {
    uid: context.auth.uid,
    driverId: data && data.driverId,
    decision: data && data.decision,
    decisionId: data && data.decisionId,
    technicalDeclaration: data && data.technicalDeclaration,
    expectedVehicleIdentity: data && data.expectedVehicleIdentity,
    expectedAnalyzedVersion: data && data.expectedAnalyzedVersion,
    rejectionReason: data && data.rejectionReason,
    reviewedSelfieEvidence: data && data.reviewedSelfieEvidence,
    rawPayload: data,
  });
});

module.exports = {
  decideElectricBicycleClassification,
  decideElectricBicycleClassificationCore,
  CRITERIA_VERSION,
  canonicalizeVehicleIdentity,
  technicalDeclarationQualifies,
  cloneTechnicalDeclaration,
  cloneReviewedSelfieEvidence,
  verifyReviewedSelfieAgainstDriver,
  vehicleIdentitiesEqual,
  REVIEWED_SELFIE_DOC_KEY,
};

