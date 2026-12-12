import * as E from './engine.js';

// ---------- helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 2) => x == null || !isFinite(x) ? '—' : Number(x).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x) => x == null ? '—' : `<span class="${x >= 0 ? 'up' : 'down'}">${x >= 0 ? '+' : ''}${fmt(x)}%</span>`;
const ratio = (x) => x == null ? '—' : fmt(x * 100, 1) + '%';
const big = (x) => x == null ? '—' : x >= 1e12 ? fmt(x / 1e12) + ' T' : x >= 1e7 ? fmt(x / 1e7) + ' Cr' : fmt(x, 0);
const ist = (t) => t ? new Date(t * (t < 1e12 ? 1000 : 1)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : '—';
const short = (s) => esc(String(s).replace(/\.NS$/, ''));
const sigTag = (s) => s ? `<span class="sig sig-${s.replace(' ', '-')}">${s}</span>` : '—';
async function api(path, opts) {
  for (let k = 0; ; k++) {
    let r;
    try { r = await fetch(path, opts); } catch {
      // transient connection drops (e.g. a recycled keep-alive socket) are retried; GETs only
      if (k < 2 && !opts?.method) { await new Promise(res => setTimeout(res, 800 * (k + 1))); continue; }
      throw new Error('Could not reach the app server (network error). Check that it is running');
    }
    const j = await r.json().catch(() => ({ error: r.statusText }));
    if (!r.ok) throw new Error(j.error || r.statusText); return j;
  }
}
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem('tt:' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('tt:' + k, JSON.stringify(v)),
};
const settings = () => ({ panels: { indices: true, movers: true, active: true, signals: true, breadth: true }, ai: true, costPct: 0.15, slipPct: 0.05, ...store.get('settings', {}) });
function toast(msg) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; $('#toasts').append(d); setTimeout(() => d.remove(), 7000); }
const loading = (t = 'Loading live data…') => `<div class="skeleton">${t}</div>`;
const fail = (e) => `<div class="panel err">Unable to load: ${esc(e.message)}. No data is shown rather than stale or made-up values. <button data-retry>Retry</button></div>`;
document.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) route(); });
const dayRange = (lo, hi, p) => lo == null || hi == null ? '—' : `<span class="rng" title="Day low – high; marker = last price"><span>${fmt(lo)}</span><span class="rng-bar"><i style="left:${hi > lo && p != null ? Math.min(100, Math.max(0, (p - lo) / (hi - lo) * 100)) : 50}%"></i></span><span>${fmt(hi)}</span></span>`;
const rngPos = (q) => q?.dayHigh > q?.dayLow ? ((q.price - q.dayLow) / (q.dayHigh - q.dayLow) * 100).toFixed(1) : '';
// Scan universe shared by dashboard, scanner and signals.
const UNI = { nifty50: 'NIFTY 50', nifty200: 'NIFTY 200' };
const uni = () => store.get('universe', 'nifty50');
const uniSel = (id) => `<label>Universe <select id="${id}">${Object.entries(UNI).map(([k, v]) => `<option value="${k}" ${k === uni() ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`;
const bindUni = (id, fn) => { $('#' + id).onchange = (e) => { store.set('universe', e.target.value); fn(); }; };

// Page lifecycle: anything registered here is torn down on navigation.
let disposers = [];
const onLeave = (fn) => disposers.push(fn);
const every = (ms, fn) => { const t = setInterval(fn, ms); onLeave(() => clearInterval(t)); };

// ---------- live quotes (SSE) + alerts ----------
let es = null, esKey = '', pageSymbols = [];
const quoteSubs = new Set();
const lastQuotes = {};
function streamSymbols() {
  const wl = Object.values(store.get('watchlists', { Default: [] })).flat();
  return [...new Set([...wl, ...store.get('alerts', []).filter(a => a.active).map(a => a.symbol), ...pageSymbols])].sort();
}
function restartStream() {
  const syms = streamSymbols(), key = syms.join(',');
  if (key === esKey) return; esKey = key; es?.close(); es = null;
  if (!syms.length) return;
  es = new EventSource('/api/stream?symbols=' + encodeURIComponent(key));
  es.onmessage = (ev) => { const qs = JSON.parse(ev.data); qs.forEach(q => lastQuotes[q.symbol] = q); checkPriceAlerts(qs); quoteSubs.forEach(f => f(qs)); };
}
function watchQuotes(symbols, fn) { pageSymbols = symbols; quoteSubs.add(fn); restartStream(); onLeave(() => { quoteSubs.delete(fn); pageSymbols = []; }); }

function fireAlert(a, msg) {
  a.active = false; a.firedAt = Date.now();
  const log = store.get('alertLog', []); log.unshift({ t: Date.now(), msg }); store.set('alertLog', log.slice(0, 100));
  toast('🔔 ' + msg);
  if ('Notification' in window && Notification.permission === 'granted') new Notification('Trading alert', { body: msg });
}
function checkPriceAlerts(qs) {
  const alerts = store.get('alerts', []); let changed = false;
  for (const a of alerts.filter(a => a.active)) {
    const q = qs.find(q => q.symbol === a.symbol); if (!q?.price) continue;
    const p = q.price, hit = { above: p >= a.value, below: p <= a.value, zone: p >= a.value && p <= a.value2, stop: p <= a.value }[a.type];
    if (hit) { fireAlert(a, `${short(a.symbol)} ${alertLabel(a)} — price ₹${fmt(p)} at ${ist(q.time)}`); changed = true; }
  }
  if (changed) { store.set('alerts', alerts); restartStream(); }
}
async function checkIndicatorAlerts() {
  const alerts = store.get('alerts', []); let changed = false;
  for (const a of alerts.filter(a => a.active && ['signal', 'crossup', 'crossdown', 'breakout', 'breakdown'].includes(a.type))) {
    try {
      const s = await api(`/api/analyze?symbol=${encodeURIComponent(a.symbol)}&mode=${a.mode || 'swing'}`);
      const hit = { signal: a.value2 === 'buy' ? /BUY/.test(s.signal) : /SELL/.test(s.signal), crossup: s.events.emaCrossUp, crossdown: s.events.emaCrossDown, breakout: s.events.breakout20, breakdown: s.events.breakdown20 }[a.type];
      if (hit) { fireAlert(a, `${short(a.symbol)} ${alertLabel(a)} (${s.signal}, ₹${fmt(s.price)})`); changed = true; }
    } catch { /* retried next cycle */ }
  }
  if (changed) store.set('alerts', alerts);
}
const alertLabel = (a) => ({ above: `price above ₹${fmt(a.value)}`, below: `price below ₹${fmt(a.value)}`, zone: `entered entry zone ₹${fmt(a.value)}–${fmt(a.value2)}`, stop: `hit stop-loss ₹${fmt(a.value)}`,
  signal: `${a.mode || 'swing'} signal turned ${a.value2 === 'buy' ? 'BUY' : 'SELL'}`, crossup: 'EMA 9/21 bullish crossover', crossdown: 'EMA 9/21 bearish crossover', breakout: '20-day high breakout', breakdown: '20-day low breakdown' }[a.type]);
function addAlert(a) { const al = store.get('alerts', []); al.push({ id: Date.now() + Math.random(), active: true, ...a }); store.set('alerts', al); restartStream(); toast(`Alert set: ${short(a.symbol)} ${alertLabel(a)}`); }
setInterval(checkIndicatorAlerts, 300000);

// ---------- theme ----------
const isLight = () => document.documentElement.dataset.theme === 'light';
const themeBtn = () => $('#theme').innerHTML = isLight() ? '🌙 <span class="lbl">Dark</span>' : '☀️ <span class="lbl">Light</span>';
themeBtn();
$('#theme').onclick = () => { document.documentElement.dataset.theme = isLight() ? 'dark' : 'light'; store.set('theme', document.documentElement.dataset.theme); themeBtn(); route(); };

// ---------- sortable tables: <table data-sort="key">, click a header; a cell's data-v overrides its text ----------
const sortState = {};
const SIG_RANK = { 'STRONG BUY': 2, BUY: 1, HOLD: 0, SELL: -1, 'STRONG SELL': -2 };
function sortValue(td) {
  const raw = td?.dataset.v ?? td?.innerText.trim() ?? '';
  if (raw in SIG_RANK) return SIG_RANK[raw];
  const m = raw.replace(/[,₹%\s]/g, '').replace(/^1:/, '').replace('−', '-').match(/^[+-]?\d*\.?\d+/);
  return m ? parseFloat(m[0]) : raw === '' || raw === '—' || raw === '…' ? null : raw.toLowerCase();
}
function sortTable(table) {
  const st = sortState[table?.dataset.sort]; if (!st) return;
  [...table.rows[0].cells].forEach((th, k) => k === st.col ? th.setAttribute('aria-sort', st.dir > 0 ? 'ascending' : 'descending') : th.removeAttribute('aria-sort'));
  const rows = [...table.rows].slice(1);
  rows.sort((a, b) => {
    const x = sortValue(a.cells[st.col]), y = sortValue(b.cells[st.col]);
    if (x == null || y == null) return x == null ? (y == null ? 0 : 1) : -1; // blanks always last
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * st.dir;
  });
  rows.forEach(r => r.parentNode.append(r));
}
const applySorts = (root) => root.querySelectorAll('table[data-sort]').forEach(sortTable);
document.addEventListener('click', (e) => {
  const th = e.target.closest('table[data-sort] tr:first-child > th'); if (!th || !th.textContent.trim()) return;
  const t = th.closest('table'), k = t.dataset.sort, cur = sortState[k];
  sortState[k] = { col: th.cellIndex, dir: cur?.col === th.cellIndex ? -cur.dir : th.cellIndex === 0 ? 1 : -1 };
  sortTable(t);
});

// ---------- market status + search ----------
async function refreshStatus() {
  try {
    const [q] = await api('/api/quotes?symbols=%5ENSEI'); const open = q.marketState === 'REGULAR';
    $('#mkt').className = 'badge ' + (open ? 'open' : 'closed');
    $('#mkt').textContent = `NSE ${open ? 'Open' : 'Closed'} · NIFTY ${fmt(q.price)} · ${q.delayMin ? `delayed ${q.delayMin}m` : 'live'}`;
  } catch { $('#mkt').textContent = 'Status unavailable'; }
}
refreshStatus(); setInterval(refreshStatus, 60000);

let searchT;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchT); const q = e.target.value.trim(), box = $('#search-results');
  if (q.length < 2) { box.hidden = true; return; }
  searchT = setTimeout(async () => {
    try {
      const rs = await api('/api/search?q=' + encodeURIComponent(q));
      box.innerHTML = rs.length ? rs.map(r => `<a href="#/stock/${encodeURIComponent(r.symbol)}"><span><b>${esc(r.symbol)}</b> ${esc(r.name)}</span><span class="muted">${esc(r.exchange)}</span></a>`).join('') : '<div class="skeleton">No matches</div>';
      box.hidden = false;
    } catch (err) { box.innerHTML = `<div class="skeleton err">${esc(err.message)}</div>`; box.hidden = false; }
  }, 250);
});
$('#search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const a = $('#search-results a'); if (a) location.hash = a.getAttribute('href'); } });
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) $('#search-results').hidden = true; });

// ---------- charts (TradingView Lightweight Charts v5) ----------
const L = window.LightweightCharts;
const COLORS = ['#2962ff', '#f0b90b', '#e040fb', '#00bcd4', '#ff9800', '#8bc34a', '#ff5252'];
const IND = {
  SMA: { p: { period: 20 }, f: (b, C, p) => ({ [`SMA ${p.period}`]: E.sma(C, p.period) }) },
  EMA: { p: { period: 20 }, f: (b, C, p) => ({ [`EMA ${p.period}`]: E.ema(C, p.period) }) },
  VWAP: { p: {}, f: (b) => ({ VWAP: E.vwap(b) }) },
  Supertrend: { p: { period: 10, mult: 3 }, f: (b, C, p) => ({ Supertrend: E.supertrend(b, p.period, p.mult).line }) },
  'Parabolic SAR': { p: { step: 0.02, max: 0.2 }, dots: true, f: (b, C, p) => ({ PSAR: E.psar(b, p.step, p.max) }) },
  Ichimoku: { p: { tenkan: 9, kijun: 26, senkou: 52 }, f: (b, C, p) => { const x = E.ichimoku(b, p.tenkan, p.kijun, p.senkou); return { Tenkan: x.tenkan, Kijun: x.kijun, 'Span A': x.spanA, 'Span B': x.spanB }; } },
  Bollinger: { p: { period: 20, mult: 2 }, f: (b, C, p) => { const x = E.bollinger(C, p.period, p.mult); return { 'BB upper': x.upper, 'BB mid': x.mid, 'BB lower': x.lower }; } },
  Keltner: { p: { period: 20, mult: 2, atr: 10 }, f: (b, C, p) => { const x = E.keltner(b, p.period, p.mult, p.atr); return { 'KC upper': x.upper, 'KC mid': x.mid, 'KC lower': x.lower }; } },
  RSI: { pane: true, levels: [30, 70], p: { period: 14 }, f: (b, C, p) => ({ RSI: E.rsi(C, p.period) }) },
  MACD: { pane: true, p: { fast: 12, slow: 26, signal: 9 }, hist: 'Hist', f: (b, C, p) => { const x = E.macd(C, p.fast, p.slow, p.signal); return { MACD: x.macd, Signal: x.signal, Hist: x.hist }; } },
  'Stoch RSI': { pane: true, levels: [20, 80], p: { rsi: 14, stoch: 14, k: 3, d: 3 }, f: (b, C, p) => { const x = E.stochRsi(C, p.rsi, p.stoch, p.k, p.d); return { K: x.k, D: x.d }; } },
  CCI: { pane: true, levels: [-100, 100], p: { period: 20 }, f: (b, C, p) => ({ CCI: E.cci(b, p.period) }) },
  Momentum: { pane: true, p: { period: 10 }, f: (b, C, p) => ({ Momentum: E.momentum(C, p.period) }) },
  ADX: { pane: true, levels: [20], p: { period: 14 }, f: (b, C, p) => { const x = E.adx(b, p.period); return { ADX: x.adx, '+DI': x.pdi, '-DI': x.mdi }; } },
  OBV: { pane: true, p: {}, f: (b) => ({ OBV: E.obv(b) }) },
  MFI: { pane: true, levels: [20, 80], p: { period: 14 }, f: (b, C, p) => ({ MFI: E.mfi(b, p.period) }) },
  ATR: { pane: true, p: { period: 14 }, f: (b, C, p) => ({ ATR: E.atr(b, p.period) }) },
};

// state: { bars, tz, type, volume, indicators:[{name,params}], drawings:{h:[price], t:[[{time,value},{time,value}]]},
//          compare:[{symbol,bars}], markers, plots:{name:[{time,value}]}, levels:[{price,color,title}], onClick }
function renderChart(el, st, keepRange) {
  const range = keepRange && el._chart?.timeScale().getVisibleLogicalRange();
  el._chart?.remove(); el.innerHTML = '';
  const css = getComputedStyle(document.documentElement), v = (n) => css.getPropertyValue(n).trim();
  const chart = L.createChart(el, {
    autoSize: true, layout: { background: { type: 'solid', color: v('--panel') }, textColor: v('--muted'), fontFamily: 'Inter, system-ui, sans-serif', fontSize: 12, panes: { separatorColor: v('--line') } },
    grid: { vertLines: { color: v('--grid') }, horzLines: { color: v('--grid') } }, rightPriceScale: { borderColor: v('--line') },
    timeScale: { borderColor: v('--line'), timeVisible: true }, crosshair: { mode: 0 },
  });
  el._chart = chart;
  const tz = st.tz ?? 19800, T = (t) => t + tz, bars = st.bars, C = bars.map(b => b.c);
  const main = st.type === 'line' ? chart.addSeries(L.LineSeries, { color: '#2962ff', lineWidth: 2 })
    : chart.addSeries(st.type === 'bar' ? L.BarSeries : L.CandlestickSeries, { upColor: '#26a69a', downColor: '#ef5350', borderVisible: false, wickUpColor: '#26a69a', wickDownColor: '#ef5350' });
  const toPt = (b) => st.type === 'line' ? { time: T(b.t), value: b.c } : { time: T(b.t), open: b.o, high: b.h, low: b.l, close: b.c };
  main.setData(bars.map(toPt));
  if (st.volume !== false) {
    const v = chart.addSeries(L.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    v.setData(bars.map(b => ({ time: T(b.t), value: b.v, color: b.c >= b.o ? 'rgba(38,166,154,.45)' : 'rgba(239,83,80,.45)' })));
  }
  const line = (pane, data, color, opts = {}) => { const s = chart.addSeries(L.LineSeries, { color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, ...opts }, pane); s.setData(data); return s; };
  const pts = (arr) => arr.map((v, i) => v == null || !isFinite(v) ? null : { time: T(bars[i].t), value: v }).filter(Boolean);
  let pane = 0, ci = 0;
  for (const ind of st.indicators || []) {
    const def = IND[ind.name]; if (!def) continue;
    const out = def.f(bars, C, { ...def.p, ...ind.params }), p = def.pane ? ++pane : 0;
    let first = null;
    for (const [name, arr] of Object.entries(out)) {
      if (name === def.hist) { const h = chart.addSeries(L.HistogramSeries, { priceLineVisible: false }, p); h.setData(arr.map((v, i) => v == null ? null : { time: T(bars[i].t), value: v, color: v >= 0 ? '#26a69a88' : '#ef535088' }).filter(Boolean)); continue; }
      const s = line(p, pts(arr), COLORS[ci++ % COLORS.length], def.dots ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 1.5 } : { title: name });
      first ??= s;
    }
    (def.levels || []).forEach(lv => first?.createPriceLine({ price: lv, color: '#555a66', lineStyle: 2, lineWidth: 1, axisLabelVisible: false }));
  }
  if (st.compare?.length) { // percent-change comparison pane, aligned on the main symbol's first visible bar
    const cp = ++pane, base = (arr) => arr[0]?.c;
    line(cp, bars.map(b => ({ time: T(b.t), value: (b.c / base(bars) - 1) * 100 })), v('--text'), { title: 'This %' });
    st.compare.forEach((c, k) => { const s = c.bars.filter(b => b.t >= bars[0].t); line(cp, s.map(b => ({ time: T(b.t), value: (b.c / base(s) - 1) * 100 })), COLORS[(k + 3) % COLORS.length], { title: short(c.symbol) + ' %' }); });
  }
  for (const [name, data] of Object.entries(st.plots || {})) line(0, data.filter(d => d.value != null && isFinite(d.value)).map(d => ({ time: T(d.time), value: d.value })), COLORS[ci++ % COLORS.length], { title: name });
  (st.levels || []).forEach(l => main.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: 2, title: l.title }));
  (st.drawings?.h || []).forEach(p => main.createPriceLine({ price: p, color: '#f0b90b', lineWidth: 1, title: 'H' }));
  (st.drawings?.t || []).forEach(([a, b]) => line(0, [a, b].map(x => ({ time: x.time, value: x.value })).sort((x, y) => x.time - y.time), '#f0b90b', { lastValueVisible: false }));
  if (st.markers?.length) L.createSeriesMarkers(main, st.markers.map(m => ({ ...m, time: T(m.time) })).sort((a, b) => a.time - b.time));
  if (st.onClick) chart.subscribeClick(p => { if (p.point && p.time != null) st.onClick({ time: p.time, value: main.coordinateToPrice(p.point.y) }); });
  if (range) chart.timeScale().setVisibleLogicalRange(range);
  else if (st.recent && st.bars.length > st.recent) chart.timeScale().setVisibleLogicalRange({ from: st.bars.length - st.recent, to: st.bars.length + 3 });
  else chart.timeScale().fitContent();
  return { chart, main, update: (b) => main.update(toPt(b)) };
}
// ---------- signal card ----------
function signalCard(s, { compact, i = 0 } = {}) {
  if (!s || s.error) return `<div class="panel err">${esc(s?.symbol ? short(s.symbol) + ': ' : '')}${esc(s?.error || 'No signal')} — listed as “unable to verify”.</div>`;
  const id = 'x' + Math.random().toString(36).slice(2);
  return `<div class="panel">
    <div class="row" style="justify-content:space-between"><div><a href="#/stock/${encodeURIComponent(s.symbol)}"><b>${short(s.symbol)}</b></a> <span class="muted small">${esc(s.name || '')}</span></div>${sigTag(s.signal)}</div>
    <div class="kv small">
      <div>Price (bar close)</div><div>₹${fmt(s.price)}</div>
      <div>Confidence</div><div>${s.confidence}% (score ${s.score >= 0 ? '+' : ''}${s.score} of ±${s.maxScore})</div>
      <div>${s.direction === 'long' ? 'Ideal buying zone' : 'Ideal shorting zone'}</div><div>₹${fmt(s.entryZone[0])} – ${fmt(s.entryZone[1])}</div>
      <div>Suggested entry</div><div>₹${fmt(s.entry)}</div>
      <div>Stop-loss / invalidation</div><div class="down">₹${fmt(s.stop)}</div>
      <div>Target 1 / 2 / 3</div><div class="up">₹${s.targets.map(t => fmt(t)).join(' / ')}</div>
      <div>Risk : reward</div><div>${s.rr.join(', ')}</div>
      <div>Timeframe</div><div>${esc(s.mode)} · ${esc(s.timeframe)}</div>
      <div>Holding</div><div>${esc(s.holding)}</div>
      ${s.timing ? `<div>Entry window</div><div class="${s.entryAllowed ? 'up' : 'down'}">${esc(s.timing)}</div><div>Daily ATR (typical day range)</div><div>₹${fmt(s.dailyAtr)}</div>` : ''}
      <div>Generated</div><div>${ist(s.generatedAt)}</div>
      <div>Last bar</div><div>${ist(s.barTime)}</div>
    </div>
    ${compact ? '' : `
    <h3>Why (each rule: ▲ +1, ▼ −1, ● 0)</h3>
    <ul class="checks small">${s.checks.map(c => `<li class="s${c.score}"><b>${esc(c.name)}</b>: ${esc(c.detail)}</li>`).join('')}</ul>
    <div class="small muted">${esc(s.note)}. Stop: ${esc(s.stopMethod)}. ${esc(s.targetMethod)}.</div>
    <h3>Entry conditions</h3>
    <div class="small"><b class="up">Validates:</b> ${s.conditions.validate.map(esc).join('; ')}<br><b class="down">Invalidates:</b> ${s.conditions.invalidate.map(esc).join('; ')}</div>
    ${s.levels ? `<h3>Session levels</h3><div class="levels">${s.levels.map(l => `<span><span class="muted">${esc(l.name)}</span> ${fmt(l.price)}</span>`).join('')}</div>` : ''}
    <div class="small" style="margin-top:8px">Supports: ${s.supports.map(x => fmt(x)).join(', ') || '—'} · Resistances: ${s.resistances.map(x => fmt(x)).join(', ') || '—'}</div>
    <div class="row" style="margin-top:10px">
      ${settings().ai ? `<button data-explain="${id}" data-i="${i}">AI explanation</button>` : ''}
      <button data-zone="${id}" data-i="${i}">Alert at entry zone</button><button data-wl="${esc(s.symbol)}">+ Watchlist</button>
    </div>
    <div id="${id}" class="small"></div>`}
  </div>`;
}
// One delegated handler for the buttons signalCard renders; data-i indexes into sigs.
function bindCards(root, sigs) {
  root.onclick = async (e) => {
    const t = e.target;
    if (t.dataset.wl) { addToWatchlist(t.dataset.wl); }
    const id = t.dataset.explain || t.dataset.zone; if (!id) return;
    const s = sigs[+t.dataset.i];
    if (t.dataset.zone) {
      addAlert({ symbol: s.symbol, type: 'zone', value: s.entryZone[0], value2: s.entryZone[1] });
      if (s.direction === 'long') addAlert({ symbol: s.symbol, type: 'stop', value: s.stop });
      return;
    }
    const out = $('#' + id); out.textContent = 'Asking Claude…'; t.disabled = true;
    try { const r = await api('/api/explain', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s) }); out.innerHTML = `<div class="note"><b>AI explanation (Claude, based only on the rule results above):</b><br>${esc(r.text).replace(/\n/g, '<br>')}</div>`; }
    catch (err) { out.innerHTML = `<div class="note">AI explanation unavailable: ${esc(err.message)}. Set ANTHROPIC_API_KEY (or run <code>ant auth login</code>) and <code>npm install</code> on the server.</div>`; }
    t.disabled = false;
  };
}
function addToWatchlist(sym, list) {
  const wl = store.get('watchlists', { Default: [] }), name = list || Object.keys(wl)[0] || 'Default';
  wl[name] = [...new Set([...(wl[name] || []), sym])]; store.set('watchlists', wl); restartStream(); toast(`${short(sym)} added to ${name}`);
}

// ---------- pages ----------
const pages = {};

pages.dashboard = async () => {
  const P = settings().panels;
  app.innerHTML = `<div class="row" style="justify-content:space-between"><h1 style="margin:0">Market Dashboard</h1>${uniSel('d-u')}</div><div id="d-idx">${loading()}</div><div class="grid" id="d-grid"></div>`;
  const draw = async () => {
    try {
      const o = await api('/api/overview?index=' + uni());
      const open = o.marketState === 'REGULAR';
      $('#d-idx').innerHTML = `<div class="row small"><span class="badge ${open ? 'open' : 'closed'}">NSE ${open ? 'OPEN' : 'CLOSED'} (${esc(o.marketState)})</span><span class="muted">Quotes as of ${ist(o.time)} · ${o.indices[0]?.delayMin ? `delayed ~${o.indices[0].delayMin} min` : 'real-time per source'}</span></div>`
        + (P.indices ? `<div class="cards">${o.indices.map(i => `<div class="card"><div class="lbl">${esc(i.name)}</div><div class="val">${fmt(i.price)}</div><div>${pct(i.changePct)} <span class="muted small">${fmt(i.change)}</span></div></div>`).join('')}</div>` : '');
      const tbl = (rows, k) => `<div class="table-wrap"><table data-sort="dash-${k}"><tr><th>Stock</th><th>LTP ₹</th><th>Chg %</th><th>Volume</th></tr>${rows.map(r => `<tr class="click" data-go="${esc(r.symbol)}"><td>${short(r.symbol)}</td><td>${fmt(r.price)}</td><td>${pct(r.changePct)}</td><td data-v="${r.volume}">${big(r.volume)}</td></tr>`).join('')}</table></div>`;
      const b = o.breadth;
      $('#d-grid').innerHTML = [
        P.breadth && `<div class="panel"><h2>Sentiment (${o.universe} breadth)</h2><div style="font-size:22px;font-weight:600" class="${b.sentiment === 'Bullish' ? 'up' : b.sentiment === 'Bearish' ? 'down' : ''}">${b.sentiment}</div><p><span class="up">${b.advances} advancing</span> · <span class="down">${b.declines} declining</span> · ${b.unchanged} unchanged</p><div style="display:flex;height:8px;border-radius:4px;overflow:hidden"><div style="flex:${b.advances};background:var(--up)"></div><div style="flex:${b.declines};background:var(--down)"></div></div><p class="small muted">Bullish if advancers > 1.5× decliners, bearish if the reverse.</p></div>`,
        P.movers && `<div class="panel"><h2>Top gainers · ${o.universe}</h2>${tbl(o.gainers, 'g')}</div><div class="panel"><h2>Top losers · ${o.universe}</h2>${tbl(o.losers, 'l')}</div>`,
        P.active && `<div class="panel"><h2>Most active (by traded value)</h2>${tbl(o.active, 'a')}</div>`,
        P.signals && `<div class="panel" id="d-sig"><h2>Bullish & bearish signals (swing, daily)</h2>${loading(`Scanning ${o.universe}… (first NIFTY 200 scan takes ~30 s)`)}</div>`,
      ].filter(Boolean).join('');
      if (P.signals) loadSignals();
      applySorts(app);
    } catch (e) { $('#d-idx').innerHTML = fail(e); }
  };
  const loadSignals = async () => {
    try {
      const s = await api('/api/scan?mode=swing&index=' + uni()), ok = s.rows.filter(r => !r.error);
      const bull = ok.filter(r => /BUY/.test(r.signal)).slice(0, 6), bear = ok.filter(r => /SELL/.test(r.signal)).reverse().slice(0, 6);
      const t = (rows) => rows.length ? `<div class="table-wrap"><table><tr><th>Stock</th><th>Signal</th><th>₹</th><th>Conf</th></tr>${rows.map(r => `<tr class="click" data-go="${esc(r.symbol)}"><td>${short(r.symbol)}</td><td>${sigTag(r.signal)}</td><td>${fmt(r.price)}</td><td>${r.confidence}%</td></tr>`).join('')}</table></div>` : '<p class="muted">None right now.</p>';
      $('#d-sig').innerHTML = `<h2>Bullish & bearish signals · ${s.universe} (swing, daily)</h2><p class="small"><span class="up">${ok.filter(r => /BUY/.test(r.signal)).length} bullish</span> · <span class="down">${ok.filter(r => /SELL/.test(r.signal)).length} bearish</span> · ${ok.filter(r => r.signal === 'HOLD').length} hold</p><h3 class="up">Top bullish</h3>${t(bull)}<h3 class="down">Top bearish</h3>${t(bear)}<p class="small muted">Scanned ${ist(s.generatedAt)} · <a href="#/swing">full list in the scanner</a></p>`;
    } catch (e) { $('#d-sig').innerHTML = fail(e); }
  };
  app.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) location.hash = '#/stock/' + encodeURIComponent(g.dataset.go); };
  bindUni('d-u', route);
  await draw(); every(30000, draw);
};

const COLS = {
  intraday: [['Entry range', s => `${fmt(s.entryZone[0])}–${fmt(s.entryZone[1])}`], ['SL', s => fmt(s.stop)], ['T1', s => fmt(s.targets[0])], ['T2', s => fmt(s.targets[1])], ['T3', s => fmt(s.targets[2])], ['R:R (T2)', s => s.rr[1]],
    ['Vol×', s => fmt(s.indicators.volRatio, 1)], ['RSI', s => fmt(s.indicators.rsi, 1)], ['MACD h', s => fmt(s.indicators.macdHist)], ['VWAP', s => fmt(s.indicators.vwap)], ['EMA20/50', s => `${fmt(s.indicators.ema20)} / ${fmt(s.indicators.ema50)}`],
    ['Break', s => s.events.breakout20 ? '<span class="up">Breakout</span>' : s.events.breakdown20 ? '<span class="down">Breakdown</span>' : '—'],
    ['Daily ATR', s => fmt(s.dailyAtr)], ['Window', s => s.entryAllowed ? '<span class="up">Open</span>' : '<span class="down">Closed</span>'],
    ['Entry trigger', s => esc(s.conditions.validate[0])]],
  swing: [['Entry', s => `${fmt(s.entryZone[0])}–${fmt(s.entryZone[1])}`], ['SL', s => fmt(s.stop)], ['Targets', s => s.targets.map(t => fmt(t, 0)).join(' / ')], ['Support', s => fmt(s.supports[0])], ['Resistance', s => fmt(s.resistances[0])],
    ['Trend', s => s.trend], ['RSI', s => fmt(s.indicators.rsi, 1)], ['MACD h', s => fmt(s.indicators.macdHist)], ['MA cross', s => s.events.emaCrossUp ? '<span class="up">9/21 ↑</span>' : s.events.emaCrossDown ? '<span class="down">9/21 ↓</span>' : (s.indicators.ema20 > s.indicators.ema50 ? '20>50' : '20<50')],
    ['Vol×', s => fmt(s.indicators.volRatio, 1)], ['Holding', s => esc(s.holding.split(' (')[0])], ['R:R', s => s.rr.join(' ')]],
  long: [['Accumulate', s => `${fmt(s.supports[0] ?? s.stop)}–${fmt(s.price)}`], ['P/E', s => fmt(s.fundamentals?.pe, 1)], ['P/B', s => fmt(s.fundamentals?.pb, 1)], ['EPS', s => fmt(s.fundamentals?.eps)],
    ['ROE', s => ratio(s.fundamentals?.roe)], ['D/E %', s => fmt(s.fundamentals?.debtToEquity, 0)], ['Rev g', s => ratio(s.fundamentals?.revenueGrowth)], ['Earn g', s => ratio(s.fundamentals?.earningsGrowth)],
    ['Div yld', s => s.fundamentals?.dividendYield != null ? fmt(s.fundamentals.dividendYield * (s.fundamentals.dividendYield < 1 ? 100 : 1), 2) + '%' : '—'], ['200-SMA', s => fmt(s.indicators.sma200)], ['Key support', s => fmt(s.supports[0])]],
};
const MODE_NAME = { intraday: 'Intraday (5-min bars)', swing: 'Swing (daily bars)', long: 'Long-term (daily bars + fundamentals)' };
async function scanner(mode) {
  app.innerHTML = `<h1>Stock Scanner — ${MODE_NAME[mode]}</h1>
    <div class="tabs">${Object.keys(MODE_NAME).map(m => `<button class="${m === mode ? 'on' : ''}" onclick="location.hash='#/${m}'">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>
    <div class="row toolbar"><input id="sc-q" type="search" placeholder="Filter by symbol or name" aria-label="Filter by symbol or name" size="22"><select id="sc-f" aria-label="Signal filter"><option value="">All signals</option><option value="BUY">Buy side</option><option value="SELL">Sell side</option><option value="STRONG">Strong only</option></select>
    <select id="sc-d" aria-label="Trend filter"><option value="">Any trend</option><option>Up</option><option>Sideways</option><option>Down</option></select>
    <label>Min confidence <select id="sc-c"><option value="0">Any</option><option value="34">≥ 34%</option><option value="50">≥ 50%</option><option value="67">≥ 67%</option></select></label>
    <label><input type="checkbox" id="sc-p"> Price below ₹1,000</label>
    ${uniSel('sc-u')}<button id="sc-r">Rescan</button><span class="muted small" id="sc-t"></span></div>
    <div class="panel table-wrap tall" id="sc">${loading(`Scanning ${UNI[uni()]} constituents…${uni() === 'nifty200' ? ' The first NIFTY 200 scan takes up to a minute.' : ''}`)}</div>`;
  let data;
  const draw = () => {
    const f = $('#sc-f').value, q = $('#sc-q').value.trim().toLowerCase(), tr = $('#sc-d').value, minC = +$('#sc-c').value;
    const ok = data.rows.filter(r => !r.error && (!f || r.signal.includes(f)) && (!tr || r.trend === tr) && r.confidence >= minC && (!$('#sc-p').checked || r.price < 1000) && (!q || (r.symbol + ' ' + (r.name || '')).toLowerCase().includes(q)));
    const bad = data.rows.filter(r => r.error);
    $('#sc-t').textContent = `${data.universe} · scanned ${ist(data.generatedAt)} · ${ok.length} shown`;
    $('#sc').innerHTML = `<table data-sort="scan-${mode}"><tr><th>Stock</th><th>LTP ₹</th><th>Signal</th><th>Conf</th>${COLS[mode].map(c => `<th>${c[0]}</th>`).join('')}</tr>
      ${ok.map(s => `<tr class="click" data-go="${esc(s.symbol)}"><td><b>${short(s.symbol)}</b></td><td>${fmt(s.price)}</td><td data-v="${s.score}">${sigTag(s.signal)}</td><td>${s.confidence}%</td>${COLS[mode].map(c => `<td>${c[1](s)}</td>`).join('')}</tr>`).join('')}</table>
      ${bad.length ? `<p class="small err">Unable to verify: ${bad.map(b => `${short(b.symbol)} (${esc(b.error)})`).join(', ')}</p>` : ''}
      <p class="small muted">Prices are the latest bar close. Entry/SL/targets: see each stock's page for the method. Click a column header to sort, a row for full analysis.</p>`;
    applySorts($('#sc'));
  };
  const load = async () => { try { data = await api(`/api/scan?mode=${mode}&index=${uni()}`); draw(); } catch (e) { $('#sc').innerHTML = fail(e); } };
  bindUni('sc-u', route);
  $('#sc-f').onchange = $('#sc-d').onchange = $('#sc-c').onchange = $('#sc-p').onchange = () => data && draw(); $('#sc-q').oninput = () => data && draw(); $('#sc-r').onclick = load;
  $('#sc').onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) location.hash = '#/stock/' + encodeURIComponent(g.dataset.go); };
  await load(); every(mode === 'intraday' ? 120000 : 600000, load);
}
pages.scanner = () => scanner('swing');
pages.intraday = () => scanner('intraday');
pages.swing = () => scanner('swing');
pages.long = () => scanner('long');

