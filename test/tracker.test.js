const test = require('node:test');
const assert = require('node:assert');
const { Tracker } = require('../src/tracker');
const { formatAlert } = require('../src/telegram');
const cfg = { windowMs: 3600e3, maxTracked: 3, minVolumeSol: 5, minLiquiditySol: 3, minTrades: 5, minUniqueBuyers: 3,
  spikeWindowMs: 300e3, spikeMinBuySol: 3, spikeMinBuyRatio: 0.75, whaleBuySol: 2, minBuyRatio: 0.5, maxAgeMin: 60, maxTopHolderPct: 20, maxTop10HolderPct: 60, minIndependentBuyers: 4, maxBuyerShare: 0.4, smartWallets: [], minHolderCoverage: 0.8, requireHolderData: false };
let clock = 1e9; const mk = () => new Tracker(cfg, () => clock);

test('qualifies only after thresholds met', () => {
  const t = mk(); t.addToken({ mint: 'A', name: 'Aa', symbol: 'AA' });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'A', txType: 'buy', solAmount: 1, traderPublicKey: 'w' + i, vSolInBondingCurve: 40, marketCapSol: 50 });
  const s = t.stats(t.tokens.get('A'));
  assert.equal(s.volumeSol, 6); assert.equal(s.uniqueBuyers, 6); assert.ok(s.qualifies);
});
test('low liquidity does not qualify', () => {
  const t = mk(); t.addToken({ mint: 'B' });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'B', txType: 'buy', solAmount: 1, traderPublicKey: 'w' + i, vSolInBondingCurve: 31 });
  assert.ok(!t.stats(t.tokens.get('B')).qualifies);
});
test('detects buy spike and whale, ignores sell-heavy', () => {
  const t = mk(); t.addToken({ mint: 'C' });
  for (let i = 0; i < 4; i++) t.addTrade({ mint: 'C', txType: 'buy', solAmount: 1, traderPublicKey: 'w' + i });
  assert.ok(t.stats(t.tokens.get('C')).unusual);
  t.addToken({ mint: 'D' });
  t.addTrade({ mint: 'D', txType: 'buy', solAmount: 2.5, traderPublicKey: 'x' });
  assert.ok(t.stats(t.tokens.get('D')).unusualReasons[0].includes('whale'));
  t.addToken({ mint: 'E' });
  for (let i = 0; i < 4; i++) t.addTrade({ mint: 'E', txType: 'buy', solAmount: 1, traderPublicKey: 'w' + i });
  for (let i = 0; i < 4; i++) t.addTrade({ mint: 'E', txType: 'sell', solAmount: 1, traderPublicKey: 'w' + i });
  assert.ok(!t.stats(t.tokens.get('E')).unusual);
});
test('trades fall out of the 1h window and old tokens are pruned', () => {
  const t = mk(); t.addToken({ mint: 'F' }); t.addTrade({ mint: 'F', txType: 'buy', solAmount: 1, traderPublicKey: 'a' });
  clock += 3601e3; assert.equal(t.stats(t.tokens.get('F')).volumeSol, 0);
  t.prune(); assert.equal(t.tokens.size, 0);
});
test('evicts least recently active beyond maxTracked', () => {
  const t = mk(); let ev = []; t.onEvict = (m) => (ev = m);
  for (const m of ['1', '2', '3', '4']) { t.addToken({ mint: m }); clock += 10; }
  assert.equal(t.tokens.size, 3); assert.deepEqual(ev, ['1']);
});
test('alert text includes mint, symbol, escaped name', () => {
  const t = mk(); const tk = t.addToken({ mint: 'MINT1', name: '<b>x', symbol: 'X', marketCapSol: 30 });
  const txt = formatAlert(t.view(tk), 'qualifying');
  assert.ok(txt.includes('MINT1') && txt.includes('&lt;b&gt;x'));
});
test('stats digest and launch text format', () => {
  const { formatStats, formatLaunch } = require('../src/telegram');
  const t = mk(); const tk = t.addToken({ mint: 'ZZ', name: 'Z', symbol: 'Z', marketCapSol: 30 });
  t.addTrade({ mint: 'ZZ', txType: 'buy', solAmount: 1, traderPublicKey: 'a' });
  assert.ok(formatStats(t.snapshot()).includes('Launches: 1'));
  assert.ok(formatLaunch(t.view(tk), 2).includes('dev buy: 2.00'));
});

