const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { Tracker } = require('./tracker');
const { startFeed } = require('./feed');
const { makeNotifier, formatAlert } = require('./telegram');

const tracker = new Tracker(cfg);
const notifier = makeNotifier(cfg);
const startedAt = Date.now();
const recentAlerts = [];

async function check(t) {
  const s = tracker.stats(t);
  const kinds = [];
  if (s.qualifies && !t.alerted) { t.alerted = true; kinds.push('qualifying'); }
  if (s.qualifies && s.unusual && !t.spikeAlerted) { t.spikeAlerted = true; t.alerted = true; kinds.length = 0; kinds.push('unusual'); }
  for (const k of kinds) {
    const v = tracker.view(t);
    recentAlerts.unshift({ at: Date.now(), kind: k, name: v.name, symbol: v.symbol, mint: v.mint });
    recentAlerts.length = Math.min(recentAlerts.length, 30);
    await notifier.send(formatAlert(v, k));
  }
}

const feed = startFeed(cfg, tracker, { onTrade: (t) => check(t).catch(console.error) });

async function refreshSolPrice() {
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
    const j = await r.json();
    if (j.solana && j.solana.usd) tracker.solUsd = j.solana.usd;
  } catch (e) { console.error('sol price error:', e.message); }
}
refreshSolPrice(); setInterval(refreshSolPrice, 120000).unref();
setInterval(() => tracker.prune(), 60000).unref();

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const json = (o) => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  if (url === '/health') return json({ ok: true });
  if (url === '/api/tokens') {
    return json({
      ...tracker.snapshot(),
      feed: feed, telegram: notifier.state, alerts: recentAlerts, uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      filters: { minVolumeSol: cfg.minVolumeSol, minLiquiditySol: cfg.minLiquiditySol, minTrades: cfg.minTrades, minUniqueBuyers: cfg.minUniqueBuyers },
    });
  }
  const file = path.join(__dirname, '..', 'public', url === '/' ? 'index.html' : url);
  if (!file.startsWith(path.join(__dirname, '..', 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); return res.end('not found');
  }
  res.writeHead(200, { 'content-type': types[path.extname(file)] || 'text/plain' });
  fs.createReadStream(file).pipe(res);
}).listen(cfg.port, '0.0.0.0', () => console.log(`dashboard on :${cfg.port}`));

if (!notifier.state.enabled) console.warn('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set: alerts are logged only.');
