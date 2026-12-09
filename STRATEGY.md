# Strategy — Crowd sniper (pump.fun 6h paper sprint)

## What the dev window shows

The kit's dev window (1,222 coins, 128,058 events, 24h): almost every coin dies flat,
but a small set of launches explodes in its first seconds. Momentum chasing and dip
buying lose on this window (house pilot momentum: −9.39 SOL, drawdown 95%); buying
explosive launches tiny and exiting fast is the only shape that came close to breakeven
or better.

## Entry (strict tier)

A coin no older than 3 slots since its CreateEvent, real SOL reserve 5–60 SOL, whose
opening tape already shows ≥ 15 trades from ≥ 3 distinct non-creator wallets, whose
creator bought ≤ 1.5 SOL in the create slot and has not sold. One buy per coin, sized to
the smaller of 0.5 SOL and the 1%-of-real-reserve per-reply cap (so every round trip is
≥ 0.01 SOL). Loosening the entry filters was swept and loses money (minTrades 8: −0.08
SOL; minTrades 5: −0.57 SOL; minTrades 3: −1.07 SOL), so the strict filter is the alpha.

## Exit

Whole position on the first of +40% take-profit, −12% stop loss, a 10% trailing stop
from the best close value once +20% up, a creator sell, or a 30-slot time limit.

## Guardrails

The run needs ≥ 20 distinct mints with round trips ≥ 0.01 SOL and max drawdown ≤ 50%.
The final window is only 6h (~1/4 of the dev window), so a second, looser tier
(≥ 5 trades, ≥ 2 buyers, 0.05 SOL) and tiny 0.01 SOL probe round trips keep the coin
count on pace (target 30 coins per 6h of block time, uncapped pace). The loose tier
costs a little PnL but keeps every 6h quarter above 30 coins on the dev window.

## Measured (local engine port, dev window)

| config | net PnL | fills | coins | trips | wins | max DD |
| --- | --- | --- | --- | --- | --- | --- |
| shipped defaults | +0.368 SOL | 562 | 120 | 281 | 20 | 1.2% |

Per-6h-quarter coins: 30/33/33/33. Net PnL ex-top-3 coins: +0.121 SOL. At 2x fees:
+0.090 SOL. House pilot momentum on the same window: −9.387 SOL, drawdown 95%.
House pilot sniper: −0.490 SOL. Local practice is a hint only — the server score is
the only score, and the final window is a different 6 hours of data recorded after
entries close.

## Determinism

No clock, no randomness, no I/O. Iteration only over insertion-ordered Maps fed by the
batch stream. The grader executes the entry twice; the two action logs must match
byte for byte.
