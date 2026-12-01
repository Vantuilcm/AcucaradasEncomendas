/**
 * M299 — focal tests for initial operational authorization client contract.
 */
import {
  buildOpsAuthCallablePayload,
  createOpsAuthDecisionId,
  isEligibleForInitialOperationalAuth,
  shouldInvalidateOpsAuthSession,
} from '../../services/AdminElectricOperationalAuthorizationService';
import type { EligibleElectricDriver } from '../../services/AdminElectricBicycleClassificationService';

const decl = {
  twoWheels: true,
  auxiliaryMotorNominalPowerWattsMax: 250,
  pedalAssist: true,
  electricAssistSpeedLimitKmh: 25,
  noManualPropulsionThrottle: true,
};

function baseDriver(over: Partial<EligibleElectricDriver> = {}): EligibleElectricDriver {
  return {
    id: 'drv1',
    userId: 'uid1',
    name: 'Courier',
    cpf: '000',
    status: 'pending',
    vehicle: {
      type: 'electric_bicycle',
      brand: 'Caloi',
      model: 'E',
      year: 2024,
      color: 'preta',
    },
    documents: { faceImage: 'gs://b/delivery_drivers/uid1/1/face.jpg' },
    electricBicycleTechnicalDeclaration: decl,
    electricBicycleClassification: {
      decision: 'approved',
      decisionId: 'cls1',
      criteriaVersion: 'CONTRAN_996_2023_COMMON_EBIKE_V1',
    },
    ...over,
  };
}

describe('M299 AdminElectricOperationalAuthorization', () => {
  it('isEligibleForInitialOperationalAuth requires approved classification and no marker', () => {
    expect(isEligibleForInitialOperationalAuth(baseDriver())).toBe(true);
    expect(
      isEligibleForInitialOperationalAuth(
        baseDriver({ electricBicycleClassification: { decision: 'rejected', decisionId: 'x' } })
      )
    ).toBe(false);
    expect(
      isEligibleForInitialOperationalAuth(
        baseDriver({
          // @ts-expect-error test marker presence
          electricBicycleOperationalAuthorization: { decisionId: 'ops' },
        } as any)
      )
    ).toBe(false);
  });

  it('createOpsAuthDecisionId is stable', () => {
    expect(createOpsAuthDecisionId('drv1', 'cls1')).toBe('m299_ops_drv1_cls1');
  });

  it('buildOpsAuthCallablePayload forces source=initial', () => {
    const payload = buildOpsAuthCallablePayload({
      driverId: 'drv1',
      decisionId: 'd1',
      expectedVehicleIdentity: {
        type: 'electric_bicycle',
        brand: 'Caloi',
        model: 'E',
        year: 2024,
        color: 'preta',
      },
      expectedTechnicalDeclaration: decl,
      expectedClassificationDecisionId: 'cls1',
    });
    expect(payload.source).toBe('initial');
    expect(payload.driverId).toBe('drv1');
    expect(payload).not.toHaveProperty('status');
  });

  it('shouldInvalidateOpsAuthSession on declaration change', () => {
    const session = {
      driverId: 'drv1',
      classificationDecisionId: 'cls1',
      vehicleIdentity: {
        type: 'electric_bicycle',
        brand: 'Caloi',
        model: 'E',
        year: 2024,
        color: 'preta',
      },
      technicalDeclaration: decl,
    };
    expect(
      shouldInvalidateOpsAuthSession(session, {
        driverId: 'drv1',
        classificationDecisionId: 'cls1',
        vehicleIdentity: session.vehicleIdentity,
        technicalDeclaration: { ...decl, electricAssistSpeedLimitKmh: 10 },
      })
    ).toBe(true);
  });
});
