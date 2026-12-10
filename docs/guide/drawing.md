**English** | [繁體中文](drawing.zh-TW.md)

# Drawing

Horizontal levels, trend lines, Fib retracements, rectangles and the measure gesture, plus colours, hiding and undo. The volume-profile tools are in [Levels & volume profiles](levels.md).

## Where drawings are kept

- **Per symbol, not per card or interval.** A level on BTCUSDT appears on every BTCUSDT card and stays put when you switch between 1m, 15m and 1d. Levels at the same price are de-duplicated.
- **Shared by spot and perp.** Levels, trend lines, Fibs, rectangles and range volume profiles are kept per symbol regardless of market: the basis between BTCUSDT spot and perp is usually a basis point or two, so a support level holds on both, and the undo history carries over too. Contracts with scaled prices (`1000PEPEUSDT`) are different symbols and keep their own drawings; prices a thousand times apart could not be shared anyway.
- Fib anchors, trend-line ends and rectangle corners are stored as **{time, price}**, not bar indices. An index only means something within the bars currently loaded and points at a different bar after a timeframe change.

## Horizontal levels

| Action | How |
| --- | --- |
| Add | **Double-click** empty chart space, in any mode (`Ctrl` snaps to the nearest OHLC). Or pick the horizontal line tool and click |
| Move | Drag the line (`Ctrl` snaps) |
| Delete | Double-click the line |

## Trend lines

Pick **trend line** (the diagonal icon), then **drag** from one point to another, or **click** each end (the line follows the mouse in between; `Esc` cancels). It is a solid segment between the two points, not a ray.

- `Ctrl` snaps to OHLC. Holding `Shift` makes it **horizontal or vertical**, whichever way the mouse has moved more; this also applies when dragging an end or the whole line, and while the trend tool is selected `Shift` no longer measures.
- Drag an end to adjust it, drag the body to move the line, double-click to delete.

## Fib retracements

Pick Fib retracement and drag across the swing, from where it started to where it ended. Drag the end dots to adjust; double-click a dot to delete. The retracement lines span the full chart width: on a card this small, what you want to know is how far price is from each level now.

**Right-click the Fib button** to choose which ratios are drawn. 0 (the swing's end) and 1 (its start) are always drawn; the rest are chips to switch on and off, and the menu stays open while you pick:

- **Between 0 and 1**, the retracements: 0.236, 0.382, 0.5, 0.618, 0.65, 0.705, 0.786, 0.886.
- **Beyond 0**, past the swing's end: −0.272, −0.618, −1, −1.618, −2.618. These are the usual extension targets: on a swing drawn from a low up to a high they lie above the high, on one drawn down they lie below the low.
- **Beyond 1**, past the swing's start: 1.272, 1.618, 2, 2.618.

The numbers follow TradingView's: −0.618 there is the same line, which some call the 1.618 extension. The default is 0.236, 0.382, 0.5, 0.618 and 0.786, and *Back to the default* returns to it. The choice belongs to the card and applies to every Fib on it.

## Rectangles

Pick rectangle and drag out a price zone with a start and end time.

- **Drag the border** to move it, **drag a corner** to resize (the opposite corner stays put), **double-click** to delete.
- Hold `Shift` while dragging to lock the direction: a corner changes only the width (time) or only the height (price), and the border moves only horizontally or only vertically.
- The inside is deliberately not grabbable, so you can still pan the chart from inside the box.

## Measure

Hold `Shift` and drag: the price difference, percentage, bar count and duration. Add `Ctrl` to snap to OHLC. The readout stays after you release; click empty space or press `Esc` to clear it.

Measuring is first of all a gesture, as TradingView's quick measure is, because on a card this size a gesture costs no screen space; the toolbar button is there for anyone who has not learned it. The box is anchored in bar coordinates rather than pixels, so it follows the bars as you pan and zoom and can sit in the empty space right of the last bar.

## Colours

**Right-click** a level, trend line or rectangle for a row of colours: default blue, **green** (support), **red** (resistance), orange, yellow, purple and white, say one for weekly levels and another for intraday ones. The current colour is ringed. The colour is saved with the drawing (across restarts, intervals and both markets) and `Ctrl+Z` undoes it. Right-clicking anywhere else still opens the settings panel.

## Hide drawings

The **eye** icon (or `Alt+H`) hides every level, trend line, Fib, rectangle and range volume profile at once for a clean chart; press it again to bring them back.

- They are only not drawn, not deleted, and the state is saved with the card (still hidden after a restart).
- Hidden drawings can't be grabbed, so you never drag a line you can't see. Picking up a drawing tool, adding a level or pressing `Ctrl+Z` while hidden shows them again, so a new line does not vanish as soon as you let go.
- Price alerts, position and order lines, opens and highs / lows are not drawings and stay visible.

## Delete many at once

- **Box delete** (the dashed box with a cross on the rail): drag a box, and every level, trend line, rectangle, Fib and range volume profile it touches is deleted when you let go. While dragging, the box shows how many it will take. A level counts when its price is inside the box, a trend line or Fib when its segment crosses it, a range profile when its time span overlaps it. `Esc` puts the tool down.
- **Delete all of this symbol's drawings**: in the **Manage drawings** menu (the sheet with an arrow).
- Both are one `Ctrl+Z` step: every drawing comes back, on every card of the symbol.

## Carry drawings to another computer

The **Manage drawings** menu exports drawings to a JSON file and loads them back:

- **Export this symbol** or **Export all symbols** writes `tapecard-drawings-….json` (to Documents by default).
- **Load (merge)** keeps what is drawn and adds what the file has; a drawing already there (same place, any colour) is not added twice, so loading the same file again changes nothing.
- **Load (replace)** deletes the current drawings of the symbols in the file and keeps only the file's. A file of **all symbols** replaces every symbol's drawings, including symbols the file does not list. It asks first, and backs up what it deletes to `drawing-backups` in the app's folder (`%APPDATA%\stock-card`, the newest 20); Load (merge) on a backup puts them back. A load cannot be undone with `Ctrl+Z`.

The file is plain JSON, one entry per symbol, so it can be edited or written by a script:

```json
{
  "app": "TapeCard", "kind": "drawings", "version": 1, "scope": "symbol",
  "symbols": {
    "ETHUSDT": {
      "levels":     [{ "price": 1485, "color": "#ef4444" }],
      "trendlines": [{ "a": { "time": 1765300000, "price": 1408 }, "b": { "time": 1765400000, "price": 1456 } }],
      "rects":      [{ "a": { "time": 1765300000, "price": 1423 }, "b": { "time": 1765350000, "price": 1408 } }],
      "fibs":       [{ "a": { "time": 1765300000, "price": 1400 }, "b": { "time": 1765400000, "price": 1518 } }],
      "vranges":    [{ "from": 1765300000, "to": null }]
    }
  }
}
```

Times are unix seconds (milliseconds and ISO dates such as `"2026-12-09T13:00:00Z"` are read too). `color` is `#rrggbb` and may be left out; Fibs and range profiles have none. `to: null` is a range open to now. Every kind may be left out.

## Undo

`Ctrl+Z` undoes adding, moving, recolouring and deleting levels, trend lines, Fibs, rectangles and range volume profiles, for example a line dragged by accident while dragging the time axis. Each card keeps its own history; switching symbols clears it.
