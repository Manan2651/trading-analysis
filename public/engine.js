// Shared analysis engine (browser + Node). Bars: {t (unix sec), o, h, l, c, v}. Every series is
// causal: value at index i uses only bars 0..i, so backtests cannot see the future.

const N = (x) => x == null || Number.isNaN(x);

export function sma(src, n) {
  const out = Array(src.length).fill(null); let sum = 0, cnt = 0;
  for (let i = 0; i < src.length; i++) {
    if (N(src[i])) { sum = 0; cnt = 0; continue; }
    sum += src[i]; cnt++;
    if (cnt > n) { sum -= src[i - n]; cnt = n; }
    if (cnt === n) out[i] = sum / n;
  }
  return out;
}

// Skips leading nulls, seeds with the SMA of the first n valid values.
function smooth(src, n, alpha) {
  const out = Array(src.length).fill(null); let prev = null, seed = [];
  for (let i = 0; i < src.length; i++) {
    const x = src[i]; if (N(x)) continue;
    if (prev == null) { seed.push(x); if (seed.length === n) out[i] = prev = seed.reduce((a, b) => a + b) / n; continue; }
    out[i] = prev = prev + alpha * (x - prev);
  }
  return out;
}
export const ema = (src, n) => smooth(src, n, 2 / (n + 1));
export const rma = (src, n) => smooth(src, n, 1 / n); // Wilder

export function highest(src, n) { return src.map((_, i) => i < n - 1 ? null : Math.max(...src.slice(i - n + 1, i + 1))); }
export function lowest(src, n) { return src.map((_, i) => i < n - 1 ? null : Math.min(...src.slice(i - n + 1, i + 1))); }
export function stdev(src, n) {
  const m = sma(src, n);
  return src.map((_, i) => m[i] == null ? null : Math.sqrt(src.slice(i - n + 1, i + 1).reduce((a, x) => a + (x - m[i]) ** 2, 0) / n));
}

export function rsi(close, n = 14) {
  const up = close.map((c, i) => i ? Math.max(c - close[i - 1], 0) : null);
  const dn = close.map((c, i) => i ? Math.max(close[i - 1] - c, 0) : null);
  const au = rma(up, n), ad = rma(dn, n);
  return close.map((_, i) => au[i] == null ? null : ad[i] === 0 ? 100 : 100 - 100 / (1 + au[i] / ad[i]));
}

export function macd(close, f = 12, s = 26, sig = 9) {
  const a = ema(close, f), b = ema(close, s);
  const line = close.map((_, i) => a[i] == null || b[i] == null ? null : a[i] - b[i]);
  const signal = ema(line, sig);
  return { macd: line, signal, hist: line.map((x, i) => x == null || signal[i] == null ? null : x - signal[i]) };
}

export function trueRange(bars) { return bars.map((b, i) => i ? Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)) : b.h - b.l); }
export const atr = (bars, n = 14) => rma(trueRange(bars), n);

export function bollinger(close, n = 20, k = 2) {
  const mid = sma(close, n), sd = stdev(close, n);
  return { mid, upper: mid.map((m, i) => m == null ? null : m + k * sd[i]), lower: mid.map((m, i) => m == null ? null : m - k * sd[i]) };
}

export function keltner(bars, n = 20, k = 2, atrN = 10) {
  const mid = ema(bars.map(b => b.c), n), a = atr(bars, atrN);
  return { mid, upper: mid.map((m, i) => m == null || a[i] == null ? null : m + k * a[i]), lower: mid.map((m, i) => m == null || a[i] == null ? null : m - k * a[i]) };
}

const istDay = (t) => Math.floor((t + 19800) / 86400);
// Resets every IST calendar day; meaningful on intraday bars only.
export function vwap(bars) {
  let day = null, pv = 0, vol = 0;
  return bars.map(b => {
    if (istDay(b.t) !== day) { day = istDay(b.t); pv = 0; vol = 0; }
    pv += ((b.h + b.l + b.c) / 3) * b.v; vol += b.v;
    return vol ? pv / vol : null;
  });
}

