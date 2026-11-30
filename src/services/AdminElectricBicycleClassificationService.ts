/**
 * M290 — Admin electric_bicycle initial-registration classification client.
 * List via delivery_drivers (pending); selfie via secureInitialRegistrationDocumentRead (M288);
 * decide exclusively via decideElectricBicycleClassification (M285/M289).
 * No direct electricBicycleClassification / status / vehicle.type writes.
 */
import type { ElectricBicycleTechnicalDeclaration } from '../types/DeliveryDriver';

export type AdminEbikeDecision = 'approve' | 'reject';

export type VehicleIdentity = {
  type: string;
  brand: string;
  model: string;
  year: number;
  color: string;
};

export type ReviewedSelfieEvidence = {
  storagePath: string;
  contentGeneration: string;
};

export type SecureInitialSelfieReadResult = {
  driverId: string;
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

export type AdminEbikeDecisionResult = {
  decision: 'approved' | 'rejected';
  decisionId: string;
  driverId: string;
  analyzedVersion: number;
  criteriaVersion: string;
  idempotent?: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
};

export type ElectricBicycleClassificationRecord = {
  criteriaVersion?: string;
  decision?: string;
  decisionId?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  analyzedVersion?: number;
  analyzedVehicleIdentity?: VehicleIdentity;
  technicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  rejectionReason?: string;
  reviewedSelfieEvidence?: {
    docKey?: string;
    bucket?: string;
    storagePath?: string;
    contentGeneration?: string;
  };
};

export type EligibleElectricDriver = {
  id: string;
  userId: string;
  name: string;
  cpf: string;
  status: string;
  vehicle: VehicleIdentity & { plate?: string };
  documents: {
    faceImage?: string;
    cnhImage?: string;
    vehicleDocument?: string;
    insurance?: string;
  };
  electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  electricBicycleClassification?: ElectricBicycleClassificationRecord;
  availability?: { isAvailable?: boolean };
};

export type ReviewSessionIdentity = {
  driverId: string;
  analyzedVersion: number;
  vehicleIdentity: VehicleIdentity;
  technicalDeclaration: ElectricBicycleTechnicalDeclaration;
  reviewedSelfieEvidence: ReviewedSelfieEvidence | null;
  selfieContentType: string | null;
  selfieLoaded: boolean;
};

const DRIVER_COLLECTION = 'delivery_drivers';

function firestoreApi() {
  return require('../config/firebase').f as {
    doc: (...args: any[]) => any;
    getDoc: (ref: any) => Promise<{ exists: () => boolean; data: () => any; id: string }>;
    collection: (...args: any[]) => any;
    query: (...args: any[]) => any;
    where: (...args: any[]) => any;
    getDocs: (q: any) => Promise<{ docs: Array<{ id: string; data: () => any }> }>;
  };
}

export function assertGenerationString(value: unknown): string {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error('contentGeneration inválida.');
  }
  const asNumber = Number(value);
  if (!Number.isSafeInteger(asNumber) || String(asNumber) !== value) {
    throw new Error('contentGeneration fora da precisão segura.');
  }
  return value;
}

export function canonicalizeVehicleIdentity(vehicle: any): VehicleIdentity {
  if (!vehicle || typeof vehicle !== 'object') {
    throw new Error('Identidade veicular ausente.');
  }
  const year =
    typeof vehicle.year === 'number'
      ? vehicle.year
      : typeof vehicle.year === 'string' && /^\d+$/.test(vehicle.year)
        ? Number(vehicle.year)
        : NaN;
  if (!Number.isFinite(year)) {
    throw new Error('Ano do veículo inválido.');
  }
  return {
    type: String(vehicle.type || ''),
    brand: String(vehicle.brand || ''),
    model: String(vehicle.model || ''),
    year,
    color: String(vehicle.color || ''),
  };
}

export function isEligiblePendingElectric(driver: EligibleElectricDriver): boolean {
  return (
    driver.status === 'pending' &&
    driver.vehicle?.type === 'electric_bicycle' &&
    !!driver.electricBicycleTechnicalDeclaration &&
    typeof driver.electricBicycleTechnicalDeclaration === 'object'
  );
}

