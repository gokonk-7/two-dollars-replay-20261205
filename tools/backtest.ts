// Offline backtest of strategy.ts on the kit's dev window with the local engine port
// (tools/sim.ts). Supports slicing the window by slot so a setting can be checked on
// several sub-windows instead of one overfit whole.
//
//   node tools/backtest.ts <kit dir> ['{"baseSol":0.05}'] [--slice <startSlot>:<endSlot>] [--trips]
//
// Prints net PnL, fills, coins, round trips >= 0.01 SOL, drawdown and reject reasons.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json] [--slice s:e] [--trips]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const sliceArg = process.argv.find((a) => a === '--slice') ? process.argv[process.argv.indexOf('--slice') + 1] : undefined;

const full = loadDataset(kit);

// Build a sliced dataset: events in [s0, s1], plus the CreateEvent of any mint traded in
// the slice whose curve was created before s0 (so the sim sees the curve exist).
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

const ds = sliceArg !== undefined
  ? sliceDataset(full, Number(sliceArg.split(':')[0]), Number(sliceArg.split(':')[1]))
  : full;
const hello = makeHello(phaseSeed('two-dollars-replay', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const r = simulate(ds, hello, createStrategy(params));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);
const roundTrips = r.trips.filter((t) => t.pnl !== undefined);
const bigTrips = r.trips.length;
console.log(`net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${bigTrips}  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);
let top = 0n;
for (const v of r.perMint.values()) if (v > top) top = v;
const top3 = [...r.perMint.values()].sort((a, b) => (a > b ? -1 : 1)).slice(0, 3).reduce((a, b) => a + b, 0n);
console.log(`top coin ${sol(top)} SOL  top3 share of gains ${sol(top3)} SOL  net ex-top3 ${sol(r.netPnl - top3)}`);
if (process.argv.includes('--trips')) {
  for (const t of r.trips) console.log(t.mint, t.open, t.close - t.open, sol(t.pnl));
}
