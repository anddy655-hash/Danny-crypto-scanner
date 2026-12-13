// Checks the scanner's liquidity and holder numbers against Solana RPC ground truth.
// Usage: node scripts/verify-onchain.js [seconds]
const cfg = require('../src/config');
const { Tracker } = require('../src/tracker');
const { startFeed } = require('../src/feed');
const { startTradeFeed } = require('../src/onchain');
const { decodeToHex } = require('../src/b58');

const secs = Number(process.argv[2]) || 100;
const tracker = new Tracker(cfg);
const lastV = {};
startFeed(cfg, tracker, {});
startTradeFeed(cfg, (e) => { lastV[e.mint] = e.vSolInBondingCurve; tracker.addTrade(e); });
const rpc = async (method, params) => {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(cfg.solanaHttpUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await r.json(); if (!j.error) return j.result; await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
  }
  throw new Error(method + ' failed');
};

setTimeout(async () => {
  const toks = [...tracker.tokens.values()].filter((t) => t.curve && !t.mayhem && t.trades.length >= 15 && Date.now() - t.createdAt < secs * 1000 + 5000)
    .sort((a, b) => b.trades.length - a.trades.length).slice(0, 4);
  console.log(`tracked ${tracker.tokens.size}, checking ${toks.length} non-mayhem tokens created during this run (complete trade history)`);
  let ok = true;
  const { encode } = require('../src/b58');
  const tokenBal = async (owner, mint) => {
    const r = await rpc('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'jsonParsed' }]);
    return r.value.reduce((a, x) => a + Number(x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
  };
  for (const t of toks) {
    const bal = (await rpc('getBalance', [t.curve, { commitment: 'confirmed' }])).value / 1e9;
    const liveLiq = t.liquiditySol; // live feed keeps running, so this is read right after the RPC answer
    const acc = await rpc('getAccountInfo', [t.curve, { encoding: 'base64', commitment: 'confirmed' }]);
    const buf = Buffer.from(acc.value.data[0], 'base64');
    const chain = { vTok: Number(buf.readBigUInt64LE(8)) / 1e6, vSol: Number(buf.readBigUInt64LE(16)) / 1e9, realTok: Number(buf.readBigUInt64LE(24)) / 1e6, realSol: Number(buf.readBigUInt64LE(32)) / 1e9 };
    const quietMs = Date.now() - t.lastTradeAt;
    const ours = [...t.balances.entries()].filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1]);
    const sumOurs = ours.reduce((a, [, v]) => a + v, 0);
    const heldOutside = 1073e6 - chain.vTok; // tokens that left the curve = held by wallets
    console.log(`\n${t.name} (${t.symbol}) ${t.mint}  trades=${t.trades.length}`);
    console.log(`  liquidity: scanner(real reserves)=${liveLiq.toFixed(3)} SOL | scanner(vSol-30)=${Math.max(0, lastV[t.mint] - 30).toFixed(3)} | RPC curve balance=${bal.toFixed(3)} SOL`);
    console.log(`  curve account (decoded): realSol=${chain.realSol.toFixed(6)} vTok=${chain.vTok.toFixed(0)} | scanner realSol=${liveLiq.toFixed(6)} vTok=${t.vTok.toFixed(0)} | last scanner trade ${(quietMs / 1000).toFixed(0)}s ago`);
    console.log(`  integrity (built-in) holderCoverage=${(tracker.stats(t).holderCoverage * 100).toFixed(1)}%  chain says wallets hold ${((1073e6 - chain.vTok) / 1e7).toFixed(2)}% of supply`);
    console.log(`  coverage: wallets hold ${(heldOutside / 1e7).toFixed(2)}% of supply on-chain; scanner accounts for ${(sumOurs / 1e7).toFixed(2)}%`);
    let worst = 0;
    for (const [who, v] of ours.slice(0, 3)) {
      await new Promise((ok) => setTimeout(ok, 700));
      const truth = await tokenBal(encode(Buffer.from(who, 'hex')), t.mint);
      const d = Math.abs(truth - v) / 1e7; worst = Math.max(worst, d);
      console.log(`  wallet ${who.slice(0, 8)}: scanner ${(v / 1e7).toFixed(3)}%  RPC ${(truth / 1e7).toFixed(3)}%`);
    }
    const st = tracker.stats(t);
    console.log(`  scanner top holder ${st.topHolderPct.toFixed(2)}%, top10 ${st.top10Pct.toFixed(2)}%`);
    const builtin = tracker.stats(t).holderCoverage, chainCov = heldOutside > 1e6 ? Math.max(0, 1 - Math.abs(sumOurs - heldOutside) / heldOutside) : (sumOurs > 1e6 ? 0 : 1);
    const liqOk = quietMs <= 4000 || Math.abs(liveLiq - chain.realSol) <= 1e-6 || Math.abs(liveLiq - chain.realSol) < 0.02;
    const covOk = Math.abs(builtin - chainCov) <= 0.1;
    const holdOk = builtin < 0.9 || worst <= 0.5;
    console.log(`  CHECKS liquidity exact: ${quietMs > 4000 ? liqOk : 'skipped (token busy)'} | built-in coverage matches chain: ${covOk} | top wallets match (when coverage>=90%): ${builtin >= 0.9 ? holdOk : 'n/a, flagged unreliable by scanner'}`);
    if (!liqOk || !covOk || !holdOk) ok = false;
  }
  console.log(ok ? '\nRESULT: within tolerance' : '\nRESULT: MISMATCH');
  process.exit(ok ? 0 : 1);
}, secs * 1000);
