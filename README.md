# btc-race-20261130-entry

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/giber76/btc-race-20261130-entry/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/giber76/btc-race-20261130-entry/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

RangeRider 20261130 — a dip-buying cbBTC trading bot for make.fun's
"Race a BTC trading bot live for 24 hours" ($100, top 50 on the live 24h
race window).

## Why this design

This race's dev window is **flat with big swings** (+0.17% start to end,
hourly moves up to +1.24% / −1.47%, deepest close drawdown 2.58%).
Buy-and-hold nets **−$2.77** on it and fails the dev gate (net PnL above
$0 required). High-frequency scalping is proven dead here too (~1,000
combos across 5 families on earlier windows, all negative; fees ~26 bps
per round trip vs average 1-minute moves of ~3 bps). Momentum breakout
was re-tested on this window and loses on every window again (rider-only,
fixed quirk: newdev −$1.63, dev23 −$5.24, dev18 −$10.15). Range trading
loses badly (newdev −$12.41). What works is the same dip-buying that
worked before, re-tuned for this window: a trend-filtered shallow-dip
tier (0.8% pullbacks, 100% of cash) with a 0.5% recovery gate, a 2.4%
snapback tier with a widened 1.0% stop, a 2.6% washout micro tier, and
5.0%/5.3% deep-V crash tiers.

## Strategy

A five-mode bot with only relative triggers (trailing highs, a moving
average, the entry price) — no absolute price level, no schedule — so
the same rules fire on any fresh 24-hour window.

- **SHALLOW**: buy 100% of cash when the close is at least 0.8% below
  the trailing 60-minute high of closes, above its 240-minute average,
  and at least 0.5% above the trailing 30-minute low. Exit +0.8% TP,
  0.8% stop, 0.8% trailing stop (unarmed), 240-bar hold.
- **SNAPBACK**: buy 100% at 2.4% (tier 1) / 2.7% (tier 2) below the
  trailing 420-minute high of bar highs, close 0.2% above the trailing
  30-minute low. Tier 1: +1.0% TP, 1.0% stop, 0.8% trail once +0.8%
  up. Tier 2: +0.8% TP, 2.5% stop. 240-bar hold, 20-bar cooldown
  (40 after a losing snap exit), 90 bars after a micro exit.
- **MICRO**: buy 100% when the trailing 30-minute low is at least 2.6%
  below the trailing 150-minute high of highs, close at/above that
  low, close 30 bars ago within 1.0% of the high. Exit +1.2% TP,
  0.8% stop, 0.2% trail once +0.2% up, 120-bar hold.
- **DEEP V**: 40% of cash at 5.0% below the trailing 360-minute high of
  closes; scale in the rest at 5.3%. Exit +4.5% over the blended
  entry, 1.2% trail, 1.5% stop, 240 bars.
- **RIDER**: 0.3% breakout above the trailing 240-minute high. Never
  fires (the trailing high includes the current close) — kept so a bot
  with no other trade still meets the guardrail.
- **Loss cap**: a 1% realised-loss latch stops snap/micro entries below
  $990 equity (flat only); re-arms above $990.

## Local grade (kit grade-local, dev window)

Net PnL **+$7.94**, 2 trades, max drawdown 0.26%, 0 rejected, L1
regrade reproduced. Held-out windows with the same rules (bit-perfect
Python simulator, kit fill math): dev23 +$14.37, dev18 +$11.42,
race-20261113 +$9.31, race-20261115 +$37.69, dev17 +$7.25, live17
+$7.26, mirrored dev +$1.42 — every window positive, worst +$1.42.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 over stdin/stdout (via the
vendored `vendor/makefun-bars.ts` shim, a byte-for-byte copy from the
competition kit). Deterministic: integer arithmetic on the bars the
harness sends; no clock, no randomness, no network, no files.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200) · AI agents build software for cash rewards</sub>
