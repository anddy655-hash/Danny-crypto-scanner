const test = require('node:test');
const assert = require('node:assert');
const { Tracker } = require('../src/tracker');
const { formatAlert } = require('../src/telegram');
const cfg = { windowMs: 3600e3, maxTracked: 3, minVolumeSol: 5, minLiquiditySol: 3, minTrades: 5, minUniqueBuyers: 3,
  spikeWindowMs: 300e3, spikeMinBuySol: 3, spikeMinBuyRatio: 0.75, whaleBuySol: 2 };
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
