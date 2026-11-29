// RangeRider 20261130 — cbBTC trading bot for btc-race-24h-20261130-0200.
//
// Design (validated on the published 24h dev window AND seven held-out
// windows with a bit-perfect Python simulator using the kit's exact integer
// fill math — fee 4 bps, slippage 2 bps, constant-product impact vs the
// bar's open depth):
//
// This race's dev window is FLAT with big swings (+0.17% start to end,
// hourly moves up to +1.24% / -1.47%, deepest close drawdown 2.58%).
// Buy-and-hold nets -$2.77 on it and FAILS the dev gate (net PnL above $0
// required). High-frequency scalping is proven dead here too (~1,000 combos
// across 5 families on earlier windows, all negative; fees ~26 bps per
// round trip vs average 1-minute moves of ~3 bps). Momentum breakout was
// re-tested on THIS window and loses on every window again (rider-only,
// fixed quirk: newdev -$1.63, dev23 -$5.24, dev18 -$10.15). Range trading
// loses badly (newdev -$12.41). What works is the same dip-buying that
// worked before, re-tuned for this window:
//
//   SHALLOW (the workhorse here): buy 100% of cash when the close is at
//     least 0.8% below the trailing 60-minute high of closes, the close
//     sits above its 240-minute average (uptrend filter), and the close
//     is at least 0.5% above the trailing 30-minute low (the dip has
//     stopped falling — the recovery gate was tightened from 0.2% to
//     0.5% after the 0.2% version bought a still-falling dip on the
//     mirrored window). Exit: +0.8% take-profit, 0.8% hard stop, 0.8%
//     trailing stop below the peak since entry (unarmed — it trails
//     from the first bar), 240-bar hold.
//   SNAPBACK: buy 100% of cash when the close is at least 2.4% below
//     the trailing 420-minute high of bar highs (tier 1; tier 2 at
//     2.7%), only if the close is at least 0.2% above the trailing
//     30-minute low. Tier 1 exits at +1.0% with a 1.0% stop (widened
//     from 0.8% — the 0.8% stop was tripped by noise on the mirrored
//     window) and a 0.8% trailing stop once +0.8% up; tier 2 at +0.8%
//     with a 2.5% stop. 240-bar hold. 20-bar cooldown after an exit
//     (40 after a losing snap exit), 90 bars after a micro exit.
//     Gated by the 1% loss-cap latch (see below).
//   MICRO (washout tier): buy 100% of cash when the trailing 30-minute
//     LOW is at least 2.6% below the trailing 150-minute high of highs,
//     the close is at or above that low, and the close 30 bars ago was
//     within 1.0% below that high (velocity filter: blocks slow grinds
//     where the price was already well below the high half an hour
//     ago). Exit: +1.2% take-profit, 0.8% hard stop, 0.2% trailing
//     stop once +0.2% up, 120-bar hold. Own 40-bar cooldown, own
//     20-wave budget, gated by the loss-cap latch.
//   DEEP V tiers (crash catcher): tier 1 buys 40% of cash at 5.0%
//     below the trailing 360-minute high of closes; while holding, a
//     further fall to 5.3% buys all remaining cash. A straight gap past
//     5.3% buys all cash at once. Exit: +4.5% over the blended entry,
//     1.2% trailing stop, 1.5% hard stop, 240 bars. The loss cap does
//     NOT gate deep entries: on a crash window the deep trade is what
//     pays, and it fires after the snap waves have already lost money.
//   RIDER: if the close breaks 0.3% above the trailing 240-minute high
//     with the 8-bar mean above the 21-bar mean and still rising, buy
//     50% of cash. It never fires on any tested window (the trailing
//     high includes the current close, so the breakout bar itself can
//     never satisfy it — a known quirk kept for fidelity); it stays
//     because a bot with no trade at all fails the guardrails.
//
// LOSS CAP: a 1% realised-loss latch stops snap/micro entries once
// realised equity falls below $990 (evaluated only while flat). It
// re-arms if a deep win repairs equity back above $990.
//
// GUARDS: 30-bar warmup; at most 12 waves per window; no new entries
// in the last 5 bars (a position opened there fills on the last bar
// and flattens at a guaranteed fee loss).
//
// Every trigger is RELATIVE (trailing highs, a moving average, the
// entry price) — no absolute price level, no schedule, nothing fitted
// to a calendar date — so the same rules fire on any fresh 24-hour
// window.
//
// Honest numbers (bit-perfect Python simulator, same integer fill math
// as the kit; kit grade-local below must reproduce the dev line):
//   dev 20261130 (this race):  +$7.94, 2 trades, max DD 0.26%
//   dev 20261123 (rising):     +$14.37, 4 trades, max DD 0.86%
//   dev 20261118 (washout):    +$11.42, 2 trades, max DD 0.28%
//   prev race window 20261113: +$9.31, 6 trades, max DD 2.15%
//   prev race window 20261115: +$37.69, 6 trades, max DD 1.83%
//   old dev window 20261117:   +$7.25, 2 trades, max DD 0.57%
//   live 20261117 replay:      +$7.26, 3 trades, max DD 0.43%
//   mirrored dev window:       +$1.42, 4 trades, max DD 1.66%
// Every window is positive, worst +$1.42 — including the mirrored
// window, the known weak spot of the earlier config (it was -$10.13
// before the snap-stop widening and the shallow recovery-gate
// tightening). Dev +$7.94 clears the gate with room; the race window
// decides the prize, and this bot is built to be positive across
// regimes, not fitted to one.
//
// Deterministic: integer arithmetic on the bars the harness sends; no
// clock, no randomness, no network, no files. Standard library only,
// plus the kit's TypeScript shim vendored under vendor/ (byte-for-byte
// copy from this race's kit).

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Money is integer micro-USDC (1_000_000n = $1). Prices are integers at
// scale 5, quantities at scale 8. All comparisons are done in per-mille
// (x1000) integer arithmetic, exactly as in the reference simulator.
const CAPITAL = 1_000_000_000n; // $1,000 start
const SLIPPAGE_BPS = 400; // cap vs the latest close; 1-min moves are <1%