export function supertrend(bars, n = 10, mult = 3) {
  const a = atr(bars, n), line = Array(bars.length).fill(null), dir = Array(bars.length).fill(null);
  let ub = null, lb = null;
  for (let i = 0; i < bars.length; i++) {
    if (a[i] == null) continue;
    const hl2 = (bars[i].h + bars[i].l) / 2, prevC = bars[i - 1]?.c;
    const nu = hl2 + mult * a[i], nl = hl2 - mult * a[i];
    ub = ub == null || nu < ub || prevC > ub ? nu : ub;
    lb = lb == null || nl > lb || prevC < lb ? nl : lb;
    const pd = dir[i - 1] ?? 1;
    dir[i] = pd === 1 ? (bars[i].c < lb ? -1 : 1) : (bars[i].c > ub ? 1 : -1);
    line[i] = dir[i] === 1 ? lb : ub;
  }
  return { line, dir };
}

export function adx(bars, n = 14) {
  const pdm = bars.map((b, i) => { if (!i) return null; const u = b.h - bars[i - 1].h, d = bars[i - 1].l - b.l; return u > d && u > 0 ? u : 0; });
  const mdm = bars.map((b, i) => { if (!i) return null; const u = b.h - bars[i - 1].h, d = bars[i - 1].l - b.l; return d > u && d > 0 ? d : 0; });
  const tr = rma(trueRange(bars).map((x, i) => i ? x : null), n), p = rma(pdm, n), m = rma(mdm, n);
  const pdi = bars.map((_, i) => tr[i] ? 100 * p[i] / tr[i] : null), mdi = bars.map((_, i) => tr[i] ? 100 * m[i] / tr[i] : null);
  const dx = bars.map((_, i) => pdi[i] == null ? null : (pdi[i] + mdi[i]) ? 100 * Math.abs(pdi[i] - mdi[i]) / (pdi[i] + mdi[i]) : 0);
  return { adx: rma(dx, n), pdi, mdi };
}

export function psar(bars, step = 0.02, max = 0.2) {
  const out = Array(bars.length).fill(null); if (bars.length < 2) return out;
  let up = bars[1].c >= bars[0].c, sar = up ? bars[0].l : bars[0].h, ep = up ? bars[0].h : bars[0].l, af = step;
  for (let i = 1; i < bars.length; i++) {
    sar = sar + af * (ep - sar);
    const b = bars[i];
    if (up) {
      sar = Math.min(sar, bars[i - 1].l, bars[i - 2]?.l ?? bars[i - 1].l);
      if (b.l < sar) { up = false; sar = ep; ep = b.l; af = step; }
      else if (b.h > ep) { ep = b.h; af = Math.min(af + step, max); }
    } else {
      sar = Math.max(sar, bars[i - 1].h, bars[i - 2]?.h ?? bars[i - 1].h);
      if (b.h > sar) { up = true; sar = ep; ep = b.h; af = step; }
      else if (b.l < ep) { ep = b.l; af = Math.min(af + step, max); }
    }
    out[i] = sar;
  }
  return out;
}

// shortcut: spans are not shifted 26 bars forward (causal view), plot-only difference from TradingView.
export function ichimoku(bars, t = 9, k = 26, s = 52) {
  const H = bars.map(b => b.h), L = bars.map(b => b.l);
  const mid = (n) => { const hh = highest(H, n), ll = lowest(L, n); return hh.map((x, i) => x == null ? null : (x + ll[i]) / 2); };
  const tenkan = mid(t), kijun = mid(k), spanB = mid(s);
  return { tenkan, kijun, spanA: tenkan.map((x, i) => x == null || kijun[i] == null ? null : (x + kijun[i]) / 2), spanB };
}

export function stochRsi(close, rsiN = 14, stN = 14, kN = 3, dN = 3) {
  const r = rsi(close, rsiN), hh = highestN(r, stN), ll = lowestN(r, stN);
  const raw = r.map((x, i) => x == null || hh[i] == null ? null : hh[i] === ll[i] ? 0 : 100 * (x - ll[i]) / (hh[i] - ll[i]));
  const k = sma(raw, kN); return { k, d: sma(k, dN) };
}
function windowed(src, n, fn) { return src.map((x, i) => { const w = src.slice(i - n + 1, i + 1); return i < n - 1 || w.some(N) ? null : fn(...w); }); }
const highestN = (src, n) => windowed(src, n, Math.max), lowestN = (src, n) => windowed(src, n, Math.min);

