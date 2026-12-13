// Pure state + analytics. No network, so it is unit-testable.
const { decodeToHex, encode } = require('./b58');
const BASE_VIRTUAL_SOL = 30; // pump.fun bonding curve starts with 30 virtual SOL
const SUPPLY = 1e9; // every pump.fun token has 1B supply
const toBase58 = (hex) => (/^[0-9a-f]{64}$/.test(hex) ? encode(Buffer.from(hex, 'hex')) : hex);
// Wallets arrive as base58 (PumpPortal) or hex (on-chain); store everything as hex.
const toHex = (k) => (!k ? '' : /^[0-9a-f]{64}$/.test(k) ? k : decodeToHex(k) || k);

// 0-100 activity score: volume 30, trades 20, unique buyers 20, buy pressure 15, recent buying 10,
// unusual bonus 5, smart-money bonus 5, high-risk penalty 15.
// Each part is log-scaled and capped so one huge trade cannot max the score.
const part = (v, cap) => Math.min(1, Math.log1p(Math.max(0, v)) / Math.log1p(cap));
function score(s) {
  const ratio = s.volumeSol > 0 ? Math.max(0, (s.buyRatio - 0.3) / 0.5) : 0; // 30% buys = 0, 80% = full
  const pts = 30 * part(s.volumeSol, 50) + 20 * part(s.trades, 100) + 20 * part(s.uniqueBuyers, 40) +
    15 * Math.min(1, ratio) * part(s.trades, 10) + 10 * part(s.recentBuySol, 10) + (s.unusual ? 5 : 0) + (s.smartBuyers.length ? 5 : 0) - (s.risk === 'high' ? 15 : 0);
  return Math.round(Math.max(0, Math.min(100, pts)));
}

class Tracker {
  constructor(cfg, now = () => Date.now()) {
    this.cfg = cfg;
    this.now = now;
    this.tokens = new Map();
    this.solUsd = null;
    this.totalLaunches = 0;
    this.pending = []; // trades seen on-chain before the launch event arrived
    this.smart = new Map(); // hex -> label
    for (const w of cfg.smartWallets || []) {
      const [a, b] = w.includes('=') ? w.split('=') : [null, w];
      const hex = decodeToHex((b || '').trim());
      if (hex) this.smart.set(hex, (a || b).trim().slice(0, 12));
    }
  }

  addToken(e) {
    if (!e.mint) return null;
    let t = this.tokens.get(e.mint);
    if (t) return t;
    const now = this.now();
    t = {
      mint: e.mint, name: e.name || '?', symbol: e.symbol || '?',
      createdAt: now, lastTradeAt: now,
      creator: toHex(e.traderPublicKey),
      marketCapSol: Number(e.marketCapSol) || 0,
      liquiditySol: Math.max(0, (Number(e.vSolInBondingCurve) || BASE_VIRTUAL_SOL) - BASE_VIRTUAL_SOL),
      trades: [], balances: new Map(), seen: new Set(), alerted: false, spikeAlerted: false, smartAlerted: false,
    };
    this.tokens.set(e.mint, t);
    this.totalLaunches++;
    this.evict();
    // The creator's launch buy. The same tx also appears on-chain; the signature de-duplicates the pair.
    if (e.solAmount > 0 && e.traderPublicKey) {
      this._record(t, { signature: e.signature, txType: 'buy', solAmount: e.solAmount, tokenAmount: e.initialBuy, traderPublicKey: e.traderPublicKey }, now);
    }
    // Replay on-chain trades that beat the launch event.
    for (const p of this.pending) if (p.e.mint === e.mint) this._record(t, p.e, p.ts);
    return t;
  }

  _record(t, e, ts) {
    const who = toHex(e.traderPublicKey);
    const buy = e.txType === 'buy';
    const key = e.signature ? `${e.signature}:${who}:${buy}` : null;
    if (key) { if (t.seen.has(key)) return false; t.seen.add(key); }
    const tok = Number(e.tokenAmount) || 0;
    t.trades.push({ ts, sol: Number(e.solAmount) || 0, tok, buy, who });
    if (who && tok) t.balances.set(who, (t.balances.get(who) || 0) + (buy ? tok : -tok));
    t.lastTradeAt = ts;
    if (e.marketCapSol !== undefined) t.marketCapSol = Number(e.marketCapSol) || t.marketCapSol;
    if (e.vSolInBondingCurve !== undefined) t.liquiditySol = Math.max(0, Number(e.vSolInBondingCurve) - BASE_VIRTUAL_SOL);
    return true;
  }

