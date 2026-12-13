// Pure state + analytics. No network, so it is unit-testable.
const BASE_VIRTUAL_SOL = 30; // pump.fun bonding curve starts with 30 virtual SOL

class Tracker {
  constructor(cfg, now = () => Date.now()) {
    this.cfg = cfg;
    this.now = now;
    this.tokens = new Map();
    this.solUsd = null;
    this.totalLaunches = 0;
  }

  addToken(e) {
    if (!e.mint) return null;
    let t = this.tokens.get(e.mint);
    if (!t) {
      t = {
        mint: e.mint, name: e.name || '?', symbol: e.symbol || '?',
        createdAt: this.now(), lastTradeAt: this.now(),
        marketCapSol: Number(e.marketCapSol) || 0,
        liquiditySol: Math.max(0, (Number(e.vSolInBondingCurve) || BASE_VIRTUAL_SOL) - BASE_VIRTUAL_SOL),
        trades: [], alerted: false, spikeAlerted: false,
      };
      this.tokens.set(e.mint, t);
      this.totalLaunches++;
      this.evict();
      if (e.solAmount > 0 && e.traderPublicKey) {
        t.trades.push({ ts: t.createdAt, sol: Number(e.solAmount), buy: true, who: e.traderPublicKey });
      }
    }
    return t;
  }

  addTrade(e) {
    const t = this.tokens.get(e.mint);
    if (!t || !e.txType || (e.txType !== 'buy' && e.txType !== 'sell')) return null;
    const ts = this.now();
    t.trades.push({ ts, sol: Number(e.solAmount) || 0, buy: e.txType === 'buy', who: e.traderPublicKey || '' });
    t.lastTradeAt = ts;
    if (e.marketCapSol !== undefined) t.marketCapSol = Number(e.marketCapSol) || t.marketCapSol;
    if (e.vSolInBondingCurve !== undefined) {
      t.liquiditySol = Math.max(0, Number(e.vSolInBondingCurve) - BASE_VIRTUAL_SOL);
    }
    return t;
  }

  prune() {
    const cut = this.now() - this.cfg.windowMs;
    for (const [m, t] of this.tokens) {
      t.trades = t.trades.filter((x) => x.ts >= cut);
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
    const s = {
      volumeSol: sum(w), buyVolumeSol: sum(buys), sellVolumeSol: sum(w) - sum(buys),
      trades: w.length, buys: buys.length, sells: w.length - buys.length,
      uniqueBuyers: new Set(buys.map((x) => x.who)).size,
      recentBuySol: spBuySol, recentBuyRatio: spRatio,
      unusual: spikeReasons.length > 0, unusualReasons: spikeReasons,
    };
    s.qualifies = s.volumeSol >= c.minVolumeSol && t.liquiditySol >= c.minLiquiditySol &&
      s.trades >= c.minTrades && s.uniqueBuyers >= c.minUniqueBuyers;
    return s;
  }

  view(t) {
    const s = this.stats(t);
    const u = this.solUsd;
    return {
      mint: t.mint, name: t.name, symbol: t.symbol,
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
      hour: {
        launches: list.filter((x) => x.ageSec <= 3600).length,
        volumeSol: list.reduce((s, x) => s + x.volumeSol, 0),
        trades: list.reduce((s, x) => s + x.trades, 0),
        qualifying: list.filter((x) => x.qualifies).length,
        unusual: list.filter((x) => x.unusual).length,
      },
      tokens: list,
    };
  }
}
module.exports = { Tracker };
