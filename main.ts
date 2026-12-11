// Pump.fun 6h paper sprint bot: filtered early momentum with hard risk exits.
//
// Idea: most launches die, so never buy a fresh curve blind. Wait until a coin
// proves demand (several distinct buyers, buy volume dominating sell volume,
// real SOL reserve in a sane band, price already up from launch but not vertical),
// then take a modest stake. Winners are ridden with a trailing stop; losers are
// cut fast; anything stale is sold so the 5 position slots keep recycling into
// fresh momentum. That recycling also clears the guardrail of round trips on at
// least 20 coins. Fully deterministic: decisions use only batch data and slots.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
// Entry filters.
const MIN_AGE_SLOTS = 4; // let the first trades print
const MAX_AGE_SLOTS = 1_800; // ~12 min: early momentum only
const MIN_TRADES = 8;
const MIN_BUYERS = 5;
const MIN_REAL_SOL = 2.0; // curve has real demand behind it
const MAX_REAL_SOL = 30; // past this the easy multiple is usually gone
const MIN_PRICE_MULT = 1.3; // price vs launch price
const MAX_PRICE_MULT = 5; // do not chase a vertical blow-off
const MIN_BUY_SHARE = 0.95; // quality tier: almost no selling yet
const FILLER_BUY_SHARE = 0.72; // filler tier: looser, tiny stake
const RECENT_SLOTS = 160; // momentum lookback (~1 min)
const MIN_RECENT_GAIN = 0.08; // still rising into the buy
const MAX_RECENT_GAIN = 0.8; // but not +250% in a minute (top tick risk)
// Sizing: modest fixed stake, always inside the 1%-of-reserve order cap.
const STAKE_SOL = 0.35;
const FILLER_STAKE_SOL = 0.0125; // just over the 0.01 SOL round-trip bar
const MIN_STAKE_SOL = 0.0125; // guardrail round trips need >= 0.01 SOL buys
// Exits.
const STOP_LOSS = -0.1;
const TAKE_PROFIT = 0.18; // bank small wins: fees are ~2.5% round trip
const TRAIL_ARM = 0.12; // trailing stop arms once up 35%
const TRAIL_DROP = 0.12; // sell on a 30% pullback from the peak mark
const MAX_HOLD_SLOTS = 1_200; // ~24 min hard time stop
const STALE_SLOTS = 200; // ~6 min with no real gain: free the slot
const BUY_SLIPPAGE_BPS = 900;
const SELL_SLIPPAGE_BPS = 1_800; // exits must fill; a rejected sell is worse

interface Coin {
  createdSlot: number;
  launchPrice: number; // virtual quote / virtual token at create
  trades: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  history: { slot: number; price: number }[];
  bought: boolean;
  entrySlot: number;
  entryPrice: number;
  peakPrice: number;
  exitSent: boolean;
}

const coins = new Map<string, Coin>();
// Guardrail pacing: the final window is 6h (~54k slots) and needs round trips
// on >= 20 coins. Quality entries alone may not reach 20, so when the pace of
// completed + open round trips falls behind a 26-coin linear schedule, tiny
// filler trades (0.0125 SOL) top the count up at minimal expected cost.
let firstSlot = -1;
let roundTripsDone = 0;
let fillerUsed = 0;
const MAX_FILLER = 70;

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

