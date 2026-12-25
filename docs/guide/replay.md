**English** | [繁體中文](replay.zh-TW.md)

# Bar replay

A random stretch of real history, played one candle at a time, for practising chart reading. Open it with **F2** on a card, the play icon on the card's left toolbar, or the tray icon: right-click → Bar replay….

## Starting

1. Press **Download** on the symbols to practise with. The data is Binance perpetual 5m bars from the first day of listing to now, at most about 50 MB a symbol, and is downloaded once. Whole months the cards have already cached are used as they are. Stopped or failed, press again to carry on from there; **Update** fetches only what is new.
2. Choose the dates to draw from: a year, or a first and last day from the calendar; **All** sets no limit. It is the start of a question that is limited, and the 30 days played after it may run past the range. A symbol's first 60 days and the latest 30 cannot be drawn, for want of history before or after.
3. Choose where questions start: any time, or 30 minutes before the Asian, London or US stock open.
4. Press **Random question**.

The symbol is hidden, and by default prices are rescaled to start at 1,000, so the stretch is not recognised at a glance. The date is shown; to practise without help from memory, switch it off with **Date** above the charts. It is then replaced by a count such as "D+2", while the hour, the weekday, New York time and which markets are open stay real. **Reveal** shows the symbol, the date and the real prices.

Every question has a seven-character **code**. Enter it on the setup page to play the same stretch again, on another computer too (with that symbol downloaded).

