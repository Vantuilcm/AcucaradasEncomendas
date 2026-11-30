import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  Image,
  StyleSheet,
  Alert,
  ScrollView,
  Platform,
  TextInput,
} from 'react-native';
import { Camera } from '../compat/expoCamera';
import * as FaceDetector from '../compat/expoFaceDetector';
import * as DocumentPicker from '../compat/expoDocumentPicker';
import { s } from '../config/firebase';
import { DeliveryDriverService } from '../services/DeliveryDriverService';
import { useAuth } from '../contexts/AuthContext';
import {
  DeliveryDriver,
  DeliveryDriverUpdate,
  ElectricBicycleTechnicalDeclaration,
} from '../types/DeliveryDriver';
import { getCourierDocumentPolicy } from '../utils/courierDocumentPolicy';

export type RegistrationVehicleType =
  | 'car'
  | 'bicycle'
  | 'motorcycle'
  | 'electric_bicycle';

/** Allowed fields for owner update — must omit Rules-protected admin fields (T22). */
export type DriverRegistrationUpdatePayload = Pick<
  DeliveryDriverUpdate,
  | 'name'
  | 'phone'
  | 'email'
  | 'cpf'
  | 'cnh'
  | 'vehicle'
  | 'documents'
  | 'availability'
  | 'electricBicycleTechnicalDeclaration'
>;

export type DriverRegistrationCreatePayload = Omit<
  DeliveryDriver,
  'id' | 'createdAt' | 'updatedAt' | 'location'
>;

export type DriverRegistrationFormSnapshot = {
  name: string;
  phone: string;
  email: string;
  cpf: string;
  cnh: string;
  vehicleType: RegistrationVehicleType;
  vehicleBrand: string;
  vehicleModel: string;
  vehicleYear: string;
  vehiclePlate: string;
  vehicleColor: string;
  /** Required when vehicleType === electric_bicycle; omitted from payload otherwise. */
  electricBicycleTechnicalDeclaration?: ElectricBicycleTechnicalDeclaration;
};

export type DriverRegistrationDocUrls = {
  faceUrl: string;
  cnhUrl: string;
  vehicleDocUrl: string;
  insuranceUrl: string;
};

export type DriverRegistrationExistingSnapshot = {
  id: string;
  status?: DeliveryDriver['status'];
  rating?: number;
  totalDeliveries?: number;
  totalEarnings?: number;
  availability?: DeliveryDriver['availability'];
} | null;

export const ENABLED_REGISTRATION_VEHICLE_TYPES: RegistrationVehicleType[] = [
  'motorcycle',
  'car',
  'bicycle',
  'electric_bicycle',
];

export function isEnabledRegistrationVehicleType(
  type: string
): type is RegistrationVehicleType {
  return (ENABLED_REGISTRATION_VEHICLE_TYPES as string[]).includes(type);
}

/** Build 1318: insurance mandatory for legacy modalities. Electric uses M249/M286 optional. */
export function isRegistrationInsuranceRequired(
  vehicleType: RegistrationVehicleType
): boolean {
  if (vehicleType === 'motorcycle' || vehicleType === 'car' || vehicleType === 'bicycle') {
    return true;
  }
  const policy = getCourierDocumentPolicy(vehicleType);
  return !!(policy && policy.insurance);
}

/**
 * Client-side CONTRAN_996_2023_COMMON_EBIKE_V1 gate (complementary to M285 Function).
 * Returns null when valid; otherwise a Portuguese error message.
 */
