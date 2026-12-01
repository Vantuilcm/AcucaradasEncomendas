import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { ActivityIndicator, Button, Text, TextInput } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import { useAuth } from '../contexts/AuthContext';
import { DeliveryDriverService } from '../services/DeliveryDriverService';
import {
  ModalityChangeRequest,
  RequestModalityType,
  RequestedDocumentRefs,
  RequestedVehicle,
  SecureDocumentReadResult,
  isEnabledRequestModality,
  isRequestableModality,
  modalityChangeRequestService,
  proposalClassificationStatusLabel,
  refsCompleteForSubmit,
  requiredDocumentKeysForModality,
} from '../services/ModalityChangeRequestService';
import type { ElectricBicycleTechnicalDeclaration } from '../types/DeliveryDriver';
import { DeliveryDriver } from '../types/DeliveryDriver';
import { getCourierDocumentPolicy } from '../utils/courierDocumentPolicy';
import { UserUtils } from '../utils/UserUtils';

/** Local M283 gate (same semantics as M286); avoids importing DeliveryDriverRegistration into this screen. */
export function validateRequestElectricDeclaration(
  raw: ElectricBicycleTechnicalDeclaration | null | undefined
): string | null {
  if (!raw || typeof raw !== 'object') {
    return 'Declaração técnica da bicicleta elétrica é obrigatória.';
  }
  for (const key of ['twoWheels', 'pedalAssist', 'noManualPropulsionThrottle'] as const) {
    if (typeof raw[key] !== 'boolean') {
      return `Declaração técnica inválida: ${key}.`;
    }
  }
  if (
    typeof raw.auxiliaryMotorNominalPowerWattsMax !== 'number' ||
    !Number.isFinite(raw.auxiliaryMotorNominalPowerWattsMax)
  ) {
    return 'Potência nominal do motor auxiliar inválida.';
  }
  if (
    typeof raw.electricAssistSpeedLimitKmh !== 'number' ||
    !Number.isFinite(raw.electricAssistSpeedLimitKmh)
  ) {
    return 'Velocidade máxima de assistência elétrica inválida.';
  }
  if ('walkAssistModeMaxKmh' in raw && raw.walkAssistModeMaxKmh !== undefined) {
    if (typeof raw.walkAssistModeMaxKmh !== 'number' || !Number.isFinite(raw.walkAssistModeMaxKmh)) {
      return 'Limite de assistência a pé inválido.';
    }
  }
  if (raw.twoWheels !== true) return 'A bicicleta elétrica deve ter duas rodas.';
  if (raw.pedalAssist !== true) return 'Pedal assistido é obrigatório.';
  if (raw.noManualPropulsionThrottle !== true) {
    return 'Acelerador manual de propulsão não é permitido nesta modalidade.';
  }
  if (
    raw.auxiliaryMotorNominalPowerWattsMax < 0 ||
    raw.auxiliaryMotorNominalPowerWattsMax > 1000
  ) {
    return 'Potência nominal deve ser no máximo 1000 W.';
  }
  if (raw.electricAssistSpeedLimitKmh < 0 || raw.electricAssistSpeedLimitKmh > 32) {
    return 'Assistência elétrica deve ser no máximo 32 km/h.';
  }
  if (
    raw.walkAssistModeMaxKmh !== undefined &&
    (raw.walkAssistModeMaxKmh < 0 || raw.walkAssistModeMaxKmh > 6)
  ) {
    return 'Assistência a pé deve ser no máximo 6 km/h.';
  }
  return null;
}