export function cci(bars, n = 20) {
  const tp = bars.map(b => (b.h + b.l + b.c) / 3), m = sma(tp, n);
  return tp.map((x, i) => { if (m[i] == null) return null; const md = tp.slice(i - n + 1, i + 1).reduce((a, y) => a + Math.abs(y - m[i]), 0) / n; return md ? (x - m[i]) / (0.015 * md) : 0; });
}
export const momentum = (close, n = 10) => close.map((c, i) => i < n ? null : c - close[i - n]);
export function obv(bars) { let v = 0; return bars.map((b, i) => (v += !i ? 0 : b.c > bars[i - 1].c ? b.v : b.c < bars[i - 1].c ? -b.v : 0)); }
export function mfi(bars, n = 14) {
  const tp = bars.map(b => (b.h + b.l + b.c) / 3);
  return bars.map((_, i) => {
    if (i < n) return null; let pos = 0, neg = 0;
    for (let j = i - n + 1; j <= i; j++) { const f = tp[j] * bars[j].v; if (tp[j] > tp[j - 1]) pos += f; else if (tp[j] < tp[j - 1]) neg += f; }
    return neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
  });
}

const last = (a, k = 1) => a[a.length - k];
export const crossover = (a, b) => last(a) > (typeof b === 'number' ? b : last(b)) && last(a, 2) <= (typeof b === 'number' ? b : last(b, 2));
export const crossunder = (a, b) => last(a) < (typeof b === 'number' ? b : last(b)) && last(a, 2) >= (typeof b === 'number' ? b : last(b, 2));

// Swing pivots: a bar whose high (low) is the extreme of k bars on each side.
export function pivots(bars, k = 3) {
  const highs = [], lows = [];
  for (let i = k; i < bars.length - k; i++) {
    const w = bars.slice(i - k, i + k + 1);
    if (bars[i].h === Math.max(...w.map(b => b.h))) highs.push(bars[i].h);
    if (bars[i].l === Math.min(...w.map(b => b.l))) lows.push(bars[i].l);
  }
  return { highs, lows };
}

export const ta = { sma, ema, rma, rsi, macd, atr, bollinger, keltner, vwap, supertrend, adx, psar, ichimoku, stochRsi, cci, momentum, obv, mfi, highest, lowest, stdev, crossover, crossunder };

const r2 = (x) => x == null ? null : Math.round(x * 100) / 100;
const f2 = (x) => x == null ? 'n/a' : x.toFixed(2);

