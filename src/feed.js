const WebSocket = require('ws');

// New launches from PumpPortal's free websocket (per-token trades there need a paid key; see onchain.js).
function startFeed(cfg, tracker, hooks = {}) {
  const status = { connected: false, lastMessageAt: null, reconnects: 0 };
  let ws, retry = 0, watchdog;
  const send = (o) => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));

  function connect() {
    ws = new WebSocket(cfg.wsUrl);
    ws.on('open', () => {
      status.connected = true; retry = 0;
      console.log('feed connected');
      send({ method: 'subscribeNewToken' });
    });
    ws.on('message', (raw) => {
      status.lastMessageAt = Date.now();
      let e; try { e = JSON.parse(raw); } catch { return; }
      if (e.txType === 'create') {
        // Only Pump.fun launches: other launchpads (e.g. pool 'bonk') never trade on the pump program.
        if (e.pool && e.pool !== 'pump') { status.skippedOtherPools = (status.skippedOtherPools || 0) + 1; return; }
        const before = tracker.tokens.has(e.mint);
        if (tracker.addToken(e)) {
          if (!before) { const t = tracker.tokens.get(e.mint); if (hooks.onNew) hooks.onNew(t); if (hooks.onLaunch) hooks.onLaunch(t, e); }
        }
      }
    });
    const down = () => {
      if (status.connected) console.log('feed disconnected');
      status.connected = false;
      clearTimeout(watchdog);
      status.reconnects++;
      setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };
    ws.on('close', down);
    ws.on('error', (err) => { console.error('feed error:', err.message); try { ws.terminate(); } catch {} });
  }
  // If feed goes silent for 2 minutes, force a reconnect.
  setInterval(() => {
    if (status.connected && Date.now() - (status.lastMessageAt || 0) > 120000) { console.log('feed silent, reconnecting'); ws.terminate(); }
  }, 30000).unref();
  connect();
  return status;
}
module.exports = { startFeed };
