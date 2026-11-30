/**
 * M290 — Embedded admin electric_bicycle classification panel (no Navigation route).
 * Hosted by AdminDashboardScreen; visible only when isAdmin.
 * Selfie: secureInitialRegistrationDocumentRead only. Decide: decideElectricBicycleClassification only.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Divider, Text, TextInput } from 'react-native-paper';
import type { ElectricBicycleTechnicalDeclaration } from '../../types/DeliveryDriver';
import {
  AdminElectricBicycleClassificationService,
  EligibleElectricDriver,
  ReviewSessionIdentity,
  SecureInitialSelfieReadResult,
  VehicleIdentity,
  adminElectricBicycleClassificationService,
  createDecisionId,
  isAwaitingClassification,
  shouldInvalidateReviewSession,
} from '../../services/AdminElectricBicycleClassificationService';

type Props = {
  isAdmin: boolean;
  authUserId: string | null;
  service?: AdminElectricBicycleClassificationService;
};

function declarationLines(d: ElectricBicycleTechnicalDeclaration): string[] {
  const lines = [
    `twoWheels: ${String(d.twoWheels)}`,
    `auxiliaryMotorNominalPowerWattsMax: ${String(d.auxiliaryMotorNominalPowerWattsMax)}`,
    `pedalAssist: ${String(d.pedalAssist)}`,
    `electricAssistSpeedLimitKmh: ${String(d.electricAssistSpeedLimitKmh)}`,
    `noManualPropulsionThrottle: ${String(d.noManualPropulsionThrottle)}`,
  ];
  if ('walkAssistModeMaxKmh' in d && d.walkAssistModeMaxKmh !== undefined) {
    lines.push(`walkAssistModeMaxKmh: ${String(d.walkAssistModeMaxKmh)}`);
  }
  return lines;
}

function classificationLabel(driver: EligibleElectricDriver): string {
  const c = driver.electricBicycleClassification;
  if (!c || typeof c.decision !== 'string') return 'AGUARDANDO CLASSIFICAÇÃO';
  if (c.decision === 'approved') return 'CLASSIFICAÇÃO APROVADA';
  if (c.decision === 'rejected') return 'CLASSIFICAÇÃO REJEITADA';
  return String(c.decision);
}

export function AdminElectricBicycleClassificationPanel({
  isAdmin,
  authUserId,
  service = adminElectricBicycleClassificationService,
}: Props) {
  const [open, setOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [drivers, setDrivers] = useState<EligibleElectricDriver[]>([]);
  const [selected, setSelected] = useState<EligibleElectricDriver | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [viewer, setViewer] = useState<SecureInitialSelfieReadResult | null>(null);
  const [viewerBusy, setViewerBusy] = useState(false);
  const [reviewSession, setReviewSession] = useState<ReviewSessionIdentity | null>(null);
  const [activeDecisionId, setActiveDecisionId] = useState<string | null>(null);
  const mountedAuthRef = useRef<string | null>(authUserId);
  const decisionLockRef = useRef(false);
  const readGenerationRef = useRef(0);
  const selectedDriverIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedAuthRef.current = authUserId;
  }, [authUserId]);

  useEffect(() => {
    selectedDriverIdRef.current = selected?.id || null;
  }, [selected?.id]);

  const clearViewerResources = useCallback(() => {
    setViewer(null);
  }, []);

  const invalidateLocalReview = useCallback(async () => {
    setReviewSession(null);
    setActiveDecisionId(null);
    setRejectionReason('');
    clearViewerResources();
  }, [clearViewerResources]);

  useEffect(() => {
    if (!authUserId) {
      void invalidateLocalReview();
      setSelected(null);
      setDrivers([]);
    }
  }, [authUserId, invalidateLocalReview]);

  const loadList = useCallback(async () => {
    if (!isAdmin) {
      setListError('Autoridade administrativa indisponível.');
      setDrivers([]);
      return;
    }
    setLoadingList(true);
    setListError(null);
    try {
      const list = await service.listEligibleDrivers();
      setDrivers(list);
    } catch {
      setListError('Não foi possível carregar cadastros elétricos.');
      setDrivers([]);
    } finally {
      setLoadingList(false);
    }
  }, [isAdmin, service]);

  const openPanel = useCallback(async () => {
    setOpen(true);
    await loadList();
  }, [loadList]);

  const closePanel = useCallback(async () => {
    setOpen(false);
    setSelected(null);
    await invalidateLocalReview();
  }, [invalidateLocalReview]);

  const selectDriver = useCallback(
    async (driverId: string) => {
      if (!isAdmin || !authUserId) return;
      setDetailBusy(true);
      try {
        await invalidateLocalReview();
        const fresh = await service.getDriver(driverId);
        if (!fresh || fresh.vehicle.type !== 'electric_bicycle') {
          Alert.alert('Cadastro', 'Cadastro elétrico não encontrado.');
          return;
        }
        if (!fresh.electricBicycleTechnicalDeclaration) {
          Alert.alert('Cadastro', 'Declaração técnica ausente.');
          return;
        }
        const vehicleIdentity: VehicleIdentity = {
          type: fresh.vehicle.type,
          brand: fresh.vehicle.brand,
          model: fresh.vehicle.model,
          year: fresh.vehicle.year,
          color: fresh.vehicle.color,
        };
        const analyzedVersion = 1;
        setSelected(fresh);
        setReviewSession({
          driverId: fresh.id,
          analyzedVersion,
          vehicleIdentity,
          technicalDeclaration: fresh.electricBicycleTechnicalDeclaration,
          reviewedSelfieEvidence: null,
          selfieContentType: null,
          selfieLoaded: false,
        });
        setActiveDecisionId(createDecisionId(fresh.id, analyzedVersion));
      } catch {
        Alert.alert('Erro', 'Não foi possível abrir o cadastro.');
      } finally {
        setDetailBusy(false);
      }
    },
    [authUserId, isAdmin, invalidateLocalReview, service]
  );

  const handleViewSelfie = async () => {
    if (!selected || !reviewSession || !authUserId) return;
    if (
      shouldInvalidateReviewSession(reviewSession, {
        driverId: selected.id,
        analyzedVersion: reviewSession.analyzedVersion,
        vehicleIdentity: {
          type: selected.vehicle.type,
          brand: selected.vehicle.brand,
          model: selected.vehicle.model,
          year: selected.vehicle.year,
          color: selected.vehicle.color,
        },
        technicalDeclaration: selected.electricBicycleTechnicalDeclaration || null,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'Os dados do cadastro mudaram. Reabra a análise.');
      return;
    }
    const gen = ++readGenerationRef.current;
    const expectedDriverId = selected.id;
    setViewerBusy(true);
    try {
      clearViewerResources();
      const data = await service.readSecureSelfie(expectedDriverId);
      if (authUserId !== mountedAuthRef.current || gen !== readGenerationRef.current) {
        return;
      }
      if (selectedDriverIdRef.current !== expectedDriverId || data.driverId !== expectedDriverId) {
        // Stale response for another registration — discard.
        return;
      }
      setViewer(data);
      setReviewSession((prev) =>
        prev && prev.driverId === expectedDriverId
          ? {
              ...prev,
              reviewedSelfieEvidence: {
                storagePath: data.storagePath,
                contentGeneration: data.contentGeneration,
              },
              selfieContentType: data.contentType,
              selfieLoaded: true,
            }
          : prev
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha na leitura segura.';
      Alert.alert('Selfie indisponível', message);
      setReviewSession((prev) =>
        prev
          ? {
              ...prev,
              reviewedSelfieEvidence: null,
              selfieContentType: null,
              selfieLoaded: false,
            }
          : prev
      );
      clearViewerResources();
    } finally {
      setViewerBusy(false);
    }
  };

  const refreshSelectedAuthoritative = async (driverId: string) => {
    const fresh = await service.getDriver(driverId);
    if (fresh) setSelected(fresh);
    return fresh;
  };

  const runDecision = async (decision: 'approve' | 'reject') => {
    if (!selected || !reviewSession || !authUserId) return;
    if (decisionLockRef.current || decisionBusy) return;
    if (!isAwaitingClassification(selected)) {
      Alert.alert('Classificação', 'Este cadastro já possui decisão autoritativa.');
      return;
    }
    if (
      shouldInvalidateReviewSession(reviewSession, {
        driverId: selected.id,
        analyzedVersion: reviewSession.analyzedVersion,
        vehicleIdentity: {
          type: selected.vehicle.type,
          brand: selected.vehicle.brand,
          model: selected.vehicle.model,
          year: selected.vehicle.year,
          color: selected.vehicle.color,
        },
        technicalDeclaration: selected.electricBicycleTechnicalDeclaration || null,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'Os dados mudaram. Realize nova revisão.');
      return;
    }

    if (decision === 'approve') {
      if (!reviewSession.selfieLoaded || !reviewSession.reviewedSelfieEvidence || !viewer) {
        Alert.alert('Selfie', 'Carregue e revise a selfie antes de aprovar.');
        return;
      }
    }
    if (decision === 'reject') {
      const reason = rejectionReason.trim();
      if (!reason) {
        Alert.alert('Rejeição', 'Informe o motivo da rejeição.');
        return;
      }
    }

    const decisionId = activeDecisionId || createDecisionId(selected.id, reviewSession.analyzedVersion);
    const confirmTitle =
      decision === 'approve'
        ? 'Aprovar classificação da bicicleta elétrica'
        : 'Rejeitar classificação da bicicleta elétrica';
    const confirmBody =
      decision === 'approve'
        ? 'A aprovação da classificação não ativa o entregador nem autoriza a aceitação de pedidos.'
        : 'Confirmar rejeição administrativa da classificação? O status operacional não será alterado.';

    Alert.alert(confirmTitle, confirmBody, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: decision === 'approve' ? 'Aprovar' : 'Rejeitar',
        style: decision === 'reject' ? 'destructive' : 'default',
        onPress: async () => {
          if (decisionLockRef.current) return;
          decisionLockRef.current = true;
          setDecisionBusy(true);
          try {
            const result = await service.decide({
              decision,
              driverId: selected.id,
              decisionId,
              technicalDeclaration: reviewSession.technicalDeclaration,
              expectedVehicleIdentity: reviewSession.vehicleIdentity,
              expectedAnalyzedVersion: reviewSession.analyzedVersion,
              reviewedSelfieEvidence:
                decision === 'approve' ? reviewSession.reviewedSelfieEvidence || undefined : undefined,
              rejectionReason: decision === 'reject' ? rejectionReason : undefined,
            });
            const readback = await refreshSelectedAuthoritative(selected.id);
            if (!readback?.electricBicycleClassification) {
              Alert.alert('Atenção', 'Decisão enviada, mas releitura autoritativa incompleta.');
            } else {
              Alert.alert(
                'Concluído',
                result.idempotent
                  ? `Decisão já registrada (${result.decision}).`
                  : `Classificação ${result.decision}.`
              );
            }
            await invalidateLocalReview();
            await loadList();
          } catch (err) {
            const code = (err as any)?.code || '';
            const message = err instanceof Error ? err.message : 'Falha na decisão.';
            const stale =
              /Stale|mismatched|evidence changed|versão|generation|path|identidade/i.test(message) ||
              code === 'failed-precondition';
            if (stale) {
              await invalidateLocalReview();
              Alert.alert(
                'Revisão inválida',
                'Evidência, identidade ou versão divergente. Recarregue e revise novamente.'
              );
              try {
                await refreshSelectedAuthoritative(selected.id);
              } catch {
                /* ignore */
              }
            } else if (/deadline|unavailable|network|timeout/i.test(message) || code === 'deadline-exceeded') {
              Alert.alert(
                'Resposta ambígua',
                'Não foi possível confirmar o resultado. Consultando estado autoritativo…'
              );
              try {
                const reconciled = await service.reconcileAfterAmbiguousDecision(selected.id);
                if (reconciled?.electricBicycleClassification?.decisionId === decisionId) {
                  setSelected(reconciled);
                  Alert.alert('Estado', `Decisão já persistida: ${reconciled.electricBicycleClassification.decision}`);
                  await invalidateLocalReview();
                  await loadList();
                } else {
                  Alert.alert(
                    'Indeterminado',
                    'Não declare sucesso. Tente novamente com o mesmo decisionId após nova confirmação se necessário.'
                  );
                }
              } catch {
                Alert.alert('Indeterminado', 'Falha ao reconciliar. Não declare sucesso.');
              }
            } else {
              Alert.alert('Decisão', message);
            }
          } finally {
            decisionLockRef.current = false;
            setDecisionBusy(false);
          }
        },
      },
    ]);
  };

  if (!isAdmin) return null;

  return (
    <View style={styles.wrap}>
      {!open ? (
        <Button mode="outlined" onPress={openPanel} style={styles.openBtn}>
          Classificação bicicleta elétrica
        </Button>
      ) : (
        <View style={styles.panel}>
          <View style={styles.headerRow}>
            <Text variant="titleMedium">Classificação — bicicleta elétrica</Text>
            <Button compact onPress={closePanel}>
              Fechar
            </Button>
          </View>
          <Text style={styles.hint}>
            Cadastro inicial pendente. Separado da reaprovação de modalidade. Classificação ≠ ativação.
          </Text>
          <Divider style={styles.divider} />

          {loadingList ? <ActivityIndicator /> : null}
          {listError ? <Text style={styles.error}>{listError}</Text> : null}

          {!selected ? (
            <View>
              <Button compact onPress={loadList} disabled={loadingList}>
                Atualizar lista
              </Button>
              {drivers.length === 0 && !loadingList ? (
                <Text style={styles.muted}>Nenhum cadastro elétrico pendente elegível.</Text>
              ) : null}
              {drivers.map((d) => (
                <View key={d.id} style={styles.listItem}>
                  <Text>
                    {d.name || d.id} — {classificationLabel(d)}
                  </Text>
                  <Text style={styles.muted}>
                    {d.vehicle.brand} {d.vehicle.model} ({d.vehicle.year})
                  </Text>
                  <Button
                    compact
                    mode="contained-tonal"
                    onPress={() => selectDriver(d.id)}
                    disabled={detailBusy}
                  >
                    Abrir
                  </Button>
                </View>
              ))}
            </View>
          ) : (
            <View>
              <Button compact onPress={() => { setSelected(null); void invalidateLocalReview(); }}>
                Voltar à lista
              </Button>
              {detailBusy ? <ActivityIndicator /> : null}
              <Text style={styles.section}>Cadastro: {selected.name || selected.id}</Text>
              <Text style={styles.muted}>Estado: {classificationLabel(selected)}</Text>
              <Text style={styles.section}>CPF (admin)</Text>
              <Text>{selected.cpf || '(ausente)'}</Text>
              <Text style={styles.section}>DECLARAÇÃO PELO ENTREGADOR</Text>
              {selected.electricBicycleTechnicalDeclaration ? (
                declarationLines(selected.electricBicycleTechnicalDeclaration).map((line) => (
                  <Text key={line} style={styles.mono}>
                    {line}
                  </Text>
                ))
              ) : (
                <Text style={styles.error}>Declaração ausente</Text>
              )}
              <Text style={styles.section}>Veículo analisado</Text>
              <Text style={styles.mono}>
                {reviewSession
                  ? `${reviewSession.vehicleIdentity.type} / ${reviewSession.vehicleIdentity.brand} / ${reviewSession.vehicleIdentity.model} / ${reviewSession.vehicleIdentity.year} / ${reviewSession.vehicleIdentity.color}`
                  : '—'}
              </Text>
              <Text style={styles.muted}>
                analyzedVersion: {reviewSession?.analyzedVersion ?? '—'}
              </Text>

              {selected.electricBicycleClassification?.decision ? (
                <View style={styles.box}>
                  <Text>Decisão autoritativa: {selected.electricBicycleClassification.decision}</Text>
                  {selected.electricBicycleClassification.reviewedSelfieEvidence ? (
                    <Text style={styles.mono}>
                      evidence gen={selected.electricBicycleClassification.reviewedSelfieEvidence.contentGeneration}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              <Divider style={styles.divider} />
              <Text style={styles.section}>Selfie (M288 — leitura segura)</Text>
              <Button
                mode="outlined"
                onPress={handleViewSelfie}
                disabled={viewerBusy || decisionBusy || !isAwaitingClassification(selected)}
              >
                Carregar selfie segura
              </Button>
              {viewerBusy ? <ActivityIndicator style={{ marginTop: 8 }} /> : null}
              {viewer && viewer.contentType.startsWith('image/') ? (
                <Image
                  source={{ uri: `data:${viewer.contentType};base64,${viewer.contentBase64}` }}
                  style={styles.selfie}
                  resizeMode="contain"
                />
              ) : null}
              {reviewSession?.reviewedSelfieEvidence ? (
                <Text style={styles.mono}>
                  gen={reviewSession.reviewedSelfieEvidence.contentGeneration}
                </Text>
              ) : (
                <Text style={styles.muted}>Nenhuma evidência revisada nesta sessão.</Text>
              )}

              {isAwaitingClassification(selected) ? (
                <View style={styles.actions}>
                  <TextInput
                    label="Motivo da rejeição"
                    value={rejectionReason}
                    onChangeText={setRejectionReason}
                    mode="outlined"
                    dense
                    style={styles.input}
                  />
                  <Button
                    mode="contained"
                    onPress={() => runDecision('approve')}
                    disabled={decisionBusy || viewerBusy}
                    loading={decisionBusy}
                  >
                    Aprovar classificação
                  </Button>
                  <Button
                    mode="outlined"
                    onPress={() => runDecision('reject')}
                    disabled={decisionBusy || viewerBusy}
                  >
                    Rejeitar classificação
                  </Button>
                  <Text style={styles.hint}>
                    A aprovação da classificação não ativa o entregador nem autoriza a aceitação de pedidos.
                  </Text>
                </View>
              ) : null}
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginVertical: 8 },
  openBtn: { alignSelf: 'stretch' },
  panel: {
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#ccc',
    borderRadius: 4,
    backgroundColor: '#fafafa',
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  hint: { fontSize: 12, color: '#555', marginTop: 4 },
  divider: { marginVertical: 8 },
  listItem: { marginBottom: 10 },
  muted: { fontSize: 12, color: '#666' },
  error: { color: '#b00020', marginVertical: 4 },
  section: { marginTop: 8, fontWeight: '600' },
  mono: { fontFamily: 'monospace', fontSize: 12 },
  box: { marginTop: 8, padding: 8, backgroundColor: '#eee' },
  selfie: { width: '100%', height: 220, marginTop: 8, backgroundColor: '#ddd' },
  actions: { marginTop: 12, gap: 8 },
  input: { marginBottom: 8 },
});