// Rule-based signal. Each check scores -1/0/+1 and carries its reason; the label comes from the sum.
export function analyze(bars, mode = 'swing', fund = null) {
  const n = bars.length; if (n < 60) return { error: `Only ${n} bars available, need at least 60.` };
  const C = bars.map(b => b.c), i = n - 1, c = C[i];
  const e9 = ema(C, 9), e21 = ema(C, 21), e20 = ema(C, 20), e50 = ema(C, 50), s200 = sma(C, 200);
  const R = rsi(C), M = macd(C), A = atr(bars), ST = supertrend(bars), AD = adx(bars), avgV = sma(bars.map(b => b.v), 20);
  const checks = [], add = (name, score, detail) => checks.push({ name, score, detail });

  if (c > e20[i] && e20[i] > e50[i]) add('EMA trend', 1, `Price ${f2(c)} > EMA20 ${f2(e20[i])} > EMA50 ${f2(e50[i])}: uptrend`);
  else if (c < e20[i] && e20[i] < e50[i]) add('EMA trend', -1, `Price ${f2(c)} < EMA20 ${f2(e20[i])} < EMA50 ${f2(e50[i])}: downtrend`);
  else add('EMA trend', 0, `EMA20 ${f2(e20[i])} / EMA50 ${f2(e50[i])} mixed: no clear trend`);

  if (mode !== 'intraday') {
    if (s200[i] != null) add('200-SMA', c > s200[i] ? 1 : -1, `Price ${c > s200[i] ? 'above' : 'below'} 200-SMA ${f2(s200[i])}`);
    else add('200-SMA', 0, 'Not enough history for 200-SMA');
  }

  const r = R[i];
  if (r >= 55 && r <= 70) add('RSI(14)', 1, `RSI ${f2(r)}: bullish momentum`);
  else if (r > 70) add('RSI(14)', 0, `RSI ${f2(r)}: overbought, strong but stretched`);
  else if (r < 30) add('RSI(14)', 0, `RSI ${f2(r)}: oversold, weak but stretched`);
  else if (r <= 45) add('RSI(14)', -1, `RSI ${f2(r)}: bearish momentum`);
  else add('RSI(14)', 0, `RSI ${f2(r)}: neutral`);

  const h = M.hist[i], hp = M.hist[i - 1];
  if (h > 0 && h >= hp) add('MACD', 1, `MACD above signal, histogram rising (${f2(h)})`);
  else if (h < 0 && h <= hp) add('MACD', -1, `MACD below signal, histogram falling (${f2(h)})`);
  else add('MACD', 0, `MACD histogram ${f2(h)} losing strength`);

  add('Supertrend(10,3)', ST.dir[i], `Supertrend ${ST.dir[i] === 1 ? 'bullish' : 'bearish'}, line at ${f2(ST.line[i])}`);

  const vr = avgV[i] ? bars[i].v / avgV[i] : null, upBar = c >= bars[i].o;
  if (vr != null && vr >= 1.5) add('Volume', upBar ? 1 : -1, `Volume ${vr.toFixed(1)}x 20-bar average on a ${upBar ? 'green' : 'red'} candle`);
  else add('Volume', 0, vr == null ? 'No volume data' : `Volume ${vr.toFixed(1)}x average: no confirmation`);

  if (mode === 'intraday') {
    const vw = vwap(bars)[i];
    add('VWAP', c > vw ? 1 : -1, `Price ${c > vw ? 'above' : 'below'} VWAP ${f2(vw)}`);
  }

  if (mode === 'long' && fund) {
    const p = (x) => x == null ? 'n/a' : (x * 100).toFixed(1) + '%';
    const fc = (name, x, good, bad, txt) => x == null ? add(name, 0, `${name}: not reported`) : add(name, good(x) ? 1 : bad(x) ? -1 : 0, txt);
    fc('ROE', fund.roe, x => x >= 0.15, x => x < 0.08, `ROE ${p(fund.roe)} (good ≥15%, weak <8%)`);
    fc('Debt/Equity', fund.debtToEquity, x => x < 50, x => x > 150, `Debt/Equity ${f2(fund.debtToEquity)}% (good <50%, high >150%)`);
    fc('Revenue growth', fund.revenueGrowth, x => x >= 0.1, x => x < 0, `Revenue growth ${p(fund.revenueGrowth)} YoY`);
    fc('Earnings growth', fund.earningsGrowth, x => x >= 0.1, x => x < 0, `Earnings growth ${p(fund.earningsGrowth)} YoY`);
    fc('P/E', fund.pe, x => x > 0 && x <= 30, x => x <= 0 || x > 60, `Trailing P/E ${f2(fund.pe)} (good 0–30, rich >60)`);
  }

  const score = checks.reduce((a, x) => a + x.score, 0), maxScore = checks.length;
  const adxV = AD.adx[i], trending = adxV >= 20;
  let signal = score >= 4 && trending ? 'STRONG BUY' : score >= 2 ? 'BUY' : score <= -4 && trending ? 'STRONG SELL' : score <= -2 ? 'SELL' : 'HOLD';
  const confidence = Math.round(Math.abs(score) / maxScore * 100);

  // Levels: stop beyond the nearest pivot (if close), else k×ATR; targets at R-multiples.
  const k = { intraday: 1.5, swing: 1.5, long: 3 }[mode], a = A[i], dir = score >= 0 ? 1 : -1;
  const pv = pivots(bars.slice(-150));
  const supports = [...new Set(pv.lows.filter(x => x < c))].sort((x, y) => y - x).slice(0, 3);
  const resistances = [...new Set(pv.highs.filter(x => x > c))].sort((x, y) => x - y).slice(0, 3);
  let stop = c - dir * k * a, stopMethod = `${k}×ATR(14) (${f2(a)}) from price`, plan = null;
  const near = dir === 1 ? supports[0] : resistances[0];
  if (near != null && Math.abs(c - near) <= 2 * k * a && Math.abs(c - near) >= 0.5 * a) {
    stop = near - dir * 0.25 * a; stopMethod = `0.25×ATR beyond nearest swing ${dir === 1 ? 'support' : 'resistance'} ${f2(near)}`;
  }
  let risk = Math.abs(c - stop), targets = [1.5, 2.5, 4].map(m => r2(c + dir * m * risk));
  let entryZone = dir === 1 ? [r2(c - 0.3 * a), r2(c)] : [r2(c), r2(c + 0.3 * a)];
  let targetMethod = `Targets at 1.5R, 2.5R and 4R where R = |entry − stop| = ${f2(risk)}`;
  if (mode === 'intraday') ({ stop, stopMethod, risk, targets, entryZone, targetMethod } = plan = intradayPlan(bars, c, dir, a, vwap(bars)[i]));
  const days = Math.max(1, Math.round(2.5 * risk / (mode === 'intraday' ? a * 75 : a))); // 75 five-min bars per session
  const holding = { intraday: 'Same session; square off by 15:15 IST', swing: `~${days}–${days * 2} trading days (T2 distance ÷ daily ATR)`, long: '6–36 months; review quarterly results' }[mode];

  const conditions = plan ? plan.conditions : {
    validate: dir === 1
      ? [`Close above ${f2(resistances[0] ?? c)} on volume ≥1.5× average (breakout)`, `Or pullback into ${f2(entryZone[0])}–${f2(entryZone[1])} that holds above EMA20 ${f2(e20[i])}`, ...(mode === 'intraday' ? ['Price stays above VWAP'] : [])]
      : [`Close below ${f2(supports[0] ?? c)} on volume ≥1.5× average (breakdown)`, `Or bounce into ${f2(entryZone[0])}–${f2(entryZone[1])} that fails below EMA20 ${f2(e20[i])}`],
    invalidate: [`${mode === 'intraday' ? '5-min' : 'Daily'} close ${dir === 1 ? 'below' : 'above'} ${f2(stop)}`],
  };
  if (signal === 'HOLD') conditions.invalidate.push('Signal is HOLD: fewer than 2 net confirmations, no trade suggested');

  const events = {
    emaCrossUp: crossover(e9, e21), emaCrossDown: crossunder(e9, e21),
    breakout20: c > Math.max(...bars.slice(-21, -1).map(b => b.h)), breakdown20: c < Math.min(...bars.slice(-21, -1).map(b => b.l)),
  };

  return {
    mode, signal, score, maxScore, confidence, direction: dir === 1 ? 'long' : 'short', price: r2(c), barTime: bars[i].t,
    entry: r2(c), entryZone, stop: r2(stop), stopMethod, targets, rr: targets.map(t => '1:' + (Math.abs(t - c) / risk).toFixed(1)), risk: r2(risk), targetMethod,
    ...(plan ? { levels: plan.levels, dailyAtr: plan.dailyAtr, timing: plan.timing, entryAllowed: plan.entryAllowed } : {}),
    supports: supports.map(r2), resistances: resistances.map(r2), checks, holding, conditions, events,
    indicators: { rsi: r2(r), macdHist: r2(h), ema20: r2(e20[i]), ema50: r2(e50[i]), sma200: r2(s200[i]), atr: r2(a), adx: r2(adxV), volRatio: r2(vr), vwap: mode === 'intraday' ? r2(vwap(bars)[i]) : null, supertrend: ST.dir[i] },
    trend: score >= 2 ? 'Up' : score <= -2 ? 'Down' : 'Sideways',
    note: trending ? `ADX ${f2(adxV)}: trending market` : `ADX ${f2(adxV)} < 20: weak trend, STRONG labels withheld`,
  };
}