function cloneRequestElectricDeclaration(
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

export type VehicleType = 'motorcycle' | 'car' | 'bicycle';
export type RequestableVehicleType = VehicleType | 'electric_bicycle';

export type VehicleFormState = {
  type: string;
  brand: string;
  model: string;
  year: string;
  plate: string;
  color: string;
};

export type VehicleOnlyPayload = {
  vehicle: {
    type: VehicleType;
    brand: string;
    model: string;
    year: number;
    plate: string;
    color: string;
  };
};

const VEHICLE_TYPES: VehicleType[] = ['motorcycle', 'car', 'bicycle'];

export const emptyTechDeclarationForm = (): {
  twoWheels: boolean;
  auxiliaryMotorNominalPowerWattsMax: string;
  pedalAssist: boolean;
  electricAssistSpeedLimitKmh: string;
  noManualPropulsionThrottle: boolean;
  walkAssistModeMaxKmh: string;
} => ({
  twoWheels: false,
  auxiliaryMotorNominalPowerWattsMax: '',
  pedalAssist: false,
  electricAssistSpeedLimitKmh: '',
  noManualPropulsionThrottle: false,
  walkAssistModeMaxKmh: '',
});

export const emptyVehicleForm = (): VehicleFormState => ({
  type: '',
  brand: '',
  model: '',
  year: '',
  plate: '',
  color: '',
});

export const formFromDriverVehicle = (
  vehicle: DeliveryDriver['vehicle'] | undefined | null
): VehicleFormState | null => {
  if (!vehicle) {
    return null;
  }
  return {
    type: String(vehicle.type ?? ''),
    brand: String(vehicle.brand ?? ''),
    model: String(vehicle.model ?? ''),
    year: vehicle.year != null ? String(vehicle.year) : '',
    plate: String(vehicle.plate ?? ''),
    color: String(vehicle.color ?? ''),
  };
};

export const validateVehicleForm = (
  form: VehicleFormState
): { ok: true; payload: VehicleOnlyPayload } | { ok: false; message: string } => {
  const type = form.type.trim() as VehicleType;
  const brand = form.brand.trim();
  const model = form.model.trim();
  const yearRaw = form.year.trim();
  const plate = form.plate.trim();
  const color = form.color.trim();

  if (!type || !brand || !model || !yearRaw || !plate || !color) {
    return { ok: false, message: 'Preencha todos os seis campos do veículo.' };
  }

  if (!VEHICLE_TYPES.includes(type)) {
    return {
      ok: false,
      message: 'Tipo de veículo inválido. Use motorcycle, car ou bicycle.',
    };
  }

  const year = Number(yearRaw);
  if (!Number.isFinite(year) || !Number.isInteger(year) || year < 1900 || year > 2100) {
    return { ok: false, message: 'Informe um ano válido para o veículo.' };
  }

  return {
    ok: true,
    payload: {
      vehicle: { type, brand, model, year, plate, color },
    },
  };
};

/** M298: proposed vehicle for modality_change_requests (includes electric_bicycle; plate optional). */
export function validateRequestedVehicleForm(
  form: VehicleFormState
): { ok: true; vehicle: RequestedVehicle } | { ok: false; message: string } {
  const type = form.type.trim();
  const brand = form.brand.trim();
  const model = form.model.trim();
  const yearRaw = form.year.trim();
  const plate = form.plate.trim();
  const color = form.color.trim();

  if (!isRequestableModality(type)) {
    return {
      ok: false,
      message: 'Tipo de veículo inválido. Use motorcycle, car, bicycle ou electric_bicycle.',
    };
  }
  if (!brand || !model || !yearRaw || !color) {
    return { ok: false, message: 'Preencha marca, modelo, ano e cor do veículo solicitado.' };
  }
  if (type !== 'electric_bicycle' && !plate) {
    return { ok: false, message: 'Informe a placa do veículo solicitado.' };
  }
  const year = Number(yearRaw);
  if (!Number.isFinite(year) || !Number.isInteger(year) || year < 1900 || year > 2100) {
    return { ok: false, message: 'Informe um ano válido para o veículo.' };
  }
  return {
    ok: true,
    vehicle: {
      type,
      brand,
      model,
      year,
      plate: type === 'electric_bicycle' ? plate : plate,
      color,
    },
  };
}

export function parseTechDeclarationForm(raw: {
  twoWheels: boolean;
  auxiliaryMotorNominalPowerWattsMax: string;
  pedalAssist: boolean;
  electricAssistSpeedLimitKmh: string;
  noManualPropulsionThrottle: boolean;
  walkAssistModeMaxKmh: string;
}): { ok: true; declaration: ElectricBicycleTechnicalDeclaration } | { ok: false; message: string } {
  const power = Number(raw.auxiliaryMotorNominalPowerWattsMax.trim());
  const speed = Number(raw.electricAssistSpeedLimitKmh.trim());
  const walkRaw = raw.walkAssistModeMaxKmh.trim();
  const declaration: ElectricBicycleTechnicalDeclaration = {
    twoWheels: raw.twoWheels,
    auxiliaryMotorNominalPowerWattsMax: power,
    pedalAssist: raw.pedalAssist,
    electricAssistSpeedLimitKmh: speed,
    noManualPropulsionThrottle: raw.noManualPropulsionThrottle,
  };
  if (walkRaw !== '') {
    const walk = Number(walkRaw);
    if (!Number.isFinite(walk)) {
      return { ok: false, message: 'Limite de assistência a pé inválido.' };
    }
    declaration.walkAssistModeMaxKmh = walk;
  }
  const err = validateRequestElectricDeclaration(declaration);
  if (err) return { ok: false, message: err };
  return { ok: true, declaration: cloneRequestElectricDeclaration(declaration) };
}

export const assertDriverOwnership = (
  authUserId: string | undefined,
  driver: DeliveryDriver | null | undefined
): { ok: true; driver: DeliveryDriver } | { ok: false; message: string } => {
  if (!authUserId) {
    return { ok: false, message: 'Usuário não autenticado.' };
  }
  if (!driver) {
    return { ok: false, message: 'Cadastro de entregador não encontrado.' };
  }
  if (!driver.id || typeof driver.id !== 'string' || !driver.id.trim()) {
    return { ok: false, message: 'Registro de entregador inválido.' };
  }
  if (driver.userId !== authUserId) {
    return { ok: false, message: 'Registro não pertence ao usuário autenticado.' };
  }
  if (!driver.vehicle) {
    return { ok: false, message: 'Dados do veículo indisponíveis.' };
  }
  return { ok: true, driver };
};

/** Previously approved courier: not initial pending registration (D27). */
export function isPreviouslyApprovedCourierStatus(status: unknown): boolean {
  return status === 'active' || status === 'inactive' || status === 'blocked';
}

export function shouldUseModalityChangeRequest(params: {
  driverStatus: string | null | undefined;
  operationalType: string | null | undefined;
  selectedType: string | null | undefined;
}): boolean {
  if (!isPreviouslyApprovedCourierStatus(params.driverStatus)) {
    return false;
  }
  const selected = (params.selectedType || '').trim();
  const operational = (params.operationalType || '').trim();
  if (!selected || !operational || selected === operational) {
    return false;
  }
  // Requestable modalities enter the proposal flow (includes electric_bicycle; not operational enable).
  return isRequestableModality(selected);
}

type DriverVehicleServicePort = {
  getDriverByUserId: (userId: string) => Promise<DeliveryDriver | null>;
  updateDriver: (driverId: string, updates: VehicleOnlyPayload) => Promise<void>;
};

export type LoadDriverVehicleResult =
  | {
      ok: true;
      authUserId: string;
      driverId: string;
      form: VehicleFormState;
      driverStatus: DeliveryDriver['status'];
      operationalType: string;
    }
  | { ok: false; message: string };

export async function loadDriverVehicleForEdit(
  authUserId: string | undefined,
  service: DriverVehicleServicePort
): Promise<LoadDriverVehicleResult> {
  if (!authUserId) {
    return { ok: false, message: 'Usuário não autenticado.' };
  }

  const driver = await service.getDriverByUserId(authUserId);
  const ownership = assertDriverOwnership(authUserId, driver);
  if (!ownership.ok) {
    return { ok: false, message: ownership.message };
  }

  const form = formFromDriverVehicle(ownership.driver.vehicle);
  if (!form) {
    return { ok: false, message: 'Dados do veículo indisponíveis.' };
  }

  return {
    ok: true,
    authUserId,
    driverId: ownership.driver.id,
    form,
    driverStatus: ownership.driver.status,
    operationalType: String(ownership.driver.vehicle.type ?? ''),
  };
}

export type SaveVehicleOnlyResult =
  | { ok: true }
  | { ok: false; message: string; persistenceFailed?: boolean };

export async function saveVehicleOnlyUpdate(params: {
  authUserId: string | undefined;
  boundUserId: string | null;
  boundDriverId: string | null;
  vehicleReady: boolean;
  form: VehicleFormState;
  service: DriverVehicleServicePort;
  /** When set with non-pending status, blocks vehicle.type change (use request flow). */
  operationalType?: string | null;
  driverStatus?: string | null;
}): Promise<SaveVehicleOnlyResult> {
  const {
    authUserId,
    boundUserId,
    boundDriverId,
    vehicleReady,
    form,
    service,
    operationalType,
    driverStatus,
  } = params;

  if (!authUserId) {
    return { ok: false, message: 'Usuário não autenticado.' };
  }
  if (!vehicleReady || !boundDriverId || !boundUserId) {
    return { ok: false, message: 'Dados do veículo ainda não foram carregados.' };
  }
  if (authUserId !== boundUserId) {
    return { ok: false, message: 'Sessão alterada. Recarregue os dados do veículo.' };
  }

  const validation = validateVehicleForm(form);
  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }

  if (
    shouldUseModalityChangeRequest({
      driverStatus,
      operationalType,
      selectedType: validation.payload.vehicle.type,
    })
  ) {
    return {
      ok: false,
      message:
        'Para alterar a modalidade, use a solicitação de mudança. A modalidade aprovada não é alterada aqui.',
    };
  }

  const fresh = await service.getDriverByUserId(authUserId);
  const ownership = assertDriverOwnership(authUserId, fresh);
  if (!ownership.ok) {
    return { ok: false, message: ownership.message };
  }
  if (ownership.driver.id !== boundDriverId) {
    return { ok: false, message: 'Identidade do registro divergente. Operação abortada.' };
  }

  try {
    await service.updateDriver(ownership.driver.id, validation.payload);
    return { ok: true };
  } catch {
    return {
      ok: false,
      message: 'Não foi possível salvar os dados do veículo. Tente novamente.',
      persistenceFailed: true,
    };
  }
}

