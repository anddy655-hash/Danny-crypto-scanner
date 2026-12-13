const test = require('node:test');
const assert = require('node:assert');
const { Tracker } = require('../src/tracker');
const { formatAlert } = require('../src/telegram');
const cfg = { windowMs: 3600e3, maxTracked: 3, minVolumeSol: 5, minLiquiditySol: 3, minTrades: 5, minUniqueBuyers: 3,
  spikeWindowMs: 300e3, spikeMinBuySol: 3, spikeMinBuyRatio: 0.75, whaleBuySol: 2, minBuyRatio: 0.5, maxAgeMin: 60, maxTopHolderPct: 20, maxTop10HolderPct: 60, minIndependentBuyers: 4, maxBuyerShare: 0.4, smartWallets: [] };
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
  t.addTrade({ mint: 'H1', txType: 'sell', solAmount: 1, tokenAmount: 20e6, traderPublicKey: K(51), signature: 'c' });
  const s = t.stats(t.tokens.get('H1'));
  assert.equal(Math.round(s.topHolderPct), 30); assert.equal(Math.round(s.top10Pct), 33); assert.equal(Math.round(s.creatorPct), 30);
  assert.ok(s.failed.includes('topHolder')); assert.equal(s.risk, 'high');
  assert.ok(s.riskFlags.some((f) => f.includes('creator holds')));
  t.addToken({ mint: 'H2', traderPublicKey: K(60) });
  for (let i = 0; i < 20; i++) t.addTrade({ mint: 'H2', txType: 'buy', solAmount: 1, tokenAmount: 5e6, traderPublicKey: K(100 + i), signature: 'h' + i, vSolInBondingCurve: 60 });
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