// Intraday levels: stop just beyond a session level (VWAP, opening range, day/prev-day high-low),
// at least max(1×5m ATR, 0.25%) away and at most 0.5× daily ATR; targets 1R/2R/3R, T1 snapped to a nearby level,
// and flagged when beyond what a typical day (one daily ATR) allows.
export function intradayPlan(bars, c, dir, a5, vw) {
  const days = [];
  for (const b of bars) {
    const d = istDay(b.t), g = days[days.length - 1];
    if (g && g.d === d) { g.h = Math.max(g.h, b.h); g.l = Math.min(g.l, b.l); g.c = b.c; g.bars.push(b); } else days.push({ d, o: b.o, h: b.h, l: b.l, c: b.c, bars: [b] });
  }
  const today = days[days.length - 1], prev = days[days.length - 2], done = days.slice(0, -1);
  const dA = done.length > 15 ? atr(done, 14).at(-1) : done.length ? done.reduce((s, x) => s + x.h - x.l, 0) / done.length : 20 * a5;
  const or = today.bars.slice(0, 3), orh = Math.max(...or.map(b => b.h)), orl = Math.min(...or.map(b => b.l));
  const levels = [['VWAP', vw], ['OR high', orh], ['OR low', orl], ['Day high', today.h], ['Day low', today.l], ...(prev ? [['Prev day high', prev.h], ['Prev day low', prev.l]] : [])]
    .map(([name, price]) => ({ name, price: r2(price) }));
  const minRisk = Math.max(a5, 0.0025 * c), maxRisk = Math.max(minRisk, 0.5 * dA), pad = 0.1 * a5;
  const beyond = levels.filter(l => dir * (c - l.price) >= minRisk - pad).sort((x, y) => dir * (y.price - x.price));
  let stop = beyond[0] ? beyond[0].price - dir * pad : c - dir * minRisk;
  let stopMethod = beyond[0] ? `just ${dir === 1 ? 'below' : 'above'} ${beyond[0].name} ${f2(beyond[0].price)} (min distance max(1×5m ATR, 0.25%) = ${f2(minRisk)})` : `max(1×5m ATR, 0.25% of price) = ${f2(minRisk)}`;
  if (Math.abs(c - stop) > maxRisk) { stop = c - dir * maxRisk; stopMethod = `capped at 0.5× daily ATR (${f2(dA)}); nearest session level is too far`; }
  const risk = Math.abs(c - stop);
  const t1 = levels.filter(l => dir * (l.price - c) >= risk && dir * (l.price - c) <= 2 * risk).sort((x, y) => dir * (x.price - y.price))[0];
  const targets = [t1 ? t1.price : c + dir * risk, c + dir * 2 * risk, c + dir * 3 * risk].map(r2);
  const reach = dir === 1 ? today.l + dA : today.h - dA; // where price gets if today spans one daily ATR
  const stretch = targets.filter(t => dir * (t - reach) > 0).length;
  const edge = dir === 1 ? Math.max(c - a5, Math.min(vw, c - 0.3 * a5)) : Math.min(c + a5, Math.max(vw, c + 0.3 * a5));
  const entryZone = [r2(Math.min(edge, c)), r2(Math.max(edge, c))];
  const now = new Date((bars[bars.length - 1].t + 300 + 19800) * 1000), hm = now.getUTCHours() * 60 + now.getUTCMinutes();
  const entryAllowed = hm >= 570 && hm < 900;
  const timing = hm < 570 ? 'Opening range (09:15–09:30) still forming: wait for it' : hm >= 900 ? 'After 15:00 IST: no new intraday entries' : 'Inside entry window (09:30–15:00 IST)';
  const side = dir === 1 ? 'above' : 'below', opp = dir === 1 ? 'below' : 'above';
  return {
    stop, stopMethod, risk, targets, entryZone, levels, dailyAtr: r2(dA), timing, entryAllowed,
    targetMethod: `T1 = ${t1 ? t1.name : '1R'}, T2 = 2R, T3 = 3R (R = ${f2(risk)}). Typical day range (daily ATR) ${f2(dA)} puts the day's ${dir === 1 ? 'high' : 'low'} near ${f2(reach)}${stretch ? `; ${stretch} target(s) beyond that are stretch goals` : ''}`,
    conditions: {
      validate: [
        dir * (c - (dir === 1 ? orh : orl)) <= 0 ? `5-min close ${side} OR ${dir === 1 ? 'high' : 'low'} ${f2(dir === 1 ? orh : orl)} on volume ≥1.5× average` : `Holding ${side} the opening range; enter on a pullback into ${f2(entryZone[0])}–${f2(entryZone[1])}`,
        `Price stays ${side} VWAP ${f2(vw)}`, 'Entry between 09:30 and 15:00 IST',
      ],
      invalidate: [`5-min close ${opp} ${f2(stop)}`, `5-min close ${opp} VWAP ${f2(vw)}`, 'Square off by 15:15 IST whatever the outcome', ...(entryAllowed ? [] : [timing])],
    },
  };
}

