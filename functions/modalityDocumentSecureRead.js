/**
 * M275 — Generation-bound secure modality document read (callable).
 * Contract: M274 alternative B_SERVER_MEDIATED_GENERATION_SCOPED_READ.
 * Read-only: no approve/reject, no modality/business writes, no download/signed URLs.
 * Does not initialize Admin SDK (entrypoint owns init).
 */
'use strict';

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

const ALLOWED_DOC_KEYS = new Set([
  'cnh',
  'cnhImage',
  'vehicleDocument',
  'vd',
  'vehicle_document',
  'insurance',
]);

/** Map aliases to request.requestedDocumentRefs field names. */
const DOC_KEY_TO_REF_FIELD = {
  cnh: 'cnhImage',
  cnhImage: 'cnhImage',
  vehicleDocument: 'vehicleDocument',
  vd: 'vehicleDocument',
  vehicle_document: 'vehicleDocument',
  insurance: 'insurance',
};

const ALLOWED_INPUT_KEYS = new Set(['requestId', 'docKey', 'analyzedVersion']);

/** M272 Storage Rules: request.resource.size < 10 * 1024 * 1024 */
const STORAGE_RULES_MAX_EXCLUSIVE = 10 * 1024 * 1024;

/**
 * Callable JSON + Base64 response budget (under typical ~10MiB HTTP envelope).
 * Raw content ceiling accounts for ~4/3 Base64 expansion + identity JSON overhead.
 * Objects between this ceiling and Rules upload max fail closed (no latest fallback).
 */
const CALLABLE_RESPONSE_BUDGET_BYTES = 8 * 1024 * 1024;
const RESPONSE_JSON_OVERHEAD_BUDGET = 256 * 1024;
const MAX_SECURE_READ_CONTENT_BYTES = Math.floor(
  ((CALLABLE_RESPONSE_BUDGET_BYTES - RESPONSE_JSON_OVERHEAD_BUDGET) * 3) / 4
);

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function isBlockedStatus(status) {
  return status === 'blocked';
}

function generationToString(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return null;
}

/**
 * Installed @google-cloud/storage FileOptions coerces generation via Number().
 * Reject identifiers that would lose precision before invoking the SDK.
 */
function assertGenerationPrecisionForInstalledSdk(generation) {
  if (typeof generation !== 'string' || !/^\d+$/.test(generation)) {
    throw httpsError('failed-precondition', 'Storage object generation invalid');
  }
  const asNumber = Number(generation);
  if (!Number.isSafeInteger(asNumber) || String(asNumber) !== generation) {
    throw httpsError(
      'failed-precondition',
      'Storage object generation exceeds installed SDK safe precision'
    );
  }
  return generation;
}

function assertCanonicalModalityPath(objectPath, userId, requestId) {
  if (typeof userId !== 'string' || !userId || typeof requestId !== 'string' || !requestId) {
    throw httpsError('failed-precondition', 'Request ownership fields missing for path check');
  }
  const prefix = `delivery_drivers/${userId}/modality_requests/${requestId}/`;
  if (!objectPath.startsWith(prefix)) {
    throw httpsError('failed-precondition', 'Object path outside modality request namespace');
  }
  const docKey = objectPath.slice(prefix.length);
  if (!docKey || docKey.includes('/') || !ALLOWED_DOC_KEYS.has(docKey)) {
    throw httpsError('failed-precondition', 'Object docKey not allowed');
  }
  return docKey;
}

