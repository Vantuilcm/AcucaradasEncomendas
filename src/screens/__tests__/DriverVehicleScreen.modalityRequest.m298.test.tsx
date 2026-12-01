/**
 * M298 — Courier electric modality-change request UI helpers + source contracts (local).
 * Does not call remote Firebase. Rules/handler integration classified separately.
 */

jest.mock('../../services/DeliveryDriverService', () => ({
  DeliveryDriverService: jest.fn().mockImplementation(() => ({
    getDriverByUserId: jest.fn(),
    updateDriver: jest.fn(),
    createDriver: jest.fn(),
  })),
}));

jest.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn() }),
}));

jest.mock('../../utils/UserUtils', () => ({
  UserUtils: {
    getUserId: (user: { id?: string; uid?: string } | null | undefined) =>
      user?.id || user?.uid || undefined,
  },
}));

jest.mock('../../services/LoggingService', () => ({
  loggingService: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaView: ({ children, ...props }: { children?: React.ReactNode }) =>
      React.createElement(View, props, children),
  };
});

import {
  isEnabledRequestModality,
  isRequestableModality,
  proposalClassificationStatusLabel,
  refsCompleteForSubmit,
  requiredDocumentKeysForModality,
} from '../../services/ModalityChangeRequestService';
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';
import {
  parseTechDeclarationForm,
  shouldUseModalityChangeRequest,
  validateRequestedVehicleForm,
  validateVehicleForm,
} from '../DriverVehicleScreen';

const techOk = {
  twoWheels: true,
  auxiliaryMotorNominalPowerWattsMax: '250',
  pedalAssist: true,
  electricAssistSpeedLimitKmh: '25',
  noManualPropulsionThrottle: true,
  walkAssistModeMaxKmh: '6',
};

