/**
 * M270/M273 — Atomic administrative modality reapproval decision (callable).
 * Contract: M268. Rules boundary: M269/M271. Storage path: M272.
 * M273: live Storage object re-stat before approve (fail-closed).
 * M299: electric_bicycle operational transition branch (gated; conventional path preserved).
 * Does not initialize Admin SDK (entrypoint owns init). No Stripe / financial side effects.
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
  buildOperationalMarker,
  assertNoActiveOrdersInTxn,
  OPS_STORAGE_LOCK_COLLECTION,
} = require('./electricBicycleOperationalAuthorization');

const ALLOWED_MODALITIES = new Set(['motorcycle', 'car', 'bicycle']);
const ALLOWED_OPERATIONAL_MODALITIES = new Set(['motorcycle', 'car', 'bicycle', 'electric_bicycle']);
const DECIDABLE_STATUSES = new Set(['submitted', 'in_review']);
const TERMINAL_STATUSES = new Set(['approved', 'rejected', 'cancelled']);
const ALLOWED_DOC_KEYS = new Set([
  'cnh',
  'cnhImage',
  'vehicleDocument',
  'vd',
  'vehicle_document',
  'insurance',
]);

function httpsError(code, message) {
  return new functions.https.HttpsError(code, message);
}

function isBlockedStatus(status) {
  return status === 'blocked';
}

function modalityAllowed(t) {
  return typeof t === 'string' && ALLOWED_MODALITIES.has(t);
}

function modalityOperationallyAllowed(t) {
  return typeof t === 'string' && ALLOWED_OPERATIONAL_MODALITIES.has(t);
}

function assertEntryIntegrity(entry, key) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw httpsError('failed-precondition', `document integrity missing for ${key}`);
  }
  const pathOk =
    (typeof entry.storagePath === 'string' && entry.storagePath.length > 0) ||
    (typeof entry.url === 'string' && entry.url.length > 0);
  const genOk =
    (typeof entry.contentGeneration === 'string' && entry.contentGeneration.length > 0) ||
    (typeof entry.contentGeneration === 'number' && Number.isFinite(entry.contentGeneration)) ||
    (typeof entry.md5Hash === 'string' && entry.md5Hash.length > 0);
  if (!pathOk || !genOk) {
    throw httpsError(
      'failed-precondition',
      `document integrity incomplete for ${key} (path+generation required)`
    );
  }
}

function generationToString(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return null;
}

/**
 * Fail-closed documentary shape check: each required ref must be a map with
 * storagePath|url and contentGeneration|md5Hash.
 * M299: electric_bicycle requires no CNH/vehicleDocument (CPF/selfie reuse model).
 */
function assertDocumentRefsIntegrity(requestedModality, refs) {
  if (requestedModality === 'electric_bicycle') {
    if (refs == null) return;
    if (typeof refs !== 'object' || Array.isArray(refs)) {
      throw httpsError('failed-precondition', 'requestedDocumentRefs missing or invalid');
    }
    for (const key of ['cnhImage', 'vehicleDocument', 'insurance']) {
      if (refs[key] != null) assertEntryIntegrity(refs[key], key);
    }
    return;
  }
  if (!refs || typeof refs !== 'object' || Array.isArray(refs)) {
    throw httpsError('failed-precondition', 'requestedDocumentRefs missing or invalid');
  }
  const required = ['cnhImage', 'vehicleDocument'];
  for (const key of required) {
    assertEntryIntegrity(refs[key], key);
  }
  if (refs.insurance != null) {
    assertEntryIntegrity(refs.insurance, 'insurance');
  }
}

function refsEvidenceFingerprint(refs) {
  const keys = ['cnhImage', 'vehicleDocument', 'insurance'];
  const parts = [];
  for (const key of keys) {
    const entry = refs && refs[key];
    if (entry == null) continue;
    const path =
      typeof entry.storagePath === 'string'
        ? entry.storagePath
        : typeof entry.url === 'string'
          ? entry.url
          : '';
    const gen = generationToString(entry.contentGeneration) || '';
    const md5 = typeof entry.md5Hash === 'string' ? entry.md5Hash : '';
    parts.push(`${key}|${path}|${gen}|${md5}`);
  }
  return parts.join('||');
}

