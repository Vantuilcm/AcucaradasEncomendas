/**
 * M276 — Courier modality change request client (modality_change_requests only).
 * M298 — electric_bicycle requestable in proposal flow only (not operational enablement).
 * Sequence: create draft → Storage upload (draft) → update refs → submit / cancel.
 * Document view: secureModalityDocumentRead only (generation-bound callable; no client URL issuance).
 * Never writes electricBicycleProposalClassification (M294 lock).
 */
import type { ElectricBicycleTechnicalDeclaration } from '../types/DeliveryDriver';
import { getCourierDocumentPolicy } from '../utils/courierDocumentPolicy';

export type ModalityRequestStatus =
  | 'draft'
  | 'submitted'
  | 'in_review'
  | 'approved'
  | 'rejected'
  | 'cancelled';

export type RequestModalityType = 'motorcycle' | 'car' | 'bicycle' | 'electric_bicycle';

export type RequestedVehicle = {
  type: RequestModalityType;
  brand: string;
  model: string;
  year: number;
  plate: string;
  color: string;
};

/** Authoritative proposal classification map (M293/M296). Admin SDK / Function only. */
export type ElectricBicycleProposalClassificationRecord = {
  decision?: 'approved' | 'rejected' | string;
  decisionId?: string;
  criteriaVersion?: string;
  analyzedRequestVersion?: number;
  proposedVehicleIdentity?: {
    type: string;
    brand: string;
    model: string;
    year: number;
    color: string;
  };
  previousModality?: string;
  technicalDeclarationFingerprint?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  reviewedDocumentEvidence?: {
    docKey?: string;
    bucket?: string;
    storagePath?: string;
    contentGeneration?: string;
  };
};

export type DocumentRefEntry = {
  storagePath: string;
  contentGeneration: string;
};

export type RequestedDocumentRefs = {
  cnhImage?: DocumentRefEntry;
  vehicleDocument?: DocumentRefEntry;
  insurance?: DocumentRefEntry;
};

export type ModalityChangeRequest = {
  id: string;
  driverId: string;
  userId: string;
  requestedModality: RequestModalityType;
  requestedVehicle: RequestedVehicle;
  requestedDocumentRefs: RequestedDocumentRefs;
  requestVersion: number;
  status: ModalityRequestStatus;
  createdAt: string;
  previousModality?: RequestModalityType;
  submittedAt?: string;
  rejectionReason?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  decisionId?: string;
  operationalCommit?: { applied?: boolean; committedModality?: string; committedAt?: string };
  /** M292 technical declaration for electric proposals (client-editable before submit). */
  electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  /** M296 authoritative proposal classification — never written by client UI. */
  electricBicycleProposalClassification?: ElectricBicycleProposalClassificationRecord;
};

export type SecureDocumentReadResult = {
  requestId: string;
  docKey: string;
  requestVersion: number;
  storagePath: string;
  contentGeneration: string;
  bucket: string;
  contentType: string;
  size: number;
  contentBase64: string;
  persistentUrlIssued: boolean;
  signedUrlIssued: boolean;
};

const REQUEST_COLLECTION = 'modality_change_requests';
const OPEN_STATUSES: ModalityRequestStatus[] = ['draft', 'submitted', 'in_review'];
/** Conventional modalities eligible as previousModality / operational approval helpers. */
const ENABLED_MODALITIES: RequestModalityType[] = ['motorcycle', 'car', 'bicycle'];
/** Modalities that may be proposed via modality_change_requests (M292 allowlist). */
const REQUESTABLE_MODALITIES: RequestModalityType[] = [
  'motorcycle',
  'car',
  'bicycle',
  'electric_bicycle',
];
const DOC_KEYS = ['cnhImage', 'vehicleDocument', 'insurance'] as const;

export function isEnabledRequestModality(value: unknown): value is RequestModalityType {
  return typeof value === 'string' && (ENABLED_MODALITIES as string[]).includes(value);
}

/** M298: includes electric_bicycle for courier proposal create/edit/submit only. */
export function isRequestableModality(value: unknown): value is RequestModalityType {
  return typeof value === 'string' && (REQUESTABLE_MODALITIES as string[]).includes(value);
}