test('per-filter checks name exactly the failing filters', () => {
  const t = mk(); t.addToken({ mint: 'G' });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'G', txType: 'buy', solAmount: 0.5, traderPublicKey: 'w' + (i % 2), vSolInBondingCurve: 31 });
  const s = t.stats(t.tokens.get('G'));
  assert.deepEqual(s.failed.sort(), ['buyers', 'liquidity', 'volume']);
  assert.ok(!s.qualifies);
  assert.equal(s.checks.find((c) => c.key === 'trades').pass, true);
});
test('buy ratio and age filters', () => {
  const t = mk(); t.addToken({ mint: 'H' });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'H', txType: 'sell', solAmount: 2, traderPublicKey: 's' + i, vSolInBondingCurve: 50 });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'H', txType: 'buy', solAmount: 0.1, traderPublicKey: 'b' + i, vSolInBondingCurve: 50 });
  assert.ok(t.stats(t.tokens.get('H')).failed.includes('buyRatio'));
});
test('score is 0-100, monotonic in activity, and ranks busy token first', () => {
  const t = mk(); t.addToken({ mint: 'LOW' }); t.addToken({ mint: 'HIGH' });
  t.addTrade({ mint: 'LOW', txType: 'buy', solAmount: 0.1, traderPublicKey: 'a' });
  for (let i = 0; i < 60; i++) t.addTrade({ mint: 'HIGH', txType: 'buy', solAmount: 1, traderPublicKey: 'w' + i, vSolInBondingCurve: 60 });
  const lo = t.stats(t.tokens.get('LOW')).score, hi = t.stats(t.tokens.get('HIGH')).score;
  assert.ok(lo >= 0 && hi <= 100 && hi > lo + 30, `${lo} ${hi}`);
  assert.equal(t.snapshot().topByScore[0], 'HIGH');
  t.addToken({ mint: 'ZERO' }); assert.equal(t.stats(t.tokens.get('ZERO')).score, 0);
});
test('decodes a pump.fun TradeEvent log and matches base58 mint', () => {
  const { parseTrade, b58 } = require('../src/onchain');
  const b = Buffer.alloc(150); Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]).copy(b);
  const mint = Buffer.alloc(32, 7); mint.copy(b, 8);
  b.writeBigUInt64LE(2_500_000_000n, 40); b[56] = 1; Buffer.alloc(32, 9).copy(b, 57);
  b.writeBigUInt64LE(30_000_000_000n, 97); b.writeBigUInt64LE(1_073_000_000_000_000n, 105);
  const e = parseTrade(b.toString('base64'));
  assert.equal(e.mint, b58(mint)); assert.equal(e.txType, 'buy'); assert.equal(e.solAmount, 2.5);
  assert.ok(Math.abs(e.marketCapSol - 27.96) < 0.05);
  assert.equal(parseTrade(Buffer.alloc(150).toString('base64')), null);
});

const K = (c) => require('../src/b58').encode(Buffer.alloc(32, c)); // fake wallet addresses
test('top 10 never lists a contract twice, even if the launch event repeats', () => {
  const t = mk();
  for (let i = 0; i < 3; i++) t.addToken({ mint: 'DUP', name: 'Same', symbol: 'S' });
  t.addToken({ mint: 'OTHER', name: 'Same', symbol: 'S' }); // copycat name, different contract: kept
  t.addTrade({ mint: 'DUP', txType: 'buy', solAmount: 1, traderPublicKey: K(1) });
  t.addTrade({ mint: 'OTHER', txType: 'buy', solAmount: 1, traderPublicKey: K(2) });
  const top = t.snapshot().topByScore;
  assert.equal(new Set(top).size, top.length); assert.equal(top.length, 2);
});
test('same transaction seen twice (PumpPortal create + on-chain event) counts once', () => {
  const t = mk();
  t.addToken({ mint: 'D', traderPublicKey: K(5), solAmount: 2, initialBuy: 1e8, signature: 'sig1' });
  t.addTrade({ mint: 'D', txType: 'buy', solAmount: 2, tokenAmount: 1e8, traderPublicKey: K(5), signature: 'sig1' });
  assert.equal(t.tokens.get('D').trades.length, 1);
  assert.equal(t.tokens.get('D').balances.get(require('../src/b58').decodeToHex(K(5))), 1e8);
});
test('on-chain trades that arrive before the launch event are replayed', () => {
  const t = mk();
  t.addTrade({ mint: 'E1', txType: 'buy', solAmount: 1, tokenAmount: 1e7, traderPublicKey: K(3), signature: 's' });
  assert.equal(t.tokens.size, 0);
  t.addToken({ mint: 'E1' });
  assert.equal(t.tokens.get('E1').trades.length, 1);
});
test('independent wallets detected; one wallet splitting buys is not', () => {
  const t = mk(); t.addToken({ mint: 'I', traderPublicKey: K(99) });
  for (let i = 1; i <= 5; i++) t.addTrade({ mint: 'I', txType: 'buy', solAmount: 0.5, tokenAmount: 1e6, traderPublicKey: K(i), signature: 'i' + i });
  const s = t.stats(t.tokens.get('I'));
  assert.equal(s.independentBuyers, 5);
  assert.ok(s.unusualReasons.some((r) => r.includes('independent wallets')));
  t.addToken({ mint: 'W', traderPublicKey: K(98) });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'W', txType: 'buy', solAmount: 0.5, tokenAmount: 1e6, traderPublicKey: K(1), signature: 'w' + i });
  assert.equal(t.stats(t.tokens.get('W')).independentBuyers, 1);
  // creator buying does not count as independent
  t.addToken({ mint: 'C', traderPublicKey: K(77) });
  for (let i = 0; i < 6; i++) t.addTrade({ mint: 'C', txType: 'buy', solAmount: 0.5, tokenAmount: 1e6, traderPublicKey: K(77), signature: 'c' + i });
  assert.equal(t.stats(t.tokens.get('C')).independentBuyers, 0);
});
test('holder concentration: balances net of sells, risk flags and filters', () => {
  const t = mk(); t.addToken({ mint: 'H1', traderPublicKey: K(50) });
  t.addTrade({ mint: 'H1', txType: 'buy', solAmount: 5, tokenAmount: 300e6, traderPublicKey: K(50), signature: 'a' }); // 30% creator
  t.addTrade({ mint: 'H1', txType: 'buy', solAmount: 1, tokenAmount: 50e6, traderPublicKey: K(51), signature: 'b' });
  t.addTrade({ mint: 'H1', txType: 'sell', solAmount: 1, tokenAmount: 20e6, traderPublicKey: K(51), signature: 'c', vTokenReserves: 743e6 });
  const s = t.stats(t.tokens.get('H1'));
  assert.equal(Math.round(s.topHolderPct), 30); assert.equal(Math.round(s.top10Pct), 33); assert.equal(Math.round(s.creatorPct), 30);
  assert.ok(s.failed.includes('topHolder')); assert.equal(s.risk, 'high');
  assert.ok(s.riskFlags.some((f) => f.includes('creator holds')));
  t.addToken({ mint: 'H2', traderPublicKey: K(60) });
  for (let i = 0; i < 20; i++) t.addTrade({ mint: 'H2', txType: 'buy', solAmount: 1, tokenAmount: 5e6, traderPublicKey: K(100 + i), signature: 'h' + i, vSolInBondingCurve: 60, vTokenReserves: 1073e6 - (i + 1) * 5e6 });
  const s2 = t.stats(t.tokens.get('H2'));
  assert.equal(s2.risk, 'low'); assert.ok(!s2.failed.includes('topHolder') && !s2.failed.includes('top10'));
  assert.ok(s2.score > s.score);
});
test('smart-money wallets are recognised, with labels', () => {
  const c2 = { ...cfg, smartWallets: ['alpha=' + K(42), K(43)] };
  const t = new Tracker(c2, () => clock); t.addToken({ mint: 'S' });
  t.addTrade({ mint: 'S', txType: 'buy', solAmount: 1, tokenAmount: 1e6, traderPublicKey: K(42), signature: 'x' });
  t.addTrade({ mint: 'S', txType: 'sell', solAmount: 1, tokenAmount: 1e5, traderPublicKey: K(43), signature: 'y' }); // sells don't count
  assert.deepEqual(t.stats(t.tokens.get('S')).smartBuyers, ['alpha']);
  assert.equal(t.snapshot().hour.smartMoney, 1);
});
test('base58 round trip and alert text carries risk + smart info', () => {
  const { encode, decodeToHex } = require('../src/b58');
  const raw = Buffer.concat([Buffer.alloc(2), Buffer.from('abcdef', 'hex'), Buffer.alloc(27, 3)]);
  assert.equal(decodeToHex(encode(raw)), raw.toString('hex'));
  const t = new Tracker({ ...cfg, smartWallets: [K(42)] }, () => clock); const tk = t.addToken({ mint: 'AL', name: 'N', symbol: 'N' });
  t.addTrade({ mint: 'AL', txType: 'buy', solAmount: 1, tokenAmount: 1e6, traderPublicKey: K(42), signature: 'z' });
  const txt = formatAlert(t.view(tk), 'smart');
  assert.ok(txt.includes('Smart-money') && txt.includes('Risk:') && txt.includes('Holders:'));
});