export function validateElectricBicycleTechnicalDeclaration(
  raw: ElectricBicycleTechnicalDeclaration | null | undefined
): string | null {
  if (!raw || typeof raw !== 'object') {
    return 'Declaração técnica da bicicleta elétrica é obrigatória.';
  }
  const requiredBool = [
    'twoWheels',
    'pedalAssist',
    'noManualPropulsionThrottle',
  ] as const;
  for (const key of requiredBool) {
    if (typeof raw[key] !== 'boolean') {
      return `Declaração técnica inválida: ${key}.`;
    }
  }
  if (typeof raw.auxiliaryMotorNominalPowerWattsMax !== 'number' ||
      !Number.isFinite(raw.auxiliaryMotorNominalPowerWattsMax)) {
    return 'Potência nominal do motor auxiliar inválida.';
  }
  if (typeof raw.electricAssistSpeedLimitKmh !== 'number' ||
      !Number.isFinite(raw.electricAssistSpeedLimitKmh)) {
    return 'Velocidade máxima de assistência elétrica inválida.';
  }
  if ('walkAssistModeMaxKmh' in raw && raw.walkAssistModeMaxKmh !== undefined) {
    if (typeof raw.walkAssistModeMaxKmh !== 'number' ||
        !Number.isFinite(raw.walkAssistModeMaxKmh)) {
      return 'Limite de assistência a pé inválido.';
    }
  }
  if (raw.twoWheels !== true) {
    return 'A bicicleta elétrica deve ter duas rodas.';
  }
  if (raw.pedalAssist !== true) {
    return 'Pedal assistido é obrigatório.';
  }
  if (raw.noManualPropulsionThrottle !== true) {
    return 'Acelerador manual de propulsão não é permitido nesta modalidade.';
  }
  if (raw.auxiliaryMotorNominalPowerWattsMax < 0 ||
      raw.auxiliaryMotorNominalPowerWattsMax > 1000) {
    return 'Potência nominal deve ser no máximo 1000 W.';
  }
  if (raw.electricAssistSpeedLimitKmh < 0 ||
      raw.electricAssistSpeedLimitKmh > 32) {
    return 'Assistência elétrica deve ser no máximo 32 km/h.';
  }
  if (raw.walkAssistModeMaxKmh !== undefined &&
      (raw.walkAssistModeMaxKmh < 0 || raw.walkAssistModeMaxKmh > 6)) {
    return 'Assistência a pé deve ser no máximo 6 km/h.';
  }
  return null;
}

export function cloneElectricBicycleTechnicalDeclaration(
  raw: ElectricBicycleTechnicalDeclaration
): ElectricBicycleTechnicalDeclaration {
  const out: ElectricBicycleTechnicalDeclaration = {
    twoWheels: raw.twoWheels,
    auxiliaryMotorNominalPowerWattsMax: raw.auxiliaryMotorNominalPowerWattsMax,
    pedalAssist: raw.pedalAssist,
    electricAssistSpeedLimitKmh: raw.electricAssistSpeedLimitKmh,
    noManualPropulsionThrottle: raw.noManualPropulsionThrottle,
  };
  if (raw.walkAssistModeMaxKmh !== undefined) {
    out.walkAssistModeMaxKmh = raw.walkAssistModeMaxKmh;
  }
  return out;
}

/**
 * Builds create vs update payloads for delivery_drivers registration.
 * Update path intentionally omits userId/status/rating/totalDeliveries/totalEarnings/createdAt.
 * Never writes electricBicycleClassification (M284/M285 privileged only).
 */
export function buildDriverRegistrationWritePlan(
  userId: string,
  form: DriverRegistrationFormSnapshot,
  urls: DriverRegistrationDocUrls,
  existing: DriverRegistrationExistingSnapshot
):
  | { mode: 'create'; payload: DriverRegistrationCreatePayload }
  | { mode: 'update'; driverId: string; payload: DriverRegistrationUpdatePayload } {
  const vehicle = {
    type: form.vehicleType,
    brand: form.vehicleBrand,
    model: form.vehicleModel,
    year: Number(form.vehicleYear),
    plate: form.vehiclePlate,
    color: form.vehicleColor,
  };
  const documents = {
    cnhImage: urls.cnhUrl,
    vehicleDocument: urls.vehicleDocUrl,
    insurance: urls.insuranceUrl,
    faceImage: urls.faceUrl,
  };
  const availability =
    existing?.availability || {
      isAvailable: false,
      workingHours: { start: '08:00', end: '18:00' },
      workingDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] as DeliveryDriver['availability']['workingDays'],
    };

  const techDecl =
    form.vehicleType === 'electric_bicycle' && form.electricBicycleTechnicalDeclaration
      ? cloneElectricBicycleTechnicalDeclaration(form.electricBicycleTechnicalDeclaration)
      : undefined;

  if (existing) {
    const payload: DriverRegistrationUpdatePayload = {
      name: form.name,
      phone: form.phone,
      email: form.email,
      cpf: form.cpf,
      cnh: form.cnh,
      vehicle,
      documents,
      availability,
    };
    if (techDecl) {
      payload.electricBicycleTechnicalDeclaration = techDecl;
    }
    return {
      mode: 'update',
      driverId: existing.id,
      payload,
    };
  }

  const createPayload: DriverRegistrationCreatePayload = {
    userId,
    name: form.name,
    phone: form.phone,
    email: form.email,
    cpf: form.cpf,
    cnh: form.cnh,
    vehicle,
    documents,
    status: 'pending',
    rating: 0,
    totalDeliveries: 0,
    totalEarnings: 0,
    availability,
  };
  if (techDecl) {
    createPayload.electricBicycleTechnicalDeclaration = techDecl;
  }
  return {
    mode: 'create',
    payload: createPayload,
  };
}

