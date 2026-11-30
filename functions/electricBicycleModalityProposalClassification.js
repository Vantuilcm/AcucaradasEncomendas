/**
 * M296 — Privileged administrative classification of a proposed electric_bicycle
 * on modality_change_requests/{requestId}.electricBicycleProposalClassification.
 * Contract: M293 schema. Lock: M294. Evidence read: M295. Criteria: M283/M289.
 * Classification-only write. No request.status / vehicle.type / activation / finance.
 * Does not initialize Admin SDK (entrypoint owns init).
 * Does not modify M270/M273/M275/M288/M289/M295.
 */
'use strict';

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

const {
  parseInitialRegistrationFaceReference,
  assertCanonicalInitialFacePath,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
  DOC_KEY: FACE_DOC_KEY,
} = require('./initialRegistrationDocumentRead');

const {
  CRITERIA_VERSION,
  canonicalizeVehicleIdentity,
  technicalDeclarationQualifies,
  cloneTechnicalDeclaration,
  vehicleIdentitiesEqual,
} = require('./electricBicycleClassificationDecision');

const {
  technicalDeclarationFingerprint,
} = require('./secureModalityProposalSelfieRead');

const ALLOWED_INPUT_KEYS = new Set([
  'requestId',
  'decision',
  'decisionId',
  'analyzedRequestVersion',
  'expectedProposedVehicleIdentity',
  'expectedTechnicalDeclaration',
  'reviewedDocumentEvidence',
  'rejectionReason',
]);

const ALLOWED_DECISIONS = new Set(['approve', 'reject']);
const TERMINAL_DECISIONS = new Set(['approved', 'rejected']);
const REVIEWABLE_STATUSES = new Set(['submitted', 'in_review']);
const EVIDENCE_KEYS = new Set(['docKey', 'bucket', 'storagePath', 'contentGeneration']);

const FORBIDDEN_INPUT_KEYS = new Set([
  'status',
  'reviewedBy',
  'reviewedAt',
  'vehicle',
  'vehicleType',
  'availability',
  'isAvailable',
  'userId',
  'driverId',
  'courierId',
  'criteriaVersion',
  'technicalDeclarationFingerprint',
  'electricBicycleClassification',
  'electricBicycleProposalClassification',
  'previousModality',
  'bucket',
  'storagePath',
  'url',
  'generation',
  'contentBase64',
]);

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function isBlockedStatus(status) {
  return status === 'blocked' || status === 'revoked';
}

function rejectUnexpectedInputFields(data) {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    throw httpsError('invalid-argument', 'Request payload must be an object');
  }
  for (const key of Object.keys(data)) {
    if (FORBIDDEN_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected field forbidden: ${key}`);
    }
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected field: ${key}`);
    }
  }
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

function cloneReviewedDocumentEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw httpsError('invalid-argument', 'reviewedDocumentEvidence required');
  }
  for (const key of Object.keys(raw)) {
    if (!EVIDENCE_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected reviewedDocumentEvidence field: ${key}`);
    }
  }
  if (typeof raw.storagePath !== 'string' || raw.storagePath.trim().length === 0) {
    throw httpsError('invalid-argument', 'reviewedDocumentEvidence.storagePath required');
  }
  if (typeof raw.contentGeneration !== 'string' || raw.contentGeneration.trim().length === 0) {
    throw httpsError('invalid-argument', 'reviewedDocumentEvidence.contentGeneration required');
  }
  if (raw.storagePath.includes('\0') || raw.storagePath.includes('..')) {
    throw httpsError('invalid-argument', 'reviewedDocumentEvidence.storagePath invalid');
  }
  if ('docKey' in raw && raw.docKey !== FACE_DOC_KEY) {
    throw httpsError('invalid-argument', 'reviewedDocumentEvidence.docKey invalid');
  }
  const contentGeneration = assertGenerationPrecisionForInstalledSdk(
    generationToString(raw.contentGeneration.trim())
  );
  const out = {
    storagePath: raw.storagePath.trim(),
    contentGeneration,
  };
  if (typeof raw.bucket === 'string' && raw.bucket.trim()) {
    out.bucket = raw.bucket.trim();
  }
  if (typeof raw.docKey === 'string') {
    out.docKey = raw.docKey;
  }
  return out;
}

function evidenceEqual(a, b) {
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
 * Revalidate client-echoed M295 evidence against cadastral faceImage + live generation.
 * Storage check is outside Firestore atomicity (documented residual window).
 */
async function verifyReviewedEvidenceAgainstDriver(driver, reviewed, deps = {}) {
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
  if (reviewed.bucket && reviewed.bucket !== trustedBucket) {
    throw httpsError('failed-precondition', 'Object bucket not trusted');
  }
  const faceRef = driver.documents.faceImage.trim();
  const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
  const objectPath = assertCanonicalInitialFacePath(parsed.objectPath, driver.userId);
  if (objectPath !== reviewed.storagePath) {
    throw httpsError('failed-precondition', 'Stale or mismatched reviewed selfie path');
  }
  const live = await getLiveGeneration({ objectPath });
  if (live.bucket !== trustedBucket) {
    throw httpsError('failed-precondition', 'Object bucket not trusted');
  }
  if (live.contentGeneration !== reviewed.contentGeneration) {
    throw httpsError('failed-precondition', 'Stale or mismatched reviewed selfie generation');
  }
  return {
    docKey: FACE_DOC_KEY,
    bucket: live.bucket,
    storagePath: live.storagePath,
    contentGeneration: live.contentGeneration,
  };
}

function assertRequestContext(request, analyzedRequestVersion, expectedVehicle, expectedDecl) {
  if (!REVIEWABLE_STATUSES.has(request.status)) {
    throw httpsError('failed-precondition', 'Request not in reviewable state');
  }
  if (request.requestedModality !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Request modality is not electric_bicycle');
  }
  if (request.requestVersion !== analyzedRequestVersion) {
    throw httpsError('failed-precondition', 'Stale analyzed version');
  }
  if (!request.driverId || !request.userId) {
    throw httpsError('failed-precondition', 'Request ownership fields missing');
  }
  if (typeof request.previousModality !== 'string' || !request.previousModality) {
    throw httpsError('failed-precondition', 'Previous modality missing');
  }
  const liveVehicle = canonicalizeVehicleIdentity(request.requestedVehicle);
  if (!vehicleIdentitiesEqual(liveVehicle, expectedVehicle)) {
    throw httpsError('failed-precondition', 'Stale or mismatched proposed vehicle identity');
  }
  const liveDecl = cloneTechnicalDeclaration(request.electricBicycleTechnicalDeclaration);
  const liveFp = technicalDeclarationFingerprint(liveDecl);
  const expectedFp = technicalDeclarationFingerprint(expectedDecl);
  if (liveFp !== expectedFp) {
    throw httpsError('failed-precondition', 'Stale or mismatched technical declaration');
  }
  return { liveVehicle, liveDecl, liveFp };
}

/**
 * @param {FirebaseFirestore.Firestore} db
 * @param {object} input
 * @param {{ resolveTrustedBucketName?: Function, getLiveObjectGeneration?: Function }} [deps]
 */
async function decideElectricBicycleModalityProposalClassificationCore(db, input, deps = {}) {
  const {
    uid,
    requestId,
    decision,
    decisionId,
    analyzedRequestVersion,
    expectedProposedVehicleIdentity,
    expectedTechnicalDeclaration,
    reviewedDocumentEvidence: rawEvidence,
    rejectionReason,
  } = input || {};

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (!ALLOWED_DECISIONS.has(decision)) {
    throw httpsError('invalid-argument', 'decision must be approve or reject');
  }
  if (!requestId || typeof requestId !== 'string') {
    throw httpsError('invalid-argument', 'requestId required');
  }
  if (!decisionId || typeof decisionId !== 'string') {
    throw httpsError('invalid-argument', 'decisionId required');
  }
  if (
    typeof analyzedRequestVersion !== 'number' ||
    !Number.isInteger(analyzedRequestVersion) ||
    analyzedRequestVersion < 1
  ) {
    throw httpsError('invalid-argument', 'analyzedRequestVersion required');
  }

  const expectedDecl = cloneTechnicalDeclaration(expectedTechnicalDeclaration);
  const expectedVehicle = canonicalizeVehicleIdentity(expectedProposedVehicleIdentity);

  let reviewedEvidence = null;
  if (decision === 'approve') {
    reviewedEvidence = cloneReviewedDocumentEvidence(rawEvidence);
  }
  if (decision === 'reject') {
    if (typeof rejectionReason !== 'string' || rejectionReason.trim().length === 0) {
      throw httpsError('invalid-argument', 'rejectionReason required');
    }
  }

  const qualifies = technicalDeclarationQualifies(expectedDecl);
  if (decision === 'approve' && !qualifies) {
    throw httpsError(
      'failed-precondition',
      'technicalDeclaration does not meet CONTRAN_996_2023_COMMON_EBIKE_V1'
    );
  }

  const requestRef = db.collection('modality_change_requests').doc(requestId);
  const adminUserRef = db.collection('users').doc(uid);

  // Pre-read for Storage binding (approve only). Residual window documented:
  // Storage check is outside Firestore txn; txn revalidates path string + context.
  let prePersistedEvidence = null;
  if (decision === 'approve') {
    const preReqSnap = await requestRef.get();
    if (!preReqSnap.exists) {
      throw httpsError('not-found', 'Request not found');
    }
    const preReq = preReqSnap.data() || {};
    assertRequestContext(preReq, analyzedRequestVersion, expectedVehicle, expectedDecl);
    const preDriverSnap = await db.collection('delivery_drivers').doc(preReq.driverId).get();
    if (!preDriverSnap.exists) {
      throw httpsError('not-found', 'Driver registration not found');
    }
    const preDriver = preDriverSnap.data() || {};
    if (preDriver.userId !== preReq.userId) {
      throw httpsError('failed-precondition', 'Request/driver ownership mismatch');
    }
    prePersistedEvidence = await verifyReviewedEvidenceAgainstDriver(
      preDriver,
      reviewedEvidence,
      deps
    );
  }

  const result = await db.runTransaction(async (tx) => {
    const [adminSnap, requestSnap] = await Promise.all([
      tx.get(adminUserRef),
      tx.get(requestRef),
    ]);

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

    if (!requestSnap.exists) {
      throw httpsError('not-found', 'Request not found');
    }
    const request = requestSnap.data() || {};
    const { liveVehicle, liveDecl, liveFp } = assertRequestContext(
      request,
      analyzedRequestVersion,
      expectedVehicle,
      expectedDecl
    );

    if (request.userId === uid) {
      throw httpsError('permission-denied', 'Self-approval forbidden');
    }

    const driverRef = db.collection('delivery_drivers').doc(request.driverId);
    const driverSnap = await tx.get(driverRef);
    if (!driverSnap.exists) {
      throw httpsError('not-found', 'Driver registration not found');
    }
    const driver = driverSnap.data() || {};
    if (driver.userId !== request.userId) {
      throw httpsError('failed-precondition', 'Request/driver ownership mismatch');
    }
    const operationalType =
      driver.vehicle && typeof driver.vehicle === 'object' ? driver.vehicle.type : undefined;
    if (request.previousModality !== operationalType) {
      throw httpsError(
        'failed-precondition',
        'Operational modality diverged from previousModality on request'
      );
    }
    assertCpfSelfiePresent(driver);

    const existing =
      request.electricBicycleProposalClassification &&
      typeof request.electricBicycleProposalClassification === 'object' &&
      !Array.isArray(request.electricBicycleProposalClassification)
        ? request.electricBicycleProposalClassification
        : null;

    if (existing) {
      if (
        existing.decisionId === decisionId &&
        TERMINAL_DECISIONS.has(existing.decision) &&
        ((decision === 'approve' && existing.decision === 'approved') ||
          (decision === 'reject' && existing.decision === 'rejected'))
      ) {
        if (decision === 'approve') {
          const prior = existing.reviewedDocumentEvidence;
          if (
            !prior ||
            typeof prior !== 'object' ||
            !evidenceEqual(
              {
                storagePath: prior.storagePath,
                contentGeneration: prior.contentGeneration,
              },
              {
                storagePath: prePersistedEvidence.storagePath,
                contentGeneration: prePersistedEvidence.contentGeneration,
              }
            )
          ) {
            throw httpsError(
              'failed-precondition',
              'Conflicting reviewed document evidence for decisionId'
            );
          }
        }
        return {
          idempotent: true,
          decision: existing.decision,
          decisionId: existing.decisionId,
          requestId,
          analyzedRequestVersion: existing.analyzedRequestVersion,
          criteriaVersion: existing.criteriaVersion,
          reviewedAt: existing.reviewedAt,
        };
      }
      if (existing.decisionId === decisionId) {
        throw httpsError('failed-precondition', 'Conflicting decision for decisionId');
      }
      throw httpsError('failed-precondition', 'Proposal classification already decided');
    }

    let persistedEvidence = null;
    if (decision === 'approve') {
      // Re-bind path to current faceImage inside txn (generation already checked outside).
      const trustedBucket =
        typeof deps.resolveTrustedBucketName === 'function'
          ? deps.resolveTrustedBucketName()
          : resolveTrustedBucketName();
      const faceRef = driver.documents.faceImage.trim();
      const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
      const objectPath = assertCanonicalInitialFacePath(parsed.objectPath, driver.userId);
      if (!prePersistedEvidence || objectPath !== prePersistedEvidence.storagePath) {
        throw httpsError('failed-precondition', 'Document evidence changed during decision');
      }
      persistedEvidence = prePersistedEvidence;
    }

    const nowIso = new Date().toISOString();
    const record = {
      decision: decision === 'approve' ? 'approved' : 'rejected',
      decisionId,
      criteriaVersion: CRITERIA_VERSION,
      analyzedRequestVersion,
      proposedVehicleIdentity: liveVehicle,
      previousModality: request.previousModality,
      technicalDeclarationFingerprint: liveFp,
      reviewedBy: uid,
      reviewedAt: nowIso,
    };
    if (decision === 'reject') {
      record.rejectionReason = rejectionReason.trim();
    }
    if (persistedEvidence) {
      record.reviewedDocumentEvidence = persistedEvidence;
    }

    // Classification map only — never status / vehicle / availability / initial classification.
    tx.update(requestRef, {
      electricBicycleProposalClassification: record,
    });

    return {
      idempotent: false,
      decision: record.decision,
      decisionId,
      requestId,
      analyzedRequestVersion,
      criteriaVersion: CRITERIA_VERSION,
      technicalDeclarationFingerprint: liveFp,
      reviewedBy: uid,
      reviewedAt: nowIso,
    };
  });

  return result;
}

const decideElectricBicycleModalityProposalClassification = functions.https.onCall(
  async (data, context) => {
    if (!context.auth || !context.auth.uid) {
      throw httpsError('unauthenticated', 'Authentication required');
    }
    rejectUnexpectedInputFields(data || {});
    const db = admin.firestore();
    return decideElectricBicycleModalityProposalClassificationCore(db, {
      uid: context.auth.uid,
      requestId: data && data.requestId,
      decision: data && data.decision,
      decisionId: data && data.decisionId,
      analyzedRequestVersion: data && data.analyzedRequestVersion,
      expectedProposedVehicleIdentity: data && data.expectedProposedVehicleIdentity,
      expectedTechnicalDeclaration: data && data.expectedTechnicalDeclaration,
      reviewedDocumentEvidence: data && data.reviewedDocumentEvidence,
      rejectionReason: data && data.rejectionReason,
    });
  }
);

module.exports = {
  decideElectricBicycleModalityProposalClassification,
  decideElectricBicycleModalityProposalClassificationCore,
  rejectUnexpectedInputFields,
  cloneReviewedDocumentEvidence,
  verifyReviewedEvidenceAgainstDriver,
  ALLOWED_INPUT_KEYS,
  REVIEWABLE_STATUSES,
  CRITERIA_VERSION,
};