// Hour-of-day behaviour from recent 5-min bars, IST. Descriptive only, not a prediction.
export function entryWindows(bars) {
  const byHour = {};
  for (const b of bars) {
    const hr = new Date((b.t + 19800) * 1000).getUTCHours();
    (byHour[hr] ??= []).push({ range: (b.h - b.l) / b.o * 100, vol: b.v });
  }
  const rows = Object.entries(byHour).map(([hr, xs]) => ({ hour: `${hr}:00–${+hr + 1}:00`, avgRangePct: r2(xs.reduce((a, x) => a + x.range, 0) / xs.length), avgVol: Math.round(xs.reduce((a, x) => a + x.vol, 0) / xs.length) }));
  const today = bars.filter(b => istDay(b.t) === istDay(bars[bars.length - 1].t)).slice(0, 3);
  return { rows, openingRange: today.length ? { high: r2(Math.max(...today.map(b => b.h))), low: r2(Math.min(...today.map(b => b.l))) } : null };
}

// Long-only backtest. Signal on bar i's close, fill at bar i+1's open (no look-ahead).
export function backtest(bars, strategy, o = {}) {
  const { capital = 100000, costPct = 0.15, slipPct = 0.05, stopPct = 0, targetPct = 0 } = o;
  let cash = capital, qty = 0, entry = 0, entryT = 0, pending = null, maxEq = capital, maxDD = 0;
  const trades = [], equity = [], markers = [], plots = {};
  const cost = (v) => v * costPct / 100;
  const exit = (i, px, why) => {
    const proceeds = qty * px; cash += proceeds - cost(proceeds);
    const pnl = proceeds - cost(proceeds) - qty * entry - cost(qty * entry);
    trades.push({ entryT, exitT: bars[i].t, entry: r2(entry), exit: r2(px), qty, pnl: r2(pnl), why });
    markers.push({ time: bars[i].t, position: 'aboveBar', color: '#ef5350', shape: 'arrowDown', text: why });
    qty = 0;
  };
  const series = { open: [], high: [], low: [], close: [], volume: [], time: [] };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (pending === 'buy' && !qty) {
      const px = b.o * (1 + slipPct / 100); qty = Math.floor(cash / (px * (1 + costPct / 100)));
      if (qty > 0) { entry = px; entryT = b.t; cash -= qty * px + cost(qty * px); markers.push({ time: b.t, position: 'belowBar', color: '#26a69a', shape: 'arrowUp', text: 'BUY' }); }
    } else if (pending === 'sell' && qty) exit(i, b.o * (1 - slipPct / 100), 'SELL');
    pending = null;
    if (qty) { // stop first: conservative when both hit in one bar
      const sp = entry * (1 - stopPct / 100), tp = entry * (1 + targetPct / 100);
      if (stopPct && b.l <= sp) exit(i, Math.min(b.o, sp) * (1 - slipPct / 100), 'STOP');
      else if (targetPct && b.h >= tp) exit(i, Math.max(b.o, tp) * (1 - slipPct / 100), 'TARGET');
    }
    series.open.push(b.o); series.high.push(b.h); series.low.push(b.l); series.close.push(b.c); series.volume.push(b.v); series.time.push(b.t);
    const ctx = { i, ...series, bars: bars.slice(0, i + 1), position: qty ? 1 : 0, plot: (name, v) => (plots[name] ??= []).push({ time: b.t, value: v }) };
    const s = i < bars.length - 1 ? strategy(ctx, ta) : null;
    if (s === 'buy' || s === 'sell') pending = s;
    const eq = cash + qty * b.c; equity.push({ time: b.t, value: r2(eq) });
    maxEq = Math.max(maxEq, eq); maxDD = Math.max(maxDD, (maxEq - eq) / maxEq);
  }
  if (qty) exit(bars.length - 1, last(bars).c, 'OPEN@END');
  const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl <= 0);
  const gw = wins.reduce((a, t) => a + t.pnl, 0), gl = -losses.reduce((a, t) => a + t.pnl, 0);
  return {
    trades, equity, markers, plots,
    stats: {
      totalTrades: trades.length, wins: wins.length, losses: losses.length,
      winRate: trades.length ? r2(wins.length / trades.length * 100) : 0,
      netPnl: r2(cash - capital), netPct: r2((cash - capital) / capital * 100), maxDrawdownPct: r2(maxDD * 100),
      profitFactor: gl ? r2(gw / gl) : (gw ? Infinity : 0),
      avgRR: wins.length && losses.length ? r2((gw / wins.length) / (gl / losses.length)) : null,
      buyHoldPct: r2((last(bars).c - bars[0].o) / bars[0].o * 100),
    },
  };
}

