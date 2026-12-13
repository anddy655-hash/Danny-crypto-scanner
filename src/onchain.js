const WebSocket = require('ws');

const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const TRADE_EVENT = Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]); // Anchor discriminator of pump.fun TradeEvent
const { encode: b58 } = require('./b58');

// Decode a "Program data: <base64>" log line into a trade, or null.
function parseTrade(b64) {
  const b = Buffer.from(b64, 'base64');
  if (b.length < 121 || !b.subarray(0, 8).equals(TRADE_EVENT)) return null;
  const vSol = b.readBigUInt64LE(97), vTok = b.readBigUInt64LE(105);
  if (vTok === 0n) return null;
  return {
    mint: b58(b.subarray(8, 40)),
    txType: b[56] === 1 ? 'buy' : 'sell',
    solAmount: Number(b.readBigUInt64LE(40)) / 1e9,
    tokenAmount: Number(b.readBigUInt64LE(48)) / 1e6,
    traderPublicKey: b.subarray(57, 89).toString('hex'),
    vSolInBondingCurve: Number(vSol) / 1e9,
    vTokenReserves: Number(vTok) / 1e6,
    realSolReserves: Number(b.readBigUInt64LE(113)) / 1e9,
    marketCapSol: (Number(vSol) * 1e6) / Number(vTok), // 1B supply, 6 decimals
  };
}

// Read-only: subscribes to logs of the Pump.fun program on a Solana RPC websocket.
function startTradeFeed(cfg, onTrade) {
  const status = { connected: false, lastMessageAt: null, reconnects: 0 };
  let ws, retry = 0;
  function connect() {
    ws = new WebSocket(cfg.solanaWsUrl);
    ws.on('open', () => {
      status.connected = true; retry = 0; console.log('trade feed connected');
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [PUMP_PROGRAM] }, { commitment: 'confirmed' }] }));
    });
    ws.on('message', (raw) => {
      status.lastMessageAt = Date.now();
      let m; try { m = JSON.parse(raw); } catch { return; }
      const v = m.params && m.params.result && m.params.result.value;
      if (!v || v.err) return;
      for (const l of v.logs) {
        if (!l.startsWith('Program data: ')) continue;
        try { const t = parseTrade(l.slice(14)); if (t) { t.signature = m.params.result.value.signature; t.slot = m.params.result.context && m.params.result.context.slot; onTrade(t); } } catch {}
      }
    });
    const down = () => {
      if (status.connected) console.log('trade feed disconnected');
      status.connected = false; status.reconnects++;
      setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };
    ws.on('close', down);
    ws.on('error', (e) => { console.error('trade feed error:', e.message); try { ws.terminate(); } catch {} });
  }
  setInterval(() => {
    if (status.connected && Date.now() - (status.lastMessageAt || 0) > 60000) { console.log('trade feed silent, reconnecting'); ws.terminate(); }
  }, 20000).unref();
  connect();
  return status;
}
module.exports = { startTradeFeed, parseTrade, b58 };
