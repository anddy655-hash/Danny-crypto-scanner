const WebSocket = require('ws');

// Connects to PumpPortal's free public websocket. Read-only: only subscribe calls are sent.
function startFeed(cfg, tracker, hooks = {}) {
  const status = { connected: false, lastMessageAt: null, reconnects: 0 };
  let ws, retry = 0, watchdog;
  const subscribed = new Set();

  const send = (o) => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));

  tracker.onEvict = (mints) => {
    mints.forEach((m) => subscribed.delete(m));
    if (mints.length) send({ method: 'unsubscribeTokenTrade', keys: mints });
  };

  function connect() {
    ws = new WebSocket(cfg.wsUrl);
    ws.on('open', () => {
      status.connected = true; retry = 0;
      console.log('feed connected');
      send({ method: 'subscribeNewToken' });
      const keys = [...subscribed];
      if (keys.length) send({ method: 'subscribeTokenTrade', keys });
    });
    ws.on('message', (raw) => {
      status.lastMessageAt = Date.now();
      let e; try { e = JSON.parse(raw); } catch { return; }
      if (e.txType === 'create') {
        const before = tracker.tokens.has(e.mint);
        if (tracker.addToken(e)) {
          subscribed.add(e.mint);
          if (!before && hooks.onLaunch) hooks.onLaunch(tracker.tokens.get(e.mint), e);
          send({ method: 'subscribeTokenTrade', keys: [e.mint] });
        }
      } else if (e.txType === 'buy' || e.txType === 'sell') {
        const t = tracker.addTrade(e);
        if (t && hooks.onTrade) hooks.onTrade(t);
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