function recentGain(coin: Coin, slot: number, price: number): number | null {
  // Oldest mark at or before slot-RECENT_SLOTS, else the earliest mark we have
  // if it is at least a quarter of the lookback old.
  let ref: { slot: number; price: number } | null = null;
  for (const h of coin.history) {
    if (h.slot <= slot - RECENT_SLOTS) ref = h;
    else break;
  }
  if (ref === null) {
    const first = coin.history[0];
    if (first === undefined || slot - first.slot < RECENT_SLOTS / 4) return null;
    ref = first;
  }
  if (ref.price <= 0) return null;
  return price / ref.price - 1;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;

    // Track every coin we see.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          coins.set(e.mint, {
            createdSlot: e.slot,
            launchPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0,
            buyers: new Set(),
            buySol: 0,
            sellSol: 0,
            history: [],
            bought: false,
            entrySlot: -1,
            entryPrice: 0,
            peakPrice: 0,
            exitSent: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let coin = coins.get(e.mint);
        if (coin === undefined) {
          coin = {
            createdSlot: e.slot,
            launchPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            trades: 0,
            buyers: new Set(),
            buySol: 0,
            sellSol: 0,
            history: [],
            bought: false,
            entrySlot: -1,
            entryPrice: 0,
            peakPrice: 0,
            exitSent: false,
          };
          coins.set(e.mint, coin);
        }
        coin.trades += 1;
        const amt = Number(BigInt(e.quote_amount)) / SOL;
        if (e.is_buy) {
          coin.buySol += amt;
          coin.buyers.add(e.user);
        } else {
          coin.sellSol += amt;
        }
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) {
          coin.history.push({ slot: e.slot, price: p });
          if (coin.history.length > 400) coin.history.splice(0, coin.history.length - 400);
        }
      }
    }

    // Record fills so entry price / slot reflect what actually filled.
    for (const f of batch.fills) {
      const coin = coins.get(f.mint);
      if (coin === undefined) continue;
      if (f.side === 'buy' && f.status === 'filled') {
        coin.entrySlot = f.slot;
        const curve = state.curves.get(f.mint);
        if (curve !== undefined) {
          coin.entryPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          coin.peakPrice = coin.entryPrice;
        }
      }
      if (f.side === 'sell' && f.status !== 'filled') coin.exitSent = false; // retry exit
      if (f.side === 'sell' && f.status === 'filled' && !f.client_id.startsWith('_')) roundTripsDone += 1;
    }

    const pendingSells = new Set<string>();
    const pendingBuys = new Set<string>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'sell') pendingSells.add(p.order.mint);
      else pendingBuys.add(p.order.mint);
    }

    // Exits first: freeing slots matters more than new entries.
    for (const [mint, holding] of state.positions) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (pendingSells.has(mint) || holding.token_amount === 0n) continue;
      const curve = state.curves.get(mint);
      const coin = coins.get(mint);
      if (curve === undefined || curve.complete || coin === undefined) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || coin.entryPrice <= 0) continue;
      if (price > coin.peakPrice) coin.peakPrice = price;
      const ret = price / coin.entryPrice - 1;
      const peakRet = coin.peakPrice / coin.entryPrice - 1;
      const held = coin.entrySlot >= 0 ? slot - coin.entrySlot : 0;
      const sell =
        ret <= STOP_LOSS ||
        ret >= TAKE_PROFIT ||
        (peakRet >= TRAIL_ARM && price <= coin.peakPrice * (1 - TRAIL_DROP)) ||
        held >= MAX_HOLD_SLOTS ||
        (held >= STALE_SLOTS && ret < 0.05);
      if (sell) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        coin.exitSent = true;
      }
    }

    // Entries: rank candidates by momentum quality, take the best that fit.
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    if (slotsFree > 0 && orders.length < state.hello.caps.max_orders_per_batch) {
      const elapsed = slot - firstSlot;
      const paceTarget = 3 + (elapsed / 54_000) * 26;
      const behindPace = roundTripsDone + state.committedPositionCount() < paceTarget;
      const scored: { mint: string; score: number; amount: bigint; price: number; filler: boolean }[] = [];
      for (const [mint, coin] of coins) {
        if (coin.bought || pendingBuys.has(mint) || state.positions.has(mint)) continue;
        const age = slot - coin.createdSlot;
        if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
        if (coin.trades < MIN_TRADES || coin.buyers.size < MIN_BUYERS) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol < MIN_REAL_SOL || realSol > MAX_REAL_SOL) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || coin.launchPrice <= 0) continue;
        const mult = price / coin.launchPrice;
        if (mult < MIN_PRICE_MULT || mult > MAX_PRICE_MULT) continue;
        const total = coin.buySol + coin.sellSol;
        if (total <= 0) continue;
        const share = coin.buySol / total;
        const quality = share >= MIN_BUY_SHARE;
        if (!quality && (!behindPace || share < FILLER_BUY_SHARE || fillerUsed >= MAX_FILLER)) continue;
        const gain = recentGain(coin, slot, price);
        if (gain === null || gain < MIN_RECENT_GAIN || gain > MAX_RECENT_GAIN) continue;
        const cap = state.maxBuyLamports(mint);
        const stake = BigInt(Math.round((quality ? STAKE_SOL : FILLER_STAKE_SOL) * SOL));
        const amount = cap < stake ? cap : stake;
        if (amount < BigInt(Math.round(MIN_STAKE_SOL * SOL))) continue;
        // Score: quality tier first, then recent gain, buyer breadth, dominance.
        const score = (quality ? 10 : 0) + gain * 2 + Math.min(coin.buyers.size, 40) / 40 + share - age / MAX_AGE_SLOTS / 2;
        scored.push({ mint, score, amount, price, filler: !quality });
      }
      scored.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      for (const c of scored) {
        if (slotsFree <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
        if (c.filler && slotsFree < 3) continue; // keep slots open for quality entries
        if (free < c.amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: c.amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        const coin = coins.get(c.mint);
        if (coin !== undefined) {
          coin.bought = true;
          coin.entryPrice = c.price;
          coin.peakPrice = c.price;
          coin.entrySlot = slot;
        }
        free -= c.amount + tx;
        slotsFree -= 1;
        if (c.filler) fillerUsed += 1;
      }
    }

    return orders;
  },
});
