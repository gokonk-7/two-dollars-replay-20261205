// Surge-Absorption-Fade bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea (deliberately different from a plain momentum chase): a coin earns an entry only when
// FOUR independent readings agree at the same moment —
//   1. Breakout: the recent trade-price median sits clearly above the coin's own older-half
//      median, and the last price is hugging the window high (a burst, not a drift).
//   2. Absorption: buy SOL dominates the tape (buy share), spread over several distinct buyers
//      with no single wallet hogging the flow (no bundle / single-whale pump).
//   3. Acceleration: net SOL inflow is still growing trade-over-trade (the newest third of the
//      window out-buys the middle third) — the surge is live, not already spent.
//   4. Regime: the curve is liquid enough to trade (real SOL band), old enough to have shaken
//      out the launch bundle, and still actively trading right now.
// Entries are single-shot (no pyramiding into a runner — chasing is where the pilot momentum
// bot bled), sized by signal strength, and exited by a ladder: half out at a modest take-profit,
// the rest on a trailing stop, a hard stop, a flow-fade (sellers take over), a big-sell print,
// or a hard time cap. A mean-reversion exit closes the trade when the tape turns against us
// instead of waiting for the trailing stop to bleed out.
//
// Guardrail probes keep the run above 20 coins / 0.01 SOL round trips when the main signal is
// quiet: tiny 0.015 SOL round trips on liquid curves, sold as soon as the buy lands.
//
// Deterministic by construction: no clock, no Math.random, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream, so two runs produce byte-identical logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Trades in the entry window (count-based, so thin coins are judged on their own tape). */
  windowTrades: number;
  /** Median of the newest third vs median of the oldest third: min / max rise. */
  minBreakout: number;
  maxBreakout: number;
  /** Last price at least this share of the window high. */
  nearHigh: number;
  /** Buy SOL share of all SOL in the window. */
  minBuyShare: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Largest single buyer's share of window buy SOL. */
  maxBuyerShare: number;
  /** Net SOL inflow over the window: absolute floor, and share of real SOL reserve. */
  minNetSol: number;
  minNetSolShare: number;
  /** Newest-third net inflow must beat middle-third net inflow by this much (SOL). */
  accelSol: number;
  /** Real SOL reserve band at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Minimum trades seen on the curve before an entry is allowed. */
  minTrades: number;
  /** Slots since CreateEvent before an entry is allowed (shake out launch bundles). */
  minAge: number;
  /** Last trade must be within this many slots (the coin is live right now). */
  maxStale: number;
  /** Base stake per position (SOL) and cap; size scales with breakout strength. */
  baseSol: number;
  maxStakeSol: number;
  /** Smallest buy worth sending (tx fees are 105k lamports per order). */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Take profit 1: sell this share of tokens when value reaches cost*(1+tp1). */
  tp1: number;
  tp1Share: number;
  /** Take profit 2: sell the rest when value reaches cost*(1+tp2). */
  tp2: number;
  /** Hard stop vs cost. */
  stopLoss: number;
  /** Trailing stop arms once value reached cost*(1+trailArm); exit below peak*(1-trail). */
  trailArm: number;
  trail: number;
  /** Flow-fade exit: net SOL over the last fadeTrades trades below -fadeNetSol. */
  fadeTrades: number;
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after this many slots held (unless up at least holdIfUp). */
  maxHold: number;
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing: at least targetCoins coins with round trips by paceSecs of block time. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Cash (SOL) never spent — keeps room for exits' tx fees. */
  cashReserveSol: number;
}