export function isAwaitingClassification(driver: EligibleElectricDriver): boolean {
  return (
    isEligiblePendingElectric(driver) &&
    !(
      driver.electricBicycleClassification &&
      typeof driver.electricBicycleClassification === 'object' &&
      typeof driver.electricBicycleClassification.decision === 'string'
    )
  );
}

export function createDecisionId(driverId: string, analyzedVersion: number): string {
  return `m290_${driverId}_v${analyzedVersion}`;
}

export function shouldInvalidateReviewSession(
  session: ReviewSessionIdentity | null,
  next: {
    driverId: string | null;
    analyzedVersion: number | null;
    vehicleIdentity: VehicleIdentity | null;
    technicalDeclaration: ElectricBicycleTechnicalDeclaration | null;
  }
): boolean {
  if (!session) return false;
  if (!next.driverId || next.analyzedVersion == null || !next.vehicleIdentity || !next.technicalDeclaration) {
    return true;
  }
  if (session.driverId !== next.driverId || session.analyzedVersion !== next.analyzedVersion) {
    return true;
  }
  const v = next.vehicleIdentity;
  const s = session.vehicleIdentity;
  if (
    s.type !== v.type ||
    s.brand !== v.brand ||
    s.model !== v.model ||
    s.year !== v.year ||
    s.color !== v.color
  ) {
    return true;
  }
  return JSON.stringify(session.technicalDeclaration) !== JSON.stringify(next.technicalDeclaration);
}

export function buildApproveCallablePayload(params: {
  driverId: string;
  decisionId: string;
  technicalDeclaration: ElectricBicycleTechnicalDeclaration;
  expectedVehicleIdentity: VehicleIdentity;
  expectedAnalyzedVersion: number;
  reviewedSelfieEvidence: ReviewedSelfieEvidence;
}): Record<string, unknown> {
  const gen = assertGenerationString(params.reviewedSelfieEvidence.contentGeneration);
  return {
    driverId: params.driverId,
    decision: 'approve',
    decisionId: params.decisionId,
    technicalDeclaration: params.technicalDeclaration,
    expectedVehicleIdentity: params.expectedVehicleIdentity,
    expectedAnalyzedVersion: params.expectedAnalyzedVersion,
    reviewedSelfieEvidence: {
      storagePath: params.reviewedSelfieEvidence.storagePath,
      contentGeneration: gen,
    },
  };
}

export function buildRejectCallablePayload(params: {
  driverId: string;
  decisionId: string;
  technicalDeclaration: ElectricBicycleTechnicalDeclaration;
  expectedVehicleIdentity: VehicleIdentity;
  expectedAnalyzedVersion: number;
  rejectionReason: string;
}): Record<string, unknown> {
  return {
    driverId: params.driverId,
    decision: 'reject',
    decisionId: params.decisionId,
    technicalDeclaration: params.technicalDeclaration,
    expectedVehicleIdentity: params.expectedVehicleIdentity,
    expectedAnalyzedVersion: params.expectedAnalyzedVersion,
    rejectionReason: params.rejectionReason.trim(),
  };
}

function mapDriver(id: string, data: any): EligibleElectricDriver {
  const rawVehicle = data?.vehicle || {};
  const year =
    typeof rawVehicle.year === 'number'
      ? rawVehicle.year
      : typeof rawVehicle.year === 'string' && /^\d+$/.test(rawVehicle.year)
        ? Number(rawVehicle.year)
        : 0;
  return {
    id,
    userId: String(data?.userId || ''),
    name: String(data?.name || ''),
    cpf: String(data?.cpf || ''),
    status: String(data?.status || ''),
    vehicle: {
      type: String(rawVehicle.type || ''),
      brand: String(rawVehicle.brand || ''),
      model: String(rawVehicle.model || ''),
      year: Number.isFinite(year) ? year : 0,
      color: String(rawVehicle.color || ''),
      plate: typeof rawVehicle.plate === 'string' ? rawVehicle.plate : undefined,
    },
    documents: {
      faceImage: data?.documents?.faceImage,
      cnhImage: data?.documents?.cnhImage,
      vehicleDocument: data?.documents?.vehicleDocument,
      insurance: data?.documents?.insurance,
    },
    electricBicycleTechnicalDeclaration: data?.electricBicycleTechnicalDeclaration,
    electricBicycleClassification: data?.electricBicycleClassification,
    availability: data?.availability,
  };
}

