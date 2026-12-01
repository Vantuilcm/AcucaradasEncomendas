/**
 * M276 — Courier modality change request UI helpers (local, mocked).
 * Does not call remote Firebase. Secure-read / Storage integration classified separately.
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
  assertGenerationString,
  buildModalityObjectPath,
  isEnabledRequestModality,
  refsCompleteForSubmit,
  requiredDocumentKeysForModality,
} from '../../services/ModalityChangeRequestService';
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';
import {
  formFromDriverVehicle,
  isPreviouslyApprovedCourierStatus,
  saveVehicleOnlyUpdate,
  shouldUseModalityChangeRequest,
  validateVehicleForm,
} from '../DriverVehicleScreen';

const AUTH_UID = 'courier-uid-m276';

const baseDriver = {
  id: 'driver-doc-m276',
  userId: AUTH_UID,
  name: 'Entregador',
  phone: '11999999999',
  email: 'e@test.com',
  cpf: '00000000000',
  cnh: '123',
  vehicle: {
    type: 'motorcycle' as const,
    brand: 'Honda',
    model: 'CG',
    year: 2020,
    plate: 'ABC1D23',
    color: 'Vermelha',
  },
  documents: {
    cnhImage: 'legacy',
    vehicleDocument: 'legacy',
    insurance: '',
  },
  status: 'active' as const,
  rating: 4.5,
  totalDeliveries: 10,
  totalEarnings: 500,
  availability: {
    isAvailable: true,
    workingHours: { start: '08:00', end: '18:00' },
    workingDays: ['monday' as const],
  },
  createdAt: '2020-01-01T00:00:00.000Z',
  updatedAt: '2020-01-01T00:00:00.000Z',
};

describe('M276 modality request helpers', () => {
  it('C01/C02 distinguishes approved vs requested modality selection', () => {
    expect(shouldUseModalityChangeRequest({
      driverStatus: 'active',
      operationalType: 'motorcycle',
      selectedType: 'car',
    })).toBe(true);
    expect(shouldUseModalityChangeRequest({
      driverStatus: 'active',
      operationalType: 'motorcycle',
      selectedType: 'motorcycle',
    })).toBe(false);
  });

  it('C04 active type change does not call updateDriver', async () => {
    const updateDriver = jest.fn();
    const service = {
      getDriverByUserId: jest.fn().mockResolvedValue(baseDriver),
      updateDriver,
    };
    const form = formFromDriverVehicle(baseDriver.vehicle)!;
    form.type = 'car';
    const save = await saveVehicleOnlyUpdate({
      authUserId: AUTH_UID,
      boundUserId: AUTH_UID,
      boundDriverId: baseDriver.id,
      vehicleReady: true,
      form,
      service,
      operationalType: 'motorcycle',
      driverStatus: 'active',
    });
    expect(save.ok).toBe(false);
    expect(updateDriver).not.toHaveBeenCalled();
  });

  it('C05 same-modality attribute update remains allowed for active', async () => {
    const updateDriver = jest.fn().mockResolvedValue(undefined);
    const service = {
      getDriverByUserId: jest.fn().mockResolvedValue(baseDriver),
      updateDriver,
    };
    const form = formFromDriverVehicle(baseDriver.vehicle)!;
    form.color = 'Preta';
    const save = await saveVehicleOnlyUpdate({
      authUserId: AUTH_UID,
      boundUserId: AUTH_UID,
      boundDriverId: baseDriver.id,
      vehicleReady: true,
      form,
      service,
      operationalType: 'motorcycle',
      driverStatus: 'active',
    });
    expect(save.ok).toBe(true);
    expect(updateDriver).toHaveBeenCalledTimes(1);
  });

  it('C06/C07 pending initial registration may still change type via save', async () => {
    const pending = { ...baseDriver, status: 'pending' as const };
    const updateDriver = jest.fn().mockResolvedValue(undefined);
    const service = {
      getDriverByUserId: jest.fn().mockResolvedValue(pending),
      updateDriver,
    };
    const form = formFromDriverVehicle(pending.vehicle)!;
    form.type = 'bicycle';
    const save = await saveVehicleOnlyUpdate({
      authUserId: AUTH_UID,
      boundUserId: AUTH_UID,
      boundDriverId: pending.id,
      vehicleReady: true,
      form,
      service,
      operationalType: 'motorcycle',
      driverStatus: 'pending',
    });
    expect(save.ok).toBe(true);
    expect(updateDriver).toHaveBeenCalled();
    expect(isPreviouslyApprovedCourierStatus('pending')).toBe(false);
  });

  it('C09/C10/C11 rejects foot; electric_bicycle not operational-enabled (M298 requestable separately)', () => {
    expect(isEnabledRequestModality('motorcycle')).toBe(true);
    expect(isEnabledRequestModality('car')).toBe(true);
    expect(isEnabledRequestModality('bicycle')).toBe(true);
    expect(isEnabledRequestModality('electric_bicycle')).toBe(false);
    expect(isEnabledRequestModality('foot')).toBe(false);
    // M298: proposal flow may select electric_bicycle; direct vehicle save still rejects it.
    expect(shouldUseModalityChangeRequest({
      driverStatus: 'active',
      operationalType: 'motorcycle',
      selectedType: 'electric_bicycle',
    })).toBe(true);
    expect(validateVehicleForm({
      type: 'electric_bicycle',
      brand: 'X',
      model: 'Y',
      year: '2020',
      plate: 'ABC1D23',
      color: 'Preta',
    }).ok).toBe(false);
  });

  it('C12/C13 M249 policy: required docs and optional insurance', () => {
    const policy = getCourierDocumentPolicy('motorcycle');
    expect(policy).not.toBeNull();
    expect(policy!.insurance).toBe(false);
    expect(requiredDocumentKeysForModality('motorcycle')).toEqual(['cnhImage', 'vehicleDocument']);
    const withoutInsurance = refsCompleteForSubmit('motorcycle', {
      cnhImage: { storagePath: 'p/cnhImage', contentGeneration: '1' },
      vehicleDocument: { storagePath: 'p/vehicleDocument', contentGeneration: '2' },
    });
    expect(withoutInsurance.ok).toBe(true);
  });

  it('C14 missing required document blocks submit completeness', () => {
    const result = refsCompleteForSubmit('car', {
      cnhImage: { storagePath: 'p/cnhImage', contentGeneration: '1' },
    });
    expect(result.ok).toBe(false);
  });

  it('C17/C18 path binds userId+requestId+docKey and versioned generation string', () => {
    expect(buildModalityObjectPath('uid1', 'req1', 'cnhImage')).toBe(
      'delivery_drivers/uid1/modality_requests/req1/cnhImage'
    );
    expect(assertGenerationString('1579285772287654')).toBe('1579285772287654');
    expect(() => assertGenerationString('9007199254740993')).toThrow();
  });

  it('C20 refs require storagePath+contentGeneration (not download URL alone)', () => {
    const bad = refsCompleteForSubmit('bicycle', {
      cnhImage: { storagePath: '', contentGeneration: '1' } as any,
      vehicleDocument: { storagePath: 'p/vd', contentGeneration: '2' },
    });
    expect(bad.ok).toBe(false);
  });

  it('C44 screen source does not invoke decideModalityChangeRequest', () => {
    const fs = require('fs');
    const path = require('path');
    const screen = fs.readFileSync(path.join(__dirname, '../DriverVehicleScreen.tsx'), 'utf8');
    const service = fs.readFileSync(
      path.join(__dirname, '../../services/ModalityChangeRequestService.ts'),
      'utf8'
    );
    expect(screen).not.toMatch(/decideModalityChangeRequest/);
    expect(screen).toMatch(/readSecureDocument/);
    expect(service).toMatch(/secureModalityDocumentRead/);
  });

  it('C28/C29 new flow avoids getDownloadURL/signed URL in screen and service', () => {
    const fs = require('fs');
    const path = require('path');
    const screen = fs.readFileSync(path.join(__dirname, '../DriverVehicleScreen.tsx'), 'utf8');
    const service = fs.readFileSync(
      path.join(__dirname, '../../services/ModalityChangeRequestService.ts'),
      'utf8'
    );
    expect(screen).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(service).not.toMatch(/getDownloadURL|getSignedUrl/);
    expect(service).toMatch(/secureModalityDocumentRead/);
    expect(service).toMatch(/contentGeneration/);
  });

  it('C42 historical vehicle-only module still has no Storage upload in screen source', () => {
    const fs = require('fs');
    const path = require('path');
    const source = fs.readFileSync(path.join(__dirname, '../DriverVehicleScreen.tsx'), 'utf8');
    expect(source).not.toMatch(/uploadBytes|uploadFile|getStorage|ref\(storage/);
  });
});