describe('M298 courier electric modality request UI', () => {
  it('CU01/CU02/CU03 requestable electric enters proposal flow; not operational save', () => {
    expect(isRequestableModality('electric_bicycle')).toBe(true);
    expect(isEnabledRequestModality('electric_bicycle')).toBe(false);
    expect(
      shouldUseModalityChangeRequest({
        driverStatus: 'active',
        operationalType: 'motorcycle',
        selectedType: 'electric_bicycle',
      })
    ).toBe(true);
    expect(
      validateVehicleForm({
        type: 'electric_bicycle',
        brand: 'Caloi',
        model: 'E',
        year: '2024',
        plate: '',
        color: 'preto',
      }).ok
    ).toBe(false);
  });

  it('CU04/CU05/CU06 conventional modalities preserved as requestable and enabled', () => {
    for (const t of ['motorcycle', 'car', 'bicycle'] as const) {
      expect(isRequestableModality(t)).toBe(true);
      expect(isEnabledRequestModality(t)).toBe(true);
    }
  });

  it('CU07 unknown modality denied', () => {
    expect(isRequestableModality('foot')).toBe(false);
    expect(isRequestableModality('ciclomotor')).toBe(false);
  });

  it('CU08/CU22 proposed electric vehicle without plate accepted; distinct from operational', () => {
    const ok = validateRequestedVehicleForm({
      type: 'electric_bicycle',
      brand: 'Caloi',
      model: 'E-Vibe',
      year: '2024',
      plate: '',
      color: 'preto',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.vehicle.type).toBe('electric_bicycle');
      expect(ok.vehicle.plate).toBe('');
    }
    expect(
      validateRequestedVehicleForm({
        type: 'motorcycle',
        brand: 'Honda',
        model: 'CG',
        year: '2020',
        plate: '',
        color: 'preta',
      }).ok
    ).toBe(false);
  });

  it('CU09/CU10/CU11/CU12/CU13/CU14/CU15/CU16 declaration fields and limits', () => {
    const parsed = parseTechDeclarationForm(techOk);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.declaration.twoWheels).toBe(true);
      expect(parsed.declaration.auxiliaryMotorNominalPowerWattsMax).toBe(250);
      expect(parsed.declaration.electricAssistSpeedLimitKmh).toBe(25);
      expect(parsed.declaration.walkAssistModeMaxKmh).toBe(6);
    }
    expect(
      parseTechDeclarationForm({
        ...techOk,
        twoWheels: false,
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...techOk,
        auxiliaryMotorNominalPowerWattsMax: '1001',
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...techOk,
        electricAssistSpeedLimitKmh: '33',
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...techOk,
        pedalAssist: false,
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...techOk,
        noManualPropulsionThrottle: false,
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...techOk,
        walkAssistModeMaxKmh: '7',
      }).ok
    ).toBe(false);
    expect(
      parseTechDeclarationForm({
        ...emptyMissing(),
      }).ok
    ).toBe(false);
  });

  it('CU20/CU23/CU24 empty refs valid for electric; no residence; insurance optional', () => {
    const policy = getCourierDocumentPolicy('electric_bicycle');
    expect(policy!.cnh).toBe(false);
    expect(policy!.vehicleDocument).toBe(false);
    expect(policy!.insurance).toBe(false);
    expect(policy).not.toHaveProperty('residenceProof');
    expect(requiredDocumentKeysForModality('electric_bicycle')).toEqual([]);
    expect(refsCompleteForSubmit('electric_bicycle', {}).ok).toBe(true);
  });

  it('CU36/CU37 classification label distinct from operational approval', () => {
    expect(proposalClassificationStatusLabel(undefined)).toMatch(/Aguardando classificação/);
    expect(proposalClassificationStatusLabel({ decision: 'approved' })).toMatch(
      /não altera a modalidade operacional/
    );
    expect(proposalClassificationStatusLabel({ decision: 'rejected' })).toMatch(
      /modalidade operacional preservada/
    );
  });

  it('CU34/CU48/CU51 source contracts: no admin classification write; M297/M286 untouched patterns', () => {
    const fs = require('fs');
    const path = require('path');
    const service = fs.readFileSync(
      path.join(__dirname, '../../services/ModalityChangeRequestService.ts'),
      'utf8'
    );
    const screen = fs.readFileSync(path.join(__dirname, '../DriverVehicleScreen.tsx'), 'utf8');
    expect(service).toMatch(/isRequestableModality/);
    expect(service).toMatch(/electricBicycleTechnicalDeclaration/);
    expect(service).toMatch(/cancelRequest/);
    expect(service).toMatch(/Never writes electricBicycleProposalClassification/);
    expect(service).not.toMatch(
      /payload\.electricBicycleProposalClassification|update\.electricBicycleProposalClassification/
    );
    expect(screen).toMatch(/validateRequestElectricDeclaration/);
    expect(screen).toMatch(/cancel-modality-request/);
    expect(screen).toMatch(/electric-tech-declaration/);
    expect(screen).not.toMatch(/decideElectricBicycleModalityProposalClassification/);
    expect(screen).not.toMatch(/secureModalityProposalSelfieRead/);
    expect(screen).not.toMatch(/getDownloadURL|getSignedUrl/);
    const { execSync } = require('child_process');
    expect(
      execSync('git hash-object src/components/admin/AdminModalityReapprovalPanel.tsx', {
        encoding: 'utf8',
      }).trim()
    ).toBe('7ca485ae7a0094328fe9a7339aee877d9742c151');
    expect(
      execSync('git hash-object src/services/AdminElectricProposalClassificationService.ts', {
        encoding: 'utf8',
      }).trim()
    ).toBe('7b5c317268e7e87c966a95441e6ea206c975e919');
    expect(
      execSync('git hash-object firestore.rules', { encoding: 'utf8' }).trim()
    ).toBe('bc93b256fbf58cc98699a7885a58ca3fc222fe9f');
  });
});

function emptyMissing() {
  return {
    twoWheels: false,
    auxiliaryMotorNominalPowerWattsMax: '',
    pedalAssist: false,
    electricAssistSpeedLimitKmh: '',
    noManualPropulsionThrottle: false,
    walkAssistModeMaxKmh: '',
  };
}