function formToRequestedVehicle(form: VehicleFormState): RequestedVehicle | null {
  const validation = validateRequestedVehicleForm(form);
  if (!validation.ok) {
    return null;
  }
  return validation.vehicle;
}

async function writeEphemeralPdfAndOpen(base64: string): Promise<string> {
  const FileSystem = require('expo-file-system');
  const path = `${FileSystem.cacheDirectory}modality_secure_${Date.now()}.pdf`;
  await FileSystem.writeAsStringAsync(path, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  await Linking.openURL(path.startsWith('file://') ? path : `file://${path}`);
  return path;
}

export const DriverVehicleScreen = () => {
  const { user } = useAuth();
  const navigation = useNavigation();
  const driverService = useMemo(() => new DeliveryDriverService(), []);
  const requestService = useMemo(() => modalityChangeRequestService, []);
  const authUserId = UserUtils.getUserId(user) || null;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [requestBusy, setRequestBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [boundUserId, setBoundUserId] = useState<string | null>(null);
  const [boundDriverId, setBoundDriverId] = useState<string | null>(null);
  const [form, setForm] = useState<VehicleFormState>(emptyVehicleForm());
  const [vehicleReady, setVehicleReady] = useState(false);
  const [driverStatus, setDriverStatus] = useState<DeliveryDriver['status'] | null>(null);
  const [operationalType, setOperationalType] = useState<string>('');
  const [activeRequest, setActiveRequest] = useState<ModalityChangeRequest | null>(null);
  const [draftRefs, setDraftRefs] = useState<RequestedDocumentRefs>({});
  const [techDecl, setTechDecl] = useState(emptyTechDeclarationForm());
  const [viewer, setViewer] = useState<SecureDocumentReadResult | null>(null);
  const [viewerBusy, setViewerBusy] = useState(false);
  const tempPdfPathRef = useRef<string | null>(null);
  const mountedAuthRef = useRef<string | null>(null);
  const submitLockRef = useRef(false);
  const cancelLockRef = useRef(false);

  const hydrateTechDecl = useCallback((decl?: ElectricBicycleTechnicalDeclaration) => {
    if (!decl) {
      setTechDecl(emptyTechDeclarationForm());
      return;
    }
    setTechDecl({
      twoWheels: !!decl.twoWheels,
      auxiliaryMotorNominalPowerWattsMax: String(decl.auxiliaryMotorNominalPowerWattsMax ?? ''),
      pedalAssist: !!decl.pedalAssist,
      electricAssistSpeedLimitKmh: String(decl.electricAssistSpeedLimitKmh ?? ''),
      noManualPropulsionThrottle: !!decl.noManualPropulsionThrottle,
      walkAssistModeMaxKmh:
        decl.walkAssistModeMaxKmh !== undefined ? String(decl.walkAssistModeMaxKmh) : '',
    });
  }, []);

  const clearViewerResources = useCallback(async () => {
    setViewer(null);
    const path = tempPdfPathRef.current;
    tempPdfPathRef.current = null;
    if (path) {
      try {
        const FileSystem = require('expo-file-system');
        await FileSystem.deleteAsync(path, { idempotent: true });
      } catch {
        /* best-effort */
      }
    }
  }, []);

  const loadVehicle = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setVehicleReady(false);
    setBoundUserId(null);
    setBoundDriverId(null);
    setForm(emptyVehicleForm());
    setDriverStatus(null);
    setOperationalType('');
    setActiveRequest(null);
    setDraftRefs({});
    setTechDecl(emptyTechDeclarationForm());
    await clearViewerResources();

    try {
      const result = await loadDriverVehicleForEdit(authUserId || undefined, driverService);
      if (!result.ok) {
        setLoadError(result.message);
        return;
      }
      setBoundUserId(result.authUserId);
      setBoundDriverId(result.driverId);
      setForm(result.form);
      setDriverStatus(result.driverStatus);
      setOperationalType(result.operationalType);
      setVehicleReady(true);
      mountedAuthRef.current = result.authUserId;

      const open = await requestService.listOpenRequestsForUser(result.authUserId);
      const preferred =
        open.find((r) => r.status === 'submitted' || r.status === 'in_review') ||
        open.find((r) => r.status === 'draft') ||
        null;
      setActiveRequest(preferred);
      setDraftRefs(preferred?.requestedDocumentRefs || {});
      if (preferred?.requestedModality === 'electric_bicycle') {
        if (preferred.status === 'draft') {
          const rv = preferred.requestedVehicle;
          setForm({
            type: preferred.requestedModality,
            brand: String(rv?.brand ?? ''),
            model: String(rv?.model ?? ''),
            year: rv?.year != null ? String(rv.year) : '',
            plate: String(rv?.plate ?? ''),
            color: String(rv?.color ?? ''),
          });
        }
        hydrateTechDecl(preferred.electricBicycleTechnicalDeclaration);
      }
    } catch {
      setLoadError('Não foi possível carregar os dados do veículo.');
    } finally {
      setLoading(false);
    }
  }, [authUserId, clearViewerResources, driverService, hydrateTechDecl, requestService]);

  useEffect(() => {
    void loadVehicle();
    return () => {
      void clearViewerResources();
    };
  }, [loadVehicle, clearViewerResources]);

  useEffect(() => {
    if (authUserId && mountedAuthRef.current && authUserId !== mountedAuthRef.current) {
      void clearViewerResources();
      void loadVehicle();
    }
  }, [authUserId, clearViewerResources, loadVehicle]);

  const modalityChangeMode = shouldUseModalityChangeRequest({
    driverStatus,
    operationalType,
    selectedType: form.type,
  });
  const requestingElectric = form.type.trim() === 'electric_bicycle';

  const handleSave = async () => {
    setSaving(true);
    try {
      const result = await saveVehicleOnlyUpdate({
        authUserId: authUserId || undefined,
        boundUserId,
        boundDriverId,
        vehicleReady,
        form,
        service: driverService,
        operationalType,
        driverStatus,
      });

      if (!result.ok) {
        Alert.alert('Erro', result.message);
        return;
      }

      Alert.alert('Sucesso', 'Dados do veículo atualizados.', [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } finally {
      setSaving(false);
    }
  };

  const resolveElectricDeclaration = (): ElectricBicycleTechnicalDeclaration | undefined => {
    if (form.type.trim() !== 'electric_bicycle') return undefined;
    const parsed = parseTechDeclarationForm(techDecl);
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    return parsed.declaration;
  };

  const ensureDraftRequest = async (): Promise<ModalityChangeRequest> => {
    if (!authUserId || !boundDriverId) {
      throw new Error('Sessão inválida.');
    }
    if (!isRequestableModality(form.type.trim())) {
      throw new Error('Selecione motorcycle, car, bicycle ou electric_bicycle.');
    }
    const vehicle = formToRequestedVehicle(form);
    if (!vehicle) {
      throw new Error('Preencha todos os dados do veículo solicitado.');
    }
    if (!isEnabledRequestModality(operationalType)) {
      throw new Error('Modalidade operacional aprovada indisponível.');
    }
    const declaration = resolveElectricDeclaration();

    if (activeRequest?.status === 'draft') {
      if (activeRequest.requestedModality !== vehicle.type) {
        throw new Error(
          'Cancele o rascunho atual antes de alterar a modalidade solicitada.'
        );
      }
      return activeRequest;
    }
    if (activeRequest && (activeRequest.status === 'submitted' || activeRequest.status === 'in_review')) {
      throw new Error('Já existe uma solicitação em análise.');
    }

    const created = await requestService.createDraft({
      userId: authUserId,
      driverId: boundDriverId,
      requestedModality: form.type.trim() as RequestModalityType,
      requestedVehicle: vehicle,
      previousModality: operationalType as RequestModalityType,
      electricBicycleTechnicalDeclaration: declaration,
    });
    setActiveRequest(created);
    setDraftRefs({});
    return created;
  };

  const pickAndUpload = async (docKey: 'cnhImage' | 'vehicleDocument' | 'insurance') => {
    if (!authUserId) return;
    setRequestBusy(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permissão', 'Autorize o acesso às imagens para enviar o documento.');
        return;
      }
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 0.85,
      });
      if (picked.canceled || !picked.assets?.[0]?.uri) {
        return;
      }
      const draft = await ensureDraftRequest();
      const vehicle = formToRequestedVehicle(form);
      if (!vehicle) {
        throw new Error('Preencha o veículo solicitado antes do upload.');
      }
      const declaration = resolveElectricDeclaration();
      const entry = await requestService.uploadDraftDocument({
        userId: authUserId,
        requestId: draft.id,
        docKey,
        requestVersion: draft.requestVersion,
        localUri: picked.assets[0].uri,
        contentType: picked.assets[0].mimeType || 'image/jpeg',
      });
      if (authUserId !== mountedAuthRef.current) {
        return;
      }
      const nextRefs = { ...draftRefs, [docKey]: entry };
      await requestService.updateDraftVehicleAndRefs({
        requestId: draft.id,
        requestedModality: vehicle.type,
        requestedVehicle: vehicle,
        requestedDocumentRefs: nextRefs,
        expectedVersion: draft.requestVersion,
        electricBicycleTechnicalDeclaration: declaration,
      });
      const refreshed = await requestService.getRequest(draft.id);
      setActiveRequest(refreshed);
      setDraftRefs(refreshed?.requestedDocumentRefs || nextRefs);
      Alert.alert('Documento', 'Arquivo enviado para a solicitação.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha no upload.';
      Alert.alert('Erro', message);
    } finally {
      setRequestBusy(false);
    }
  };

  const handleSubmitRequest = async () => {
    if (submitLockRef.current || requestBusy) return;
    submitLockRef.current = true;
    setRequestBusy(true);
    try {
      if (!isEnabledRequestModality(operationalType)) {
        throw new Error('Modalidade operacional inválida.');
      }
      const draft = activeRequest?.status === 'draft' ? activeRequest : await ensureDraftRequest();
      const vehicle = formToRequestedVehicle(form);
      if (!vehicle) {
        throw new Error('Preencha o veículo solicitado.');
      }
      const declaration = resolveElectricDeclaration();
      const refs = draft.requestedDocumentRefs || draftRefs;
      const complete = refsCompleteForSubmit(vehicle.type, refs);
      if (!complete.ok) {
        throw new Error(complete.message);
      }
      await requestService.updateDraftVehicleAndRefs({
        requestId: draft.id,
        requestedModality: vehicle.type,
        requestedVehicle: vehicle,
        requestedDocumentRefs: refs,
        expectedVersion: draft.requestVersion,
        electricBicycleTechnicalDeclaration: declaration,
      });
      const afterUpdate = await requestService.getRequest(draft.id);
      if (!afterUpdate || afterUpdate.status !== 'draft') {
        throw new Error('Rascunho indisponível após atualização. Não declare sucesso.');
      }
      await requestService.submitDraft({
        requestId: afterUpdate.id,
        previousModality: operationalType as RequestModalityType,
        expectedVersion: afterUpdate.requestVersion,
      });
      const refreshed = await requestService.getRequest(afterUpdate.id);
      if (!refreshed || refreshed.status !== 'submitted') {
        Alert.alert(
          'Estado indeterminado',
          'Não foi possível confirmar o envio. Recarregue antes de tentar novamente.'
        );
        await loadVehicle();
        return;
      }
      setActiveRequest(refreshed);
      setDraftRefs(refreshed.requestedDocumentRefs || refs);
      // Restore form type display to approved operational modality (do not claim requested as operational).
      setForm((prev) => ({ ...prev, type: operationalType }));
      Alert.alert(
        'Solicitação enviada',
        vehicle.type === 'electric_bicycle'
          ? 'Proposta elétrica enviada para classificação administrativa. A modalidade operacional aprovada permanece inalterada.'
          : 'Aguardando análise administrativa. Você continua na modalidade aprovada.'
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Não foi possível enviar a solicitação.';
      Alert.alert('Erro', message);
    } finally {
      setRequestBusy(false);
      submitLockRef.current = false;
    }
  };

  const handleCancelRequest = async () => {
    if (cancelLockRef.current || requestBusy || !activeRequest) return;
    if (activeRequest.status !== 'draft' && activeRequest.status !== 'submitted') {
      Alert.alert('Cancelamento', 'Esta solicitação não pode ser cancelada.');
      return;
    }
    Alert.alert(
      'Cancelar solicitação',
      'Confirma o cancelamento? A modalidade operacional aprovada não será alterada.',
      [
        { text: 'Não', style: 'cancel' },
        {
          text: 'Cancelar solicitação',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              if (cancelLockRef.current) return;
              cancelLockRef.current = true;
              setRequestBusy(true);
              try {
                await requestService.cancelRequest({
                  requestId: activeRequest.id,
                  expectedVersion: activeRequest.requestVersion,
                });
                const refreshed = await requestService.getRequest(activeRequest.id);
                if (!refreshed || refreshed.status !== 'cancelled') {
                  Alert.alert(
                    'Estado indeterminado',
                    'Não confirme sucesso. Recarregue e verifique o estado autoritativo.'
                  );
                  await loadVehicle();
                  return;
                }
                setActiveRequest(null);
                setDraftRefs({});
                setTechDecl(emptyTechDeclarationForm());
                setForm((prev) => ({ ...prev, type: operationalType }));
                Alert.alert('Cancelada', 'Solicitação cancelada. Modalidade operacional preservada.');
              } catch (err) {
                const message = err instanceof Error ? err.message : 'Falha ao cancelar.';
                Alert.alert('Erro', message);
              } finally {
                setRequestBusy(false);
                cancelLockRef.current = false;
              }
            })();
          },
        },
      ]
    );
  };

  const handleViewSecureDoc = async (docKey: 'cnhImage' | 'vehicleDocument' | 'insurance') => {
    if (!activeRequest) return;
    const version = activeRequest.requestVersion;
    setViewerBusy(true);
    try {
      await clearViewerResources();
      const data = await requestService.readSecureDocument({
        requestId: activeRequest.id,
        docKey,
        analyzedVersion: version,
      });
      if (authUserId !== mountedAuthRef.current) {
        return;
      }
      if (data.contentType === 'application/pdf') {
        const path = await writeEphemeralPdfAndOpen(data.contentBase64);
        tempPdfPathRef.current = path;
        setViewer(data);
      } else if (data.contentType.startsWith('image/')) {
        setViewer(data);
      } else {
        Alert.alert('Formato', 'Tipo de documento não suportado para visualização.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha na leitura segura.';
      Alert.alert('Documento indisponível', message);
    } finally {
      setViewerBusy(false);
    }
  };

  const policy = getCourierDocumentPolicy(
    modalityChangeMode ? form.type.trim() : operationalType
  );
  const insuranceOptional = policy ? !policy.insurance : true;

  if (loading) {
    return (
      <SafeAreaView style={styles.centered}>
        <ActivityIndicator animating testID="driver-vehicle-loading" />
        <Text style={styles.hint}>Carregando veículo…</Text>
      </SafeAreaView>
    );
  }

  if (loadError || !vehicleReady) {
    return (
      <SafeAreaView style={styles.centered}>
        <Text style={styles.errorText} testID="driver-vehicle-load-error">
          {loadError || 'Não foi possível abrir o editor de veículo.'}
        </Text>
        <Button mode="outlined" onPress={() => void loadVehicle()} style={styles.retryBtn}>
          Tentar novamente
        </Button>
        <Button mode="text" onPress={() => navigation.goBack()}>
          Voltar ao perfil
        </Button>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} testID="driver-vehicle-screen">
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Meu Veículo</Text>
        <Text style={styles.subtitle}>
          Modalidade atualmente aprovada: {operationalType || '—'}. A modalidade solicitada não
          altera a operação até a aprovação administrativa.
        </Text>

        <Text style={styles.sectionLabel} testID="approved-modality-label">
          MODALIDADE ATUALMENTE APROVADA: {operationalType || '—'}
        </Text>
        {activeRequest ? (
          <Text style={styles.sectionLabel} testID="request-status-label">
            ESTADO DA SOLICITAÇÃO: {activeRequest.status}
            {activeRequest.requestedModality
              ? ` · solicitada: ${activeRequest.requestedModality}`
              : ''}
          </Text>
        ) : null}
        {activeRequest?.status === 'rejected' && activeRequest.rejectionReason ? (
          <Text style={styles.errorText} testID="rejection-reason">
            Motivo da rejeição: {activeRequest.rejectionReason}
          </Text>
        ) : null}
        {activeRequest?.requestedModality === 'electric_bicycle' ? (
          <Text style={styles.hint} testID="proposal-classification-status">
            {proposalClassificationStatusLabel(activeRequest.electricBicycleProposalClassification)}
          </Text>
        ) : null}

        <TextInput
          mode="outlined"
          label="Tipo (motorcycle, car, bicycle, electric_bicycle)"
          value={form.type}
          onChangeText={(type) => setForm((prev) => ({ ...prev, type }))}
          style={styles.input}
          autoCapitalize="none"
          testID="vehicle-type"
        />
        <TextInput
          mode="outlined"
          label="Marca"
          value={form.brand}
          onChangeText={(brand) => setForm((prev) => ({ ...prev, brand }))}
          style={styles.input}
          testID="vehicle-brand"
        />
        <TextInput
          mode="outlined"
          label="Modelo"
          value={form.model}
          onChangeText={(model) => setForm((prev) => ({ ...prev, model }))}
          style={styles.input}
          testID="vehicle-model"
        />
        <TextInput
          mode="outlined"
          label="Ano"
          value={form.year}
          onChangeText={(year) => setForm((prev) => ({ ...prev, year }))}
          style={styles.input}
          keyboardType="numeric"
          testID="vehicle-year"
        />
        {requestingElectric ? (
          <Text style={styles.hint} testID="electric-plate-optional">
            Placa não é obrigatória para bicicleta elétrica. CPF e selfie cadastrais são reutilizados;
            sem comprovante de residência nesta solicitação.
          </Text>
        ) : null}
        <TextInput
          mode="outlined"
          label={requestingElectric ? 'Placa (opcional)' : 'Placa'}
          value={form.plate}
          onChangeText={(plate) => setForm((prev) => ({ ...prev, plate }))}
          style={styles.input}
          autoCapitalize="characters"
          testID="vehicle-plate"
        />
        <TextInput
          mode="outlined"
          label="Cor"
          value={form.color}
          onChangeText={(color) => setForm((prev) => ({ ...prev, color }))}
          style={styles.input}
          testID="vehicle-color"
        />

        {!modalityChangeMode ? (
          <>
            <Button
              mode="contained"
              onPress={() => void handleSave()}
              loading={saving}
              disabled={saving || requestBusy}
              style={styles.saveBtn}
              testID="vehicle-save"
            >
              Salvar veículo
            </Button>
            {activeRequest &&
            (activeRequest.status === 'submitted' ||
              activeRequest.status === 'in_review' ||
              activeRequest.status === 'draft') ? (
              <View style={styles.requestBox} testID="active-request-tracking">
                <Text style={styles.sectionLabel}>
                  Solicitação em andamento: {activeRequest.requestedModality} · {activeRequest.status}
                </Text>
                {activeRequest.requestedModality === 'electric_bicycle' ? (
                  <Text style={styles.hint} testID="tracking-proposal-classification">
                    {proposalClassificationStatusLabel(
                      activeRequest.electricBicycleProposalClassification
                    )}
                  </Text>
                ) : null}
                <Text style={styles.hint}>
                  A modalidade operacional aprovada permanece {operationalType || '—'}.
                </Text>
                {activeRequest.status === 'draft' || activeRequest.status === 'submitted' ? (
                  <Button
                    mode="outlined"
                    loading={requestBusy}
                    disabled={requestBusy}
                    onPress={() => void handleCancelRequest()}
                    style={styles.requestBtn}
                    testID="cancel-modality-request-tracking"
                  >
                    Cancelar solicitação
                  </Button>
                ) : null}
              </View>
            ) : null}
          </>
        ) : (
          <View style={styles.requestBox} testID="modality-request-panel">
            <Text style={styles.sectionLabel}>MODALIDADE SOLICITADA: {form.type.trim()}</Text>
            <Text style={styles.hint}>
              {requestingElectric
                ? 'Proposta elétrica: declaração técnica obrigatória; CNH/documento veicular não exigidos; seguro opcional. Classificação administrativa ≠ ativação operacional.'
                : `Documentos exigidos pela política atual${insuranceOptional ? ' (seguro opcional)' : ''}. Upload ocorre somente após criar o rascunho da solicitação.`}
            </Text>

            {requestingElectric ? (
              <View testID="electric-tech-declaration">
                <Text style={styles.sectionLabel}>Declaração técnica (CONTRAN 996/2023)</Text>
                <Text style={styles.hint}>
                  Informe os dados reais do veículo. Conformidade não é marcada automaticamente.
                </Text>
                {(
                  [
                    ['twoWheels', 'Duas rodas'],
                    ['pedalAssist', 'Pedal assistido'],
                    ['noManualPropulsionThrottle', 'Sem acelerador de propulsão manual'],
                  ] as const
                ).map(([key, label]) => (
                  <Pressable
                    key={key}
                    style={styles.toggleRow}
                    onPress={() =>
                      setTechDecl((prev) => ({ ...prev, [key]: !prev[key] }))
                    }
                    testID={`tech-toggle-${key}`}
                  >
                    <Text style={styles.hint}>
                      {techDecl[key] ? `✓ ${label}` : label}
                    </Text>
                  </Pressable>
                ))}
                <TextInput
                  mode="outlined"
                  label="Potência nominal do motor auxiliar (W, máx. 1000)"
                  value={techDecl.auxiliaryMotorNominalPowerWattsMax}
                  onChangeText={(auxiliaryMotorNominalPowerWattsMax) =>
                    setTechDecl((prev) => ({ ...prev, auxiliaryMotorNominalPowerWattsMax }))
                  }
                  style={styles.input}
                  keyboardType="numeric"
                  testID="tech-power-watts"
                />
                <TextInput
                  mode="outlined"
                  label="Velocidade máx. assistência (km/h, máx. 32)"
                  value={techDecl.electricAssistSpeedLimitKmh}
                  onChangeText={(electricAssistSpeedLimitKmh) =>
                    setTechDecl((prev) => ({ ...prev, electricAssistSpeedLimitKmh }))
                  }
                  style={styles.input}
                  keyboardType="numeric"
                  testID="tech-assist-speed"
                />
                <TextInput
                  mode="outlined"
                  label="Assistência a pé (km/h, máx. 6, opcional)"
                  value={techDecl.walkAssistModeMaxKmh}
                  onChangeText={(walkAssistModeMaxKmh) =>
                    setTechDecl((prev) => ({ ...prev, walkAssistModeMaxKmh }))
                  }
                  style={styles.input}
                  keyboardType="numeric"
                  testID="tech-walk-assist"
                />
              </View>
            ) : null}

            {requiredDocumentKeysForModality(form.type.trim() as RequestModalityType).map((key) => (
              <Button
                key={key}
                mode="outlined"
                disabled={requestBusy || activeRequest?.status === 'submitted' || activeRequest?.status === 'in_review'}
                onPress={() => void pickAndUpload(key)}
                style={styles.requestBtn}
                testID={`upload-${key}`}
              >
                Enviar {key}
                {draftRefs[key]?.contentGeneration ? ' ✓' : ''}
              </Button>
            ))}
            <Button
              mode="outlined"
              disabled={requestBusy || activeRequest?.status === 'submitted' || activeRequest?.status === 'in_review'}
              onPress={() => void pickAndUpload('insurance')}
              style={styles.requestBtn}
              testID="upload-insurance"
            >
              Enviar seguro (opcional)
              {draftRefs.insurance?.contentGeneration ? ' ✓' : ''}
            </Button>
            <Button
              mode="contained"
              loading={requestBusy}
              disabled={requestBusy || activeRequest?.status === 'submitted' || activeRequest?.status === 'in_review'}
              onPress={() => void handleSubmitRequest()}
              style={styles.saveBtn}
              testID="submit-modality-request"
            >
              Solicitar mudança de modalidade
            </Button>
            {activeRequest &&
            (activeRequest.status === 'draft' || activeRequest.status === 'submitted') ? (
              <Button
                mode="outlined"
                loading={requestBusy}
                disabled={requestBusy}
                onPress={() => void handleCancelRequest()}
                style={styles.requestBtn}
                testID="cancel-modality-request"
              >
                Cancelar solicitação
              </Button>
            ) : null}
          </View>
        )}

        {activeRequest &&
        (activeRequest.status === 'draft' ||
          activeRequest.status === 'submitted' ||
          activeRequest.status === 'in_review' ||
          activeRequest.status === 'approved' ||
          activeRequest.status === 'rejected') ? (
          <View style={styles.requestBox}>
            <Text style={styles.sectionLabel}>Documentos da solicitação</Text>
            {(['cnhImage', 'vehicleDocument', 'insurance'] as const).map((key) => {
              const hasRef = !!(activeRequest.requestedDocumentRefs || draftRefs)[key];
              if (!hasRef) return null;
              return (
                <Button
                  key={`view-${key}`}
                  mode="text"
                  loading={viewerBusy}
                  disabled={viewerBusy}
                  onPress={() => void handleViewSecureDoc(key)}
                  testID={`view-secure-${key}`}
                >
                  Visualizar {key} (leitura segura)
                </Button>
              );
            })}
          </View>
        ) : null}

        {viewer && viewer.contentType.startsWith('image/') ? (
          <View style={styles.viewerBox} testID="secure-image-viewer">
            <Image
              source={{ uri: `data:${viewer.contentType};base64,${viewer.contentBase64}` }}
              style={styles.preview}
              resizeMode="contain"
            />
            <Button mode="text" onPress={() => void clearViewerResources()}>
              Fechar visualização
            </Button>
          </View>
        ) : null}

        <Button
          mode="text"
          onPress={() => {
            void clearViewerResources();
            navigation.goBack();
          }}
          disabled={saving || requestBusy}
        >
          Voltar ao perfil
        </Button>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8f9fa' },
  content: { padding: 20, paddingBottom: 40 },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: '#f8f9fa',
  },
  title: { fontSize: 22, fontWeight: '700', color: '#333', marginBottom: 8 },
  subtitle: { fontSize: 14, color: '#666', marginBottom: 12, lineHeight: 20 },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#333',
    marginBottom: 8,
    marginTop: 4,
  },
  input: { marginBottom: 12, backgroundColor: '#fff' },
  saveBtn: { marginTop: 8, marginBottom: 8, borderRadius: 10 },
  requestBtn: { marginBottom: 8 },
  toggleRow: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    marginBottom: 4,
  },
  requestBox: {
    marginTop: 8,
    marginBottom: 12,
    padding: 12,
    backgroundColor: '#fff',
    borderRadius: 8,
  },
  viewerBox: { marginVertical: 12, alignItems: 'center' },
  preview: { width: '100%', height: 240, backgroundColor: '#eee' },
  hint: { marginTop: 4, marginBottom: 8, color: '#666', fontSize: 13, lineHeight: 18 },
  errorText: { textAlign: 'center', color: '#C62828', marginBottom: 16, fontSize: 15 },
  retryBtn: { marginBottom: 8 },
});

export default DriverVehicleScreen;
