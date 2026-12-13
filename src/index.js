const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const { Tracker } = require('./tracker');
const { startFeed } = require('./feed');
const { startMetadataResolver } = require('./metadata');
const { startTradeFeed } = require('./onchain');
const { makeNotifier, formatAlert, formatLevelAlert, formatLaunch, formatStats } = require('./telegram');

const tracker = new Tracker(cfg);
const notifier = makeNotifier(cfg);
const walletFile = require('path').join(cfg.dataDir, 'wallets.json');
console.log(`wallet history loaded: ${tracker.wallets.load(walletFile)} wallets from ${walletFile}`);
const { curveState } = require('./chain');
let chainBusy = false;
setInterval(async () => {
  if (chainBusy) return; chainBusy = true;
  try {
    for (const t of tracker.chainCheckList().slice(0, 5)) {
      try { t.chain = await curveState(cfg.solanaHttpUrl, t.curve); await check(t); } catch (e) { console.error('chain check failed:', e.message); }
    }
  } finally { chainBusy = false; }
}, 10000).unref();
const saveWallets = () => { try { tracker.wallets.save(walletFile); } catch (e) { console.error('wallet save failed:', e.message); } };
setInterval(saveWallets, 60000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { saveWallets(); process.exit(0); });
const startedAt = Date.now();
const recentAlerts = [];

function record(kind, v) {
  recentAlerts.unshift({ at: Date.now(), kind, name: v.name, symbol: v.symbol, mint: v.mint });
  recentAlerts.length = Math.min(recentAlerts.length, 30);
}

// Each alert kind fires at most once per token (flags live on the token).
let levelSent = [];
async function checkLevels(t) {
  if (!cfg.levelAlerts) return;
  for (const L of [1, 2, 3]) {
    const st = t.stages[L];
    if (!st || t.stageAlerted[L]) continue;
    t.stageAlerted[L] = true;
    // Only genuine or mixed momentum alerts; suspicious tokens stay on the dashboard.
    if (st.verdict === 'suspicious' || st.opportunity < cfg['level' + L + 'MinScore']) continue;
    levelSent = levelSent.filter((x) => x > Date.now() - 3600e3);
    if (levelSent.length >= cfg.levelMaxAlertsPerHour) continue;
    levelSent.push(Date.now());
    const v = tracker.view(t);
    record('L' + L, v);
    await notifier.send(formatLevelAlert(v, st));
  }
}
setInterval(() => { for (const t of tracker.advance()) checkLevels(t).catch(console.error); }, 1000).unref();

async function check(t) {
  const s = tracker.stats(t);
  const out = [];
  if (s.unusual && !t.spikeAlerted && s.trades >= 3) { t.spikeAlerted = true; out.push('unusual'); }
  if (s.smartCluster && !t.clusterAlerted) { t.clusterAlerted = true; out.push('cluster'); }
  if (s.smartBuyers.length && !t.smartAlerted) { t.smartAlerted = true; out.push('smart'); }
  if (s.risk === 'high' && s.trades >= 15 && !t.riskAlerted) { t.riskAlerted = true; out.push('risk'); }
  if (s.qualifies && !t.alerted) { t.alerted = true; out.push('qualifying'); }
  for (const k of out) {
    const v = tracker.view(t);
    record(k, v);
    await notifier.send(formatAlert(v, k));
  }
}

const launchSent = [];
function onLaunch(t, e) {
  if (!cfg.notifyLaunches || t.launchAlerted) return;
  const dev = Number(e.solAmount) || 0;
  if (dev < cfg.launchMinDevBuySol) return;
  if (t.name === '?' && !t.launchWaited) { t.launchWaited = true; setTimeout(() => onLaunch(t, e), 6000).unref(); return; } // let the name resolve first
  const cutoff = Date.now() - 3600e3;
  while (launchSent.length && launchSent[0] < cutoff) launchSent.shift();
  if (launchSent.length >= cfg.launchMaxPerHour) return;
  t.launchAlerted = true; launchSent.push(Date.now());
  const v = tracker.view(t);
  record('launch', v);
  notifier.send(formatLaunch(v, dev));
}

const meta = startMetadataResolver(cfg, tracker);
const feed = startFeed(cfg, tracker, { onLaunch, onNew: meta.watch });
const tradeFeed = startTradeFeed(cfg, (e) => { const t = tracker.addTrade(e); if (t) check(t).catch(console.error); });

if (cfg.statsIntervalMin > 0) {
  setInterval(() => notifier.send(formatStats(tracker.snapshot())), cfg.statsIntervalMin * 60000).unref();
}

// Tell the user once if the feed stays down, and once when it recovers.
let downAlerted = false, downSince = null;
setInterval(() => {
  if (feed.connected && tradeFeed.connected) {
    if (downAlerted) notifier.send('✅ Scanner feed reconnected.');
    downAlerted = false; downSince = null; return;
  }
  downSince = downSince || Date.now();
  if (!downAlerted && Date.now() - downSince > cfg.feedDownAlertMin * 60000) {
    downAlerted = true; notifier.send('⚠️ Scanner lost the Pump.fun feed and is retrying.');
  }
}, 15000).unref();

process.on('uncaughtException', (e) => console.error('uncaught:', e));
process.on('unhandledRejection', (e) => console.error('unhandled:', e));
notifier.send('✅ Danny Crypto Scanner started.');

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
  if (url === '/api/scanner') { const rows = tracker.scanner(); return json({ now: Date.now(), total: rows.length, qualifying: rows.filter((r) => r.qualifies).length, rows }); }
  if (url.startsWith('/api/wallet/')) {
    const hex = require('./b58').decodeToHex(decodeURIComponent(url.slice(12)));
    const w = hex && tracker.wallets.get(hex);
    if (!w) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"no history for this wallet"}'); }
    return json({ ...w, winRate: w.wins / w.tokens, successful: tracker.wallets.isSuccessful(w), earlyEntrant: tracker.wallets.isEarlyEntrant(w), missing: tracker.wallets.missing(w) });
  }
  if (url === '/api/tokens') {
    return json({
      ...tracker.snapshot(),
      meta: meta.stats, walletBook: { ...tracker.wallets.counts(), top: tracker.wallets.leaders(15).map((w) => ({ ...w, who: require('./b58').encode(Buffer.from(w.who, 'hex')) })) },
      feed, tradeFeed, preset: cfg.presetName, telegram: notifier.state, alerts: recentAlerts, uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      filters: { minVolumeSol: cfg.minVolumeSol, minLiquiditySol: cfg.minLiquiditySol, minTrades: cfg.minTrades, minUniqueBuyers: cfg.minUniqueBuyers, minBuyRatio: cfg.minBuyRatio, maxTopHolderPct: cfg.maxTopHolderPct, maxTop10HolderPct: cfg.maxTop10HolderPct, minIndependentBuyers: cfg.minIndependentBuyers, smartWallets: tracker.smart.size, maxAgeMin: cfg.maxAgeMin },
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
