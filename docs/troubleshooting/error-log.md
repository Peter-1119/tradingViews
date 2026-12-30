**English** | [繁體中文](error-log.zh-TW.md)

# The error log

When something goes wrong, TapeCard writes it to a log file and prints it in the terminal (when started with `npm start`). Attach the file when reporting a problem.

## Where it is

`%APPDATA%\stock-card\logs\tapecard.log`

Paste the path into File Explorer's address bar to open it. Past 2 MB the file is renamed to `tapecard.1.log` and a new one started, so it takes about 4 MB at most.

## What is never in it

**No API key, secret key, private key or request signature is ever written.** Trading errors keep only the path of the request (`/fapi/v1/openOrders`, say), never the signed query. And everything is filtered again on its way in, taking out:

- signed queries (`signature=…`), the whole query with it
- the `X-MBX-APIKEY` header
- the value of any field named like a credential (`apiKey`, `secret`, `privateKey`, `password`, `token` and so on)
- PEM key blocks
- any unbroken run of 40 or more letters and digits (Binance API keys and secrets are 64)

## A line

```
2026-12-30T01:37:34.294Z WARN  [feed] getOpenInterestHist: Binance request timed out (no answer in 15 s): /futures/data/openInterestHist
```

Time (UTC), level, area, message. The same message again within a minute is counted rather than written, and the next line says how many there were, so five minutes of Binance being unreachable is a few lines, not thousands.

| Area | What |
| --- | --- |
| `feed` | Chart data: candles, OI, long/short, liquidations, Coinbase, OKX, Bybit |
| `trading` | Trading: the connection, positions, orders, TP/SL, and the errors and warnings shown on the card |
| `paper` | The paper account |
| `renderer` | Errors in a window that nothing handled, and errors in the code itself (TypeError and the like) |
| `main` | Errors in the main process that nothing handled |

## Kinds of failure

| Kind | Meaning | Level |
| --- | --- | --- |
| Timeout | No answer in time (15 s for chart data, 10 s for trading) | WARN |
| No connection | Unreachable (DNS, connection reset, offline), with the reason code, e.g. `ECONNRESET` | WARN |
| Server error | The exchange answered 5xx | WARN |
| Too many requests (429) | The exchange asks to slow down | WARN |
| IP blocked (418) | Blocked for a while for too many requests | ERROR |
| Refused | The exchange turned the request down (an unlisted symbol, say), with its error code | WARN |
| Unreadable | The answer was not the data expected | WARN |
| Anything else | None of the above: usually a bug, written with its full stack | ERROR |

Timeouts and lost connections are nearly always the network or the exchange, not the app. **An ERROR with a stack is the thing to fix**: send that part to the developer.

## Also in the terminal

Lines such as `handshake failed … net_error -101` come from Chromium's network layer itself. The app cannot catch them and they are not in the log file. They mean an encrypted connection was cut while being set up, and usually go with timeouts or lost connections at the same moment.
