// Pure state + analytics. No network, so it is unit-testable.
const { decodeToHex, encode } = require('./b58');
const { WalletBook } = require('./wallets');
const { analyze, LEVELS } = require('./levels');
const BASE_VIRTUAL_SOL = 30; // pump.fun bonding curve starts with 30 virtual SOL
const SUPPLY = 1e9; // every pump.fun token has 1B supply
const toBase58 = (hex) => (/^[0-9a-f]{64}$/.test(hex) ? encode(Buffer.from(hex, 'hex')) : hex);
// Wallets arrive as base58 (PumpPortal) or hex (on-chain); store everything as hex.
const toHex = (k) => (!k ? '' : /^[0-9a-f]{64}$/.test(k) ? k : decodeToHex(k) || k);

// 0-100 activity score. Each part is log-scaled and capped so one huge trade cannot max the score.
// Parts: volume 30, trades 20, unique buyers 20, buy pressure 15, recent buying 10, unusual 5, smart money 5, high-risk -15.
const part = (v, cap) => Math.min(1, Math.log1p(Math.max(0, v)) / Math.log1p(cap));
function scoreParts(s) {
  const ratio = s.volumeSol > 0 ? Math.max(0, (s.buyRatio - 0.3) / 0.5) : 0; // 30% buys = 0, 80% = full
  const P = (label, max, pts, detail) => ({ label, max, points: Math.round(pts * 10) / 10, detail });
  return [
    P('Volume', 30, 30 * part(s.volumeSol, 50), `${s.volumeSol.toFixed(1)} SOL (full marks at 50)`),
    P('Trades', 20, 20 * part(s.trades, 100), `${s.trades} trades (full at 100)`),
    P('Unique buyers', 20, 20 * part(s.uniqueBuyers, 40), `${s.uniqueBuyers} buyers (full at 40)`),
    P('Buy pressure', 15, 15 * Math.min(1, ratio) * part(s.trades, 10), `${Math.round(s.buyRatio * 100)}% of volume is buys (0 at 30%, full at 80%)`),
    P('Recent buying', 10, 10 * part(s.recentBuySol, 10), `${s.recentBuySol.toFixed(1)} SOL bought in last 5m (full at 10)`),
    P('Unusual buying', 5, s.unusual ? 5 : 0, s.unusual ? s.unusualReasons.join('; ') : 'none'),
    P('Smart money', 5, s.smartBuyers.length ? 5 : 0, s.smartBuyers.length ? s.smartBuyers.join(', ') : 'none'),
    P('Risk penalty', 0, s.risk === 'high' ? -15 : 0, s.risk === 'high' ? s.riskFlags.join('; ') : `risk ${s.risk}`),
  ];
}
function score(parts) {
  return Math.round(Math.max(0, Math.min(100, parts.reduce((a, p) => a + p.points, 0))));
}

