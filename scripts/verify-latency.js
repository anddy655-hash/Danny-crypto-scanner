// Measures how fast the scanner learned about launches: scanner receive time vs the chain's block time of the create transaction.
// Block time has 1-second resolution, so figures are +-1s. Usage: node scripts/verify-latency.js [count]
const cfg = require('../src/config');
const rpc = async (method, params) => {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(cfg.solanaHttpUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.ok) { const j = await r.json(); if (!j.error) return j.result; }
    await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
  }
  return null;
};
(async () => {
  const d = await (await fetch('http://localhost:8080/api/tokens')).json();
  const list = d.tokens.filter((t) => t.createSig).slice(0, Number(process.argv[2]) || 12);
  const lat = [];
  for (const t of list) {
    const tx = await rpc('getTransaction', [t.createSig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    if (!tx || !tx.blockTime) { console.log(`${t.displayName}: transaction not found yet`); continue; }
    const s = t.detectedAt / 1000 - tx.blockTime;
    lat.push(s);
    console.log(`${t.displayName} ${t.mint.slice(0, 8)}…: block time ${new Date(tx.blockTime * 1000).toISOString().slice(11, 19)}, scanner detected ${new Date(t.detectedAt).toISOString().slice(11, 19)}, latency ${s.toFixed(1)}s`);
  }
  if (!lat.length) { console.log('no data'); return; }
  lat.sort((a, b) => a - b);
  console.log(`\nlaunches measured: ${lat.length} | median ${lat[Math.floor(lat.length / 2)].toFixed(1)}s | max ${lat[lat.length - 1].toFixed(1)}s | within 10s: ${lat.filter((x) => x <= 10).length}/${lat.length}`);
})();