const wcfg = { ...cfg, maxTracked: 50, walletMinTokens: 3, walletMinWinRate: 0.6, walletMinNetSol: 1, walletMinPositionSol: 0.3, walletWinReturn: 0.25, walletEarlySec: 60 };
function runToken(t, mint, winner, sig) {
  // Wallet K(200) buys 1 SOL of tokens early; price then moves so the position is worth 2 SOL (win) or 0.5 SOL (loss).
  t.addToken({ mint, traderPublicKey: K(250), marketCapSol: 30 });
  t.addTrade({ mint, txType: 'buy', solAmount: 1, tokenAmount: 35e6, traderPublicKey: K(200), signature: sig + 'a', marketCapSol: 30 });
  t.addTrade({ mint, txType: 'buy', solAmount: 1, tokenAmount: 20e6, traderPublicKey: K(201), signature: sig + 'b', marketCapSol: winner ? 60 : 15 });
}
test('wallet history: wins/losses recorded once at finalize; successful wallet detected', () => {
  const t = new Tracker(wcfg, () => clock);
  [true, true, true, false].forEach((w, i) => runToken(t, 'T' + i, w, 's' + i));
  clock += 3601e3; t.prune(); t.prune(); // finalizing twice must not double count
  const w = t.wallets.get(require('../src/b58').decodeToHex(K(200)));
  assert.equal(w.tokens, 4); assert.equal(w.wins, 3); assert.equal(w.early, 4);
  assert.ok(Math.abs(w.netSol - (3 * 1.1 - 0.0 * 1 - 0.0)) < 3.5); // sanity: positive overall
  assert.ok(t.wallets.isSuccessful(w));
  assert.equal(t.wallets.get(require('../src/b58').decodeToHex(K(250))), null); // creator excluded
  assert.equal(t.wallets.top(5).length >= 1, true);
});
test('wallets below thresholds are not successful; dust positions ignored', () => {
  const t = new Tracker(wcfg, () => clock);
  [true, false, false].forEach((w, i) => runToken(t, 'U' + i, w, 'u' + i));
  t.addToken({ mint: 'DUST', traderPublicKey: K(250) });
  t.addTrade({ mint: 'DUST', txType: 'buy', solAmount: 0.05, tokenAmount: 1e6, traderPublicKey: K(202), signature: 'dd' });
  clock += 3601e3; t.prune();
  assert.ok(!t.wallets.isSuccessful(t.wallets.get(require('../src/b58').decodeToHex(K(200)))));
  assert.equal(t.wallets.get(require('../src/b58').decodeToHex(K(202))), null);
});
test('a successful wallet buying a new token shows up as smart money', () => {
  const t = new Tracker(wcfg, () => clock);
  [true, true, true].forEach((w, i) => runToken(t, 'V' + i, w, 'v' + i));
  clock += 3601e3; t.prune();
  t.addToken({ mint: 'NEW', traderPublicKey: K(250) });
  t.addTrade({ mint: 'NEW', txType: 'buy', solAmount: 1, tokenAmount: 1e6, traderPublicKey: K(200), signature: 'n1' });
  const sb = t.stats(t.tokens.get('NEW')).smartBuyers;
  assert.equal(sb.length, 1); assert.ok(sb[0].startsWith('auto:'));
});
test('wallet book persists to disk and reloads', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const t = new Tracker(wcfg, () => clock);
  [true, true, true].forEach((w, i) => runToken(t, 'P' + i, w, 'p' + i));
  clock += 3601e3; t.prune();
  const f = path.join(os.tmpdir(), 'w-' + Date.now() + '.json'); t.wallets.record('x', { in: 1, net: 1, win: true, early: false, at: Date.now() }); t.wallets.record('x', { in: 1, net: 1, win: true, early: false, at: Date.now() });
  t.wallets.save(f);
  const t2 = new Tracker(wcfg, () => clock); assert.ok(t2.wallets.load(f) >= 1);
  assert.equal(t2.wallets.get('x').tokens, 2); fs.unlinkSync(f);
});
test('score breakdown sums to the score and explains each part', () => {
  const t = mk(); t.addToken({ mint: 'SC', traderPublicKey: K(1) });
  for (let i = 0; i < 30; i++) t.addTrade({ mint: 'SC', txType: i % 5 ? 'buy' : 'sell', solAmount: 0.5, tokenAmount: 1e6, traderPublicKey: K(10 + i), signature: 'q' + i, vSolInBondingCurve: 50 });
  const s = t.stats(t.tokens.get('SC'));
  assert.equal(s.score, Math.round(Math.max(0, Math.min(100, s.scoreParts.reduce((a, p) => a + p.points, 0)))));
  assert.deepEqual(s.scoreParts.map((p) => p.label), ['Volume', 'Trades', 'Unique buyers', 'Buy pressure', 'Recent buying', 'Unusual buying', 'Smart money', 'Risk penalty']);
  assert.ok(s.scoreParts.every((p) => p.points <= (p.max || 0) + 1e-9 && typeof p.detail === 'string'));
});
test('mayhem-mode tokens are flagged', () => {
  const t = mk(); const tk = t.addToken({ mint: 'MY', is_mayhem_mode: true });
  assert.ok(t.stats(tk).riskFlags.some((f) => f.includes('mayhem')));
});
test('missing name/symbol shows placeholder, then metadata resolver fills it in (rpc, then dexscreener fallback)', async () => {
  const { startMetadataResolver } = require('../src/metadata');
  const t = mk(); const tk = t.addToken({ mint: 'NM1', name: '', symbol: undefined });
  assert.equal(t.view(tk).displayName, 'Unnamed NM1…');
  const calls = [];
  const fakeFetch = async (url, o) => {
    calls.push(url);
    if (url.includes('api.mainnet')) return { json: async () => ({ result: { content: { metadata: { name: 'The Turtle', symbol: 'TURT' } } } }) };
    return { json: async () => [] };
  };
  const r = startMetadataResolver({ solanaHttpUrl: 'https://api.mainnet.fake' }, t, fakeFetch, [5]);
  r.watch(tk); await new Promise((ok) => setTimeout(ok, 60));
  assert.equal(tk.name, 'The Turtle'); assert.equal(tk.symbol, 'TURT'); assert.equal(r.stats.resolved, 1);
  // fallback path: RPC has nothing, DexScreener does
  const t2 = mk(); const tk2 = t2.addToken({ mint: 'NM2' });
  const ff = async (url) => url.includes('dexscreener') ? { json: async () => [{ baseToken: { address: 'NM2', name: 'Dex Name', symbol: 'DEX' } }] } : { json: async () => ({ result: null }) };
  const r2 = startMetadataResolver({ solanaHttpUrl: 'https://rpc.fake' }, t2, ff, [5]); r2.watch(tk2);
  await new Promise((ok) => setTimeout(ok, 60)); assert.equal(tk2.symbol, 'DEX');
});
test('realSolReserves drives liquidity when present', () => {
  const t = mk(); t.addToken({ mint: 'RS' });
  t.addTrade({ mint: 'RS', txType: 'buy', solAmount: 1, tokenAmount: 1e6, traderPublicKey: K(1), signature: 'r', vSolInBondingCurve: 55, realSolReserves: 24.9 });
  assert.equal(t.tokens.get('RS').liquiditySol, 24.9);
});