function normalizeTrustedObjectPath(rawPathOrUrl, trustedBucketName) {
  if (typeof rawPathOrUrl !== 'string' || rawPathOrUrl.length === 0) {
    throw httpsError('failed-precondition', 'Object path missing');
  }
  const trimmed = rawPathOrUrl.trim();
  if (trimmed.includes('\0') || trimmed.includes('..')) {
    throw httpsError('failed-precondition', 'Object path invalid');
  }

  if (trimmed.startsWith('gs://')) {
    const without = trimmed.slice('gs://'.length);
    const slash = without.indexOf('/');
    if (slash <= 0) {
      throw httpsError('failed-precondition', 'gs:// object path incomplete');
    }
    const bucket = without.slice(0, slash);
    const objectPath = decodeURIComponent(without.slice(slash + 1).replace(/^\/+/, ''));
    if (!trustedBucketName || bucket !== trustedBucketName) {
      throw httpsError('failed-precondition', 'Object bucket not trusted');
    }
    return objectPath;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    throw httpsError(
      'failed-precondition',
      'HTTP(S) document URLs are not accepted for secure read; storagePath required'
    );
  }

  return trimmed.replace(/^\/+/, '');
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

function resolveRefField(docKey) {
  if (typeof docKey !== 'string' || !ALLOWED_DOC_KEYS.has(docKey)) {
    throw httpsError('invalid-argument', 'docKey invalid');
  }
  return DOC_KEY_TO_REF_FIELD[docKey];
}

/**
 * Default generation-scoped download (Admin SDK FileOptions.generation).
 * No persistent download-token URLs and no signed URLs.
 */
async function liveDownloadGenerationScoped({ storagePath, generation }) {
  let bucket;
  try {
    bucket = admin.storage().bucket();
  } catch (err) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unavailable');
  }
  if (!bucket || typeof bucket.name !== 'string' || !bucket.name) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unresolved');
  }

  const objectPath = normalizeTrustedObjectPath(storagePath, bucket.name);
  const safeGeneration = assertGenerationPrecisionForInstalledSdk(generation);

  const file = bucket.file(objectPath, { generation: safeGeneration });

  let meta;
  try {
    const [m] = await file.getMetadata();
    meta = m;
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Storage object generation missing or unavailable');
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
  if (!liveGen || liveGen !== safeGeneration) {
    throw httpsError('failed-precondition', 'Storage generation mismatch');
  }

  const sizeNum =
    typeof meta.size === 'number'
      ? meta.size
      : typeof meta.size === 'string' && /^\d+$/.test(meta.size)
        ? Number(meta.size)
        : NaN;
  if (!Number.isFinite(sizeNum) || sizeNum < 0) {
    throw httpsError('failed-precondition', 'Storage object size missing');
  }
  if (sizeNum >= STORAGE_RULES_MAX_EXCLUSIVE) {
    throw httpsError('failed-precondition', 'Document exceeds Storage Rules size limit');
  }
  if (sizeNum > MAX_SECURE_READ_CONTENT_BYTES) {
    throw httpsError(
      'failed-precondition',
      'Document exceeds secure-read transport limit'
    );
  }

  const contentType = typeof meta.contentType === 'string' ? meta.contentType : '';
  if (!contentType.startsWith('image/') && contentType !== 'application/pdf') {
    throw httpsError('failed-precondition', 'Unsupported document contentType');
  }

  let buffer;
  try {
    const [buf] = await file.download();
    buffer = buf;
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Storage object generation missing or unavailable');
    }
    if (code === 408 || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
      throw httpsError('deadline-exceeded', 'Storage download timeout');
    }
    throw httpsError('unavailable', 'Storage download failed');
  }

  if (!Buffer.isBuffer(buffer)) {
    throw httpsError('unavailable', 'Storage download response invalid');
  }
  if (buffer.length > MAX_SECURE_READ_CONTENT_BYTES) {
    throw httpsError('failed-precondition', 'Document exceeds secure-read transport limit');
  }
  if (Number.isFinite(sizeNum) && buffer.length !== sizeNum) {
    // Fail closed on size drift rather than serving unexpected payload.
    throw httpsError('failed-precondition', 'Storage object size mismatch');
  }

  return {
    bucket: bucket.name,
    name: typeof meta.name === 'string' ? meta.name : objectPath,
    storagePath: objectPath,
    generation: liveGen,
    contentType,
    size: buffer.length,
    buffer,
  };
}

async function assertActorAuthorized(db, uid, request) {
  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists) {
    throw httpsError('permission-denied', 'Caller identity missing');
  }
  const userData = userSnap.data() || {};
  const isAdmin = userData.role === 'admin' && !isBlockedStatus(userData.status);
  const isOwner = request.userId === uid;

  if (!isAdmin && !isOwner) {
    throw httpsError('permission-denied', 'Document read not authorized');
  }
  if (userData.role === 'admin' && isBlockedStatus(userData.status)) {
    throw httpsError('permission-denied', 'Administrator blocked');
  }
  // Revoked admin: role !== 'admin' — falls through to owner check only.
  if (!isOwner && !isAdmin) {
    throw httpsError('permission-denied', 'Document read not authorized');
  }

  return { isAdmin, isOwner, userData };
}

