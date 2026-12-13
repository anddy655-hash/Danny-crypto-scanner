const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';

// Reads a Pump.fun bonding-curve account straight from Solana RPC.
// Layout: disc(8) vTok(8) vSol(8) realTok(8) realSol(8) supply(8) complete(1).
async function curveState(url, curve, fetchImpl = fetch) {
  const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [curve, { encoding: 'base64', commitment: 'confirmed' }] }) });
  if (!r.ok) throw new Error('rpc http ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'rpc error');
  const v = j.result && j.result.value;
  if (!v || v.owner !== PUMP) return { owned: false, realSol: null, complete: false, checkedAt: Date.now() };
  const b = Buffer.from(v.data[0], 'base64');
  if (b.length < 49) throw new Error('unexpected curve account size');
  return { owned: true, realSol: Number(b.readBigUInt64LE(32)) / 1e9, complete: b[48] === 1, checkedAt: Date.now() };
}
module.exports = { curveState, PUMP };