test('holder data that does not add up is flagged unreliable, not trusted, and does not block qualifying unless required', () => {
  const mkT = (req) => new Tracker({ ...cfg, requireHolderData: req }, () => clock);
  for (const req of [false, true]) {
    const t = mkT(req); t.addToken({ mint: 'U1', traderPublicKey: K(50) });
    // wallet 50 appears to hold 40%, but the curve says only 10% left it: trades were missed
    t.addTrade({ mint: 'U1', txType: 'buy', solAmount: 9, tokenAmount: 400e6, traderPublicKey: K(50), signature: 'a', vTokenReserves: 973e6 });
    for (let i = 0; i < 20; i++) t.addTrade({ mint: 'U1', txType: 'buy', solAmount: 1, tokenAmount: 1, traderPublicKey: K(100 + i), signature: 'u' + i, vSolInBondingCurve: 60, vTokenReserves: 973e6 });
    const s = t.stats(t.tokens.get('U1'));
    assert.ok(s.holderCoverage < 0.8 && !s.holderDataOk);
    assert.ok(s.riskFlags.some((f) => f.includes('holder data unreliable')));
    assert.ok(!s.riskFlags.some((f) => f.includes('top holder')));
    assert.equal(s.checks.find((c) => c.key === 'topHolder').unverified, true);
    assert.equal(s.failed.includes('topHolder'), req);
  }
  const t = mk(); t.addToken({ mint: 'U2' }); // saw wallet holdings while curve still shows initial reserves: inconsistent
  t.addTrade({ mint: 'U2', txType: 'buy', solAmount: 1, tokenAmount: 5e7, traderPublicKey: K(1), signature: 'z', vTokenReserves: 1073e6 });
  assert.equal(t.stats(t.tokens.get('U2')).holderCoverage, 0);
});

