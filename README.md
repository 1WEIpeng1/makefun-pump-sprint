# makefun-pump-sprint

[![make.fun · Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/1WEIpeng1/makefun-pump-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/1WEIpeng1/makefun-pump-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for make.fun's "Pump.fun 6h Paper Sprint: Free Entry Trading Bot Arena" bounty ($2 prize pool), on the `pumpfun-replay/v2` harness with 10 SOL of paper money.

## Strategy

Most launches die, so the bot never buys a fresh curve blind. Two tiers:

- **Quality tier** — a coin must prove demand first: at least 8 trades from 5+ distinct buyers, buy volume at least 95% of all volume (almost nobody selling yet), real SOL reserve between 2 and 30, price 1.3x–5x its launch price, and still rising over the last ~160 slots without going vertical. Stake up to 0.35 SOL, always inside the 1%-of-reserve order cap.
- **Filler tier** — the guardrail needs round trips on at least 20 coins in a 6-hour window. When the pace of completed plus open round trips falls behind a 26-coin schedule, tiny 0.0125 SOL trades on looser momentum candidates top the count up at minimal cost, never taking the last slots reserved for quality entries.

Exits are mechanical and fast: take profit at +18%, stop loss at -10%, a trailing stop that arms at +12% and sells on a 12% pullback from the peak, a stale exit after ~200 slots without a real gain, and a hard time stop. Fees are about 2.5% round trip, so banking small wins beats riding round trips to zero. On the kit's dev window the bot finished at -0.19 SOL over 86 round trips with 2.0% max drawdown (an earlier momentum-chasing version lost -2.06 SOL; the filters and fast exits are what changed).

## Run it

```sh
node main.ts
```

The grader runs it as `node /bot/main.ts` and speaks the `agent-fun/replay/v2` protocol over stdin/stdout; `vendor/makefun-bot.ts` is the kit's SDK shim, vendored byte for byte. Decisions use only batch data and slots — no clock, no randomness — so two executions produce identical action logs.

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
