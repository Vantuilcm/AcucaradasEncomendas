/**
 * M288 — Generation-bound secure initial-registration selfie read (callable).
 * Admin-only. Resolves delivery_drivers/{id}.documents.faceImage server-side.
 * Read-only: no classification/business/Storage metadata writes; no download/signed URLs.
 * Does not initialize Admin SDK (entrypoint owns init).
 * Does not modify M275/M285.
 */
'use strict';

const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

const ALLOWED_INPUT_KEYS = new Set(['driverId']);
const DOC_KEY = 'faceImage';
const FACE_LEAF = 'face.jpg';

/** M272 Storage Rules: request.resource.size < 10 * 1024 * 1024 */
const STORAGE_RULES_MAX_EXCLUSIVE = 10 * 1024 * 1024;

/**
 * Callable JSON + Base64 response budget (under typical ~10MiB HTTP envelope).
 * Raw content ceiling accounts for ~4/3 Base64 expansion + identity JSON overhead.
 */
const CALLABLE_RESPONSE_BUDGET_BYTES = 8 * 1024 * 1024;
const RESPONSE_JSON_OVERHEAD_BUDGET = 256 * 1024;
const MAX_SECURE_READ_CONTENT_BYTES = Math.floor(
  ((CALLABLE_RESPONSE_BUDGET_BYTES - RESPONSE_JSON_OVERHEAD_BUDGET) * 3) / 4
);

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'www.googleapis.com',
]);

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function isBlockedStatus(status) {
  return status === 'blocked' || status === 'revoked';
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

/**
 * Parse M286 historical Firebase download URL into trusted bucket + object path.
 * Never fetches HTTP. Never returns or logs the download token.
 */
function parseInitialRegistrationFaceReference(rawUrl, trustedBucketName) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw httpsError('failed-precondition', 'Selfie reference missing');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.includes('\0') || trimmed.includes('..')) {
    throw httpsError('failed-precondition', 'Selfie reference invalid');
  }
  if (!/^https:\/\//i.test(trimmed)) {
    throw httpsError('failed-precondition', 'Selfie reference must be HTTPS download URL');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    throw httpsError('failed-precondition', 'Selfie reference URL malformed');
  }

  if (parsed.protocol !== 'https:') {
    throw httpsError('failed-precondition', 'Selfie reference protocol not trusted');
  }
  const host = parsed.hostname.toLowerCase();
  if (!TRUSTED_DOWNLOAD_HOSTS.has(host)) {
    throw httpsError('failed-precondition', 'Selfie reference host not trusted');
  }

  // firebasestorage.googleapis.com/v0/b/{bucket}/o/{urlencodedPath}
  const m = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
  if (!m) {
    throw httpsError('failed-precondition', 'Selfie reference path not trusted');
  }
  const bucketFromUrl = decodeURIComponent(m[1]);
  let objectPath;
  try {
    objectPath = decodeURIComponent(m[2]);
  } catch (_) {
    throw httpsError('failed-precondition', 'Selfie reference object path malformed');
  }

  if (!trustedBucketName || bucketFromUrl !== trustedBucketName) {
    throw httpsError('failed-precondition', 'Object bucket not trusted');
  }
  if (!objectPath || objectPath.includes('\0') || objectPath.includes('..')) {
    throw httpsError('failed-precondition', 'Object path invalid');
  }
  objectPath = objectPath.replace(/^\/+/, '');

  return { bucket: bucketFromUrl, objectPath };
}

/**
 * Enforce initial-registration selfie path under the authoritative owner.
 * Rejects modality_requests and non-face objects.
 */