export function cloneTechnicalDeclarationForRequest(
  raw: ElectricBicycleTechnicalDeclaration
): ElectricBicycleTechnicalDeclaration {
  const out: ElectricBicycleTechnicalDeclaration = {
    twoWheels: raw.twoWheels,
    auxiliaryMotorNominalPowerWattsMax: raw.auxiliaryMotorNominalPowerWattsMax,
    pedalAssist: raw.pedalAssist,
    electricAssistSpeedLimitKmh: raw.electricAssistSpeedLimitKmh,
    noManualPropulsionThrottle: raw.noManualPropulsionThrottle,
  };
  if (raw.walkAssistModeMaxKmh !== undefined) {
    out.walkAssistModeMaxKmh = raw.walkAssistModeMaxKmh;
  }
  return out;
}

export function proposalClassificationStatusLabel(
  rec: ElectricBicycleProposalClassificationRecord | undefined
): string {
  if (!rec || typeof rec.decision !== 'string') return 'Aguardando classificação administrativa';
  if (rec.decision === 'approved') {
    return 'Classificação da proposta: aprovada (não altera a modalidade operacional)';
  }
  if (rec.decision === 'rejected') {
    return 'Classificação da proposta: rejeitada (modalidade operacional preservada)';
  }
  return `Classificação da proposta: ${rec.decision}`;
}

export function assertGenerationString(value: unknown): string {
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    if (String(Number(value)) !== value || !Number.isSafeInteger(Number(value))) {
      throw new Error('Geração do documento fora da precisão segura.');
    }
    return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  throw new Error('Geração do documento inválida.');
}

export function buildModalityObjectPath(
  userId: string,
  requestId: string,
  docKey: (typeof DOC_KEYS)[number]
): string {
  return `delivery_drivers/${userId}/modality_requests/${requestId}/${docKey}`;
}

export function requiredDocumentKeysForModality(
  modality: RequestModalityType
): Array<'cnhImage' | 'vehicleDocument'> {
  const policy = getCourierDocumentPolicy(modality);
  if (!policy) {
    return ['cnhImage', 'vehicleDocument'];
  }
  const keys: Array<'cnhImage' | 'vehicleDocument'> = [];
  if (policy.cnh) keys.push('cnhImage');
  if (policy.vehicleDocument) keys.push('vehicleDocument');
  return keys;
}

export function refsCompleteForSubmit(
  modality: RequestModalityType,
  refs: RequestedDocumentRefs
): { ok: true } | { ok: false; message: string } {
  for (const key of requiredDocumentKeysForModality(modality)) {
    const entry = refs[key];
    if (!entry?.storagePath || !entry?.contentGeneration) {
      return { ok: false, message: `Documento obrigatório ausente: ${key}.` };
    }
    try {
      assertGenerationString(entry.contentGeneration);
    } catch {
      return { ok: false, message: `Geração inválida para ${key}.` };
    }
  }
  if (refs.insurance) {
    if (!refs.insurance.storagePath || !refs.insurance.contentGeneration) {
      return { ok: false, message: 'Referência de seguro incompleta.' };
    }
    try {
      assertGenerationString(refs.insurance.contentGeneration);
    } catch {
      return { ok: false, message: 'Geração inválida para seguro.' };
    }
  }
  return { ok: true };
}

