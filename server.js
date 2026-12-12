// Market data proxy + analysis API. Data: Yahoo Finance public endpoints (unofficial, may lag).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { analyze, entryWindows, weekMomentum } from './public/engine.js';

const PORT = process.env.PORT || 3000;
const PUBLIC = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const UA = { 'User-Agent': 'Mozilla/5.0' };
const TIMEOUT = () => AbortSignal.timeout(15000); // a hung upstream must not leave browser requests pending forever

// shortcut: fixed NIFTY 50 list as the scan universe; update when the index is rebalanced.
export const UNIVERSE = ['ADANIENT', 'ADANIPORTS', 'APOLLOHOSP', 'ASIANPAINT', 'AXISBANK', 'BAJAJ-AUTO', 'BAJFINANCE', 'BAJAJFINSV', 'BEL', 'BHARTIARTL',
  'CIPLA', 'COALINDIA', 'DRREDDY', 'EICHERMOT', 'ETERNAL', 'GRASIM', 'HCLTECH', 'HDFCBANK', 'HDFCLIFE', 'HINDALCO', 'HINDUNILVR', 'ICICIBANK', 'INDIGO',
  'INFY', 'ITC', 'JIOFIN', 'JSWSTEEL', 'KOTAKBANK', 'LT', 'M&M', 'MARUTI', 'MAXHEALTH', 'NESTLEIND', 'NTPC', 'ONGC', 'POWERGRID', 'RELIANCE', 'SBILIFE',
  'SHRIRAMFIN', 'SBIN', 'SUNPHARMA', 'TCS', 'TATACONSUM', 'TMPV', 'TATASTEEL', 'TECHM', 'TITAN', 'TRENT', 'ULTRACEMCO', 'WIPRO'].map(s => s + '.NS');
// NSE publishes index constituents as public CSVs; refreshed daily, NIFTY 50 falls back to the list above.
const INDEX_FILES = { nifty50: 'ind_nifty50list.csv', nifty200: 'ind_nifty200list.csv' };
const INDEX_NAME = { nifty50: 'NIFTY 50', nifty200: 'NIFTY 200' };
async function getIndexList(index = 'nifty50') {
  if (!INDEX_FILES[index]) throw new Error('Unknown index');
  try {
    return await cached(idx:${index}, 86400000, async () => {
      const r = await fetch(`https://nsearchives.nseindia.com/content/indices/${INDEX_FILES[index]}`, { headers: UA, signal: TIMEOUT() });
      const rows = parseCsv(await r.text()); if (!r.ok || !rows.length || !rows[0].Symbol) throw new Error(NSE index list unavailable (${r.status}));
      return rows.map(x => ({ symbol: x.Symbol + '.NS', name: x['Company Name'], industry: x.Industry }));
    });
  } catch (e) { if (index === 'nifty50') return UNIVERSE.map(symbol => ({ symbol })); throw e; }
}
function parseCsv(text) {
  const [head, ...lines] = text.trim().split(/\r?\n/), keys = head.split(',').map(k => k.trim());
  return lines.map(l => Object.fromEntries(l.split(',').map((v, i) => [keys[i], v.trim()])));
}
// Delivery % = deliverable qty / traded qty, from NSE's end-of-day bhavcopy (previous completed session).
async function getDelivery() {
  return cached('deliv', 7200000, async () => {
    for (let d = 0; d < 8; d++) {
      const t = new Date(Date.now() + 19800000 - d * 86400000), ds = t.toISOString().slice(0, 10).split('-').reverse().join('');
      const r = await fetch(`https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${ds}.csv`, { headers: UA, signal: TIMEOUT() }).catch(() => null);
      const txt = r?.ok ? await r.text() : ''; if (!txt.startsWith('SYMBOL')) continue;
      const map = {};
      for (const x of parseCsv(txt)) if (x.SERIES === 'EQ') map[x.SYMBOL + '.NS'] = { delivPct: +x.DELIV_PER || null, delivQty: +x.DELIV_QTY || null, tradedQty: +x.TTL_TRD_QNTY || null };
      return { date: t.toISOString().slice(0, 10), map };
    }
    throw new Error('NSE delivery data unavailable');
  });
}
const INDICES = { '^NSEI': 'NIFTY 50', '^NSEBANK': 'BANK NIFTY', '^BSESN': 'SENSEX', '^CNXIT': 'NIFTY IT', 'NIFTY_FIN_SERVICE.NS': 'FIN NIFTY', '^INDIAVIX': 'INDIA VIX' };

