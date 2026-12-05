// One-factor-at-a-time sweep of strategy.ts over the full dev window and both halves.
// A setting must win (or lose least) on BOTH halves to be trusted — not just the full window.
//
//   node tools/sweep.ts <kit dir>

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep.ts <kit dir>');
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

function run(ds: Dataset, p: Params) {
  const r = simulate(ds, hello, createStrategy(p));
  return r;
}

const variants: { label: string; over: Partial<Params> }[] = [
  { label: 'default', over: {} },
  { label: 'minBreakout 0.06', over: { minBreakout: 0.06 } },
  { label: 'minBreakout 0.15', over: { minBreakout: 0.15 } },
  { label: 'minBreakout 0.20', over: { minBreakout: 0.2 } },
  { label: 'tp1 0.10', over: { tp1: 0.1 } },
  { label: 'tp1 0.25', over: { tp1: 0.25 } },
  { label: 'stopLoss 0.08', over: { stopLoss: 0.08 } },
  { label: 'stopLoss 0.18', over: { stopLoss: 0.18 } },
  { label: 'maxHold 450', over: { maxHold: 450 } },
  { label: 'maxHold 1800', over: { maxHold: 1800 } },
  { label: 'baseSol 0.06', over: { baseSol: 0.06 } },
  { label: 'baseSol 0.025', over: { baseSol: 0.025 } },
  { label: 'minBuyShare 0.60', over: { minBuyShare: 0.6 } },
  { label: 'minBuyShare 0.75', over: { minBuyShare: 0.75 } },
  { label: 'trail 0.05', over: { trail: 0.05 } },
  { label: 'trail 0.12', over: { trail: 0.12 } },
  { label: 'minAge 60', over: { minAge: 60 } },
  { label: 'minAge 300', over: { minAge: 300 } },
  { label: 'fadeNetSol 0.1', over: { fadeNetSol: 0.1 } },
  { label: 'maxRqSol 30', over: { maxRqSol: 30 } },
  { label: 'minRqSol 3', over: { minRqSol: 3 } },
  { label: 'windowTrades 15', over: { windowTrades: 15 } },
  { label: 'windowTrades 30', over: { windowTrades: 30 } },
  { label: 'nearHigh 0.90', over: { nearHigh: 0.9 } },
];

console.log('label | full net | h1 | h2 | fills | coins | dd | wins/trips');
for (const v of variants) {
  const p = { ...DEFAULT_PARAMS, ...v.over };
  const rf = run(full, p);
  const r1 = run(h1, p);
  const r2 = run(h2, p);
  console.log(
    `${v.label} | ${sol(rf.netPnl).toFixed(4)} | ${sol(r1.netPnl).toFixed(4)} | ${sol(r2.netPnl).toFixed(4)} | ${rf.fills} | ${rf.mints} | ${rf.maxDrawdown.toFixed(3)} | ${rf.trips.filter((t) => t.pnl > 0n).length}/${rf.trips.length}`,
  );
}
