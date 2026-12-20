**English** | [繁體中文](replay.zh-TW.md)

# Bar replay

A random stretch of real history, played one candle at a time, for practising chart reading. Open it with **F2** on a card, the play icon on the card's left toolbar, or the tray icon: right-click → Bar replay….

## Starting

1. Press **Download** on the symbols to practise with. The data is Binance perpetual 5m bars from the first day of listing to now, at most about 50 MB a symbol, and is downloaded once. Whole months the cards have already cached are used as they are. Stopped or failed, press again to carry on from there; **Update** fetches only what is new.
2. Choose the dates to draw from: a year, or a first and last day from the calendar; **All** sets no limit. It is the start of a question that is limited, and the 30 days played after it may run past the range. A symbol's first 60 days and the latest 30 cannot be drawn, for want of history before or after.
3. Choose where questions start: any time, or 30 minutes before the Asian, London or US stock open.
4. Press **Random question**.

The symbol and the date are hidden, and by default prices are rescaled to start at 1,000, so the stretch is not recognised at a glance. **The hour, the weekday, New York time and which markets are open are all real**; only the date is replaced, by a count such as "D+2". **Reveal** shows the symbol, the date and the real prices.

Every question has a seven-character **code**. Enter it on the setup page to play the same stretch again, on another computer too (with that symbol downloaded).

## Controls

| Key | Does |
| --- | --- |
| `Space` | Play / pause |
| `→` / `←` | Forward / back one candle of the chart with the blue border |
| `Shift+→` / `Shift+←` | Forward / back one 5m candle |
| `1`–`5` | Interval: 5m, 15m, 1h, 4h, 1d |
| `N` | Next question |
| `Alt+R` | Reset the view |

Two charts show two intervals at the same moment. The last 4h or 1d candle is shown **half-formed**, as it looked at that time; its close is not given away.

## Drawing

Levels, trend lines and boxes are to the left of the charts; with two charts, both show them.

| Do | For |
| --- | --- |
| `H` / `T` / `R` | Level / trend line / box; again, or `Esc`, puts it down |
| Drag, or click both ends | Draw a trend line or a box; a level takes one click |
| Hold `Ctrl` | Snap to the nearest open, high, low or close; the stop and target lines too |
| Hold `Shift` | Keep a trend line level or upright; move in one direction only |
| `Shift` + drag (without the trend tool) | Measure price, percent and time |
| Drag a line, an end, a border or a corner | Move or reshape |
| Right-click | Change colour, delete |
| Double-click | Delete |
| `Ctrl+Z` | Undo |

On reveal the drawings move to the real prices with the candles. They are cleared with the question and never reach the cards.

## Trading

The order column on the right uses a practice balance, separate from the paper account and the real one. It starts at 1,000 U and can be set to your own figure on the setup page; changing it clears the results and starts over.

1. Press **Long** or **Short**, and choose market or limit.
2. Drag the **stop** and **target** lines to where they belong, or type the prices. The 0.5% and 1% they start at are only a starting point.
3. Choose the leverage and the order size. There are two ways to size:
   - **From the risk**: choose 0.25%, 0.5% or 1%; the size follows from that and the distance to the stop, fees included.
   - **My own margin**: position size = margin × leverage. The ticket shows what the stop would lose, in U and as a share of the balance; over 1% the order is refused, with the most you could use.
4. Write down **what proves me wrong**, then place the order.

**Scaling out:** under Taking profit choose all at once, 2 parts or 3 parts (TP1, TP2, TP3). Every price and share can be changed; the last part is all that is left, and may have no price, to run until the stop. With "Stop to break-even after TP1" ticked, the stop moves by itself on the candle that reaches TP1.

With a position open you can drag the stop and target, close half, move the stop to break-even, or close it all at any time. Playing pauses at every fill and exit.

The rules are fixed, since keeping them is what is being practised:

- At most 1% lost per trade. A stop is required, a target is not.
- One position at a time, no adding.
- A stop only moves closer, never further away.
- After two losses of 0.5R or more on a question, no more orders on it.
- No stepping back, revealing or changing question with a position open; closing the window closes the position at the price of that moment.

**Results** shows the win rate, the average in R, the worst drawdown, each session on its own, how closing by hand compares with leaving the plan alone, and how scaling out compares with leaving whole at TP1, TP2 or TP3. These can only be told once a stop or target has been reached, so play on for a while after an exit. Trades whose last part has no price are left out of the scaling comparison. R is what a trade was ready to lose at the start. Questions seen before, and orders placed after stepping back, can be practised but are not counted.

Fills are judged strictly: a 5m bar that holds both the stop and the target counts as the stop; a limit order needs the price to trade through it; the bar that fills it cannot reach the target; a gap past the stop fills at the open; a stop just moved to break-even is judged on that candle by its close alone. Fees are 0.02% maker and 0.05% taker. Funding and slippage are not modelled. Margin is cross: leverage only decides how much margin is tied up, while the loss comes from the position size and the distance to the stop. At 1% at most per trade the stop always comes first, so liquidation is not modelled.

## Limits

- A question can be played 30 days forward; it has at least 60 days of history before it, usually 240.
- No open interest, big orders, order walls or liquidations, which have no history this long.
- The session lines do not know about holidays.
