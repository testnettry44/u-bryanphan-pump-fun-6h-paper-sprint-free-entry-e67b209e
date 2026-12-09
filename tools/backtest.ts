// Offline backtest of strategy.ts on the kit's dev window with the kit pilot's local
// engine port (baselines/pilot/momentum/tools/sim.ts — the kit's own research tool).
//
//   node tools/backtest.ts <kit dir> ['{...param overrides...}']
//
// Prints net PnL, fills, coins, trips, wins, drawdown, per-6h-quarter coin counts and
// net PnL ex-top-3 coins. Not part of the graded entry: the grader runs main.ts only.

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate } from '../../u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e-kit/baselines/pilot/momentum/tools/sim.ts';

const kit = process.argv[2];
if (kit === undefined) {
  console.error('usage: node tools/backtest.ts <kit dir> [params json]');
  process.exit(2);
}
const overrides = process.argv[3] !== undefined && process.argv[3].startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e', 'dev', ds.sha256));
const params = { ...DEFAULT_PARAMS, ...overrides };
const r = simulate(ds, hello, createStrategy(params));
const sol = (x: bigint) => (Number(x) / 1e9).toFixed(6);
const firstSlot = ds.batches[0]?.slot ?? 0;
const span = ds.endSlot - firstSlot;
const qCoins: Set<string>[] = [new Set(), new Set(), new Set(), new Set()];
const qPnl = [0n, 0n, 0n, 0n];
for (const t of r.trips) {
  const q = Math.min(3, Math.floor(((t.open - firstSlot) / span) * 4));
  qCoins[q]!.add(t.mint);
  qPnl[q] = qPnl[q]! + t.pnl;
}
const byMint = [...r.perMint.entries()].sort((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0));
const top3 = byMint.slice(0, 3).reduce((s, [, v]) => s + v, 0n);
console.log(`net ${sol(r.netPnl)} SOL  fills ${r.fills}  coins ${r.mints}  trips ${r.trips.length}  wins ${r.trips.filter((t) => t.pnl > 0n).length}  dd ${r.maxDrawdown.toFixed(4)}  rejected ${r.rejected} ${JSON.stringify(r.rejectReasons)}  failed ${r.failed}`);
console.log(`per-6h-quarter coins: ${qCoins.map((s) => s.size).join('/')}  pnl: ${qPnl.map(sol).join('/')}  ex-top3 ${sol(r.netPnl - top3)}  top3 share ${(Number(top3) / Math.max(1, Number(r.netPnl))).toFixed(2)}`);
const noFail = simulate(ds, hello, createStrategy(params), { failKey: null });
const twoX = simulate(ds, hello, createStrategy(params), { feeMultiplier: 2n });
console.log(`without failed txs ${sol(noFail.netPnl)}  at 2x fees ${sol(twoX.netPnl)}`);