function newRequestId(): string {
  return `mcr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function firestoreApi() {
  return require('../config/firebase').f as {
    doc: (...args: any[]) => any;
    setDoc: (ref: any, data: any) => Promise<void>;
    updateDoc: (ref: any, data: any) => Promise<void>;
    getDoc: (ref: any) => Promise<{ exists: () => boolean; data: () => any; id: string }>;
    collection: (...args: any[]) => any;
    query: (...args: any[]) => any;
    where: (...args: any[]) => any;
    getDocs: (q: any) => Promise<{ docs: Array<{ id: string; data: () => any }> }>;
  };
}

export class ModalityChangeRequestService {
  async listOpenRequestsForUser(userId: string): Promise<ModalityChangeRequest[]> {
    const f = firestoreApi();
    const q = f.query(
      f.collection(REQUEST_COLLECTION),
      f.where('userId', '==', userId)
    );
    const snap = await f.getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<ModalityChangeRequest, 'id'>) }))
      .filter((r) => OPEN_STATUSES.includes(r.status));
  }

  async getRequest(requestId: string): Promise<ModalityChangeRequest | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc(REQUEST_COLLECTION, requestId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<ModalityChangeRequest, 'id'>) };
  }

  async createDraft(params: {
    userId: string;
    driverId: string;
    requestedModality: RequestModalityType;
    requestedVehicle: RequestedVehicle;
    previousModality?: RequestModalityType;
    electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  }): Promise<ModalityChangeRequest> {
    const {
      userId,
      driverId,
      requestedModality,
      requestedVehicle,
      previousModality,
      electricBicycleTechnicalDeclaration,
    } = params;
    if (!isRequestableModality(requestedModality)) {
      throw new Error('Modalidade solicitada não habilitada.');
    }
    if (requestedVehicle.type !== requestedModality) {
      throw new Error('Veículo solicitado inconsistente com a modalidade.');
    }
    if (previousModality != null && previousModality === requestedModality) {
      throw new Error('A modalidade solicitada deve ser diferente da aprovada.');
    }
    if (requestedModality === 'electric_bicycle') {
      if (!electricBicycleTechnicalDeclaration) {
        throw new Error('Declaração técnica da bicicleta elétrica é obrigatória.');
      }
    } else if (electricBicycleTechnicalDeclaration) {
      throw new Error('Declaração técnica não se aplica a esta modalidade.');
    }

    const open = await this.listOpenRequestsForUser(userId);
    if (open.some((r) => r.status === 'submitted' || r.status === 'in_review')) {
      throw new Error('Já existe uma solicitação em análise.');
    }

    const id = newRequestId();
    const createdAt = new Date().toISOString();
    const payload: Record<string, unknown> = {
      id,
      driverId,
      userId,
      requestedModality,
      requestedVehicle,
      requestedDocumentRefs: {},
      requestVersion: 1,
      status: 'draft',
      createdAt,
    };
    if (previousModality && isEnabledRequestModality(previousModality)) {
      payload.previousModality = previousModality;
    }
    if (requestedModality === 'electric_bicycle' && electricBicycleTechnicalDeclaration) {
      payload.electricBicycleTechnicalDeclaration = cloneTechnicalDeclarationForRequest(
        electricBicycleTechnicalDeclaration
      );
    }

    const f = firestoreApi();
    await f.setDoc(f.doc(REQUEST_COLLECTION, id), payload);
    return { id, ...(payload as Omit<ModalityChangeRequest, 'id'>) };
  }

  async updateDraftVehicleAndRefs(params: {
    requestId: string;
    requestedModality: RequestModalityType;
    requestedVehicle: RequestedVehicle;
    requestedDocumentRefs: RequestedDocumentRefs;
    expectedVersion: number;
    electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  }): Promise<void> {
    const f = firestoreApi();
    const current = await this.getRequest(params.requestId);
    if (!current || current.status !== 'draft') {
      throw new Error('Somente rascunhos podem ser editados.');
    }
    if (current.requestVersion !== params.expectedVersion) {
      throw new Error('Versão da solicitação divergente.');
    }
    if (!isRequestableModality(params.requestedModality)) {
      throw new Error('Modalidade solicitada não habilitada.');
    }
    if (params.requestedVehicle.type !== params.requestedModality) {
      throw new Error('Veículo solicitado inconsistente com a modalidade.');
    }
    if (params.requestedModality === 'electric_bicycle') {
      if (!params.electricBicycleTechnicalDeclaration) {
        throw new Error('Declaração técnica da bicicleta elétrica é obrigatória.');
      }
    }

    const update: Record<string, unknown> = {
      requestedModality: params.requestedModality,
      requestedVehicle: params.requestedVehicle,
      requestedDocumentRefs: params.requestedDocumentRefs,
      requestVersion: params.expectedVersion,
    };
    if (params.requestedModality === 'electric_bicycle') {
      update.electricBicycleTechnicalDeclaration = cloneTechnicalDeclarationForRequest(
        params.electricBicycleTechnicalDeclaration!
      );
    } else {
      const { deleteField } = require('firebase/firestore');
      update.electricBicycleTechnicalDeclaration = deleteField();
    }
    await f.updateDoc(f.doc(REQUEST_COLLECTION, params.requestId), update);
  }

  async cancelRequest(params: {
    requestId: string;
    expectedVersion: number;
  }): Promise<void> {
    const current = await this.getRequest(params.requestId);
    if (!current) {
      throw new Error('Solicitação não encontrada.');
    }
    if (current.status !== 'draft' && current.status !== 'submitted') {
      throw new Error('Somente rascunho ou solicitação enviada podem ser cancelados.');
    }
    if (current.requestVersion !== params.expectedVersion) {
      throw new Error('Versão da solicitação divergente.');
    }
    const f = firestoreApi();
    await f.updateDoc(f.doc(REQUEST_COLLECTION, params.requestId), {
      status: 'cancelled',
    });
  }

  async uploadDraftDocument(params: {
    userId: string;
    requestId: string;
    docKey: (typeof DOC_KEYS)[number];
    requestVersion: number;
    localUri: string;
    contentType: string;
  }): Promise<DocumentRefEntry> {
    const { userId, requestId, docKey, requestVersion, localUri, contentType } = params;
    if (!contentType.startsWith('image/') && contentType !== 'application/pdf') {
      throw new Error('Tipo de arquivo não suportado. Use imagem ou PDF.');
    }

    const current = await this.getRequest(requestId);
    if (!current || current.status !== 'draft') {
      throw new Error('Upload permitido somente em rascunho.');
    }
    if (current.userId !== userId) {
      throw new Error('Solicitação não pertence ao usuário autenticado.');
    }
    if (current.requestVersion !== requestVersion) {
      throw new Error('Versão da solicitação divergente para upload.');
    }

    const response = await fetch(localUri);
    const blob = await response.blob();
    const storagePath = buildModalityObjectPath(userId, requestId, docKey);
    const { s } = require('../config/firebase');
    const { uploadBytes, getMetadata } = require('firebase/storage');
    const objectRef = s.ref(storagePath);

    await uploadBytes(objectRef, blob, {
      contentType,
      customMetadata: { requestVersion: String(requestVersion) },
    });

    const metadata = await getMetadata(objectRef);
    const contentGeneration = assertGenerationString(metadata?.generation);
    return { storagePath, contentGeneration };
  }

  async submitDraft(params: {
    requestId: string;
    previousModality: RequestModalityType;
    expectedVersion: number;
  }): Promise<void> {
    const current = await this.getRequest(params.requestId);
    if (!current || current.status !== 'draft') {
      throw new Error('Somente rascunhos podem ser enviados.');
    }
    if (current.requestVersion !== params.expectedVersion) {
      throw new Error('Versão da solicitação divergente.');
    }
    if (!isRequestableModality(current.requestedModality)) {
      throw new Error('Modalidade solicitada não habilitada.');
    }
    if (!isEnabledRequestModality(params.previousModality)) {
      throw new Error('Modalidade operacional aprovada indisponível.');
    }
    if (current.requestedModality === params.previousModality) {
      throw new Error('A modalidade solicitada deve ser diferente da aprovada.');
    }
    if (current.requestedModality === 'electric_bicycle') {
      if (!current.electricBicycleTechnicalDeclaration) {
        throw new Error('Declaração técnica da bicicleta elétrica é obrigatória.');
      }
    }
    const refsOk = refsCompleteForSubmit(current.requestedModality, current.requestedDocumentRefs || {});
    if (!refsOk.ok) {
      throw new Error(refsOk.message);
    }

    const f = firestoreApi();
    await f.updateDoc(f.doc(REQUEST_COLLECTION, params.requestId), {
      status: 'submitted',
      submittedAt: new Date().toISOString(),
      previousModality: params.previousModality,
      requestVersion: params.expectedVersion,
    });
  }

  async readSecureDocument(params: {
    requestId: string;
    docKey: 'cnhImage' | 'vehicleDocument' | 'insurance';
    analyzedVersion: number;
  }): Promise<SecureDocumentReadResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const functions = getFunctions();
    const callable = httpsCallable(functions, 'secureModalityDocumentRead');
    const result = await callable({
      requestId: params.requestId,
      docKey: params.docKey,
      analyzedVersion: params.analyzedVersion,
    });
    const data = (result && (result as { data?: SecureDocumentReadResult }).data) || null;
    if (!data || typeof data.contentBase64 !== 'string' || !data.contentType) {
      throw new Error('Resposta inválida da leitura segura.');
    }
    if (data.persistentUrlIssued || data.signedUrlIssued) {
      throw new Error('Leitura segura retornou URL persistente ou assinada.');
    }
    assertGenerationString(data.contentGeneration);
    return data;
  }
}

export const modalityChangeRequestService = new ModalityChangeRequestService();
