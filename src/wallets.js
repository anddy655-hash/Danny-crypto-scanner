const fs = require('fs');
const path = require('path');

// Wallet history across tokens this scanner has watched. A wallet's outcome on a token is
// estimated: SOL out + remaining tokens valued at the last seen price, minus SOL in.
class WalletBook {
  constructor(cfg) { this.cfg = cfg; this.map = new Map(); this.dirty = false; }

  record(who, o) {
    let w = this.map.get(who);
    if (!w) { w = { tokens: 0, wins: 0, netSol: 0, spentSol: 0, early: 0, last: 0, exits: 0, profitExits: 0, realisedSol: 0, recent: [] }; this.map.set(who, w); }
    w.tokens++; w.spentSol += o.in; w.netSol += o.net; w.last = o.at;
    if (o.win) w.wins++;
    if (o.early) w.early++;
    if (o.exited) w.exits = (w.exits || 0) + 1;
    if (o.profitExit) w.profitExits = (w.profitExits || 0) + 1;
    w.realisedSol = (w.realisedSol || 0) + (o.realised || 0);
    (w.recent = w.recent || []).unshift({ mint: o.mint, symbol: o.symbol, in: +o.in.toFixed(3), net: +o.net.toFixed(3), win: !!o.win, early: !!o.early, out: +(o.out || 0).toFixed(3), realised: +(o.realised || 0).toFixed(3), exited: !!o.exited, profitExit: !!o.profitExit, entrySec: o.entrySec, buySig: o.buySig || null, sellSig: o.sellSig || null, at: o.at });
    w.recent.length = Math.min(w.recent.length, 20);
    this.dirty = true;
  }

  isSuccessful(w) {
    const c = this.cfg;
    return !!w && this.missing(w).length === 0;
  }
  // What a wallet still lacks before it may be called successful. Empty list = enough evidence.
  missing(w) {
    const c = this.cfg, m = [];
    if (w.tokens < c.walletMinTokens) m.push(`${c.walletMinTokens - w.tokens} more scored tokens`);
    if (w.tokens && w.wins / w.tokens < c.walletMinWinRate) m.push(`win rate ${Math.round(100 * w.wins / w.tokens)}% < ${Math.round(c.walletMinWinRate * 100)}%`);
    if (w.netSol < c.walletMinNetSol) m.push(`net ${w.netSol.toFixed(1)} < ${c.walletMinNetSol} SOL`);
    if ((w.profitExits || 0) < (c.walletMinProfitExits || 0)) m.push(`${c.walletMinProfitExits - (w.profitExits || 0)} more profitable exits`);
    return m;
  }
  isEarlyEntrant(w) { return !!w && w.tokens >= this.cfg.walletMinTokens && w.early / w.tokens >= (this.cfg.walletMinEarlyRate || 0.6); }
  successful(who) { const w = this.map.get(who); return this.isSuccessful(w) ? w : null; }
  get(who) { return this.map.get(who) || null; }

  top(n = 20) {
    return [...this.map.entries()].filter(([, w]) => this.isSuccessful(w))
      .sort((a, b) => b[1].netSol - a[1].netSol).slice(0, n)
      .map(([who, w]) => ({ who, ...w, winRate: w.wins / w.tokens }));
  }
  // Best wallets so far, qualified or not, with their real finished-position record.
  leaders(n = 10) {
    return [...this.map.entries()].filter(([, w]) => w.tokens >= 2).sort((a, b) => b[1].netSol - a[1].netSol).slice(0, n)
      .map(([who, w]) => ({ who, ...w, winRate: w.wins / w.tokens, qualified: this.isSuccessful(w), earlyEntrant: this.isEarlyEntrant(w), missing: this.missing(w) }));
  }
  counts() {
    let successful = 0;
    for (const w of this.map.values()) if (this.isSuccessful(w)) successful++;
    return { wallets: this.map.size, successful };
  }

  // Only wallets seen on 2+ tokens are persisted; single-token wallets carry no history.
  save(file) {
    if (!this.dirty || !file) return;
    const cut = Date.now() - 14 * 86400e3;
    const rows = [...this.map.entries()].filter(([, w]) => w.tokens >= 2 && w.last >= cut).slice(-100000);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(rows));
    fs.renameSync(file + '.tmp', file);
    this.dirty = false;
  }
  load(file) {
    try { for (const [k, w] of JSON.parse(fs.readFileSync(file, 'utf8'))) this.map.set(k, w); } catch {}
    return this.map.size;
  }
}
module.exports = { WalletBook };