function assertCanonicalInitialFacePath(objectPath, ownerUserId) {
  if (typeof ownerUserId !== 'string' || !ownerUserId) {
    throw httpsError('failed-precondition', 'Driver ownership missing for path check');
  }
  if (typeof objectPath !== 'string' || !objectPath) {
    throw httpsError('failed-precondition', 'Object path missing');
  }
  if (objectPath.includes('\\') || objectPath.includes('\0') || objectPath.includes('..')) {
    throw httpsError('failed-precondition', 'Object path invalid');
  }

  const prefix = `delivery_drivers/${ownerUserId}/`;
  if (!objectPath.startsWith(prefix)) {
    throw httpsError('failed-precondition', 'Object path outside owner registration namespace');
  }
  const remainder = objectPath.slice(prefix.length);
  if (!remainder || remainder.startsWith('/')) {
    throw httpsError('failed-precondition', 'Object path incomplete');
  }
  const segments = remainder.split('/');
  if (segments.length < 2) {
    throw httpsError('failed-precondition', 'Object path incomplete');
  }
  if (segments[0] === 'modality_requests') {
    throw httpsError('failed-precondition', 'modality_requests not readable by this function');
  }
  const leaf = segments[segments.length - 1];
  if (leaf !== FACE_LEAF) {
    throw httpsError('failed-precondition', 'Object is not the initial-registration selfie');
  }
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw httpsError('failed-precondition', 'Object path invalid');
    }
  }
  return objectPath;
}

/**
 * Resolve live generation from authoritative metadata, then download THAT generation only.
 * No latest fallback after generation resolution. No signed/persistent URLs.
 */
async function liveDownloadCurrentGenerationScoped({ objectPath }) {
  let bucket;
  try {
    bucket = admin.storage().bucket();
  } catch (err) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unavailable');
  }
  if (!bucket || typeof bucket.name !== 'string' || !bucket.name) {
    throw httpsError('failed-precondition', 'Trusted Storage bucket unresolved');
  }

  const headFile = bucket.file(objectPath);
  let headMeta;
  try {
    const [m] = await headFile.getMetadata();
    headMeta = m;
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Storage object missing or unavailable');
    }
    if (code === 408 || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
      throw httpsError('deadline-exceeded', 'Storage metadata timeout');
    }
    throw httpsError('unavailable', 'Storage metadata verification failed');
  }

  if (!headMeta || typeof headMeta !== 'object') {
    throw httpsError('unavailable', 'Storage metadata response invalid');
  }
  if (headMeta.bucket && headMeta.bucket !== bucket.name) {
    throw httpsError('failed-precondition', 'Object bucket mismatch');
  }

  const liveGen = generationToString(headMeta.generation);
  if (!liveGen) {
    throw httpsError('failed-precondition', 'Storage object generation missing or unavailable');
  }
  const safeGeneration = assertGenerationPrecisionForInstalledSdk(liveGen);

  const sizeNum =
    typeof headMeta.size === 'number'
      ? headMeta.size
      : typeof headMeta.size === 'string' && /^\d+$/.test(headMeta.size)
        ? Number(headMeta.size)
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

  const contentType = typeof headMeta.contentType === 'string' ? headMeta.contentType : '';
  if (!contentType.startsWith('image/')) {
    throw httpsError('failed-precondition', 'Unsupported selfie contentType');
  }

  // Download the exact generation reported by metadata (no path-only latest download).
  const genFile = bucket.file(objectPath, { generation: safeGeneration });
  let genMeta;
  try {
    const [m] = await genFile.getMetadata();
    genMeta = m;
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Storage object generation missing or unavailable');
    }
    throw httpsError('unavailable', 'Storage generation metadata verification failed');
  }
  const confirmedGen = generationToString(genMeta && genMeta.generation);
  if (!confirmedGen || confirmedGen !== safeGeneration) {
    throw httpsError('failed-precondition', 'Storage generation mismatch');
  }

  let buffer;
  try {
    const [buf] = await genFile.download();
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
    throw httpsError('failed-precondition', 'Storage object size mismatch');
  }

  return {
    bucket: bucket.name,
    name: typeof genMeta.name === 'string' ? genMeta.name : objectPath,
    storagePath: objectPath,
    generation: safeGeneration,
    contentType,
    size: buffer.length,
    buffer,
  };
}

async function assertAdminAuthorized(db, uid, driverUserId) {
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
  if (typeof driverUserId === 'string' && driverUserId && driverUserId === uid) {
    throw httpsError('permission-denied', 'Self-approval forbidden');
  }
  return userData;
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
 * Core secure read (unit/integration testable).
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ uid: string, driverId: string }} input
 * @param {{ downloadCurrentGenerationScoped?: Function, resolveTrustedBucketName?: Function }} [deps]
 */
