// Verifies the scanner's current risk inputs against Solana RPC for the tokens it flags.
// Usage: node scripts/verify-risk.js [max-tokens]   (scanner must be running on :8080)
const cfg = require('../src/config');
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const rpc = async (method, params) => {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(cfg.solanaHttpUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (r.ok) { const j = await r.json(); if (!j.error) return j.result; }
    await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
  }
  return null;
};
const bal = async (owner, mint) => {
  const r = await rpc('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed' }]);
  return r ? r.value.reduce((a, x) => a + Number(x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0) : null;
};
(async () => {
  const d = await (await fetch('http://localhost:8080/api/tokens')).json();
  const byMint = Object.fromEntries(d.tokens.map((t) => [t.mint, t]));
  const list = [...d.highRisk, ...d.tokens.filter((t) => t.qualifies && t.risk !== 'high').map((t) => t.mint)].slice(0, Number(process.argv[2]) || 8);
  console.log(`scanner reports ${d.highRisk.length} high-risk tokens; verifying ${list.length} (high-risk first, then qualifying)\n`);
  let fails = 0;
  for (const m of list) {
    const t = byMint[m]; const out = [];
    const mintAcc = await rpc('getAccountInfo', [m, { encoding: 'jsonParsed' }]);
    const info = mintAcc && mintAcc.value && mintAcc.value.data.parsed && mintAcc.value.data.parsed.info;
    const mintOk = !!mintAcc.value && TOKEN_PROGRAMS.includes(mintAcc.value.owner) && mintAcc.value.data.parsed.type === 'mint';
    out.push(`mint is a real SPL mint on chain: ${mintOk}${info ? ` (decimals ${info.decimals}, supply ${(Number(info.supply) / 10 ** info.decimals / 1e6).toFixed(0)}M, mint authority ${info.mintAuthority ? 'present' : 'revoked'})` : ''}`);
    if (!mintOk) fails++;
    if (t.mayhem || !t.curve) {
      out.push(`curve/liquidity: skipped (${t.mayhem ? 'mayhem tokens share a curve key' : 'launch event had no curve address'})`);
    } else {
      const curve = await rpc('getAccountInfo', [t.curve, { encoding: 'base64' }]);
      const owned = curve && curve.value && curve.value.owner === PUMP;
      const buf = owned ? Buffer.from(curve.value.data[0], 'base64') : null;
      const realSol = buf ? Number(buf.readBigUInt64LE(32)) / 1e9 : null;
      const linked = (await bal(t.curve, m)) !== null && ((await rpc('getTokenAccountsByOwner', [t.curve, { mint: m }, { encoding: 'jsonParsed' }])) || { value: [] }).value.length > 0;
      const fresh = await (await fetch('http://localhost:8080/api/tokens')).json();
      const now = fresh.tokens.find((x) => x.mint === m) || t;
      const liqOk = realSol !== null && (now.lastTradeAgoSec < 3 ? Math.abs(now.liquiditySol - realSol) < Math.max(0.3, realSol * 0.03) : Math.abs(now.liquiditySol - realSol) < 0.001);
      out.push(`curve account owned by Pump.fun program: ${!!owned} | curve holds this mint's tokens (contract <-> curve link): ${linked}`);
      out.push(`liquidity scanner ${now.liquiditySol.toFixed(4)} SOL vs chain ${realSol === null ? 'n/a' : realSol.toFixed(4)} SOL (last scanner trade ${now.lastTradeAgoSec}s ago): ${liqOk}`);
      if (!owned || !linked || !liqOk) fails++;
    }
    if (t.topHolderAddr) {
      const truth = await bal(t.topHolderAddr, m);
      const mine = t.topHolderPct;
      const ok = truth === null ? false : Math.abs(truth / 1e7 - mine) < 1;
      out.push(`top holder ${t.topHolderAddr.slice(0, 6)}… scanner ${mine.toFixed(2)}% vs chain ${truth === null ? 'n/a' : (truth / 1e7).toFixed(2)}% (data match ${Math.round(t.holderCoverage * 100)}%): ${ok ? 'MATCH' : t.holderDataOk ? 'MISMATCH' : 'mismatch, but scanner already flags this token unreliable'}`);
      if (!ok && t.holderDataOk) fails++;
    }
    console.log(`${t.displayName} [${t.risk}] ${m}\n  reasons: ${t.riskFlags.join(' | ') || 'none'}\n  ${out.join('\n  ')}\n`);
  }
  // Liquidity-drop warnings: re-read each flagged curve from the chain and compare with what the scanner concluded.
  const drops = d.tokens.filter((t) => t.riskFlags.some((f) => f.includes('fell from')));
  console.log(`liquidity-drop warnings: ${drops.length}`);
  for (const t of drops) {
    const c = t.curve ? await rpc('getAccountInfo', [t.curve, { encoding: 'base64' }]) : null;
    const buf = c && c.value && c.value.owner === PUMP ? Buffer.from(c.value.data[0], 'base64') : null;
    const sol = buf ? Number(buf.readBigUInt64LE(32)) / 1e9 : null, complete = buf ? buf[48] === 1 : null;
    const real = sol !== null && !complete && sol < t.peakLiquiditySol * 0.25;
    const said = t.riskDetail.find((r) => r.text.includes('fell from'));
    const agree = (said.level === 'severe') === real || (complete && said.level === 'info');
    console.log(`  ${t.displayName} ${t.mint}\n    peak ${t.peakLiquiditySol.toFixed(1)} SOL -> scanner ${t.liquiditySol.toFixed(2)} SOL; chain curve ${sol === null ? 'n/a' : sol.toFixed(2) + ' SOL'}, completed=${complete}\n    scanner verdict [${said.level}]: ${said.text}\n    verdict agrees with chain: ${agree}`);
    if (!agree) fails++;
  }
  console.log(fails ? `RESULT: ${fails} token(s) failed verification` : 'RESULT: all checks passed');
})();