const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key); if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn(); cache.set(key, { t: Date.now(), v }); return v;
}

let auth = null; // Yahoo cookie + crumb, needed for quote and quoteSummary
async function getAuth(force) {
<<<<<<< HEAD
  if (auth && !force) return auth;
  // fc.yahoo.com gives no cookie from some cloud hosts; the finance home page is the fallback cookie source.
  for (const src of ['https://fc.yahoo.com', 'https://finance.yahoo.com/']) {
    const r = await fetch(src, { headers: UA, redirect: 'manual', signal: TIMEOUT() }).catch(() => null);
    const cookie = (r?.headers.getSetCookie() || []).map(c => c.split(';')[0]).join('; ');
    if (!cookie) continue;
    const c = await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { ...UA, Cookie: cookie }, signal: TIMEOUT() }).catch(() => null);
    const crumb = c?.ok ? (await c.text()).trim() : '';
    if (/^[\w./-]{5,30}$/.test(crumb)) return (auth = { cookie, crumb });
  }
  throw new Error('Yahoo auth failed (no cookie/crumb from this server)');
=======
  if (auth && !force) return auth;
  const r = await fetch('https://fc.yahoo.com', { headers: UA, redirect: 'manual', signal: TIMEOUT() });
  const cookie = (r.headers.getSetCookie() || []).map(c => c.split(';')[0]).join('; ');
  const crumb = await (await fetch('https://query2.finance.yahoo.com/v1/test/getcrumb', { headers: { ...UA, Cookie: cookie }, signal: TIMEOUT() })).text();
  return (auth = { cookie, crumb });
>>>>>>> 521892d01c08efbdd5273e0c93825c630c12a2cd
}
async function yahoo(url, needsCrumb) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = needsCrumb ? await getAuth(attempt > 0) : null;
    const r = await fetch(needsCrumb ? ${url}${url.includes('?') ? '&' : '?'}crumb=${encodeURIComponent(a.crumb)} : url, { headers: a ? { ...UA, Cookie: a.cookie } : UA, signal: TIMEOUT() });
    if (r.ok) return r.json();
    if (!(needsCrumb && (r.status === 401 || r.status === 403))) throw new Error(Yahoo ${r.status} for ${url.split('?')[0].split('/').pop()});
  }
  throw new Error('Yahoo auth failed');
}

// Real-time NSE prices via Upstox (your own account). Set UPSTOX_ACCESS_TOKEN (Upstox developer console: Analytics Token, valid 1 year).
// Without it, or if Upstox fails, the app keeps Yahoo's ~15-min delayed data.
const UPSTOX = process.env.UPSTOX_ACCESS_TOKEN?.trim();
const upxNames = {}; // NSE symbol -> company name, filled with the instrument list
const INDEX_KEYS = { '^NSEI': 'NSE_INDEX|Nifty 50', '^NSEBANK': 'NSE_INDEX|Nifty Bank', '^BSESN': 'BSE_INDEX|SENSEX', '^CNXIT': 'NSE_INDEX|Nifty IT',
  'NIFTY_FIN_SERVICE.NS': 'NSE_INDEX|Nifty Fin Service', '^INDIAVIX': 'NSE_INDEX|India VIX' };
const upxNames = {}; // symbol -> company name from the Upstox instruments file
async function upstoxKeys() {
<<<<<<< HEAD
  return cached('upx:keys', 86400000, async () => {
    const r = await fetch('https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz', { signal: TIMEOUT() });
    if (!r.ok) throw new Error(`Upstox instruments ${r.status}`);
    const map = { ...INDEX_KEYS };
    for (const x of JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())))) if (x.segment === 'NSE_EQ' && x.instrument_type === 'EQ') { map[x.trading_symbol + '.NS'] = x.instrument_key; upxNames[x.trading_symbol + '.NS'] = x.name; }
    return map;
  });
=======
  return cached('upx:keys', 86400000, async () => {
    const r = await fetch('https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz', { signal: TIMEOUT() });
    if (!r.ok) throw new Error(Upstox instruments ${r.status});
    const map = { ...INDEX_KEYS };
    for (const x of JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())))) if (x.segment === 'NSE_EQ' && x.instrument_type === 'EQ') { map[x.trading_symbol + '.NS'] = x.instrument_key; upxNames[x.trading_symbol + '.NS'] = x.name; }
    return map;
  });
