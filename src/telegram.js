const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function formatAlert(v, kind) {
  const usd = v.marketCapUsd ? ` ($${Math.round(v.marketCapUsd).toLocaleString('en-US')})` : '';
  const head = kind === 'risk' ? '⚠️ <b>HIGH-RISK WARNING</b>' : kind === 'unusual' ? '🔥 <b>Unusual buying</b>' : kind === 'cluster' ? '🧠🧠 <b>Multiple proven wallets bought</b>' : kind === 'smart' ? '🧠 <b>Smart-money wallet bought</b>' : '🚀 <b>Qualifying coin</b>';
  return [
    `${head}: ${esc(v.displayName || v.name)} (${esc(v.displaySymbol || v.symbol)})`,
    `Age: ${Math.floor(v.ageSec / 60)}m`,
    `Market cap: ${v.marketCapSol.toFixed(1)} SOL${usd}`,
    `1h volume: ${v.volumeSol.toFixed(1)} SOL | trades: ${v.trades} (${v.buys}B/${v.sells}S) | buyers: ${v.uniqueBuyers}`,
    `Liquidity: ${v.liquiditySol.toFixed(1)} SOL`,
    v.risk === 'high' && kind !== 'risk' ? '⚠️ HIGH RISK, see reasons below' : '',
    `Score: ${v.score}/100 | Risk: ${v.risk}${v.riskFlags.length ? ' (' + esc(v.riskFlags.join('; ')) + ')' : ''}`,
    `Holders: top ${v.topHolderPct.toFixed(0)}%, top 10 ${v.top10Pct.toFixed(0)}% | independent buyers (5m): ${v.independentBuyers}`,
    ...(v.smartDetail || []).slice(0, 5).map((w) => `Wallet <code>${w.addr}</code> (${w.source === 'configured' ? 'watched' + (w.label ? ': ' + esc(w.label) : '') : `${w.tokens} tokens, ${Math.round((w.winRate || 0) * 100)}% wins, ${(w.netSol || 0).toFixed(1)} SOL net, ${w.profitExits} profitable exits`}) bought ${w.boughtSol.toFixed(2)} SOL ${w.entrySec}s after launch${w.buySig ? ' https://solscan.io/tx/' + w.buySig : ''}`),
    v.unusual ? `Signal: ${esc(v.unusualReasons.join('; '))}` : '',
    `<code>${v.mint}</code>`,
    `https://pump.fun/coin/${v.mint}`,
  ].filter(Boolean).join('\n');
}

const LEVEL_HEAD = { 1: '⚡ <b>LEVEL 1 - ULTRA EARLY</b>', 2: '🚀 <b>LEVEL 2 - EARLY MOMENTUM</b>', 3: '✅ <b>LEVEL 3 - CONFIRMED MOMENTUM</b>' };
function formatLevelAlert(v, st) {
  const hhmmss = (ms) => new Date(ms).toISOString().slice(11, 19) + ' UTC';
  const top = st.parts.filter((p) => p.points > 0).sort((a, b) => b.points - a.points).slice(0, 3).map((p) => `${p.label.toLowerCase()} +${Math.round(p.points)}`).join(', ');
  const m = st.metrics;
  return [
    `${LEVEL_HEAD[st.level]}: ${esc(v.displayName || v.name)} (${esc(v.displaySymbol || v.symbol)})`,
    `Opportunity ${st.opportunity}/100 | ${st.verdict.toUpperCase()} (suspicion ${st.suspicion}/100)`,
    `Detected: ${hhmmss(v.detectedAt)} | evaluated at age ${st.windowSec}s | now ${v.ageSec}s old`,
    `First ${st.windowSec}s: ${m.buyers} buyers, ${m.buySol.toFixed(2)} SOL bought, ${Math.round(m.buyRatio * 100)}% buys, ${m.trades} trades`,
    `Liquidity ${m.liquiditySol.toFixed(1)} SOL | market cap ${m.marketCapSol.toFixed(0)} SOL`,
    `Why: ${top}`,
    st.suspicionReasons.length ? `Caution: ${esc(st.suspicionReasons.join('; '))}` : '',
    st.bundle.count >= 3 ? `Bundle wallets: ${st.bundle.wallets.map((w) => '<code>' + w + '</code>').join(' ')}` : '',
    `<code>${v.mint}</code>`,
    `https://pump.fun/coin/${v.mint}`,
    'Alert only - nothing is bought automatically.',
  ].filter(Boolean).join('\n');
}

function formatLaunch(v, devBuy) {
  return [
    `🆕 <b>New launch</b>: ${esc(v.displayName || v.name)} (${esc(v.displaySymbol || v.symbol)})`,
    `Market cap: ${v.marketCapSol.toFixed(1)} SOL | dev buy: ${Number(devBuy || 0).toFixed(2)} SOL`,
    `<code>${v.mint}</code>`,
    `https://pump.fun/coin/${v.mint}`,
  ].join('\n');
}

function formatStats(d) {
  const h = d.hour;
  const top = [...d.tokens].sort((a, b) => b.volumeSol - a.volumeSol).slice(0, 3)
    .map((t, i) => `${i + 1}. ${esc(t.symbol)} ${t.volumeSol.toFixed(1)} SOL`).join('\n');
  return [
    '📊 <b>Last hour</b>',
    `Launches: ${h.launches} | Trades: ${h.trades}`,
    `Volume: ${h.volumeSol.toFixed(1)} SOL${d.solUsd ? ` ($${Math.round(h.volumeSol * d.solUsd).toLocaleString('en-US')})` : ''}`,
    `Qualifying: ${h.qualifying} | Unusual buying: ${h.unusual}`,
    top ? `Top by volume:\n${top}` : '',
  ].filter(Boolean).join('\n');
}

function makeNotifier(cfg, fetchImpl = fetch) {
  const enabled = Boolean(cfg.telegramToken && cfg.telegramChat);
  const state = { enabled, sent: 0, lastError: null };
  async function sendNow(text) {
    if (!enabled) { console.log('[telegram disabled] would send:\n' + text); return false; }
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.telegramChat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      });
      if (r.status === 429) { const j = await r.json().catch(() => ({})); await new Promise((ok) => setTimeout(ok, ((j.parameters && j.parameters.retry_after) || 5) * 1000)); return sendNow(text); }
      if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 120).replace(cfg.telegramToken, '***')}`);
      state.sent++; state.lastError = null; return true;
    } catch (e) {
      state.lastError = String(e.message).replace(cfg.telegramToken, '***');
      console.error('telegram error:', state.lastError); return false;
    }
  }
  // Serialize sends, max ~1 msg/sec (Telegram limit), so bursts never get dropped.
  let chain = Promise.resolve();
  const send = (text) => (chain = chain.then(() => sendNow(text)).then(async (ok) => { await new Promise((r) => setTimeout(r, 1100)); return ok; }));
  return { send, state };
}
module.exports = { makeNotifier, formatAlert, formatLevelAlert, formatLaunch, formatStats };
