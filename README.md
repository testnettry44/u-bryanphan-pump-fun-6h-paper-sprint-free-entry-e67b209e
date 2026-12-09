# Pump.fun 6H Paper Sprint — crowd-sniper bot

Deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by `net_pnl`). Paper money only.

Strategy: buy tiny, only launches whose opening tape already shows a real crowd
(several distinct non-creator buyers, real buy flow, no creator dump); exit fast
on take-profit, stop, trailing stop, creator sell, or a short time limit. One buy
per coin, size capped at 1% of the real SOL reserve. Fully deterministic — no
clock, no randomness, no I/O.

Dev-window grade (official `grade-local`, process driver): **+0.4556 SOL net PnL**
(90% interval 0.116–0.818 SOL), 534 fills over 120 coins, 267 round trips,
max drawdown 1.16%, guardrails met. See `STRATEGY.md` for details.

Entry: `main.ts` (Node 22) + `strategy.ts`; `vendor/makefun-bot.ts` is the kit's
SDK shim, copied byte for byte.
