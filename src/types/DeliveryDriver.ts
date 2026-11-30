/** Courier-declared CONTRAN common e-bike attestation (M283/M285 shape). Not the admin decision record. */
export type ElectricBicycleTechnicalDeclaration = {
  twoWheels: boolean;
  auxiliaryMotorNominalPowerWattsMax: number;
  pedalAssist: boolean;
  electricAssistSpeedLimitKmh: number;
  noManualPropulsionThrottle: boolean;
  walkAssistModeMaxKmh?: number;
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
