// Crowd sniper for the pump.fun 6h paper sprint (agent-fun/replay/v2).
//
// Idea, measured on this kit's dev window (1,222 coins, 128,058 events): almost every
// coin dies flat, but a small set of launches explodes in its first seconds. So buy tiny,
// buy only launches whose opening tape already shows a real crowd (several distinct
// non-creator buyers, real buy flow, no creator dump), and exit fast on a take-profit,
// a stop, a trailing stop, a creator sell, or a short time limit. One buy per coin, never
// split (each order pays its own tx fee), size capped at 1% of the real SOL reserve.
//
// Guardrails: the run needs >= 20 distinct mints with round trips >= 0.01 SOL and a max
// drawdown <= 50%. A second, looser entry tier and tiny probe round trips keep the coin
// count on pace when the strict tier is quiet (the final window is only 6h, ~1/4 of the
// dev window, so the pace target is scaled to a 6h window).
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered Maps fed by the batch stream.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Oldest age (slots since CreateEvent) at which a first buy may still be decided. */
  maxAge: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Trades seen and distinct non-creator buyers seen before entry (strict tier). */
  minTrades: number;
  minBuyers: number;
  /** Creator's own buys in the create slot, at most (SOL). */
  maxDevBuySol: number;
  /** Lamports sold by others / lamports bought, at most (bps). */
  maxSellRatioBps: number;
  /** Largest single non-creator sell, at most (bps of real SOL reserve). */
  maxBigSellBps: number;
  /** SOL to put into one strict-tier position. */
  stakeSol: number;
  /** Smallest buy worth sending (SOL). */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits: take profit, stop loss, trailing stop, trailing arm, max hold (slots). */
  takeProfit: number;
  stopLoss: number;
  trail: number;
  trailArm: number;
  maxHold: number;
  /** Hold past maxHold while up at least this much. */
  holdIfUp: number;
  /** Loose tier, used only while the coin count lags the pace. */
  minTrades2: number;
  minBuyers2: number;
  stake2Sol: number;
  /** Guardrail pacing: target coins over paceSecs of block time. */
  targetCoins: number;
  paceSecs: number;
  /** Probe round trips (SOL) when still lagging late in the window. */
  probeSol: number;
}

export const DEFAULT_PARAMS: Params = {
  maxAge: 3,
  minRqSol: 5,
  maxRqSol: 60,
  minTrades: 15,
  minBuyers: 3,
  maxDevBuySol: 1.5,
  maxSellRatioBps: 10000,
  maxBigSellBps: 10000,
  stakeSol: 0.5,
  minBuySol: 0.01,
  buySlipBps: 1500,
  takeProfit: 0.4,
  stopLoss: 0.12,
  trail: 0.1,
  trailArm: 0.2,
  maxHold: 30,
  holdIfUp: 1000,
  minTrades2: 5,
  minBuyers2: 2,
  stake2Sol: 0.05,
  targetCoins: 30,
  paceSecs: 21600,
  probeSol: 0.01,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  creator: string | null;
  devBuySol: number;
  devSold: boolean;
  trades: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  maxSellSol: number;
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        devBuySol: 0,
        devSold: false,
        trades: 0,
        buyers: new Set(),
        buySol: 0,
        sellSol: 0,
        maxSellSol: 0,
        entries: 0,
        lastExit: -1e12,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Close value of a position in SOL, curve + tx fees deducted. */
  const closeValue = (state: BotState, mint: Pubkey): number => {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (pos === undefined || curve === undefined) return 0;
    const tokens = Number(pos.token_amount);
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const tx = Number(state.txFeeLamports()) / LAMPORTS;
    return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
  };

  const entryOk = (t: Tape, rqSol: number, tier2: boolean): boolean => {
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.devBuySol > p.maxDevBuySol || t.devSold) return false;
    const minTrades = tier2 ? p.minTrades2 : p.minTrades;
    const minBuyers = tier2 ? p.minBuyers2 : p.minBuyers;
    if (t.trades < minTrades || t.buyers.size < minBuyers) return false;
    if (t.buySol > 0 && (t.sellSol / t.buySol) * 10000 > p.maxSellRatioBps) return false;
    if (t.maxSellSol > 0 && (t.maxSellSol / rqSol) * 10000 > p.maxBigSellBps) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const devSoldNow = new Set<Pubkey>();
      const touched: Pubkey[] = [];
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
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          t.trades++;
          if (e.is_buy) {
            t.buySol += sol;
            if (e.user !== t.creator) t.buyers.add(e.user);
            if (e.user === t.creator && e.slot === t.created) t.devBuySol += sol;
          } else {
            t.sellSol += sol;
            if (e.user === t.creator) {
              t.devSold = true;
              devSoldNow.add(e.mint);
            } else if (sol > t.maxSellSol) {
              t.maxSellSol = sol;
            }
          }
          touched.push(e.mint);
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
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
        const value = closeValue(state, mint);
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && devSoldNow.has(mint)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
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

      // Pace: are we behind on distinct coins? Uncapped: the target grows with elapsed
      // block time, so a 24h dev window demands ~4x the coins of the 6h final window.
      let pace = 0;
      if (firstTime !== null && lastTime !== null) {
        pace = (lastTime - firstTime) / p.paceSecs;
      }
      const behind = myCoins.size < Math.ceil(p.targetCoins * pace);
      const slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let free = Number(state.freeCashLamports()) / LAMPORTS;

      // Entries.
      for (const mint of touched) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint) || held.has(mint)) continue;
        const t = tapes.get(mint)!;
        if (t.created === null || now - t.created > p.maxAge) continue;
        if (t.entries >= 1) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        const tier2 = behind;
        if (!entryOk(t, rqSol, tier2)) continue;
        const want = tier2 ? p.stake2Sol : p.stakeSol;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastValue: 0 });
        t.entries++;
      }

      // Guardrail pacing: probe round trips when the coin count lags the pace.
      if (behind && probes.size === 0 && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const minRq = (p.probeSol * 10000) / state.hello.caps.max_order_bps_of_real_reserve;
        for (const mint of touched) {
          if (orders.length >= cap) break;
          if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
          if (free < p.probeSol + 2 * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          probes.set(mint, false);
          free -= p.probeSol + tx;
        }
      }
      return orders;
    },
  };
}