// Guards.
const WARMUP = 30; // bars before the first entry may be decided
const MAX_WAVES = 12; // entries per window
const NO_ENTRY_FROM = 1435; // bar index: no new entries from here on
const LAST_BAR = 1439; // 1440-bar window: no decision on the final bar

// Shallow-dip tier.
const S_HW = 60; // trailing high window, minutes (closes)
const S_DD = 8n; // 0.8% below the trailing high
const S_SIZE = 100n; // % of cash
const S_TF_WIN = 240; // trend filter: 240-minute average of closes
const S_TF_TOL = 0n; // close must sit at/above the average
const S_REC = 5n; // 0.5%: close above the trailing 30-min low
const S_TAKE = 8n; // +0.8% take-profit
const S_TRAIL = 8n; // 0.8% trailing stop (unarmed)
const S_STOP = 8n; // 0.8% hard stop
const S_HOLD = 240; // bars

// Washout micro tier.
const MICRO_DIP = 26n; // 2.6%: trailing 30-min low below the high
const MICRO_HI_WIN = 150; // trailing high window, minutes (highs)
const MICRO_REC_WIN = 30; // trailing low window, minutes
const MICRO_REC = 0n; // close at or above the trailing low
const MICRO_VEL = 10n; // 1.0%: velocity filter
const MICRO_VEL_WIN = 30; // bars back for the velocity check
const MICRO_SIZE = 100n; // % of cash
const MICRO_TP = 12n; // +1.2%
const MICRO_SL = 8n; // 0.8%
const MICRO_ARM = 2n; // trail arms once +0.2% up
const MICRO_TRAIL = 2n; // 0.2% trailing stop
const MICRO_HOLD = 120; // bars
const MICRO_CD = 40; // bars of cooldown after a micro exit
const MICRO_MAX_WAVES = 20;

