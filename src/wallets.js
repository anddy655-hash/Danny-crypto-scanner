const fs = require('fs');
const path = require('path');

// Wallet history across tokens this scanner has watched. A wallet's outcome on a token is
// estimated: SOL out + remaining tokens valued at the last seen price, minus SOL in.
class WalletBook {
  constructor(cfg) { this.cfg = cfg; this.map = new Map(); this.dirty = false; }

  record(who, o) {
    let w = this.map.get(who);
    if (!w) { w = { tokens: 0, wins: 0, netSol: 0, spentSol: 0, early: 0, last: 0, recent: [] }; this.map.set(who, w); }
    w.tokens++; w.spentSol += o.in; w.netSol += o.net; w.last = o.at;
    if (o.win) w.wins++;
    if (o.early) w.early++;
    (w.recent = w.recent || []).unshift({ mint: o.mint, symbol: o.symbol, in: +o.in.toFixed(3), net: +o.net.toFixed(3), win: !!o.win, early: !!o.early, at: o.at });
    w.recent.length = Math.min(w.recent.length, 20);
    this.dirty = true;
  }

  isSuccessful(w) {
    const c = this.cfg;
    return !!w && w.tokens >= c.walletMinTokens && w.wins / w.tokens >= c.walletMinWinRate && w.netSol >= c.walletMinNetSol;
  }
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
      .map(([who, w]) => ({ who, ...w, winRate: w.wins / w.tokens, qualified: this.isSuccessful(w) }));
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
