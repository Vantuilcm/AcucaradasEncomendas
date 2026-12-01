/**
 * M299 — Embedded admin panel for initial electric operational authorization.
 * Distinct from M290 classification. Hosted by AdminDashboardScreen; isAdmin only.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Button, Divider, Text } from 'react-native-paper';
import type { ElectricBicycleTechnicalDeclaration } from '../../types/DeliveryDriver';
import {
  EligibleElectricDriver,
  VehicleIdentity,
  canonicalizeVehicleIdentity,
} from '../../services/AdminElectricBicycleClassificationService';
import {
  AdminElectricOperationalAuthorizationService,
  OpsAuthReviewSession,
  adminElectricOperationalAuthorizationService,
  createOpsAuthDecisionId,
  isEligibleForInitialOperationalAuth,
  shouldInvalidateOpsAuthSession,
} from '../../services/AdminElectricOperationalAuthorizationService';

type Props = {
  isAdmin: boolean;
  authUserId: string | null;
  service?: AdminElectricOperationalAuthorizationService;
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

export function AdminElectricOperationalAuthorizationPanel({
  isAdmin,
  authUserId,
  service = adminElectricOperationalAuthorizationService,
}: Props) {
  const [open, setOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [drivers, setDrivers] = useState<EligibleElectricDriver[]>([]);
  const [selected, setSelected] = useState<EligibleElectricDriver | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [reviewSession, setReviewSession] = useState<OpsAuthReviewSession | null>(null);
  const [activeDecisionId, setActiveDecisionId] = useState<string | null>(null);
  const mountedAuthRef = useRef<string | null>(authUserId);
  const decisionLockRef = useRef(false);

  useEffect(() => {
    mountedAuthRef.current = authUserId;
  }, [authUserId]);

  const invalidateLocalReview = useCallback(async () => {
    setReviewSession(null);
    setActiveDecisionId(null);
  }, []);

  useEffect(() => {
    if (!authUserId) {
      void invalidateLocalReview();
      setSelected(null);
      setDrivers([]);
    }
  }, [authUserId, invalidateLocalReview]);

  const loadList = useCallback(async () => {
    if (!isAdmin) {
      setListError('Acesso administrativo necessário.');
      setDrivers([]);
      return;
    }
    setLoadingList(true);
    setListError(null);
    try {
      const list = await service.listEligibleDrivers();
      if (mountedAuthRef.current !== authUserId) return;
      setDrivers(list);
    } catch (err: any) {
      if (mountedAuthRef.current !== authUserId) return;
      setListError(err?.message || 'Falha ao listar cadastros.');
      setDrivers([]);
    } finally {
      if (mountedAuthRef.current === authUserId) setLoadingList(false);
    }
  }, [authUserId, isAdmin, service]);

  useEffect(() => {
    if (open && isAdmin && authUserId) {
      void loadList();
    }
  }, [open, isAdmin, authUserId, loadList]);

  const selectDriver = useCallback(
    async (driver: EligibleElectricDriver) => {
      setSelected(driver);
      await invalidateLocalReview();
      if (!isEligibleForInitialOperationalAuth(driver)) {
        Alert.alert('Elegibilidade', 'Cadastro não elegível para autorização operacional.');
        return;
      }
      const classificationDecisionId = driver.electricBicycleClassification?.decisionId;
      if (!classificationDecisionId || !driver.electricBicycleTechnicalDeclaration) {
        Alert.alert('Classificação', 'Classificação aprovada incompleta.');
        return;
      }
      let vehicleIdentity: VehicleIdentity;
      try {
        vehicleIdentity = canonicalizeVehicleIdentity(driver.vehicle);
      } catch {
        Alert.alert('Veículo', 'Identidade veicular inválida.');
        return;
      }
      const session: OpsAuthReviewSession = {
        driverId: driver.id,
        classificationDecisionId,
        vehicleIdentity,
        technicalDeclaration: driver.electricBicycleTechnicalDeclaration,
      };
      setReviewSession(session);
      setActiveDecisionId(createOpsAuthDecisionId(driver.id, classificationDecisionId));
    },
    [invalidateLocalReview]
  );

  const authorize = useCallback(async () => {
    if (decisionLockRef.current || decisionBusy) return;
    if (!selected || !reviewSession || !activeDecisionId) {
      Alert.alert('Sessão', 'Selecione um cadastro elegível.');
      return;
    }
    if (
      shouldInvalidateOpsAuthSession(reviewSession, {
        driverId: selected.id,
        classificationDecisionId: selected.electricBicycleClassification?.decisionId || null,
        vehicleIdentity: selected.vehicle
          ? canonicalizeVehicleIdentity(selected.vehicle)
          : null,
        technicalDeclaration: selected.electricBicycleTechnicalDeclaration || null,
      })
    ) {
      Alert.alert('Sessão', 'Contexto invalidado. Recarregue o cadastro.');
      await invalidateLocalReview();
      return;
    }

    decisionLockRef.current = true;
    setDecisionBusy(true);
    try {
      const result = await service.authorizeInitial({
        driverId: reviewSession.driverId,
        decisionId: activeDecisionId,
        expectedVehicleIdentity: reviewSession.vehicleIdentity,
        expectedTechnicalDeclaration: reviewSession.technicalDeclaration,
        expectedClassificationDecisionId: reviewSession.classificationDecisionId,
      });
      if (mountedAuthRef.current !== authUserId) return;
      Alert.alert(
        'Autorização operacional',
        result.idempotent
          ? 'Decisão já aplicada (idempotente).'
          : `Autorizado. Status: ${result.status || '—'}`
      );
      await invalidateLocalReview();
      setSelected(null);
      await loadList();
    } catch (err: any) {
      if (mountedAuthRef.current !== authUserId) return;
      Alert.alert('Erro', err?.message || 'Falha na autorização operacional.');
    } finally {
      decisionLockRef.current = false;
      if (mountedAuthRef.current === authUserId) setDecisionBusy(false);
    }
  }, [
    activeDecisionId,
    authUserId,
    decisionBusy,
    invalidateLocalReview,
    loadList,
    reviewSession,
    selected,
    service,
  ]);

  if (!isAdmin) return null;

  return (
    <View style={styles.wrap} testID="admin-electric-ops-auth-panel">
      <Button
        mode="outlined"
        onPress={() => setOpen((v) => !v)}
        testID="admin-electric-ops-auth-toggle"
      >
        {open
          ? 'Ocultar autorização operacional (elétrica)'
          : 'Autorização operacional — bicicleta elétrica'}
      </Button>
      {open ? (
        <View style={styles.body}>
          <Text variant="titleSmall">Autorização operacional (inicial)</Text>
          <Text variant="bodySmall">
            Distinta da classificação técnica. Exige classificação aprovada e decisão
            administrativa explícita.
          </Text>
          <Divider style={styles.divider} />
          {loadingList ? <ActivityIndicator testID="admin-ops-auth-loading" /> : null}
          {listError ? (
            <Text style={styles.error} testID="admin-ops-auth-list-error">
              {listError}
            </Text>
          ) : null}
          {drivers.map((d) => (
            <Button
              key={d.id}
              mode={selected?.id === d.id ? 'contained' : 'text'}
              onPress={() => void selectDriver(d)}
              testID={`admin-ops-auth-driver-${d.id}`}
            >
              {d.name || d.id} · {d.status}
            </Button>
          ))}
          {!loadingList && drivers.length === 0 ? (
            <Text variant="bodySmall">Nenhum cadastro elegível.</Text>
          ) : null}
          {selected && reviewSession ? (
            <View style={styles.detail} testID="admin-ops-auth-detail">
              <Text variant="labelLarge">Veículo</Text>
              <Text variant="bodySmall">
                {reviewSession.vehicleIdentity.brand} {reviewSession.vehicleIdentity.model} (
                {reviewSession.vehicleIdentity.year}) · {reviewSession.vehicleIdentity.color}
              </Text>
              <Text variant="labelLarge">Declaração</Text>
              {declarationLines(reviewSession.technicalDeclaration).map((line) => (
                <Text key={line} variant="bodySmall">
                  {line}
                </Text>
              ))}
              <Text variant="bodySmall">
                classificationDecisionId: {reviewSession.classificationDecisionId}
              </Text>
              <Button
                mode="contained"
                onPress={() => void authorize()}
                loading={decisionBusy}
                disabled={decisionBusy || !activeDecisionId}
                testID="admin-ops-auth-authorize"
                style={styles.authorizeBtn}
              >
                Autorizar operação (inicial)
              </Button>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginVertical: 8 },
  body: { marginTop: 8, gap: 6 },
  divider: { marginVertical: 8 },
  error: { color: '#B00020' },
  detail: { marginTop: 8, gap: 4 },
  authorizeBtn: { marginTop: 12 },
});
