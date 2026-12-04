// Pure historical demand analysis. No I/O, clock access or financial authority.
export interface DemandInput {
  producerId: string;
  asOf: Date | string;
  coverageStart?: unknown;
  coverageEnd?: unknown;
  coverageComplete?: boolean;
  products: readonly unknown[];
  orders: readonly unknown[];
}
export interface DemandRow {
  productId: string; recentUnits: number; previousUnits: number;
  dailyMean: number | null; changePercent: number | null;
  projectedThreeDays: number | null; stock: number | null;
  suggestedRestock: number | null;
  sufficient: boolean; insufficientReason: string | null;
}
type RecordData = { [key: string]: unknown };
const DAY = 86400000;
const record = (x: unknown): RecordData | null => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as RecordData : null;
const id = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.trim() === x && !x.includes('/') && x !== 'default_producer' && x !== 'default_store';
const units = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
export function normalizeDemandTime(x: unknown): number | null {
  let n: number;
  if (x instanceof Date) n = x.getTime();
  else if (typeof x === 'string') {
    // Explicit timezone and valid Gregorian calendar; no local-time guessing.
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(x);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31];
    if (mo < 1 || mo > 12 || d < 1 || d > days[mo-1] || Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return null;
    if (m[8] !== 'Z' && (Number(m[8].slice(1,3)) > 23 || Number(m[8].slice(4)) > 59)) return null;
    n = Date.parse(x);
  } else {
    const r = record(x);
    if (!r || typeof r.seconds !== 'number' || !Number.isSafeInteger(r.seconds) || typeof r.nanoseconds !== 'number' || !Number.isInteger(r.nanoseconds) || r.nanoseconds < 0 || r.nanoseconds >= 1000000000) return null;
    n = r.seconds * 1000 + Math.floor(r.nanoseconds / 1000000);
  }
  return Number.isSafeInteger(n) && Math.abs(n) <= 8640000000000000 ? n : null;
}
// Duplicate IDs are excluded in full, even if identical. No first-wins ambiguity.
function unique(rows: readonly unknown[]): RecordData[] {
  const count = new Map<string, number>();
  const valid: RecordData[] = [];
  for (const x of rows) { const r = record(x); if (r && id(r.id)) { count.set(r.id, (count.get(r.id) || 0) + 1); valid.push(r); } }
  return valid.filter(r => count.get(r.id as string) === 1);
}
export function calculateDemand(input: DemandInput): DemandRow[] {
  if (!id(input.producerId)) throw new Error('INVALID_PRODUCER');
  const now = normalizeDemandTime(input.asOf);
  if (now === null || now - 14 * DAY < -8640000000000000) throw new Error('INVALID_REFERENCE');
  if (!Array.isArray(input.products) || !Array.isArray(input.orders)) throw new Error('INVALID_DATASET');
  const start = normalizeDemandTime(input.coverageStart), end = normalizeDemandTime(input.coverageEnd);
  const coverage = input.coverageComplete === true && start !== null && end !== null && start <= now - 14 * DAY && end >= now;
  const products = unique(input.products).filter(p => p.producerId === input.producerId && (p.listingType === undefined || p.listingType === 'product'));
  const totals = new Map<string, { recent: number; previous: number; days: Set<number> }>();
  for (const p of products) totals.set(p.id as string, {recent:0, previous:0, days:new Set<number>()});
  // Coverage is a caller attestation, not proof of payment or completeness.
  // Any malformed eligible order or duplicate ID in the input suppresses forecasts.
  const orders = unique(input.orders);
  let quality = orders.length === input.orders.length && unique(input.products).length === input.products.length;
  for (const o of orders) {
    if (o.producerId !== input.producerId || o.paymentStatus !== 'completed' || !['confirmed','preparing','ready','delivering','delivered'].includes(o.status as string)) continue;
    // Paid demand is attributed to order creation, not settlement date.
    const t = normalizeDemandTime(o.createdAt);
    if (t === null) { quality = false; continue; }
    if (t < now - 14 * DAY || t >= now) continue;
    if (!Array.isArray(o.items) || o.items.length === 0) { quality = false; continue; }
    const seen = new Set<string>();
    const valid: { key:string; quantity:number }[] = [];
    let bad = false;
    for (const x of o.items) {
      const item = record(x);
      if (!item || !id(item.productId) || !units(item.quantity) || (item.producerId !== undefined && item.producerId !== input.producerId) || seen.has(item.productId)) { bad = true; break; }
      seen.add(item.productId);
      if (!totals.has(item.productId)) { bad = true; break; }
      valid.push({key:item.productId, quantity:item.quantity});
    }
    if (bad) { quality = false; continue; }
    for (const v of valid) {
      const a = totals.get(v.key)!;
      const recent = t >= now - 7 * DAY;
      const sum = (recent ? a.recent : a.previous) + v.quantity;
      if (!Number.isSafeInteger(sum)) throw new Error('UNSAFE_QUANTITY_TOTAL');
      if (recent) { a.recent = sum; a.days.add(Math.floor((t - (now - 7 * DAY)) / DAY)); }
      else a.previous = sum;
    }
  }
  return products.map(p => {
    const a = totals.get(p.id as string)!;
    // Conservative heuristic: complete 14 days plus sales on >=3 recent days.
    const sufficient = coverage && quality && a.days.size >= 3;
    const stock = typeof p.estoque === 'number' && Number.isSafeInteger(p.estoque) && p.estoque >= 0 && (p.temEstoque === undefined || p.temEstoque === (p.estoque > 0)) ? p.estoque : null;
    const projected = sufficient ? Math.ceil(a.recent / 7 * 3) : null;
    return { productId:p.id as string, recentUnits:a.recent, previousUnits:a.previous,
      dailyMean:sufficient ? a.recent / 7 : null,
      changePercent:sufficient && a.previous > 0 ? (a.recent - a.previous) / a.previous * 100 : null,
      projectedThreeDays:projected, stock,
      suggestedRestock:projected !== null && stock !== null && p.disponivel === true ? Math.max(0, projected-stock) : null, sufficient,
      insufficientReason: sufficient ? null : !coverage ? 'COVERAGE_UNCONFIRMED' : !quality ? 'DATA_QUALITY' : 'SPARSE_RECENT_HISTORY' };
  }).sort((a,b) => a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0);
}