function mapApprovedDocuments(refs) {
  const out = {};
  for (const key of ['cnhImage', 'vehicleDocument', 'insurance', 'faceImage']) {
    if (!refs[key]) continue;
    const entry = refs[key];
    out[key] =
      typeof entry.url === 'string' && entry.url.length > 0
        ? entry.url
        : typeof entry.storagePath === 'string'
          ? entry.storagePath
          : null;
  }
  return out;
}

function resolveObjectPathFromEntry(entry) {
  if (entry && typeof entry.storagePath === 'string' && entry.storagePath.length > 0) {
    return { kind: 'path', value: entry.storagePath };
  }
  if (entry && typeof entry.url === 'string' && entry.url.length > 0) {
    return { kind: 'url', value: entry.url };
  }
  return null;
}

/**
 * Normalize client-provided object locator to a bucket-relative object path.
 * Rejects client-selected foreign buckets and non-canonical schemes without path.
 */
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
    // Do not fetch arbitrary HTTP URLs; only accept GCS JSON API style path embedding.
    // Fail-closed: HTTP(S) URLs are not authoritative object identity for approve.
    throw httpsError(
      'failed-precondition',
      'HTTP(S) document URLs are not accepted for live Storage verification; storagePath required'
    );
  }

  return trimmed.replace(/^\/+/, '');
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

/**
 * Default live Storage metadata reader (Admin SDK → trusted default bucket).
 * Generation is returned as string (no Number coercion of large IDs).
 */
async function liveGetFileMetadata({ storagePath }) {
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
  const file = bucket.file(objectPath);
  try {
    const [meta] = await file.getMetadata();
    if (!meta || typeof meta !== 'object') {
      throw httpsError('unavailable', 'Storage metadata response invalid');
    }
    if (meta.bucket && meta.bucket !== bucket.name) {
      throw httpsError('failed-precondition', 'Object bucket mismatch');
    }
    const generation = generationToString(meta.generation);
    if (!generation) {
      throw httpsError('failed-precondition', 'Storage object generation missing');
    }
    return {
      bucket: bucket.name,
      name: typeof meta.name === 'string' ? meta.name : objectPath,
      generation,
      metageneration: generationToString(meta.metageneration),
      size: meta.size != null ? String(meta.size) : undefined,
      contentType: typeof meta.contentType === 'string' ? meta.contentType : undefined,
      md5Hash: typeof meta.md5Hash === 'string' ? meta.md5Hash : undefined,
    };
  } catch (err) {
    if (err instanceof functions.https.HttpsError) throw err;
    const code = err && (err.code || err.statusCode || err.status);
    if (code === 404 || code === '404' || code === 'ENOENT' || code === 'not-found') {
      throw httpsError('failed-precondition', 'Storage object missing');
    }
    if (code === 408 || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
      throw httpsError('deadline-exceeded', 'Storage metadata timeout');
    }
    throw httpsError('unavailable', 'Storage metadata verification failed');
  }
}

/**
 * Live re-stat of reviewed document objects for approve.
 * Compares request evidence (contentGeneration and/or md5Hash) to Storage metadata.
 */
