/**
 * M286 — electric_bicycle initial registration payload + technical declaration + M249 policy.
 */
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  captureException: jest.fn(),
  wrap: (c: unknown) => c,
}));
jest.mock('expo-constants', () => ({
  expoConfig: { extra: {} },
  default: { expoConfig: { extra: {} } },
}));
jest.mock('../../config/env', () => ({
  ENV: new Proxy({}, { get: () => 'test' }),
  getEnv: () => 'test',
}));
jest.mock('../../config/firebase', () => ({ s: {}, f: {}, db: {} }));
jest.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'u' } }),
}));
jest.mock('../../compat/expoCamera', () => ({ Camera: { Constants: {} } }));
jest.mock('../../compat/expoFaceDetector', () => ({}));
jest.mock('../../compat/expoDocumentPicker', () => ({}));
jest.mock('../../services/DeliveryDriverService', () => ({
  DeliveryDriverService: jest.fn().mockImplementation(() => ({})),
}));

import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';
import {
  buildDriverRegistrationWritePlan,
  validateElectricBicycleTechnicalDeclaration,
  isEnabledRegistrationVehicleType,
  isRegistrationInsuranceRequired,
  DriverRegistrationFormSnapshot,
  DriverRegistrationDocUrls,
} from '../DeliveryDriverRegistration';

const techOk = {
  twoWheels: true,
  auxiliaryMotorNominalPowerWattsMax: 1000,
  pedalAssist: true,
  electricAssistSpeedLimitKmh: 32,
  noManualPropulsionThrottle: true,
  walkAssistModeMaxKmh: 6,
};

const ebikeForm: DriverRegistrationFormSnapshot = {
  name: 'Eva',
  phone: '11988887777',
  email: 'eva@test.local',
  cpf: '12345678901',
  cnh: '',
  vehicleType: 'electric_bicycle',
  vehicleBrand: 'Caloi',
  vehicleModel: 'E-Vibe',
  vehicleYear: '2024',
  vehiclePlate: '',
  vehicleColor: 'preto',
  electricBicycleTechnicalDeclaration: techOk,
};

const urls: DriverRegistrationDocUrls = {
  faceUrl: 'https://cdn.test/face.jpg',
  cnhUrl: '',
  vehicleDocUrl: '',
  insuranceUrl: '',
};

describe('M286 electric bicycle registration', () => {
  it('RG01/RG03 enables electric_bicycle canonical type', () => {
    expect(isEnabledRegistrationVehicleType('electric_bicycle')).toBe(true);
    expect(isEnabledRegistrationVehicleType('on_foot')).toBe(false);
  });

  it('RG05/RG32/RG33/RG34/RG37/RG38 create payload is pending with declaration and no classification', () => {
    const plan = buildDriverRegistrationWritePlan('uid-eb', ebikeForm, urls, null);
    expect(plan.mode).toBe('create');
    if (plan.mode !== 'create') return;
    expect(plan.payload.vehicle.type).toBe('electric_bicycle');
    expect(plan.payload.status).toBe('pending');
    expect(plan.payload.availability.isAvailable).toBe(false);
    expect(plan.payload.electricBicycleTechnicalDeclaration).toEqual(techOk);
    expect(
      Object.prototype.hasOwnProperty.call(plan.payload, 'electricBicycleClassification')
    ).toBe(false);
    expect(plan.payload.documents.faceImage).toBe(urls.faceUrl);
    expect(plan.payload.documents.cnhImage).toBe('');
    expect(plan.payload.documents.vehicleDocument).toBe('');
    expect(plan.payload.cnh).toBe('');
    expect(plan.payload.vehicle.plate).toBe('');
  });

  it('RG06–RG08 motorcycle create omits e-bike declaration', () => {
    const form: DriverRegistrationFormSnapshot = {
      ...ebikeForm,
      vehicleType: 'motorcycle',
      cnh: '123',
      vehiclePlate: 'ABC1D23',
      electricBicycleTechnicalDeclaration: undefined,
    };
    const plan = buildDriverRegistrationWritePlan(
      'uid-m',
      form,
      { ...urls, cnhUrl: 'https://cdn.test/cnh.jpg', vehicleDocUrl: 'https://cdn.test/vd.jpg' },
      null
    );
    if (plan.mode !== 'create') throw new Error('expected create');
    expect(plan.payload.vehicle.type).toBe('motorcycle');
    expect(plan.payload.electricBicycleTechnicalDeclaration).toBeUndefined();
  });

  it('RG10–RG21 technical declaration validation gates', () => {
    expect(validateElectricBicycleTechnicalDeclaration(techOk)).toBeNull();
    expect(
      validateElectricBicycleTechnicalDeclaration({
        ...techOk,
        auxiliaryMotorNominalPowerWattsMax: 1001,
      })
    ).not.toBeNull();
    expect(
      validateElectricBicycleTechnicalDeclaration({
        ...techOk,
        pedalAssist: false,
      })
    ).not.toBeNull();
    expect(
      validateElectricBicycleTechnicalDeclaration({
        ...techOk,
        electricAssistSpeedLimitKmh: 33,
      })
    ).not.toBeNull();
    expect(
      validateElectricBicycleTechnicalDeclaration({
        ...techOk,
        noManualPropulsionThrottle: false,
      })
    ).not.toBeNull();
    expect(
      validateElectricBicycleTechnicalDeclaration({
        ...techOk,
        walkAssistModeMaxKmh: 7,
      })
    ).not.toBeNull();
    const noWalk = { ...techOk };
    delete (noWalk as { walkAssistModeMaxKmh?: number }).walkAssistModeMaxKmh;
    expect(validateElectricBicycleTechnicalDeclaration(noWalk)).toBeNull();
  });

  it('RG24–RG27 M249 policy for electric_bicycle', () => {
    const policy = getCourierDocumentPolicy('electric_bicycle');
    expect(policy).toEqual({
      cpf: true,
      selfie: true,
      cnh: false,
      plate: false,
      vehicleDocument: false,
      insurance: false,
      classificationReviewRequired: true,
    });
  });

  it('RG35 vehicle identity fields match M285 expected shape', () => {
    const plan = buildDriverRegistrationWritePlan('uid-eb', ebikeForm, urls, null);
    if (plan.mode !== 'create') throw new Error('expected create');
    const v = plan.payload.vehicle;
    expect(v).toEqual({
      type: 'electric_bicycle',
      brand: 'Caloi',
      model: 'E-Vibe',
      year: 2024,
      plate: '',
      color: 'preto',
    });
    expect(plan.payload.cpf).toBe('12345678901');
    expect(plan.payload.documents.faceImage).toBeTruthy();
  });
  it('M328/1318 legacy insurance required; electric optional', () => {
    expect(isRegistrationInsuranceRequired('motorcycle')).toBe(true);
    expect(isRegistrationInsuranceRequired('car')).toBe(true);
    expect(isRegistrationInsuranceRequired('bicycle')).toBe(true);
    expect(isRegistrationInsuranceRequired('electric_bicycle')).toBe(false);
  });

});