>>>>>>> 521892d01c08efbdd5273e0c93825c630c12a2cd
}
async function upstox(path) {
  const r = await fetch(https://api.upstox.com${path}, { headers: { Accept: 'application/json', Authorization: Bearer ${UPSTOX} }, signal: TIMEOUT() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.status !== 'success') throw new Error(Upstox ${r.status}: ${j.errors?.[0]?.message || 'request failed'});
  return j.data;
}
// Overlay live Upstox prices on Yahoo quote rows (Yahoo still supplies name, 52-week range, market state).
async function liveQuotes(rows) {
  const keys = await upstoxKeys(), want = rows.map(r => keys[r.symbol]).filter(Boolean);
  if (!want.length) return rows;
  const data = await cached(upx:q:${want.join(',')}, 1000, () => upstox(/v2/market-quote/quotes?instrument_key=${encodeURIComponent(want.join(','))}));
  const byKey = Object.fromEntries(Object.values(data).map(q => [q.instrument_token, q]));
  return rows.map(r => {
    const q = byKey[keys[r.symbol]]; if (!q?.last_price) return r;
    const prev = q.last_price - q.net_change;
    return { ...r, price: q.last_price, change: q.net_change, changePct: prev ? q.net_change / prev * 100 : r.changePct, volume: q.volume || r.volume,
      open: q.ohlc?.open ?? r.open, dayHigh: q.ohlc?.high ?? r.dayHigh, dayLow: q.ohlc?.low ?? r.dayLow, prevClose: prev,
      bid: q.depth?.buy?.[0]?.price || null, ask: q.depth?.sell?.[0]?.price || null,
      time: Math.floor((+q.last_trade_time || Date.parse(q.timestamp)) / 1000) || r.time, delayMin: 0, source: 'Upstox' };
  });
}
// Today's live 1-min candles from Upstox, aggregated to the chart interval (09:15 IST anchor), newest-first in the API.
async function liveBars(symbol, sec) {
  const key = (await upstoxKeys())[symbol]; if (!key) return [];
  const d = await cached(upx:b:${key}, 5000, () => upstox(/v2/historical-candle/intraday/${encodeURIComponent(key)}/1minute));
  const bars = (d.candles || []).map(([t, o, h, l, c, v]) => ({ t: Date.parse(t) / 1000, o, h, l, c, v })).reverse();
  return aggregate(bars, sec, 13500);
}

const RANGE = { '1m': '5d', '5m': '30d', '15m': '60d', '30m': '60d', '60m': '1y', '1d': '5y', '1wk': '10y', '1mo': 'max' };
export async function getBars(symbol, interval = '1d', range) {
  const yInt = { '3m': '1m', '4h': '60m', '1h': '60m' }[interval] || interval;
  const rng = range || RANGE[yInt] || '1y';
  const ttl = /m$/.test(yInt) ? 20000 : 300000;
  const j = await cached(bars:${symbol}:${yInt}:${rng}, ttl, () => yahoo(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${yInt}&range=${rng}`));
  const res = j.chart?.result?.[0]; if (!res) throw new Error(j.chart?.error?.description || No data for ${symbol});
  const q = res.indicators.quote[0];
  let bars = (res.timestamp || []).map((t, i) => ({ t, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] ?? 0 })).filter(b => b.c != null && b.o != null)
    .filter((b, i, a) => i === a.length - 1 || b.t < a[i + 1].t); // keep the latest of duplicate timestamps
  const min = yInt.match(/^(\d+)m$/)?.[1];
  if (UPSTOX && min) {
    const live = await liveBars(symbol, min * 60).catch(e => (console.error('upstox bars:', e.message), []));
    if (live.length) bars = [...bars.filter(b => b.t < live[0].t), ...live]; // replace Yahoo's delayed tail with live bars
  }
  if (interval === '3m') bars = aggregate(bars, 180);
  if (interval === '4h') bars = aggregate(bars, 14400, 33300); // 4h buckets anchored to 09:15 IST
  return { meta: res.meta, bars };
}
function aggregate(bars, sec, offset = 0) {
  const out = [];
  for (const b of bars) {
    const k = Math.floor((b.t - offset) / sec) * sec + offset, p = out[out.length - 1];
    if (p && p.t === k) { p.h = Math.max(p.h, b.h); p.l = Math.min(p.l, b.l); p.c = b.c; p.v += b.v; } else out.push({ ...b, t: k });
  }
  return out;
}

let yahooQuoteDownUntil = 0; // when Yahoo quotes fail and Upstox is set, skip Yahoo for 10 min instead of retrying on every tick
async function getQuotes(symbols) {
<<<<<<< HEAD
  if (symbols.length > 100) return (await Promise.all(Array.from({ length: Math.ceil(symbols.length / 100) }, (_, i) => getQuotes(symbols.slice(i * 100, i * 100 + 100))))).flat();
  let j;
  if (UPSTOX && Date.now() < yahooQuoteDownUntil) return upstoxOnlyQuotes(symbols);
  try { j = await cached(`q:${symbols.join(',')}`, UPSTOX ? 60000 : 8000, () => yahoo(`https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(','))}`, true)); }
  catch (e) {
    if (!UPSTOX) throw e;
    console.error('yahoo quotes failed, using Upstox only:', e.message); yahooQuoteDownUntil = Date.now() + 600000;
    return upstoxOnlyQuotes(symbols);
  }
  const rows = (j.quoteResponse?.result || []).map(q => ({
    symbol: q.symbol, name: q.longName || q.shortName || q.symbol, price: q.regularMarketPrice, change: q.regularMarketChange,
    changePct: q.regularMarketChangePercent, volume: q.regularMarketVolume, dayHigh: q.regularMarketDayHigh, dayLow: q.regularMarketDayLow,
    prevClose: q.regularMarketPreviousClose, time: q.regularMarketTime, marketState: q.marketState, currency: q.currency, exchange: q.fullExchangeName,
    delayMin: q.exchangeDataDelayedBy ?? null, open: q.regularMarketOpen, bid: q.bid || null, ask: q.ask || null, high52: q.fiftyTwoWeekHigh, low52: q.fiftyTwoWeekLow,
  }));
  return UPSTOX ? liveQuotes(rows).catch(e => (console.error('upstox quotes:', e.message), rows)) : rows;
=======
  if (symbols.length > 100) return (await Promise.all(Array.from({ length: Math.ceil(symbols.length / 100) }, (_, i) => getQuotes(symbols.slice(i * 100, i * 100 + 100))))).flat();
  let j;
  if (UPSTOX && Date.now() < yahooQuoteDownUntil) return upstoxOnlyQuotes(symbols);
  try { j = await cached(q:${symbols.join(',')}, UPSTOX ? 60000 : 8000, () => yahoo(https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(symbols.join(','))}, true)); }
  catch (e) {
    if (!UPSTOX) throw e;
    // Yahoo often refuses its cookie/crumb handshake from cloud hosts (Render, etc.). With Upstox configured, serve quotes from Upstox alone
    // and leave Yahoo alone for 10 min instead of retrying it on every 1-s stream tick.
    console.error(yahoo quotes: ${e.message}; using Upstox only for 10 min); yahooQuoteDownUntil = Date.now() + 600000;
    return upstoxOnlyQuotes(symbols);
  }
  const rows = (j.quoteResponse?.result || []).map(q => ({
    symbol: q.symbol, name: q.longName || q.shortName || q.symbol, price: q.regularMarketPrice, change: q.regularMarketChange,
    changePct: q.regularMarketChangePercent, volume: q.regularMarketVolume, dayHigh: q.regularMarketDayHigh, dayLow: q.regularMarketDayLow,
    prevClose: q.regularMarketPreviousClose, time: q.regularMarketTime, marketState: q.marketState, currency: q.currency, exchange: q.fullExchangeName,
    delayMin: q.exchangeDataDelayedBy ?? null, open: q.regularMarketOpen, bid: q.bid || null, ask: q.ask || null, high52: q.fiftyTwoWeekHigh, low52: q.fiftyTwoWeekLow,
  }));
  return UPSTOX ? liveQuotes(rows).catch(e => (console.error('upstox quotes:', e.message), rows)) : rows;
}

let yahooQuoteDownUntil = 0;
// Quote rows built from Upstox alone (no Yahoo): no 52-week range; market state inferred from NSE hours plus a recent trade.
async function upstoxOnlyQuotes(symbols) {
  const keys = await upstoxKeys(), want = symbols.map(s => keys[s]).filter(Boolean);
  const base = symbols.filter(s => keys[s]).map(symbol => ({ symbol, name: upxNames[symbol] || symbol.replace(/\.NS$/, ''), currency: 'INR', exchange: 'NSE',
    marketState: null, delayMin: 0, price: null, change: null, changePct: null, high52: null, low52: null }));
  if (!want.length) return base;
  const rows = await liveQuotes(base), ist = new Date(Date.now() + 19800000), m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const inHours = ist.getUTCDay() > 0 && ist.getUTCDay() < 6 && m >= 555 && m <= 930; // Mon-Fri 09:15-15:30 IST
  return rows.map(r => ({ ...r, marketState: inHours && r.time && Date.now() / 1000 - r.time < 300 ? 'REGULAR' : 'CLOSED' }));
>>>>>>> 521892d01c08efbdd5273e0c93825c630c12a2cd
}

// Quotes from Upstox alone (no 52-week range or market state): used when Yahoo's quote API refuses this server.
async function upstoxOnlyQuotes(symbols) {
  await upstoxKeys();
  const rows = await liveQuotes(symbols.map(s => ({ symbol: s, name: INDICES[s] || upxNames[s] || s, currency: 'INR', exchange: 'NSE', changePct: 0 })));
  return rows.filter(r => r.source === 'Upstox');
}

async function getFundamentals(symbol) {
  const j = await cached(f:${symbol}, 3600000, () => yahoo(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=financialData,defaultKeyStatistics,summaryDetail,price,assetProfile`, true));
  const r = j.quoteSummary?.result?.[0]; if (!r) throw new Error(No fundamentals for ${symbol});
  const v = (o, k) => o?.[k]?.raw ?? null, fd = r.financialData, ks = r.defaultKeyStatistics, sd = r.summaryDetail;
  return {
    name: r.price?.longName, sector: r.assetProfile?.sector, industry: r.assetProfile?.industry, summary: r.assetProfile?.longBusinessSummary,
    marketCap: v(r.price, 'marketCap'), pe: v(sd, 'trailingPE'), forwardPe: v(sd, 'forwardPE'), pb: v(ks, 'priceToBook'), eps: v(ks, 'trailingEps'),
    roe: v(fd, 'returnOnEquity'), roa: v(fd, 'returnOnAssets'), debtToEquity: v(fd, 'debtToEquity'), revenueGrowth: v(fd, 'revenueGrowth'),
    earningsGrowth: v(fd, 'earningsGrowth'), profitMargin: v(fd, 'profitMargins'), currentRatio: v(fd, 'currentRatio'), totalRevenue: v(fd, 'totalRevenue'),
    netIncome: v(ks, 'netIncomeToCommon'), dividendYield: v(sd, 'dividendYield'), freeCashflow: v(fd, 'freeCashflow'), beta: v(sd, 'beta'),
    roce: null, // not provided by this data source
  };
}