// Custom screener: user filters over index constituents (live quote + EOD delivery + daily momentum + swing signal), top N by a chosen field.
const SCR_NUM = [['price', 'Price ₹', r => r.price], ['chg', 'Today %', r => r.changePct], ['w1', '1 week %', r => r.momentum?.ret1w], ['m1', '1 month %', r => r.momentum?.ret1m],
  ['rsi', 'RSI (14, daily)', r => r.momentum?.rsi], ['vol', 'Volume × avg (5d vs 20d)', r => r.momentum?.volRatio], ['deliv', 'Delivery % (EOD)', r => r.delivPct]];
const SCR_GET = { ...Object.fromEntries(SCR_NUM.map(([k, , g]) => [k, g])), score: r => r.sig?.score, rng: r => r.dayHigh > r.dayLow ? (r.price - r.dayLow) / (r.dayHigh - r.dayLow) * 100 : null };
const SCR_PRESETS = {
  'Momentum breakout': { 'w1-min': 3, 'vol-min': 1.5, 'rsi-min': 55, 'rsi-max': 75, ema20: true, ema2050: true, near: true, sort: 'w1' },
  'Oversold in uptrend': { 'rsi-max': 45, sma200: true, sort: 'rsi', dir: 'asc' },
  'High delivery buying': { 'deliv-min': 60, 'chg-min': 0, ema20: true, sort: 'deliv' },
  'Under ₹1,000 trending': { 'price-max': 1000, ema20: true, ema2050: true, sig: 'buy', sort: 'score' },
  'Strong buy signals': { sig: 'strong', sort: 'score' },
};
pages.screener = async () => {
  app.innerHTML = `<h1>Stock Screener</h1>
    <div class="note">Set any filters; blanks are ignored. Results update instantly and show the top matches by your sort field. Quotes are live (delayed per source), momentum/RSI from daily closes, delivery % from NSE's last end-of-day file, signal from the swing rules. Screening is not advice.</div>
    <div class="row"><span class="muted small">Presets:</span>${Object.keys(SCR_PRESETS).map(p => `<button data-preset="${esc(p)}">${esc(p)}</button>`).join('')}<button data-preset="">Clear all</button></div>
    <div class="panel" id="scr">
      <div class="scr-grid">${SCR_NUM.map(([k, l]) => `<label class="scr-f">${l}<span><input data-f="${k}-min" type="number" step="any" placeholder="min" aria-label="${l} minimum"><input data-f="${k}-max" type="number" step="any" placeholder="max" aria-label="${l} maximum"></span></label>`).join('')}
        <label class="scr-f">Swing signal<select data-f="sig"><option value="">Any</option><option value="buy">BUY or STRONG BUY</option><option value="strong">STRONG BUY only</option><option value="notsell">Not SELL</option><option value="sell">SELL side</option></select></label>
        <label class="scr-f">Industry<select data-f="ind" id="scr-ind"><option value="">All industries</option></select></label></div>
      <div class="row" style="margin:12px 0 0">
        <label><input type="checkbox" data-f="ema20"> Price above EMA 20</label><label><input type="checkbox" data-f="ema2050"> EMA 20 above EMA 50</label>
        <label><input type="checkbox" data-f="sma200"> Price above 200-day SMA</label><label><input type="checkbox" data-f="near"> Near day high (top 20% of range)</label>
      </div>
      <div class="row toolbar" style="margin:12px 0 0">${uniSel('scr-u')}
        <label>Sort by <select data-f="sort"><option value="w1">1 week %</option><option value="m1">1 month %</option><option value="chg">Today %</option><option value="score">Signal score</option><option value="deliv">Delivery %</option><option value="vol">Volume ×</option><option value="rsi">RSI</option><option value="price">Price</option></select></label>
        <select data-f="dir" aria-label="Sort direction"><option value="desc">High → low</option><option value="asc">Low → high</option></select>
        <label>Show <select data-f="top"><option value="5">Top 5</option><option value="10">Top 10</option><option value="20">Top 20</option><option value="9999">All</option></select></label>
        <span class="muted small" id="scr-t"></span></div>
    </div>
    <div class="panel table-wrap" id="scr-r" style="margin-top:14px">${loading('Loading stocks, quotes and signals… the first NIFTY 200 load can take up to a minute.')}</div>`;
  const inputs = [...app.querySelectorAll('[data-f]')], val = (k) => inputs.find(i => i.dataset.f === k);
  const save = () => store.set('screener', Object.fromEntries(inputs.map(i => [i.dataset.f, i.type === 'checkbox' ? i.checked : i.value])));
  const setAll = (o) => inputs.forEach(i => { const v = o[i.dataset.f]; if (i.type === 'checkbox') i.checked = !!v; else i.value = v ?? (i.tagName === 'SELECT' ? i.options[0].value : ''); });
  setAll({ sort: 'w1', ...store.get('screener', {}) });
  let rows = null, meta = {};
  const draw = () => {
    if (!rows) return; save();
    const f = Object.fromEntries(inputs.map(i => [i.dataset.f, i.type === 'checkbox' ? i.checked : i.value]));
    const ok = rows.filter(r => r.price != null
      && SCR_NUM.every(([k]) => { const v = SCR_GET[k](r), lo = f[k + '-min'], hi = f[k + '-max']; return (lo === '' || (v != null && v >= +lo)) && (hi === '' || (v != null && v <= +hi)); })
      && (!f.ind || r.industry === f.ind)
      && (!f.sig || (r.sig && { buy: /BUY/.test(r.sig.signal), strong: r.sig.signal === 'STRONG BUY', notsell: !/SELL/.test(r.sig.signal), sell: /SELL/.test(r.sig.signal) }[f.sig]))
      && (!f.ema20 || r.momentum?.aboveEma20) && (!f.ema2050 || r.momentum?.ema20AboveEma50)
      && (!f.sma200 || (r.sig?.indicators?.sma200 && r.price > r.sig.indicators.sma200)) && (!f.near || SCR_GET.rng(r) >= 80));
    const g = SCR_GET[f.sort], d = f.dir === 'asc' ? 1 : -1;
    ok.sort((a, b) => { const x = g(a), y = g(b); return x == null ? 1 : y == null ? -1 : (x - y) * d; });
    const top = ok.slice(0, +f.top);
    $('#scr-t').textContent = `${ok.length} of ${rows.length} ${meta.index} stocks match · showing ${top.length} · updated ${ist(meta.t)}`;
    $('#scr-r').innerHTML = top.length ? `<table data-sort="screener"><tr><th>#</th><th>Stock</th><th>LTP ₹</th><th>Today %</th><th>Day range</th><th>52-week range</th><th>1W %</th><th>1M %</th><th>RSI</th><th>Vol×</th><th>Deliv %</th><th>Signal</th><th>Entry / SL / T1</th></tr>
      ${top.map((r, i) => `<tr class="click" data-go="${esc(r.symbol)}"><td>${i + 1}</td><td><b>${short(r.symbol)}</b><div class="muted small">${esc((r.name || '').slice(0, 30))}</div></td><td>${fmt(r.price)}</td><td data-v="${r.changePct ?? ''}">${pct(r.changePct)}</td>
        <td data-v="${rngPos(r)}">${dayRange(r.dayLow, r.dayHigh, r.price)}</td><td data-v="${r.high52 > r.low52 ? ((r.price - r.low52) / (r.high52 - r.low52) * 100).toFixed(1) : ''}">${dayRange(r.low52, r.high52, r.price)}</td><td data-v="${r.momentum?.ret1w ?? ''}">${pct(r.momentum?.ret1w)}</td><td data-v="${r.momentum?.ret1m ?? ''}">${pct(r.momentum?.ret1m)}</td>
        <td>${fmt(r.momentum?.rsi, 1)}</td><td>${fmt(r.momentum?.volRatio, 1)}</td><td>${r.delivPct != null ? fmt(r.delivPct) + '%' : '—'}</td><td data-v="${r.sig?.score ?? ''}">${sigTag(r.sig?.signal)}</td>
        <td class="small">${r.sig?.entry ? `${fmt(r.sig.entry)} / <span class="down">${fmt(r.sig.stop)}</span> / <span class="up">${fmt(r.sig.targets[0])}</span>` : '—'}</td></tr>`).join('')}</table>
      <p class="small muted">Click a row for full analysis (chart, levels, news). Entry/SL/T1 come from the swing (daily) rules.</p>`
      : '<p class="muted">No stocks match these filters. Loosen one (blank = ignored) or try a preset.</p>';
    if (sortState.screener) applySorts($('#scr-r'));
  };
  const load = async () => {
    try {
      const [l, s] = await Promise.all([api('/api/list?index=' + uni()), api(`/api/scan?mode=swing&index=${uni()}`)]);
      const sm = Object.fromEntries(s.rows.filter(r => !r.error).map(r => [r.symbol, r]));
      rows = l.rows.map(r => ({ ...r, sig: sm[r.symbol] || null })); meta = { index: l.index, t: l.generatedAt };
      const ind = $('#scr-ind'), cur = ind.value || store.get('screener', {}).ind || '';
      ind.innerHTML = '<option value="">All industries</option>' + [...new Set(rows.map(r => r.industry).filter(Boolean))].sort().map(i => `<option ${i === cur ? 'selected' : ''}>${esc(i)}</option>`).join('');
      draw();
    } catch (e) { $('#scr-r').innerHTML = fail(e); }
  };
  app.oninput = app.onchange = (e) => { if (e.target.dataset?.f) { delete sortState.screener; draw(); } };
  app.onclick = (e) => {
    const p = e.target.closest('[data-preset]'); if (p) { setAll(SCR_PRESETS[p.dataset.preset] || { sort: 'w1' }); delete sortState.screener; draw(); return; }
    const g = e.target.closest('[data-go]'); if (g) location.hash = '#/stock/' + encodeURIComponent(g.dataset.go);
  };
  bindUni('scr-u', () => { rows = null; $('#scr-r').innerHTML = loading(); load(); });
  await load(); every(60000, load);
};
pages.top5 = pages.screener;

