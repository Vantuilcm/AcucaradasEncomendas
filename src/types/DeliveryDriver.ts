/** Courier-declared CONTRAN common e-bike attestation (M283/M285 shape). Not the admin decision record. */
export type ElectricBicycleTechnicalDeclaration = {
  twoWheels: boolean;
  auxiliaryMotorNominalPowerWattsMax: number;
  pedalAssist: boolean;
  electricAssistSpeedLimitKmh: number;
  noManualPropulsionThrottle: boolean;
  walkAssistModeMaxKmh?: number;
};

/** M299 — vehicle identity bound into operational authorization (no plate). */
export type OperationalVehicleIdentity = {
  type: 'electric_bicycle';
  brand: string;
  model: string;
  year: number;
  color: string;
};

/**
 * M299 — privileged operational authorization marker on delivery_drivers/{driverId}.
 * Distinct from electricBicycleClassification / proposal classification.
 * Client SDK must not create, mutate, or delete.
 */
export type ElectricBicycleOperationalAuthorization = {
  decisionId: string;
  source: 'initial' | 'modality_request';
  sourceId: string;
  vehicleIdentity: OperationalVehicleIdentity;
  declarationFingerprint: string;
  classificationDecisionId: string;
  criteriaVersion: string;
  authorizedBy: string;
  authorizedAt: string;
  boundTechnicalDeclaration: ElectricBicycleTechnicalDeclaration;
};

export interface DeliveryDriver {
  id: string;
  userId: string;
  name: string;
  phone: string;
  email: string;
  cpf: string;
  cnh: string;
  vehicle: {
    type: 'motorcycle' | 'car' | 'bicycle' | 'electric_bicycle';
    brand: string;
    model: string;
    year: number;
    plate: string;
    color: string;
  };
  documents: {
    cnhImage: string;
    vehicleDocument: string;
    insurance: string;
    faceImage?: string;
  };
  /**
   * Optional courier technical declaration for electric_bicycle pending registration (M286).
   * Must never be confused with electricBicycleClassification (M284/M285 Admin SDK only).
   */
  electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  /**
   * Authoritative initial classification (M284/M285). Admin SDK / Function only.
   */
  electricBicycleClassification?: {
    decision?: string;
    decisionId?: string;
    criteriaVersion?: string;
    reviewedBy?: string;
    reviewedAt?: string;
    analyzedVersion?: number;
    analyzedVehicleIdentity?: {
      type: string;
      brand: string;
      model: string;
      year: number;
      color: string;
    };
    technicalDeclaration?: ElectricBicycleTechnicalDeclaration;
    rejectionReason?: string;
    reviewedSelfieEvidence?: {
      docKey?: string;
      bucket?: string;
      storagePath?: string;
      contentGeneration?: string;
    };
  };
  /**
   * M299 — privileged operational authorization marker. Client SDK must not forge.
   * Distinct from classification. Revoke = privileged delete of entire map.
   */
  electricBicycleOperationalAuthorization?: ElectricBicycleOperationalAuthorization;
  status: 'pending' | 'active' | 'inactive' | 'blocked';
  rating: number;
  totalDeliveries: number;
  totalEarnings: number;
  availability: {
    isAvailable: boolean;
    workingHours: {
      start: string;
      end: string;
    };
    workingDays: (
      | 'monday'
      | 'tuesday'
      | 'wednesday'
      | 'thursday'
      | 'friday'
      | 'saturday'
      | 'sunday'
    )[];
  };
  location?: {
    latitude: number;
    longitude: number;
    lastUpdate: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryDriverUpdate {
  userId?: string;
  name?: string;
  phone?: string;
  email?: string;
  cpf?: string;
  cnh?: string;
  vehicle?: {
    type?: 'motorcycle' | 'car' | 'bicycle' | 'electric_bicycle';
    brand?: string;
    model?: string;
    year?: number;
    plate?: string;
    color?: string;
  };
  documents?: {
    cnhImage?: string;
    vehicleDocument?: string;
    insurance?: string;
    faceImage?: string;
  };
  electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
  status?: 'pending' | 'active' | 'inactive' | 'blocked';
  rating?: number;
  totalDeliveries?: number;
  totalEarnings?: number;
  availability?: {
    isAvailable?: boolean;
    workingHours?: {
      start?: string;
      end?: string;
    };
    workingDays?: (
      | 'monday'
      | 'tuesday'
      | 'wednesday'
      | 'thursday'
      | 'friday'
      | 'saturday'
      | 'sunday'
    )[];
  };
  location?: {
    latitude: number;
    longitude: number;
    lastUpdate: string;
  };
}

export interface DeliveryDriverStats {
  totalDeliveries: number;
  totalEarnings: number;
  averageRating: number;
  completionRate: number;
  onTimeRate: number;
  monthlyEarnings: {
    [key: string]: number; // YYYY-MM: valor
  };
}