const MODE_BARS = { intraday: ['5m', '1mo'], swing: ['1d', '2y'], long: ['1d', '5y'] };
export async function getAnalysis(symbol, mode) {
  const [int, rng] = MODE_BARS[mode] || MODE_BARS.swing;
  let { meta, bars } = await getBars(symbol, int, rng);
  if (mode === 'intraday' && bars.at(-1)?.t + 300 > Date.now() / 1000) bars = bars.slice(0, -1); // signal on completed 5-min bars only
  const fund = mode === 'long' ? await getFundamentals(symbol).catch(() => null) : null;
  const a = analyze(bars, mode, fund);
  if (a.error) return { symbol, ...a };
  return { symbol, name: meta.longName || meta.shortName || symbol, generatedAt: Date.now(), dataTime: meta.regularMarketTime, timeframe: ${int} bars, ${rng}, ...a, ...(mode === 'intraday' ? { windows: entryWindows(bars.slice(-375)) } : {}), ...(fund ? { fundamentals: fund } : {}) };
}

async function pool(items, n, fn) {
  const out = []; let k = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (k < items.length) { const i = k++; out[i] = await fn(items[i]).catch(e => ({ symbol: items[i], error: e.message })); } }));
  return out;
}

async function explain(sig) {
  // Optional: needs ANTHROPIC_API_KEY or an ant auth login profile. The SDK is loaded lazily so the app runs without it.
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const facts = { symbol: sig.symbol, mode: sig.mode, signal: sig.signal, score: ${sig.score}/${sig.maxScore}, price: sig.price, entryZone: sig.entryZone, stop: sig.stop, stopMethod: sig.stopMethod, targets: sig.targets, checks: sig.checks, note: sig.note, supports: sig.supports, resistances: sig.resistances };
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5', max_tokens: 2000, output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    system: 'You explain rule-based technical signals to retail traders in plain English. Use only the facts given; never add price predictions or guarantees. 4-6 short sentences, then one sentence on what would invalidate the setup. End with: "Informational only, not investment advice."',
    messages: [{ role: 'user', content: JSON.stringify(facts) }],
  });
  if (res.stop_reason === 'refusal') return 'The AI declined to explain this signal.';
  return res.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

