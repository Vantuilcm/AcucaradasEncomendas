/**
 * M295 — Generation-bound secure cadastral selfie read for electric modality proposals.
 * Admin-only. Resolves delivery_drivers.documents.faceImage from modality_change_requests context.
 * Reuses M288 path/generation helpers without modifying that module.
 * Read-only: no classification/business/Storage writes; no download/signed URLs.
 * Does not initialize Admin SDK (entrypoint owns init).
 */
'use strict';

const crypto = require('crypto');
const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

const {
  parseInitialRegistrationFaceReference,
  assertCanonicalInitialFacePath,
  liveDownloadCurrentGenerationScoped,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
  DOC_KEY,
  FACE_LEAF,
  MAX_SECURE_READ_CONTENT_BYTES,
  STORAGE_RULES_MAX_EXCLUSIVE,
  CALLABLE_RESPONSE_BUDGET_BYTES,
} = require('./initialRegistrationDocumentRead');

const ALLOWED_INPUT_KEYS = new Set(['requestId', 'analyzedVersion']);
const REVIEWABLE_STATUSES = new Set(['submitted', 'in_review']);
const RESPONSE_JSON_OVERHEAD_BUDGET = 256 * 1024;

const TECH_REQUIRED = [
  'twoWheels',
  'auxiliaryMotorNominalPowerWattsMax',
  'pedalAssist',
  'electricAssistSpeedLimitKmh',
  'noManualPropulsionThrottle',
];
const TECH_OPTIONAL = ['walkAssistModeMaxKmh'];
const TECH_ALLOWED = new Set([...TECH_REQUIRED, ...TECH_OPTIONAL]);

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
    if (!ALLOWED_INPUT_KEYS.has(key)) {
      throw httpsError('invalid-argument', `Unexpected field: ${key}`);
    }
  }
}

async function assertAdminAuthorized(db, uid, requestUserId) {
  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists) {
    throw httpsError('permission-denied', 'Administrative identity missing');
  }
  const userData = userSnap.data() || {};
  if (userData.role !== 'admin') {
    throw httpsError('permission-denied', 'Administrative authority required');
  }
  if (isBlockedStatus(userData.status)) {
    throw httpsError('permission-denied', 'Administrator blocked or revoked');
  }
  if (typeof requestUserId === 'string' && requestUserId && requestUserId === uid) {
    throw httpsError('permission-denied', 'Self-approval forbidden');
  }
  return userData;
}