async function assertDriverBinding(db, request) {
  if (!request.driverId || !request.userId) {
    throw httpsError('failed-precondition', 'Request ownership fields missing');
  }
  const driverSnap = await db.collection('delivery_drivers').doc(request.driverId).get();
  if (!driverSnap.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  const driver = driverSnap.data() || {};
  if (driver.userId !== request.userId) {
    throw httpsError('failed-precondition', 'Request/driver ownership mismatch');
  }
  return driver;
}

/**
 * Core secure read (unit/integration testable).
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ uid: string, requestId: string, docKey: string, analyzedVersion: number }} input
 * @param {{ downloadGenerationScoped?: Function }} [deps]
 */
async function secureModalityDocumentReadCore(db, input, deps = {}) {
  const downloadGenerationScoped =
    typeof deps.downloadGenerationScoped === 'function'
      ? deps.downloadGenerationScoped
      : liveDownloadGenerationScoped;

  const { uid, requestId, docKey, analyzedVersion } = input || {};

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (!requestId || typeof requestId !== 'string') {
    throw httpsError('invalid-argument', 'requestId required');
  }
  if (typeof analyzedVersion !== 'number' || !Number.isInteger(analyzedVersion) || analyzedVersion < 1) {
    throw httpsError('invalid-argument', 'analyzedVersion required');
  }

  const refField = resolveRefField(docKey);

  const requestRef = db.collection('modality_change_requests').doc(requestId);
  const requestSnap = await requestRef.get();
  if (!requestSnap.exists) {
    throw httpsError('not-found', 'Request not found');
  }
  let request = requestSnap.data() || {};

  await assertActorAuthorized(db, uid, request);
  await assertDriverBinding(db, request);

  if (request.requestVersion !== analyzedVersion) {
    throw httpsError('failed-precondition', 'Stale analyzed version');
  }

  const refs = request.requestedDocumentRefs;
  if (!refs || typeof refs !== 'object' || Array.isArray(refs)) {
    throw httpsError('failed-precondition', 'requestedDocumentRefs missing or invalid');
  }

  const entry = refs[refField];
  if (refField === 'insurance' && (entry == null || entry === undefined)) {
    throw httpsError('failed-precondition', 'Optional insurance document absent');
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw httpsError('failed-precondition', `document integrity missing for ${refField}`);
  }
  if (entry.bucket != null) {
    throw httpsError('failed-precondition', 'Client-supplied bucket is not trusted');
  }
  if (typeof entry.storagePath !== 'string' || entry.storagePath.length === 0) {
    throw httpsError('failed-precondition', `storagePath required for secure read (${refField})`);
  }

  const expectedGen = generationToString(entry.contentGeneration);
  if (!expectedGen) {
    throw httpsError('failed-precondition', `contentGeneration required for secure read (${refField})`);
  }
  assertGenerationPrecisionForInstalledSdk(expectedGen);

  let pathForCanon = entry.storagePath;
  if (pathForCanon.startsWith('gs://')) {
    const without = pathForCanon.slice('gs://'.length);
    const slash = without.indexOf('/');
    if (slash <= 0) {
      throw httpsError('failed-precondition', 'gs:// object path incomplete');
    }
    pathForCanon = decodeURIComponent(without.slice(slash + 1).replace(/^\/+/, ''));
  } else {
    pathForCanon = pathForCanon.replace(/^\/+/, '');
  }
  const pathDocKey = assertCanonicalModalityPath(pathForCanon, request.userId, requestId);
  if (DOC_KEY_TO_REF_FIELD[pathDocKey] !== refField) {
    throw httpsError('failed-precondition', 'Object docKey does not match requested document');
  }

  // Retrieve bytes for the authorized generation only (no latest fallback).
  const downloaded = await downloadGenerationScoped({
    storagePath: entry.storagePath,
    generation: expectedGen,
    requestId,
    docField: refField,
  });

  // Re-check authorization and version before releasing content (revocation / concurrent change window).
  const requestSnap2 = await requestRef.get();
  if (!requestSnap2.exists) {
    throw httpsError('not-found', 'Request not found');
  }
  request = requestSnap2.data() || {};
  await assertActorAuthorized(db, uid, request);
  if (request.requestVersion !== analyzedVersion) {
    throw httpsError('failed-precondition', 'Stale analyzed version');
  }
  const refs2 = request.requestedDocumentRefs || {};
  const entry2 = refs2[refField];
  const gen2 = entry2 ? generationToString(entry2.contentGeneration) : null;
  const path2 = entry2 && typeof entry2.storagePath === 'string' ? entry2.storagePath : null;
  if (gen2 !== expectedGen || path2 !== entry.storagePath) {
    throw httpsError('failed-precondition', 'Document evidence changed during read');
  }

  const contentBase64 = downloaded.buffer.toString('base64');
  // Defense: encoded payload must remain within callable budget.
  const encodedBytes = Buffer.byteLength(contentBase64, 'utf8');
  if (encodedBytes + RESPONSE_JSON_OVERHEAD_BUDGET > CALLABLE_RESPONSE_BUDGET_BYTES) {
    throw httpsError('failed-precondition', 'Document exceeds secure-read transport limit');
  }

  return {
    requestId,
    docKey: refField,
    requestVersion: analyzedVersion,
    storagePath: downloaded.storagePath,
    contentGeneration: downloaded.generation,
    bucket: downloaded.bucket,
    contentType: downloaded.contentType,
    size: downloaded.size,
    contentBase64,
    // Explicit contract markers for tests / future UI (not URLs).
    persistentUrlIssued: false,
    signedUrlIssued: false,
  };
}

const secureModalityDocumentRead = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  rejectUnexpectedInputFields(data || {});
  const db = admin.firestore();
  return secureModalityDocumentReadCore(db, {
    uid: context.auth.uid,
    requestId: data && data.requestId,
    docKey: data && data.docKey,
    analyzedVersion: data && data.analyzedVersion,
  });
});

module.exports = {
  secureModalityDocumentRead,
  secureModalityDocumentReadCore,
  liveDownloadGenerationScoped,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
  assertCanonicalModalityPath,
  normalizeTrustedObjectPath,
  rejectUnexpectedInputFields,
  ALLOWED_DOC_KEYS,
  MAX_SECURE_READ_CONTENT_BYTES,
  STORAGE_RULES_MAX_EXCLUSIVE,
  CALLABLE_RESPONSE_BUDGET_BYTES,
};