pages.signals = async () => {
  app.innerHTML = `<h1>AI Signals</h1>
    <div class="note">Signals come from fixed technical rules (trend, momentum, volume, volatility) on real market data; the label and levels are deterministic. “AI explanation” asks Claude to explain those rule results in plain English. Nothing here is a prediction or guarantee.</div>
    <div class="row"><select id="sg-m"><option value="swing">Swing</option><option value="intraday">Intraday</option><option value="long">Long-term</option></select>
    ${uniSel('sg-u')}<select id="sg-f"><option value="STRONG BUY|BUY">Buy signals</option><option value="STRONG SELL|SELL">Sell signals</option><option value="STRONG">Strong only</option><option value="">All incl. HOLD</option></select></div>
    <div id="sg" class="grid">${loading()}</div>`;
  const draw = async () => {
    $('#sg').innerHTML = loading('Scanning…');
    try {
      const d = await api(`/api/scan?mode=${$('#sg-m').value}&index=${uni()}`), f = $('#sg-f').value;
      const rows = d.rows.filter(r => !r.error && (!f || new RegExp(`^(${f})`).test(r.signal)));
      $('#sg').innerHTML = rows.map((s, i) => signalCard(s, { i })).join('') || '<p class="muted">No matching signals right now.</p>';
      bindCards($('#sg'), rows);
    } catch (e) { $('#sg').innerHTML = fail(e); }
  };
  $('#sg-m').onchange = $('#sg-f').onchange = draw; bindUni('sg-u', draw); await draw();
};