test('soft flags alone (low liquidity, unreliable data, mayhem) never make a token high risk', () => {
  const t = mk(); const tk = t.addToken({ mint: 'SOFT', is_mayhem_mode: true });
  clock += 200e3; // not "young" any more, so low liquidity is reported
  t.addTrade({ mint: 'SOFT', txType: 'buy', solAmount: 1, tokenAmount: 5e7, traderPublicKey: K(1), signature: 's', vTokenReserves: 1073e6 });
  const s = t.stats(tk);
  assert.ok(s.riskFlags.length >= 3 && s.riskDetail.every((r) => r.level === 'info'));
  assert.equal(s.risk, 'medium');
});
test('severe reasons make a token high risk: dominant holder, creator bag, liquidity collapse', () => {
  const t = mk(); const tk = t.addToken({ mint: 'SEV', traderPublicKey: K(7) });
  t.addTrade({ mint: 'SEV', txType: 'buy', solAmount: 10, tokenAmount: 450e6, traderPublicKey: K(8), signature: 'a', vTokenReserves: 623e6, realSolReserves: 40 });
  let s = t.stats(tk);
  assert.equal(s.risk, 'high'); assert.ok(s.riskFlags[0].includes('one wallet holds 45%'));
  const t2 = mk(); const tk2 = t2.addToken({ mint: 'RUG' });
  t2.addTrade({ mint: 'RUG', txType: 'buy', solAmount: 20, tokenAmount: 1e6, traderPublicKey: K(1), signature: 'r1', realSolReserves: 30, vTokenReserves: 1072e6 });
  t2.addTrade({ mint: 'RUG', txType: 'sell', solAmount: 29, tokenAmount: 1e6, traderPublicKey: K(1), signature: 'r2', realSolReserves: 1, vTokenReserves: 1073e6 });
  s = t2.stats(tk2);
  assert.equal(s.risk, 'medium'); assert.ok(s.riskFlags[0].includes('not yet checked on-chain')); // unconfirmed drop is only a warning
  tk2.chain = { realSol: 1, complete: false, owned: true, checkedAt: Date.now() };
  s = t2.stats(tk2);
  assert.equal(s.risk, 'high'); assert.ok(s.riskFlags.some((f) => f.includes('confirmed on-chain')));
  tk2.chain = { realSol: 29, complete: false, owned: true, checkedAt: Date.now() };
  assert.notEqual(t2.stats(tk2).risk, 'high'); // chain disagrees: not a rug
  tk2.chain = { realSol: 0, complete: true, owned: true, checkedAt: Date.now() };
  assert.ok(t2.stats(tk2).riskFlags[0].includes('graduated'));
});
test('high-risk list in snapshot, and the warning alert text carries every reason', () => {
  const t = mk(); const tk = t.addToken({ mint: 'HR', name: 'Bad', symbol: 'BAD', traderPublicKey: K(7) });
  t.addTrade({ mint: 'HR', txType: 'buy', solAmount: 10, tokenAmount: 450e6, traderPublicKey: K(8), signature: 'a', vTokenReserves: 623e6 });
  assert.deepEqual(t.snapshot().highRisk, ['HR']);
  const txt = formatAlert(t.view(tk), 'risk');
  assert.ok(txt.includes('HIGH-RISK WARNING') && txt.includes('one wallet holds 45%'));
  assert.ok(formatAlert(t.view(tk), 'qualifying').includes('HIGH RISK'));
});
test('wallet leaders list real finished positions with per-token history', () => {
  const t = new Tracker({ ...wcfg, walletFinalizeMin: 30 }, () => clock);
  [true, true, false].forEach((w, i) => runToken(t, 'L' + i, w, 'l' + i));
  clock += 31 * 60e3; t.prune();
  const L = t.wallets.leaders(5); const me = L.find((x) => x.who === require('../src/b58').decodeToHex(K(200)));
  assert.ok(me && me.tokens === 3 && me.recent.length === 3 && me.recent[0].mint && typeof me.recent[0].net === 'number');
  assert.equal(me.qualified, true); // 3 tokens, 2 wins (67%), net > 1 with wcfg thresholds
  assert.equal(t.wallets.leaders(5).every((x) => x.tokens >= 2), true);
});