// User strategy body runs as a function of (ctx, ta) and returns 'buy' | 'sell' | null.
export function compileStrategy(code) { return new Function('ctx', 'ta', code); }

export const PRESETS = {
  'EMA 9/21 crossover': `// ctx: arrays open/high/low/close/volume/time up to the current bar only.
const fast = ta.ema(ctx.close, 9), slow = ta.ema(ctx.close, 21);
ctx.plot('EMA9', fast.at(-1)); ctx.plot('EMA21', slow.at(-1));
if (ta.crossover(fast, slow)) return 'buy';
if (ta.crossunder(fast, slow)) return 'sell';`,
  'RSI mean reversion': `const r = ta.rsi(ctx.close, 14);
if (!ctx.position && ta.crossover(r, 30)) return 'buy';
if (ctx.position && ta.crossover(r, 70)) return 'sell';`,
  'Supertrend + volume': `const st = ta.supertrend(ctx.bars, 10, 3).dir, v = ta.sma(ctx.volume, 20);
ctx.plot('Supertrend', ta.supertrend(ctx.bars, 10, 3).line.at(-1));
if (st.at(-1) === 1 && st.at(-2) === -1 && ctx.volume.at(-1) > v.at(-1)) return 'buy';
if (st.at(-1) === -1 && st.at(-2) === 1) return 'sell';`,
  'MACD + 200 SMA': `const m = ta.macd(ctx.close), s = ta.sma(ctx.close, 200);
if (ctx.close.at(-1) > s.at(-1) && ta.crossover(m.macd, m.signal)) return 'buy';
if (ta.crossunder(m.macd, m.signal)) return 'sell';`,
};