async function secureInitialRegistrationDocumentReadCore(db, input, deps = {}) {
  const downloadCurrentGenerationScoped =
    typeof deps.downloadCurrentGenerationScoped === 'function'
      ? deps.downloadCurrentGenerationScoped
      : liveDownloadCurrentGenerationScoped;
  const resolveBucket =
    typeof deps.resolveTrustedBucketName === 'function'
      ? deps.resolveTrustedBucketName
      : resolveTrustedBucketName;

  const { uid, driverId } = input || {};

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (!driverId || typeof driverId !== 'string') {
    throw httpsError('invalid-argument', 'driverId required');
  }

  const driverRef = db.collection('delivery_drivers').doc(driverId);
  const driverSnap = await driverRef.get();
  if (!driverSnap.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  let driver = driverSnap.data() || {};
  if (!driver.userId || typeof driver.userId !== 'string') {
    throw httpsError('failed-precondition', 'Driver ownership missing');
  }

  await assertAdminAuthorized(db, uid, driver.userId);

  if (!driver.vehicle || typeof driver.vehicle !== 'object' || Array.isArray(driver.vehicle)) {
    throw httpsError('failed-precondition', 'Driver vehicle identity missing');
  }
  if (driver.vehicle.type !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Driver modality is not electric_bicycle');
  }
  if (!('status' in driver) || typeof driver.status !== 'string') {
    throw httpsError('failed-precondition', 'Driver status missing');
  }
  if (driver.status !== 'pending') {
    throw httpsError('failed-precondition', 'Driver status incompatible for classification review');
  }

  const docs = driver.documents;
  if (!docs || typeof docs !== 'object' || Array.isArray(docs)) {
    throw httpsError('failed-precondition', 'Selfie required');
  }
  const faceRef = docs.faceImage;
  if (typeof faceRef !== 'string' || faceRef.trim().length === 0) {
    throw httpsError('failed-precondition', 'Selfie required');
  }

  const trustedBucket = resolveBucket();
  const parsed = parseInitialRegistrationFaceReference(faceRef, trustedBucket);
  const objectPath = assertCanonicalInitialFacePath(parsed.objectPath, driver.userId);
  const faceRefAtResolve = faceRef.trim();

  const downloaded = await downloadCurrentGenerationScoped({ objectPath });

  // Re-check authorization and reference before releasing content.
  const driverSnap2 = await driverRef.get();
  if (!driverSnap2.exists) {
    throw httpsError('not-found', 'Driver registration not found');
  }
  driver = driverSnap2.data() || {};
  await assertAdminAuthorized(db, uid, driver.userId);
  if (!driver.vehicle || driver.vehicle.type !== 'electric_bicycle') {
    throw httpsError('failed-precondition', 'Driver modality is not electric_bicycle');
  }
  if (driver.status !== 'pending') {
    throw httpsError('failed-precondition', 'Driver status incompatible for classification review');
  }
  const faceRef2 =
    driver.documents && typeof driver.documents.faceImage === 'string'
      ? driver.documents.faceImage.trim()
      : '';
  if (!faceRef2 || faceRef2 !== faceRefAtResolve) {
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
    driverId,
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

const secureInitialRegistrationDocumentRead = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  rejectUnexpectedInputFields(data || {});
  const db = admin.firestore();
  return secureInitialRegistrationDocumentReadCore(db, {
    uid: context.auth.uid,
    driverId: data && data.driverId,
  });
});

module.exports = {
  secureInitialRegistrationDocumentRead,
  secureInitialRegistrationDocumentReadCore,
  liveDownloadCurrentGenerationScoped,
  parseInitialRegistrationFaceReference,
  assertCanonicalInitialFacePath,
  generationToString,
  assertGenerationPrecisionForInstalledSdk,
  rejectUnexpectedInputFields,
  ALLOWED_INPUT_KEYS,
  DOC_KEY,
  FACE_LEAF,
  MAX_SECURE_READ_CONTENT_BYTES,
  STORAGE_RULES_MAX_EXCLUSIVE,
  CALLABLE_RESPONSE_BUDGET_BYTES,
};