// ---- smart-money evidence
const hexOf = (c) => require('../src/b58').decodeToHex(K(c));
function exitToken(t, mint, sig, sellMcap) {
  // K(210) buys 1 SOL early, then sells everything for 1.8 SOL (profitable exit) or 0.5 SOL (loss exit)
  t.addToken({ mint, traderPublicKey: K(250), marketCapSol: 30 });
  t.addTrade({ mint, txType: 'buy', solAmount: 1, tokenAmount: 30e6, traderPublicKey: K(210), signature: sig + 'B', marketCapSol: 30 });
  t.addTrade({ mint, txType: 'sell', solAmount: sellMcap, tokenAmount: 30e6, traderPublicKey: K(210), signature: sig + 'S', marketCapSol: 50 });
}
test('profitable exits are tracked with tx evidence; paper profit alone never makes a wallet successful', () => {
  const cf = { ...wcfg, walletMinProfitExits: 3, walletFinalizeMin: 30 };
  const t = new Tracker(cf, () => clock);
  // wallet K(200) only holds winners (paper profit), wallet K(210) closes positions at a profit
  [1, 2, 3, 4].forEach((i) => { runToken(t, 'P' + i, true, 'p' + i); exitToken(t, 'E' + i, 'e' + i, 1.8); });
  clock += 31 * 60e3; t.prune();
  const paper = t.wallets.get(hexOf(200)), closer = t.wallets.get(hexOf(210));
  assert.equal(paper.profitExits || 0, 0);
  assert.equal(t.wallets.isSuccessful(paper), false);
  assert.ok(t.wallets.missing(paper).some((m) => m.includes('profitable exits')));
  assert.equal(closer.profitExits, 4);
  assert.equal(t.wallets.isSuccessful(closer), true);
  const ev = closer.recent[0];
  assert.ok(ev.buySig.endsWith('B') && ev.sellSig.endsWith('S') && ev.profitExit && ev.realised > 0.7);
  assert.equal(t.wallets.isEarlyEntrant(closer), true);
});
test('losing exits do not count as profitable exits', () => {
  const t = new Tracker({ ...wcfg, walletFinalizeMin: 30 }, () => clock);
  exitToken(t, 'X1', 'x1', 0.5); clock += 31 * 60e3; t.prune();
  const w = t.wallets.get(hexOf(210));
  assert.equal(w.exits, 1); assert.equal(w.profitExits, 0); assert.ok(w.realisedSol < 0);
});
test('smart buyers carry wallet address, history and the entry transaction; cluster needs 2 proven wallets', () => {
  const cf = { ...wcfg, walletMinProfitExits: 0, smartClusterMin: 2 };
  const t = new Tracker(cf, () => clock);
  [1, 2, 3, 4].forEach((i) => { runToken(t, 'H' + i, true, 'h' + i); });
  clock += 3601e3; t.prune();
  // K(200) is proven. A new token: K(200) buys, evidence appears; one proven wallet is no cluster.
  const tk = t.addToken({ mint: 'NEW', name: 'New', symbol: 'NEW', traderPublicKey: K(250), marketCapSol: 30 });
  t.addTrade({ mint: 'NEW', txType: 'buy', solAmount: 2, tokenAmount: 60e6, traderPublicKey: K(200), signature: 'sigNEW', marketCapSol: 31 });
  let s = t.stats(tk);
  assert.equal(s.smartDetail.length, 1);
  assert.equal(s.smartDetail[0].addr, K(200)); assert.equal(s.smartDetail[0].buySig, 'sigNEW'); assert.equal(s.smartDetail[0].source, 'history');
  assert.equal(s.smartCluster, false);
  // make K(201) proven too: give it history, then it buys
  for (let i = 0; i < 12; i++) t.wallets.record(hexOf(201), { mint: 'z' + i, symbol: 'Z', in: 1, net: 1, win: true, early: true, out: 2, realised: 1, exited: true, profitExit: true, entrySec: 5, at: 1 });
  t.addTrade({ mint: 'NEW', txType: 'buy', solAmount: 1, tokenAmount: 30e6, traderPublicKey: K(201), signature: 'sig2', marketCapSol: 32 });
  s = t.stats(tk);
  assert.equal(s.provenBuyers, 2); assert.equal(s.smartCluster, true);
  const txt = formatAlert(t.view(tk), 'cluster');
  assert.ok(txt.includes('Multiple proven wallets') && txt.includes(K(200)) && txt.includes('solscan.io/tx/sigNEW'));
});
test('a wallet with too little history is never called smart', () => {
  const t = new Tracker({ ...wcfg, walletMinProfitExits: 0 }, () => clock);
  for (let i = 0; i < 2; i++) t.wallets.record(hexOf(220), { mint: 'q' + i, symbol: 'Q', in: 1, net: 5, win: true, early: true, out: 6, realised: 5, exited: true, profitExit: true, at: 1 });
  const tk = t.addToken({ mint: 'LOW', traderPublicKey: K(250) });
  t.addTrade({ mint: 'LOW', txType: 'buy', solAmount: 1, tokenAmount: 1e6, traderPublicKey: K(220), signature: 'l1' });
  assert.equal(t.stats(tk).smartDetail.length, 0);
  assert.ok(t.wallets.missing(t.wallets.get(hexOf(220))).length > 0);
});
test('on-chain curve decoder reads realSol and the completed flag', async () => {
  const { curveState, PUMP } = require('../src/chain');
  const b = Buffer.alloc(49); b.writeBigUInt64LE(12_345_000_000n, 32); b[48] = 1;
  const fake = async () => ({ ok: true, json: async () => ({ result: { value: { owner: PUMP, data: [b.toString('base64'), 'base64'] } } }) });
  const r = await curveState('x', 'c', fake);
  assert.equal(r.realSol, 12.345); assert.equal(r.complete, true);
  const none = async () => ({ ok: true, json: async () => ({ result: { value: { owner: '11111111111111111111111111111111', data: ['', 'base64'] } } }) });
  assert.equal((await curveState('x', 'c', none)).owned, false);
});

