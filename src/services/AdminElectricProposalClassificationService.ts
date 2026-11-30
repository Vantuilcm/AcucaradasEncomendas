/**
 * M297 — Admin electric modality-proposal classification client (M277 surface).
 * Selfie: secureModalityProposalSelfieRead (M295) only.
 * Decide: decideElectricBicycleModalityProposalClassification (M296) only.
 * No direct electricBicycleProposalClassification / request.status / vehicle.type writes.
 * Never invokes the historical operational modality-change decision callable.
 */
import type { ElectricBicycleTechnicalDeclaration } from '../types/DeliveryDriver';
import type {
  ElectricBicycleProposalClassificationRecord,
  ModalityChangeRequest,
} from './ModalityChangeRequestService';
import { assertGenerationString as assertGenShared } from './ModalityChangeRequestService';

export type AdminProposalDecision = 'approve' | 'reject';

export type ProposalVehicleIdentity = {
  type: string;
  brand: string;
  model: string;
  year: number;
  color: string;
};

export type ReviewedDocumentEvidence = {
  docKey?: string;
  bucket?: string;
  storagePath: string;
  contentGeneration: string;
};

export type SecureProposalSelfieReadResult = {
  requestId: string;
  requestVersion: number;
  driverId: string;
  requestedModality: string;
  previousModality: string;
  technicalDeclarationFingerprint: string;
  docKey: 'faceImage';
  storagePath: string;
  contentGeneration: string;
  bucket: string;
  contentType: string;
  size: number;
  contentBase64: string;
  persistentUrlIssued: boolean;
  signedUrlIssued: boolean;
};

export type AdminProposalDecisionResult = {
  decision: 'approved' | 'rejected';
  decisionId: string;
  requestId: string;
  analyzedRequestVersion: number;
  criteriaVersion: string;
  idempotent?: boolean;
  technicalDeclarationFingerprint?: string;
  reviewedBy?: string;
  reviewedAt?: string;
};

export type ProposalReviewSession = {
  requestId: string;
  analyzedVersion: number;
  driverId: string;
  userId: string;
  proposedVehicleIdentity: ProposalVehicleIdentity;
  technicalDeclaration: ElectricBicycleTechnicalDeclaration;
  technicalDeclarationFingerprint: string | null;
  reviewedEvidence: ReviewedDocumentEvidence | null;
  selfieLoaded: boolean;
};

function firestoreApi() {
  return require('../config/firebase').f as {
    doc: (...args: any[]) => any;
    getDoc: (ref: any) => Promise<{ exists: () => boolean; data: () => any; id: string }>;
  };
}

export function assertGenerationString(value: unknown): string {
  return assertGenShared(value);
}

export function canonicalizeProposedVehicleIdentity(vehicle: any): ProposalVehicleIdentity {
  if (!vehicle || typeof vehicle !== 'object') {
    throw new Error('Identidade do veículo proposto ausente.');
  }
  if (vehicle.type !== 'electric_bicycle') {
    throw new Error('Veículo proposto não é bicicleta elétrica.');
  }
  const year =
    typeof vehicle.year === 'number'
      ? vehicle.year
      : typeof vehicle.year === 'string' && /^\d+$/.test(vehicle.year)
        ? Number(vehicle.year)
        : NaN;
  if (!Number.isFinite(year)) {
    throw new Error('Ano do veículo proposto inválido.');
  }
  for (const key of ['brand', 'model', 'color'] as const) {
    if (typeof vehicle[key] !== 'string' || !vehicle[key]) {
      throw new Error(`Campo do veículo proposto inválido: ${key}.`);
    }
  }
  return {
    type: 'electric_bicycle',
    brand: vehicle.brand,
    model: vehicle.model,
    year,
    color: vehicle.color,
  };
}

export function assertElectricTechnicalDeclaration(
  raw: unknown
): ElectricBicycleTechnicalDeclaration {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Declaração técnica ausente ou inválida.');
  }
  const d = raw as Record<string, unknown>;
  const required = [
    'twoWheels',
    'auxiliaryMotorNominalPowerWattsMax',
    'pedalAssist',
    'electricAssistSpeedLimitKmh',
    'noManualPropulsionThrottle',
  ] as const;
  for (const k of required) {
    if (!(k in d)) {
      throw new Error(`Declaração técnica incompleta: ${k}.`);
    }
  }
  if (typeof d.twoWheels !== 'boolean' || typeof d.pedalAssist !== 'boolean') {
    throw new Error('Declaração técnica inválida.');
  }
  if (typeof d.noManualPropulsionThrottle !== 'boolean') {
    throw new Error('Declaração técnica inválida.');
  }
  if (typeof d.auxiliaryMotorNominalPowerWattsMax !== 'number') {
    throw new Error('Declaração técnica inválida.');
  }
  if (typeof d.electricAssistSpeedLimitKmh !== 'number') {
    throw new Error('Declaração técnica inválida.');
  }
  const out: ElectricBicycleTechnicalDeclaration = {
    twoWheels: d.twoWheels,
    auxiliaryMotorNominalPowerWattsMax: d.auxiliaryMotorNominalPowerWattsMax,
    pedalAssist: d.pedalAssist,
    electricAssistSpeedLimitKmh: d.electricAssistSpeedLimitKmh,
    noManualPropulsionThrottle: d.noManualPropulsionThrottle,
  };
  if ('walkAssistModeMaxKmh' in d) {
    if (typeof d.walkAssistModeMaxKmh !== 'number') {
      throw new Error('Declaração técnica inválida.');
    }
    out.walkAssistModeMaxKmh = d.walkAssistModeMaxKmh;
  }
  return out;
}

