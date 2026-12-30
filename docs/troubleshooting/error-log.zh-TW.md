[English](error-log.md) | **繁體中文**

# 錯誤紀錄（log）

出狀況時，TapeCard 會把錯誤寫進 log 檔，同時印在終端機（用 `npm start` 啟動時）。回報問題時附上這個檔案就好。

## 檔案在哪裡

`%APPDATA%\stock-card\logs\tapecard.log`

在檔案總管的網址列貼上這個路徑就能打開。檔案超過 2 MB 會改名成 `tapecard.1.log`，再從頭寫一個新的，所以最多佔 4 MB 左右。

## 不會寫進去的東西

**API Key、Secret Key、私鑰和請求簽名都不會出現在 log 裡。** 交易功能的錯誤只記錄網址的路徑（例如 `/fapi/v1/openOrders`），不記錄帶著簽名的參數。所有內容寫進去之前還會再過濾一次，拿掉：

- 簽名參數（`signature=…`），連同整段參數一起拿掉
- `X-MBX-APIKEY` 標頭
- 名稱像金鑰的欄位（`apiKey`、`secret`、`privateKey`、`password`、`token` 等）的值
- PEM 私鑰區塊
- 任何 40 個字元以上、連在一起的英數字串（幣安的 API Key 和 Secret 都是 64 個字元）

## 每一行的格式

```
2026-12-30T01:37:34.294Z WARN  [feed] getOpenInterestHist: Binance request timed out (no answer in 15 s): /futures/data/openInterestHist
```

時間（UTC）、等級、哪一塊、內容。同一則訊息一分鐘內重複出現只會寫一次，下一次寫的時候註明中間又重複了幾次，所以幣安斷線五分鐘只會有幾行，不會洗版。

| 區塊 | 來源 |
| --- | --- |
| `feed` | 圖表資料（K 線、OI、多空比、清算、Coinbase、OKX、Bybit） |
| `trading` | 交易：連線、查倉位、掛單、止盈止損，以及卡片上跳出的錯誤和警告 |
| `paper` | 模擬帳戶 |
| `renderer` | 視窗裡沒被處理的錯誤，以及程式本身的錯誤（TypeError 等） |
| `main` | 主程序沒被處理的錯誤 |

## 錯誤種類

| 種類 | 意思 | 等級 |
| --- | --- | --- |
| 逾時 | 交易所在時限內沒有回應（圖表資料 15 秒、交易 10 秒） | WARN |
| 無法連線 | 連不上（DNS、連線被重設、斷網），會附上原因代碼，例如 `ECONNRESET` | WARN |
| 伺服器錯誤 | 交易所回 5xx | WARN |
| 請求太頻繁（429） | 交易所要求放慢 | WARN |
| 封鎖 IP（418） | 請求太頻繁被暫時封鎖 | ERROR |
| 回應錯誤 | 交易所拒絕這個請求，例如不存在的幣種；會附上交易所的錯誤代碼 | WARN |
| 無法解析 | 回來的不是正常資料 | WARN |
| 其他 | 不屬於以上任何一種，通常是程式的 bug，會附上完整的堆疊 | ERROR |

逾時、無法連線多半是網路或交易所的問題，不是程式壞掉。**ERROR 等級、而且附有堆疊的才是需要修的地方**，請把那一段貼給開發者。

## 終端機裡還會看到的

像 `handshake failed … net_error -101` 這種行是 Chromium 網路層自己印的，程式攔不到，也不會寫進 log 檔。意思是加密連線建立到一半被中斷，通常跟同時間的逾時、無法連線是同一件事。