// 1-week momentum from daily bars (5 sessions). "good" = up ≥ 2% on the week, above a rising EMA20, RSI ≥ 55 (strength, not a forecast).
export function weekMomentum(bars) {
  if (bars.length < 60) return null;
  const close = bars.map(b => b.c), i = bars.length - 1, c = close[i];
  const e20 = ema(close, 20)[i], e50 = ema(close, 50)[i], r = rsi(close)[i];
  const vol5 = bars.slice(-5).reduce((s, b) => s + b.v, 0) / 5, vol20 = bars.slice(-25, -5).reduce((s, b) => s + b.v, 0) / 20;
  const ret1w = (c / close[i - 5] - 1) * 100;
  return { ret1w, ret1m: (c / close[i - 21] - 1) * 100, rsi: r, aboveEma20: c > e20, ema20AboveEma50: e20 > e50,
    volRatio: vol20 ? vol5 / vol20 : null, overbought: r > 75, good: ret1w >= 2 && c > e20 && e20 > e50 && r >= 55 };
}

// Per-bar signal labels with the same technical rules as analyze() (no fundamentals), causal: label[i] uses bars[0..i] only.
// intraday=true → intraday rule set (VWAP, no 200-SMA), used for minute/hour charts.
export function signalSeries(bars, intraday) {
  const C = bars.map(b => b.c), e20 = ema(C, 20), e50 = ema(C, 50), s200 = sma(C, 200), R = rsi(C), M = macd(C), ST = supertrend(bars), AD = adx(bars);
  const avgV = sma(bars.map(b => b.v), 20), VW = intraday ? vwap(bars) : null;
  return bars.map((b, i) => {
    if (i < 59) return null;
    const c = C[i], r = R[i], h = M.hist[i], hp = M.hist[i - 1], vr = avgV[i] ? b.v / avgV[i] : null;
    let s = c > e20[i] && e20[i] > e50[i] ? 1 : c < e20[i] && e20[i] < e50[i] ? -1 : 0;
    if (!intraday && s200[i] != null) s += c > s200[i] ? 1 : -1;
    s += r >= 55 && r <= 70 ? 1 : r < 30 || r > 70 ? 0 : r <= 45 ? -1 : 0;
    s += h > 0 && h >= hp ? 1 : h < 0 && h <= hp ? -1 : 0;
    s += ST.dir[i];
    if (vr != null && vr >= 1.5) s += c >= b.o ? 1 : -1;
    if (intraday) s += c > VW[i] ? 1 : -1;
    const trending = AD.adx[i] >= 20;
    return { score: s, stop: ST.line[i], signal: s >= 4 && trending ? 'STRONG BUY' : s >= 2 ? 'BUY' : s <= -4 && trending ? 'STRONG SELL' : s <= -2 ? 'SELL' : 'HOLD' };
  });
}
// Chart markers: BUY when the label turns buy-side, SELL when it turns sell-side, alternating.
// strongOnly: arrows only when the label turns STRONG BUY / STRONG SELL (trend confirmed by ADX), far fewer whipsaws.
export function signalMarkers(bars, intraday, strongOnly = false) {
  const S = signalSeries(bars, intraday), re = strongOnly ? [/STRONG BUY/, /STRONG SELL/] : [/BUY/, /SELL/];
  const side = (x) => !x ? 0 : re[0].test(x.signal) ? 1 : re[1].test(x.signal) ? -1 : 0, out = [];
  let last = 0; // HOLD in between does not repeat an arrow: BUY → HOLD → BUY draws one BUY
  for (let i = 60; i < bars.length; i++) {
    const d = side(S[i]); if (!d || d === last) continue; last = d;
    out.push({ time: bars[i].t, position: d > 0 ? 'belowBar' : 'aboveBar', shape: d > 0 ? 'arrowUp' : 'arrowDown', color: d > 0 ? '#22b39f' : '#f0605d', text: d > 0 ? 'BUY' : 'SELL' });
  }
  return { markers: out, series: S };
}
