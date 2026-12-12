import assert from 'node:assert/strict';
import * as E from './public/engine.js';

const close = (x, y, eps = 1e-6) => assert.ok(Math.abs(x - y) < eps, `${x} != ${y}`);

// Basic indicator math
assert.deepEqual(E.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
close(E.ema([1, 2, 3, 4, 5], 3)[4], 4); // seed 2, then 3, then 4
assert.equal(E.rsi(Array.from({ length: 30 }, (_, i) => i)).at(-1), 100); // only up moves
assert.ok(E.crossover([1, 3], [2, 2]) && !E.crossover([3, 3], [2, 2]));

// Synthetic steady uptrend with noise and rising volume
const bars = Array.from({ length: 300 }, (_, i) => {
  const c = 100 + i * 0.5 + Math.sin(i / 3) * 2;
  return { t: 1.7e9 + i * 86400, o: c - 0.4, h: c + 1.5, l: c - 1.5, c, v: 1000 + i * 10 };
});
const a = E.analyze(bars, 'swing');
assert.ok(/BUY/.test(a.signal), `uptrend should be buy-side, got ${a.signal}`);
assert.ok(a.stop < a.entry && a.entry < a.targets[0] && a.targets[0] < a.targets[1] && a.targets[1] < a.targets[2]);
close(a.targets[1] - a.entry, 2.5 * a.risk, 0.02);
assert.ok(E.analyze(bars.slice(0, 30)).error, 'too few bars must error, not guess');

// Backtest: buy on bar 10 close fills at bar 11 open; the strategy never sees future bars.
let maxSeen = 0;
const r = E.backtest(bars, (ctx) => { maxSeen = Math.max(maxSeen, ctx.close.length - 1 - ctx.i); return ctx.i === 10 ? 'buy' : ctx.i === 20 ? 'sell' : null; }, { costPct: 0.1, slipPct: 0 });
assert.equal(maxSeen, 0, 'look-ahead leak');
assert.equal(r.trades.length, 1);
close(r.trades[0].entry, Math.round(bars[11].o * 100) / 100);
close(r.trades[0].exit, Math.round(bars[21].o * 100) / 100);
const t = r.trades[0], gross = t.qty * (bars[21].o - bars[11].o);
assert.ok(t.pnl < gross, 'costs must reduce P/L');

// Stop-loss exits at the stop (or the open if it gapped through)
const r2 = E.backtest(bars.map((b, i) => i === 15 ? { ...b, l: b.l - 50 } : b), (ctx) => ctx.i === 10 ? 'buy' : null, { stopPct: 5, costPct: 0, slipPct: 0 });
assert.equal(r2.trades[0].why, 'STOP');

// Intraday: 20 sessions of 5-min bars, levels must be on the right side, sane width, R-multiples honest.
const ib = []; let px = 1000;
for (let d = 0; d < 20; d++) for (let k = 0; k < 75; k++) {
  const t = Math.floor(1.7e9 / 86400) * 86400 - 19800 + d * 86400 + 33300 + k * 300; // IST midnight + 09:15 + k×5m
  px += 0.3 + Math.sin(k / 4) * 0.8;
  ib.push({ t, o: px - 0.2, h: px + 1, l: px - 1, c: px, v: 1000 + k });
}
const ia = E.analyze(ib, 'intraday');
assert.equal(ia.direction, 'long');
assert.ok(ia.stop < ia.entry && ia.entry - ia.stop >= 0.0025 * ia.entry - 1e-9, 'stop at least 0.25% away');
assert.ok(ia.entry - ia.stop <= 0.5 * ia.dailyAtr + 1e-9, 'stop within half a daily ATR');
assert.ok(ia.targets[0] <= ia.targets[1] && ia.targets[1] < ia.targets[2]);
assert.equal(ia.rr[1], '1:2.0');
assert.ok(ia.entryZone[0] <= ia.entryZone[1] && ia.entryZone[1] === ia.entry);
assert.equal(ia.entryAllowed, false, 'last bar ends 15:30, no new entries');

// Weekly momentum: steady uptrend with a +6% final week is "good"; a falling series is not.
const up = Array.from({ length: 80 }, (_, i) => ({ t: i, o: 100 + i * 0.3, h: 101 + i * 0.3, l: 99 + i * 0.3, c: 100 + i * 0.3 + (i >= 75 ? (i - 74) * 1.2 : 0), v: 1000 }));
const wm = E.weekMomentum(up);
close(wm.ret1w, (up[79].c / up[74].c - 1) * 100);
assert.ok(wm.good && wm.aboveEma20);
assert.equal(E.weekMomentum(up.map((b, i) => ({ ...b, c: 200 - i }))).good, false);
assert.equal(E.weekMomentum(up.slice(0, 30)), null);

// Per-bar signal series must agree with analyze() on the last bar (both rule sets), and markers only on flips.
for (const [bs, intra] of [[ib, true], [bars, false]]) {
  const ser = E.signalSeries(bs, intra), last = ser.at(-1), a = E.analyze(bs, intra ? 'intraday' : 'swing');
  assert.equal(last.signal, a.signal); assert.equal(last.score, a.score);
  const sub = E.signalSeries(bs.slice(0, 120), intra); assert.deepEqual(sub[119], ser[119], 'look-ahead in signalSeries');
}
const mk = E.signalMarkers(ib, true);
mk.markers.forEach((m, k) => k && assert.notEqual(m.shape, mk.markers[k - 1].shape, 'consecutive markers must alternate'));
const strongMk = E.signalMarkers(ib, true, true).markers;
strongMk.forEach(m => assert.match(E.signalSeries(ib, true)[ib.findIndex(b => b.t === m.time)].signal, /^STRONG/));

console.log('engine self-check passed');