async function verifyReviewedStorageObjects(getFileMetadata, ctx) {
  const { requestId, userId, analyzedVersion, requestVersion, refs, requestedModality } = ctx;
  if (requestVersion !== analyzedVersion) {
    throw httpsError('failed-precondition', 'Stale analyzed version');
  }
  assertDocumentRefsIntegrity(requestedModality || null, refs);

  // Electric: no mandatory modality docs; optional present refs still verified.
  if (requestedModality === 'electric_bicycle') {
    const optionalKeys = ['cnhImage', 'vehicleDocument', 'insurance'].filter(
      (k) => refs && refs[k] != null
    );
    if (optionalKeys.length === 0) {
      return refsEvidenceFingerprint(refs || {});
    }
  }

  const keys = ['cnhImage', 'vehicleDocument'];
  if (refs.insurance != null) keys.push('insurance');

  for (const key of keys) {
    if (requestedModality === 'electric_bicycle' && refs[key] == null) continue;
    const entry = refs[key];
    if (entry.bucket != null) {
      throw httpsError('failed-precondition', 'Client-supplied bucket is not trusted');
    }
    const resolved = resolveObjectPathFromEntry(entry);
    if (!resolved || resolved.kind !== 'path') {
      throw httpsError(
        'failed-precondition',
        `storagePath required for live verification (${key})`
      );
    }

    let pathForCanon;
    if (resolved.value.startsWith('gs://')) {
      const without = resolved.value.slice('gs://'.length);
      const slash = without.indexOf('/');
      if (slash <= 0) {
        throw httpsError('failed-precondition', 'gs:// object path incomplete');
      }
      pathForCanon = decodeURIComponent(without.slice(slash + 1).replace(/^\/+/, ''));
    } else {
      pathForCanon = resolved.value.replace(/^\/+/, '');
    }
    assertCanonicalModalityPath(pathForCanon, userId, requestId);

    const expectedGen = generationToString(entry.contentGeneration);
    const expectedMd5 = typeof entry.md5Hash === 'string' ? entry.md5Hash : null;
    if (!expectedGen && !expectedMd5) {
      throw httpsError('failed-precondition', `No verifiable integrity evidence for ${key}`);
    }

    let meta;
    try {
      meta = await getFileMetadata({
        storagePath: resolved.value,
        expectedGeneration: expectedGen,
        expectedMd5,
        requestId,
        docField: key,
      });
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      throw httpsError('unavailable', 'Storage metadata verification failed');
    }

    if (!meta || typeof meta !== 'object') {
      throw httpsError('unavailable', 'Storage metadata response invalid');
    }
    const liveGen = generationToString(meta.generation);
    if (!liveGen) {
      throw httpsError('failed-precondition', 'Storage object generation missing');
    }

    // Generation binding is authoritative when present on the request evidence.
    if (expectedGen != null) {
      if (liveGen !== expectedGen) {
        throw httpsError('failed-precondition', `Storage generation mismatch for ${key}`);
      }
    } else if (expectedMd5) {
      if (typeof meta.md5Hash !== 'string' || meta.md5Hash !== expectedMd5) {
        throw httpsError('failed-precondition', `Storage md5Hash mismatch for ${key}`);
      }
    }

    // Content-Type is recorded for diagnostics only — never sufficient alone.
    void meta.contentType;
    void meta.metageneration;
  }

  return refsEvidenceFingerprint(refs);
}

/**
 * Core decision logic (unit/integration testable).
 * @param {FirebaseFirestore.Firestore} db
 * @param {{ uid: string, decision: 'approve'|'reject', requestId: string, analyzedVersion: number, decisionId: string, rejectionReason?: string }} input
 * @param {{ getFileMetadata?: Function }} [deps] test seam for Storage accessor (production uses live Admin SDK)
 */
