/**
 * M297 — Admin electric modality-proposal classification UI helpers + source contracts (local).
 * Does not call remote Firebase. M295/M296 callable names only; no deploy.
 */
import {
  assertElectricTechnicalDeclaration,
  assertGenerationString,
  buildProposalApprovePayload,
  buildProposalRejectPayload,
  canonicalizeProposedVehicleIdentity,
  createProposalDecisionId,
  isClassifiableProposalStatus,
  isElectricProposalRequest,
  proposalClassificationLabel,
  shouldInvalidateProposalReviewSession,
} from '../../services/AdminElectricProposalClassificationService';
import { isEnabledRequestModality } from '../../services/ModalityChangeRequestService';
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';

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
  plate: '',
  color: 'preto',
};

describe('M297 admin electric proposal classification UI', () => {
  it('UI01/UI02/UI03/UI04 classifiable statuses; draft/cancelled not actionable', () => {
    expect(isClassifiableProposalStatus('submitted')).toBe(true);
    expect(isClassifiableProposalStatus('in_review')).toBe(true);
    expect(isClassifiableProposalStatus('draft')).toBe(false);
    expect(isClassifiableProposalStatus('cancelled')).toBe(false);
    expect(isClassifiableProposalStatus('approved')).toBe(false);
    expect(isClassifiableProposalStatus('rejected')).toBe(false);
  });

  it('UI07/UI08/UI09/UI51 electric not enabled for courier create; legacy modalities remain enabled', () => {
    expect(isEnabledRequestModality('motorcycle')).toBe(true);
    expect(isEnabledRequestModality('car')).toBe(true);
    expect(isEnabledRequestModality('bicycle')).toBe(true);
    expect(isEnabledRequestModality('electric_bicycle')).toBe(false);
  });

  it('UI11/UI12/UI13 identity + declaration bind; invalid fail-closed', () => {
    expect(canonicalizeProposedVehicleIdentity(vehicle)).toEqual({
      type: 'electric_bicycle',
      brand: 'Caloi',
      model: 'E-Vibe',
      year: 2024,
      color: 'preto',
    });
    expect(() =>
      canonicalizeProposedVehicleIdentity({ ...vehicle, type: 'bicycle' })
    ).toThrow();
    expect(assertElectricTechnicalDeclaration(tech)).toMatchObject({
      twoWheels: true,
      pedalAssist: true,
    });
    expect(() => assertElectricTechnicalDeclaration({ ...tech, twoWheels: undefined })).toThrow();
    expect(() => assertElectricTechnicalDeclaration(null)).toThrow();
  });

  it('UI14/UI15/UI16 policy: no residence; insurance optional; no CNH/vehicleDocument required', () => {
    const policy = getCourierDocumentPolicy('electric_bicycle');
    expect(policy).not.toBeNull();
    expect(policy!.cnh).toBe(false);
    expect(policy!.vehicleDocument).toBe(false);
    expect(policy!.insurance).toBe(false);
    expect(policy!.classificationReviewRequired).toBe(true);
    expect(policy).not.toHaveProperty('residenceProof');
  });

  it('UI22/UI25 approve payload binds reviewedDocumentEvidence generation as string', () => {
    const payload = buildProposalApprovePayload({
      requestId: 'reqE',
      decisionId: createProposalDecisionId('reqE', 2),
      analyzedRequestVersion: 2,
      expectedProposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
      expectedTechnicalDeclaration: tech,
      reviewedDocumentEvidence: {
        docKey: 'faceImage',
        storagePath: 'delivery_drivers/u1/1/face.jpg',
        contentGeneration: '1579285772287654',
        bucket: 'demo.appspot.com',
      },
    });
    expect(payload.decision).toBe('approve');
    expect(payload.analyzedRequestVersion).toBe(2);
    expect(payload.reviewedDocumentEvidence).toEqual({
      docKey: 'faceImage',
      storagePath: 'delivery_drivers/u1/1/face.jpg',
      contentGeneration: '1579285772287654',
      bucket: 'demo.appspot.com',
    });
    expect(typeof (payload.reviewedDocumentEvidence as any).contentGeneration).toBe('string');
    expect(assertGenerationString('1579285772287654')).toBe('1579285772287654');
    expect(() => assertGenerationString('9007199254740993')).toThrow();
  });

  it('UI26/UI27 reject payload has no Storage evidence; empty reason rejected by builder caller', () => {
    const payload = buildProposalRejectPayload({
      requestId: 'reqE',
      decisionId: 'm297_reqE_v2',
      analyzedRequestVersion: 2,
      expectedProposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
      expectedTechnicalDeclaration: tech,
      rejectionReason: ' Declaração inconsistente ',
    });
    expect(payload.decision).toBe('reject');
    expect(payload.rejectionReason).toBe('Declaração inconsistente');
    expect(payload).not.toHaveProperty('reviewedDocumentEvidence');
  });

  it('UI28/UI29/UI30 session invalidation on version/identity/declaration change', () => {
    const session = {
      requestId: 'r1',
      analyzedVersion: 1,
      driverId: 'd1',
      userId: 'u1',
      proposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
      technicalDeclaration: tech,
      technicalDeclarationFingerprint: null,
      reviewedEvidence: null,
      selfieLoaded: false,
    };
    expect(
      shouldInvalidateProposalReviewSession(session, {
        requestId: 'r1',
        analyzedVersion: 1,
        proposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
        technicalDeclaration: tech,
      })
    ).toBe(false);
    expect(
      shouldInvalidateProposalReviewSession(session, {
        requestId: 'r1',
        analyzedVersion: 2,
        proposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
        technicalDeclaration: tech,
      })
    ).toBe(true);
    expect(
      shouldInvalidateProposalReviewSession(session, {
        requestId: 'r1',
        analyzedVersion: 1,
        proposedVehicleIdentity: canonicalizeProposedVehicleIdentity({
          ...vehicle,
          color: 'azul',
        }),
        technicalDeclaration: tech,
      })
    ).toBe(true);
    expect(
      shouldInvalidateProposalReviewSession(session, {
        requestId: 'r1',
        analyzedVersion: 1,
        proposedVehicleIdentity: canonicalizeProposedVehicleIdentity(vehicle),
        technicalDeclaration: { ...tech, electricAssistSpeedLimitKmh: 20 },
      })
    ).toBe(true);
  });

  it('UI46/UI47 classification label independent of request operational status', () => {
    expect(proposalClassificationLabel(undefined)).toBe('AGUARDANDO CLASSIFICAÇÃO');
    expect(proposalClassificationLabel({ decision: 'approved' })).toBe(
      'CLASSIFICAÇÃO APROVADA (proposta)'
    );
    expect(proposalClassificationLabel({ decision: 'rejected' })).toBe(
      'CLASSIFICAÇÃO REJEITADA (proposta)'
    );
    expect(
      isElectricProposalRequest({
        id: 'r',
        driverId: 'd',
        userId: 'u',
        requestedModality: 'electric_bicycle',
        requestedVehicle: vehicle,
        requestedDocumentRefs: {},
        requestVersion: 1,
        status: 'submitted',
        createdAt: 'x',
      })
    ).toBe(true);
    expect(
      isElectricProposalRequest({
        id: 'r',
        driverId: 'd',
        userId: 'u',
        requestedModality: 'motorcycle',
        requestedVehicle: { ...vehicle, type: 'motorcycle', plate: 'ABC1D23' },
        requestedDocumentRefs: {},
        requestVersion: 1,
        status: 'submitted',
        createdAt: 'x',
      })
    ).toBe(false);
  });

  it('UI19/UI20/UI48/UI49/UI50/UI51 source contracts: M295+M296 only; no URL/operational/electric write', () => {
    const fs = require('fs');
    const path = require('path');
    const proposalService = fs.readFileSync(
      path.join(__dirname, '../../services/AdminElectricProposalClassificationService.ts'),
      'utf8'
    );
    const reapprovalService = fs.readFileSync(
      path.join(__dirname, '../../services/AdminModalityReapprovalService.ts'),
      'utf8'
    );
    const panel = fs.readFileSync(
      path.join(__dirname, '../../components/admin/AdminModalityReapprovalPanel.tsx'),
      'utf8'
    );
    const dashboard = fs.readFileSync(path.join(__dirname, '../AdminDashboardScreen.tsx'), 'utf8');
    expect(proposalService).toMatch(/secureModalityProposalSelfieRead/);
    expect(proposalService).toMatch(/decideElectricBicycleModalityProposalClassification/);
    expect(proposalService).not.toMatch(/decideModalityChangeRequest/);
    expect(proposalService).not.toMatch(/secureModalityDocumentRead/);
    expect(proposalService).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(proposalService).not.toMatch(/updateDoc\(|setDoc\(|writeBatch\(/);
    expect(proposalService).not.toMatch(/status:\s*['"]active['"]/);
    expect(reapprovalService).toMatch(/electric_bicycle/);
    expect(reapprovalService).toMatch(/classificação administrativa \(M296\)/);
    expect(panel).toMatch(/secureModalityProposalSelfieRead|readSecureProposalSelfie/);
    expect(panel).toMatch(/decideElectricBicycleModalityProposalClassification|proposalService\.decide/);
    expect(panel).toMatch(/admin-approve-proposal-classification/);
    expect(panel).toMatch(/não altera a modalidade operacional/);
    expect(panel).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(panel).not.toMatch(/residenceProof/);
    expect(panel).toMatch(/Sem comprovante de residência/);
    expect(panel).not.toMatch(/upload.*resid/i);
    expect(dashboard).toMatch(/AdminModalityReapprovalPanel/);
    expect(dashboard).toMatch(/AdminElectricBicycleClassificationPanel/);
  });

  it('UI10/UI52/UI56 M290 initial panel independent; frozen M295/M296 function bytes untouched', () => {
    const { execSync } = require('child_process');
    const m295 = execSync('git hash-object functions/secureModalityProposalSelfieRead.js', {
      encoding: 'utf8',
    }).trim();
    const m296 = execSync(
      'git hash-object functions/electricBicycleModalityProposalClassification.js',
      { encoding: 'utf8' }
    ).trim();
    const index = execSync('git hash-object functions/index.js', { encoding: 'utf8' }).trim();
    expect(m295).toBe('0274f87829fa67cc9c93f8f7789f773e1fa775b9');
    expect(m296).toBe('de653988ad56d3b1fefb2f21ee3f66aa33a74c47');
    expect(index).toBe('ca19c17b8c67f9912ab1b687021fbce416733d98');
    const m290Panel = require('fs').readFileSync(
      require('path').join(
        __dirname,
        '../../components/admin/AdminElectricBicycleClassificationPanel.tsx'
      ),
      'utf8'
    );
    expect(m290Panel).toMatch(/decideElectricBicycleClassification/);
    expect(m290Panel).not.toMatch(/decideElectricBicycleModalityProposalClassification/);
  });
});
