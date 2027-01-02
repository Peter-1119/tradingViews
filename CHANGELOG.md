**English** | [繁體中文](CHANGELOG.zh-TW.md)

# Changelog

What changed, newest first, grouped by when it landed. The app has not been versioned beyond 1.0.0 yet, so entries are dated; the commit history has the details.

## Unreleased

- **Dropdown lists, colour pickers and tooltips are no longer hidden behind cards**: all three were separate Windows popups that opened *behind* an always-on-top card, so the nested opens' width list could not be clicked, the colour picker showed half, and hovering a button showed no tooltip. They are now drawn inside the window, opening upwards or scrolling when near an edge. Colours are picked from swatches or typed as a hex code (`#ff8a00`). Applies to cards, the board, the replay, the journal and the guide.
- **An error log**: errors and warnings go to `%APPDATA%\stock-card\logs\tapecard.log` and the terminal, by kind: timeout, no connection, server error, too many requests, IP blocked, refused by the exchange, unreadable answer. Errors nothing handled and errors in the code itself (TypeError and the like) come with their stack. The same message within a minute is written once, with a count, so an outage does not flood it. **No API key, secret, private key or request signature is ever written**: trading errors keep only the path, and everything is filtered again on its way in. See [The error log](docs/troubleshooting/error-log.md).
- **Timeouts say so**: "signal is aborted without reason" is now "Binance request timed out (no answer in 15 s): /fapi/v1/klines", and a lost connection gives its reason code (`ECONNRESET`, say). The terminal no longer prints Electron's "Error occurred in handler" and a stack for every failed request.

- **A limit order's stop now goes on Binance with the order**: it used to be sent only once TapeCard saw the fill, so a fill with the app closed or the computer asleep had no stop, and a fast drop left a second or two without one. With no position open, the stop is now sent along with the limit order (reduce-only for the order's quantity, becoming a close-position stop once it fills) and works with TapeCard closed; the chart labels it "Stop · on Binance". The take profit still goes on at the fill. Cancelling the order cancels its stop.
- **A choice of trigger and price protection for TP/SL** (Settings → Trading): the default is now the **last price**, as in the Binance app; it was the mark price, so a wick through a stop might not set it off. Price protection is off by default. Applies to TP/SL placed from then on.
- **A stop that cannot be placed is now an alarm**: price already past it after the fill, say. The card and a desktop notification say "stop not placed"; it used to be one line of error. Nothing is closed for you.
- Paper account: like Binance, a close-position conditional order is refused with no position open, and reduce-only ones are supported. A limit fill and a stop reached in the same moment are taken in that order, so the stop no longer expires first and leaves the position without one.