function assertElectricTechnicalDeclaration(decl) {
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) {
    throw httpsError('failed-precondition', 'Technical declaration missing');
  }
  for (const k of Object.keys(decl)) {
    if (!TECH_ALLOWED.has(k)) {
      throw httpsError('failed-precondition', 'Technical declaration invalid');
    }
  }
  for (const required of TECH_REQUIRED) {
    if (!(required in decl)) {
      throw httpsError('failed-precondition', 'Technical declaration incomplete');
    }
  }
  if (typeof decl.twoWheels !== 'boolean') {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  if (typeof decl.auxiliaryMotorNominalPowerWattsMax !== 'number') {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  if (typeof decl.pedalAssist !== 'boolean') {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  if (typeof decl.electricAssistSpeedLimitKmh !== 'number') {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  if (typeof decl.noManualPropulsionThrottle !== 'boolean') {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  if (
    'walkAssistModeMaxKmh' in decl &&
    typeof decl.walkAssistModeMaxKmh !== 'number'
  ) {
    throw httpsError('failed-precondition', 'Technical declaration invalid');
  }
  return decl;
}

/**
 * Deterministic SHA256 of the technical declaration (ephemeral; not persisted).
 * Key order fixed by TECH_ALLOWED sorted list; only present keys included.
 */
function technicalDeclarationFingerprint(decl) {
  const ordered = {};
  for (const key of [...TECH_ALLOWED].sort()) {
    if (Object.prototype.hasOwnProperty.call(decl, key)) {
      ordered[key] = decl[key];
    }
  }
  return crypto.createHash('sha256').update(JSON.stringify(ordered), 'utf8').digest('hex');
}

function assertRequestedVehicleMatches(request) {
  const vehicle = request.requestedVehicle;
  if (!vehicle || typeof vehicle !== 'object' || Array.isArray(vehicle)) {
    throw httpsError('failed-precondition', 'Proposed vehicle identity missing');
  }
  if (vehicle.type !== request.requestedModality) {
    throw httpsError('failed-precondition', 'Proposed vehicle identity diverged');
  }
  return vehicle;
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

function captureRequestBinding(request) {
  const decl = assertElectricTechnicalDeclaration(request.electricBicycleTechnicalDeclaration);
  assertRequestedVehicleMatches(request);
  return {
    status: request.status,
    requestVersion: request.requestVersion,
    requestedModality: request.requestedModality,
    previousModality: request.previousModality,
    driverId: request.driverId,
    userId: request.userId,
    requestedVehicle: request.requestedVehicle,
    declarationFingerprint: technicalDeclarationFingerprint(decl),
    declarationRaw: decl,
  };
}

function assertBindingUnchanged(before, request) {
  if (!REVIEWABLE_STATUSES.has(request.status)) {
    throw httpsError('failed-precondition', 'Request not in reviewable state');
  }
  if (request.status !== before.status) {
    throw httpsError('failed-precondition', 'Request status changed during read');
  }
  if (request.requestVersion !== before.requestVersion) {
    throw httpsError('failed-precondition', 'Request version changed during read');
  }
  if (request.requestedModality !== before.requestedModality) {
    throw httpsError('failed-precondition', 'Proposed modality changed during read');
  }
  if (request.previousModality !== before.previousModality) {
    throw httpsError('failed-precondition', 'Previous modality changed during read');
  }
  if (request.driverId !== before.driverId || request.userId !== before.userId) {
    throw httpsError('failed-precondition', 'Request ownership changed during read');
  }
  const live = captureRequestBinding(request);
  if (live.declarationFingerprint !== before.declarationFingerprint) {
    throw httpsError('failed-precondition', 'Technical declaration changed during read');
  }
  if (JSON.stringify(live.requestedVehicle) !== JSON.stringify(before.requestedVehicle)) {
    throw httpsError('failed-precondition', 'Proposed vehicle identity changed during read');
  }
  return live;
}

/**
 * Core secure proposal selfie read (unit/integration testable).
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ uid: string, requestId: string, analyzedVersion: number }} input
 * @param {{ downloadCurrentGenerationScoped?: Function, resolveTrustedBucketName?: Function }} [deps]
 */
async function secureModalityProposalSelfieReadCore(db, input, deps = {}) {
  const downloadCurrentGenerationScoped =
    typeof deps.downloadCurrentGenerationScoped === 'function'
      ? deps.downloadCurrentGenerationScoped
      : liveDownloadCurrentGenerationScoped;
  const resolveBucket =
    typeof deps.resolveTrustedBucketName === 'function'
      ? deps.resolveTrustedBucketName
      : resolveTrustedBucketName;

  const { uid, requestId, analyzedVersion } = input || {};

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (!requestId || typeof requestId !== 'string') {
    throw httpsError('invalid-argument', 'requestId required');
  }
  if (
    typeof analyzedVersion !== 'number' ||
    !Number.isInteger(analyzedVersion) ||
    analyzedVersion < 1
  ) {
    throw httpsError('invalid-argument', 'analyzedVersion required');
  }

  const requestRef = db.collection('modality_change_requests').doc(requestId);
  const requestSnap = await requestRef.get();
  if (!requestSnap.exists) {
    throw httpsError('not-found', 'Request not found');
  }
  let request = requestSnap.data() || {};

  if (!REVIEWABLE_STATUSES.has(request.status)) {
    throw httpsError('failed-precondition', 'Request not in reviewable state');
  }
  if (request.requestedModality !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Request modality is not electric_bicycle');
  }
  if (request.requestVersion !== analyzedVersion) {
    throw httpsError('failed-precondition', 'Stale analyzed version');
  }
  if (!request.driverId || !request.userId) {
    throw httpsError('failed-precondition', 'Request ownership fields missing');
  }
  if (typeof request.previousModality !== 'string' || !request.previousModality) {
    throw httpsError('failed-precondition', 'Previous modality missing');
  }

  await assertAdminAuthorized(db, uid, request.userId);

  const binding = captureRequestBinding(request);

  const driverRef = db.collection('delivery_drivers').doc(request.driverId);
  let driverSnap = await driverRef.get();
  if (!driverSnap.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  let driver = driverSnap.data() || {};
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
  const faceRef = driver.documents.faceImage.trim();
  const trustedBucket = resolveBucket();
  const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
  const objectPath = assertCanonicalInitialFacePath(parsed.objectPath, driver.userId);
  const faceRefAtResolve = faceRef;

  const downloaded = await downloadCurrentGenerationScoped({ objectPath });
  // Ensure generation helpers remain referenced for precision contract / tests.
  assertGenerationPrecisionForInstalledSdk(
    generationToString(downloaded.generation) || downloaded.generation
  );

  // Re-check authority and bindings before releasing bytes.
  const requestSnap2 = await requestRef.get();
  if (!requestSnap2.exists) {
    throw httpsError('not-found', 'Request not found');
  }
  request = requestSnap2.data() || {};
  await assertAdminAuthorized(db, uid, request.userId);
  const bindingAfter = assertBindingUnchanged(binding, request);

  driverSnap = await driverRef.get();
  if (!driverSnap.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  driver = driverSnap.data() || {};
  if (driver.userId !== request.userId) {
    throw httpsError('failed-precondition', 'Request/driver ownership mismatch');
  }
  assertCpfSelfiePresent(driver);
  const faceRef2 = driver.documents.faceImage.trim();
  if (faceRef2 !== faceRefAtResolve) {
    throw httpsError('failed-precondition', 'Document evidence changed during read');
  }
  const parsed2 = parseInitialRegistrationFaceReference(faceRef2, trustedBucket);
  const path2 = assertCanonicalInitialFacePath(parsed2.objectPath, driver.userId);
  if (path2 !== objectPath) {
    throw httpsError('failed-precondition', 'Document evidence changed during read');
  }

  const contentBase64 = downloaded.buffer.toString('base64');
  const encodedBytes = Buffer.byteLength(contentBase64, 'utf8');
  if (encodedBytes + RESPONSE_JSON_OVERHEAD_BUDGET > CALLABLE_RESPONSE_BUDGET_BYTES) {
    throw httpsError('failed-precondition', 'Document exceeds secure-read transport limit');
  }

  return {
    requestId,
    requestVersion: bindingAfter.requestVersion,
    driverId: bindingAfter.driverId,
    requestedModality: bindingAfter.requestedModality,
    previousModality: bindingAfter.previousModality,
    technicalDeclarationFingerprint: bindingAfter.declarationFingerprint,
    docKey: DOC_KEY,
    storagePath: downloaded.storagePath,
    contentGeneration: downloaded.generation,
    bucket: downloaded.bucket,
    contentType: downloaded.contentType,
    size: downloaded.size,
    contentBase64,
    persistentUrlIssued: false,
    signedUrlIssued: false,
  };
}

const secureModalityProposalSelfieRead = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  rejectUnexpectedInputFields(data || {});
  const db = admin.firestore();
  return secureModalityProposalSelfieReadCore(db, {
    uid: context.auth.uid,
    requestId: data && data.requestId,
    analyzedVersion: data && data.analyzedVersion,
  });
});

module.exports = {
  secureModalityProposalSelfieRead,
  secureModalityProposalSelfieReadCore,
  rejectUnexpectedInputFields,
  technicalDeclarationFingerprint,
  assertElectricTechnicalDeclaration,
  assertAdminAuthorized,
  ALLOWED_INPUT_KEYS,
  REVIEWABLE_STATUSES,
  DOC_KEY,
  FACE_LEAF,
  MAX_SECURE_READ_CONTENT_BYTES,
  STORAGE_RULES_MAX_EXCLUSIVE,
  CALLABLE_RESPONSE_BUDGET_BYTES,
};
