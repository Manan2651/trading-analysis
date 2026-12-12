# AI Trading Terminal

Stock analysis and signal platform for NSE/BSE (any Yahoo Finance symbol works: `RELIANCE.NS`, `500325.BO`, `AAPL`).

```
npm start          # http://localhost:3000  (Node 20+, no install needed)
npm test           # engine self-check
```

Optional AI explanations: `npm install` (pulls `@anthropic-ai/sdk`), then `ant auth login` or set `ANTHROPIC_API_KEY` before `npm start`.

## How it works
- `server.js`: proxies Yahoo Finance (quotes, OHLCV, fundamentals, news, search), caches briefly, streams quotes over Server-Sent Events every 10 s, runs the scanner over the NIFTY 50.
- `public/engine.js`: indicator library, the rule-based signal engine, and the backtester. Shared by server and browser.
- `public/app.js`: the single-page UI. Watchlists, alerts, scripts and chart layouts live in the browser's localStorage.

## Signal rules
Each rule scores +1 / 0 / −1: EMA20/EMA50 trend, 200-SMA (swing/long), RSI(14) band, MACD histogram direction, Supertrend(10,3), volume ≥1.5× 20-bar average, VWAP (intraday), plus ROE, D/E, revenue/earnings growth and P/E (long-term).
Sum ≥4 with ADX ≥20 → STRONG BUY, ≥2 → BUY, ≤−2 → SELL, ≤−4 with ADX ≥20 → STRONG SELL, else HOLD.
Stop = 0.25×ATR beyond the nearest swing pivot if one is close, otherwise 1.5×ATR (3×ATR long-term). Targets = 1.5R / 2.5R / 4R.
Intraday uses completed 5-min bars; swing and long-term use daily bars (today's bar is still forming during market hours).

## Data caveats
Yahoo Finance endpoints are unofficial and NSE quotes are usually delayed ~15 min. Every quote shows its own timestamp and delay. For real-time NSE prices, set `UPSTOX_ACCESS_TOKEN` (Upstox developer console → Analytics Token) before `npm start`. Quotes, bid/ask and today's intraday bars then come from Upstox: the stream updates every 1 s and quotes show "live". If Upstox fails, the app falls back to Yahoo. If Yahoo's quote API refuses the server (common on cloud hosts such as Render), quotes come from Upstox alone, without the 52-week range; charts and fundamentals still need Yahoo.

Informational analysis only, not investment advice.

## Additional data sources
- **NIFTY 50 / NIFTY 200 constituents**: NSE public CSVs (`nsearchives.nseindia.com/content/indices/`), refreshed daily. NIFTY 50 falls back to the built-in list.
- **Delivery %**: NSE end-of-day bhavcopy (`sec_bhavdata_full_DDMMYYYY.csv`), so it is for the last completed session, not live.
- **Bid / ask**: Yahoo's top-of-book price, delayed like the other quotes. Sizes and full market depth are not available from free sources.
- **News**: Yahoo search news; if empty (common for NSE names), Google News RSS search for the last 30 days (a personal-use feed).