// ---- early-detection levels
const { formatLevelAlert } = require('../src/telegram');
const buyAt = (t, mint, who, sol, tokM, mcap, slot, sig) => t.addTrade({ mint, txType: 'buy', solAmount: sol, tokenAmount: tokM * 1e6, traderPublicKey: K(who), signature: sig || mint + who + clock, marketCapSol: mcap, realSolReserves: Math.max(0, mcap - 30), slot });
function organicLaunch(t, mint) {
  const tk = t.addToken({ mint, name: mint, symbol: mint, traderPublicKey: K(250), marketCapSol: 30, signature: 'create' + mint });
  // 9 different wallets, different amounts and different slots, spread over the first 9 seconds
  for (let i = 0; i < 9; i++) { clock += 1000; buyAt(t, mint, 100 + i, 0.4 + i * 0.13, 10 + i, 31 + i * 1.5, 1000 + i); }
  return tk;
}
test('level 1 scores a launch with many independent early buyers, and marks it genuine', () => {
  clock = 5e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = organicLaunch(t, 'ORG');
  clock += 2000; assert.equal(t.advance().length, 1);
  const st = tk.stages[1];
  assert.equal(st.frozen, true); assert.equal(st.verdict, 'genuine'); assert.equal(st.bundle.count, 0);
  assert.ok(st.opportunity >= 50 && st.opportunity <= 100, 'opportunity ' + st.opportunity);
  assert.equal(st.metrics.buyers, 9);
  assert.equal(t.advance().length, 0); // frozen once, never recomputed
  const v = t.view(tk); assert.equal(v.detectedAt, tk.detectedAt); assert.equal(v.createSig, 'createORG');
});
test('bundled same-block buys with identical amounts are flagged suspicious and score lower', () => {
  clock = 6e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = t.addToken({ mint: 'BUN', traderPublicKey: K(250), marketCapSol: 30 });
  clock += 300;
  for (let i = 0; i < 6; i++) buyAt(t, 'BUN', 120 + i, 1.0, 30, 36, 7777); // six wallets, one block, same amount
  clock += 11000; t.advance();
  const st = tk.stages[1];
  assert.equal(st.bundle.count, 6); assert.ok(st.bundle.share > 0.99);
  assert.ok(st.suspicionReasons.some((r) => r.includes('bundled purchase')));
  assert.equal(st.verdict, 'suspicious');
  assert.ok(st.opportunity < st.momentum);
  const org = new Tracker({ ...wcfg }, () => clock); const ok = organicLaunch(org, 'ORG2'); clock += 2000; org.advance();
  assert.ok(ok.stages[1].opportunity > st.opportunity);
});
test('suspicion also catches a creator holding a huge bag and a wallet supplying most of the volume', () => {
  clock = 7e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = t.addToken({ mint: 'DEV', traderPublicKey: K(250), marketCapSol: 30, solAmount: 20, initialBuy: 400e6, signature: 'dc' });
  clock += 1000; buyAt(t, 'DEV', 130, 6, 50, 40, 1); clock += 1000; buyAt(t, 'DEV', 131, 0.5, 5, 41, 2);
  clock += 10000; t.advance();
  const st = tk.stages[1];
  assert.ok(st.suspicionReasons.some((r) => r.includes('creator holds 40%')));
  assert.ok(st.suspicionReasons.some((r) => r.includes('one wallet supplied')));
});
test('level 2 rewards rising buying; level 3 rewards sustained buying and liquidity growth; all scores stay within 0-100', () => {
  clock = 8e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = t.addToken({ mint: 'MOM', traderPublicKey: K(250), marketCapSol: 30 });
  let w = 0, mc = 30;
  for (let sec = 1; sec <= 300; sec += 3) { clock += 3000; mc += 0.6; buyAt(t, 'MOM', 100 + (w++ % 60), 0.3 + sec / 600, 5, mc, 100 + sec); t.advance(); }
  const [a, b, c] = [tk.stages[1], tk.stages[2], tk.stages[3]];
  assert.ok(a && b && c);
  for (const x of [a, b, c]) { assert.ok(x.opportunity >= 0 && x.opportunity <= 100); assert.equal(x.parts.reduce((s, p) => s + p.max, 0), 100); }
  assert.ok(b.parts.find((p) => p.label === 'Rising buying').points > 10);
  assert.ok(c.parts.find((p) => p.label === 'Sustained buying').points >= 20);
  assert.ok(c.parts.find((p) => p.label === 'Market cap growth').points > 0);
  assert.equal(c.verdict, 'genuine');
  assert.ok(c.opportunity > 55);
});
test('level analysis ignores trades after the window, and views list the live band', () => {
  clock = 9e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = t.addToken({ mint: 'WIN', traderPublicKey: K(250), marketCapSol: 30 });
  clock += 2000; buyAt(t, 'WIN', 140, 1, 10, 33, 1);
  assert.equal(Object.keys(t.levelsOf(tk)).join(), '1'); assert.equal(t.levelsOf(tk)[1].frozen, false);
  clock += 20000; for (let i = 0; i < 5; i++) buyAt(t, 'WIN', 141 + i, 1, 10, 40, 50 + i);
  t.advance();
  assert.equal(tk.stages[1].metrics.buyers, 1); // later buyers are outside the 10s window
  assert.equal(Object.keys(t.levelsOf(tk)).join(), '1,2');
  const snap = t.snapshot(); assert.ok(snap.levels[1].some((x) => x.mint === 'WIN') && snap.levels[2].some((x) => x.mint === 'WIN'));
});
test('level alert text carries score, verdict, detection time, age and bundle wallets', () => {
  clock = 10e9; const t = new Tracker({ ...wcfg }, () => clock);
  const tk = t.addToken({ mint: 'ALR', name: 'Alert', symbol: 'ALR', traderPublicKey: K(250), marketCapSol: 30 });
  clock += 300; for (let i = 0; i < 4; i++) buyAt(t, 'ALR', 150 + i, 1, 20, 35, 9);
  clock += 11000; t.advance();
  const txt = formatLevelAlert(t.view(tk), tk.stages[1]);
  assert.ok(txt.includes('LEVEL 1 - ULTRA EARLY') && txt.includes('/100') && txt.includes('SUSPICIOUS') && txt.includes('Detected: ') && txt.includes('UTC') && txt.includes('now 11s old'));
  assert.ok(txt.includes(K(150)) && txt.includes('nothing is bought automatically'));
});