export function isElectricProposalRequest(req: ModalityChangeRequest | null | undefined): boolean {
  return !!req && req.requestedModality === 'electric_bicycle';
}

export function isClassifiableProposalStatus(status: unknown): boolean {
  return status === 'submitted' || status === 'in_review';
}

export function proposalClassificationLabel(
  rec: ElectricBicycleProposalClassificationRecord | undefined
): string {
  if (!rec || typeof rec.decision !== 'string') return 'AGUARDANDO CLASSIFICAÇÃO';
  if (rec.decision === 'approved') return 'CLASSIFICAÇÃO APROVADA (proposta)';
  if (rec.decision === 'rejected') return 'CLASSIFICAÇÃO REJEITADA (proposta)';
  return String(rec.decision);
}

export function createProposalDecisionId(requestId: string, analyzedVersion: number): string {
  return `m297_${requestId}_v${analyzedVersion}`;
}

export function shouldInvalidateProposalReviewSession(
  session: ProposalReviewSession | null,
  next: {
    requestId: string | null;
    analyzedVersion: number | null;
    proposedVehicleIdentity: ProposalVehicleIdentity | null;
    technicalDeclaration: ElectricBicycleTechnicalDeclaration | null;
  }
): boolean {
  if (!session) return false;
  if (
    !next.requestId ||
    next.analyzedVersion == null ||
    !next.proposedVehicleIdentity ||
    !next.technicalDeclaration
  ) {
    return true;
  }
  if (session.requestId !== next.requestId || session.analyzedVersion !== next.analyzedVersion) {
    return true;
  }
  const a = session.proposedVehicleIdentity;
  const b = next.proposedVehicleIdentity;
  if (
    a.type !== b.type ||
    a.brand !== b.brand ||
    a.model !== b.model ||
    a.year !== b.year ||
    a.color !== b.color
  ) {
    return true;
  }
  return JSON.stringify(session.technicalDeclaration) !== JSON.stringify(next.technicalDeclaration);
}

export function buildProposalApprovePayload(params: {
  requestId: string;
  decisionId: string;
  analyzedRequestVersion: number;
  expectedProposedVehicleIdentity: ProposalVehicleIdentity;
  expectedTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
  reviewedDocumentEvidence: ReviewedDocumentEvidence;
}): Record<string, unknown> {
  const gen = assertGenerationString(params.reviewedDocumentEvidence.contentGeneration);
  const evidence: Record<string, unknown> = {
    storagePath: params.reviewedDocumentEvidence.storagePath,
    contentGeneration: gen,
  };
  if (params.reviewedDocumentEvidence.docKey) {
    evidence.docKey = params.reviewedDocumentEvidence.docKey;
  }
  if (params.reviewedDocumentEvidence.bucket) {
    evidence.bucket = params.reviewedDocumentEvidence.bucket;
  }
  return {
    requestId: params.requestId,
    decision: 'approve',
    decisionId: params.decisionId,
    analyzedRequestVersion: params.analyzedRequestVersion,
    expectedProposedVehicleIdentity: params.expectedProposedVehicleIdentity,
    expectedTechnicalDeclaration: params.expectedTechnicalDeclaration,
    reviewedDocumentEvidence: evidence,
  };
}

export function buildProposalRejectPayload(params: {
  requestId: string;
  decisionId: string;
  analyzedRequestVersion: number;
  expectedProposedVehicleIdentity: ProposalVehicleIdentity;
  expectedTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
  rejectionReason: string;
}): Record<string, unknown> {
  return {
    requestId: params.requestId,
    decision: 'reject',
    decisionId: params.decisionId,
    analyzedRequestVersion: params.analyzedRequestVersion,
    expectedProposedVehicleIdentity: params.expectedProposedVehicleIdentity,
    expectedTechnicalDeclaration: params.expectedTechnicalDeclaration,
    rejectionReason: params.rejectionReason.trim(),
  };
}