async function decideModalityChangeRequestCore(db, input, deps = {}) {
  const { uid, decision, requestId, analyzedVersion, decisionId, rejectionReason } = input;
  const getFileMetadata =
    typeof deps.getFileMetadata === 'function' ? deps.getFileMetadata : liveGetFileMetadata;

  if (!uid || typeof uid !== 'string') {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  if (decision !== 'approve' && decision !== 'reject') {
    throw httpsError('invalid-argument', 'decision must be approve or reject');
  }
  if (!requestId || typeof requestId !== 'string') {
    throw httpsError('invalid-argument', 'requestId required');
  }
  if (typeof analyzedVersion !== 'number' || !Number.isInteger(analyzedVersion) || analyzedVersion < 1) {
    throw httpsError('invalid-argument', 'analyzedVersion required');
  }
  if (!decisionId || typeof decisionId !== 'string') {
    throw httpsError('invalid-argument', 'decisionId required');
  }
  if (decision === 'reject') {
    if (typeof rejectionReason !== 'string' || rejectionReason.trim().length === 0) {
      throw httpsError('invalid-argument', 'rejectionReason required');
    }
  }

  const requestRef = db.collection('modality_change_requests').doc(requestId);
  const adminUserRef = db.collection('users').doc(uid);

  // Approve: live Storage re-stat BEFORE Firestore commit (Storage ⊄ Firestore txn).
  // Rejection does not require Storage per M270/M268 reject contract.
  // Idempotent terminal replay skips Storage.
  let approvedEvidenceFingerprint = null;
  if (decision === 'approve') {
    const preSnap = await requestRef.get();
    if (preSnap.exists) {
      const pre = preSnap.data() || {};
      const idempotentReplay =
        TERMINAL_STATUSES.has(pre.status) &&
        pre.decisionId === decisionId &&
        pre.status === 'approved';
      if (!idempotentReplay) {
        if (TERMINAL_STATUSES.has(pre.status)) {
          throw httpsError('failed-precondition', 'Request already decided or cancelled');
        }
        if (!DECIDABLE_STATUSES.has(pre.status)) {
          throw httpsError('failed-precondition', 'Request not in decidable state');
        }
        if (pre.requestVersion !== analyzedVersion) {
          throw httpsError('failed-precondition', 'Stale analyzed version');
        }
        if (!pre.userId || !pre.driverId) {
          throw httpsError('failed-precondition', 'Request ownership fields missing');
        }
        // Narrow TOCTOU: verify immediately before entering the transaction.
        approvedEvidenceFingerprint = await verifyReviewedStorageObjects(getFileMetadata, {
          requestId,
          userId: pre.userId,
          analyzedVersion,
          requestVersion: pre.requestVersion,
          refs: pre.requestedDocumentRefs || {},
          requestedModality: pre.requestedModality,
        });

        // M299: electric transition — re-stat cadastral selfie bound to proposal classification.
        if (pre.requestedModality === 'electric_bicycle') {
          const proposalClass = pre.electricBicycleProposalClassification;
          if (!proposalClass || proposalClass.decision !== 'approved') {
            throw httpsError(
              'failed-precondition',
              'Approved electric proposal classification required'
            );
          }
          if (proposalClass.criteriaVersion !== CRITERIA_VERSION) {
            throw httpsError('failed-precondition', 'Proposal classification criteriaVersion mismatch');
          }
          const evidence = proposalClass.reviewedDocumentEvidence || proposalClass.reviewedSelfieEvidence;
          if (!evidence || typeof evidence !== 'object') {
            throw httpsError('failed-precondition', 'Proposal classification selfie evidence missing');
          }
          const driverPreSnap = await db.collection('delivery_drivers').doc(pre.driverId).get();
          if (!driverPreSnap.exists) {
            throw httpsError('not-found', 'Driver registration not found');
          }
          const driverPre = driverPreSnap.data() || {};
          const reviewed = cloneReviewedSelfieEvidence({
            storagePath: evidence.storagePath,
            contentGeneration: generationToString(evidence.contentGeneration),
          });
          await verifyReviewedSelfieAgainstDriver(driverPre, reviewed, deps);
        }
      }
    }
  }

  const result = await db.runTransaction(async (tx) => {
    const [adminSnap, requestSnap] = await Promise.all([tx.get(adminUserRef), tx.get(requestRef)]);

    if (!adminSnap.exists) {
      throw httpsError('permission-denied', 'Administrative identity missing');
    }
    const adminData = adminSnap.data() || {};
    if (adminData.role !== 'admin') {
      throw httpsError('permission-denied', 'Administrative authority required');
    }
    if (isBlockedStatus(adminData.status)) {
      throw httpsError('permission-denied', 'Administrator blocked');
    }

    if (!requestSnap.exists) {
      throw httpsError('not-found', 'Request not found');
    }
    const request = requestSnap.data() || {};

    if (
      TERMINAL_STATUSES.has(request.status) &&
      request.decisionId === decisionId &&
      ((decision === 'approve' && request.status === 'approved') ||
        (decision === 'reject' && request.status === 'rejected'))
    ) {
      return {
        idempotent: true,
        status: request.status,
        requestId,
        decisionId,
        driverId: request.driverId,
      };
    }

    if (TERMINAL_STATUSES.has(request.status)) {
      throw httpsError('failed-precondition', 'Request already decided or cancelled');
    }
    if (!DECIDABLE_STATUSES.has(request.status)) {
      throw httpsError('failed-precondition', 'Request not in decidable state');
    }
    if (request.requestVersion !== analyzedVersion) {
      throw httpsError('failed-precondition', 'Stale analyzed version');
    }

    if (!request.driverId || !request.userId) {
      throw httpsError('failed-precondition', 'Request ownership fields missing');
    }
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

    if (!modalityOperationallyAllowed(request.requestedModality)) {
      throw httpsError('failed-precondition', 'Requested modality not operationally allowed');
    }
    if (request.requestedModality === request.previousModality) {
      throw httpsError('failed-precondition', 'Requested modality equals previous');
    }
    if (
      !request.requestedVehicle ||
      typeof request.requestedVehicle !== 'object' ||
      request.requestedVehicle.type !== request.requestedModality
    ) {
      throw httpsError('failed-precondition', 'requestedVehicle inconsistent');
    }

    const isElectric = request.requestedModality === 'electric_bicycle';

    // Shape check for both approve and reject (reject does not live-re-stat Storage).
    assertDocumentRefsIntegrity(
      request.requestedModality,
      request.requestedDocumentRefs || (isElectric ? {} : null)
    );

    if (decision === 'approve') {
      const liveFp = refsEvidenceFingerprint(request.requestedDocumentRefs || {});
      if (!approvedEvidenceFingerprint || liveFp !== approvedEvidenceFingerprint) {
        throw httpsError(
          'failed-precondition',
          'Document evidence changed after storage verification'
        );
      }
    }

    const nowIso = new Date().toISOString();

    if (decision === 'reject') {
      tx.update(requestRef, {
        status: 'rejected',
        reviewedBy: uid,
        reviewedAt: nowIso,
        rejectionReason: rejectionReason.trim(),
        decisionId,
      });
      return {
        idempotent: false,
        status: 'rejected',
        requestId,
        decisionId,
        driverId: request.driverId,
        previousModality: request.previousModality,
      };
    }

    // Active delivery concurrency gate (electric and conventional transitions).
    await assertNoActiveOrdersInTxn(tx, db, request.driverId, request.userId);

    if (isElectric) {
      const proposalClass = request.electricBicycleProposalClassification;
      if (!proposalClass || proposalClass.decision !== 'approved') {
        throw httpsError(
          'failed-precondition',
          'Approved electric proposal classification required'
        );
      }
      if (proposalClass.criteriaVersion !== CRITERIA_VERSION) {
        throw httpsError('failed-precondition', 'Proposal classification criteriaVersion mismatch');
      }
      if (!request.electricBicycleTechnicalDeclaration) {
        throw httpsError('failed-precondition', 'Electric technical declaration missing on request');
      }
      const requestDecl = cloneTechnicalDeclaration(request.electricBicycleTechnicalDeclaration);
      if (
        proposalClass.technicalDeclaration &&
        JSON.stringify(cloneTechnicalDeclaration(proposalClass.technicalDeclaration)) !==
          JSON.stringify(requestDecl)
      ) {
        throw httpsError('failed-precondition', 'Declaration diverged from proposal classification');
      }
      const proposedIdentity = canonicalizeVehicleIdentity({
        type: request.requestedVehicle.type,
        brand: request.requestedVehicle.brand,
        model: request.requestedVehicle.model,
        year: request.requestedVehicle.year,
        color: request.requestedVehicle.color,
      });
      if (
        proposalClass.analyzedVehicleIdentity &&
        !vehicleIdentitiesEqual(
          proposedIdentity,
          canonicalizeVehicleIdentity(proposalClass.analyzedVehicleIdentity)
        )
      ) {
        throw httpsError('failed-precondition', 'Proposed vehicle identity diverged from classification');
      }

      const declarationFingerprint = technicalDeclarationFingerprint(requestDecl);
      const marker = buildOperationalMarker({
        decisionId,
        source: 'modality_request',
        sourceId: requestId,
        vehicleIdentity: proposedIdentity,
        declarationFingerprint,
        classificationDecisionId: proposalClass.decisionId,
        authorizedBy: uid,
        authorizedAt: nowIso,
        boundTechnicalDeclaration: requestDecl,
      });

      const existingDocs =
        driver.documents && typeof driver.documents === 'object' ? { ...driver.documents } : {};
      // Preserve cadastral faceImage; electric has no mandatory modality docs to merge.
      const approvedDocs = mapApprovedDocuments(request.requestedDocumentRefs || {});
      const mergedDocs = { ...existingDocs, ...approvedDocs };

      tx.update(driverRef, {
        vehicle: {
          type: request.requestedVehicle.type,
          brand: request.requestedVehicle.brand,
          model: request.requestedVehicle.model,
          year: request.requestedVehicle.year,
          plate: request.requestedVehicle.plate || '',
          color: request.requestedVehicle.color,
        },
        documents: mergedDocs,
        electricBicycleTechnicalDeclaration: requestDecl,
        electricBicycleOperationalAuthorization: marker,
        updatedAt: nowIso,
      });

      const storageLockRef = db.collection(OPS_STORAGE_LOCK_COLLECTION).doc(request.userId);
      tx.set(storageLockRef, {
        driverId: request.driverId,
        authorized: true,
        decisionId,
        source: 'modality_request',
        lockedAt: nowIso,
      });
    } else {
      if (!modalityAllowed(request.requestedModality)) {
        throw httpsError('failed-precondition', 'Requested modality not operationally allowed');
      }
      const approvedDocs = mapApprovedDocuments(request.requestedDocumentRefs);
      const existingDocs =
        driver.documents && typeof driver.documents === 'object' ? { ...driver.documents } : {};
      const mergedDocs = { ...existingDocs, ...approvedDocs };

      const driverUpdate = {
        vehicle: {
          type: request.requestedVehicle.type,
          brand: request.requestedVehicle.brand,
          model: request.requestedVehicle.model,
          year: request.requestedVehicle.year,
          plate: request.requestedVehicle.plate,
          color: request.requestedVehicle.color,
        },
        documents: mergedDocs,
        updatedAt: nowIso,
      };
      // Leaving electric: clear operational marker + storage lock.
      if (operationalType === 'electric_bicycle') {
        driverUpdate.electricBicycleOperationalAuthorization = admin.firestore.FieldValue.delete();
        const storageLockRef = db.collection(OPS_STORAGE_LOCK_COLLECTION).doc(request.userId);
        tx.delete(storageLockRef);
      }

      tx.update(driverRef, driverUpdate);
    }

    tx.update(requestRef, {
      status: 'approved',
      reviewedBy: uid,
      reviewedAt: nowIso,
      decisionId,
      operationalCommit: {
        applied: true,
        committedAt: nowIso,
        committedModality: request.requestedModality,
      },
    });

    return {
      idempotent: false,
      status: 'approved',
      requestId,
      decisionId,
      driverId: request.driverId,
      previousModality: request.previousModality,
      committedModality: request.requestedModality,
    };
  });

  return result;
}

const decideModalityChangeRequest = functions.https.onCall(async (data, context) => {
  if (!context.auth || !context.auth.uid) {
    throw httpsError('unauthenticated', 'Authentication required');
  }
  const db = admin.firestore();
  return decideModalityChangeRequestCore(db, {
    uid: context.auth.uid,
    decision: data && data.decision,
    requestId: data && data.requestId,
    analyzedVersion: data && data.analyzedVersion,
    decisionId: data && data.decisionId,
    rejectionReason: data && data.rejectionReason,
  });
});

module.exports = {
  decideModalityChangeRequest,
  decideModalityChangeRequestCore,
  assertDocumentRefsIntegrity,
  verifyReviewedStorageObjects,
  liveGetFileMetadata,
  normalizeTrustedObjectPath,
  assertCanonicalModalityPath,
  refsEvidenceFingerprint,
  generationToString,
  ALLOWED_MODALITIES,
  ALLOWED_DOC_KEYS,
};
