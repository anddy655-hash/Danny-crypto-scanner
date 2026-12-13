// Early-detection levels. Pure functions over a token's recorded trades (no network).
// L1 ultra early (first 10s), L2 early momentum (first 60s), L3 confirmed momentum (first 5 min).
const SUPPLY = 1e9;
const LEVELS = {
  1: { name: 'Ultra early', windowSec: 10 },
  2: { name: 'Early momentum', windowSec: 60 },
  3: { name: 'Confirmed momentum', windowSec: 300 },
};
const part = (v, cap) => Math.min(1, Math.log1p(Math.max(0, v)) / Math.log1p(cap));
const lin = (v, full) => Math.max(0, Math.min(1, v / full));
const sum = (a) => a.reduce((s, x) => s + x, 0);
const P = (label, max, pts, detail) => ({ label, max, points: Math.round(pts * 10) / 10, detail });
const pushR = (R, pts, text) => R.push({ pts, text });

// Wallets that look coordinated: bought in the same slot (or the same 400ms when no slot is known),
// or put in near-identical amounts. Returns the wallets, why, and their share of buy volume.
function findBundle(buys, t) {
  const groups = new Map();
  for (const x of buys) {
    if (x.ts - t.createdAt > 10000) continue;
    const k = x.slot ? 's' + x.slot : 'm' + Math.floor(x.ts / 400);
    if (!groups.has(k)) groups.set(k, new Map());
    const g = groups.get(k); g.set(x.who, (g.get(x.who) || 0) + x.sol);
  }
  let best = null;
  for (const [k, g] of groups) if (g.size >= 3 && (!best || g.size > best.wallets.size)) best = { key: k, wallets: g, why: `${g.size} wallets bought in the same ${k[0] === 's' ? 'block' : '0.4s'}` };
  // Near-identical amounts only count when the buys are also within 2 seconds of each other.
  const first = new Map();
  for (const x of buys) if (x.ts - t.createdAt <= 10000 && !first.has(x.who)) first.set(x.who, x);
  const fx = [...first.values()].filter((x) => x.sol > 0);
  let sim = null;
  for (const a of fx) {
    const near = fx.filter((x) => Math.abs(x.sol - a.sol) <= a.sol * 0.03 && Math.abs(x.ts - a.ts) <= 2000);
    if (near.length >= 3 && (!sim || near.length > sim.length)) sim = near.map((x) => [x.who, x.sol]);
  }
  const wallets = new Map(best ? best.wallets : []);
  if (sim) for (const [w, v] of sim) if (!wallets.has(w)) wallets.set(w, v);
  const total = sum(buys.map((x) => x.sol));
  const why = [best && best.why, sim && `${sim.length} wallets put in near-identical amounts (~${(sum(sim.map((x) => x[1])) / sim.length).toFixed(2)} SOL)`].filter(Boolean);
  return { wallets: [...wallets.keys()], sol: sum([...wallets.values()]), share: total > 0 ? sum([...wallets.values()]) / total : 0, why };
}

