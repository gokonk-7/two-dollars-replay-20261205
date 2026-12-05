// Combo sweep: combinations of the individually-helpful knobs, full window + halves.
//   node tools/sweep2.ts <kit dir>

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep2.ts <kit dir>');
  process.exit(2);
}
const full = loadDataset(kit);
const S0 = 464338836;
const S1 = 464741859;
const MID = Math.floor((S0 + S1) / 2);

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

const h1 = sliceDataset(full, S0, MID);
const h2 = sliceDataset(full, MID + 1, S1);
const hello = makeHello(phaseSeed('two-dollars-replay', 'dev', full.sha256));
const sol = (x: bigint) => Number(x) / 1e9;

const combos: { label: string; over: Partial<Params> }[] = [
  { label: 'combo A: w30+age300+rq30+small', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025 } },
  { label: 'combo B: A + buyShare .75', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75 } },
  { label: 'combo C: A + tp1 .10 share .7', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, tp1: 0.1, tp1Share: 0.7 } },
  { label: 'combo D: A + no fade, no bigsell', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, fadeNetSol: 1000, bigSellSol: 1000 } },
  { label: 'combo E: A + tight stop .06', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, stopLoss: 0.06 } },
  { label: 'combo F: A + hold 450', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, maxHold: 450 } },
  { label: 'combo G: A + tp2 .20', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, tp2: 0.2 } },
  { label: 'combo H: A + minBreakout .15', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBreakout: 0.15 } },
  { label: 'combo I: A + trail .05 arm .05', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, trail: 0.05, trailArm: 0.05 } },
  { label: 'combo J: A + maxHold 300', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, maxHold: 300 } },
  { label: 'combo K: B + D', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75, fadeNetSol: 1000, bigSellSol: 1000 } },
  { label: 'combo L: K + tp1 .10', over: { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75, fadeNetSol: 1000, bigSellSol: 1000, tp1: 0.1, tp1Share: 0.7 } },
];

console.log('label | full | h1 | h2 | fills | coins | dd | wins/trips');
for (const c of combos) {
  const p = { ...DEFAULT_PARAMS, ...c.over };
  const rf = simulate(full, hello, createStrategy(p));
  const r1 = simulate(h1, hello, createStrategy(p));
  const r2 = simulate(h2, hello, createStrategy(p));
  console.log(
    `${c.label} | ${sol(rf.netPnl).toFixed(4)} | ${sol(r1.netPnl).toFixed(4)} | ${sol(r2.netPnl).toFixed(4)} | ${rf.fills} | ${rf.mints} | ${rf.maxDrawdown.toFixed(3)} | ${rf.trips.filter((t) => t.pnl > 0n).length}/${rf.trips.length}`,
  );
}
