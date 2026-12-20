**English** | [繁體中文](replay.zh-TW.md)

# Bar replay

A random stretch of real history, played one candle at a time, for practising chart reading. Open it from the **tray icon: right-click → Bar replay…**.

## Starting

1. Press **Download** on the symbols to practise with. The data is Binance perpetual 5m bars from the first day of listing to now, at most about 50 MB a symbol, and is downloaded once. Whole months the cards have already cached are used as they are. Stopped or failed, press again to carry on from there; **Update** fetches only what is new.
2. Choose where questions start: any time, or 30 minutes before the Asian, London or US stock open.
3. Press **Random question**.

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

## Limits

- A question can be played 30 days forward; it has at least 60 days of history before it, usually 240.
- It is for watching so far: no orders and no drawing in the replay yet.
- No open interest, big orders, order walls or liquidations, which have no history this long.
- The session lines do not know about holidays.
