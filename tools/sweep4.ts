// Round 4: exit-side variations on the best entry (B + window 40 + breakout .15),
// plus trip-level diagnostics for the best combo.
//   node tools/sweep4.ts <kit dir>

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep4.ts <kit dir>');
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
const C = { windowTrades: 40, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75, minBreakout: 0.15 };

const combos: { label: string; over: Partial<Params> }[] = [
  { label: 'C base', over: { ...C } },
  { label: 'C + loose trail .20/.30', over: { ...C, trail: 0.2, trailArm: 0.3 } },
  { label: 'C + tp2 .80', over: { ...C, tp2: 0.8 } },
  { label: 'C + tp1 off', over: { ...C, tp1: 1000 } },
  { label: 'C + stop .06', over: { ...C, stopLoss: 0.06 } },
  { label: 'C + hold 3000', over: { ...C, maxHold: 3000 } },
  { label: 'C + no fade', over: { ...C, fadeNetSol: 1000 } },
  { label: 'C + loose exits (trail .20, tp2 .80, hold 3000, no fade)', over: { ...C, trail: 0.2, trailArm: 0.3, tp2: 0.8, maxHold: 3000, fadeNetSol: 1000 } },
  { label: 'C + loose exits + stop .06', over: { ...C, trail: 0.2, trailArm: 0.3, tp2: 0.8, maxHold: 3000, fadeNetSol: 1000, stopLoss: 0.06 } },
  { label: 'C + window 50', over: { ...C, windowTrades: 50 } },
  { label: 'C + buyShare .85', over: { ...C, minBuyShare: 0.85 } },
  { label: 'C + breakout .25', over: { ...C, minBreakout: 0.25 } },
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

// Diagnostics for C base.
const pC = { ...DEFAULT_PARAMS, ...C };
const rC = simulate(full, hello, createStrategy(pC));
const wins = rC.trips.filter((t) => t.pnl > 0n);
const losses = rC.trips.filter((t) => t.pnl <= 0n);
const avg = (xs: bigint[]) => (xs.length ? Number(xs.reduce((a, b) => a + b, 0n)) / xs.length / 1e9 : 0);
console.log(`\nC diagnostics: trips ${rC.trips.length} avg win ${avg(wins.map((t) => t.pnl)).toFixed(4)} avg loss ${avg(losses.map((t) => t.pnl)).toFixed(4)}`);
const sorted = [...rC.trips].sort((a, b) => (a.pnl > b.pnl ? -1 : 1));
console.log('best 5 trips:', sorted.slice(0, 5).map((t) => `${t.mint.slice(0, 8)} ${sol(t.pnl).toFixed(4)}`).join(' | '));
console.log('worst 5 trips:', sorted.slice(-5).map((t) => `${t.mint.slice(0, 8)} ${sol(t.pnl).toFixed(4)}`).join(' | '));
const pm = [...rC.perMint.entries()].sort((a, b) => (a[1] > b[1] ? -1 : 1));
console.log('best coins:', pm.slice(0, 5).map(([m, v]) => `${m.slice(0, 8)} ${sol(v).toFixed(4)}`).join(' | '));
console.log('worst coins:', pm.slice(-5).map(([m, v]) => `${m.slice(0, 8)} ${sol(v).toFixed(4)}`).join(' | '));
