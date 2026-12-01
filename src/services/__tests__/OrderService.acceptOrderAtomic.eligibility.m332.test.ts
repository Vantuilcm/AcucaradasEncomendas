/**
 * M332 — acceptOrderAtomic eligibility (M299 contract) on NEW_CLAIM only.
 * Conventional modalities remain eligible; electric requires operational marker.
 */

jest.mock('../../config/firebase', () => ({
  dbFunctions: {
    doc: jest.fn(),
    getDoc: jest.fn(),
    updateDoc: jest.fn(),
    collection: jest.fn(),
    query: jest.fn(),
    where: jest.fn(),
    orderBy: jest.fn(),
    getDocs: jest.fn(),
    limit: jest.fn(),
    onSnapshot: jest.fn(),
    runTransaction: jest.fn(),
  },
}));

jest.mock('../LoggingService', () => ({
  loggingService: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  },
}));

jest.mock('../NotificationService', () => ({
  NotificationService: {
    getInstance: jest.fn(() => ({
      createNotification: jest.fn(),
    })),
  },
}));

jest.mock('../GrowthService', () => ({
  GrowthService: { getInstance: jest.fn() },
}));

import { dbFunctions as f } from '../../config/firebase';
import { OrderService } from '../OrderService';

const AUTH_UID = 'auth-uid-m332';
const DRIVER_DOC = 'driver-doc-m332';
const ORDER_ID = 'order-m332-elig-1';

const CRITERIA = 'CONTRAN_996_2023_COMMON_EBIKE_V1';

function baseDriverPayload() {
  return {
    id: DRIVER_DOC,
    userId: AUTH_UID,
    name: 'Courier',
    phone: '11999999999',
    vehicle: 'bike',
    plate: 'N/A',
  };
}