- **Colours and widths for the nested opens**: each of 1H, 4H and daily, down to 0.5 px, shared by every card and the bar replay. The stacking is fixed too: the 1H lines had been drawn over the 4H and daily ones; the longer periods are now on top.
- A **30m** interval: on the cards, in the interval menu, the wheel and Alt+Left / Alt+Right; and in the bar replay, on key `3`, with 1h, 4h and 1d moving to `4`–`6`.
- **A date and time of your choosing in the bar replay**: pick the symbol and the moment, and the charts stop there and play on; its trades are not counted in the results.
- The bar replay's two charts are now one above the other, each with the full width of time; market or limit is remembered from the last order; and the size can be given in coins.
- **Nested opens**, on the cards and in the bar replay: each 1H open drawn to the close of its 4H candle, each 4H open to the day's, each daily open to the week's, a colour per level, for the opens still in play inside the larger candle. A right-click picks whether the lines still in play run to that close or only up to the candle now forming, growing with time so they stay clear of drawings ahead of the price. Switching symbol now redraws them at the new symbol's prices; they had stayed at the old one's.
- **Higher-interval candles in the bar replay**: 1H, 4H or 1D laid over shorter charts as on the cards, the one still forming growing as the replay plays.
- **A journal for the bar replay**: each question's drawings (on which interval, on which candle's high or low), whether price held or broke each one afterwards, the trades with why they were taken (#tags too), and how long it took, saved as JSON Lines when moving on, for analysis in a program. Results has a button to the folder.
- **Ctrl+Z for orders in the bar replay**: dragging a stop or target, the amount and parts, placing and closing half all step back, until the next candle goes by. Also fixed: after typing in the order column, Ctrl+Z and the other keys did nothing while drawing.
- **Opens and Fibonacci in the bar replay**: the prices the day, week and month opened at, up to 7 days, 4 weeks and 3 months back and by the clock you choose, as on the cards; and a Fibonacci tool (F) that also shows levels past the swing, for new highs.
- **Dates and all of the history in the bar replay**: the date is shown, with a button to hide it, and scrolling back loads older candles down to the symbol's first day.
- **A date range for the bar replay**: draw questions only from a year, or from days picked on a calendar.
- **Capital and position size in the bar replay**: enter what the whole position is worth in U, and see what the stop would lose.
- **Scaling out in the bar replay**: TP1, TP2 and TP3 with their own prices and shares, and optionally the stop to break-even after TP1. Results compare scaling out with leaving whole at each target; trades not played far enough to tell are counted apart rather than dropped in silence.
- **Drawing in the bar replay**: levels (H), trend lines (T) and boxes (R), shown on both charts; drag to adjust, right-click for colours, Ctrl to snap to candles (the stop and target lines too), Shift to keep level or upright, Shift-drag to measure, Ctrl+Z to undo. They follow to the real prices on reveal and are cleared with the question.
- **Trading in the bar replay**: market and limit orders with a stop and a target dragged on the chart; close half, stop to break-even, or close early. No adding and no widening a stop. Results are kept in R, by session, and compare closing early with the original plan. The replay now also opens with F2 or from a card's left toolbar; before, the tray menu was the only way in.
- **Bar replay**: a window that draws a random stretch of history and plays it one candle at a time (tray icon → Bar replay…). Binance perpetual 5m bars since listing, downloaded once per symbol into the bar cache; 15m to 1d are built from them as it plays, so a forming 4h candle looks as it did then. The symbol, the date and the price level are hidden until revealed, while the hour, the weekday and the Asian, London and US opens are shown; questions can start before one of those opens, and each has a code to play it again. The bar cache now reads only the chunks a request can touch.
- Resetting the view (Alt+R or the reset button) now restores autoscale in every sub-pane. It only covered the candles and the volume, so an OI, RSI, MACD, long/short or Coinbase pane stretched by its axis stayed that way, and after a switch of symbol its line could sit outside the pane with no way back. The reset button now also appears when only a sub-pane has been stretched.
- **Opens picked one by one**: right-click **Opens** in the levels panel (or click its ⋯) to choose any of the daily opens of the last 7 days, the weekly opens of the last 4 weeks and the monthly opens of the last 3 months, as chips that stay open while you pick; a plain click now just switches the layer on and off and keeps the choice. The boundaries (UTC 08:00 Taipei, New York, NYSE, London, LSE) are the same. Older opens are labelled "Open 3 days ago" and drawn dash-dotted like yesterday's. Cards set to current / previous / both keep exactly those lines. The settings panel's period chips now apply to the highs and lows only. Rail menus taller than the chart scroll instead of running off the card.
- Switching interval no longer leaves a stray candle of the old interval at the end of the chart. A bar of the old interval still on its way from the hub landed after the new history as one more candle, and since every live update after it was older, the chart stopped moving until the next reload. Bars now say which symbol and interval they belong to, and the card drops the rest.
- **Delete many drawings, and carry them between computers**: a box-delete tool on the rail (drag a box; everything it touches goes, one Ctrl+Z puts it back), and a Manage drawings menu with delete-all for the symbol, export to a JSON file (one symbol or all), and load from a file, merging with what is drawn or replacing it. A replace asks first and backs up what it deletes. The file format is in the drawing guide.
- **Interval switch in the title bar**: the interval chip beside the symbol is now a button. A click opens the six intervals in a row right under it, one more click picks one; the wheel over the chip steps one interval, and Alt+Left / Alt+Right do the same from anywhere on the card. The settings panel still has its interval row.
- The checklist no longer asks Coinbase for pairs it does not list. It guessed the pair from the Binance symbol, so a tokenised stock such as SNDKB (Binance spot for SNDK) asked for SNDKB-USD and got a 404 each time a card switched symbol. It now checks Coinbase's product list first, as the Coinbase pane already did.
- **Depth and liquidations on one scale**: a panel giving the order book and the liquidations a word each, and the figures on hover. Depth is the orders within 1% in minutes of the coin's usual taker flow, which compare across coins where dollars do not ($20K to $60M within 1% on the same day); under 2.5 minutes is called thin, and under $100K small. Liquidations are ranked against the coin's own recorded five-minute sums, and after a large wave it says whether the forced orders are still running or have faded. Off by default, in the positioning group.
- **Liquidation-level alerts**: a notification when price breaks through the estimated liquidation pools. The breaks of one move are one event: the first is sent at once, a summary when the move pauses, and another at once when price goes an hourly ATR further or breaks the side's largest pool. Turned on per card from the liquidations menu. A week's replay gave about two a day on BTC and ETH.
- **Checklist reads checked against two years of data**: a volume burst at a liquidation pool, or with open interest falling, is now measured against the usual volume for that five minutes of the day, not the last 24 hours' median, which flagged the US open 2.3 times too often. A rise bought only on the perpetual is shown but no longer counted as bearish: it gave back no more often than any other rise. The crowd row is described as a week's background, which is where it held up.
- **Fib ratios to choose, extensions included**: right-click the Fib button to switch ratios on and off: retracements between 0 and 1 (0.236 to 0.886, with 0.65 and 0.705 added), and extensions past either end of the swing (−0.272 to −2.618 past its end, 1.272 to 2.618 past its start). Per card; the default is the old set.
- **Liquidation levels in detail**: the estimate marks every major pool, up to eight a side within ±12%, nearest first, with size, price and distance; those off screen are listed at the edge in price order. The old single name a side is still in the menu. The Coinglass-like model now uses leverage tiers fitted to Coinglass's table: against two new tables of it the $500 groups out to ±11% correlate 0.96, up from 0.44, and the totals match.
- **Toolbar grouped**: the drawing tools stay one click away; the twenty-odd display layers moved into four groups, each a rail button opening a panel of the layers by name: levels and structure, indicators, volume and order flow, positioning and derivatives. A group lights up while any of its layers is on.
- **Bollinger Bands**: over the candles, the simple average of the closes and bands a number of standard deviations either side, computed as TradingView does (population deviation). Length 10 / 20 / 50 and width 1.5 / 2 / 2.5 / 3, default 20 and 2; updated tick by tick.
- **Checklist**: a panel counting how many of ten conditions are bullish and bearish on five-minute bars (liquidation-pool reaction, opening or closing, spot following, Coinbase premium, the crowd, top traders, flushes, funding, session, trend), each row with its rule. The rows are counted per horizon, short (15 minutes to an hour), mid (4 hours to a day) and long (30 days), not added together, since each span is set by different traders. Not a signal; a list to check before acting.
- **Liquidations, Coinglass-like model**: the estimated levels can now be built the way Coinglass's "Model 2, 7d" heatmap is, from Binance, Bybit and OKX over seven days with nothing taken off when open interest falls. Against a table of that heatmap for BTC it matched with a correlation of 0.90; the conservative model, still the default, came to 0.44. Chosen in the liquidations menu.
- Closing a card from the taskbar no longer takes it off screen. An alert's flash gives the card a taskbar button for a while, and "Close window" on it (or Alt+F4) closed the card's window although the card was still saved, so it came back at the next launch. It now just dismisses the alert; cards still close from their own ×.
- Up to 1,000 drawings of each kind per symbol, up from 60. Past 60, a new line was dropped without a word and seemed not to draw.
- **Coinbase premium**: a pane with Coinbase's dollar price over Binance spot (corrected for USDT's drift from the dollar) and Coinbase's own CVD from its trades, recorded for every symbol on screen and three hours fetched back at startup. The app now resolves hosts with encrypted DNS (Cloudflare, Google), for networks that block Coinbase at the DNS step; the tray menu turns it off.
- Documentation reorganised: a short README, a user guide and design notes under `docs/`, every page in English and Traditional Chinese, CONTRIBUTING and this changelog.
- `npm run shots` remakes every documentation screenshot from a throwaway profile on the paper account.
- **Liquidations**: liquidations on Binance, Bybit and OKX marked on the bars that had the coin's largest (▼ longs forced out, ▲ shorts), recorded for every perpetual on screen; and on the right, an estimate of where the leverage opened in the last 30 days would be liquidated, with the nearest big pool each side named.
- **Long / short pane in context**: the share long instead of the raw ratio by default, the crowd's 7-day baseline and band, and bars for how much more (amber) or less (blue) long the crowd is than the 24h price change explains. The raw ratio stays as a unit in the menu.

