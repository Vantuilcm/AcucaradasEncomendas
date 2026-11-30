/**
 * M277 — Embedded admin modality reapproval panel (no Navigation route).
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
import { getCourierDocumentPolicy } from '../../utils/courierDocumentPolicy';

type Props = {
  isAdmin: boolean;
  authUserId: string | null;
  service?: AdminModalityReapprovalService;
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

export function AdminModalityReapprovalPanel({
  isAdmin,
  authUserId,
  service = adminModalityReapprovalService,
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
  const [viewerBusy, setViewerBusy] = useState(false);
  const [reviewSession, setReviewSession] = useState<ReviewSessionIdentity | null>(null);
  const [activeDecisionId, setActiveDecisionId] = useState<string | null>(null);
  const tempPdfPathRef = useRef<string | null>(null);
  const mountedAuthRef = useRef<string | null>(authUserId);
  const decisionLockRef = useRef(false);
  const readGenerationRef = useRef(0);

  useEffect(() => {
    mountedAuthRef.current = authUserId;
  }, [authUserId]);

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

  const invalidateLocalReview = useCallback(async () => {
    setReviewSession(null);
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

  const runDecision = async (decision: 'approve' | 'reject') => {
    if (decisionLockRef.current || decisionBusy || !selected || !reviewSession) return;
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
          Análise administrativa de solicitações de mudança de modalidade (Functions M273/M275).
        </Text>
      </View>
    );
  }

  const refs = selected?.requestedDocumentRefs || {};
  const policy = selected ? getCourierDocumentPolicy(selected.requestedModality) : null;

  return (
    <View style={styles.panel} testID="admin-modality-reapproval-panel">
      <Text style={styles.title}>Reaprovação de modalidade</Text>
      <Text style={styles.hint}>
        Distincto da aprovação inicial de entregadores. Decisão somente via decideModalityChangeRequest.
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
                onPress={() => void runDecision('approve')}
                style={styles.actionBtn}
                testID="admin-approve-modality"
              >
                Aprovar mudança de modalidade
              </Button>
              <Button
                mode="outlined"
                loading={decisionBusy}
                disabled={decisionBusy}
                onPress={() => void runDecision('reject')}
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
