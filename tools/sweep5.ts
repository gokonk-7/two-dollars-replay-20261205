// Round 5: extreme selectivity around buyShare .85 / breakout .25, with quarter checks.
//   node tools/sweep5.ts <kit dir>

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep5.ts <kit dir>');
  process.exit(2);
}
const full = loadDataset(kit);
const S0 = 464338836;
const S1 = 464741859;

function sliceDataset(ds: Dataset, s0: number, s1: number): Dataset {
  const creates = new Map<string, any>();
  for (const e of ds.events) if (e.event === 'CreateEvent' && !creates.has(e.mint)) creates.set(e.mint, e);
  const inSlice = ds.events.filter((e) => e.slot >= s0 && e.slot <= s1);
  const traded = new Set<string>(inSlice.filter((e) => e.event === 'TradeEvent').map((e) => e.mint));
  const injected: any[] = [];
  for (const m of traded) {
    const c = creates.get(m);
    if (c !== undefined && c.slot < s0) injected.push({ ...c, slot: s0 });
  }
  const events = [...injected, ...inSlice].sort((a, b) => a.slot - b.slot);
  const batches: { slot: number; events: any[] }[] = [];
  for (const e of events) {
    const tail = batches[batches.length - 1];
    if (tail !== undefined && tail.slot === e.slot) tail.events.push(e);
    else batches.push({ slot: e.slot, events: [e] });
  }
  return { sha256: ds.sha256, events, endSlot: s1, batches };
}

const hello = makeHello(phaseSeed('two-dollars-replay', 'dev', full.sha256));
const sol = (x: bigint) => Number(x) / 1e9;
const span = S1 - S0;
const quarters = [0, 1, 2, 3].map((i) => sliceDataset(full, S0 + Math.floor((span * i) / 4), S0 + Math.floor((span * (i + 1)) / 4) - 1));
const C = { windowTrades: 40, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75, minBreakout: 0.15 };

const combos: { label: string; over: Partial<Params> }[] = [
  { label: 'D: C + buyShare .85', over: { ...C, minBuyShare: 0.85 } },
  { label: 'D + breakout .25', over: { ...C, minBuyShare: 0.85, minBreakout: 0.25 } },
  { label: 'D + buyShare .90', over: { ...C, minBuyShare: 0.9 } },
  { label: 'D + buyShare .95', over: { ...C, minBuyShare: 0.95 } },
  { label: 'D + window 50', over: { ...C, minBuyShare: 0.85, windowTrades: 50 } },
  { label: 'D + tp1 off', over: { ...C, minBuyShare: 0.85, tp1: 1000 } },
  { label: 'D + breakout .25 + window 50', over: { ...C, minBuyShare: 0.85, minBreakout: 0.25, windowTrades: 50 } },
  { label: 'D + breakout .25 + tp1 off', over: { ...C, minBuyShare: 0.85, minBreakout: 0.25, tp1: 1000 } },
  { label: 'D + buyers 6', over: { ...C, minBuyShare: 0.85, minBuyers: 6 } },
  { label: 'D + base .04', over: { ...C, minBuyShare: 0.85, baseSol: 0.04 } },
  { label: 'D + age 600', over: { ...C, minBuyShare: 0.85, minAge: 600 } },
  { label: 'D + maxRqSol 20', over: { ...C, minBuyShare: 0.85, maxRqSol: 20 } },
];

console.log('label | full | q1 | q2 | q3 | q4 | fills | coins | dd | wins/trips');
for (const c of combos) {
  const p = { ...DEFAULT_PARAMS, ...c.over };
  const rf = simulate(full, hello, createStrategy(p));
  const qs = quarters.map((q) => simulate(q, hello, createStrategy(p)));
  console.log(
    `${c.label} | ${sol(rf.netPnl).toFixed(4)} | ${qs.map((r) => sol(r.netPnl).toFixed(4)).join(' | ')} | ${rf.fills} | ${rf.mints} | ${rf.maxDrawdown.toFixed(3)} | ${rf.trips.filter((t) => t.pnl > 0n).length}/${rf.trips.length}`,
  );
}
