/**
 * M290 — Admin electric bicycle classification UI helpers + source contracts (local).
 * Does not call remote Firebase.
 */
import {
  assertGenerationString,
  buildApproveCallablePayload,
  buildRejectCallablePayload,
  createDecisionId,
  isAwaitingClassification,
  isEligiblePendingElectric,
  shouldInvalidateReviewSession,
} from '../../services/AdminElectricBicycleClassificationService';

const tech = {
  twoWheels: true,
  auxiliaryMotorNominalPowerWattsMax: 250,
  pedalAssist: true,
  electricAssistSpeedLimitKmh: 25,
  noManualPropulsionThrottle: true,
  walkAssistModeMaxKmh: 6,
};

const vehicle = {
  type: 'electric_bicycle' as const,
  brand: 'Caloi',
  model: 'E-Vibe',
  year: 2024,
  color: 'preto',
};

describe('M290 admin electric bicycle classification UI', () => {
  it('UI02/UI03 eligibility: pending electric with declaration only', () => {
    const eligible = {
      id: 'd1',
      userId: 'u1',
      name: 'A',
      cpf: '123',
      status: 'pending',
      vehicle,
      documents: { faceImage: 'https://x' },
      electricBicycleTechnicalDeclaration: tech,
    };
    expect(isEligiblePendingElectric(eligible)).toBe(true);
    expect(isAwaitingClassification(eligible)).toBe(true);
    expect(
      isEligiblePendingElectric({
        ...eligible,
        vehicle: { ...vehicle, type: 'motorcycle' },
      })
    ).toBe(false);
    expect(
      isAwaitingClassification({
        ...eligible,
        electricBicycleClassification: { decision: 'approved' },
      })
    ).toBe(false);
  });

  it('UI19/UI20/UI28 approve payload binds reviewedSelfieEvidence as strings', () => {
    const payload = buildApproveCallablePayload({
      driverId: 'd1',
      decisionId: createDecisionId('d1', 1),
      technicalDeclaration: tech,
      expectedVehicleIdentity: vehicle,
      expectedAnalyzedVersion: 1,
      reviewedSelfieEvidence: {
        storagePath: 'delivery_drivers/u1/1/face.jpg',
        contentGeneration: '1579285772287654',
      },
    });
    expect(payload.decision).toBe('approve');
    expect(payload.reviewedSelfieEvidence).toEqual({
      storagePath: 'delivery_drivers/u1/1/face.jpg',
      contentGeneration: '1579285772287654',
    });
    expect(typeof (payload.reviewedSelfieEvidence as any).contentGeneration).toBe('string');
    expect(assertGenerationString('1579285772287654')).toBe('1579285772287654');
    expect(() => assertGenerationString('9007199254740993')).toThrow();
  });

  it('UI27/UI29 reject payload has no reviewedSelfieEvidence / Storage fields', () => {
    const payload = buildRejectCallablePayload({
      driverId: 'd1',
      decisionId: 'm290_d1_v1',
      technicalDeclaration: tech,
      expectedVehicleIdentity: vehicle,
      expectedAnalyzedVersion: 1,
      rejectionReason: ' Declaração inconsistente ',
    });
    expect(payload.decision).toBe('reject');
    expect(payload.rejectionReason).toBe('Declaração inconsistente');
    expect(payload).not.toHaveProperty('reviewedSelfieEvidence');
  });

  it('UI21/UI22/UI23 session invalidation on identity/declaration/driver change', () => {
    const session = {
      driverId: 'd1',
      analyzedVersion: 1,
      vehicleIdentity: vehicle,
      technicalDeclaration: tech,
      reviewedSelfieEvidence: null,
      selfieContentType: null,
      selfieLoaded: false,
    };
    expect(
      shouldInvalidateReviewSession(session, {
        driverId: 'd1',
        analyzedVersion: 1,
        vehicleIdentity: vehicle,
        technicalDeclaration: tech,
      })
    ).toBe(false);
    expect(
      shouldInvalidateReviewSession(session, {
        driverId: 'd2',
        analyzedVersion: 1,
        vehicleIdentity: vehicle,
        technicalDeclaration: tech,
      })
    ).toBe(true);
    expect(
      shouldInvalidateReviewSession(session, {
        driverId: 'd1',
        analyzedVersion: 1,
        vehicleIdentity: { ...vehicle, color: 'azul' },
        technicalDeclaration: tech,
      })
    ).toBe(true);
    expect(
      shouldInvalidateReviewSession(session, {
        driverId: 'd1',
        analyzedVersion: 1,
        vehicleIdentity: vehicle,
        technicalDeclaration: { ...tech, electricAssistSpeedLimitKmh: 20 },
      })
    ).toBe(true);
  });

  it('UI08/UI25/UI26/UI41/UI42/UI52 source contracts: M288+M285 only; no URL/activation writes', () => {
    const fs = require('fs');
    const path = require('path');
    const service = fs.readFileSync(
      path.join(__dirname, '../../services/AdminElectricBicycleClassificationService.ts'),
      'utf8'
    );
    const panel = fs.readFileSync(
      path.join(__dirname, '../../components/admin/AdminElectricBicycleClassificationPanel.tsx'),
      'utf8'
    );
    const dashboard = fs.readFileSync(path.join(__dirname, '../AdminDashboardScreen.tsx'), 'utf8');
    expect(service).toMatch(/secureInitialRegistrationDocumentRead/);
    expect(service).toMatch(/decideElectricBicycleClassification/);
    expect(service).not.toMatch(/secureModalityDocumentRead/);
    expect(service).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(panel).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(panel).not.toMatch(/documents\.faceImage/);
    expect(service).not.toMatch(/status:\s*['"]active['"]/);
    expect(panel).toMatch(/não ativa o entregador/);
    expect(panel).toMatch(/Aprovar classificação da bicicleta elétrica/);
    expect(dashboard).toMatch(/AdminElectricBicycleClassificationPanel/);
    expect(dashboard).toMatch(/AdminModalityReapprovalPanel/);
    expect(service).not.toMatch(/updateDoc\(|setDoc\(|writeBatch\(/);
    expect(service).not.toMatch(/decideModalityReapproval|secureModalityDocumentRead/);
    expect(panel).not.toMatch(/decideModalityReapproval|secureModalityDocumentRead/);
  });

  it('UI04/UI50/UI51 M277 modality panel still mounted; frozen function files untouched', () => {
    const { execSync } = require('child_process');
    const m288 = execSync('git hash-object functions/initialRegistrationDocumentRead.js', {
      encoding: 'utf8',
    }).trim();
    const m289 = execSync('git hash-object functions/electricBicycleClassificationDecision.js', {
      encoding: 'utf8',
    }).trim();
    const index = execSync('git hash-object functions/index.js', { encoding: 'utf8' }).trim();
    expect(m288).toBe('058a2106048d1fbcebdaf8d67b9600a818ae500e');
    expect(m289).toBe('75f8779ef64cb9c1b6f9c369c32c0b9dbabaa0d3');
    expect(index).toBe('deb3bbc23c15e2dcb5b7e8a087e119f9b6bc2703');
  });
});