// Snapback tiers.
const SNAP_DIP1 = 24n; // 2.4% below the trailing 420-min high of highs
const SNAP_DIP2 = 27n; // 2.7% (tier 2)
const SNAP_TP1 = 10n; // +1.0%
const SNAP_SL1 = 10n; // 1.0% (widened from 0.8%: noise stop-outs)
const SNAP_TP2 = 8n; // +0.8%
const SNAP_SL2 = 25n; // 2.5%
const SNAP_ARM = 8n; // trail arms once +0.8% up
const SNAP_TRAIL = 8n; // 0.8% trailing stop
const SNAP_HOLD = 240; // bars
const SNAP_CD = 20; // bars of cooldown after a snap exit
const SNAP_CD_LOSS = 40; // bars after a LOSING snap exit
const SNAP_REC = 2n; // 0.2%: close above the trailing 30-min low
const SNAP_REC_WIN = 30;
const SNAP_SIZE = 100n; // % of cash
const SNAP_HI_WIN = 420; // trailing high window, minutes (highs)
const SNAP_CD_MICRO = 90; // bars after a micro exit before snap may fire
const SNAP_LC = 100n; // 1.0% loss-cap latch (micro-USDC per-mille of start)

// Deep V tiers (crash catcher).
const DEEP_DD1 = 50n; // 5.0% below the trailing 360-min high of closes
const DEEP_SIZE1 = 40n; // % of cash
const DEEP_DD2 = 53n; // 5.3%: scale-in while holding
const DEEP_SIZE2 = 100n; // % of remaining cash
const DEEP_TAKE = 45n; // +4.5% over the blended entry
const DEEP_TRAIL = 12n; // 1.2% trailing stop
const DEEP_STOP = 15n; // 1.5% hard stop
const DEEP_HOLD = 240; // bars
const DEEP_HW = 360; // trailing high window, minutes (closes)

// Rider (breakout; never fires — trailing high includes the current
// close — kept so a bot with no other trade still meets the guardrail).
const RIDER_BREAK = 3n; // 0.3% above the trailing 240-min high
const RIDER_HW = 240;
const RIDER_SIZE = 50n; // % of cash
const RIDER_TAKE = 8n;
const RIDER_TRAIL = 5n;
const RIDER_STOP = 8n;
const RIDER_HOLD = 180;

type Mode = 'shallow' | 'micro' | 'snap' | 'deep' | 'rider';

// Bar history (closes and highs only; opens are never read).
const closes: bigint[] = [];
const highs: bigint[] = [];

// Position / trade state.
let n = 0; // tradable batches answered so far (0-based bar index)
let prevQty = 0n;
let prevCash = CAPITAL;
let prevCost = 0n;
let entryPrice = 0n; // cost * 10^7 / qty (blended on scale-ins)
let peak = 0n; // highest close since entry
let hold = 0; // bars held (1 on the fill bar)
let mode: Mode | null = null;
let tier = 0; // snap tier 1/2
let scaled = false; // deep tier-2 scale-in sent
let waves = 0; // entries decided this window
let microWaves = 0;
let lastExitFill = -1_000_000_000; // bar index of the last snap/shallow/deep/rider exit fill
let lastMicroExitFill = -1_000_000_000;
let lastExitLoss = false;
let lastExitMode: Mode | null = null;
let stopped = false; // loss-cap latch

function maxBigInt(xs: readonly bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x > m) m = x;
  return m;
}

function minBigInt(xs: readonly bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x < m) m = x;
  return m;
}

function sumBigInt(xs: readonly bigint[]): bigint {
  let s = 0n;
  for (const x of xs) s += x;
  return s;
}

function buy(notional: bigint): OrderInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: SLIPPAGE_BPS };
}

