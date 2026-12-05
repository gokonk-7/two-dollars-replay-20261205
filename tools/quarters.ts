// Check DEFAULT_PARAMS on the full window and each quarter (and each half).
//   node tools/quarters.ts <kit dir> ['{...overrides}']

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/quarters.ts <kit dir> [params json]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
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
const p = { ...DEFAULT_PARAMS, ...overrides };
const span = S1 - S0;
const parts: { label: string; ds: Dataset }[] = [
  { label: 'full', ds: full },
  { label: 'h1', ds: sliceDataset(full, S0, S0 + Math.floor(span / 2)) },
  { label: 'h2', ds: sliceDataset(full, S0 + Math.floor(span / 2) + 1, S1) },
  ...[0, 1, 2, 3].map((i) => ({ label: `q${i + 1}`, ds: sliceDataset(full, S0 + Math.floor((span * i) / 4), S0 + Math.floor((span * (i + 1)) / 4) - 1) })),
];
for (const part of parts) {
  const r = simulate(part.ds, hello, createStrategy(p));
  console.log(`${part.label} | net ${sol(r.netPnl).toFixed(4)} | fills ${r.fills} | coins ${r.mints} | trips ${r.trips.length} | wins ${r.trips.filter((t) => t.pnl > 0n).length} | dd ${r.maxDrawdown.toFixed(4)} | failed ${r.failed}`);
}
