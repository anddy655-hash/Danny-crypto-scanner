const n = (k, d) => (process.env[k] !== undefined && process.env[k] !== '' ? Number(process.env[k]) : d);
// FILTER_PRESET picks default thresholds; any individual env var below still overrides it.
const PRESETS = {
  strict:   { vol: 20, liq: 8, trades: 40, buyers: 15, ratio: 0.6, age: 30, top1: 10, top10: 40 },
  balanced: { vol: 5, liq: 3, trades: 15, buyers: 5, ratio: 0.5, age: 60, top1: 20, top10: 60 },
  relaxed:  { vol: 2, liq: 1, trades: 6, buyers: 3, ratio: 0.4, age: 60, top1: 35, top10: 80 },
};
const presetName = PRESETS[process.env.FILTER_PRESET] ? process.env.FILTER_PRESET : 'balanced';
const P = PRESETS[presetName];
module.exports = {
  presetName,
  solanaWsUrl: process.env.SOLANA_WS_URL || 'wss://api.mainnet-beta.solana.com',
  maxTopHolderPct: n('MAX_TOP_HOLDER_PCT', P.top1),
  maxTop10HolderPct: n('MAX_TOP10_HOLDER_PCT', P.top10),
  minIndependentBuyers: n('MIN_INDEPENDENT_BUYERS', 8),
  maxBuyerShare: n('MAX_SINGLE_BUYER_SHARE', 0.4),
  // SMART_WALLETS="addr1,label=addr2": wallets you trust. Alerts fire when one buys a tracked token.
  smartWallets: (process.env.SMART_WALLETS || '').split(',').map((x) => x.trim()).filter(Boolean),
  dataDir: process.env.DATA_DIR || './data',
  solanaHttpUrl: process.env.SOLANA_HTTP_URL || 'https://api.mainnet-beta.solana.com',
  // A wallet is "successful" after enough finished positions with a good win rate and net profit.
  walletMinTokens: n('WALLET_MIN_TOKENS', 5),
  walletMinWinRate: n('WALLET_MIN_WIN_RATE', 0.6),
  walletMinNetSol: n('WALLET_MIN_NET_SOL', 2),
  walletFinalizeMin: n('WALLET_FINALIZE_MIN', 30), // a position is scored when its token is this old
  walletMinProfitExits: n('WALLET_MIN_PROFIT_EXITS', 3), // successful needs this many positions closed (>=50% sold) at a profit
  walletMinEarlyRate: n('WALLET_MIN_EARLY_RATE', 0.6), // "early entrant" label: share of scored tokens entered within WALLET_EARLY_SEC
  smartClusterMin: n('SMART_CLUSTER_MIN', 2), // distinct history-proven wallets buying one token
  levelAlerts: (process.env.LEVEL_ALERTS || 'true') !== 'false',
  level1MinScore: n('LEVEL1_MIN_SCORE', 50),
  level2MinScore: n('LEVEL2_MIN_SCORE', 55),
  level3MinScore: n('LEVEL3_MIN_SCORE', 60),
  levelMaxAlertsPerHour: n('LEVEL_MAX_ALERTS_PER_HOUR', 30),
  walletMinPositionSol: n('WALLET_MIN_POSITION_SOL', 0.3), // ignore dust positions
  walletWinReturn: n('WALLET_WIN_RETURN', 0.25), // a win = at least +25% on the SOL put in
  walletEarlySec: n('WALLET_EARLY_SEC', 60),
  minHolderCoverage: n('MIN_HOLDER_COVERAGE', 0.8),
  requireHolderData: process.env.REQUIRE_HOLDER_DATA === 'true', // true = unreliable holder data fails the holder filters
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