// Google News RSS search (free, personal-use feed): last 30 days for the company name without legal suffixes.
async function googleNews(name) {
  const term = name.replace(/\.(NS|BO)$/, '').replace(/^the\s+/i, '').replace(/\b(limited|ltd\.?|company|co\.?|corporation|corp\.?|inc\.?)(?=\s|$)/gi, '').replace(/\s+/g, ' ').trim();
  return cached(gn:${term}, 600000, async () => {
    const r = await fetch(https://news.google.com/rss/search?q=${encodeURIComponent(`"${term}" when:30d)}&hl=en-IN&gl=IN&ceid=IN:en`, { headers: UA, signal: TIMEOUT() });
    if (!r.ok) throw new Error(News feed ${r.status});
    const dec = (x = '') => x.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const tag = (s, t) => dec(s.match(new RegExp(<${t}[^>]*>([\\s\\S]*?)</${t}>))?.[1]);
    return [...(await r.text()).matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 12).map(([, it]) => {
      const publisher = tag(it, 'source'), title = tag(it, 'title');
      return { title: publisher && title.includes(' - ') ? title.slice(0, title.lastIndexOf(' - ')) : title, link: tag(it, 'link'), publisher, time: Date.parse(tag(it, 'pubDate')) / 1000 || null };
    });
  });
}

const routes = {
  async '/api/chart'(q) { return getBars(q.symbol, q.interval, q.range); },
  async '/api/quotes'(q) { return getQuotes(q.symbols.split(',').filter(Boolean).slice(0, 100)); },
  async '/api/search'(q) {
    const j = await yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q.q)}&quotesCount=10&newsCount=0`);
    return (j.quotes || []).filter(x => x.symbol && ['EQUITY', 'ETF', 'INDEX'].includes(x.quoteType)).map(x => ({ symbol: x.symbol, name: x.longname || x.shortname, exchange: x.exchDisp, type: x.typeDisp }));
  },
  async '/api/fundamentals'(q) { return getFundamentals(q.symbol); },
  async '/api/news'(q) {
    const j = await cached(n:${q.q}, 600000, () => yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q.q)}&quotesCount=0&newsCount=8`));
    if (j.news?.length) return j.news.map(n => ({ title: n.title, link: n.link, publisher: n.publisher, time: n.providerPublishTime }));
    return googleNews(q.q); // Yahoo has no news for most NSE names
  },
  async '/api/analyze'(q) { return getAnalysis(q.symbol, q.mode || 'swing'); },
  async '/api/scan'(q) {
    const mode = q.mode || 'swing', index = q.index || 'nifty50', list = await getIndexList(index);
    return cached(scan:${mode}:${index}, mode === 'intraday' ? (list.length > 60 ? 180000 : 120000) : 600000, async () => {
      const rows = await pool(list.map(x => x.symbol), 8, s => getAnalysis(s, mode));
      return { mode, generatedAt: Date.now(), universe: INDEX_NAME[index], rows: rows.sort((a, b) => (b.score ?? -99) - (a.score ?? -99)) };
    });
  },
  async '/api/delivery'(q) { const d = await getDelivery(); return { date: d.date, ...(d.map[q.symbol] || {}) }; },
  // Index constituents with live quote, bid/ask, day range, EOD delivery % and 1-week momentum (daily bars).
  async '/api/list'(q) {
    const index = q.index || 'nifty200', list = await getIndexList(index), syms = list.map(x => x.symbol);
    const [quotes, deliv, mom] = await Promise.all([getQuotes(syms), getDelivery().catch(() => null),
      cached(mom:${index}, 600000, async () => Object.fromEntries((await pool(syms, 8, async s => [s, weekMomentum((await getBars(s, ...MODE_BARS.swing)).bars)])).filter(Array.isArray)))]);
    const qm = Object.fromEntries(quotes.map(x => [x.symbol, x]));
    return { index: INDEX_NAME[index], generatedAt: Date.now(), deliveryDate: deliv?.date ?? null,
      rows: list.map(x => ({ ...x, ...qm[x.symbol], name: x.name || qm[x.symbol]?.name, industry: x.industry ?? null, ...(deliv?.map[x.symbol] || {}), momentum: mom[x.symbol] ?? null })) };
  },
  async '/api/overview'(q) {
    const index = q.index || 'nifty50', list = await getIndexList(index);
    const [idx, stocks] = await Promise.all([getQuotes(Object.keys(INDICES)), getQuotes(list.map(x => x.symbol))]);
    const ok = stocks.filter(s => s.changePct != null), by = (f) => [...ok].sort(f).slice(0, 8);
    const adv = ok.filter(s => s.changePct > 0).length, dec = ok.filter(s => s.changePct < 0).length;
    return { universe: INDEX_NAME[index],
      indices: idx.map(i => ({ ...i, name: INDICES[i.symbol] })), marketState: idx[0]?.marketState, time: idx[0]?.time,
      gainers: by((a, b) => b.changePct - a.changePct), losers: by((a, b) => a.changePct - b.changePct),
      active: by((a, b) => b.volume * b.price - a.volume * a.price),
      breadth: { advances: adv, declines: dec, unchanged: ok.length - adv - dec, sentiment: adv > dec * 1.5 ? 'Bullish' : dec > adv * 1.5 ? 'Bearish' : 'Neutral' },
    };
  },
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), q = Object.fromEntries(url.searchParams);
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body)); };
  try {
    if (url.pathname === '/api/stream') { // Server-Sent Events: quote snapshot every 1 s with Upstox, else 10 s
      const symbols = (q.symbols || '').split(',').filter(Boolean).slice(0, 100);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const tick = async () => { try { if (symbols.length) res.write(data: ${JSON.stringify(await getQuotes(symbols))}\n\n); } catch (e) { res.write(event: error\ndata: ${JSON.stringify(e.message)}\n\n); } };
      tick(); const t = setInterval(tick, UPSTOX ? 1000 : 10000); res.on('close', () => clearInterval(t)); return;
    }
    if (url.pathname === '/api/explain' && req.method === 'POST') {
      let body = ''; for await (const c of req) { body += c; if (body.length > 100000) return send(413, { error: 'Too large' }); }
      return send(200, { text: await explain(JSON.parse(body)) });
    }
    const route = routes[url.pathname];
    if (route) {
      if (q.index && !INDEX_FILES[q.index]) return send(400, { error: 'Invalid index' });
      for (const k of ['symbol', 'symbols', 'q']) if (k in q && !/^[\w.^&,=\- '()]{1,600}$/.test(q[k])) return send(400, { error: Invalid ${k} });
      if ((url.pathname === '/api/chart' || url.pathname === '/api/analyze' || url.pathname === '/api/fundamentals') && !q.symbol) return send(400, { error: 'symbol required' });
      return send(200, await route(q));
    }
    const file = normalize(join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(PUBLIC)) return send(403, 'Forbidden', 'text/plain');
    send(200, await readFile(file), MIME[extname(file)] || 'application/octet-stream');
  } catch (e) {
    if (res.headersSent) return res.destroy();
    send(e.code === 'ENOENT' ? 404 : 502, { error: e.code === 'ENOENT' ? 'Not found' : e.message });
  }
});
// Outlive the browser's idle keep-alive reuse so it never sends on a socket we are closing (that surfaces as "Failed to fetch").
server.keepAliveTimeout = 65000; server.headersTimeout = 66000;
server.listen(PORT, () => console.log(Trading terminal on http://localhost:${PORT} · prices: ${UPSTOX ? 'Upstox real-time' : 'Yahoo (~15 min delayed); set UPSTOX_ACCESS_TOKEN for live'}));
process.on('unhandledRejection', (e) => console.error('unhandled:', e)); // log, keep serving
process.on('uncaughtException', (e) => console.error('uncaught:', e));