// ---- live scanner rows
test('scanner lists every token in its first 5 minutes by age band, sorted by opportunity, none capped', () => {
  clock = 12e9; const t = new Tracker({ ...wcfg, maxTracked: 500, minTrades: 3, minUniqueBuyers: 3, minVolumeSol: 2 }, () => clock);
  // 60 qualifying-looking tokens launched at the same moment
  for (let i = 0; i < 60; i++) {
    const m = 'S' + i; t.addToken({ mint: m, name: 'Tok' + i, symbol: 'T' + i, traderPublicKey: K(250), marketCapSol: 30, vSolInBondingCurve: 40 });
    for (let j = 0; j < 3 + (i % 5); j++) buyAt(t, m, 100 + j, 1 + i / 50, 10, 40 + i, 1 + j);
  }
  let r = t.scanner(); assert.equal(r.length, 60); assert.ok(r.every((x) => x.band === 1));
  assert.equal(r.filter((x) => x.qualifies).length, 60); // every qualifying token is present, not just ten
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].opportunity >= r[i].opportunity);
  clock += 30000; r = t.scanner(); assert.ok(r.every((x) => x.band === 2));
  clock += 40000; r = t.scanner(); assert.ok(r.every((x) => x.band === 3));
  const x = r[0];
  for (const k of ['name', 'mint', 'ageSec', 'marketCapSol', 'liquiditySol', 'volumeSol', 'uniqueBuyers', 'buys', 'sells', 'buyRatio', 'momentum', 'opportunity', 'warnings', 'detectedAt']) assert.notEqual(x[k], undefined, k);
  for (const k of ['marketCapSol', 'liquiditySol', 'volumeSol', 'uniqueBuyers', 'opportunity']) assert.ok(Number.isFinite(x[k]), k + ' must be a number');
  assert.ok(['rising', 'steady', 'fading', 'none'].includes(x.momentum.trend));
  clock += 240000; assert.equal(t.scanner().length, 0); // older than 5 minutes leaves the bands (still in the main table)
});
test('buying momentum trend: rising when the last 30s out-buys the 30s before, fading when it drops off', () => {
  clock = 13e9; const t = new Tracker({ ...wcfg }, () => clock);
  t.addToken({ mint: 'MR', traderPublicKey: K(250), marketCapSol: 30 });
  clock += 5000; buyAt(t, 'MR', 100, 1, 10, 33, 1); clock += 30000; // 35s old: the first buy now sits 30-60s back
  buyAt(t, 'MR', 101, 2, 20, 36, 2); buyAt(t, 'MR', 102, 2, 20, 39, 3);
  assert.equal(t.scanner()[0].momentum.trend, 'rising');
  clock += 40000; assert.equal(t.scanner()[0].momentum.trend, 'fading');
});
