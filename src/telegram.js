const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function formatAlert(v, kind) {
  const usd = v.marketCapUsd ? ` ($${Math.round(v.marketCapUsd).toLocaleString('en-US')})` : '';
  const head = kind === 'unusual' ? '🔥 <b>Unusual buying</b>' : '🚀 <b>Qualifying coin</b>';
  return [
    `${head}: ${esc(v.name)} (${esc(v.symbol)})`,
    `Age: ${Math.floor(v.ageSec / 60)}m`,
    `Market cap: ${v.marketCapSol.toFixed(1)} SOL${usd}`,
    `1h volume: ${v.volumeSol.toFixed(1)} SOL | trades: ${v.trades} (${v.buys}B/${v.sells}S) | buyers: ${v.uniqueBuyers}`,
    `Liquidity: ${v.liquiditySol.toFixed(1)} SOL`,
    v.unusual ? `Signal: ${esc(v.unusualReasons.join('; '))}` : '',
    `<code>${v.mint}</code>`,
    `https://pump.fun/coin/${v.mint}`,
  ].filter(Boolean).join('\n');
}

function makeNotifier(cfg, fetchImpl = fetch) {
  const enabled = Boolean(cfg.telegramToken && cfg.telegramChat);
  const state = { enabled, sent: 0, lastError: null };
  async function send(text) {
    if (!enabled) { console.log('[telegram disabled] would send:\n' + text); return false; }
    try {
      const r = await fetchImpl(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.telegramChat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 120).replace(cfg.telegramToken, '***')}`);
      state.sent++; state.lastError = null; return true;
    } catch (e) {
      state.lastError = String(e.message).replace(cfg.telegramToken, '***');
      console.error('telegram error:', state.lastError); return false;
    }
  }
  return { send, state };
}
module.exports = { makeNotifier, formatAlert };
