// Fills in token name and symbol when the launch event arrives without them.
// Order: Solana RPC getAsset (on-chain metadata), then DexScreener. Retries because metadata can lag the launch.
async function lookup(cfg, mint, fetchImpl) {
  try {
    const r = await fetchImpl(cfg.solanaHttpUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAsset', params: { id: mint } }), signal: AbortSignal.timeout(8000) });
    const m = ((await r.json()).result || {}).content;
    const md = m && m.metadata;
    if (md && (md.name || '').trim() && (md.symbol || '').trim()) return { name: md.name.trim(), symbol: md.symbol.trim(), source: 'rpc' };
  } catch {}
  try {
    const r = await fetchImpl(`https://api.dexscreener.com/tokens/v1/solana/${mint}`, { signal: AbortSignal.timeout(8000) });
    const p = (await r.json()).find((x) => x.baseToken && x.baseToken.address === mint);
    if (p && p.baseToken.name) return { name: p.baseToken.name, symbol: p.baseToken.symbol || p.baseToken.name, source: 'dexscreener' };
  } catch {}
  return null;
}

function startMetadataResolver(cfg, tracker, fetchImpl = fetch, delays = [2000, 10000, 30000, 90000, 240000]) {
  const stats = { resolved: 0, failed: 0 };
  function schedule(t) {
    if (t.metaTries >= delays.length) { stats.failed++; return; }
    const d = delays[t.metaTries++];
    setTimeout(async () => {
      if (!tracker.tokens.has(t.mint) || (t.name !== '?' && t.symbol !== '?')) return;
      const m = await lookup(cfg, t.mint, fetchImpl);
      if (m) { t.name = m.name; t.symbol = m.symbol; stats.resolved++; console.log(`resolved ${t.mint.slice(0, 6)}… -> ${m.name} (${m.symbol}) via ${m.source}`); }
      else schedule(t);
    }, d).unref();
  }
  return { stats, watch: (t) => { if (t.name === '?' || t.symbol === '?') schedule(t); } };
}
module.exports = { startMetadataResolver, lookup };
