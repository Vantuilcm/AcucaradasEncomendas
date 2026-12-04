import React from 'react';
import { Pressable, Text, TextStyle } from 'react-native';
import { useAuth } from '../contexts/AuthContext';
import { getAuth, authFunctions } from '../config/firebase';
import { OrderService } from '../services/OrderService';
import { ProductService } from '../services/ProductService';
import { calculateDemand } from '../services/DemandForecastCore';

type Identity = { uid: string };
type Profile = { id?: unknown; uid?: unknown; role?: unknown; activeRole?: unknown; active?: unknown };
type Row = { productId: string; name: string; recentUnits: number; stock: number | null };
type State = { phase: 'blocked' | 'idle' | 'loading' | 'error' } | { phase: 'ready'; rows: Row[] };
type Dependencies = {
  current: () => Identity | null;
  products: (owner: string) => Promise<unknown[]>;
  orders: (owner: string) => Promise<unknown[]>;
  now: () => Date;
  publish: (state: State) => void;
};
const validId = (v: unknown): v is string => typeof v === 'string' && !!v && v.trim() === v && !v.includes('/') && v !== 'default_producer' && v !== 'default_store';
export function resolveClaraProducer(profile: Profile | null | undefined, ready: boolean, authUser: Identity | null): string | null {
  if (!ready || !profile || !validId(profile.id) || !authUser || authUser.uid !== profile.id) return null;
  if (profile.uid !== undefined && profile.uid !== profile.id) return null;
  if (profile.role !== 'produtor' || (profile.activeRole !== undefined && profile.activeRole !== 'produtor') || profile.active === false) return null;
  return profile.id;
}

// One active request per observed session. Never grant historical coverage from a successful read.
export function createClaraDemandSession(owner: string, deps: Dependencies) {
  let identity: Identity | null = null;
  let epoch = 0;
  let phase: State['phase'] = 'blocked';
  let disposed = false;
  const current = () => { try { return deps.current(); } catch { return null; } };
  const publish = (state: State) => { phase = state.phase; if (!disposed) deps.publish(state); };
  const matches = () => identity !== null && identity.uid === owner && current() === identity;
  return {
    activate(user: Identity | null) {
      if (disposed) return;
      if (identity !== null && identity === user && matches() && phase !== 'blocked') return;
      epoch++;
      identity = validId(owner) && user && user.uid === owner && current() === user ? user : null;
      publish({ phase: identity ? 'idle' : 'blocked' });
    },
    isCurrent() { return !disposed && matches(); },
    dispose() { disposed = true; epoch++; identity = null; },
    async request(): Promise<void> {
      if (disposed || (phase !== 'idle' && phase !== 'error')) return;
      if (!matches()) { epoch++; identity = null; publish({ phase: 'blocked' }); return; }
      const ticket = ++epoch;
      const active = () => !disposed && ticket === epoch && matches();
      publish({ phase: 'loading' });
      try {
        const asOf = deps.now();
        const products = await deps.products(owner);
        if (!active()) return;
        const orders = await deps.orders(owner);
        if (!active()) return;
        const rows = calculateDemand({ producerId: owner, asOf, products, orders, coverageComplete: false });
        const names = new Map<string, string>();
        for (const item of products) {
          const p = item as { id?: unknown; producerId?: unknown; nome?: unknown } | null;
          if (p && p.producerId === owner && validId(p.id) && typeof p.nome === 'string' && p.nome.trim()) names.set(p.id, p.nome);
        }
        const observed = rows.map(r => ({ productId: r.productId, name: names.get(r.productId) || 'Produto sem nome', recentUnits: r.recentUnits, stock: r.stock }));
        if (active()) publish({ phase: 'ready', rows: observed });
      } catch {
        if (active()) publish({ phase: 'error' });
      }
    }
  };
}
const currentUser = (): Identity | null => { try { return getAuth().currentUser || null; } catch { return null; } };

function ProducerDemandCard({ owner, textStyle }: { owner: string; textStyle: TextStyle }) {
  const [state, setState] = React.useState<State>({ phase: 'blocked' });
  const session = React.useRef<ReturnType<typeof createClaraDemandSession> | null>(null);
  React.useLayoutEffect(() => {
    const controller = createClaraDemandSession(owner, {
      current: currentUser,
      products: uid => ProductService.getInstance().listarProdutos({ producerId: uid }),
      orders: uid => OrderService.getInstance().getProducerOrders(uid),
      now: () => new Date(), publish: setState,
    });
    session.current = controller;
    let unsubscribe: (() => void) | undefined;
    try { unsubscribe = authFunctions.onAuthStateChanged((user: Identity | null) => controller.activate(user)); }
    catch { controller.activate(null); }
    return () => { controller.dispose(); session.current = null; if (unsubscribe) unsubscribe(); };
  }, [owner]);
  if (!session.current?.isCurrent() || currentUser()?.uid !== owner || state.phase === 'blocked') return <Text style={textStyle}>Analise indisponivel nesta sessao.</Text>;
  if (state.phase === 'loading') return <Text style={textStyle} accessibilityLiveRegion="polite">Analisando os registros dos seus produtos...</Text>;
  if (state.phase === 'ready') {
    const observed = state.rows.filter(r => r.recentUnits > 0).sort((a,b) => b.recentUnits - a.recentUnits || (a.productId < b.productId ? -1 : 1));
    return <>
      <Text style={textStyle}>Demanda observada nos ultimos 7 dias, nos registros elegiveis retornados. Nao e um total de vendas certificado.</Text>
      {observed.length === 0 && <Text style={textStyle}>Nenhuma demanda elegivel identificada nos resultados recebidos.</Text>}
      {observed.slice(0,5).map(row => <Text key={row.productId} style={textStyle}>{row.name}: {row.recentUnits} un. | Estoque informado: {row.stock === null ? 'desconhecido' : row.stock}</Text>)}
      {observed.length > 5 && <Text style={textStyle}>Exibindo os 5 produtos com maior demanda observada, de {observed.length}.</Text>}
      <Text style={textStyle}>Previsao e reposicao indisponiveis: cobertura historica ainda nao certificada.</Text>
    </>;
  }
  return <>
    {state.phase === 'error' && <Text style={textStyle}>Nao foi possivel consultar seus dados. Nenhuma estimativa foi gerada.</Text>}
    <Pressable accessibilityRole="button" onPress={() => { void session.current?.request(); }}>
      <Text style={[textStyle, { fontWeight: 'bold' }]}>{state.phase === 'error' ? 'Tentar novamente' : 'Analisar minha demanda'}</Text>
    </Pressable>
  </>;
}
export default function ClaraDemandCardContent({ textStyle }: { textStyle: TextStyle }) {
  const { user, loading, profileLoading, isReady } = useAuth();
  const owner = resolveClaraProducer(user, isReady === true && loading === false && profileLoading === false, currentUser());
  if (!owner) return <Text style={textStyle}>Analise exclusiva do produtor autenticado.</Text>;
  return <ProducerDemandCard key={owner} owner={owner} textStyle={textStyle} />;
}
