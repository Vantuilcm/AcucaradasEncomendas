/**
 * M299 — Admin client for initial electric_bicycle operational authorization.
 * Distinct from M290 classification. Calls authorizeElectricBicycleOperationalEligibility only.
 * No direct electricBicycleOperationalAuthorization / status / vehicle.type writes.
 */
import type { ElectricBicycleTechnicalDeclaration } from '../types/DeliveryDriver';
import {
  EligibleElectricDriver,
  VehicleIdentity,
  canonicalizeVehicleIdentity,
} from './AdminElectricBicycleClassificationService';

export type OpsAuthDecisionResult = {
  driverId: string;
  decisionId: string;
  source: 'initial';
  status?: string;
  idempotent?: boolean;
  authorizedAt?: string;
};

export type OpsAuthReviewSession = {
  driverId: string;
  classificationDecisionId: string;
  vehicleIdentity: VehicleIdentity;
  technicalDeclaration: ElectricBicycleTechnicalDeclaration;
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

export function isEligibleForInitialOperationalAuth(driver: EligibleElectricDriver): boolean {
  const c = driver.electricBicycleClassification;
  return (
    driver.vehicle?.type === 'electric_bicycle' &&
    !!driver.electricBicycleTechnicalDeclaration &&
    !!c &&
    c.decision === 'approved' &&
    typeof c.decisionId === 'string' &&
    !(driver as any).electricBicycleOperationalAuthorization
  );
}

export function createOpsAuthDecisionId(driverId: string, classificationDecisionId: string): string {
  return `m299_ops_${driverId}_${classificationDecisionId}`;
}

export function shouldInvalidateOpsAuthSession(
  session: OpsAuthReviewSession | null,
  next: {
    driverId: string | null;
    classificationDecisionId: string | null;
    vehicleIdentity: VehicleIdentity | null;
    technicalDeclaration: ElectricBicycleTechnicalDeclaration | null;
  }
): boolean {
  if (!session) return false;
  if (
    !next.driverId ||
    !next.classificationDecisionId ||
    !next.vehicleIdentity ||
    !next.technicalDeclaration
  ) {
    return true;
  }
  if (
    session.driverId !== next.driverId ||
    session.classificationDecisionId !== next.classificationDecisionId
  ) {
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

export function buildOpsAuthCallablePayload(params: {
  driverId: string;
  decisionId: string;
  expectedVehicleIdentity: VehicleIdentity;
  expectedTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
  expectedClassificationDecisionId: string;
}): Record<string, unknown> {
  return {
    driverId: params.driverId,
    decisionId: params.decisionId,
    source: 'initial',
    expectedVehicleIdentity: params.expectedVehicleIdentity,
    expectedTechnicalDeclaration: params.expectedTechnicalDeclaration,
    expectedClassificationDecisionId: params.expectedClassificationDecisionId,
  };
}

export class AdminElectricOperationalAuthorizationService {
  async listEligibleDrivers(): Promise<EligibleElectricDriver[]> {
    const f = firestoreApi();
    const q = f.query(
      f.collection(DRIVER_COLLECTION),
      f.where('vehicle.type', '==', 'electric_bicycle')
    );
    const snap = await f.getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<EligibleElectricDriver, 'id'>) }))
      .filter(isEligibleForInitialOperationalAuth);
  }

  async getDriver(driverId: string): Promise<EligibleElectricDriver | null> {
    const f = firestoreApi();
    const snap = await f.getDoc(f.doc(DRIVER_COLLECTION, driverId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<EligibleElectricDriver, 'id'>) };
  }

  async authorizeInitial(params: {
    driverId: string;
    decisionId: string;
    expectedVehicleIdentity: VehicleIdentity;
    expectedTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
    expectedClassificationDecisionId: string;
  }): Promise<OpsAuthDecisionResult> {
    const current = await this.getDriver(params.driverId);
    if (!current) throw new Error('Cadastro não encontrado.');
    if (!isEligibleForInitialOperationalAuth(current)) {
      throw new Error('Cadastro não elegível para autorização operacional.');
    }
    const liveIdentity = canonicalizeVehicleIdentity(current.vehicle);
    if (
      liveIdentity.type !== params.expectedVehicleIdentity.type ||
      liveIdentity.brand !== params.expectedVehicleIdentity.brand ||
      liveIdentity.model !== params.expectedVehicleIdentity.model ||
      liveIdentity.year !== params.expectedVehicleIdentity.year ||
      liveIdentity.color !== params.expectedVehicleIdentity.color
    ) {
      throw new Error('Identidade veicular divergente.');
    }

    const { getFunctions, httpsCallable } = require('firebase/functions');
    const callable = httpsCallable(getFunctions(), 'authorizeElectricBicycleOperationalEligibility');
    const payload = buildOpsAuthCallablePayload(params);
    const result = await callable(payload);
    const data = (result && (result as { data?: OpsAuthDecisionResult }).data) || null;
    if (!data || !data.driverId || !data.decisionId) {
      throw new Error('Resposta inválida da autorização operacional.');
    }
    return data;
  }
}

export const adminElectricOperationalAuthorizationService =
  new AdminElectricOperationalAuthorizationService();