Or **pick a date and time**: under "Or pick a date and time", choose the symbol and a moment on the calendar (the computer's clock, in 5-minute steps), and press **Start here**. The charts stop at that moment and play on from the next candle, for going back over a stretch you want to study. With the date your own choice you may know what came next, so its trades are not counted in the results.

## Controls

| Key | Does |
| --- | --- |
| `Space` | Play / pause |
| `→` / `←` | Forward / back one candle of the chart with the blue border |
| `Shift+→` / `Shift+←` | Forward / back one 5m candle |
| `1`–`6` | Interval: 5m, 15m, 30m, 1h, 4h, 1d |
| `N` | Next question |
| `Alt+R` | Reset the view |

Two charts, one above the other so each keeps the full width of time, show two intervals at the same moment. The last 4h or 1d candle is shown **half-formed**, as it looked at that time; its close is not given away.

Drag a chart to the right, or zoom out, and older history loads by itself, back to the symbol's first day. To find old levels, 4h or 1d is the quickest.

## Drawing

Levels, trend lines, boxes and Fibonacci retracements are to the left of the charts; with two charts, both show them.

| Do | For |
| --- | --- |
| `H` / `T` / `R` / `F` | Level / trend line / box / Fibonacci; again, or `Esc`, puts it down |
| Drag, or click both ends | Draw a trend line, a box or a retracement; a level takes one click |
| Hold `Ctrl` | Snap to the nearest open, high, low or close; the stop and target lines too |
| Hold `Shift` | Keep a trend line level or upright; move in one direction only |
| `Shift` + drag (without the trend tool) | Measure price, percent and time |
| Drag a line, an end, a border or a corner | Move or reshape |
| Right-click | Change colour, delete (a retracement by the dot at either end) |
| Double-click | Delete |
| `Ctrl+Z` | Undo, one step at a time; order changes too, see Trading |

Drag a Fibonacci retracement from the start of the swing to its end. Besides the retracements it shows −27.2%, −61.8% and −100% past the end, for a new high or low with no earlier price to go by. Hold `Ctrl` to pin it to the exact high and low.

**Opens** above the charts draws the prices the day, the week and the month opened at; one out of view is named at the edge. Right-click it, or press **▾** beside it, to choose as on the cards: the last 7 days, 4 weeks and 3 months, and whose clock the day starts by (UTC unless changed). **Session lines** are another thing: the times Asia, London and New York open.

**Nested opens** are the cards': each 1H open to its 4H close, each 4H open to the day's close, each daily open to the week's, a colour per level; the ▾ beside it (or a right-click) picks whether the lines still in play run to that close or only up to now; see [Levels](levels.md).

**Higher interval** draws the last 50 candles of 1H, 4H or 1D as translucent boxes behind the shorter candles; right-click it, or press **▾** beside it, to choose (4H unless changed). The candle still forming has a dashed edge and grows as the replay plays, to watch the short candles make up the long one. It shows only on shorter intervals: with 4H chosen, a 4h or 1d chart has none.

On reveal the drawings move to the real prices with the candles. They are cleared with the question and never reach the cards.

## Trading

The order column on the right uses a practice balance, separate from the paper account and the real one. It starts at 1,000 U and can be set to your own figure on the setup page; changing it clears the results and starts over.

`Ctrl+Z`, or **↶** beside the charts, also takes back what you did to the order: dragging a stop or target, changing the amount or the parts, cancelling, placing, closing half. An order placed by mistake can be withdrawn without a trace until the next candle. With an order or a position on, a candle going by settles what came before it, and closing the whole position cannot be undone.

1. Press **Long** or **Short**, and choose market or limit; the last choice is kept.
2. Drag the **stop** and **target** lines to where they belong, or type the prices. The 0.5% and 1% they start at are only a starting point.
3. Enter the **size**: with **U** beside it, what the whole position is worth in U (margin × leverage); with **coins**, how many coins. The other is worked out for you, and both are remembered. With prices disguised, coins are counted at the disguised price, so they differ from the real count. Below it you see what the stop would lose, in U and as a share of the balance, for information only.
4. Place the order.

**Scaling out:** under Taking profit choose all at once, 2 parts or 3 parts (TP1, TP2, TP3). Every price and share can be changed; the last part is all that is left, and may have no price, to run until the stop. With "Stop to break-even after TP1" ticked, the stop moves by itself on the candle that reaches TP1.

With a position open you can drag the stop and target, close half, move the stop to break-even, or close it all at any time. Playing pauses at every fill and exit.

The rules:

- A stop is required, a target is not. An order whose stop would lose the whole balance is refused.
- One position at a time, no adding.
- A stop only moves closer, never further away.
- No stepping back, revealing or changing question with a position open; closing the window closes the position at the price of that moment.

**Results** shows the win rate, the average in R, the worst drawdown, each session on its own, how closing by hand compares with leaving the plan alone, and how scaling out compares with leaving whole at TP1, TP2 or TP3. These can only be told once a stop or target has been reached, so play on for a while after an exit. Trades whose last part has no price are left out of the scaling comparison. R is what a trade would lose at its first stop. Questions seen before, and orders placed after stepping back, can be practised but are not counted.

Fills are judged strictly: a 5m bar that holds both the stop and the target counts as the stop; a limit order needs the price to trade through it; the bar that fills it cannot reach the target; a gap past the stop fills at the open; a stop just moved to break-even is judged on that candle by its close alone. Fees are 0.02% maker and 0.05% taker. Funding and slippage are not modelled. Neither are margin and liquidation.

## Journal

Each question with a drawing or a trade is kept as you leave it (next question, back to setup, closing the window), for working out a strategy from later. **Open folder** under **Results** shows it: `replay-journal/journal-YYYY-MM.jsonl` in the app's folder, a file a month and a line of JSON a question, which Python reads with `pandas.read_json(path, lines=True)`.

The order column has a **Why** box, for before placing or while in the trade. Words starting with `#` become tags, such as `#retest #dailyopen held the open`, to count results by later.

Prices are always the real ones and times the bars' own unix seconds, so it lines up with the market whether revealed or not.

| Field | What |
| --- | --- |
| `code`, `symbol`, `start`, `end` | Question, symbol, start, the furthest time reached |
| `bars`, `wallSec` | 5m bars played and seconds it took: how fast you went |
| `seen`, `peeked`, `revealed`, `disguised`, `dated` | Played before, stepped back, revealed, prices disguised, dates shown |
| `intervals`, `layers` | The intervals and layers on |
| `drawings` | Each drawing: `kind` (level, trend, rect, fib), `iv` the interval it was drawn on, `versions` one per change |
| `drawings[].versions[]` | `from`/`to` when it stood so (`to` null: to the end), ends `a`/`b`, `snap` which of high, low, open or close of its candle each end is on |
| `touches` | Each time price came to a drawing, below |
| `trades` | The trades, with `note`, `tags`, `thinkSec` (choosing a side to placing), `near` (the three nearest lines at entry), `stopNear` (the nearest to the stop) |

`touches` count only after a drawing was made: the bars before are what it was drawn from. One is a run of 5m bars on the same line or box:

| Field | What |
| --- | --- |
| `id`, `v`, `part` | Which drawing, version and part (`level`, `line`, `zone`, or a Fibonacci ratio such as `0.618`) |
| `from`, `to`, `bars` | From when to when, in how many 5m bars |
| `approach` | Where the close before was: `above`, `below`, or `inside` when drawn across price |
| `exit` | Which way price left; null if still on it at the end |
| `result` | `held` (left the way it came) or `broke`; null when there is no telling |
| `depth` | How far past the line it went, as a share of price |
| `closedThrough` | Closes on the far side: held with some is a false break |

A trend line is carried on to the right; a box is its price range, wherever its right edge is.

## Limits

- A question can be played 30 days forward; it has at least 60 days of history before it.
- No open interest, big orders, order walls or liquidations, which have no history this long.
- The session lines do not know about holidays.
