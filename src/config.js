const n = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
// FILTER_PRESET picks default thresholds; any individual env var below still overrides it.
const PRESETS = {
  strict:   { vol: 20, liq: 8, trades: 40, buyers: 15, ratio: 0.6, age: 30 },
  balanced: { vol: 5, liq: 3, trades: 15, buyers: 5, ratio: 0.5, age: 60 },
  relaxed:  { vol: 2, liq: 1, trades: 6, buyers: 3, ratio: 0.4, age: 60 },
};
const presetName = PRESETS[process.env.FILTER_PRESET] ? process.env.FILTER_PRESET : 'balanced';
const P = PRESETS[presetName];
module.exports = {
  presetName,
  solanaWsUrl: process.env.SOLANA_WS_URL || 'wss://api.mainnet-beta.solana.com',
  minBuyRatio: n('MIN_BUY_RATIO', P.ratio),
  maxAgeMin: n('MAX_AGE_MIN', P.age),
  port: n('PORT', 8080),
  wsUrl: process.env.PUMP_WS_URL || 'wss://pumpportal.fun/api/data',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChat: process.env.TELEGRAM_CHAT_ID || '',
  windowMs: 60 * 60 * 1000,
  maxTracked: n('MAX_TRACKED', 400),
  minVolumeSol: n('MIN_VOLUME_SOL', P.vol),
  minLiquiditySol: n('MIN_LIQUIDITY_SOL', P.liq),
  minTrades: n('MIN_TRADES', P.trades),
  minUniqueBuyers: n('MIN_UNIQUE_BUYERS', P.buyers),
  spikeWindowMs: n('SPIKE_WINDOW_MIN', 5) * 60 * 1000,
  spikeMinBuySol: n('SPIKE_MIN_BUY_SOL', 3),
  spikeMinBuyRatio: n('SPIKE_MIN_BUY_RATIO', 0.75),
  notifyLaunches: process.env.NOTIFY_LAUNCHES !== 'false',
  launchMinDevBuySol: n('LAUNCH_MIN_DEV_BUY_SOL', 1),
  launchMaxPerHour: n('LAUNCH_MAX_PER_HOUR', 20),
  statsIntervalMin: n('STATS_INTERVAL_MIN', 60),
  feedDownAlertMin: n('FEED_DOWN_ALERT_MIN', 5),
  whaleBuySol: n('WHALE_BUY_SOL', 2),
};