function analyze(t, level, now, toB58 = (x) => x) {
  const L = LEVELS[level], W = L.windowSec * 1000;
  const age = now - t.createdAt;
  const tr = t.trades.filter((x) => x.ts - t.createdAt <= W);
  const buys = tr.filter((x) => x.buy && x.who !== t.creator);
  const sells = tr.filter((x) => !x.buy && x.who !== t.creator);
  const devBuys = tr.filter((x) => x.buy && x.who === t.creator), devSells = tr.filter((x) => !x.buy && x.who === t.creator);
  const buyers = new Set(buys.map((x) => x.who));
  const buySol = sum(buys.map((x) => x.sol)), sellSol = sum(sells.map((x) => x.sol));
  const buyRatio = buySol + sellSol > 0 ? buySol / (buySol + sellSol) : 0;
  const series = (t.series || []).filter((s) => s.a * 1000 <= W);
  const at = (sec) => { let r = null; for (const s of t.series || []) { if (s.a <= sec) r = s; else break; } return r; };
  const last = series.length ? series[series.length - 1] : null;
  const liq = last ? last.liq : t.liquiditySol, mcap = last ? last.mcap : t.marketCapSol;

  const devBuySol = sum(devBuys.map((x) => x.sol));
  const organicLiq = Math.max(0, liq - devBuySol); // the creator's own launch buy is not demand
  const thin = Math.min(1, buyers.size / 5); // buy-pressure and independence mean little with only a few buyers
  const bundle = findBundle(buys, t);
  const bundled = bundle.wallets.length >= 3;
  const independent = buyers.size ? (buyers.size - bundle.wallets.filter((w) => buyers.has(w)).length) : 0;
  const indepShare = buyers.size ? independent / buyers.size : 0;
  const byWallet = new Map();
  for (const x of buys) byWallet.set(x.who, (byWallet.get(x.who) || 0) + x.sol);
  const maxShare = buySol > 0 ? Math.max(...byWallet.values()) / buySol : 0;

  // ---- suspicion: reasons that make early buying less trustworthy
  const R = [];
  if (bundled) pushR(R, 35, `bundled purchase: ${bundle.why.join('; ')}`);
  if (bundled && bundle.share >= 0.6) pushR(R, 20, `${Math.round(bundle.share * 100)}% of early buy volume came from those wallets`);
  if (buySol >= 2 && maxShare > 0.5 && buyers.size >= 2) pushR(R, 15, `one wallet supplied ${Math.round(maxShare * 100)}% of buy volume`);
  if (buySol >= 3 && buyers.size <= 2) pushR(R, 15, `${buySol.toFixed(1)} SOL of buying from only ${buyers.size} wallet${buyers.size === 1 ? '' : 's'}`);
  const devTok = sum(devBuys.map((x) => x.tok)) - sum(devSells.map((x) => x.tok)), devPct = (devTok / SUPPLY) * 100;
  if (devPct >= 30) pushR(R, 30, `creator holds ${devPct.toFixed(0)}% of supply`); else if (devPct >= 20) pushR(R, 20, `creator holds ${devPct.toFixed(0)}% of supply`);
  if (devSells.length) pushR(R, 20, `creator sold ${sum(devSells.map((x) => x.sol)).toFixed(2)} SOL inside the window`);
  const tradeKinds = new Map();
  for (const x of tr) { if (x.who === t.creator) continue; const k = tradeKinds.get(x.who) || { b: 0, s: 0, sol: 0 }; x.buy ? k.b++ : k.s++; k.sol += x.sol; tradeKinds.set(x.who, k); }
  const wash = [...tradeKinds.values()].filter((k) => k.b >= 2 && k.s >= 2);
  const totalSol = buySol + sellSol;
  if (wash.length >= 2) pushR(R, 15, `${wash.length} wallets repeatedly buy and sell the same token (wash-trading pattern)`);
  if (wash.length >= 2 && totalSol > 0 && sum(wash.map((k) => k.sol)) / totalSol >= 0.4) pushR(R, 10, `${Math.round(100 * sum(wash.map((k) => k.sol)) / totalSol)}% of volume is from those wallets`);
  if (level >= 2 && sells.length >= 5 && buyRatio < 0.45) pushR(R, 10, `heavy selling: only ${Math.round(buyRatio * 100)}% of volume is buys`);
  if (t.peakLiq >= 10 && liq < t.peakLiq * 0.25) pushR(R, 25, `liquidity fell from ${t.peakLiq.toFixed(0)} to ${liq.toFixed(1)} SOL`);
  const suspicion = Math.min(100, sum(R.map((r) => r.pts)));

  // ---- momentum parts (100 points per level)
  let parts;
  const ind = P('Independent buyers', 0, 0, '');
  if (level === 1) {
    parts = [
      P('Initial buyers', 30, 30 * lin(buyers.size, 8), `${buyers.size} distinct wallets bought in first ${L.windowSec}s (full at 8)`),
      P('Buy volume', 25, 25 * part(buySol, 5), `${buySol.toFixed(2)} SOL bought by non-creators (full at 5)`),
      P('Liquidity', 15, 15 * part(organicLiq, 5), `${organicLiq.toFixed(2)} SOL in the curve excluding the creator's ${devBuySol.toFixed(2)} SOL buy (full at 5)`),
      P('Buy pressure', 15, 15 * thin * (buySol + sellSol > 0 ? lin(buyRatio - 0.5, 0.5) : 0), `${Math.round(buyRatio * 100)}% of volume is buys (0 at 50%, full at 100%)`),
      P('Not bundled', 15, 15 * thin * (buyers.size ? indepShare : 0), `${independent} of ${buyers.size} buyers are outside any bundle`),
    ];
  } else if (level === 2) {
    const early = sum(buys.filter((x) => x.ts - t.createdAt <= 30000).map((x) => x.sol)), late = buySol - early;
    const accel = late <= 0 ? 0 : early <= 0 ? 1 : lin(late / early, 1.5);
    parts = [
      P('Unique buyers', 25, 25 * part(buyers.size, 20), `${buyers.size} buyers in first minute (full at 20)`),
      P('Buy volume', 20, 20 * part(buySol, 15), `${buySol.toFixed(1)} SOL bought (full at 15)`),
      P('Rising buying', 20, 20 * accel, `${early.toFixed(1)} SOL in first 30s, ${late.toFixed(1)} SOL in next 30s (full when later half is 1.5x)`),
      P('Transaction rate', 15, 15 * part(buys.length + sells.length, 40), `${buys.length + sells.length} trades in 60s (full at 40)`),
      P('Buy pressure', 10, 10 * lin(buyRatio - 0.4, 0.4), `${Math.round(buyRatio * 100)}% of volume is buys (0 at 40%, full at 80%)`),
      P('Not bundled', 10, 10 * thin * (buyers.size ? indepShare : 0), `${independent} of ${buyers.size} buyers are outside any bundle`),
    ];
  } else {
    let good = 0, active = 0;
    for (let i = 0; i < 5; i++) {
      const b = buys.filter((x) => x.ts - t.createdAt >= i * 60000 && x.ts - t.createdAt < (i + 1) * 60000), s = sells.filter((x) => x.ts - t.createdAt >= i * 60000 && x.ts - t.createdAt < (i + 1) * 60000);
      if (b.length || s.length) active++;
      if (b.length >= 2 && sum(b.map((x) => x.sol)) > sum(s.map((x) => x.sol))) good++;
    }
    const l60 = at(60), liqGrow = l60 && l60.liq > 0 ? liq / l60.liq : 0, mcapGrow = l60 && l60.mcap > 0 ? mcap / l60.mcap : 0;
    parts = [
      P('Unique buyers', 20, 20 * part(buyers.size, 40), `${buyers.size} buyers in 5 min (full at 40)`),
      P('Sustained buying', 25, 25 * (good / 5), `${good} of 5 one-minute periods had net buying with 2+ buys`),
      P('Buy volume', 15, 15 * part(buySol, 40), `${buySol.toFixed(1)} SOL bought (full at 40)`),
      P('Liquidity growth', 15, 15 * (liq >= 5 && l60 ? lin(liqGrow - 1, 1) : 0), l60 ? `${l60.liq.toFixed(1)} SOL at 1m, ${liq.toFixed(1)} SOL now (full at 2x and 5 SOL)` : 'no 1m sample'),
      P('Market cap growth', 10, 10 * (l60 ? lin(mcapGrow - 1, 0.5) : 0), l60 ? `${l60.mcap.toFixed(0)} SOL at 1m, ${mcap.toFixed(0)} SOL now (full at +50%)` : 'no 1m sample'),
      P('Buy pressure', 10, 10 * lin(buyRatio - 0.4, 0.4), `${Math.round(buyRatio * 100)}% of volume is buys (0 at 40%, full at 80%)`),
      P('Not bundled', 5, 5 * (buyers.size ? indepShare : 0), `${independent} of ${buyers.size} buyers are outside any bundle`),
    ];
  }
  void ind;
  const momentum = Math.round(sum(parts.map((p) => p.points)));
  const opportunity = Math.round(Math.max(0, Math.min(100, momentum - suspicion * 0.6)));
  const verdict = suspicion >= 50 ? 'suspicious' : suspicion >= 25 ? 'mixed' : 'genuine';
  return {
    level, name: L.name, windowSec: L.windowSec, frozen: age >= W, evaluatedAt: now, ageAtEvalSec: Math.min(Math.round(age / 1000), L.windowSec),
    momentum, suspicion, opportunity, verdict,
    parts, suspicionReasons: R.map((r) => r.text),
    metrics: { buyers: buyers.size, buySol, sellSol, trades: buys.length + sells.length, buyRatio, liquiditySol: liq, marketCapSol: mcap, devBuySol, maxBuyerShare: maxShare },
    bundle: { wallets: bundle.wallets.slice(0, 8).map(toB58), count: bundle.wallets.length, sol: bundle.sol, share: bundle.share, why: bundle.why },
  };
}
module.exports = { analyze, LEVELS };