pages.stock = async (symbol) => {
  symbol = decodeURIComponent(symbol || 'RELIANCE.NS');
  app.innerHTML = `<div class="row" style="justify-content:space-between"><div><h1 id="st-h" style="margin:0">${esc(symbol)}</h1><div id="st-q" class="muted">${loading('Loading quote…')}</div></div>
    <div class="row"><button id="st-wl">+ Watchlist</button><button id="st-al">Price alert</button><a href="#/charts/${encodeURIComponent(symbol)}">Full chart →</a></div></div>
    <div class="row"><select id="st-i">${['5m', '15m', '1h', '1d', '1wk'].map(i => `<option ${i === '1d' ? 'selected' : ''}>${i}</option>`).join('')}</select>${arrowSel('st-sga')}<span class="small muted">EMA20/50, buy/sell arrows for this timeframe, and levels from the selected analysis tab are drawn on the chart.</span></div>
    <div class="small" id="st-sg" style="margin:-4px 0 10px"></div>
    <div class="cards" id="st-k">${['Day range', 'Open / Prev close', 'Best bid (buyers)', 'Best ask (sellers)', 'Delivery %', '52-week range'].map((l, i) => `<div class="card"><div class="lbl">${l}</div><div class="val small-val" id="st-k${i}">…</div><div class="muted small" id="st-s${i}"></div></div>`).join('')}</div>
    <div id="st-c" class="chart"></div>
    <div class="tabs" id="st-tabs" style="margin-top:14px"><button data-m="intraday">Intraday</button><button data-m="swing" class="on">Swing</button><button data-m="long">Long-Term</button></div>
    <div class="grid"><div id="st-sig">${loading()}</div><div id="st-extra"></div></div>
    <div class="grid" style="margin-top:14px"><div class="panel" id="st-f"><h2>Fundamentals</h2>${loading()}</div><div class="panel" id="st-p"><h2>Historical performance</h2>${loading()}</div><div class="panel" id="st-n"><h2>Latest news</h2>${loading()}</div></div>`;
  let mode = 'swing', sig = null, ch = null, bars = [];
  const drawChart = async () => {
    try {
      const d = await api(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=${$('#st-i').value}`); bars = d.bars.slice(-600);
      const sg = chartSignals(bars, $('#st-i').value); $('#st-sg').innerHTML = sg.html;
      ch = renderChart($('#st-c'), { bars, tz: d.meta.gmtoffset, markers: sg.markers, recent: /[mh]$/.test($('#st-i').value) ? 200 : 0, indicators: [{ name: 'EMA', params: { period: 20 } }, { name: 'EMA', params: { period: 50 } }],
        levels: sig && !sig.error ? [{ price: sig.stop, color: '#ef5350', title: 'SL' }, ...sig.targets.map((t, i) => ({ price: t, color: '#26a69a', title: 'T' + (i + 1) })), { price: sig.entry, color: '#2962ff', title: 'Entry' }] : [] });
    } catch (e) { $('#st-c').innerHTML = fail(e); }
  };
  const drawSig = async () => {
    $('#st-sig').innerHTML = loading('Analysing…'); $('#st-extra').innerHTML = '';
    try {
      sig = await api(`/api/analyze?symbol=${encodeURIComponent(symbol)}&mode=${mode}`);
      $('#st-sig').innerHTML = signalCard(sig); bindCards($('#st-sig'), [sig]);
      if (sig.windows) $('#st-extra').innerHTML = `<div class="panel"><h2>Best Entry Time (descriptive)</h2>
        <p class="small">Opening range today (first 15 min): high <b>${fmt(sig.windows.openingRange?.high)}</b>, low <b>${fmt(sig.windows.openingRange?.low)}</b>. Avoid 09:15–09:30 (opening volatility) and new entries after 15:00.</p>
        <table><tr><th>Hour (IST)</th><th>Avg 5m range %</th><th>Avg 5m volume</th></tr>${sig.windows.rows.map(r => `<tr><td>${r.hour}</td><td>${fmt(r.avgRangePct, 3)}</td><td>${big(r.avgVol)}</td></tr>`).join('')}</table>
        <p class="small muted">From the last 5 sessions. Higher range = more movement, not direction. Enter only when the validation conditions in the signal card are met.</p></div>`;
      else $('#st-extra').innerHTML = `<div class="panel"><h2>Best Entry Conditions</h2><p class="small"><b class="up">Enter when:</b> ${sig.conditions?.validate.map(esc).join('<br>')}</p><p class="small"><b class="down">Stand aside / exit if:</b> ${sig.conditions?.invalidate.map(esc).join('<br>')}</p><p class="small muted">${esc(sig.note || '')}</p></div>`;
      drawChart();
    } catch (e) { $('#st-sig').innerHTML = fail(e); drawChart(); }
  };
  $('#st-tabs').onclick = (e) => { const m = e.target.dataset.m; if (!m) return; mode = m; $('#st-i').value = { intraday: '5m', swing: '1d', long: '1wk' }[m]; [...$('#st-tabs').children].forEach(b => b.classList.toggle('on', b.dataset.m === m)); drawSig(); };
  $('#st-i').onchange = drawChart; $('#st-sga').onchange = (e) => { store.set('sigArrows', e.target.value); drawChart(); };
  $('#st-wl').onclick = () => addToWatchlist(symbol);
  $('#st-al').onclick = () => { const v = parseFloat(prompt('Alert when price crosses (₹):')); const q = lastQuotes[symbol]; if (v > 0) addAlert({ symbol, type: q && v < q.price ? 'below' : 'above', value: v }); };
  watchQuotes([symbol], (qs) => {
    const q = qs.find(x => x.symbol === symbol); if (!q) return;
    $('#st-h').textContent = `${q.name} (${q.symbol})`;
    $('#st-q').innerHTML = `<span style="font-size:22px;color:var(--text);font-weight:600">${q.currency === 'INR' ? '₹' : ''}${fmt(q.price)}</span> ${pct(q.changePct)} <span>${fmt(q.change)}</span> · ${esc(q.exchange)} · ${ist(q.time)} · ${q.delayMin ? `delayed ${q.delayMin} min` : 'real-time per source'} · 52w ${fmt(q.low52)}–${fmt(q.high52)}`;
    $('#st-k5').innerHTML = dayRange(q.low52, q.high52, q.price); $('#st-s5').innerHTML = q.high52 ? `${pct((q.price / q.high52 - 1) * 100)} from 52w high · ${pct((q.price / q.low52 - 1) * 100)} from low` : '';
    $('#st-k0').innerHTML = dayRange(q.dayLow, q.dayHigh, q.price); $('#st-s0').textContent = q.dayHigh ? `Spread ${fmt(q.dayHigh - q.dayLow)} (${fmt((q.dayHigh - q.dayLow) / q.dayLow * 100)}%)` : '';
    $('#st-k1').textContent = `${fmt(q.open)} / ${fmt(q.prevClose)}`; $('#st-s1').textContent = q.open && q.prevClose ? `Gap ${fmt((q.open / q.prevClose - 1) * 100)}%` : '';
    $('#st-k2').innerHTML = q.bid ? `<span class="up">₹${fmt(q.bid)}</span>` : '—'; $('#st-k3').innerHTML = q.ask ? `<span class="down">₹${fmt(q.ask)}</span>` : '—';
    const dl = q.delayMin ? `delayed ${q.delayMin} min` : 'per source'; $('#st-s2').textContent = q.bid ? `Top of book · ${dl}` : 'Not provided now (market closed?)'; $('#st-s3').textContent = q.ask && q.bid ? `Spread ₹${fmt(q.ask - q.bid)} · ${dl}` : '';
    const b = bars.at(-1); if (ch && b && /m|h/.test($('#st-i').value)) { b.c = q.price; b.h = Math.max(b.h, q.price); b.l = Math.min(b.l, q.price); ch.update(b); }
  });
  drawSig();
  api(`/api/delivery?symbol=${encodeURIComponent(symbol)}`).then(d => {
    $('#st-k4').textContent = d.delivPct != null ? fmt(d.delivPct) + '%' : '—';
    $('#st-s4').textContent = d.delivPct != null ? `EOD ${d.date} · ${big(d.delivQty)} of ${big(d.tradedQty)} shares` : 'NSE equities only';
  }).catch(() => { $('#st-k4').textContent = '—'; $('#st-s4').textContent = 'NSE delivery data unavailable'; });
  api(`/api/fundamentals?symbol=${encodeURIComponent(symbol)}`).then(f => {
    $('#st-f').innerHTML = `<h2>Fundamentals</h2><div class="kv small">
      <div>Sector</div><div>${esc(f.sector || '—')} / ${esc(f.industry || '—')}</div><div>Market cap</div><div>${big(f.marketCap)}</div>
      <div>P/E (trailing / fwd)</div><div>${fmt(f.pe, 1)} / ${fmt(f.forwardPe, 1)}</div><div>P/B</div><div>${fmt(f.pb, 2)}</div><div>EPS (TTM)</div><div>${fmt(f.eps)}</div>
      <div>Revenue growth (YoY)</div><div>${ratio(f.revenueGrowth)}</div><div>Earnings growth (YoY)</div><div>${ratio(f.earningsGrowth)}</div><div>Profit margin</div><div>${ratio(f.profitMargin)}</div>
      <div>ROE</div><div>${ratio(f.roe)}</div><div>ROCE</div><div class="muted">not provided by data source</div><div>Debt / Equity</div><div>${fmt(f.debtToEquity, 1)}%</div>
      <div>Current ratio</div><div>${fmt(f.currentRatio)}</div><div>Dividend yield</div><div>${f.dividendYield != null ? fmt(f.dividendYield * (f.dividendYield < 1 ? 100 : 1)) + '%' : '—'}</div>
      <div>Net income (TTM)</div><div>${big(f.netIncome)}</div><div>Free cash flow</div><div>${big(f.freeCashflow)}</div><div>Beta</div><div>${fmt(f.beta)}</div></div>
      <p class="small muted">Financial health: ${health(f)}</p>`;
    loadNews(f.name);
  }).catch(e => { $('#st-f').innerHTML = fail(e); loadNews(); });
  const loadNews = (name) => api('/api/news?q=' + encodeURIComponent(name || symbol.replace(/\.(NS|BO)$/, ''))).then(ns => {
      ns.sort((a, b) => b.time - a.time);
      $('#st-n').innerHTML = `<h2>Latest news</h2>${ns.length ? ns.map(n => `<p class="small"><a href="${esc(/^https?:/.test(n.link) ? n.link : '#')}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a><br><span class="muted">${esc(n.publisher)} · ${ist(n.time)}</span></p>`).join('') : '<p class="muted">No recent news found.</p>'}`;
    }).catch(e => $('#st-n').innerHTML = '<h2>Latest news</h2>' + fail(e));
  api(`/api/chart?symbol=${encodeURIComponent(symbol)}&interval=1d&range=5y`).then(({ bars: b }) => {
    const c = b.at(-1).c, ret = (n) => b.length > n ? (c / b[b.length - 1 - n].c - 1) * 100 : null;
    $('#st-p').innerHTML = `<h2>Historical performance</h2><div class="kv">${[['1 week', 5], ['1 month', 21], ['3 months', 63], ['6 months', 126], ['1 year', 252], ['3 years', 756]].map(([l, n]) => `<div>${l}</div><div>${pct(ret(n))}</div>`).join('')}<div>Since ${ist(b[0].t).split(',')[0]}</div><div>${pct((c / b[0].c - 1) * 100)}</div></div><p class="small muted">Price return from daily closes; excludes dividends.</p>`;
  }).catch(e => $('#st-p').innerHTML = fail(e));
};
// Index constituents with live quotes, EOD delivery % and 1-week momentum.
async function listPage(momentumOnly) {
  const index = store.get('listIndex', 'nifty200');
  app.innerHTML = `<h1>${momentumOnly ? 'Weekly Momentum' : 'Index Constituents'}</h1>
    <div class="note">${momentumOnly ? 'Stocks up at least 2% over the last 5 sessions, above a rising 20-day EMA, with RSI ≥ 55. This describes strength that already happened; it is not a forecast.' : 'Live quotes for every constituent. Bid/ask = best price buyers/sellers are quoting (top of book). Delivery % = share of traded quantity taken for delivery, from NSE\'s end-of-day file for the last completed session.'}</div>
    <div class="row toolbar"><label>Index <select id="ls-i">${Object.entries(UNI).map(([k, v]) => `<option value="${k}" ${k === index ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
    <input id="ls-q" type="search" placeholder="Filter by symbol or name" aria-label="Filter by symbol or name" size="22"><select id="ls-ind" aria-label="Industry filter"><option value="">All industries</option></select>
    <label><input type="checkbox" id="ls-g" ${momentumOnly ? 'checked' : ''}> Good 1-week momentum only</label>
    <label><input type="checkbox" id="ls-p"> Price below ₹1,000</label>
    <select id="ls-d" aria-label="Direction filter"><option value="">All moves</option><option value="up">Up today</option><option value="down">Down today</option></select>
    <span class="muted small" id="ls-t"></span></div>
    <div class="panel table-wrap tall" id="ls">${loading('Loading constituents, quotes and weekly momentum… the first NIFTY 200 load takes up to a minute.')}</div>`;
  const key = 'list-' + (momentumOnly ? 'mom' : 'all');
  if (!sortState[key]) sortState[key] = momentumOnly ? { col: 10, dir: -1 } : { col: 0, dir: 1 };
  let data;
  const MOM = (m) => !m ? ['—', -9] : m.good ? [m.overbought ? '<span class="up">Strong</span> <span class="muted small">overbought</span>' : '<span class="up">Strong</span>', 2] : m.ret1w > 0 ? ['Positive', 1] : ['<span class="down">Weak</span>', 0];
  const draw = () => {
    const q = $('#ls-q').value.trim().toLowerCase(), ind = $('#ls-ind').value, good = $('#ls-g').checked, cheap = $('#ls-p').checked, dir = $('#ls-d').value;
    const rows = data.rows.filter(r => (!q || (r.symbol + ' ' + (r.name || '')).toLowerCase().includes(q)) && (!ind || r.industry === ind) && (!good || r.momentum?.good) && (!cheap || r.price < 1000) && (!dir || (dir === 'up' ? r.changePct > 0 : r.changePct < 0)));
    const adv = data.rows.filter(r => r.changePct > 0).length, dec = data.rows.filter(r => r.changePct < 0).length, gm = data.rows.filter(r => r.momentum?.good).length;
    $('#ls-t').innerHTML = `${data.index}: <span class="up">${adv} up</span> · <span class="down">${dec} down</span> · ${gm} with good weekly momentum · ${rows.length} shown · delivery EOD ${esc(data.deliveryDate || 'n/a')}`;
    $('#ls').innerHTML = `<table data-sort="${key}"><tr><th>Stock</th><th>Industry</th><th>LTP ₹</th><th>Chg %</th><th>Day range</th><th>52-week range</th><th>Bid ₹</th><th>Ask ₹</th><th>Volume</th><th>Deliv %</th><th>1W %</th><th>1M %</th><th>RSI</th><th>Vol× 5d</th><th>Momentum</th></tr>
      ${rows.map(r => { const m = r.momentum, [ml, mv] = MOM(m); return `<tr class="click" data-go="${esc(r.symbol)}"><td><b>${short(r.symbol)}</b><div class="muted small">${esc((r.name || '').slice(0, 28))}</div></td><td class="small">${esc(r.industry || '—')}</td><td>${fmt(r.price)}</td><td data-v="${r.changePct ?? ''}">${pct(r.changePct)}</td>
        <td data-v="${rngPos(r)}">${dayRange(r.dayLow, r.dayHigh, r.price)}</td><td data-v="${r.high52 > r.low52 ? ((r.price - r.low52) / (r.high52 - r.low52) * 100).toFixed(1) : ''}">${dayRange(r.low52, r.high52, r.price)}</td><td>${fmt(r.bid)}</td><td>${fmt(r.ask)}</td><td data-v="${r.volume ?? ''}">${big(r.volume)}</td><td>${r.delivPct != null ? fmt(r.delivPct) + '%' : '—'}</td>
        <td data-v="${m?.ret1w ?? ''}">${pct(m?.ret1w)}</td><td data-v="${m?.ret1m ?? ''}">${pct(m?.ret1m)}</td><td>${fmt(m?.rsi, 1)}</td><td>${fmt(m?.volRatio, 1)}</td><td data-v="${mv}">${ml}</td></tr>`; }).join('')}</table>
      ${rows.length ? '' : '<p class="muted">No stocks match these filters.</p>'}
      <p class="small muted">Quotes ${data.rows[0]?.delayMin ? `delayed ~${data.rows[0].delayMin} min` : 'per source'}, refreshed every 30 s · momentum from daily closes (refreshed every 10 min) · click a header to sort, a row for full analysis.</p>`;
    applySorts($('#ls'));
  };
  const load = async () => {
    try {
      data = await api('/api/list?index=' + $('#ls-i').value);
      const inds = [...new Set(data.rows.map(r => r.industry).filter(Boolean))].sort(), cur = $('#ls-ind').value;
      $('#ls-ind').innerHTML = '<option value="">All industries</option>' + inds.map(i => `<option ${i === cur ? 'selected' : ''}>${esc(i)}</option>`).join('');
      draw();
    } catch (e) { $('#ls').innerHTML = fail(e); }
  };
  $('#ls-i').onchange = () => { store.set('listIndex', $('#ls-i').value); $('#ls').innerHTML = loading(); load(); };
  $('#ls-q').oninput = $('#ls-ind').onchange = $('#ls-g').onchange = $('#ls-p').onchange = $('#ls-d').onchange = () => data && draw();
  $('#ls').onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) location.hash = '#/stock/' + encodeURIComponent(g.dataset.go); };
  await load(); every(30000, load);
}
pages.nifty200 = () => listPage(false);
pages.momentum = () => listPage(true);

function health(f) {
  const pts = [f.roe >= 0.15 && 'strong ROE', f.debtToEquity != null && f.debtToEquity < 50 && 'low leverage', f.debtToEquity > 150 && 'high leverage', f.currentRatio >= 1.2 && 'adequate liquidity', f.profitMargin > 0.1 && 'healthy margins', f.profitMargin < 0 && 'loss-making', f.freeCashflow > 0 && 'positive free cash flow'].filter(Boolean);
  return pts.length ? pts.join(', ') : 'insufficient data';
}

// Buy/sell arrows for any chart timeframe; the still-forming candle is skipped so arrows don't repaint.
const IV_SEC = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 };
const SIG_ARROWS = { strong: 'Arrows: STRONG only', all: 'Arrows: every BUY/SELL', off: 'Arrows: off' };
const arrowMode = () => store.get('sigArrows', 'strong');
const arrowSel = (id) => `<select id="${id}" aria-label="Buy/sell arrows">${Object.entries(SIG_ARROWS).map(([k, v]) => `<option value="${k}" ${k === arrowMode() ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
function chartSignals(bars, interval) {
  if (arrowMode() === 'off') return { markers: [], html: '' };
  const intra = interval in IV_SEC, done = intra && bars.at(-1)?.t + IV_SEC[interval] > Date.now() / 1000 ? bars.slice(0, -1) : bars;
  if (done.length < 61) return { markers: [], html: '<span class="muted">Not enough bars for signals on this timeframe.</span>' };
  const { markers, series } = E.signalMarkers(done, intra, arrowMode() === 'strong'), cur = series.at(-1), m = markers.at(-1);
  return { markers, html: `<b>${esc(interval)} signal:</b> ${sigTag(cur.signal)} score ${cur.score > 0 ? '+' : ''}${cur.score} of ±6
    ${m ? ` · last ${arrowMode() === 'strong' ? 'STRONG ' : ''}arrow <b class="${m.shape === 'arrowUp' ? 'up' : 'down'}">${m.shape === 'arrowUp' ? 'BUY' : 'SELL'}</b> at ₹${fmt(done.find(b => b.t === m.time).c)}, ${ist(m.time)}` : ''}
    · trailing stop (Supertrend) ₹${fmt(cur.stop)} · on completed candles; ${intra ? 'intraday rules (EMA20/50, RSI, MACD, Supertrend, volume, VWAP)' : 'swing rules (EMA20/50, 200-SMA, RSI, MACD, Supertrend, volume)'}` };
}

pages.charts = async (sym) => {
  const saved = store.get('chart:last', null);
  const st = { symbol: sym ? decodeURIComponent(sym) : saved?.symbol || '^NSEI', interval: saved?.interval || '1d', type: saved?.type || 'candles',
    indicators: saved?.indicators || [{ name: 'EMA', params: { period: 20 } }, { name: 'RSI', params: {} }], drawings: saved?.drawings || {}, compare: [], compareSyms: saved?.compareSyms || [], mode: null, pending: null, tv: false };
  app.innerHTML = `<h1>Live Charts</h1>
    <div class="row"><input id="ch-s" value="${esc(st.symbol)}" size="14" aria-label="Symbol"><button id="ch-go">Load</button>
      <select id="ch-i" aria-label="Timeframe">${[['1m', '1 min'], ['3m', '3 min'], ['5m', '5 min'], ['15m', '15 min'], ['30m', '30 min'], ['1h', '1 hour'], ['4h', '4 hours'], ['1d', 'Daily'], ['1wk', 'Weekly'], ['1mo', 'Monthly']].map(([v, l]) => `<option value="${v}" ${v === st.interval ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="ch-t" aria-label="Chart type"><option value="candles">Candles</option><option value="bar">Bars</option><option value="line">Line</option></select>
      ${arrowSel('ch-sg')}
      <select id="ch-add" aria-label="Add indicator"><option value="">+ Indicator</option>${Object.keys(IND).map(k => `<option>${k}</option>`).join('')}</select>
      <button id="ch-h" title="Click chart to place">— H-line</button><button id="ch-tl" title="Click two points">╱ Trendline</button><button id="ch-clr">Clear drawings</button>
      <input id="ch-cmp" placeholder="Compare symbol" size="12"><button id="ch-cadd">+ Compare</button>
      <button id="ch-save">Save layout</button><select id="ch-lay"><option value="">Layouts…</option></select><button id="ch-tv">TradingView view</button></div>
    <div class="chips" id="ch-chips"></div><div class="small muted" id="ch-info" style="margin:6px 0"></div><div class="small" id="ch-sig" style="margin:0 0 8px"></div>
    <div id="ch-c" class="chart" style="height:620px"></div><div id="ch-tvbox" class="chart" style="height:620px" hidden></div>`;
  $('#ch-t').value = st.type;
  const lay = () => { const ls = store.get('layouts', {}); $('#ch-lay').innerHTML = `<option value="">Layouts…</option>${Object.keys(ls).map(k => `<option>${esc(k)}</option>`).join('')}`; };
  lay();
  let ch = null, bars = [], tz = 19800;
  const dkey = () => st.symbol;
  const persist = () => store.set('chart:last', { symbol: st.symbol, interval: st.interval, type: st.type, indicators: st.indicators, drawings: st.drawings, compareSyms: st.compareSyms });
  const chips = () => {
    $('#ch-chips').innerHTML = st.indicators.map((ind, k) => `<span class="chip"><b>${esc(ind.name)}</b>${Object.entries({ ...IND[ind.name].p, ...ind.params }).map(([p, v]) => `${p}<input data-k="${k}" data-p="${p}" value="${v}" aria-label="${p}">`).join('')}<button data-rm="${k}" aria-label="Remove">✕</button></span>`).join('')
      + st.compareSyms.map((c, k) => `<span class="chip">vs ${esc(c)}<button data-rc="${k}" aria-label="Remove">✕</button></span>`).join('');
  };
  const draw = (keep) => {
    if (!bars.length) return;
    const sg = chartSignals(bars, st.interval); $('#ch-sig').innerHTML = sg.html;
    ch = renderChart($('#ch-c'), { bars, tz, type: st.type, indicators: st.indicators, drawings: st.drawings[dkey()] || {}, compare: st.compare, markers: sg.markers, recent: /[mh]$/.test(st.interval) ? 250 : 0, onClick }, keep);
    chips(); persist();
  };
  const onClick = (pt) => {
    const d = (st.drawings[dkey()] ??= { h: [], t: [] });
    if (st.mode === 'h') { d.h.push(pt.value); st.mode = null; draw(true); }
    else if (st.mode === 't') { if (!st.pending) { st.pending = pt; $('#ch-info').textContent = 'Click the second point…'; } else { if (pt.time !== st.pending.time) d.t.push([st.pending, pt]); st.pending = null; st.mode = null; draw(true); } }
  };
  const load = async () => {
    $('#ch-info').textContent = 'Loading…';
    try {
      const d = await api(`/api/chart?symbol=${encodeURIComponent(st.symbol)}&interval=${st.interval}`);
      bars = d.bars.slice(-2000); tz = d.meta.gmtoffset;
      st.compare = await Promise.all(st.compareSyms.map(async s => ({ symbol: s, bars: (await api(`/api/chart?symbol=${encodeURIComponent(s)}&interval=${st.interval}`)).bars })));
      $('#ch-info').innerHTML = `${esc(d.meta.longName || d.meta.symbol)} · ${esc(d.meta.fullExchangeName)} · last ${fmt(d.meta.regularMarketPrice)} at ${ist(d.meta.regularMarketTime)} · ${/[mh]$/.test(st.interval) ? 'intraday bars refresh every 15 s (source may delay)' : 'end-of-day bars, refreshed every 60 s'}${['3m', '4h'].includes(st.interval) ? ' · built from 1m/1h bars' : ''}`;
      draw(); if (st.tv) tv();
    } catch (e) { $('#ch-c').innerHTML = fail(e); $('#ch-info').textContent = ''; }
  };
  const refresh = async () => {
    if (!bars.length) return;
    try { const d = await api(`/api/chart?symbol=${encodeURIComponent(st.symbol)}&interval=${st.interval}`); const nb = d.bars.at(-1);
      if (nb.t > bars.at(-1).t) { bars.push(nb); draw(true); } else { bars[bars.length - 1] = nb; ch.update(nb); } } catch { /* next tick */ }
  };
  const tv = () => { // TradingView's own widget: full drawing toolbar; some NSE symbols may be restricted in embeds.
    const box = $('#ch-tvbox'), s = st.symbol.endsWith('.NS') ? 'NSE:' + st.symbol.slice(0, -3).replace('&', '_') : st.symbol.endsWith('.BO') ? 'BSE:' + st.symbol.slice(0, -3) : st.symbol === '^NSEI' ? 'NSE:NIFTY' : st.symbol === '^NSEBANK' ? 'NSE:BANKNIFTY' : st.symbol === '^BSESN' ? 'BSE:SENSEX' : st.symbol;
    const iv = { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D', '1wk': 'W', '1mo': 'M' }[st.interval];
    const go = () => { box.innerHTML = '<div id="tvw" style="height:100%"></div>'; new window.TradingView.widget({ container_id: 'tvw', symbol: s, interval: iv, theme: isLight() ? 'light' : 'dark', autosize: true, timezone: 'Asia/Kolkata', allow_symbol_change: true, hide_side_toolbar: false, withdateranges: true }); };
    if (window.TradingView) go(); else { const sc = document.createElement('script'); sc.src = 'https://s3.tradingview.com/tv.js'; sc.onload = go; document.head.append(sc); }
  };
  $('#ch-go').onclick = () => { st.symbol = $('#ch-s').value.trim().toUpperCase(); load(); };
  $('#ch-s').onkeydown = (e) => e.key === 'Enter' && $('#ch-go').click();
  $('#ch-i').onchange = (e) => { st.interval = e.target.value; load(); };
  $('#ch-t').onchange = (e) => { st.type = e.target.value; draw(true); };
  $('#ch-sg').onchange = (e) => { store.set('sigArrows', e.target.value); draw(true); };
  $('#ch-add').onchange = (e) => { if (e.target.value) st.indicators.push({ name: e.target.value, params: {} }); e.target.value = ''; draw(true); };
  $('#ch-chips').onchange = (e) => { const { k, p } = e.target.dataset; if (k != null) { const v = parseFloat(e.target.value); if (isFinite(v) && v > 0) st.indicators[k].params[p] = v; draw(true); } };
  $('#ch-chips').onclick = (e) => { const { rm, rc } = e.target.dataset; if (rm != null) { st.indicators.splice(rm, 1); draw(true); } if (rc != null) { st.compareSyms.splice(rc, 1); st.compare.splice(rc, 1); draw(true); } };
  $('#ch-h').onclick = () => { st.mode = 'h'; $('#ch-info').textContent = 'Click the chart to place a horizontal line.'; };
  $('#ch-tl').onclick = () => { st.mode = 't'; st.pending = null; $('#ch-info').textContent = 'Click the first point of the trendline.'; };
  $('#ch-clr').onclick = () => { delete st.drawings[dkey()]; draw(true); };
  $('#ch-cadd').onclick = () => { const s = $('#ch-cmp').value.trim().toUpperCase(); if (s && !st.compareSyms.includes(s)) { st.compareSyms.push(s); load(); } };
  $('#ch-save').onclick = () => { const n = prompt('Layout name:'); if (!n) return; const ls = store.get('layouts', {}); ls[n] = { symbol: st.symbol, interval: st.interval, type: st.type, indicators: st.indicators, compareSyms: st.compareSyms, drawings: st.drawings }; store.set('layouts', ls); lay(); toast('Layout saved'); };
  $('#ch-lay').onchange = (e) => { const l = store.get('layouts', {})[e.target.value]; if (!l) return; Object.assign(st, structuredClone(l)); $('#ch-s').value = st.symbol; $('#ch-i').value = st.interval; $('#ch-t').value = st.type; load(); };
  $('#ch-tv').onclick = () => { st.tv = !st.tv; $('#ch-tvbox').hidden = !st.tv; $('#ch-c').hidden = st.tv; $('#ch-tv').textContent = st.tv ? 'Built-in view' : 'TradingView view'; if (st.tv) tv(); };
  await load();
  every(15000, () => /[mh]$/.test(st.interval) ? refresh() : null);
  every(60000, () => !/[mh]$/.test(st.interval) ? refresh() : null);
};

// ---------- backtesting + custom scripts ----------
function backtestUI(container, getCode) {
  const s = settings();
  container.innerHTML = `<div class="row"><input id="bt-s" value="RELIANCE.NS" size="14" aria-label="Symbol">
    <select id="bt-i" aria-label="Interval"><option value="1d|5y">Daily, 5y</option><option value="1d|2y">Daily, 2y</option><option value="1wk|10y">Weekly, 10y</option><option value="60m|1y">1 hour, 1y</option><option value="15m|60d">15 min, 60d</option><option value="5m|30d">5 min, 30d</option></select>
    <label class="small">Capital ₹<input id="bt-cap" value="100000" size="8"></label><label class="small">Costs %/side<input id="bt-cost" value="${s.costPct}" size="4"></label>
    <label class="small">Slippage %<input id="bt-slip" value="${s.slipPct}" size="4"></label><label class="small">Stop %<input id="bt-sl" value="0" size="3"></label><label class="small">Target %<input id="bt-tp" value="0" size="3"></label>
    <button class="primary" id="bt-run">Run backtest</button></div>
    <p class="small muted">Long-only. Signals are evaluated on each bar's close using only data up to that bar and filled at the next bar's open plus slippage. Costs %/side covers brokerage, STT, exchange fees, GST and stamp duty (≈0.1–0.2% for delivery in India). Stop/target 0 = off; if both hit in one bar the stop is assumed first.</p>
    <div id="bt-out"></div>`;
  $('#bt-run', container).onclick = async () => {
    const out = $('#bt-out', container); out.innerHTML = loading('Fetching history and running…');
    const [interval, range] = $('#bt-i', container).value.split('|'), sym = $('#bt-s', container).value.trim().toUpperCase();
    let fn; try { fn = E.compileStrategy(getCode()); } catch (e) { out.innerHTML = `<div class="panel err">Script error: ${esc(e.message)}</div>`; return; }
    try {
      const { bars, meta } = await api(`/api/chart?symbol=${encodeURIComponent(sym)}&interval=${interval}&range=${range}`);
      let barErr = null;
      const r = E.backtest(bars, (ctx, ta) => { if (barErr) return null; try { return fn(ctx, ta); } catch (e) { barErr = `bar ${ctx.i}: ${e.message}`; return null; } },
        { capital: +$('#bt-cap', container).value, costPct: +$('#bt-cost', container).value, slipPct: +$('#bt-slip', container).value, stopPct: +$('#bt-sl', container).value, targetPct: +$('#bt-tp', container).value });
      if (barErr) { out.innerHTML = `<div class="panel err">Runtime error at ${esc(barErr)}</div>`; return; }
      const S = r.stats;
      out.innerHTML = `<div class="cards">${[['Total trades', S.totalTrades], ['Winning', S.wins], ['Losing', S.losses], ['Win rate', fmt(S.winRate) + '%'], ['Net P/L', `<span class="${S.netPnl >= 0 ? 'up' : 'down'}">₹${fmt(S.netPnl, 0)} (${fmt(S.netPct)}%)</span>`],
        ['Max drawdown', fmt(S.maxDrawdownPct) + '%'], ['Profit factor', S.profitFactor === Infinity ? '∞' : fmt(S.profitFactor)], ['Avg win/loss (R:R)', fmt(S.avgRR)], ['Buy & hold', fmt(S.buyHoldPct) + '%']].map(([l, v]) => `<div class="card"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join('')}</div>
        <div class="small muted" style="margin-bottom:6px">${esc(meta.longName || sym)} · ${bars.length} bars · ${ist(bars[0].t)} → ${ist(bars.at(-1).t)}</div>
        <div id="bt-c" class="chart"></div><h3>Equity curve</h3><div id="bt-e" class="chart" style="height:220px"></div>
        <h3>Trades</h3><div class="panel table-wrap" style="max-height:340px"><table data-sort="trades"><tr><th>Entry</th><th>Exit</th><th>Entry ₹</th><th>Exit ₹</th><th>Qty</th><th>P/L ₹ (after costs)</th><th>Exit reason</th></tr>
        ${r.trades.map(t => `<tr><td data-v="${t.entryT}">${ist(t.entryT)}</td><td data-v="${t.exitT}">${ist(t.exitT)}</td><td>${fmt(t.entry)}</td><td>${fmt(t.exit)}</td><td>${t.qty}</td><td class="${t.pnl >= 0 ? 'up' : 'down'}">${fmt(t.pnl)}</td><td>${esc(t.why)}</td></tr>`).join('')}</table></div>
        <p class="small muted">Past performance on historical data does not guarantee future results.</p>`;
      renderChart($('#bt-c', out), { bars, tz: meta.gmtoffset, markers: r.markers, plots: r.plots });
      const ec = renderChart($('#bt-e', out), { bars: [], volume: false });
      ec.chart.removeSeries(ec.main); ec.chart.addSeries(L.AreaSeries, { lineColor: '#2962ff', topColor: '#2962ff55', bottomColor: '#2962ff05' }).setData(r.equity.map(p => ({ time: p.time + meta.gmtoffset, value: p.value })));
      ec.chart.timeScale().fitContent();
    } catch (e) { out.innerHTML = fail(e); }
  };
}

pages.backtest = () => {
  const scripts = store.get('scripts', {});
  app.innerHTML = `<h1>Backtesting</h1><div class="row"><label>Strategy <select id="bt-st">${Object.keys(E.PRESETS).map(k => `<option value="p:${esc(k)}">${esc(k)}</option>`).join('')}${Object.keys(scripts).map(k => `<option value="s:${esc(k)}">My script: ${esc(k)}</option>`).join('')}</select></label>
    <a href="#/scripts">Write your own →</a></div><pre class="panel small" id="bt-code" style="white-space:pre-wrap;margin:0 0 10px"></pre><div id="bt"></div>`;
  const code = () => { const v = $('#bt-st').value; return v.startsWith('p:') ? E.PRESETS[v.slice(2)] : store.get('scripts', {})[v.slice(2)]; };
  const show = () => $('#bt-code').textContent = code();
  $('#bt-st').onchange = show; show();
  backtestUI($('#bt'), code);
};

pages.scripts = () => {
  app.innerHTML = `<h1>Custom Scripts</h1>
    <div class="note">Scripts are JavaScript (not Pine Script). The body receives <code>ctx</code> (arrays <code>open high low close volume time</code> and <code>bars</code>, all ending at the current bar; <code>ctx.position</code> 0/1; <code>ctx.plot(name, value)</code> to draw a custom indicator) and <code>ta</code> (${Object.keys(E.ta).join(', ')}). Return <code>'buy'</code>, <code>'sell'</code> or nothing. Scripts run in your browser and are saved in this browser.</div>
    <div class="row"><select id="sc-list" aria-label="Saved scripts"></select><input id="sc-name" placeholder="Script name" aria-label="Script name"><button id="sc-save" class="primary">Save</button><button id="sc-del">Delete</button>
      <select id="sc-pre" aria-label="Templates"><option value="">Start from template…</option>${Object.keys(E.PRESETS).map(k => `<option>${esc(k)}</option>`).join('')}</select></div>
    <div id="sc-ed"></div><h2 style="margin-top:14px">Run on historical chart</h2><div id="sc-bt"></div>`;
  const ed = window.CodeMirror($('#sc-ed'), { value: E.PRESETS['EMA 9/21 crossover'], mode: 'javascript', theme: isLight() ? 'default' : 'material-darker', lineNumbers: true, indentUnit: 2 });
  const list = () => { const s = store.get('scripts', {}); $('#sc-list').innerHTML = `<option value="">My scripts (${Object.keys(s).length})</option>` + Object.keys(s).map(k => `<option>${esc(k)}</option>`).join(''); };
  list();
  $('#sc-list').onchange = (e) => { const s = store.get('scripts', {}); if (e.target.value) { ed.setValue(s[e.target.value]); $('#sc-name').value = e.target.value; } };
  $('#sc-pre').onchange = (e) => { if (e.target.value) ed.setValue(E.PRESETS[e.target.value]); e.target.value = ''; };
  $('#sc-save').onclick = () => {
    const n = $('#sc-name').value.trim(); if (!n) return toast('Give the script a name');
    try { E.compileStrategy(ed.getValue()); } catch (e) { return toast('Syntax error: ' + e.message); }
    const s = store.get('scripts', {}); s[n] = ed.getValue(); store.set('scripts', s); list(); $('#sc-list').value = n; toast('Saved');
  };
  $('#sc-del').onclick = () => { const n = $('#sc-list').value; if (!n || !confirm(`Delete “${n}”?`)) return; const s = store.get('scripts', {}); delete s[n]; store.set('scripts', s); list(); $('#sc-name').value = ''; };
  backtestUI($('#sc-bt'), () => ed.getValue());
};

pages.watchlist = () => {
  let wl = store.get('watchlists', { Default: [] }), cur = Object.keys(wl)[0] || 'Default';
  app.innerHTML = `<h1>Watchlist & Alerts</h1><div class="tabs" id="wl-tabs"></div>
    <div class="row"><input id="wl-add" placeholder="Add symbol (e.g. INFY.NS, AAPL)" aria-label="Add symbol"><button id="wl-addb">Add</button><button id="wl-new">New list</button><button id="wl-delist">Delete list</button></div>
    <div class="panel table-wrap" id="wl-t"></div>
    <h2 style="margin-top:18px">Alerts</h2>
    <div class="row"><input id="al-s" placeholder="Symbol" size="12" aria-label="Alert symbol"><select id="al-t" aria-label="Alert type"><option value="above">Price above</option><option value="below">Price below</option><option value="zone">Enters zone (low–high)</option><option value="stop">Stop-loss hit</option>
      <option value="signal:buy">Swing signal turns BUY</option><option value="signal:sell">Swing signal turns SELL</option><option value="crossup">EMA 9/21 bullish cross</option><option value="crossdown">EMA 9/21 bearish cross</option><option value="breakout">20-day high breakout</option><option value="breakdown">20-day low breakdown</option></select>
      <input id="al-v" placeholder="Price / low" size="8" aria-label="Price"><input id="al-v2" placeholder="High" size="8" aria-label="Zone high"><button id="al-add" class="primary">Add alert</button><button id="al-n">Enable browser notifications</button></div>
    <div class="grid"><div class="panel table-wrap" id="al-list"></div><div class="panel" id="al-log"></div></div>
    <p class="small muted">Price alerts check every quote update (~10 s); indicator alerts every 5 min. Alerts run while this app is open in a tab.</p>`;
  const tabs = () => { $('#wl-tabs').innerHTML = Object.keys(wl).map(k => `<button class="${k === cur ? 'on' : ''}" data-l="${esc(k)}">${esc(k)} (${wl[k].length})</button>`).join(''); };
  const table = () => {
    const rows = wl[cur] || [];
    $('#wl-t').innerHTML = rows.length ? `<table data-sort="wl"><tr><th>Symbol</th><th>Name</th><th>LTP</th><th>Chg %</th><th>Day range</th><th>Volume</th><th>Quote time</th><th>Signal (swing)</th><th></th></tr>${rows.map(s => { const q = lastQuotes[s];
      return `<tr><td><a href="#/stock/${encodeURIComponent(s)}">${esc(s)}</a></td><td>${esc(q?.name || '…')}</td><td>${fmt(q?.price)}</td><td>${pct(q?.changePct)}</td><td data-v="${rngPos(q)}">${dayRange(q?.dayLow, q?.dayHigh, q?.price)}</td><td data-v="${q?.volume ?? ''}">${big(q?.volume)}</td><td class="small" data-v="${q?.time ?? ''}">${ist(q?.time)}</td><td data-sig="${esc(s)}">${sigCache[s] ? sigTag(sigCache[s]) : '…'}</td><td><button data-rm="${esc(s)}" aria-label="Remove ${esc(s)}">✕</button></td></tr>`; }).join('')}</table>` : '<p class="muted">Empty list. Add symbols above or from any stock page.</p>';
    applySorts($('#wl-t'));
  };
  const sigCache = {};
  const loadSigs = () => (wl[cur] || []).forEach(s => !sigCache[s] && api(`/api/analyze?symbol=${encodeURIComponent(s)}&mode=swing`).then(r => { sigCache[s] = r.signal || 'n/a'; table(); }).catch(() => { sigCache[s] = 'n/a'; }));
  const alerts = () => {
    const al = store.get('alerts', []);
    $('#al-list').innerHTML = al.length ? `<table><tr><th>Symbol</th><th>Condition</th><th>Status</th><th></th></tr>${al.map(a => `<tr><td>${esc(a.symbol)}</td><td>${esc(alertLabel(a))}</td><td>${a.active ? '<span class="up">Active</span>' : `Fired ${ist(a.firedAt)}`}</td><td><button data-ad="${a.id}" aria-label="Delete alert">✕</button></td></tr>`).join('')}</table>` : '<p class="muted">No alerts.</p>';
    $('#al-log').innerHTML = `<h2>Alert log</h2>${store.get('alertLog', []).slice(0, 20).map(l => `<div class="small">${ist(l.t)} — ${esc(l.msg)}</div>`).join('') || '<p class="muted">Nothing fired yet.</p>'}`;
  };
  const refresh = () => { wl = store.get('watchlists', { Default: [] }); tabs(); table(); loadSigs(); alerts(); };
  const add = () => { const s = $('#wl-add').value.trim().toUpperCase(); if (!s) return; wl[cur] = [...new Set([...(wl[cur] || []), s])]; store.set('watchlists', wl); $('#wl-add').value = ''; restartStream(); refresh(); };
  $('#wl-addb').onclick = add; $('#wl-add').onkeydown = (e) => e.key === 'Enter' && add();
  $('#wl-tabs').onclick = (e) => { if (e.target.dataset.l) { cur = e.target.dataset.l; refresh(); } };
  $('#wl-new').onclick = () => { const n = prompt('List name:'); if (n && !wl[n]) { wl[n] = []; cur = n; store.set('watchlists', wl); refresh(); } };
  $('#wl-delist').onclick = () => { if (Object.keys(wl).length > 1 && confirm(`Delete list “${cur}”?`)) { delete wl[cur]; cur = Object.keys(wl)[0]; store.set('watchlists', wl); restartStream(); refresh(); } };
  $('#wl-t').onclick = (e) => { const s = e.target.dataset.rm; if (s) { wl[cur] = wl[cur].filter(x => x !== s); store.set('watchlists', wl); restartStream(); refresh(); } };
  $('#al-add').onclick = () => {
    const [type, dir] = $('#al-t').value.split(':'), symbol = $('#al-s').value.trim().toUpperCase(), value = parseFloat($('#al-v').value), value2 = type === 'signal' ? dir : parseFloat($('#al-v2').value);
    if (!symbol) return toast('Enter a symbol');
    if (['above', 'below', 'stop', 'zone'].includes(type) && !(value > 0)) return toast('Enter a price');
    if (type === 'zone' && !(value2 > value)) return toast('Zone high must be above low');
    addAlert({ symbol, type, value, value2 }); alerts();
  };
  $('#al-list').onclick = (e) => { const id = e.target.dataset.ad; if (id) { store.set('alerts', store.get('alerts', []).filter(a => String(a.id) !== id)); restartStream(); alerts(); } };
  $('#al-n').onclick = () => 'Notification' in window ? Notification.requestPermission().then(p => toast('Notifications: ' + p)) : toast('Not supported in this browser');
  watchQuotes([], () => table());
  refresh(); every(5000, alerts);
};

pages.risk = () => {
  app.innerHTML = `<h1>Risk Management Calculator</h1><div class="grid"><div class="panel"><div class="kv">
    <div><label for="rk-cap">Available capital ₹</label></div><div><input id="rk-cap" value="100000"></div>
    <div><label for="rk-e">Entry price ₹</label></div><div><input id="rk-e" value="500"></div>
    <div><label for="rk-s">Stop-loss price ₹</label></div><div><input id="rk-s" value="485"></div>
    <div><label for="rk-r">Risk per trade %</label></div><div><input id="rk-r" value="1"></div>
    <div><label for="rk-c">Costs % per side</label></div><div><input id="rk-c" value="${settings().costPct}"></div></div></div>
    <div class="panel" id="rk-o"></div></div>`;
  const calc = () => {
    const [cap, e, s, r, c] = ['cap', 'e', 's', 'r', 'c'].map(k => parseFloat($('#rk-' + k).value));
    if (![cap, e, s, r].every(x => x > 0) || e === s) { $('#rk-o').innerHTML = '<p class="err">Enter positive numbers; entry and stop must differ.</p>'; return; }
    const dir = e > s ? 1 : -1, per = Math.abs(e - s), riskAmt = cap * r / 100;
    const qty = Math.max(0, Math.min(Math.floor(riskAmt / per), Math.floor(cap / e))), capped = Math.floor(riskAmt / per) > Math.floor(cap / e);
    const fee = (px) => px * qty * (c || 0) / 100, loss = per * qty + fee(e) + fee(s);
    $('#rk-o').innerHTML = `<h2>${dir === 1 ? 'Long' : 'Short'} position</h2><div class="kv">
      <div>Recommended position size</div><div><b>${qty} shares</b></div><div>Capital required</div><div>₹${fmt(qty * e)}</div>
      <div>Risk per share</div><div>₹${fmt(per)}</div><div>Maximum loss (incl. costs)</div><div class="down">₹${fmt(loss)} (${fmt(loss / cap * 100)}% of capital)</div></div>
      ${capped ? '<p class="note">Size limited by available capital, so actual risk is below your risk %.</p>' : ''}
      <h3>Targets</h3><table><tr><th>Target</th><th>Price ₹</th><th>R:R</th><th>Potential profit ₹ (after costs)</th></tr>
      ${[1, 2, 3].map(m => { const t = e + dir * m * per; return `<tr><td>T${m}</td><td>${fmt(t)}</td><td>1:${m}</td><td class="up">${fmt(m * per * qty - fee(e) - fee(t))}</td></tr>`; }).join('')}</table>
      <p class="small muted">Position size = (capital × risk %) ÷ |entry − stop|, capped by capital ÷ entry. Gaps can cause losses beyond the stop.</p>`;
  };
  app.oninput = calc; calc();
};

pages.settings = () => {
  const s = settings();
  app.innerHTML = `<h1>Settings</h1><div class="grid"><div class="panel"><h2>Dashboard panels</h2>
    ${Object.entries({ indices: 'Indices', breadth: 'Sentiment / breadth', movers: 'Gainers & losers', active: 'Most active', signals: 'Bullish/bearish signals' }).map(([k, l]) => `<div><label><input type="checkbox" data-p="${k}" ${s.panels[k] ? 'checked' : ''}> ${l}</label></div>`).join('')}</div>
    <div class="panel"><h2>Analysis</h2><label><input type="checkbox" id="se-ai" ${s.ai ? 'checked' : ''}> Show “AI explanation” buttons (needs Anthropic credentials on the server)</label>
    <h3>Backtest defaults</h3><label>Costs % per side <input id="se-c" value="${s.costPct}" size="5"></label> <label>Slippage % <input id="se-sl" value="${s.slipPct}" size="5"></label></div>
    <div class="panel"><h2>Data</h2><p class="small">Market data: Yahoo Finance public endpoints via this app's server. Quotes show their own timestamp and exchange delay. Scanner universe: NIFTY 50. Your watchlists, alerts, scripts and layouts are stored in this browser only.</p>
    <button id="se-x">Export my data</button> <button id="se-clr">Clear all saved data</button></div></div>`;
  app.onchange = () => {
    const panels = {}; app.querySelectorAll('[data-p]').forEach(c => panels[c.dataset.p] = c.checked);
    store.set('settings', { panels, ai: $('#se-ai').checked, costPct: +$('#se-c').value || 0, slipPct: +$('#se-sl').value || 0 }); toast('Saved');
  };
  $('#se-x').onclick = () => { const d = {}; for (const k of Object.keys(localStorage)) if (k.startsWith('tt:')) d[k] = localStorage.getItem(k); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'trading-terminal-data.json'; a.click(); };
  $('#se-clr').onclick = () => { if (confirm('Delete all watchlists, alerts, scripts and layouts?')) { Object.keys(localStorage).filter(k => k.startsWith('tt:')).forEach(k => localStorage.removeItem(k)); toast('Cleared'); restartStream(); } };
};

// ---------- router ----------
let navId = 0;
async function route() {
  const id = ++navId;
  disposers.forEach(f => f()); disposers = []; app.onclick = app.oninput = app.onchange = null;
  const [page, arg] = (location.hash.slice(2) || 'dashboard').split('/');
  document.querySelectorAll('.side a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#/' + page));
  document.body.classList.remove('nav-open'); $('#search-results').hidden = true;
  restartStream();
  // A slow page that finishes after the user moved on must not paint its error over the new page.
  try { await (pages[page] || pages.dashboard)(arg); } catch (e) { if (id === navId) app.innerHTML = fail(e); }
}
addEventListener('hashchange', route);
route();
