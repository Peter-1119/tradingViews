**English** | [繁體中文](analytics.zh-TW.md)

# Analytics

How the numbers on the chart are computed, and why that way: volume profiles, range alerts, thin volume, RSI and MACD, Bollinger Bands, CVD, big orders and the position read, order walls, and liquidations. How to use each is in the [guide](../README.md#user-guide); the footprint has [its own page](footprint.md).

## Volume profiles

Built the way TradingView builds its own: load the session's **1m bars** and spread each bar's volume evenly over the price rows it touched. TradingView's own documentation calls this an estimate, not tick-accurate. A day of 1m bars costs **2 requests**; BTCUSDT's aggTrades for a day are about 820,000 trades and 819 requests, and the accuracy gained isn't worth that. Crypto has no sessions, so "session" means the exchange's day, 00:00 UTC on Binance.

- All three modes are drawn by the chart itself (a series primitive), in the same frame as the candles, so resizing a card doesn't lag. The per-4H mode is built from 5m bars: closed blocks are computed once and cached, the block in progress every minute.
- **Rows follow the screen.** Rows = the profile's height on screen ÷ the Detail setting, so zooming in on the price axis gives more rows rather than coarser ones.
- **The fixed range profile picks the finest bars that keep the range near 3,000** (1m up to two days, 5m around ten days, 15m a month): the finer the bars, the fewer rows each bar's volume is spread over and the closer to what traded. Closed ranges go through the bar cache; a "to now" range fetches only its last stretch each minute. Buys and sells split by candle direction, like TradingView's up / down volume, rather than by the cache's taker-buy volume.

## Range alerts

The percentage is the share of the period's volume that traded below the current price, **counted straight from the volume profile with no distribution fitted**. That was chosen after measuring. On 30 days of 1m bars for the BTC and ETH perps:

- Assuming a normal distribution from VWAP and standard deviation was off from the real cumulative share by 4 percentage points on average and about 10 in the worst tenth (a real 70% reported as 80%).
- Real 24H and 72H profiles are mostly not unimodal: choosing 1–3 Gaussians by BIC mostly picks 3.

Counting needs no shape, so it can't get the shape wrong. The same data gave the alert frequencies the defaults are built on, and the finding that it is not an entry signal (after price was above 90%, a decline over the next 4 hours was 44–57% likely, inconsistent across coins and windows). Touches are checked on live quotes rather than closes, which in testing missed 15–30% of them; hysteresis re-arms a level only after price returns past 50%.

## Thin volume

Volume has a long tail (a spike can be 10 to 50 times an ordinary bar), so "under half the average" is pulled around by every spike. A percentile rank only counts places and the tail can't move it (`renderer/volume-stats.js`).

- The distribution is a histogram of log volume, low-pass filtered: every closed bar is one step of an exponential filter on the whole histogram (every bin decays by `1 − a`, the new bar's bin gains `a`), so the weights keep summing to 1 and `a = 1 / memory` remembers about `memory` bars. No shape is assumed.
- The filter starts from the plain histogram of the first `memory` bars rather than zero, so the first bars rank against a real distribution.
- Bars rank by quote volume (USDT) where they have it: over a thousand bars price can double, and the same dollars in coins would look like half the volume. The forming bar is not judged.

## RSI and MACD

**Recursive filters in plain JavaScript.** An EMA is the one-pole filter `y[n] = a·x[n] + (1−a)·y[n−1]`, i.e. `scipy.signal.lfilter([a], [1, a−1], x)`; RSI is two of them (Wilder's smoothing, `a = 1/n`).

- In Python, lfilter beats numpy and pandas because it runs the loop in C instead of the interpreter. JavaScript has no interpreter loop to escape: V8 compiles the plain `for` loop to machine code. **A million closes, RSI and MACD together, take about 35 ms** (`scripts/test-indicators.mjs`). So there is no native DLL, which would also need rebuilding for every Electron upgrade.
- Like lfilter's `zi` / `zf`, the filter state is carried. The full pass runs only when the bars are replaced (load, history, trim); after that each closed bar advances the state once, and each live tick only *peeks* at what the forming bar would give, a few multiplications, without committing it.
- Each filter is seeded with the simple mean of its first n inputs, as TradingView's `ta.ema` / `ta.rsi` are, and the tests compare the live values with a full recompute tick by tick.

## Bollinger Bands

The middle line is the simple mean of the last n closes and the bands are that mean ± k standard deviations, with the **population** deviation (dividing by n), which is what TradingView's `ta.stdev` uses by default; the tests compare every value with that definition.

- Not a recursive filter but a moving window, so `Bollinger` (in `indicators.js`) keeps the last n committed closes and sums over them again for each value, rather than keeping running sums of x and x². Those would drift over a long session and lose digits to cancellation: on a 60,000 price whose deviation is a few dollars, x² is about 3.6 × 10⁹ and the difference that matters is in its last digits. Twenty or fifty additions a tick cost nothing.
- It uses the same commit-and-peek shape as RSI and MACD (`Track`): the closed bars' window is carried, and the forming bar's value is computed with its live close in place of the oldest one, without changing the window.
- The bands are three line series on the price pane (`bollinger-overlay.js`), not a sub-pane, so they share the candles' scale. A chart-type switch rebuilds them after the new price series so they stay drawn over it.

## The crowd in context

The crowd's long/short ratio (`globalLongShortAccountRatio`) is hard to read on its own. Measured on 30 days of hourly BTC and ETH perpetual data (7 October – 6 November 2026):

| | BTC | ETH |
| --- | --- | --- |
| Share long, min – median – max | 48% – 64% – 76% | 65% – 75% – 80% |
| Correlation of 24h change in the ratio with 24h price change | −0.87 | −0.75 |
| Correlation of 1h changes | −0.04 | −0.01 |

Three things follow, and the share-long unit of the pane is built on them (`crowdContext` in `renderer/long-short.js`):

1. **Read the share, not the ratio.** long / short stretches as it rises: ETH's 2.95 → 3.92 is 74.7% → 79.7%, against a ceiling. The pane draws `100 · r / (1 + r)`.
2. **Read it against its own level.** Accounts are counted, not sized, and small accounts lean long, so the crowd has a floor of its own. The baseline is the median of the share over the 168 hours before (at least 84 of them), and the band two robust deviations (1.4826 × MAD) either side.
3. **Take the price out.** Most of the day-to-day movement is the crowd buying falls and selling rallies. For each hour, the 24h change in the share long is regressed on the 24h price change over the 240 hours before (at least 120 pairs), and the bar is that hour's residual in standard deviations of the fit's residuals.

Everything at an hour is fitted on earlier hours only, and a test checks that changing later hours leaves earlier figures untouched. Samples and prices are hourly over the 30 days the exchange keeps, fetched once an hour whatever the card's interval, and mapped to bars the way the ratios are (the newest point by a bar's close, carried no longer than an hour).

**What the month said about the signal.** Taking the deviation from the 7-day baseline in the log ratio, on BTC:

| Crowd vs its 7-day baseline | Hours | Next 24h, average | Share down after 24h |
| --- | --- | --- | --- |
| ≥ +2σ (far more long than usual) | 19 | +0.24% | 21% |
| ≤ −2σ (far less long than usual) | 50 | −3.9% | 94% |

The crowd was most long at local lows (77.5K on 31 October, 75.8K on 6 November): after a fall, buying the dip. It was least long near highs (84.2K on 22 October at a ratio of 1.02, 80.5K on 5 November at 1.39), and both preceded drops. So "the crowd is very long, so it will be flushed" did not hold that month; "the crowd has turned away near a high" did. The sample is small (overlapping hours, two or three episodes), which is why the pane shows context and colours only the extremes rather than issuing signals. ETH, already near its ceiling, showed no consistent pattern either way.

## CVD

Cumulative volume delta is the running sum of taker buys minus taker sells (`renderer/cvd.js`). Every Binance kline carries the taker-buy volume, so the delta is `2 × takerBuy − volume` per bar, free on both markets. Each bar's delta is converted to USDT at its average price (quote volume ÷ volume), matching the volume bars and within about 1% of Binance's exact taker-buy quote volume. The daily-reset mode restarts the sum at each UTC midnight and breaks the line there.

## Coinbase premium

The premium (`renderer/coinbase.js`) is Coinbase's dollar price over Binance's spot price in dollars:

    premium = coinbase / (binance × usdt) − 1

`usdt` is Coinbase's own USDT-USD close. USDT strays a few hundredths of a percent from the dollar, as much as the premium moves on a quiet day, so leaving it out would mix the stablecoin's drift into the reading. It changes slowly, so it is read in hours or coarser, and bars between its candles carry the last reading. Each bar takes the last Coinbase candle that opened inside it, the one that closes with the bar, against the bar's Binance close: Coinbase's candles are 1m, 5m, 15m, 1h, 6h or 1d, and the largest that divides the bar is used (a 4h bar takes its last hourly candle). The forming bar on a spot card uses Coinbase's newest trade against the live price, not a candle up to a minute old. A perpetual card is compared with its spot counterpart, which keeps the funding-driven basis out; without one it falls back to the perpetual.

Coinbase's CVD is summed from its trades, which name the maker's side (`sell` means a resting sell was hit, so the taker bought). The hub (`renderer/datafeed/coinbase-feed.js`) buckets them into minutes with the taker-buy volume, in the shape of a Binance kline, so the delta and its dollar conversion are those of the [CVD](#cvd) pane. At startup the hours since the last saved minute, three at most, are fetched back from the REST history, newest first; trades the socket has already counted (from its first trade id on) are skipped, so nothing counts twice. Three hours of BTC is about 160 pages, which is why it stops there.

## Big orders and the position read

**One order is one millisecond.** A taker order that sweeps several prices is printed as several aggTrades with the same millisecond timestamp, so a millisecond's trades, summed, are one order (20:50:26.306 on ETHUSDT was 7,000 ETH sold at seven prices in one go).

**Big is a rank, not an amount.** Measured over an hour, $500K was 35 orders on ETH and none on ADA, while "the top 0.1% of this coin's orders" is a comparable handful on each. The hub ranks each order against a log-binned histogram of the last one to two hours of orders, seeded with the newest 5,000 aggTrades from REST so the first ranks are not guesses (`renderer/datafeed/sweep-collector.js`). Orders in the top 0.5% are stored ([Storage](storage.md#big-orders)); the card picks its threshold from those.

**The position read stores nothing.** It is computed from the bars' taker-buy volume and open interest (`renderer/flow-read.js`). OI only moves when both sides of a trade open (up) or both close (down), so ΔOI says how much was opened or closed, and the taker side says which way the aggressors leaned:

| Takers | ΔOI | Read |
| --- | --- | --- |
| Net buying | Up | Longs opening |
| Net selling | Up | Shorts opening |
| Net buying | Down | Shorts closing |
| Net selling | Down | Longs closing |

A bar is read only when OI was sampled inside it, which means the hub's 3-second polling while the app runs: Binance's 5-minute history gives a 1m bar one sample or none and would pile five minutes of change onto one bar. It reads net numbers per bar, so opening and closing within one bar offset each other, and only bars whose |ΔOI| is 2 / 3 / 5× the median are tagged.

## Order walls

The hub keeps a local copy of the order book for every symbol a card shows walls for (`renderer/datafeed/order-book.js`): Binance's REST snapshot with the change stream applied in sequence. Each frame names the update it follows; a gap refetches the book, at most once a second.

- **Depth.** On spot the snapshot is 5,000 levels a side, about ±1.5% on BTC; on perpetuals 1,000, under ±0.2%, and levels beyond join as they change. A BTC perpetual frame changes some 800 levels, so the book is read only after 90 seconds.
- **Buckets.** Each second the book within ±3% of the mid is summed into buckets of 5 basis points ($50 on BTC near 80K, $1 on ETH).
- **Scored locally.** Each bucket is compared with the median of the non-empty buckets within ten on either side. The book is always thicker by the price than a percent out, so against the whole side's median every level near the price stood out (twenty "walls" on ETH spot in a test).
- **A floor.** A wall must also hold at least the median bucket within 0.5% of the mid, so a few thousand dollars in a thin stretch far out is not one.
- **Lifetime.** It stays a wall until it holds less than half its peak. Walls that lived under ten seconds are not recorded, because by the price market makers re-quote every few seconds.
- **Filled or pulled.** When a wall goes, the lowest best bid and highest best ask since the last check say whether price came within a bucket of it: if so it was filled (a dot), if not pulled (✕).
- The hub keeps six hours of ended walls in memory, from when the first card asked for that book.

## Liquidations

**Recorded** (`renderer/liquidations.js`, `renderer/datafeed/liquidation-feed.js`). The hub keeps one socket per exchange while anything is wanted, and records every perpetual a card is open on:

| Exchange | Stream | What it sends |
| --- | --- | --- |
| Binance | `!forceOrder@arr` on `fstream.binance.com/market/stream` | Every symbol, but **at most the latest liquidation per symbol per second** (the bare `/ws` route connects and sends nothing). `S` is the order's side: SELL closes a long |
| Bybit | `allLiquidation.{symbol}` on `stream.bybit.com/v5/public/linear` | Every liquidation, a topic per symbol, ten to a request. `S` is the *position's* side: Buy means a long was liquidated |
| OKX | `liquidation-orders`, `instType: SWAP`, on `ws.okx.com:443/ws/v5/public` | Every swap on one channel, sizes in contracts (`ctVal` from the instrument list). On subscribing it also replays the last one per instrument, which the cache's keys deduplicate |

Each becomes `{t, ex, side, price, qty, usd}` on the Binance symbol's scale (OKX lists `PEPE-USDT-SWAP` where Binance has `1000PEPEUSDT`, so its price and size are rescaled). A bar is marked when its longs or shorts reach the coin's own top 10 / 5 / 2% of bars that had any, the same idea as big orders being ranked against their own coin.

**Estimated** (`renderer/liquidation-map.js`). No exchange publishes liquidation prices, so the map is reasoned from Binance's 5-minute bars and open interest over the last 30 days:

1. **OI up by Δ**: Δ new longs and Δ new shorts at the bar's VWAP. The side that crossed the spread counts in full; the resting side, often a hedged market maker and rarely liquidated, counts at half. With *b* the taker-buy share: longs = Δ(*b* + ½(1 − *b*)), shorts = Δ(1 − *b* + ½*b*).
2. **Leverage** is assumed: 5% at 100×, 10% at 50×, 20% at 25×, 15% at 20×, 30% at 10×, 20% at 5×. A long's liquidation price is entry · (1 − 1/L + 0.5%), a short's entry · (1 + 1/L − 0.5%): isolated margin, at Binance's lowest maintenance rate.
3. **OI down by Δ** closes Δ of each side, weighted the other way round (taker sells close longs), **newest positions first**.
4. A level that any later bar reached is gone: liquidated, or it would have been. Live, the forming bar keeps clearing what it reaches.

Newest-first was measured. Taken pro rata from everything open, a month of five-minute OI churn wore every old position down: on BTC it left $0.3B of liquidatable longs. Most of the OI that comes and goes inside a month is short-term trading opened and closed within hours, and what stays is what was not closed. Even so the map holds only about $1B of BTC's $7.4B open interest. The rest was opened before the window, is the resting side counted at half, or sat at levels price has since passed. That is why the amounts are drawn as relative sizes and labelled *≈* and *Est.*

Thirty days of 5m is 8,640 bars and builds in under 10ms. By default the chart marks a ladder of pools (`levels`): on each side, every local peak of 0.3%-wide window sums within ±12% that holds at least 15% of that side's largest, the nearest eight, nearest first. Peaks closer than a window apart count as one. Keeping the eight largest instead was tried first and dropped a $77M pool 2% away for an $80M one 9% away, which is the wrong way round for a breakout. Pools beyond the screen's edge, or in a band kept along it, are listed there in price order, the nearest four plus the side's largest. The menu's other choice names one pool a side (`clusters`): the nearest holding at least 60% of the largest within ±12%. Naming the single largest made two pools of nearly equal size swap the label back and forth as data arrived.

**The Coinglass-like model** (`buildCombinedMap`, the menu's second choice) changes two things. Binance's, Bybit's and OKX's 5m bars and open interest over **7 days** are folded onto one grid, Bybit and OKX borrowing Binance's taker split for the same five minutes since their bars carry none; and **OI falling takes nothing off** (step 3 is skipped), so only price reaching a level clears it. It also uses its own leverage tiers, `LEVERAGE_CG` (below).

It was measured against a Telegram bot's table of Coinglass's "Model 2, 7d" BTC heatmap on 2026-11-28 ($156 cells within ±5%). With the same data:

| Model | Correlation with the table | Total within ±5% (table: $1.65B) |
| --- | --- | --- |
| Three venues, 7 days, nothing taken off | 0.90 | $1.60B |
| The same, leverage tiers fitted to the table | 0.93 | $1.54B |
| Conservative (newest first) | 0.44 | $0.2B |

Within ±5% the difference was the closing rule, not the leverage, and fitting the tiers gained little, so at first they were left as they were. **That was wrong further out.** On 2026-11-30 the bot sent two more tables, the $156 cells within ±5% and $500 groups out to ±11%. With the original tiers the near cells still matched (0.90) but the $500 groups did not (0.44): the heavy 10x and 5x tiers put far too much 8–11% away ($443M at 65,000–65,500 against its $115M). The tiers fitted on 11/28, which had never seen these tables, matched both:

| Tiers (three venues, 7 days, nothing taken off) | $500 groups to ±11% | $156 cells within ±5% |
| --- | --- | --- |
| `LEVERAGE` (100x 5%, 50x 10%, 25x 20%, 20x 15%, 10x 30%, 5x 20%) | 0.44, $5.88B vs $3.77B | 0.90 |
| `LEVERAGE_CG`, fitted on 11/28 | **0.96**, $3.97B vs $3.77B | **0.93** |
| Refitted on 11/30's own tables | 0.97 | 0.94 |

So the Coinglass-like model now uses `LEVERAGE_CG`: 100x 13.9%, 75x 2.3%, 50x 15.5%, 25x 14.4%, 20x 8.5%, 15x 9.2%, 10x 3.3%, 7x 7.0%. They sum to 0.74, not 1; the rest of each opening sits at leverage too low to land within reach, or is hedged, and leaving it out is what brings the totals level. The conservative model keeps `LEVERAGE`. Counting no closings overstates what is really open, since positions closed by hand stay in, but it is the map most traders see, which is what matters when judging a reaction at its levels.

Bybit pages its 5m klines 1,000 at a time, newest first within the range asked, and its open interest 200 at a time behind a cursor. OKX pages both 100 at a time, newest first; its open-interest history stops at about five days and sends no CORS header, so the main process fetches that one endpoint for the hub (`hub:okx-oi`, a fixed URL with a validated instrument). A week from the three venues takes about 8 seconds the first time, then only what is new every five minutes.

**Alerts on breaking through** (`renderer/liq-alerts.js`, `LiqAlertTracker`). At each rebuild the card hands the tracker the pools `levels()` names, and it hands over every live price as it comes.

1. **Remembered when named.** Price reaching a pool wipes it from the map, so the tracker keeps its own copy.
2. **Broken** when the live price reaches it from the side it was named on. A pool named on the wrong side of the price was passed while nothing watched, and is dropped.
3. **Grouped into episodes.** Breaks on one side make an episode. The first is sent at once and the rest are held. When 10 minutes pass without another break, or 30 minutes after the start, one summary goes.
4. **Sent at once** if price has gone another hourly ATR (14 bars) past the last notification, or the break is the side's largest pool.
5. **Noise filters.** Pools closer than half an ATR merge. An episode that opens on the side last notified, within 30 minutes and not an ATR further, opens quietly.
6. **Capped** at four an hour.

Main checks the payload (`liqAlerts:fire`) and delivers it like a price alert.

The defaults come from a replay of 2026-11-24 to 12-01. The map was rebuilt every five minutes from Binance's 7 days, with nothing taken off and `LEVERAGE_CG`. Prices came from 1m bars, fed in candle order: open, then low and high in the order the candle moved, then close.

| Setting | BTC / day | ETH / day | ZEC / day |
| --- | --- | --- | --- |
| Pools ≥ 30% of the side's largest, 3-minute quiet, 15-minute episode | 4.1 | 4.6 | 16.9 |
| The same, 10-minute quiet, 30-minute episode | 4.1 | 4.4 | 17.0 |
| Plus merging within half an ATR and the 30-minute quiet re-arm | 3.3 | 3.7 | 10.9 |
| Plus pools ≥ 50% (the default) | **1.7** | **2.1** | **6.6** |

A longer quiet alone changed nothing. ZEC's notifications were not one trend cut into pieces by the map's rebuilds. They were chop through pools 0.3% apart, on a coin whose hourly ATR is near 3%. The ATR merge and the re-arm address that.

## Depth and liquidations

`renderer/gauge.js` reads, `renderer/gauge-view.js` draws. The hub's `setGauge` watches one book and the liquidations under the key `gauge:{subId}`, so it neither disturbs nor is disturbed by the walls and liquidation layers of the same card.

**Why a coin-free scale.** On 2026-12-06 the money within 1% of the mid, from Binance's REST books, and the median five-minute taker buying of the last day:

| Book | Within 1% (bid / ask) | Taker buying a minute | Asks in minutes |
| --- | --- | --- | --- |
| BTC spot | $5.8M / $10.7M | $2.0M | 5.3 |
| ETH spot | $4.6M / $5.3M | $0.78M | 6.8 |
| SOL spot | $1.3M / $1.5M | $0.22M | 6.7 |
| ZEC perpetual | $3.8M / $2.9M | $1.2M | 2.4 |
| SUI spot | $0.45M / $0.34M | $0.018M | 18.9 |
| ORDI spot | $0.03M / $0.02M | $0.0004M | 56 |

Three thousand times apart in dollars, within one order of magnitude in minutes, and the hot coin of the week (ZEC) the thinnest. The bands (2.5 / 5 / 20) are set from this: majors on an ordinary day fall in *normal*, and only *thin* warns, because BTC, ETH and SOL sit at 5 to 7 minutes and a warning at 6 would be on most of the time. A book under $100K within 1% is flagged small whatever its minutes: ORDI's $24K reads as 58 minutes against a market that trades $400 a minute, but one trader can still lift it.

**Depth.** The book feed adds `depth` to each second's message (`depthAround`): the bids and asks within 1% and 2% of the mid, and how far the local book reaches each side. A perpetual's snapshot is 1,000 levels, under ±0.2% on BTC, so a 1% figure from a book that does not reach 1% is marked partial. Spot is read when the coin trades there: the perpetual is priced from its index, and spot's 5,000-level snapshot reaches 1% at once. The card keeps a second-by-second hour of each side for its own median.

**Liquidations.** The card asks for seven days of recorded events. Each side's five-minute sums with any liquidations, in fixed buckets older than the last 15 minutes, pooled, are the coin's history; the rolling last five minutes are ranked among them (80th, 95th, 99th percentile). Under 30 buckets (a coin just opened, or the app new) the sum is taken as a share of the perpetual's median five-minute volume (1%, 3%, 8%), a rough scale since it compares three venues' liquidations with one venue's volume.

**Fuel.** The last 15 minutes in one-minute buckets. When the largest five consecutive minutes rank *large*, the wave's peak minute is compared with the last: *liquidating* while the last minute holds half the peak, *faded* once the peak is three minutes old and the last two minutes hold a quarter of it or less, *slowing* between. The verdict is the side whose peak is larger. It is read again on each liquidation batch and at least every five seconds, since a wave fades with time as well as with events.

## Checklist

`renderer/checklist.js` reads ten conditions from five-minute data and calls each bullish, neutral, bearish or n/a; `checklist-view.js` draws them, and `CardView.loadChecklist` gathers the inputs every minute. Every threshold is in `RULES`, and each row's tooltip is written from it.

The conditions are the reads that held up in the user's prediction log (a month of written calls checked against what happened 24 hours later), plus the user's own liquidation rule:

- **Spot not following a rise** looked like the most reliable call in the log: rallies bought on the perpetual with flat spot gave back four times out of four. So spot buying or selling decides the row. A perpetual-only rise was bearish at first; it is now shown and counted neutral, because two years of hourly bars did not bear it out (below).
- **The crowd buying alone** preceded further falls twice, so the crowd's long share is read against its own 30 days (hourly), contrarian at the extremes. Over a longer history it holds for the week, not the next day (below).
- **The US open** caused three of the five wrong calls; the session row warns from 21:00 Taipei on weekdays. **Thursday (UTC)** was the one weekday weak in eight of ten years for both BTC and ETH, and weaker with high funding; the other weekday effects did not survive splitting by year, so they are left out.
- **Liquidation pools**: price reaching a named pool and not accelerating (volume, OI falling, closing through) is read as a reversal warning, accelerating as fuel. A pool is wiped from the map once reached, so the panel remembers pools from when they were named (90 minutes).

Opening and closing are read the way the position read is (taker side × ΔOI sign), summed in dollars of ΔOI over six bars; covering and long closing count as neutral, since they say a move is being closed rather than built. Coinbase's premium is taken per closed minute against Binance spot's close of the same minute: against a 5m close the two prices can be minutes apart, which is more than the thresholds. A spot card reads its perpetual counterpart's derivatives data.

The rows read different spans of time, and so different traders. Short-term direction is set by whoever is trading in that span; holders who buy on a schedule barely move and set the background instead. So the rows are not added up together: each belongs to a horizon (`HORIZONS`) and each horizon is counted on its own, so a fifteen-minute flush and the crowd's thirty-day rank neither cancel out nor pile up.

| Horizon | Rows | Span |
| --- | --- | --- |
| Short | liquidation pools, open / close, spot, Coinbase premium, flush | 15 minutes to an hour |
| Mid | top traders, funding, session, trend | 4 hours to a day |
| Long | crowd | 30 days |

Short is what a five-minute trade is read on; mid and long are the background it is taken against.

### Checking the lessons against longer history

On 2026-11-30 the lessons behind the rows were checked against more data than the month of calls they came from (Binance hourly perpetual and spot, two years; 5m perpetual, 90 days; Bybit's daily account ratio, 500 days):

| Lesson | Check | Result | Row |
| --- | --- | --- | --- |
| The US open turns the tape | Mean absolute 1h move per Taipei hour on weekdays, against the all-hour mean | 1.4x at 21:00, 1.8x at 22:00, 1.7x at 23:00 (ETH 1.3, 1.6, 1.6); 0.7–0.8x from 12:00 to 19:00 | session: kept |
| A burst is judged against its time of day | 5m bars at 3x the last 24h's median or more, by hour | 39% fell in 21:00–01:00 Taipei, which holds 17% of the bars; against the same slot's median over 20 days, 16% (ETH 39% and 17%) | liq, flush: measured against the slot (`slotBaseline`) |
| The crowd buying alone precedes falls | Bybit long share in the top tenth of its 30 days | next 7 days BTC −2.6% (all days −0.8%), down 67% of the time; ETH −4.4% against −0.8%, 70%. Next day −0.5% against −0.1%. About 30 episodes: consistent, not yet significant | crowd: kept, described as a week's background |
| A rise spot does not follow gives back | Perpetual hour up 0.5%+ and taker-bought, spot flat or selling, against spot buying | BTC n=300: next 4h +0.07%, half the rise given back within 4h 69%; spot buying n=1,091: −0.02%, 66%. ETH 71% and 69% | spot: perpetual-only rise counted neutral |

Most sharp rises give half back within hours whichever way spot traded; the four logged cases were the ones remembered. The same check found the log's own grading too lenient, and it was re-graded by its rule.

The slot baseline needs four weeks of 5m bars (about nine requests), fetched every six hours; a weekday is compared with weekdays and a weekend day with weekend days (UTC), and a slot with fewer than four such days behind it falls back to the day's median. The multiples (2.5x, 3x) are unchanged, so the rows fire less often overall: 9.7% of BTC bars clear 3x their slot against 13.7% that clear 3x the day.

The counts are not a score: the conditions overlap (a flush moves the flow row too) and were not fitted together. They are a list to check, which is what they are labelled as on screen.