export class AdminElectricBicycleClassificationService {
  async listEligibleDrivers(): Promise<EligibleElectricDriver[]> {
    const f = firestoreApi();
    // Single-field query avoids new composite index; filter modality client-side.
    const q = f.query(f.collection(DRIVER_COLLECTION), f.where('status', '==', 'pending'));
    const snap = await f.getDocs(q);
    return snap.docs
      .map((d) => mapDriver(d.id, d.data()))
      .filter((d) => isEligiblePendingElectric(d));
  }

  async getDriver(driverId: string): Promise<EligibleElectricDriver | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc(DRIVER_COLLECTION, driverId));
    if (!snap.exists()) return null;
    return mapDriver(snap.id, snap.data());
  }

  async readSecureSelfie(driverId: string): Promise<SecureInitialSelfieReadResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'secureInitialRegistrationDocumentRead');
    const result = await callable({ driverId });
    const data = (result && (result as { data?: SecureInitialSelfieReadResult }).data) || null;
    if (!data || typeof data.contentBase64 !== 'string' || !data.contentType) {
      throw new Error('Resposta inválida da leitura segura.');
    }
    if (data.persistentUrlIssued || data.signedUrlIssued) {
      throw new Error('Leitura segura retornou URL persistente ou assinada.');
    }
    if (data.driverId !== driverId) {
      throw new Error('Identidade documental divergente do cadastro.');
    }
    if (data.docKey !== 'faceImage') {
      throw new Error('Documento retornado não é a selfie do cadastro inicial.');
    }
    assertGenerationString(data.contentGeneration);
    if (typeof data.storagePath !== 'string' || !data.storagePath) {
      throw new Error('storagePath ausente na leitura segura.');
    }
    if (!data.contentType.startsWith('image/')) {
      throw new Error('Tipo de selfie não suportado para visualização.');
    }
    return data;
  }

  async decide(params: {
    decision: AdminEbikeDecision;
    driverId: string;
    decisionId: string;
    technicalDeclaration: ElectricBicycleTechnicalDeclaration;
    expectedVehicleIdentity: VehicleIdentity;
    expectedAnalyzedVersion: number;
    reviewedSelfieEvidence?: ReviewedSelfieEvidence;
    rejectionReason?: string;
  }): Promise<AdminEbikeDecisionResult> {
    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'decideElectricBicycleClassification');
    let payload: Record<string, unknown>;
    if (params.decision === 'approve') {
      if (!params.reviewedSelfieEvidence) {
        throw new Error('Evidência de selfie revisada ausente.');
      }
      payload = buildApproveCallablePayload({
        driverId: params.driverId,
        decisionId: params.decisionId,
        technicalDeclaration: params.technicalDeclaration,
        expectedVehicleIdentity: params.expectedVehicleIdentity,
        expectedAnalyzedVersion: params.expectedAnalyzedVersion,
        reviewedSelfieEvidence: params.reviewedSelfieEvidence,
      });
    } else {
      const reason = (params.rejectionReason || '').trim();
      if (!reason) {
        throw new Error('Informe o motivo da rejeição.');
      }
      payload = buildRejectCallablePayload({
        driverId: params.driverId,
        decisionId: params.decisionId,
        technicalDeclaration: params.technicalDeclaration,
        expectedVehicleIdentity: params.expectedVehicleIdentity,
        expectedAnalyzedVersion: params.expectedAnalyzedVersion,
        rejectionReason: reason,
      });
    }
    const result = await callable(payload);
    const data = (result && (result as { data?: AdminEbikeDecisionResult }).data) || null;
    if (!data || !data.decisionId || !data.driverId || !data.decision) {
      throw new Error('Resposta inválida da decisão administrativa.');
    }
    return data;
  }

  async reconcileAfterAmbiguousDecision(driverId: string): Promise<EligibleElectricDriver | null> {
    return this.getDriver(driverId);
  }
}

export const adminElectricBicycleClassificationService =
  new AdminElectricBicycleClassificationService();