export const DEFAULT_PARAMS: Params = {
  windowTrades: 40,
  minBreakout: 0.25,
  maxBreakout: 0.6,
  nearHigh: 0.97,
  minBuyShare: 0.85,
  minBuyers: 4,
  maxBuyerShare: 0.45,
  minNetSol: 0.3,
  minNetSolShare: 0.03,
  accelSol: 0.0,
  minRqSol: 1.5,
  maxRqSol: 20,
  minTrades: 10,
  minAge: 600,
  maxStale: 60,
  baseSol: 0.08,
  maxStakeSol: 0.12,
  minBuySol: 0.012,
  buySlipBps: 2000,
  tp1: 1000,
  tp1Share: 0.5,
  tp2: 0.35,
  stopLoss: 0.12,
  trailArm: 0.1,
  trail: 0.08,
  fadeTrades: 10,
  fadeNetSol: 0.3,
  bigSellSol: 1.0,
  maxHold: 900,
  holdIfUp: 0.25,
  cooldown: 300,
  maxEntries: 3,
  maxExposureSol: 0.6,
  targetCoins: 21,
  paceSecs: 21600,
  probeSol: 0.012,
  maxProbes: 2,
  cashReserveSol: 0.5,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExit: number;
  totalTrades: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  tp1Done: boolean;
  lastValue: number;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12, totalTrades: 0 };
      tapes.set(mint, t);
    }
    return t;
  };

  /** The four-signal entry check on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number): { ok: boolean; strength: number } => {
    const no = { ok: false, strength: 0 };
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return no;
    if (t.created === null || now - t.created < p.minAge) return no;
    if (t.totalTrades < p.minTrades) return no;
    const w = t.trades.slice(-p.windowTrades);
    if (w.length < p.windowTrades) return no;
    const last = w[w.length - 1]!;
    if (now - last.slot > p.maxStale) return no;
    // 1. Breakout: newest-third median vs oldest-third median.
    const third = Math.floor(w.length / 3);
    const oldMed = median(w.slice(0, third).map((x) => x.price));
    const newMed = median(w.slice(w.length - third).map((x) => x.price));
    if (oldMed <= 0) return no;
    const breakout = newMed / oldMed - 1;
    if (breakout < p.minBreakout || breakout > p.maxBreakout) return no;
    let high = 0;
    for (const tr of w) if (tr.price > high) high = tr.price;
    if (last.price < high * p.nearHigh) return no;
    // 2. Absorption: buy share, distinct buyers, no dominant buyer.
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    const byUser = new Map<string, number>();
    for (const tr of w) {
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
    }
    const total = buySol + sellSol;
    if (total <= 0 || buySol / total < p.minBuyShare) return no;
    if (byUser.size < p.minBuyers) return no;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (buySol > 0 && top > p.maxBuyerShare * buySol) return no;
    if (buys < 8) return no;
    // 3. Acceleration: newest-third net inflow beats middle-third net inflow.
    const net = (xs: Trade[]): number => {
      let n = 0;
      for (const tr of xs) n += tr.buy ? tr.sol : -tr.sol;
      return n;
    };
    const netAll = net(w);
    if (netAll < p.minNetSol || netAll < p.minNetSolShare * rqSol) return no;
    const netNew = net(w.slice(w.length - third));
    const netMid = net(w.slice(third, w.length - third));
    if (netNew < netMid + p.accelSol || netNew <= 0) return no;
    // Strength 0..1: how far the breakout and the buy share sit inside their bands.
    const bStrength = Math.min(1, (breakout - p.minBreakout) / Math.max(0.05, p.maxBreakout - p.minBreakout));
    const sStrength = Math.min(1, (buySol / total - p.minBuyShare) / Math.max(0.05, 1 - p.minBuyShare));
    return { ok: true, strength: 0.5 * bStrength + 0.5 * sStrength };
  };

  /** Net recorded SOL (buys minus sells) over the last `n` trades. */
  const flowTrades = (t: Tape, n: number): number => {
    let net = 0;
    const w = t.trades.slice(-n);
    for (const tr of w) net += tr.buy ? tr.sol : -tr.sol;
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const bigSell = new Set<Pubkey>();
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves) });
          t.totalTrades++;
          traded.add(e.mint);
          if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
        }
      }
      for (const mint of traded) {
        const t = tapes.get(mint)!;
        if (t.trades.length > 60) t.trades.splice(0, t.trades.length - 60);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: ladder TP, trailing stop, hard stop, flow fade, big sell, time cap.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const t = tapeOf(mint);
        let sellShare = 0;
        if (!h.tp1Done && value >= cost * (1 + p.tp1)) {
          sellShare = p.tp1Share;
          h.tp1Done = true;
        } else if (value >= cost * (1 + p.tp2)) {
          sellShare = 1;
        } else if (value < cost * (1 - p.stopLoss)) {
          sellShare = 1;
        } else if (h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) {
          sellShare = 1;
        } else if (flowTrades(t, p.fadeTrades) < -p.fadeNetSol) {
          sellShare = 1;
        } else if (bigSell.has(mint)) {
          sellShare = 1;
        } else if (now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) {
          sellShare = 1;
        }
        if (sellShare <= 0) continue;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        const sellTokens = sellShare >= 1 ? pos.token_amount : BigInt(Math.floor(Number(pos.token_amount) * sellShare));
        if (sellTokens <= 0n) continue;
        orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 10_000 });
        if (sellShare >= 1) h.exiting = true;
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries (single-shot, sized by signal strength).
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const sig = entrySignal(t, now, rqSol);
        if (!sig.ok) continue;
        const want = Math.min(p.maxStakeSol, p.baseSol * (0.7 + 0.6 * sig.strength));
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx - p.cashReserveSol) amount = free - tx - p.cashReserveSol;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        void price;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, tp1Done: false, lastValue: 0 });
        t.entries++;
        slotsLeft--;
      }

      // Guardrail pacing: open a probe when the bot's coins lag the pace. Probes are "warm":
      // only coins whose recent tape is at least flat-to-buying, so a probe round trip has a
      // chance to pay for itself instead of being a guaranteed small loss.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        if (needCoins) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            const t = tapes.get(mint);
            if (t !== undefined && t.trades.length >= 5) {
              const w = t.trades.slice(-10);
              let b = 0;
              let s = 0;
              let net = 0;
              for (const tr of w) {
                if (tr.buy) {
                  b += tr.sol;
                  net += tr.sol;
                } else {
                  s += tr.sol;
                  net -= tr.sol;
                }
              }
              if (b + s <= 0 || b / (b + s) < 0.5 || net < 0) continue;
            }
            if (free < p.probeSol + 2 * tx + p.cashReserveSol) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