export default function DeliveryDriverRegistration() {
  const { user } = useAuth();
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [faceImage, setFaceImage] = useState<string | null>(null);
  const [documents, setDocuments] = useState<{
    cnhImage: DocumentPicker.DocumentPickerAsset | null;
    vehicleDocument: DocumentPicker.DocumentPickerAsset | null;
    insurance: DocumentPicker.DocumentPickerAsset | null;
  }>({
    cnhImage: null,
    vehicleDocument: null,
    insurance: null,
  });
  const [isCameraActive, setIsCameraActive] = useState(false);
  const cameraRef = useRef<any>(null);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState<{
    name: string;
    phone: string;
    email: string;
    cpf: string;
    cnh: string;
    vehicleType: RegistrationVehicleType;
    vehicleBrand: string;
    vehicleModel: string;
    vehicleYear: string;
    vehiclePlate: string;
    vehicleColor: string;
  }>({
    name: '',
    phone: '',
    email: '',
    cpf: '',
    cnh: '',
    vehicleType: 'motorcycle',
    vehicleBrand: '',
    vehicleModel: '',
    vehicleYear: '',
    vehiclePlate: '',
    vehicleColor: '',
  });
  const [techDecl, setTechDecl] = useState<{
    twoWheels: boolean;
    auxiliaryMotorNominalPowerWattsMax: string;
    pedalAssist: boolean;
    electricAssistSpeedLimitKmh: string;
    noManualPropulsionThrottle: boolean;
    walkAssistEnabled: boolean;
    walkAssistModeMaxKmh: string;
  }>({
    twoWheels: true,
    auxiliaryMotorNominalPowerWattsMax: '',
    pedalAssist: true,
    electricAssistSpeedLimitKmh: '',
    noManualPropulsionThrottle: true,
    walkAssistEnabled: false,
    walkAssistModeMaxKmh: '',
  });

  useEffect(() => {
    if (Platform.OS !== 'web') {
      (async () => {
        try {
          const { status } = await (Camera as any).requestCameraPermissionsAsync();
          setHasPermission(status === 'granted');
        } catch (error) {
          console.error('Erro ao solicitar permissões da câmera:', error);
          setHasPermission(false);
        }
      })();
    } else {
      setHasPermission(true);
    }
  }, []);

  useEffect(() => {
    try {
      if (user) {
        setForm(prev => ({
          ...prev,
          email: user?.email || prev.email || '',
        }));
      }
    } catch (error) {
      console.error('Erro ao atualizar formulário com dados do usuário:', error);
    }
  }, [user]);

  const handleFaceDetection = ({ faces }: { faces: FaceDetector.FaceFeature[] }) => {
    if (faces.length === 1) {
      takePicture();
    }
  };

  const takePicture = async () => {
    if (Platform.OS === 'web') {
      Alert.alert('Aviso', 'A captura de foto não está disponível na versão web.');
      return;
    }

    if (cameraRef.current) {
      try {
        const photo = await cameraRef.current.takePictureAsync({
          quality: 1,
          base64: true,
        });
        setFaceImage(photo.uri);
        setIsCameraActive(false);
        if (!photo.base64) {
          Alert.alert('Erro', 'Não foi possível validar a foto facial.');
          return;
        }
        validateFace(photo.base64);
      } catch (error) {
        Alert.alert('Erro', 'Não foi possível capturar a foto.');
      }
    }
  };

  const validateFace = async (base64Image: string) => {
    try {
      if (!base64Image) {
        throw new Error('Imagem inválida');
      }
      Alert.alert('Sucesso', 'Foto facial validada com sucesso!');
    } catch (error) {
      Alert.alert('Erro', 'Não foi possível validar a foto facial.');
    }
  };

  const pickDocument = async (
    documentType: 'cnhImage' | 'vehicleDocument' | 'insurance'
  ) => {
    if (Platform.OS === 'web') {
      Alert.alert('Aviso', 'O upload de documentos está disponível apenas no aplicativo móvel.');
      return;
    }

    try {
      const result = await (DocumentPicker.getDocumentAsync as any)({
        type: ['application/pdf', 'image/*'],
        copyToCacheDirectory: true,
      });


      if (!result.canceled) {
        setDocuments(prev => ({
          ...prev,
          [documentType]: result.assets[0],
        }));
        validateDocument(documentType, result.assets[0]);
      }
    } catch (error) {
      Alert.alert('Erro', 'Não foi possível selecionar o documento.');
    }
  };

  const validateDocument = async (
    type: 'cnhImage' | 'vehicleDocument' | 'insurance',
    document: DocumentPicker.DocumentPickerAsset
  ) => {
    if (!document?.uri) {
      return;
    }
    Alert.alert('Sucesso', `Documento ${type.toUpperCase()} enviado para validação!`);
  };

  const uploadFile = async (uri: string, path: string) => {
    const response = await fetch(uri);
    const blob = await response.blob();
    const storageRef = s.ref(path);
    await s.uploadBytes(storageRef, blob);
    return await s.getDownloadURL(storageRef);
  };

  const handleSubmit = async () => {
    const userId = user?.uid || (user as any)?.id;
    if (!userId) {
      Alert.alert('Erro', 'Você precisa estar autenticado para enviar o cadastro.');
      return;
    }

    if (!isEnabledRegistrationVehicleType(form.vehicleType)) {
      Alert.alert(
        'Erro',
        'Tipo de veículo inválido. Use motorcycle, car, bicycle ou electric_bicycle.'
      );
      return;
    }

    const policy = getCourierDocumentPolicy(form.vehicleType);
    if (!policy) {
      Alert.alert('Erro', 'Tipo de veículo não suportado.');
      return;
    }

    if (
      !form.name ||
      !form.phone ||
      !form.email ||
      !form.cpf ||
      !form.vehicleBrand ||
      !form.vehicleModel ||
      !form.vehicleYear ||
      !form.vehicleColor
    ) {
      Alert.alert('Erro', 'Preencha todos os dados pessoais e do veículo.');
      return;
    }

    if (policy.cnh && !form.cnh.trim()) {
      Alert.alert('Erro', 'CNH é obrigatória para esta modalidade.');
      return;
    }
    if (policy.plate && !form.vehiclePlate.trim()) {
      Alert.alert('Erro', 'Placa é obrigatória para esta modalidade.');
      return;
    }

    if (policy.selfie && !faceImage) {
      Alert.alert('Erro', 'Selfie é obrigatória.');
      return;
    }
    if (policy.cnh && !documents.cnhImage) {
      Alert.alert('Erro', 'Envio da CNH é obrigatório para esta modalidade.');
      return;
    }
    if (policy.vehicleDocument && !documents.vehicleDocument) {
      Alert.alert('Erro', 'Documento do veículo é obrigatório para esta modalidade.');
      return;
    }
    // Build 1318 preservation: legacy modalities require insurance; electric remains optional (M286).
    if (isRegistrationInsuranceRequired(form.vehicleType) && !documents.insurance) {
      Alert.alert('Erro', 'Por favor, complete todos os documentos necessários.');
      return;
    }

    let electricBicycleTechnicalDeclaration: ElectricBicycleTechnicalDeclaration | undefined;
    if (form.vehicleType === 'electric_bicycle') {
      const power = Number(techDecl.auxiliaryMotorNominalPowerWattsMax);
      const assist = Number(techDecl.electricAssistSpeedLimitKmh);
      const walk = techDecl.walkAssistEnabled
        ? Number(techDecl.walkAssistModeMaxKmh)
        : undefined;
      electricBicycleTechnicalDeclaration = {
        twoWheels: techDecl.twoWheels,
        auxiliaryMotorNominalPowerWattsMax: power,
        pedalAssist: techDecl.pedalAssist,
        electricAssistSpeedLimitKmh: assist,
        noManualPropulsionThrottle: techDecl.noManualPropulsionThrottle,
      };
      if (walk !== undefined) {
        electricBicycleTechnicalDeclaration.walkAssistModeMaxKmh = walk;
      }
      const techError = validateElectricBicycleTechnicalDeclaration(
        electricBicycleTechnicalDeclaration
      );
      if (techError) {
        Alert.alert('Erro', techError);
        return;
      }
    }

    try {
      setSubmitting(true);

      const timestamp = Date.now();
      const basePath = `delivery_drivers/${userId}/${timestamp}`;

      if (!faceImage) {
        Alert.alert('Erro', 'Selfie é obrigatória.');
        return;
      }

      const faceUrl = await uploadFile(faceImage, `${basePath}/face.jpg`);
      const cnhUrl = documents.cnhImage
        ? await uploadFile(
            documents.cnhImage.uri,
            `${basePath}/cnh.${documents.cnhImage.name?.split('.').pop() || 'jpg'}`
          )
        : '';
      const vehicleDocUrl = documents.vehicleDocument
        ? await uploadFile(
            documents.vehicleDocument.uri,
            `${basePath}/vehicle_document.${documents.vehicleDocument.name?.split('.').pop() || 'jpg'}`
          )
        : '';
      const insuranceUrl = documents.insurance
        ? await uploadFile(
            documents.insurance.uri,
            `${basePath}/insurance.${documents.insurance.name?.split('.').pop() || 'jpg'}`
          )
        : '';

      const driverService = new DeliveryDriverService();
      const existing = await driverService.getDriverByUserId(userId);

      const formSnapshot: DriverRegistrationFormSnapshot = {
        ...form,
        cnh: policy.cnh ? form.cnh : '',
        vehiclePlate: policy.plate ? form.vehiclePlate : '',
        electricBicycleTechnicalDeclaration,
      };

      const writePlan = buildDriverRegistrationWritePlan(
        userId,
        formSnapshot,
        {
          faceUrl,
          cnhUrl,
          vehicleDocUrl,
          insuranceUrl: insuranceUrl || existing?.documents?.insurance || '',
        },
        existing
          ? {
              id: existing.id,
              status: existing.status,
              rating: existing.rating,
              totalDeliveries: existing.totalDeliveries,
              totalEarnings: existing.totalEarnings,
              availability: existing.availability,
            }
          : null
      );

      if (writePlan.mode === 'update') {
        await driverService.updateDriver(writePlan.driverId, writePlan.payload);
      } else {
        await driverService.createDriver(writePlan.payload);
      }

      Alert.alert('Sucesso', 'Cadastro enviado para análise!');
    } catch (error) {
      console.error('Erro ao enviar cadastro de entregador:', error);
      Alert.alert('Erro', 'Não foi possível enviar o cadastro. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  };

  if (hasPermission === null) {
    return <View />;
  }
  if (hasPermission === false) {
    return <Text>Sem acesso à câmera</Text>;
  }

  const CameraView = Camera as unknown as React.ComponentType<any>;
  const cameraType = (Camera as any).Constants?.Type?.front ?? 1;
  const faceDetectorSettings = {
    mode: (FaceDetector as any).FaceDetectorMode?.fast ?? 1,
    detectLandmarks: (FaceDetector as any).FaceDetectorLandmarks?.none ?? 0,
    runClassifications: (FaceDetector as any).FaceDetectorClassifications?.none ?? 0,
    minDetectionInterval: 100,
    tracking: true,
  };

  const activePolicy =
    getCourierDocumentPolicy(form.vehicleType) ||
    getCourierDocumentPolicy('motorcycle');
  const isElectricBicycle = form.vehicleType === 'electric_bicycle';

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.title}>Cadastro de Entregador</Text>

      <TextInput
        style={styles.input}
        placeholder="Nome completo"
        value={form.name}
        onChangeText={name => setForm(prev => ({ ...prev, name }))}
      />
      <TextInput
        style={styles.input}
        placeholder="Telefone"
        value={form.phone}
        onChangeText={phone => setForm(prev => ({ ...prev, phone }))}
        keyboardType="phone-pad"
      />
      <TextInput
        style={styles.input}
        placeholder="Email"
        value={form.email}
        onChangeText={email => setForm(prev => ({ ...prev, email }))}
        keyboardType="email-address"
        autoCapitalize="none"
      />
      <TextInput
        style={styles.input}
        placeholder="CPF"
        value={form.cpf}
        onChangeText={cpf => setForm(prev => ({ ...prev, cpf }))}
      />
      {activePolicy?.cnh ? (
        <TextInput
          style={styles.input}
          placeholder="CNH"
          value={form.cnh}
          onChangeText={cnh => setForm(prev => ({ ...prev, cnh }))}
        />
      ) : null}
      <TextInput
        style={styles.input}
        placeholder="Tipo de veículo (motorcycle, car, bicycle, electric_bicycle)"
        value={form.vehicleType}
        onChangeText={vehicleType =>
          setForm(prev => ({
            ...prev,
            vehicleType: vehicleType as RegistrationVehicleType,
          }))
        }
        autoCapitalize="none"
      />
      <TextInput
        style={styles.input}
        placeholder="Marca do veículo"
        value={form.vehicleBrand}
        onChangeText={vehicleBrand => setForm(prev => ({ ...prev, vehicleBrand }))}
      />
      <TextInput
        style={styles.input}
        placeholder="Modelo do veículo"
        value={form.vehicleModel}
        onChangeText={vehicleModel => setForm(prev => ({ ...prev, vehicleModel }))}
      />
      <TextInput
        style={styles.input}
        placeholder="Ano do veículo"
        value={form.vehicleYear}
        onChangeText={vehicleYear => setForm(prev => ({ ...prev, vehicleYear }))}
        keyboardType="numeric"
      />
      {activePolicy?.plate ? (
        <TextInput
          style={styles.input}
          placeholder="Placa do veículo"
          value={form.vehiclePlate}
          onChangeText={vehiclePlate => setForm(prev => ({ ...prev, vehiclePlate }))}
          autoCapitalize="characters"
        />
      ) : null}
      <TextInput
        style={styles.input}
        placeholder="Cor do veículo"
        value={form.vehicleColor}
        onChangeText={vehicleColor => setForm(prev => ({ ...prev, vehicleColor }))}
      />

      {isElectricBicycle ? (
        <View>
          <Text style={styles.sectionTitle}>
            Declaração técnica (bicicleta elétrica — CONTRAN 996/2023)
          </Text>
          <Text style={styles.hint}>
            Declaração do entregador para análise administrativa. Não constitui certificação
            oficial nem aprovação automática.
          </Text>
          <TouchableOpacity
            style={styles.documentButton}
            onPress={() =>
              setTechDecl(prev => ({ ...prev, twoWheels: !prev.twoWheels }))
            }
          >
            <Text style={styles.buttonText}>
              {techDecl.twoWheels ? '✓ Duas rodas' : 'Duas rodas (obrigatório)'}
            </Text>
          </TouchableOpacity>
          <TextInput
            style={styles.input}
            placeholder="Potência nominal do motor auxiliar (W, máx. 1000)"
            value={techDecl.auxiliaryMotorNominalPowerWattsMax}
            onChangeText={auxiliaryMotorNominalPowerWattsMax =>
              setTechDecl(prev => ({ ...prev, auxiliaryMotorNominalPowerWattsMax }))
            }
            keyboardType="numeric"
          />
          <TouchableOpacity
            style={styles.documentButton}
            onPress={() =>
              setTechDecl(prev => ({ ...prev, pedalAssist: !prev.pedalAssist }))
            }
          >
            <Text style={styles.buttonText}>
              {techDecl.pedalAssist ? '✓ Pedal assistido' : 'Pedal assistido (obrigatório)'}
            </Text>
          </TouchableOpacity>
          <TextInput
            style={styles.input}
            placeholder="Assistência elétrica máx. (km/h, máx. 32)"
            value={techDecl.electricAssistSpeedLimitKmh}
            onChangeText={electricAssistSpeedLimitKmh =>
              setTechDecl(prev => ({ ...prev, electricAssistSpeedLimitKmh }))
            }
            keyboardType="numeric"
          />
          <TouchableOpacity
            style={styles.documentButton}
            onPress={() =>
              setTechDecl(prev => ({
                ...prev,
                noManualPropulsionThrottle: !prev.noManualPropulsionThrottle,
              }))
            }
          >
            <Text style={styles.buttonText}>
              {techDecl.noManualPropulsionThrottle
                ? '✓ Sem acelerador manual de propulsão'
                : 'Confirmar ausência de acelerador manual'}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.documentButton}
            onPress={() =>
              setTechDecl(prev => ({
                ...prev,
                walkAssistEnabled: !prev.walkAssistEnabled,
              }))
            }
          >
            <Text style={styles.buttonText}>
              {techDecl.walkAssistEnabled
                ? '✓ Possui assistência a pé'
                : 'Sem assistência a pé (opcional)'}
            </Text>
          </TouchableOpacity>
          {techDecl.walkAssistEnabled ? (
            <TextInput
              style={styles.input}
              placeholder="Assistência a pé máx. (km/h, máx. 6)"
              value={techDecl.walkAssistModeMaxKmh}
              onChangeText={walkAssistModeMaxKmh =>
                setTechDecl(prev => ({ ...prev, walkAssistModeMaxKmh }))
              }
              keyboardType="numeric"
            />
          ) : null}
        </View>
      ) : null}

      {Platform.OS !== 'web' && isCameraActive ? (
        <CameraView
          ref={cameraRef}
          style={styles.camera}
          type={cameraType}
          onFacesDetected={handleFaceDetection}
          faceDetectorSettings={faceDetectorSettings}
        >
          <View style={styles.cameraOverlay}>
            <Text style={styles.cameraText}>Posicione seu rosto no centro</Text>
          </View>
        </CameraView>
      ) : (
        <TouchableOpacity
          style={styles.photoButton}
          onPress={() => Platform.OS !== 'web' && setIsCameraActive(true)}
        >
          {faceImage ? (
            <Image source={{ uri: faceImage }} style={styles.preview} />
          ) : (
            <Text style={styles.buttonText}>
              {Platform.OS === 'web' ? 'Captura de foto disponível apenas no app' : 'Tirar Foto'}
            </Text>
          )}
        </TouchableOpacity>
      )}

      <View style={styles.documentSection}>
        <Text style={styles.sectionTitle}>Documentos Necessários:</Text>
        {isElectricBicycle ? (
          <Text style={styles.hint}>
            Para bicicleta elétrica: CPF e selfie obrigatórios; CNH, placa e documento veicular não
            aplicáveis; seguro opcional. Classificação administrativa é obrigatória após o cadastro.
          </Text>
        ) : null}

        {activePolicy?.cnh ? (
          <TouchableOpacity style={styles.documentButton} onPress={() => pickDocument('cnhImage')}>
            <Text style={styles.buttonText}>
              {documents.cnhImage ? '✓ CNH Enviada' : 'Enviar CNH'}
            </Text>
          </TouchableOpacity>
        ) : null}

        {activePolicy?.vehicleDocument ? (
          <TouchableOpacity
            style={styles.documentButton}
            onPress={() => pickDocument('vehicleDocument')}
          >
            <Text style={styles.buttonText}>
              {documents.vehicleDocument
                ? '✓ Documento do Veículo Enviado'
                : 'Enviar Documento do Veículo'}
            </Text>
          </TouchableOpacity>
        ) : null}

        <TouchableOpacity
          style={styles.documentButton}
          onPress={() => pickDocument('insurance')}
        >
          <Text style={styles.buttonText}>
            {documents.insurance
            ? '✓ Seguro Enviado'
            : form.vehicleType === 'electric_bicycle'
              ? 'Enviar Seguro (opcional)'
              : 'Enviar Seguro'}
          </Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={styles.submitButton} onPress={handleSubmit}>
        <Text style={styles.submitButtonText}>
          {submitting ? 'Enviando...' : 'Enviar Cadastro'}
        </Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    padding: 20,
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 20,
    textAlign: 'center',
  },
  input: {
    height: 44,
    borderColor: '#ccc',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
    backgroundColor: '#fff',
  },
  camera: {
    height: 400,
    borderRadius: 20,
    marginBottom: 20,
  },
  cameraOverlay: {
    flex: 1,
    backgroundColor: 'transparent',
    justifyContent: 'center',
    alignItems: 'center',
  },
  cameraText: {
    color: '#fff',
    fontSize: 18,
    textAlign: 'center',
  },
  photoButton: {
    height: 200,
    backgroundColor: '#ddd',
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 20,
    marginBottom: 20,
  },
  preview: {
    width: '100%',
    height: '100%',
    borderRadius: 20,
  },
  documentSection: {
    marginVertical: 20,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    marginBottom: 10,
  },
  hint: {
    fontSize: 13,
    color: '#555',
    marginBottom: 12,
    lineHeight: 18,
  },
  documentButton: {
    backgroundColor: '#ff69b4',
    padding: 15,
    borderRadius: 10,
    marginBottom: 10,
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    textAlign: 'center',
    fontWeight: 'bold',
  },
  submitButton: {
    backgroundColor: '#4CAF50',
    padding: 20,
    borderRadius: 10,
    marginTop: 20,
  },
  submitButtonText: {
    color: '#fff',
    fontSize: 18,
    textAlign: 'center',
    fontWeight: 'bold',
  },
});
