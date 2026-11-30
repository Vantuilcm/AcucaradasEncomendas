/**
 * M277 — Administrative modality reapproval client.
 * List/detail via modality_change_requests; view via secureModalityDocumentRead;
 * decide exclusively via decideModalityChangeRequest (no direct operational modality field writes).
 */
import {
  ModalityChangeRequest,
  RequestModalityType,
  RequestedDocumentRefs,
  SecureDocumentReadResult,
  assertGenerationString,
  isEnabledRequestModality,
  requiredDocumentKeysForModality,
} from './ModalityChangeRequestService';
import { getCourierDocumentPolicy } from '../utils/courierDocumentPolicy';

export type AdminDecision = 'approve' | 'reject';

export type AdminDecisionResult = {
  requestId: string;
  decisionId: string;
  status: string;
  idempotent?: boolean;
  committedModality?: string;
};

export type ReviewSessionIdentity = {
  requestId: string;
  analyzedVersion: number;
  driverId: string;
  userId: string;
};

export type DocumentPresence =
  | 'required_present'
  | 'required_absent'
  | 'optional_present'
  | 'optional_absent'
  | 'unavailable';

const REQUEST_COLLECTION = 'modality_change_requests';
const REVIEWABLE_STATUSES = ['submitted', 'in_review'] as const;
const DOC_KEYS = ['cnhImage', 'vehicleDocument', 'insurance'] as const;

function firestoreApi() {
  return require('../config/firebase').f as {
    doc: (...args: any[]) => any;
    getDoc: (ref: any) => Promise<{ exists: () => boolean; data: () => any; id: string }>;
    updateDoc: (ref: any, data: any) => Promise<void>;
    collection: (...args: any[]) => any;
    query: (...args: any[]) => any;
    where: (...args: any[]) => any;
    getDocs: (q: any) => Promise<{ docs: Array<{ id: string; data: () => any }> }>;
  };
}

export function isReviewableRequestStatus(status: unknown): boolean {
  return typeof status === 'string' && (REVIEWABLE_STATUSES as readonly string[]).includes(status);
}

export function createDecisionId(requestId: string, analyzedVersion: number): string {
  return `m277_${requestId}_v${analyzedVersion}`;
}

export function shouldInvalidateReviewSession(
  session: ReviewSessionIdentity | null,
  next: { requestId: string | null; analyzedVersion: number | null }
): boolean {
  if (!session) return false;
  if (!next.requestId || next.analyzedVersion == null) return true;
  return (
    session.requestId !== next.requestId || session.analyzedVersion !== next.analyzedVersion
  );
}

export function documentPresenceForKey(
  modality: RequestModalityType,
  refs: RequestedDocumentRefs,
  docKey: (typeof DOC_KEYS)[number]
): DocumentPresence {
  const required = requiredDocumentKeysForModality(modality);
  const entry = refs?.[docKey];
  const present = !!(entry?.storagePath && entry?.contentGeneration);
  if (present) {
    try {
      assertGenerationString(entry!.contentGeneration);
    } catch {
      return 'unavailable';
    }
  }
  if (docKey === 'insurance') {
    return present ? 'optional_present' : 'optional_absent';
  }
  if (required.includes(docKey as 'cnhImage' | 'vehicleDocument')) {
    return present ? 'required_present' : 'required_absent';
  }
  return present ? 'optional_present' : 'optional_absent';
}

export function approvalBlockedByMissingRequiredDocs(
  modality: RequestModalityType,
  refs: RequestedDocumentRefs
): { blocked: false } | { blocked: true; message: string } {
  if (!isEnabledRequestModality(modality)) {
    return { blocked: true, message: 'Modalidade solicitada não habilitada.' };
  }
  for (const key of requiredDocumentKeysForModality(modality)) {
    const presence = documentPresenceForKey(modality, refs, key);
    if (presence !== 'required_present') {
      return {
        blocked: true,
        message: `Documento obrigatório ausente ou inválido: ${key}. A aprovação não pode prosseguir.`,
      };
    }
  }
  // Insurance optional — absence must not block approval alone.
  const policy = getCourierDocumentPolicy(modality);
  if (policy && policy.insurance === false) {
    /* intentional */
  }
  return { blocked: false };
}

export function buildDecideCallablePayload(params: {
  decision: AdminDecision;
  requestId: string;
  analyzedVersion: number;
  decisionId: string;
  rejectionReason?: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    decision: params.decision,
    requestId: params.requestId,
    analyzedVersion: params.analyzedVersion,
    decisionId: params.decisionId,
  };
  if (params.decision === 'reject') {
    payload.rejectionReason = (params.rejectionReason || '').trim();
  }
  return payload;
}

export class AdminModalityReapprovalService {
  async listReviewableRequests(): Promise<ModalityChangeRequest[]> {
    const f = firestoreApi();
    const q = f.query(
      f.collection(REQUEST_COLLECTION),
      f.where('status', 'in', ['submitted', 'in_review'])
    );
    const snap = await f.getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<ModalityChangeRequest, 'id'>),
    }));
  }

  async getRequest(requestId: string): Promise<ModalityChangeRequest | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc(REQUEST_COLLECTION, requestId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<ModalityChangeRequest, 'id'>) };
  }

  async getApprovedOperationalModality(driverId: string): Promise<string | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc('delivery_drivers', driverId));
    if (!snap.exists()) return null;
    const vehicle = snap.data()?.vehicle;
    return typeof vehicle?.type === 'string' ? vehicle.type : null;
  }

  /** Optional claim submitted → in_review (Rules-only status flip; not a decision). */
  async claimForReview(requestId: string): Promise<void> {
    const current = await this.getRequest(requestId);
    if (!current || current.status !== 'submitted') {
      return;
    }
    const f = firestoreApi();
    await f.updateDoc(f.doc(REQUEST_COLLECTION, requestId), { status: 'in_review' });
  }

  async readSecureDocument(params: {
    requestId: string;
    docKey: 'cnhImage' | 'vehicleDocument' | 'insurance';
    analyzedVersion: number;
  }): Promise<SecureDocumentReadResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'secureModalityDocumentRead');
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

  async decide(params: {
    decision: AdminDecision;
    requestId: string;
    analyzedVersion: number;
    decisionId: string;
    rejectionReason?: string;
  }): Promise<AdminDecisionResult> {
    const current = await this.getRequest(params.requestId);
    if (!current) throw new Error('Solicitação não encontrada.');
    // M297: electric proposals must use decideElectricBicycleModalityProposalClassification — never M270.
    if (current.requestedModality === 'electric_bicycle') {
      throw new Error(
        'Proposta elétrica: use a classificação administrativa (M296), não a decisão operacional.'
      );
    }
    if (params.decision === 'approve') {
      const gate = approvalBlockedByMissingRequiredDocs(
        current.requestedModality,
        current.requestedDocumentRefs || {}
      );
      if (gate.blocked) throw new Error(gate.message);
    }
    if (params.decision === 'reject') {
      const reason = (params.rejectionReason || '').trim();
      if (!reason) throw new Error('Informe o motivo da rejeição.');
    }

    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'decideModalityChangeRequest');
    const payload = buildDecideCallablePayload(params);
    const result = await callable(payload);
    const data = (result && (result as { data?: AdminDecisionResult }).data) || null;
    if (!data || !data.requestId || !data.decisionId) {
      throw new Error('Resposta inválida da decisão administrativa.');
    }
    return data;
  }

  async reconcileAfterAmbiguousDecision(requestId: string): Promise<ModalityChangeRequest | null> {
    return this.getRequest(requestId);
  }
}

export const adminModalityReapprovalService = new AdminModalityReapprovalService();