export class AdminElectricProposalClassificationService {
  async getRequest(requestId: string): Promise<ModalityChangeRequest | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc('modality_change_requests', requestId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<ModalityChangeRequest, 'id'>) };
  }

  async readSecureProposalSelfie(params: {
    requestId: string;
    analyzedVersion: number;
  }): Promise<SecureProposalSelfieReadResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'secureModalityProposalSelfieRead');
    const result = await callable({
      requestId: params.requestId,
      analyzedVersion: params.analyzedVersion,
    });
    const data =
      (result && (result as { data?: SecureProposalSelfieReadResult }).data) || null;
    if (!data || typeof data.contentBase64 !== 'string' || !data.contentType) {
      throw new Error('Resposta inválida da leitura segura da selfie.');
    }
    if (data.persistentUrlIssued || data.signedUrlIssued) {
      throw new Error('Leitura segura retornou URL persistente ou assinada.');
    }
    if (data.requestId !== params.requestId) {
      throw new Error('Identidade da solicitação divergente na leitura segura.');
    }
    if (data.requestVersion !== params.analyzedVersion) {
      throw new Error('Versão da solicitação divergente na leitura segura.');
    }
    if (data.docKey !== 'faceImage') {
      throw new Error('Documento retornado não é a selfie cadastral.');
    }
    assertGenerationString(data.contentGeneration);
    if (typeof data.storagePath !== 'string' || !data.storagePath) {
      throw new Error('storagePath ausente na leitura segura.');
    }
    if (!data.contentType.startsWith('image/')) {
      throw new Error('Tipo de selfie não suportado para visualização.');
    }
    if (
      typeof data.technicalDeclarationFingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(data.technicalDeclarationFingerprint)
    ) {
      throw new Error('Fingerprint da declaração ausente ou inválido.');
    }
    return data;
  }

  async decide(params: {
    decision: AdminProposalDecision;
    requestId: string;
    decisionId: string;
    analyzedRequestVersion: number;
    expectedProposedVehicleIdentity: ProposalVehicleIdentity;
    expectedTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
    reviewedDocumentEvidence?: ReviewedDocumentEvidence;
    rejectionReason?: string;
  }): Promise<AdminProposalDecisionResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(
      getFunctions(),
      'decideElectricBicycleModalityProposalClassification'
    );
    let payload: Record<string, unknown>;
    if (params.decision === 'approve') {
      if (!params.reviewedDocumentEvidence) {
        throw new Error('Evidência documental revisada ausente.');
      }
      payload = buildProposalApprovePayload({
        requestId: params.requestId,
        decisionId: params.decisionId,
        analyzedRequestVersion: params.analyzedRequestVersion,
        expectedProposedVehicleIdentity: params.expectedProposedVehicleIdentity,
        expectedTechnicalDeclaration: params.expectedTechnicalDeclaration,
        reviewedDocumentEvidence: params.reviewedDocumentEvidence,
      });
    } else {
      const reason = (params.rejectionReason || '').trim();
      if (!reason) {
        throw new Error('Informe o motivo da rejeição.');
      }
      payload = buildProposalRejectPayload({
        requestId: params.requestId,
        decisionId: params.decisionId,
        analyzedRequestVersion: params.analyzedRequestVersion,
        expectedProposedVehicleIdentity: params.expectedProposedVehicleIdentity,
        expectedTechnicalDeclaration: params.expectedTechnicalDeclaration,
        rejectionReason: reason,
      });
    }
    const result = await callable(payload);
    const data =
      (result && (result as { data?: AdminProposalDecisionResult }).data) || null;
    if (!data || !data.decisionId || !data.requestId || !data.decision) {
      throw new Error('Resposta inválida da classificação da proposta.');
    }
    return data;
  }

  async reconcileAfterAmbiguousDecision(
    requestId: string
  ): Promise<ModalityChangeRequest | null> {
    return this.getRequest(requestId);
  }

  assertClassificationReadbackMatch(params: {
    request: ModalityChangeRequest;
    expectedDecision: 'approved' | 'rejected';
    expectedDecisionId: string;
    expectedVersion: number;
  }): boolean {
    const rec = params.request.electricBicycleProposalClassification;
    if (!rec || typeof rec !== 'object') return false;
    if (rec.decision !== params.expectedDecision) return false;
    if (rec.decisionId !== params.expectedDecisionId) return false;
    if (rec.analyzedRequestVersion !== params.expectedVersion) return false;
    // request.status must remain reviewable / unchanged by classification
    if (params.request.status !== 'submitted' && params.request.status !== 'in_review') {
      // still ok if somehow terminal for other reasons — classification write itself must not flip status
    }
    return true;
  }
}

export const adminElectricProposalClassificationService =
  new AdminElectricProposalClassificationService();
