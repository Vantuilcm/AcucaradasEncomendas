/**
 * M277 — Embedded admin modality reapproval panel (no Navigation route).
 * M297 — Electric proposal classification branch (M295 selfie + M296 decide).
 * Hosted by AdminDashboardScreen; visible only when isAdmin.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Image,
  Linking,
  StyleSheet,
  View,
} from 'react-native';
import { ActivityIndicator, Button, Divider, Text, TextInput } from 'react-native-paper';
import type { ElectricBicycleTechnicalDeclaration } from '../../types/DeliveryDriver';
import {
  ModalityChangeRequest,
  SecureDocumentReadResult,
  requiredDocumentKeysForModality,
} from '../../services/ModalityChangeRequestService';
import {
  AdminModalityReapprovalService,
  DocumentPresence,
  ReviewSessionIdentity,
  adminModalityReapprovalService,
  approvalBlockedByMissingRequiredDocs,
  createDecisionId,
  documentPresenceForKey,
  isReviewableRequestStatus,
  shouldInvalidateReviewSession,
} from '../../services/AdminModalityReapprovalService';
import {
  AdminElectricProposalClassificationService,
  ProposalReviewSession,
  SecureProposalSelfieReadResult,
  adminElectricProposalClassificationService,
  assertElectricTechnicalDeclaration,
  canonicalizeProposedVehicleIdentity,
  createProposalDecisionId,
  isElectricProposalRequest,
  proposalClassificationLabel,
  shouldInvalidateProposalReviewSession,
} from '../../services/AdminElectricProposalClassificationService';
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';

type Props = {
  isAdmin: boolean;
  authUserId: string | null;
  service?: AdminModalityReapprovalService;
  proposalService?: AdminElectricProposalClassificationService;
};

async function writeEphemeralPdfAndOpen(base64: string): Promise<string> {
  const FileSystem = require('expo-file-system');
  const path = `${FileSystem.cacheDirectory}admin_modality_secure_${Date.now()}.pdf`;
  await FileSystem.writeAsStringAsync(path, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  await Linking.openURL(path.startsWith('file://') ? path : `file://${path}`);
  return path;
}

function presenceLabel(p: DocumentPresence): string {
  switch (p) {
    case 'required_present':
      return 'obrigatório presente';
    case 'required_absent':
      return 'obrigatório ausente';
    case 'optional_present':
      return 'opcional presente';
    case 'optional_absent':
      return 'opcional ausente';
    case 'unavailable':
      return 'indisponível';
    default:
      return p;
  }
}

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

export function AdminModalityReapprovalPanel({
  isAdmin,
  authUserId,
  service = adminModalityReapprovalService,
  proposalService = adminElectricProposalClassificationService,
}: Props) {
  const [open, setOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [requests, setRequests] = useState<ModalityChangeRequest[]>([]);
  const [selected, setSelected] = useState<ModalityChangeRequest | null>(null);
  const [approvedModality, setApprovedModality] = useState<string | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [viewer, setViewer] = useState<SecureDocumentReadResult | null>(null);
  const [proposalViewer, setProposalViewer] = useState<SecureProposalSelfieReadResult | null>(null);
  const [viewerBusy, setViewerBusy] = useState(false);
  const [reviewSession, setReviewSession] = useState<ReviewSessionIdentity | null>(null);
  const [proposalSession, setProposalSession] = useState<ProposalReviewSession | null>(null);
  const [activeDecisionId, setActiveDecisionId] = useState<string | null>(null);
  const tempPdfPathRef = useRef<string | null>(null);
  const mountedAuthRef = useRef<string | null>(authUserId);
  const decisionLockRef = useRef(false);
  const readGenerationRef = useRef(0);
  const selectedRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedAuthRef.current = authUserId;
  }, [authUserId]);

  useEffect(() => {
    selectedRequestIdRef.current = selected?.id || null;
  }, [selected?.id]);

  const clearViewerResources = useCallback(async () => {
    setViewer(null);
    setProposalViewer(null);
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

  const invalidateLocalReview = useCallback(async () => {
    setReviewSession(null);
    setProposalSession(null);
    setActiveDecisionId(null);
    setRejectionReason('');
    await clearViewerResources();
  }, [clearViewerResources]);

  const loadList = useCallback(async () => {
    if (!isAdmin) {
      setListError('Autoridade administrativa indisponível.');
      setRequests([]);
      return;
    }
    setLoadingList(true);
    setListError(null);
    setRequests([]);
    try {
      const rows = await service.listReviewableRequests();
      if (authUserId !== mountedAuthRef.current) return;
      setRequests(rows);
    } catch {
      if (authUserId !== mountedAuthRef.current) return;
      setListError('Falha ao consultar solicitações. Dados anteriores não serão exibidos.');
      setRequests([]);
    } finally {
      setLoadingList(false);
    }
  }, [authUserId, isAdmin, service]);

  useEffect(() => {
    if (!open) return;
    void loadList();
  }, [open, loadList]);

  useEffect(() => {
    return () => {
      void clearViewerResources();
    };
  }, [clearViewerResources]);

  useEffect(() => {
    if (authUserId !== mountedAuthRef.current) {
      void invalidateLocalReview();
      setSelected(null);
      setApprovedModality(null);
      setRequests([]);
    }
  }, [authUserId, invalidateLocalReview]);

  const selectRequest = async (row: ModalityChangeRequest) => {
    setDetailBusy(true);
    try {
      await invalidateLocalReview();
      const fresh = await service.getRequest(row.id);
      if (authUserId !== mountedAuthRef.current) return;
      if (!fresh || !isReviewableRequestStatus(fresh.status)) {
        Alert.alert('Solicitação', 'Esta solicitação não está mais disponível para análise.');
        setSelected(null);
        await loadList();
        return;
      }
      const operational = await service.getApprovedOperationalModality(fresh.driverId);
      if (authUserId !== mountedAuthRef.current) return;

      if (isElectricProposalRequest(fresh)) {
        let vehicleIdentity;
        let technicalDeclaration: ElectricBicycleTechnicalDeclaration;
        try {
          vehicleIdentity = canonicalizeProposedVehicleIdentity(fresh.requestedVehicle);
          technicalDeclaration = assertElectricTechnicalDeclaration(
            fresh.electricBicycleTechnicalDeclaration
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Declaração ou identidade inválida.';
          Alert.alert('Proposta elétrica', message);
          setSelected(null);
          return;
        }
        setSelected(fresh);
        setApprovedModality(operational);
        setProposalSession({
          requestId: fresh.id,
          analyzedVersion: fresh.requestVersion,
          driverId: fresh.driverId,
          userId: fresh.userId,
          proposedVehicleIdentity: vehicleIdentity,
          technicalDeclaration,
          technicalDeclarationFingerprint: null,
          reviewedEvidence: null,
          selfieLoaded: false,
        });
        setActiveDecisionId(createProposalDecisionId(fresh.id, fresh.requestVersion));
        if (fresh.status === 'submitted') {
          try {
            await service.claimForReview(fresh.id);
            const claimed = await service.getRequest(fresh.id);
            if (claimed && authUserId === mountedAuthRef.current) {
              setSelected(claimed);
            }
          } catch {
            /* claim optional */
          }
        }
        return;
      }

      setSelected(fresh);
      setApprovedModality(operational);
      setReviewSession({
        requestId: fresh.id,
        analyzedVersion: fresh.requestVersion,
        driverId: fresh.driverId,
        userId: fresh.userId,
      });
      setActiveDecisionId(createDecisionId(fresh.id, fresh.requestVersion));
      if (fresh.status === 'submitted') {
        try {
          await service.claimForReview(fresh.id);
          const claimed = await service.getRequest(fresh.id);
          if (claimed && authUserId === mountedAuthRef.current) {
            setSelected(claimed);
          }
        } catch {
          /* claim optional; decide still works on submitted */
        }
      }
    } catch {
      Alert.alert('Erro', 'Não foi possível abrir o detalhe da solicitação.');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleViewDoc = async (docKey: 'cnhImage' | 'vehicleDocument' | 'insurance') => {
    if (!selected || !reviewSession) return;
    if (isElectricProposalRequest(selected)) {
      Alert.alert('Proposta elétrica', 'Documentos de reaprovação convencional não se aplicam.');
      return;
    }
    if (
      shouldInvalidateReviewSession(reviewSession, {
        requestId: selected.id,
        analyzedVersion: selected.requestVersion,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'A versão da solicitação mudou. Reabra a solicitação.');
      return;
    }
    const gen = ++readGenerationRef.current;
    setViewerBusy(true);
    try {
      await clearViewerResources();
      const data = await service.readSecureDocument({
        requestId: selected.id,
        docKey,
        analyzedVersion: reviewSession.analyzedVersion,
      });
      if (authUserId !== mountedAuthRef.current || gen !== readGenerationRef.current) {
        return;
      }
      if (data.requestId !== selected.id || data.requestVersion !== reviewSession.analyzedVersion) {
        await invalidateLocalReview();
        Alert.alert('Análise invalidada', 'Identidade documental divergente da sessão.');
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

  const handleViewProposalSelfie = async () => {
    if (!selected || !proposalSession || !authUserId) return;
    if (!isElectricProposalRequest(selected)) return;
    let nextIdentity;
    let nextDecl: ElectricBicycleTechnicalDeclaration;
    try {
      nextIdentity = canonicalizeProposedVehicleIdentity(selected.requestedVehicle);
      nextDecl = assertElectricTechnicalDeclaration(selected.electricBicycleTechnicalDeclaration);
    } catch (err) {
      await invalidateLocalReview();
      Alert.alert(
        'Análise invalidada',
        err instanceof Error ? err.message : 'Declaração ou identidade inválida.'
      );
      return;
    }
    if (
      shouldInvalidateProposalReviewSession(proposalSession, {
        requestId: selected.id,
        analyzedVersion: selected.requestVersion,
        proposedVehicleIdentity: nextIdentity,
        technicalDeclaration: nextDecl,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'A proposta mudou. Reabra a solicitação.');
      return;
    }
    const gen = ++readGenerationRef.current;
    const expectedRequestId = selected.id;
    setViewerBusy(true);
    try {
      await clearViewerResources();
      const data = await proposalService.readSecureProposalSelfie({
        requestId: expectedRequestId,
        analyzedVersion: proposalSession.analyzedVersion,
      });
      if (authUserId !== mountedAuthRef.current || gen !== readGenerationRef.current) {
        return;
      }
      if (selectedRequestIdRef.current !== expectedRequestId || data.requestId !== expectedRequestId) {
        return;
      }
      if (data.requestVersion !== proposalSession.analyzedVersion) {
        await invalidateLocalReview();
        Alert.alert('Análise invalidada', 'Versão divergente na leitura da selfie.');
        return;
      }
      setProposalViewer(data);
      setProposalSession((prev) =>
        prev && prev.requestId === expectedRequestId
          ? {
              ...prev,
              technicalDeclarationFingerprint: data.technicalDeclarationFingerprint,
              reviewedEvidence: {
                docKey: data.docKey,
                bucket: data.bucket,
                storagePath: data.storagePath,
                contentGeneration: data.contentGeneration,
              },
              selfieLoaded: true,
            }
          : prev
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Falha na leitura segura.';
      Alert.alert('Selfie indisponível', message);
      setProposalSession((prev) =>
        prev
          ? {
              ...prev,
              reviewedEvidence: null,
              selfieLoaded: false,
              technicalDeclarationFingerprint: null,
            }
          : prev
      );
      await clearViewerResources();
    } finally {
      setViewerBusy(false);
    }
  };

  const runOperationalDecision = async (decision: 'approve' | 'reject') => {
    if (decisionLockRef.current || decisionBusy || !selected || !reviewSession) return;
    if (isElectricProposalRequest(selected)) {
      Alert.alert(
        'Proposta elétrica',
        'Use a classificação administrativa da proposta (M296), não a decisão operacional.'
      );
      return;
    }
    if (!isAdmin) {
      Alert.alert('Sem autoridade', 'Autoridade administrativa indisponível.');
      return;
    }
    if (
      shouldInvalidateReviewSession(reviewSession, {
        requestId: selected.id,
        analyzedVersion: selected.requestVersion,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'Reabra a solicitação antes de decidir.');
      return;
    }

    if (decision === 'approve') {
      const gate = approvalBlockedByMissingRequiredDocs(
        selected.requestedModality,
        selected.requestedDocumentRefs || {}
      );
      if (gate.blocked) {
        Alert.alert('Aprovação bloqueada', gate.message);
        return;
      }
    }

    const reason = rejectionReason.trim();
    if (decision === 'reject' && !reason) {
      Alert.alert('Motivo', 'Informe o motivo da rejeição.');
      return;
    }

    const decisionId = activeDecisionId || createDecisionId(selected.id, reviewSession.analyzedVersion);
    setActiveDecisionId(decisionId);

    const consequence =
      decision === 'approve'
        ? `A modalidade operacional passará a ${selected.requestedModality} somente após confirmação da Function.`
        : `A modalidade operacional permanecerá ${approvedModality || selected.previousModality || 'a aprovada anteriormente'}.`;

    Alert.alert(
      decision === 'approve' ? 'Confirmar aprovação' : 'Confirmar rejeição',
      `Modalidade atual: ${approvedModality || '—'}\nSolicitada: ${selected.requestedModality}\nVersão: ${reviewSession.analyzedVersion}\n\n${consequence}`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Confirmar',
          style: decision === 'reject' ? 'destructive' : 'default',
          onPress: () => {
            void (async () => {
              if (decisionLockRef.current) return;
              decisionLockRef.current = true;
              setDecisionBusy(true);
              try {
                const result = await service.decide({
                  decision,
                  requestId: selected.id,
                  analyzedVersion: reviewSession.analyzedVersion,
                  decisionId,
                  rejectionReason: decision === 'reject' ? reason : undefined,
                });
                if (authUserId !== mountedAuthRef.current) return;
                const reconciled = await service.reconcileAfterAmbiguousDecision(selected.id);
                if (authUserId !== mountedAuthRef.current) return;
                const authoritative = reconciled || null;
                if (!authoritative || (authoritative.status !== 'approved' && authoritative.status !== 'rejected')) {
                  Alert.alert(
                    'Reconciliação necessária',
                    'A resposta da decisão ficou ambígua. O estado autoritativo será recarregado.'
                  );
                  await loadList();
                  setSelected(null);
                  await invalidateLocalReview();
                  return;
                }
                Alert.alert(
                  'Decisão registrada',
                  authoritative.status === 'approved'
                    ? `Aprovada${result.idempotent ? ' (idempotente)' : ''}. Modalidade operacional: ${authoritative.operationalCommit?.committedModality || approvedModality || '—'}.`
                    : `Rejeitada${result.idempotent ? ' (idempotente)' : ''}. Modalidade operacional preservada.`
                );
                setSelected(authoritative);
                setApprovedModality(
                  authoritative.status === 'approved'
                    ? authoritative.operationalCommit?.committedModality ||
                        authoritative.requestedModality
                    : approvedModality
                );
                await invalidateLocalReview();
                await loadList();
              } catch (err) {
                const message = err instanceof Error ? err.message : 'Falha na decisão.';
                try {
                  const reconciled = await service.reconcileAfterAmbiguousDecision(selected.id);
                  if (reconciled && (reconciled.status === 'approved' || reconciled.status === 'rejected')) {
                    Alert.alert(
                      'Estado reconciliado',
                      `A solicitação já está ${reconciled.status}. ${message}`
                    );
                    setSelected(reconciled);
                    await loadList();
                    return;
                  }
                } catch {
                  /* ignore reconcile errors */
                }
                Alert.alert('Erro', message);
              } finally {
                setDecisionBusy(false);
                decisionLockRef.current = false;
              }
            })();
          },
        },
      ]
    );
  };

  const runProposalClassification = async (decision: 'approve' | 'reject') => {
    if (decisionLockRef.current || decisionBusy || !selected || !proposalSession || !authUserId) return;
    if (!isElectricProposalRequest(selected)) return;
    if (!isAdmin) {
      Alert.alert('Sem autoridade', 'Autoridade administrativa indisponível.');
      return;
    }
    if (!isReviewableRequestStatus(selected.status)) {
      Alert.alert('Proposta', 'Esta solicitação não está disponível para classificação.');
      return;
    }

    let nextIdentity;
    let nextDecl: ElectricBicycleTechnicalDeclaration;
    try {
      nextIdentity = canonicalizeProposedVehicleIdentity(selected.requestedVehicle);
      nextDecl = assertElectricTechnicalDeclaration(selected.electricBicycleTechnicalDeclaration);
    } catch (err) {
      await invalidateLocalReview();
      Alert.alert(
        'Análise invalidada',
        err instanceof Error ? err.message : 'Declaração ou identidade inválida.'
      );
      return;
    }

    if (
      shouldInvalidateProposalReviewSession(proposalSession, {
        requestId: selected.id,
        analyzedVersion: selected.requestVersion,
        proposedVehicleIdentity: nextIdentity,
        technicalDeclaration: nextDecl,
      })
    ) {
      await invalidateLocalReview();
      Alert.alert('Análise invalidada', 'A proposta mudou. Reabra antes de classificar.');
      return;
    }

    if (decision === 'approve') {
      if (!proposalSession.selfieLoaded || !proposalSession.reviewedEvidence || !proposalViewer) {
        Alert.alert('Selfie', 'Carregue e revise a selfie cadastral antes de aprovar a classificação.');
        return;
      }
    }
    const reason = rejectionReason.trim();
    if (decision === 'reject' && !reason) {
      Alert.alert('Motivo', 'Informe o motivo da rejeição.');
      return;
    }

    const decisionId =
      activeDecisionId || createProposalDecisionId(selected.id, proposalSession.analyzedVersion);
    setActiveDecisionId(decisionId);

    Alert.alert(
      decision === 'approve' ? 'Aprovar classificação da proposta' : 'Rejeitar classificação da proposta',
      decision === 'approve'
        ? 'A classificação da proposta não altera a modalidade operacional nem ativa o entregador.'
        : 'A rejeição da classificação não cancela automaticamente a solicitação operacional.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: decision === 'approve' ? 'Aprovar classificação' : 'Rejeitar classificação',
          style: decision === 'reject' ? 'destructive' : 'default',
          onPress: () => {
            void (async () => {
              if (decisionLockRef.current) return;
              decisionLockRef.current = true;
              setDecisionBusy(true);
              try {
                const result = await proposalService.decide({
                  decision,
                  requestId: selected.id,
                  decisionId,
                  analyzedRequestVersion: proposalSession.analyzedVersion,
                  expectedProposedVehicleIdentity: proposalSession.proposedVehicleIdentity,
                  expectedTechnicalDeclaration: proposalSession.technicalDeclaration,
                  reviewedDocumentEvidence:
                    decision === 'approve'
                      ? proposalSession.reviewedEvidence || undefined
                      : undefined,
                  rejectionReason: decision === 'reject' ? reason : undefined,
                });
                if (authUserId !== mountedAuthRef.current) return;
                const reconciled = await proposalService.reconcileAfterAmbiguousDecision(selected.id);
                if (authUserId !== mountedAuthRef.current) return;
                const expectedDecision = decision === 'approve' ? 'approved' : 'rejected';
                if (
                  !reconciled ||
                  !proposalService.assertClassificationReadbackMatch({
                    request: reconciled,
                    expectedDecision,
                    expectedDecisionId: decisionId,
                    expectedVersion: proposalSession.analyzedVersion,
                  })
                ) {
                  Alert.alert(
                    'Reconciliação necessária',
                    'Resposta ambígua ou readback divergente. Estado autoritativo será recarregado; não declare sucesso.'
                  );
                  await loadList();
                  setSelected(null);
                  await invalidateLocalReview();
                  return;
                }
                Alert.alert(
                  'Classificação registrada',
                  `Proposta ${result.decision}${result.idempotent ? ' (idempotente)' : ''}. Status operacional da solicitação: ${reconciled.status}. Modalidade atual: ${approvedModality || reconciled.previousModality || '—'}.`
                );
                setSelected(reconciled);
                await invalidateLocalReview();
                await loadList();
              } catch (err) {
                const code = (err as { code?: string })?.code || '';
                const message = err instanceof Error ? err.message : 'Falha na classificação.';
                const stale =
                  /Stale|mismatched|evidence changed|versão|generation|path|identidade|fingerprint/i.test(
                    message
                  ) || code === 'failed-precondition';
                if (stale) {
                  await invalidateLocalReview();
                  Alert.alert(
                    'Revisão inválida',
                    'Evidência, identidade ou versão divergente. Recarregue e revise novamente.'
                  );
                  try {
                    const fresh = await proposalService.getRequest(selected.id);
                    if (fresh) setSelected(fresh);
                  } catch {
                    /* ignore */
                  }
                } else if (
                  /deadline|unavailable|network|timeout/i.test(message) ||
                  code === 'deadline-exceeded'
                ) {
                  Alert.alert(
                    'Resposta ambígua',
                    'Não foi possível confirmar o resultado. Consultando estado autoritativo…'
                  );
                  try {
                    const reconciled = await proposalService.reconcileAfterAmbiguousDecision(
                      selected.id
                    );
                    if (
                      reconciled &&
                      proposalService.assertClassificationReadbackMatch({
                        request: reconciled,
                        expectedDecision: decision === 'approve' ? 'approved' : 'rejected',
                        expectedDecisionId: decisionId,
                        expectedVersion: proposalSession.analyzedVersion,
                      })
                    ) {
                      setSelected(reconciled);
                      Alert.alert(
                        'Estado',
                        `Classificação já persistida: ${reconciled.electricBicycleProposalClassification?.decision}`
                      );
                      await invalidateLocalReview();
                      await loadList();
                    } else {
                      Alert.alert(
                        'Indeterminado',
                        'Não declare sucesso. Tente novamente com o mesmo decisionId após confirmação.'
                      );
                    }
                  } catch {
                    Alert.alert('Indeterminado', 'Falha ao reconciliar. Não declare sucesso.');
                  }
                } else {
                  Alert.alert('Erro', message);
                }
              } finally {
                setDecisionBusy(false);
                decisionLockRef.current = false;
              }
            })();
          },
        },
      ]
    );
  };

  if (!isAdmin) {
    return null;
  }

  if (!open) {
    return (
      <View style={styles.entryBox} testID="admin-modality-reapproval-entry">
        <Button mode="contained" onPress={() => setOpen(true)} testID="open-modality-reapproval">
          Reaprovação de modalidade
        </Button>
        <Text style={styles.hint}>
          Análise administrativa de solicitações de mudança de modalidade (Functions M273/M275; propostas elétricas M295/M296).
        </Text>
      </View>
    );
  }

  const refs = selected?.requestedDocumentRefs || {};
  const policy = selected ? getCourierDocumentPolicy(selected.requestedModality) : null;
  const electricSelected = isElectricProposalRequest(selected);
  const proposalClassifyBusy =
    electricSelected &&
    !!selected?.electricBicycleProposalClassification?.decision &&
    (selected.electricBicycleProposalClassification.decision === 'approved' ||
      selected.electricBicycleProposalClassification.decision === 'rejected');

  return (
    <View style={styles.panel} testID="admin-modality-reapproval-panel">
      <Text style={styles.title}>Reaprovação de modalidade</Text>
      <Text style={styles.hint}>
        Distinto da classificação inicial (M290). Decisão operacional via decideModalityChangeRequest; propostas elétricas via classificação M296.
      </Text>
      <Button mode="text" onPress={() => { setOpen(false); void invalidateLocalReview(); setSelected(null); }} disabled={decisionBusy}>
        Fechar painel
      </Button>
      <Button mode="outlined" onPress={() => void loadList()} loading={loadingList} disabled={loadingList || decisionBusy}>
        Atualizar lista
      </Button>

      {loadingList ? (
        <ActivityIndicator animating style={{ marginVertical: 12 }} testID="admin-modality-list-loading" />
      ) : null}
      {listError ? (
        <Text style={styles.error} testID="admin-modality-list-error">{listError}</Text>
      ) : null}
      {!loadingList && !listError && requests.length === 0 ? (
        <Text style={styles.hint} testID="admin-modality-list-empty">Nenhuma solicitação em análise.</Text>
      ) : null}

      {requests.map((row) => (
        <Button
          key={row.id}
          mode={selected?.id === row.id ? 'contained' : 'outlined'}
          style={styles.rowBtn}
          disabled={detailBusy || decisionBusy}
          onPress={() => void selectRequest(row)}
          testID={`admin-modality-row-${row.id}`}
        >
          {row.requestedModality} · {row.status} · v{row.requestVersion}
        </Button>
      ))}

      {selected ? (
        <View style={styles.detail} testID="admin-modality-detail">
          <Divider style={{ marginVertical: 8 }} />
          <Text style={styles.section} testID="admin-approved-modality">
            MODALIDADE ATUALMENTE APROVADA: {approvedModality || selected.previousModality || '—'}
          </Text>
          <Text style={styles.section} testID="admin-requested-modality">
            MODALIDADE SOLICITADA: {selected.requestedModality}
          </Text>
          <Text style={styles.meta}>Estado: {selected.status}</Text>
          <Text style={styles.meta} testID="admin-request-version">Versão submetida: {selected.requestVersion}</Text>
          <Text style={styles.meta}>Entregador (driverId): {selected.driverId}</Text>
          <Text style={styles.meta}>Solicitação: {selected.id}</Text>
          <Text style={styles.meta}>Criada: {selected.createdAt || '—'}</Text>
          {selected.submittedAt ? <Text style={styles.meta}>Enviada: {selected.submittedAt}</Text> : null}
          {selected.rejectionReason ? (
            <Text style={styles.error}>Motivo anterior: {selected.rejectionReason}</Text>
          ) : null}

          {electricSelected ? (
            <>
              <Text style={styles.section} testID="admin-proposal-classification-status">
                CLASSIFICAÇÃO DA PROPOSTA: {proposalClassificationLabel(selected.electricBicycleProposalClassification)}
              </Text>
              <Text style={styles.hint} testID="admin-proposal-no-activation">
                Classificação da proposta ≠ ativação operacional e ≠ mudança de vehicle.type.
              </Text>
              {proposalSession ? (
                <View testID="admin-proposal-declaration">
                  <Text style={styles.section}>Declaração técnica proposta</Text>
                  {declarationLines(proposalSession.technicalDeclaration).map((line) => (
                    <Text key={line} style={styles.meta}>
                      {line}
                    </Text>
                  ))}
                  <Text style={styles.meta}>
                    Veículo proposto: {proposalSession.proposedVehicleIdentity.brand}{' '}
                    {proposalSession.proposedVehicleIdentity.model} (
                    {proposalSession.proposedVehicleIdentity.year}) ·{' '}
                    {proposalSession.proposedVehicleIdentity.color}
                  </Text>
                </View>
              ) : null}

              <Text style={styles.section}>Selfie cadastral (M295)</Text>
              <Text style={styles.hint} testID="admin-proposal-no-residence">
                Sem comprovante de residência; seguro permanece opcional; sem novo upload obrigatório nesta análise.
              </Text>
              <Button
                mode="outlined"
                loading={viewerBusy}
                disabled={viewerBusy || decisionBusy || proposalClassifyBusy}
                onPress={() => void handleViewProposalSelfie()}
                testID="admin-view-proposal-selfie"
              >
                Visualizar selfie (leitura segura)
              </Button>
              {proposalViewer && proposalViewer.contentType.startsWith('image/') ? (
                <View style={styles.viewer} testID="admin-proposal-selfie-viewer">
                  <Image
                    source={{
                      uri: `data:${proposalViewer.contentType};base64,${proposalViewer.contentBase64}`,
                    }}
                    style={styles.preview}
                    resizeMode="contain"
                  />
                  <Button mode="text" onPress={() => void clearViewerResources()}>
                    Fechar visualização
                  </Button>
                </View>
              ) : null}

              {policy ? (
                <Text style={styles.meta} testID="admin-proposal-insurance-optional">
                  Seguro: opcional (não bloqueia classificação)
                </Text>
              ) : null}

              {isReviewableRequestStatus(selected.status) && !proposalClassifyBusy ? (
                <>
                  <TextInput
                    mode="outlined"
                    label="Motivo da rejeição da classificação"
                    value={rejectionReason}
                    onChangeText={setRejectionReason}
                    style={styles.input}
                    testID="admin-proposal-rejection-reason"
                  />
                  <Button
                    mode="contained"
                    loading={decisionBusy}
                    disabled={
                      decisionBusy ||
                      !proposalSession?.selfieLoaded ||
                      !proposalSession?.reviewedEvidence ||
                      !proposalViewer
                    }
                    onPress={() => void runProposalClassification('approve')}
                    style={styles.actionBtn}
                    testID="admin-approve-proposal-classification"
                  >
                    Aprovar classificação da proposta elétrica
                  </Button>
                  <Button
                    mode="outlined"
                    loading={decisionBusy}
                    disabled={decisionBusy}
                    onPress={() => void runProposalClassification('reject')}
                    style={styles.actionBtn}
                    testID="admin-reject-proposal-classification"
                  >
                    Rejeitar classificação da proposta
                  </Button>
                </>
              ) : (
                <Text style={styles.hint} testID="admin-proposal-classification-terminal">
                  {proposalClassifyBusy
                    ? `Classificação terminal: ${selected.electricBicycleProposalClassification?.decision}`
                    : `Solicitação: ${selected.status}`}
                </Text>
              )}
            </>
          ) : (
            <>
              <Text style={styles.section}>Documentação ({policy && !policy.insurance ? 'seguro opcional' : 'política M249'})</Text>
              {(['cnhImage', 'vehicleDocument', 'insurance'] as const).map((key) => {
                const presence = documentPresenceForKey(selected.requestedModality, refs, key);
                const requiredKeys = requiredDocumentKeysForModality(selected.requestedModality);
                if (key !== 'insurance' && !requiredKeys.includes(key) && presence === 'optional_absent') {
                  return null;
                }
                return (
                  <View key={key} style={styles.docRow}>
                    <Text style={styles.meta}>
                      {key}: {presenceLabel(presence)}
                      {refs[key]?.contentGeneration ? ` · gen ${refs[key]?.contentGeneration}` : ''}
                    </Text>
                    {refs[key] ? (
                      <Button
                        mode="text"
                        compact
                        loading={viewerBusy}
                        disabled={viewerBusy || decisionBusy}
                        onPress={() => void handleViewDoc(key)}
                        testID={`admin-view-secure-${key}`}
                      >
                        Visualizar (leitura segura)
                      </Button>
                    ) : null}
                  </View>
                );
              })}

              {viewer && viewer.contentType.startsWith('image/') ? (
                <View style={styles.viewer} testID="admin-secure-image-viewer">
                  <Image
                    source={{ uri: `data:${viewer.contentType};base64,${viewer.contentBase64}` }}
                    style={styles.preview}
                    resizeMode="contain"
                  />
                  <Button mode="text" onPress={() => void clearViewerResources()}>Fechar visualização</Button>
                </View>
              ) : null}

              {isReviewableRequestStatus(selected.status) ? (
                <>
                  <TextInput
                    mode="outlined"
                    label="Motivo da rejeição"
                    value={rejectionReason}
                    onChangeText={setRejectionReason}
                    style={styles.input}
                    testID="admin-rejection-reason"
                  />
                  <Button
                    mode="contained"
                    loading={decisionBusy}
                    disabled={decisionBusy}
                    onPress={() => void runOperationalDecision('approve')}
                    style={styles.actionBtn}
                    testID="admin-approve-modality"
                  >
                    Aprovar mudança de modalidade
                  </Button>
                  <Button
                    mode="outlined"
                    loading={decisionBusy}
                    disabled={decisionBusy}
                    onPress={() => void runOperationalDecision('reject')}
                    style={styles.actionBtn}
                    testID="admin-reject-modality"
                  >
                    Rejeitar solicitação
                  </Button>
                </>
              ) : (
                <Text style={styles.hint} testID="admin-decision-terminal">
                  Decisão terminal: {selected.status}
                </Text>
              )}
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  entryBox: { marginVertical: 12, paddingHorizontal: 4 },
  panel: {
    marginVertical: 12,
    padding: 12,
    backgroundColor: '#fff',
    borderRadius: 8,
  },
  title: { fontSize: 18, fontWeight: '700', color: '#333', marginBottom: 4 },
  section: { fontSize: 13, fontWeight: '700', color: '#333', marginTop: 8, marginBottom: 4 },
  hint: { fontSize: 13, color: '#666', marginBottom: 8, lineHeight: 18 },
  meta: { fontSize: 13, color: '#444', marginBottom: 2 },
  error: { color: '#C62828', marginVertical: 8, fontSize: 14 },
  rowBtn: { marginBottom: 6 },
  detail: { marginTop: 4 },
  docRow: { marginBottom: 4 },
  input: { marginTop: 8, marginBottom: 8, backgroundColor: '#fff' },
  actionBtn: { marginTop: 6, borderRadius: 8 },
  viewer: { marginVertical: 8, alignItems: 'center' },
  preview: { width: '100%', height: 220, backgroundColor: '#eee' },
});

export default AdminModalityReapprovalPanel;