  addTrade(e) {
    if (!e.txType || (e.txType !== 'buy' && e.txType !== 'sell')) return null;
    const t = this.tokens.get(e.mint);
    const ts = this.now();
    if (!t) {
      this.pending.push({ ts, e });
      while (this.pending.length && this.pending[0].ts < ts - 15000) this.pending.shift();
      return null;
    }
    return this._record(t, e, ts) ? t : null;
  }

  prune() {
    const cut = this.now() - this.cfg.windowMs;
    for (const [m, t] of this.tokens) {
      t.trades = t.trades.filter((x) => x.ts >= cut);
      if (t.seen.size > 5000) t.seen.clear();
      if (t.lastTradeAt < cut && t.createdAt < cut) this.tokens.delete(m);
    }
  }

  evict() {
    if (this.tokens.size <= this.cfg.maxTracked) return;
    const sorted = [...this.tokens.values()].sort((a, b) => a.lastTradeAt - b.lastTradeAt);
    const removed = [];
    while (this.tokens.size > this.cfg.maxTracked) {
      const t = sorted.shift();
      this.tokens.delete(t.mint);
      removed.push(t.mint);
    }
    this.onEvict && this.onEvict(removed);
  }

  stats(t) {
    const now = this.now();
    const c = this.cfg;
    const w = t.trades.filter((x) => x.ts >= now - c.windowMs);
    const sp = w.filter((x) => x.ts >= now - c.spikeWindowMs);
    const sum = (a) => a.reduce((s, x) => s + x.sol, 0);
    const buys = w.filter((x) => x.buy);
    const spBuys = sp.filter((x) => x.buy);
    const spBuySol = sum(spBuys);
    const spTotal = sum(sp);
    const spRatio = spTotal > 0 ? spBuySol / spTotal : 0;
    const maxBuy = spBuys.reduce((m, x) => Math.max(m, x.sol), 0);
    const spikeReasons = [];
    if (spBuySol >= c.spikeMinBuySol && spRatio >= c.spikeMinBuyRatio && spBuys.length >= 3) {
      spikeReasons.push(`${spBuySol.toFixed(1)} SOL bought in ${c.spikeWindowMs / 60000}m (${Math.round(spRatio * 100)}% buys)`);
    }
    if (maxBuy >= c.whaleBuySol) spikeReasons.push(`whale buy ${maxBuy.toFixed(2)} SOL`);
    // Independent wallets: distinct non-creator buyers in the spike window, with no single wallet dominating.
    const byWallet = new Map();
    for (const x of spBuys) if (x.who && x.who !== t.creator) byWallet.set(x.who, (byWallet.get(x.who) || 0) + x.sol);
    const indepSol = [...byWallet.values()].reduce((a, b) => a + b, 0);
    const maxShare = indepSol > 0 ? Math.max(...byWallet.values()) / indepSol : 0;
    const independentBuyers = byWallet.size;
    if (independentBuyers >= c.minIndependentBuyers && maxShare <= c.maxBuyerShare && spRatio >= c.spikeMinBuyRatio) {
      spikeReasons.push(`${independentBuyers} independent wallets bought in ${c.spikeWindowMs / 60000}m`);
    }
    const smartBuyers = [...new Set(w.filter((x) => x.buy && this.smart.has(x.who)).map((x) => x.who))].map((h) => this.smart.get(h));
    // Holder concentration from observed trades since launch (excludes the bonding curve itself).
    const holders = [...t.balances.entries()].filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1]);
    const pct = (v) => (v / SUPPLY) * 100;
    const topHolderPct = holders.length ? pct(holders[0][1]) : 0;
    const top10Pct = pct(holders.slice(0, 10).reduce((a, [, v]) => a + v, 0));
    const creatorPct = pct(Math.max(0, t.balances.get(t.creator) || 0));
    const s = {
      independentBuyers, maxBuyerShare: maxShare, smartBuyers, topHolderPct, top10Pct, creatorPct, holders: holders.length,
      volumeSol: sum(w), buyVolumeSol: sum(buys), sellVolumeSol: sum(w) - sum(buys),
      trades: w.length, buys: buys.length, sells: w.length - buys.length,
      uniqueBuyers: new Set(buys.map((x) => x.who)).size,
      recentBuySol: spBuySol, recentBuyRatio: spRatio,
      unusual: spikeReasons.length > 0, unusualReasons: spikeReasons,
    };
    s.buyRatio = s.volumeSol > 0 ? s.buyVolumeSol / s.volumeSol : 0;
    const ageMin = (now - t.createdAt) / 60000;
    // Every filter is evaluated independently so the dashboard can show exactly which ones a token fails.
    s.checks = [
      { key: 'volume', label: 'Volume', value: s.volumeSol, min: c.minVolumeSol, unit: 'SOL', pass: s.volumeSol >= c.minVolumeSol },
      { key: 'liquidity', label: 'Liquidity', value: t.liquiditySol, min: c.minLiquiditySol, unit: 'SOL', pass: t.liquiditySol >= c.minLiquiditySol },
      { key: 'trades', label: 'Trades', value: s.trades, min: c.minTrades, unit: '', pass: s.trades >= c.minTrades },
      { key: 'buyers', label: 'Unique buyers', value: s.uniqueBuyers, min: c.minUniqueBuyers, unit: '', pass: s.uniqueBuyers >= c.minUniqueBuyers },
      { key: 'buyRatio', label: 'Buy ratio', value: s.buyRatio, min: c.minBuyRatio, unit: '', pass: s.buyRatio >= c.minBuyRatio },
      { key: 'topHolder', label: 'Top holder', value: topHolderPct, max: c.maxTopHolderPct, unit: '%', pass: topHolderPct <= c.maxTopHolderPct },
      { key: 'top10', label: 'Top 10 holders', value: top10Pct, max: c.maxTop10HolderPct, unit: '%', pass: top10Pct <= c.maxTop10HolderPct },
      { key: 'age', label: 'Age', value: ageMin, max: c.maxAgeMin, unit: 'min', pass: ageMin <= c.maxAgeMin },
    ];
    const flags = [];
    if (t.liquiditySol < c.minLiquiditySol) flags.push(`low liquidity ${t.liquiditySol.toFixed(1)} SOL`);
    if (topHolderPct > c.maxTopHolderPct) flags.push(`top holder ${topHolderPct.toFixed(0)}%`);
    if (top10Pct > c.maxTop10HolderPct) flags.push(`top 10 hold ${top10Pct.toFixed(0)}%`);
    if (creatorPct > 10) flags.push(`creator holds ${creatorPct.toFixed(0)}%`);
    if (s.trades >= 10 && s.buyRatio < 0.4) flags.push('heavy selling');
    s.riskFlags = flags;
    s.risk = flags.length >= 3 || topHolderPct > 40 || creatorPct > 30 ? 'high' : flags.length ? 'medium' : 'low';
    s.failed = s.checks.filter((k) => !k.pass).map((k) => k.key);
    s.qualifies = s.failed.length === 0;
    s.score = score(s);
    return s;
  }

  view(t) {
    const s = this.stats(t);
    const u = this.solUsd;
    return {
      mint: t.mint, name: t.name, symbol: t.symbol, creator: toBase58(t.creator),
      ageSec: Math.floor((this.now() - t.createdAt) / 1000),
      marketCapSol: t.marketCapSol, marketCapUsd: u ? t.marketCapSol * u : null,
      liquiditySol: t.liquiditySol, volumeUsd: u ? s.volumeSol * u : null,
      ...s,
    };
  }

  snapshot() {
    const list = [...this.tokens.values()].map((t) => this.view(t));
    return {
      solUsd: this.solUsd, tracked: list.length, totalLaunches: this.totalLaunches,
      topByScore: [...new Set(list.filter((x) => x.trades > 0).sort((a, b) => b.score - a.score).map((x) => x.mint))].slice(0, 10),
      failCounts: Object.fromEntries(['volume', 'liquidity', 'trades', 'buyers', 'buyRatio', 'topHolder', 'top10', 'age'].map((k) => [k, list.filter((x) => x.failed.includes(k)).length])),
      hour: {
        launches: list.filter((x) => x.ageSec <= 3600).length,
        volumeSol: list.reduce((s, x) => s + x.volumeSol, 0),
        trades: list.reduce((s, x) => s + x.trades, 0),
        qualifying: list.filter((x) => x.qualifies).length,
        unusual: list.filter((x) => x.unusual).length,
        smartMoney: list.filter((x) => x.smartBuyers.length).length,
        highRisk: list.filter((x) => x.risk === 'high').length,
      },
      tokens: list,
    };
  }
}
module.exports = { Tracker };