class Tracker {
  constructor(cfg, now = () => Date.now()) {
    this.cfg = cfg;
    this.now = now;
    this.tokens = new Map();
    this.solUsd = null;
    this.totalLaunches = 0;
    this.pending = []; // trades seen on-chain before the launch event arrived
    this.wallets = new WalletBook(cfg);
    this.smart = new Map(); // hex -> label (configured wallets)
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
      mint: e.mint, name: (e.name || '').trim() || '?', symbol: (e.symbol || '').trim() || '?',
      createdAt: now, detectedAt: now, createSig: e.signature || null, lastTradeAt: now, series: [], stages: {}, stageAlerted: {},
      creator: toHex(e.traderPublicKey), curve: e.bondingCurveKey || '', uri: e.uri || '', pool: e.pool || 'pump',
      vTok: Number(e.vTokensInBondingCurve) || 1073e6, mayhem: !!e.is_mayhem_mode, metaTries: 0, peakLiq: 0, finalized: false, pos: new Map(),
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
    t.trades.push({ ts, sol: Number(e.solAmount) || 0, tok, buy, who, slot: e.slot || 0 });
    if (who && tok) t.balances.set(who, (t.balances.get(who) || 0) + (buy ? tok : -tok));
    if (who) {
      let p = t.pos.get(who);
      if (!p) { p = { in: 0, out: 0, firstTs: ts, firstSig: buy ? e.signature || null : null, bought: 0, sold: 0, sellSig: null, sellTs: 0 }; t.pos.set(who, p); }
      if (buy) { p.in += Number(e.solAmount) || 0; p.bought += tok; if (!p.firstSig) p.firstSig = e.signature || null; }
      else { p.out += Number(e.solAmount) || 0; p.sold += tok; p.sellSig = e.signature || p.sellSig; p.sellTs = ts; }
    }
    t.lastTradeAt = ts;
    if (e.marketCapSol !== undefined) t.marketCapSol = Number(e.marketCapSol) || t.marketCapSol;
    if (e.vTokenReserves !== undefined) t.vTok = Number(e.vTokenReserves);
    if (e.realSolReserves !== undefined) t.liquiditySol = Math.max(0, Number(e.realSolReserves));
    else if (e.vSolInBondingCurve !== undefined) t.liquiditySol = Math.max(0, Number(e.vSolInBondingCurve) - BASE_VIRTUAL_SOL);
    if (t.liquiditySol > t.peakLiq) t.peakLiq = t.liquiditySol;
    const a = (ts - t.createdAt) / 1000, ls = t.series[t.series.length - 1];
    if (!ls || a - ls.a >= 1) { t.series.push({ a, liq: t.liquiditySol, mcap: t.marketCapSol }); if (t.series.length > 400) t.series.shift(); }
    else { ls.liq = t.liquiditySol; ls.mcap = t.marketCapSol; }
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
      if (this.now() - t.createdAt >= (this.cfg.walletFinalizeMin || 60) * 60000) this.finalize(t);
      if (t.lastTradeAt < cut && t.createdAt < cut) { this.finalize(t); this.tokens.delete(m); }
    }
  }

  // Turn each wallet's position in a token into a recorded win/loss (once per token).
  finalize(t) {
    if (t.finalized) return;
    t.finalized = true;
    const c = this.cfg, price = t.marketCapSol / SUPPLY;
    for (const [who, p] of t.pos) {
      if (who === t.creator || p.in < c.walletMinPositionSol) continue;
      const hold = Math.max(0, t.balances.get(who) || 0) * price;
      const net = p.out + hold - p.in;
      // Exit quality: only the sold portion counts, against its proportional cost.
      const soldFrac = p.bought > 0 ? Math.min(1, p.sold / p.bought) : 0;
      const realised = p.out - p.in * soldFrac;
      const exited = soldFrac >= 0.5;
      const profitExit = exited && p.in * soldFrac > 0 && realised / (p.in * soldFrac) >= c.walletWinReturn;
      this.wallets.record(who, {
        mint: t.mint, symbol: t.symbol, in: p.in, net, win: net / p.in >= c.walletWinReturn, early: p.firstTs - t.createdAt <= c.walletEarlySec * 1000,
        out: p.out, realised, exited, profitExit, entrySec: Math.max(0, Math.round((p.firstTs - t.createdAt) / 1000)), buySig: p.firstSig, sellSig: exited ? p.sellSig : null, at: this.now(),
      });
    }
    t.pos = new Map();
  }

  // Freeze each level's analysis once the token is old enough. Returns tokens that just got a new level.
  advance() {
    const now = this.now(), out = [];
    for (const t of this.tokens.values()) {
      let hit = false;
      for (const L of [1, 2, 3]) {
        if (!t.stages[L] && now - t.createdAt >= LEVELS[L].windowSec * 1000) { t.stages[L] = analyze(t, L, now, toBase58); hit = true; }
      }
      if (hit) out.push(t);
    }
    return out;
  }
  levelsOf(t) {
    const now = this.now(), age = now - t.createdAt, o = {};
    for (const L of [1, 2, 3]) {
      if (t.stages[L]) o[L] = t.stages[L];
      else if (age < LEVELS[L].windowSec * 1000 && (L === 1 || age >= LEVELS[L - 1].windowSec * 1000)) o[L] = analyze(t, L, now, toBase58);
    }
    return o;
  }

  // Compact rows for every token in the first 5 minutes, banded by current age (for the live scanner view).
  scanner() {
    const now = this.now(), rows = [];
    for (const t of this.tokens.values()) {
      const ageMs = now - t.createdAt;
      if (ageMs >= 300000) continue;
      const band = ageMs < 10000 ? 1 : ageMs < 60000 ? 2 : 3;
      const s = this.stats(t), lv = this.levelsOf(t)[band];
      const bs = (a, b) => t.trades.filter((x) => x.buy && x.who !== t.creator && x.ts > now - b && x.ts <= now - a).reduce((q, x) => q + x.sol, 0);
      const recent = bs(0, 30000), prior = bs(30000, 60000);
      const net30 = t.trades.filter((x) => x.who !== t.creator && x.ts > now - 30000).reduce((q, x) => q + (x.buy ? x.sol : -x.sol), 0);
      const trend = recent < 0.05 && prior < 0.05 ? 'none' : recent > prior * 1.2 && recent >= 0.2 ? 'rising' : prior >= 0.2 && recent < prior * 0.5 ? 'fading' : 'steady';
      rows.push({
        mint: t.mint, name: t.name === '?' ? `Unnamed ${t.mint.slice(0, 4)}…` : t.name, symbol: t.symbol === '?' ? t.mint.slice(0, 4) : t.symbol,
        ageSec: Math.floor(ageMs / 1000), detectedAt: t.detectedAt, band,
        marketCapSol: t.marketCapSol, marketCapUsd: this.solUsd ? t.marketCapSol * this.solUsd : null, liquiditySol: t.liquiditySol, volumeSol: s.volumeSol, uniqueBuyers: s.uniqueBuyers,
        buys: s.buys, sells: s.sells, buyRatio: s.buyRatio, momentum: { recentBuySol: recent, priorBuySol: prior, net30Sol: net30, trend },
        opportunity: lv.opportunity, levelMomentum: lv.momentum, suspicion: lv.suspicion, verdict: lv.verdict, live: !lv.frozen,
        qualifies: s.qualifies, failed: s.failed, risk: s.risk,
        warnings: [...s.riskDetail.map((r) => ({ level: r.level, text: r.text })), ...lv.suspicionReasons.map((x) => ({ level: 'warn', text: x }))],
      });
    }
    return rows.sort((a, b) => b.opportunity - a.opportunity || a.ageSec - b.ageSec);
  }

  // Tokens whose liquidity drop should be confirmed against the chain.
  chainCheckList(maxAge = 30000) {
    return [...this.tokens.values()].filter((t) => t.curve && t.peakLiq >= 10 && t.liquiditySol < t.peakLiq * 0.25 && (!t.chain || Date.now() - t.chain.checkedAt > maxAge));
  }

  evict() {
    if (this.tokens.size <= this.cfg.maxTracked) return;
    const sorted = [...this.tokens.values()].sort((a, b) => a.lastTradeAt - b.lastTradeAt);
    const removed = [];
    while (this.tokens.size > this.cfg.maxTracked) {
      const t = sorted.shift();
      if (this.now() - t.createdAt >= 10 * 60000) this.finalize(t);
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
    const smartBuyers = [...new Set(w.filter((x) => x.buy).map((x) => x.who))]
      .map((h) => this.smart.get(h) || (this.wallets.successful(h) ? 'auto:' + toBase58(h).slice(0, 4) : null)).filter(Boolean);
    // Evidence for every wallet we label: its history and this token's own entry transaction.
    const smartDetail = [];
    for (const h of new Set(buys.map((x) => x.who))) {
      const cfgLabel = this.smart.get(h), hist = this.wallets.successful(h);
      if (!cfgLabel && !hist) continue;
      const p = t.pos.get(h), w = this.wallets.get(h);
      smartDetail.push({
        addr: toBase58(h), source: cfgLabel ? 'configured' : 'history', label: cfgLabel || null,
        tokens: w ? w.tokens : 0, winRate: w && w.tokens ? w.wins / w.tokens : null, netSol: w ? w.netSol : null, profitExits: w ? w.profitExits || 0 : 0,
        boughtSol: p ? p.in : 0, soldSol: p ? p.out : 0, entrySec: p ? Math.round((p.firstTs - t.createdAt) / 1000) : null, buySig: p ? p.firstSig : null,
      });
    }
    const provenBuyers = smartDetail.filter((x) => x.source === 'history').length;
    const smartCluster = provenBuyers >= (c.smartClusterMin || 2);
    // Holder concentration from observed trades since launch (excludes the bonding curve itself).
    const holders = [...t.balances.entries()].filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1]);
    const pct = (v) => (v / SUPPLY) * 100;
    const topHolderPct = holders.length ? pct(holders[0][1]) : 0;
    const top10Pct = pct(holders.slice(0, 10).reduce((a, [, v]) => a + v, 0));
    const creatorPct = pct(Math.max(0, t.balances.get(t.creator) || 0));
    // Integrity check: tokens that left the bonding curve = 1,073M virtual - current virtual reserve.
    // If the wallets we saw hold less than that, we missed trades and holder % is a lower bound.
    const outside = 1073e6 - t.vTok;
    const seenHeld = holders.reduce((a, [, v]) => a + v, 0);
    // Coverage = how closely the wallets we saw add up to what left the curve (1 = exact, 0 = unrelated).
    // Missed trades (a dropped websocket frame) make it fall; so do token transfers we cannot see.
    const holderCoverage = outside < 1e6 ? (seenHeld > 1e6 ? 0 : 1) : Math.max(0, 1 - Math.abs(seenHeld - outside) / outside);
    const holderDataOk = holderCoverage >= c.minHolderCoverage;
    const s = {
      topHolderAddr: holders.length ? toBase58(holders[0][0]) : null, holderCoverage, holderDataOk, independentBuyers, maxBuyerShare: maxShare, smartBuyers, smartDetail, provenBuyers, smartCluster, topHolderPct, top10Pct, creatorPct, holders: holders.length,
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
      { key: 'topHolder', label: 'Top holder', value: topHolderPct, max: c.maxTopHolderPct, unit: '%', unverified: !holderDataOk, pass: topHolderPct <= c.maxTopHolderPct || (!holderDataOk && !c.requireHolderData) },
      { key: 'top10', label: 'Top 10 holders', value: top10Pct, max: c.maxTop10HolderPct, unit: '%', unverified: !holderDataOk, pass: top10Pct <= c.maxTop10HolderPct || (!holderDataOk && !c.requireHolderData) },
      { key: 'age', label: 'Age', value: ageMin, max: c.maxAgeMin, unit: 'min', pass: ageMin <= c.maxAgeMin },
    ];
    // Risk reasons, each from observed on-chain data. level: severe (can make a token high risk alone),
    // warn (two together make it high risk), info (context only, never raises the level).
    const R = [];
    const young = now - t.createdAt < 120000;
    if (holderDataOk) {
      if (topHolderPct > 40) R.push({ level: 'severe', text: `one wallet holds ${topHolderPct.toFixed(0)}% of supply` });
      else if (topHolderPct > c.maxTopHolderPct) R.push({ level: 'warn', text: `top holder ${topHolderPct.toFixed(0)}% (limit ${c.maxTopHolderPct}%)` });
      if (top10Pct > c.maxTop10HolderPct) R.push({ level: 'warn', text: `top 10 hold ${top10Pct.toFixed(0)}% (limit ${c.maxTop10HolderPct}%)` });
      if (creatorPct > 30) R.push({ level: 'severe', text: `creator still holds ${creatorPct.toFixed(0)}% of supply` });
      else if (creatorPct > 10) R.push({ level: 'warn', text: `creator holds ${creatorPct.toFixed(0)}% of supply` });
    }
    // A liquidity drop is only "severe" once the curve account on chain confirms it (see index.js verifier).
    if (t.peakLiq >= 10 && t.liquiditySol < t.peakLiq * 0.25) {
      const ch = t.chain, d = `liquidity fell from ${t.peakLiq.toFixed(0)} to ${t.liquiditySol.toFixed(1)} SOL`;
      if (!ch) R.push({ level: 'warn', text: `${d} (not yet checked on-chain)` });
      else if (ch.complete) R.push({ level: 'info', text: `${d}: curve completed on chain, token graduated to an AMM pool (not a rug)` });
      else if (ch.realSol !== null && ch.realSol < t.peakLiq * 0.25) R.push({ level: 'severe', text: `${d}, confirmed on-chain: curve holds ${ch.realSol.toFixed(2)} SOL (sell-off or rug)` });
      else R.push({ level: 'info', text: `${d} in scanner data, but chain shows ${ch.realSol === null ? 'no live curve' : ch.realSol.toFixed(1) + ' SOL'}: drop not confirmed` });
    }
    if (s.trades >= 10 && s.buyRatio < 0.4) R.push({ level: 'warn', text: `heavy selling: ${Math.round((1 - s.buyRatio) * 100)}% of volume is sells` });
    if (t.liquiditySol < c.minLiquiditySol && !young) R.push({ level: 'info', text: `low liquidity ${t.liquiditySol.toFixed(1)} SOL` });
    if (!holderDataOk) R.push({ level: 'info', text: `holder data unreliable (${Math.round(holderCoverage * 100)}% match, trades missed)` });
    if (t.mayhem) R.push({ level: 'info', text: 'mayhem-mode token (AI agent holds ~half the supply)' });
    s.riskDetail = R;
    s.riskFlags = R.map((r) => r.text);
    s.risk = R.some((r) => r.level === 'severe') || R.filter((r) => r.level === 'warn').length >= 2 ? 'high' : R.length ? 'medium' : 'low';
    s.failed = s.checks.filter((k) => !k.pass).map((k) => k.key);
    s.qualifies = s.failed.length === 0;
    s.scoreParts = scoreParts(s);
    s.score = score(s.scoreParts);
    return s;
  }

  view(t) {
    const s = this.stats(t);
    const u = this.solUsd;
    return {
      mint: t.mint, name: t.name, symbol: t.symbol,
      displayName: t.name === '?' ? `Unnamed ${t.mint.slice(0, 4)}…` : t.name, displaySymbol: t.symbol === '?' ? t.mint.slice(0, 4) : t.symbol, creator: toBase58(t.creator), curve: t.curve, chain: t.chain || null, detectedAt: t.detectedAt, createSig: t.createSig, levels: this.levelsOf(t), peakLiquiditySol: t.peakLiq, lastTradeAgoSec: Math.floor((this.now() - t.lastTradeAt) / 1000), topHolderAddr: s.topHolderAddr, uri: t.uri, nameResolved: t.name !== '?' && t.symbol !== '?', mayhem: t.mayhem,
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
      wallets: this.wallets.counts(),
      highRisk: list.filter((x) => x.risk === 'high').sort((a, b) => b.score - a.score).map((x) => x.mint),
      hour: {
        launches: list.filter((x) => x.ageSec <= 3600).length,
        volumeSol: list.reduce((s, x) => s + x.volumeSol, 0),
        trades: list.reduce((s, x) => s + x.trades, 0),
        qualifying: list.filter((x) => x.qualifies).length,
        unusual: list.filter((x) => x.unusual).length,
        smartMoney: list.filter((x) => x.smartBuyers.length).length,
        highRisk: list.filter((x) => x.risk === 'high').length,
      },
      levels: Object.fromEntries([1, 2, 3].map((L) => [L, list.filter((x) => x.levels[L] && (x.levels[L].metrics.buyers > 0 || !x.levels[L].frozen))
        .map((x) => ({ mint: x.mint, displayName: x.displayName, displaySymbol: x.displaySymbol, ageSec: x.ageSec, detectedAt: x.detectedAt, ...x.levels[L] }))
        .sort((a, b) => b.opportunity - a.opportunity).slice(0, 40)])),
      tokens: list,
    };
  }
}
module.exports = { Tracker };
