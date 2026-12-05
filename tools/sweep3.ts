// Round 3 sweep: push selectivity further from combo B, full window + halves.
//   node tools/sweep3.ts <kit dir>

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/sweep3.ts <kit dir>');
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
const B = { windowTrades: 30, minAge: 300, maxRqSol: 30, baseSol: 0.025, minBuyShare: 0.75 };

const combos: { label: string; over: Partial<Params> }[] = [
  { label: 'B base', over: { ...B } },
  { label: 'B + breakout .20', over: { ...B, minBreakout: 0.2 } },
  { label: 'B + buyers 6', over: { ...B, minBuyers: 6 } },
  { label: 'B + age 600', over: { ...B, minAge: 600 } },
  { label: 'B + window 40', over: { ...B, windowTrades: 40 } },
  { label: 'B + maxBreakout .40', over: { ...B, maxBreakout: 0.4 } },
  { label: 'B + base .02', over: { ...B, baseSol: 0.02 } },
  { label: 'B + minNetSol .5', over: { ...B, minNetSol: 0.5 } },
  { label: 'B + netShare .05', over: { ...B, minNetSolShare: 0.05 } },
  { label: 'B + maxEntries 1', over: { ...B, maxEntries: 1 } },
  { label: 'B + accel .1', over: { ...B, accelSol: 0.1 } },
  { label: 'B + breakout .15', over: { ...B, minBreakout: 0.15 } },
  { label: 'B + buyShare .80', over: { ...B, minBuyShare: 0.8 } },
  { label: 'B + breakout .15 + buyers 6', over: { ...B, minBreakout: 0.15, minBuyers: 6 } },
  { label: 'B + breakout .15 + age 600', over: { ...B, minBreakout: 0.15, minAge: 600 } },
  { label: 'B + breakout .15 + window 40', over: { ...B, minBreakout: 0.15, windowTrades: 40 } },
  { label: 'B + breakout .20 + buyers 6 + age 600', over: { ...B, minBreakout: 0.2, minBuyers: 6, minAge: 600 } },
  { label: 'B + minRqSol 5', over: { ...B, minRqSol: 5 } },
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