## 2026-11-06

- **Long / short ratio pane**: the crowd's account ratio and the top traders' position ratio, on one linear scale with a line at 1.0. Perpetuals only.

## 2026-11-05

- **Stock and commodity perpetuals**: Binance's TradFi perpetuals (US stocks, ETFs, HK and Korean stocks, gold, oil, FX) appear in the perp search with a tag, and can be charted and traded. The order ticket says when the US market is closed and names the asset as TradFi on the confirm button.
- Stock perpetuals pair with their tokenized stock on spot (`SNDKUSDT` ↔ `SNDKBUSDT`).

## 2026-11-02 – 11-03

- **CVD pane**: taker buys minus taker sells, summed from the first bar or from each UTC midnight.
- **Order walls**: big resting orders drawn at their price from when they appeared, on one market's book or both, and marked when pulled before price got there.

## 2026-10-29 – 10-31

- **Big orders and the position read**: the top 0.5–0.01% of a coin's own taker orders as bubbles, and bars tagged as longs or shorts opening or closing from ΔOI and the taker side.
- **RSI and MACD panes**, computed as recursive filters and matching TradingView's.
- **Mini chart and ticker**: `Alt+M` / `Alt+T` shrink a card out of the way.
- **Split orders**: a limit order sent as up to ten equal orders at one price, to drag apart.
- **Fill notifications** when a resting order fills or a TP / SL triggers, even with no card on that symbol.
- A card can still be moved when Windows loses its title-bar drag region.

