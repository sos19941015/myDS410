# MyDSFile (PWA) — 跨平台 File Station 網頁 App（支援 HEIC 縮圖與 WASM 原圖）

為 **Synology DS410（DSM 5.2）** 打造的純靜態跨平台 PWA（Progressive Web App），可直接在手機（iOS / Android）與電腦安裝至主畫面，解決官方 `DS file` App 連線 DSM 5.2 時不支援 `.heic` 縮圖與預覽的限制。

- 最新套件：`MyDSFile-ppc853x-1.0-0001.spk`（470 KB，純靜態檔案、零 NAS 常駐行程）

---

## 功能亮點

1. **直接復用 DSM 原生 WebAPI（同源免 CORS）**：
   - `/webman/login.cgi` 登入與既有瀏覽器 Session 自動接續（零 hardcode 帳密）。
   - `/webapi/FileStation/` 支援共享目錄列舉、網格／清單切換、即時篩選、多檔上傳、下載、建資料夾、重新命名與刪除。
2. **原生支援 HEIC 縮圖 + 瀏覽器端 WASM 原圖**：
   - 搭配 `HeicTools` 套件後，清單即可直接顯示 0～1 秒抽取的 HEIC 縮圖。
   - 點開 `.heic` / `.heif` 時由手機或電腦瀏覽器以自託管 `libheif-bundle.js`（WASM）解碼原圖，支援「轉存 JPG」與「下載原檔」，**算力留在客戶端、不吃 DS410 CPU**。
3. **影片串流與燈箱**：支援 `.mp4` / `.mov` 等 `<video controls playsinline>` 串流播放與上下張切換。
4. **PWA 安裝支援**：內附 `manifest.json` 與 `sw.js`（Service Worker 快取靜態外殼、放行 `/webapi/`）。

---

## 安裝與手機使用方式

1. 於 DSM **套件中心 → 手動安裝** `MyDSFile-ppc853x-1.0-0001.spk`。
2. 電腦或手機瀏覽器開啟：`https://<你的QuickConnect網址>/webman/3rdparty/MyDSFile/index.html`（或由 DSM 主選單點擊 **MyDSFile (PWA)**）。
3. 手機開啟後：
   - **iOS Safari**：分享 → **加入主畫面**。
   - **Android Chrome**：選單 `⋮` → **安裝應用程式**。

---

## 踩坑與架構筆記

- **為何要以 SPK 部署在 NAS 上（而非放外部靜態主機）？**  
  瀏覽器受限於同源政策（CORS），DSM 5.2 預設不開放外部網域存取 `/webapi/`。放進 NAS `/webman/3rdparty/MyDSFile/` 後可直接使用 QuickConnect 的有效 HTTPS 憑證，免 CORS、免第三方中繼伺服器，即可正常註冊 Service Worker 並安裝為 PWA。
- **表單自動填入**：`index.html` 使用標準 `autocomplete="username"` 與 `autocomplete="current-password"`，瀏覽器會自動帶入同網域 DSM 密碼管理員紀錄，程式碼中無任何硬編碼帳密。
