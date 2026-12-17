# MyDSFile (PWA) — 跨平台 File Station 網頁 App（支援 HEIC 縮圖、WASM 原圖與手機手勢）

為 **Synology DS410（DSM 5.2）** 打造的純靜態跨平台 PWA（Progressive Web App），可直接在手機（iOS / Android）與電腦安裝至主畫面，解決官方 `DS file` App 連線 DSM 5.2 時不支援 `.heic` 縮圖與預覽的限制。

- 最新套件：`MyDSFile-ppc853x-1.0-0004.spk`（490 KB，純靜態檔案、零 NAS 常駐行程）

---

## 功能亮點

1. **直接復用 DSM 原生 WebAPI（同源免 CORS）**：
   - `/webman/login.cgi` 登入與既有瀏覽器 Session 自動接續（零 hardcode 帳密）。
   - `/webapi/FileStation/` 支援共享目錄列舉、網格／清單切換、即時篩選、多檔上傳、下載、建資料夾、重新命名與刪除。
2. **手機與看圖體驗優化（`1.0-0002`）**：
   - **返回鍵導覽（History API）**：網址 Hash 記住目前資料夾與燈箱狀態，手機按返回鍵先關燈箱、再回上一層資料夾（不直接退出 App），頂部另有 `←` 返回鍵。
   - **完整手勢與鍵盤支援**：左右滑動切圖、下滑關閉燈箱、雙擊縮放（`1x ↔ 2.5x`）、雙指捏合／滾輪縮放（`1x～5x`）、放大後拖曳平移、單點圖片隱藏上下工具列、鍵盤 `←`/`→`/`Esc`/`+`/`-`/`0`。
   - **HEIC WASM 智慧背景預載＋LRU 快取**：重用單一 `libheif` WASM 實例，背景靜默預載上下張照片（保留最近 5 張 JPEG Blob 快取、快滑自動 `AbortController` 取消舊任務），切到下一張 HEIC 即可秒開。
3. **DSM 桌面整合與一鍵手機安裝引導（`1.0-0003`）**：
   - 以標準 `SYNO.SDS.AppWindow`（`mydsfile.js`）整合至 DSM 主選單，點開自動帶入 `SynoToken` 與目前完整 Domain（`location.origin + /webman/3rdparty/MyDSFile/index.html`）。
   - 內建「新分頁獨立開啟」、「複製完整網址」、本機產生 **手機掃碼 QR Code**（`qrcode.js`）、HTTPS/HTTP 狀態提示，以及 Chrome/Edge `beforeinstallprompt` 原生安裝按鈕。
4. **PWA 離線快取策略（`mydsfile-v4`）**：HTML/JS/CSS 採 Network-First（升級 SPK 立即生效）、`libheif-bundle.js` 與圖示採 Cache-First。
5. **影片縮圖修正（`1.0-0004`）**：影片（`.MOV`/`.MP4` 等）優先請求 `size=medium`（失敗自動退回 `large`），完整顯示 `@eaDir` 內的 `SYNOPHOTO_THUMB_M.jpg` / `XL.jpg`。

---

## 安裝與手機使用方式

1. 於 DSM **套件中心 → 手動安裝** `MyDSFile-ppc853x-1.0-0004.spk`（升級後按 Ctrl+F5 重新整理 DSM 網頁）。
2. 從 DSM 主選單點開 **MyDSFile (PWA)**，直接用手機掃描介面中的 **QR Code** 或點擊 **「新分頁獨立開啟」**。
3. 手機開啟完整網址後：
   - **iOS Safari**：分享 → **加入主畫面**。
   - **Android Chrome**：選單 `⋮` → **安裝應用程式**（或點介面內「一鍵安裝成 App」）。

---

## 踩坑與架構筆記

- **影片（`.MOV`）縮圖請求 `size=small` 會回傳 404**：DSM 索引器只會替影片產生 `SYNOPHOTO_THUMB_M.jpg` 與 `SYNOPHOTO_THUMB_XL.jpg`（沒有 `S`），而 `file_thumb.cgi` 收到 `size=small` 時不會向上退回 `M`。影片改請求 `size=medium`（並於失敗時退回 `large`）即可正常顯示。
- **DSM 5.2 主選單 `.url` 相對路徑無法開啟**：`"type": "url"` 搭配相對路徑在 DSM 5.2 / QuickConnect 下容易被阻擋或無法啟動，改為標準 `"type": "app"`（`SYNO.SDS.AppWindow` + `iframe`）並在頂部提供自動組好的完整 Domain 連結與 QR Code 即可穩定運作。
- **為何要以 SPK 部署在 NAS 上（而非放外部靜態主機）？**  
  瀏覽器受限於同源政策（CORS），DSM 5.2 預設不開放外部網域存取 `/webapi/`。放進 NAS `/webman/3rdparty/MyDSFile/` 後可直接使用 QuickConnect 的有效 HTTPS 憑證，免 CORS、免第三方中繼伺服器。
- **表單自動填入**：`index.html` 使用標準 `autocomplete="username"` 與 `autocomplete="current-password"`，瀏覽器會自動帶入同網域 DSM 密碼管理員紀錄，程式碼中無任何硬編碼帳密。
