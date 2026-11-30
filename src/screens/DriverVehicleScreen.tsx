import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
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
  modalityChangeRequestService,
  refsCompleteForSubmit,
  requiredDocumentKeysForModality,
} from '../services/ModalityChangeRequestService';
import { DeliveryDriver } from '../types/DeliveryDriver';
import { getCourierDocumentPolicy } from '../utils/courierDocumentPolicy';
import { UserUtils } from '../utils/UserUtils';

export type VehicleType = 'motorcycle' | 'car' | 'bicycle';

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
  // Only enabled product modalities enter the request flow (no foot / electric_bicycle).
  return isEnabledRequestModality(selected);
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
  const validation = validateVehicleForm(form);
  if (!validation.ok || !isEnabledRequestModality(validation.payload.vehicle.type)) {
    return null;
  }
  return validation.payload.vehicle as RequestedVehicle;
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
  const [viewer, setViewer] = useState<SecureDocumentReadResult | null>(null);
  const [viewerBusy, setViewerBusy] = useState(false);
  const tempPdfPathRef = useRef<string | null>(null);
  const mountedAuthRef = useRef<string | null>(null);
  const submitLockRef = useRef(false);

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
    } catch {
      setLoadError('Não foi possível carregar os dados do veículo.');
    } finally {
      setLoading(false);
    }
  }, [authUserId, clearViewerResources, driverService, requestService]);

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

  const ensureDraftRequest = async (): Promise<ModalityChangeRequest> => {
    if (!authUserId || !boundDriverId) {
      throw new Error('Sessão inválida.');
    }
    if (!isEnabledRequestModality(form.type.trim())) {
      throw new Error('Selecione motorcycle, car ou bicycle.');
    }
    if (form.type.trim() === 'electric_bicycle') {
      throw new Error('Bicicleta elétrica não está disponível nesta solicitação.');
    }
    const vehicle = formToRequestedVehicle(form);
    if (!vehicle) {
      throw new Error('Preencha todos os dados do veículo solicitado.');
    }
    if (!isEnabledRequestModality(operationalType)) {
      throw new Error('Modalidade operacional aprovada indisponível.');
    }

    if (activeRequest?.status === 'draft') {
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
      });
      await requestService.submitDraft({
        requestId: draft.id,
        previousModality: operationalType as RequestModalityType,
        expectedVersion: draft.requestVersion,
      });
      const refreshed = await requestService.getRequest(draft.id);
      setActiveRequest(refreshed);
      setDraftRefs(refreshed?.requestedDocumentRefs || refs);
      // Restore form type display to approved operational modality (do not claim requested as operational).
      setForm((prev) => ({ ...prev, type: operationalType }));
      Alert.alert('Solicitação enviada', 'Aguardando análise administrativa. Você continua na modalidade aprovada.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Não foi possível enviar a solicitação.';
      Alert.alert('Erro', message);
    } finally {
      setRequestBusy(false);
      submitLockRef.current = false;
    }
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

        <TextInput
          mode="outlined"
          label="Tipo (motorcycle, car, bicycle)"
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
        <TextInput
          mode="outlined"
          label="Placa"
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
        ) : (
          <View style={styles.requestBox} testID="modality-request-panel">
            <Text style={styles.sectionLabel}>MODALIDADE SOLICITADA: {form.type.trim()}</Text>
            <Text style={styles.hint}>
              Documentos exigidos pela política atual
              {insuranceOptional ? ' (seguro opcional)' : ''}. Upload ocorre somente após criar o
              rascunho da solicitação.
            </Text>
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