## 2026-10-25 – 10-28

- **English interface**, on by default, with Chinese one setting away.
- Watchlist of ten on `Alt+1` … `Alt+0`, reordered by dragging.
- **Volume alerts**: the same bell, clicked on the volume bars.
- Colours for levels, trend lines and rectangles; a switch to hide drawings without deleting them.
- The order ticket can size orders in coins as well as USDT.
- Higher-timeframe overlay in 1h, 4h, 1d or 1w, fifty candles of it.
- A clock to the second in the title bar; weekdays on the time axis.
- Volume drawn overlaid by default, in taker split or candle colours; zoom out to a tenth of a pixel a bar.
- Bars a quiet stream skipped are filled in, and a silent socket is replaced.
- **Shortcuts & tips window** (`F1`).
- Renamed to **TapeCard**, keeping its data folder.

## 2026-10-14 – 10-20

- **Paper trading**: a local account with your own balance, real fees, funding, slippage and liquidation, a journal and CSV export, replaying the time the app was closed.
- **Trend lines**; `Shift` straightens them; `Esc` returns to the cursor.
- Position reversal split into a two-press market button and a limit button, falling back to close-then-open when the margin can't take one order.
- Volume split into taker buys and sells, with thin volume marked.
- **Footprint chart**: taker sells and buys at each price inside each candle.
- Funding and the long / short ratios in the order ticket.
- Cached open-interest history re-checked against the exchange's corrections.

## 2026-10-08 – 10-13

- **Trading Binance USDⓈ-M perpetuals from the card**: order ticket, positions, TP / SL, testnet by default.
- Self-generated Ed25519 / RSA keys; leverage per symbol on the Binance account.
- Drag orders and TP / SL to reprice, restoring a stop that fails to move; reduce-only orders.
- Position bar docked under the chart; one-press reversal; a default order amount.
- **Price alerts** that fire with the cards hidden; the live price always shown; one-press view reset.
- **Fixed range volume profiles**; finer, two-tone rows for every profile.
- Previous day's, week's and month's opens.

## 2026-09-26 – 10-05

- **Open interest** shown and recorded on perpetual cards.
- Volume and OI panes toggled from the toolbar.
- **Range alerts**: where the price sits in its 4H / 24H / 72H volume distribution, per watchlist symbol, with a master switch and per-symbol switches.
- Highest and lowest price on screen tagged.
- **Opens and highs / lows** of the day, week and month, anchored to UTC, New York, London, or the NYSE or LSE open.
- `--trace-windows` to diagnose a card that vanishes; a pinned card comes back on top when clicked.

## 2026-09-23 – 09-25

- TradingView-style crosshair: free by default, `Ctrl` snaps to OHLC.
- Horizontal levels, Shift-drag measure, Fibonacci retracements, rectangles, `Ctrl+Z` undo, and a toolbar to hold them.
- Chart times in a chosen time zone.
- **Session volume profile**: per 4H session, visible range or today.
- **Bar cache on disk**, chunked by month or year, with history backfilled as you scroll.
- Higher-timeframe overlay drawn inside the chart.
- Price axis scaling, free panning and a reset button.
- **Watchlist** in the title bar.
- **Spot and USDⓈ-M perpetual** on one card, one click apart.
- Cards minimized from outside come back; always-on-top restored when Windows strips it.

## 2026-08-24 – 08-31

- **First version (StockCard)**: transparent, frameless, always-on-top desktop chart cards for Binance spot, in Float and Board modes, with one WebSocket for every card.
- Trades streamed for 100ms price updates, and a status dot when the feed drops.
- Fixes for a card vanishing, a crash on exit and lost always-on-top.
