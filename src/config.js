const n = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
module.exports = {
  port: n('PORT', 8080),
  wsUrl: process.env.PUMP_WS_URL || 'wss://pumpportal.fun/api/data',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChat: process.env.TELEGRAM_CHAT_ID || '',
  windowMs: 60 * 60 * 1000,
  maxTracked: n('MAX_TRACKED', 400),
  minVolumeSol: n('MIN_VOLUME_SOL', 5),
  minLiquiditySol: n('MIN_LIQUIDITY_SOL', 3),
  minTrades: n('MIN_TRADES', 15),
  minUniqueBuyers: n('MIN_UNIQUE_BUYERS', 5),
  spikeWindowMs: n('SPIKE_WINDOW_MIN', 5) * 60 * 1000,
  spikeMinBuySol: n('SPIKE_MIN_BUY_SOL', 3),
  spikeMinBuyRatio: n('SPIKE_MIN_BUY_RATIO', 0.75),
  whaleBuySol: n('WHALE_BUY_SOL', 2),
};
