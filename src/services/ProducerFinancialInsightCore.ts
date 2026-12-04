// Pure observed payout calculation. No I/O, clock, bank or settlement authority.
// Input is raw order data plus a trusted document ID, not ReportService history.
export interface FinancialInput {
  producerId: string;
  records: readonly unknown[];
  currency: 'BRL';
  amountUnit: 'major';
  contractAttested: boolean;
}
export interface FinancialResult {
  observedCents: number | null;
  eligibleCount: number;
  duplicateCount: number;
  excludedCount: number;
  reason: string | null;
  coverageCertified: false;
}
type Row = Record<string, unknown>;
const record = (x: unknown): Row | null => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Row : null;
const id = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x === x.trim() && !x.includes('/') && x !== 'default_producer' && x !== 'default_store';
// Parse the canonical decimal representation, not a floating-point rounded sum.
export function payoutCents(x: unknown): number | null {
  if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0) return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(x));
  if (!m) return null;
  const cents = Number(m[1] + (m[2] || '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}
export function calculateProducerFinancialInsight(input: FinancialInput): FinancialResult {
  const unavailable = (reason: string): FinancialResult => ({observedCents:null,eligibleCount:0,duplicateCount:0,excludedCount:0,reason,coverageCertified:false});
  if (!input || !id(input.producerId) || !Array.isArray(input.records)) return unavailable('INVALID_INPUT');
  if (input.currency !== 'BRL' || input.amountUnit !== 'major' || input.contractAttested !== true) return unavailable('UNATTESTED_CONTRACT');
  const orders = new Map<string, {transfer:string;cents:number}>();
  const transfers = new Map<string,string>();
  const unpaid = new Set<string>();
  let total = 0, duplicates = 0, excluded = 0;
  for (const raw of input.records) {
    const r = record(raw);
    if (!r || !id(r.producerId)) return unavailable('INVALID_OWNER');
    if (r.producerId !== input.producerId) { excluded++; continue; }
    if (!id(r.orderId)) return unavailable('INVALID_ORDER_ID');
    if (r.payoutStatus !== 'paid') {
      if (orders.has(r.orderId)) return unavailable('CONFLICTING_ORDER');
      unpaid.add(r.orderId); excluded++; continue;
    }
    if (unpaid.has(r.orderId)) return unavailable('CONFLICTING_ORDER');
    if (r.currency !== undefined && r.currency !== 'BRL' && r.currency !== 'brl') return unavailable('CURRENCY_MISMATCH');
    if (!id(r.producerTransferId)) return unavailable('INVALID_TRANSFER');
    const cents = payoutCents(r.producerPayoutAmount);
    if (cents === null) return unavailable('INVALID_AMOUNT');
    const existing = orders.get(r.orderId);
    if (existing) {
      if (existing.transfer !== r.producerTransferId || existing.cents !== cents) return unavailable('CONFLICTING_ORDER');
      duplicates++; continue;
    }
    if (transfers.has(r.producerTransferId)) return unavailable('CONFLICTING_TRANSFER');
    if (!Number.isSafeInteger(total + cents)) return unavailable('UNSAFE_TOTAL');
    orders.set(r.orderId,{transfer:r.producerTransferId,cents});
    transfers.set(r.producerTransferId,r.orderId); total += cents;
  }
  // No period attribution: createdAt is not transfer time; no completeness claim.
  return {observedCents:orders.size ? total : null,eligibleCount:orders.size,duplicateCount:duplicates,excludedCount:excluded,reason:orders.size ? null : 'NO_ELIGIBLE_OBSERVATIONS',coverageCertified:false};
}