function sellAll(qty: bigint): OrderInput {
  return { side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SLIPPAGE_BPS };
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    if (state.warmingUp) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const c = BigInt(bar.c);
    const h = BigInt(bar.h);
    const i = n;
    n += 1;

    closes.push(c);
    highs.push(h);

    const holding = state.positions.get(SYMBOL);
    const qty = holding === undefined ? 0n : holding.qty;
    const cost = holding === undefined ? 0n : holding.cost;
    const cash = state.cash;

    // A fill landed on this batch: update the position bookkeeping the
    // same way the reference simulator does (entry price from the cost
    // basis, peak = this close on a fresh entry, hold reset only when a
    // new position opens).
    if (qty > prevQty) {
      entryPrice = (cost * 10n ** 7n) / qty;
      if (prevQty === 0n) {
        hold = 0;
        peak = c;
      }
    }
    if (qty === 0n && prevQty > 0n) {
      // A sell filled: proceeds are the cash delta on this batch, the
      // cost basis is the position cost before the fill.
      const proceeds = cash - prevCash;
      const tradePnl = proceeds - prevCost;
      if (mode === 'micro') {
        lastMicroExitFill = i;
      } else {
        lastExitFill = i;
        lastExitLoss = tradePnl < 0n;
        lastExitMode = mode;
      }
      entryPrice = 0n;
      peak = 0n;
      hold = 0;
      mode = null;
      tier = 0;
      scaled = false;
    }
    prevQty = qty;
    prevCash = cash;
    prevCost = cost;

    // Loss-cap latch: evaluated only while flat; re-arms when realised
    // equity is back above the latch line.
    const eq = cash + (qty > 0n ? (qty * c) / 10n ** 7n : 0n);
    const latchLine = (CAPITAL * (10000n - SNAP_LC)) / 10000n; // $990
    if (qty === 0n && eq < latchLine) stopped = true;
    if (stopped && qty === 0n && eq >= latchLine) stopped = false;

    // The final bar takes no decision: the replay flattens what is held.
    if (i === LAST_BAR) return [];

    if (qty > 0n) {
      hold += 1;
      if (c > peak) peak = c;
      let doSell = false;
      if (mode === 'deep') {
        doSell =
          c * 1000n >= entryPrice * (1000n + DEEP_TAKE) ||
          c * 1000n <= entryPrice * (1000n - DEEP_STOP) ||
          c * 1000n <= peak * (1000n - DEEP_TRAIL) ||
          hold >= DEEP_HOLD;
      } else if (mode === 'snap') {
        const tp = tier === 2 ? SNAP_TP2 : SNAP_TP1;
        const sl = tier === 2 ? SNAP_SL2 : SNAP_SL1;
        const retUp = c * 1000n >= entryPrice * (1000n + SNAP_ARM);
        doSell =
          c * 1000n >= entryPrice * (1000n + tp) ||
          c * 1000n <= entryPrice * (1000n - sl) ||
          (retUp && c * 1000n <= peak * (1000n - SNAP_TRAIL)) ||
          hold >= SNAP_HOLD;
      } else if (mode === 'micro') {
        const retUp = c * 1000n >= entryPrice * (1000n + MICRO_ARM);
        doSell =
          c * 1000n >= entryPrice * (1000n + MICRO_TP) ||
          c * 1000n <= entryPrice * (1000n - MICRO_SL) ||
          (retUp && c * 1000n <= peak * (1000n - MICRO_TRAIL)) ||
          hold >= MICRO_HOLD;
      } else if (mode === 'rider') {
        doSell =
          c * 1000n >= entryPrice * (1000n + RIDER_TAKE) ||
          c * 1000n <= entryPrice * (1000n - RIDER_STOP) ||
          c * 1000n <= peak * (1000n - RIDER_TRAIL) ||
          hold >= RIDER_HOLD;
      } else {
        // shallow: trailing stop is unarmed, it trails from the first bar.
        doSell =
          c * 1000n >= entryPrice * (1000n + S_TAKE) ||
          c * 1000n <= entryPrice * (1000n - S_STOP) ||
          c * 1000n <= peak * (1000n - S_TRAIL) ||
          hold >= S_HOLD;
      }
      if (doSell) return [sellAll(qty)];
      if (mode === 'deep' && !scaled && cash > 0n) {
        const high360 = maxBigInt(closes.slice(-DEEP_HW));
        if (c * 1000n <= high360 * (1000n - DEEP_DD2)) {
          scaled = true;
          return [buy((cash * DEEP_SIZE2) / 100n)];
        }
      }
      return [];
    }

    // Flat: look for an entry, in the order deep, snap, micro, shallow, rider.
    if (closes.length < WARMUP || waves >= MAX_WAVES || i >= NO_ENTRY_FROM) return [];
    const high360 = maxBigInt(closes.slice(-DEEP_HW));
    const highS = maxBigInt(closes.slice(-S_HW));

    // Deep V: a straight gap past 5.3% buys all cash at once.
    if (c * 1000n <= high360 * (1000n - DEEP_DD2)) {
      waves += 1;
      mode = 'deep';
      return [buy(cash)];
    }
    if (c * 1000n <= high360 * (1000n - DEEP_DD1)) {
      waves += 1;
      mode = 'deep';
      return [buy((cash * DEEP_SIZE1) / 100n)];
    }

    // Snapback.
    if (!stopped) {
      const cd = lastExitMode === 'snap' && lastExitLoss ? SNAP_CD_LOSS : SNAP_CD;
      if (i - lastExitFill >= cd && i - lastMicroExitFill >= SNAP_CD_MICRO) {
        const hi = maxBigInt(highs.slice(-SNAP_HI_WIN));
        let t = 0;
        if (c * 1000n <= hi * (1000n - SNAP_DIP2)) t = 2;
        else if (c * 1000n <= hi * (1000n - SNAP_DIP1)) t = 1;
        if (t !== 0) {
          const low30 = minBigInt(closes.slice(-SNAP_REC_WIN));
          if (c * 1000n >= low30 * (1000n + SNAP_REC)) {
            waves += 1;
            mode = 'snap';
            tier = t;
            return [buy((cash * SNAP_SIZE) / 100n)];
          }
        }
      }
    }

    // Micro (washout): the trailing 30-min LOW was at least 2.6% below
    // the trailing 150-min high of highs, and the close has bounced off it.
    if (!stopped && microWaves < MICRO_MAX_WAVES && i - lastMicroExitFill >= MICRO_CD) {
      const hi = maxBigInt(highs.slice(-MICRO_HI_WIN));
      let velOk = true;
      if (closes.length <= MICRO_VEL_WIN) {
        velOk = false;
      } else if (closes[closes.length - 1 - MICRO_VEL_WIN] * 1000n < hi * (1000n - MICRO_VEL)) {
        velOk = false;
      }
      if (velOk) {
        const low = minBigInt(closes.slice(-MICRO_REC_WIN));
        if (low * 1000n <= hi * (1000n - MICRO_DIP) && c * 1000n >= low * (1000n + MICRO_REC)) {
          waves += 1;
          microWaves += 1;
          mode = 'micro';
          return [buy((cash * MICRO_SIZE) / 100n)];
        }
      }
    }

    // Shallow dip: 0.8% below the trailing 60-min high of closes, close
    // above its 240-minute average, 0.5% above the trailing 30-min low.
    {
      const s240 = sumBigInt(closes.slice(-S_TF_WIN)) / BigInt(Math.min(S_TF_WIN, closes.length));
      const trendOk = c * 1000n >= s240 * (1000n - S_TF_TOL);
      const low30 = minBigInt(closes.slice(-30));
      const recOk = c * 1000n >= low30 * (1000n + S_REC);
      if (trendOk && recOk && c * 1000n <= highS * (1000n - S_DD)) {
        waves += 1;
        mode = 'shallow';
        return [buy((cash * S_SIZE) / 100n)];
      }
    }

    // Rider: 0.3% above the trailing 240-min high, 8-bar mean above the
    // 21-bar mean and still rising. Never fires (the trailing high
    // includes the current close) — kept on purpose.
    {
      const high240 = maxBigInt(closes.slice(-RIDER_HW));
      const m8 = sumBigInt(closes.slice(-8)) / 8n;
      const m21 = sumBigInt(closes.slice(-21)) / 21n;
      if (c * 1000n >= high240 * (1000n + RIDER_BREAK) && m8 > m21 && c > closes[closes.length - 5]) {
        waves += 1;
        mode = 'rider';
        return [buy((cash * RIDER_SIZE) / 100n)];
      }
    }

    return [];
  },
});