describe('OrderService.acceptOrderAtomic — M332 eligibility', () => {
  let service: OrderService;
  let lastUpdatePayload: Record<string, unknown> | null;
  let orderData: Record<string, unknown>;
  let driverDocData: Record<string, unknown> | null;
  let driverExists: boolean;

  beforeEach(() => {
    jest.clearAllMocks();
    (OrderService as any).instance = undefined;
    service = OrderService.getInstance();
    lastUpdatePayload = null;
    driverExists = true;
    orderData = { status: 'ready' };
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle: {
        type: 'bicycle',
        brand: 'Caloi',
        model: 'Elite',
        year: 2022,
        color: 'azul',
      },
    };

    (f.doc as jest.Mock).mockImplementation((collectionName: string, id: string) => ({
      path: `${collectionName}/${id}`,
      id,
      collectionName,
    }));

    (f.runTransaction as jest.Mock).mockImplementation(async (fn: any) => {
      const transaction = {
        get: jest.fn(async (ref: { collectionName?: string; path?: string }) => {
          const isDriver =
            ref.collectionName === 'delivery_drivers' ||
            (typeof ref.path === 'string' && ref.path.startsWith('delivery_drivers/'));
          if (isDriver) {
            return {
              exists: () => driverExists,
              data: () => driverDocData || {},
            };
          }
          return {
            exists: () => true,
            data: () => orderData,
          };
        }),
        update: jest.fn((_ref: unknown, payload: Record<string, unknown>) => {
          lastUpdatePayload = payload;
        }),
      };
      return fn(transaction);
    });
  });

  it('conventional eligible bicycle accepts claim', async () => {
    await service.acceptOrderAtomic(ORDER_ID, baseDriverPayload());
    expect(lastUpdatePayload?.deliveryDriverId).toBe(AUTH_UID);
  });

  it('conventional motorcycle accepts claim', async () => {
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle: { type: 'motorcycle', brand: 'H', model: 'M', year: 2021, color: 'p' },
    };
    await service.acceptOrderAtomic(ORDER_ID, baseDriverPayload());
    expect(lastUpdatePayload).not.toBeNull();
  });

  it('DRIVER_NOT_FOUND blocks claim', async () => {
    driverExists = false;
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('DRIVER_NOT_ELIGIBLE when status != active', async () => {
    driverDocData = {
      userId: AUTH_UID,
      status: 'pending',
      vehicle: { type: 'bicycle', brand: 'C', model: 'E', year: 2022, color: 'a' },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('DRIVER_OWNERSHIP_MISMATCH blocks claim', async () => {
    driverDocData = {
      userId: 'other-uid',
      status: 'active',
      vehicle: { type: 'bicycle', brand: 'C', model: 'E', year: 2022, color: 'a' },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('electric without marker blocked', async () => {
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle: {
        type: 'electric_bicycle',
        brand: 'Brand',
        model: 'Model',
        year: 2024,
        color: 'preta',
      },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('electric with valid marker accepts', async () => {
    const vehicle = {
      type: 'electric_bicycle',
      brand: 'Brand',
      model: 'Model',
      year: 2024,
      color: 'preta',
    };
    const declaration = { motorPowerW: 250, maxSpeedKmh: 25 };
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle,
      electricBicycleTechnicalDeclaration: declaration,
      electricBicycleOperationalAuthorization: {
        criteriaVersion: CRITERIA,
        vehicleIdentity: { ...vehicle },
        boundTechnicalDeclaration: declaration,
      },
    };
    await service.acceptOrderAtomic(ORDER_ID, baseDriverPayload());
    expect(lastUpdatePayload?.deliveryDriverId).toBe(AUTH_UID);
  });

  it('electric marker invalid criteriaVersion blocked', async () => {
    const vehicle = {
      type: 'electric_bicycle',
      brand: 'Brand',
      model: 'Model',
      year: 2024,
      color: 'preta',
    };
    const declaration = { motorPowerW: 250 };
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle,
      electricBicycleTechnicalDeclaration: declaration,
      electricBicycleOperationalAuthorization: {
        criteriaVersion: 'WRONG_VERSION',
        vehicleIdentity: { ...vehicle },
        boundTechnicalDeclaration: declaration,
      },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('electric marker incompatible vehicleIdentity blocked', async () => {
    const vehicle = {
      type: 'electric_bicycle',
      brand: 'Brand',
      model: 'Model',
      year: 2024,
      color: 'preta',
    };
    const declaration = { motorPowerW: 250 };
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle,
      electricBicycleTechnicalDeclaration: declaration,
      electricBicycleOperationalAuthorization: {
        criteriaVersion: CRITERIA,
        vehicleIdentity: {
          type: 'electric_bicycle',
          brand: 'Other',
          model: 'Model',
          year: 2024,
          color: 'preta',
        },
        boundTechnicalDeclaration: declaration,
      },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('electric marker declaration mismatch (revoked/stale bind) blocked', async () => {
    const vehicle = {
      type: 'electric_bicycle',
      brand: 'Brand',
      model: 'Model',
      year: 2024,
      color: 'preta',
    };
    driverDocData = {
      userId: AUTH_UID,
      status: 'active',
      vehicle,
      electricBicycleTechnicalDeclaration: { motorPowerW: 250 },
      electricBicycleOperationalAuthorization: {
        criteriaVersion: CRITERIA,
        vehicleIdentity: { ...vehicle },
        boundTechnicalDeclaration: { motorPowerW: 999 },
      },
    };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/não elegível/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('concurrency: already assigned order not overwritten', async () => {
    orderData = { status: 'ready', deliveryDriver: { id: 'other' } };
    await expect(
      service.acceptOrderAtomic(ORDER_ID, baseDriverPayload())
    ).rejects.toThrow(/aceita por outro/i);
    expect(lastUpdatePayload).toBeNull();
  });

  it('missing driver doc id rejected before txn', async () => {
    await expect(
      service.acceptOrderAtomic(ORDER_ID, {
        userId: AUTH_UID,
        name: 'X',
        phone: '1',
        vehicle: 'v',
        plate: 'p',
      })
    ).rejects.toThrow(/não elegível/i);
    expect(f.runTransaction).not.toHaveBeenCalled();
  });
});
