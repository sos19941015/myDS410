# HeicTools（DS410 HEIC 解碼工具 + File Station 極速縮圖 & 瀏覽器 WASM 預覽）

為老舊的 **Synology DS410（e500v2 / DSM 5.2）** 加上完整的 `.heic` / `.heif` 支援：
- **NAS 端**：提供靜態編譯的 `heif-dec`、`heif-info`，並 hook File Station 的縮圖引擎，**只抽取 HEIC 內嵌的最小縮圖（0～1 秒/張）** 寫入 `@eaDir` 快取。
- **瀏覽器端**：雙擊或右鍵「HEIC 預覽 (WASM)」時，將原始 `.heic` 串流至瀏覽器，由 **本機內嵌的 `libheif-bundle.js`（WASM）** 解碼顯示原圖與轉存 JPG，**不消耗 DS410 CPU、不在 NAS 產生大 JPG**。

- 最新套件：`HeicTools-ppc853x-1.0-0006.spk`

---

## 目錄結構

- `INFO`：DSM SPK 描述檔
- `scripts/`：`postinst`（自動備份為 `.heic-orig` 後掛載 hook）與 `postuninst`（完整從 `.heic-orig` 還原系統）
- `src/`：
  - `heic_thumb_dec.c`：呼叫 `libheif` 列舉所有內嵌 thumbnail，挑選像素面積最小者解碼輸出 JPEG（無內嵌縮圖時才退回主圖）
  - `heic_convert_wrapper.c`：`/usr/syno/bin/convert` 攔截器（偵測 `.heic`/`.heif` 轉交 `heic-thumb-dec`，其餘格式直接 `execv` 原版 `/usr/bin/convert`）
  - `heic_thumb_cgi.c`：`/usr/syno/synoman/webapi/FileStation/file_thumb.cgi` 攔截器（通過 `authenticate.cgi` 後直接生成並快取 `@eaDir` 縮圖；非 HEIC 交回原廠 CGI）
- `ui/`：
  - `config`：註冊 `SYNO.SDS.HeicViewer.Application` 與 `fb_extern`（雙擊與右鍵「HEIC 預覽 (WASM)」）
  - `HeicViewer.js`、`viewer.html`、`libheif-bundle.js`（自託管 WASM 預覽器）

---

## 踩過的坑（實測紀錄）

1. **`libstdc++` 夾帶 `lwsync` 導致 e500v2 `SIGILL`**：
   - 雖然編譯參數已加 `-msoft-float -mcpu=8548`，但交叉編譯工具鏈預先編好的 `libstdc++.a` 仍含 `346` 條 `lwsync`（`0x7c2004ac`）。
   - 解法：編譯完成後用 Python 掃描二進位檔，將所有 `0x7c2004ac` 替換成 `0x7c0004ac`（`sync`），再用 `objdump -d` 驗證 `lwsync=0, classic_fpu=0`。

2. **多張影像 HEIC（Live Photo）檔名後綴**：
   - `heif-dec` 遇到內含 2 張影像的 HEIC 時不會寫入 `out.jpg`，而是寫成 `out-1.jpg`、`out-2.jpg`；另外 `heif-dec` 預設會印出狀態訊息到 `stdout`，會污染 `convert ... jpg:-` 管線。
   - 解法：改寫專用的 `heic_thumb_dec.c` 直接呼叫 `libheif` API 並只輸出單一指定 JPEG 檔，且在 wrapper 中將子行程 `stdout` 重導向 `/dev/null`。

3. **只修 `FileBrowserUtil.js` 與 `FileBrowser.js` 的 `defaultSupportExt` 沒有效**：
   - `FileBrowser.js` 實際上優先使用 `SYNO.SDS.Config.FnMap["SYNO.SDS.PhotoViewer.Application"].config.fb_extern[0].file || this.defaultSupportExt`。
   - 解法：在 `postinst` 中把 `fb_extern[0].file` 改寫為 `fb_extern[0].file.concat(["heic","heif"])`，既保留 PhotoViewer 原設定不搶雙擊事件，又讓 File Station 主動請求 HEIC 縮圖。

4. **原廠 `file_thumb.cgi` 對 HEIC 永遠回傳 404（兩個原因）**：
   - 第一關：程式內寫死了 30 種圖片與 41 種影片副檔名白名單。
   - 第二關：就算用 `LD_PRELOAD` 搭配 `GLIBC_2.0` symbol version 繞過白名單，後續仍會呼叫 2016 年版的 `libexiv2.so.9`（`Exiv2::ImageFactory::open`），因不認識 HEIC 而拋出例外回傳 404。
   - 解法：`heic_thumb_cgi.c` 在偵測到 `.heic`/`.heif` 時不經過舊版 `file_thumb.cgi`，直接以 `authenticate.cgi` 驗證登入後由 `heic-thumb-dec` + `convert` 產出並快取至 `@eaDir`。

5. **全圖解碼 vs 最小內嵌縮圖速度差異**：
   - 在 DS410 實測 3 張 iPhone HEIC（12MP / 24MP）：解碼完整主圖需 **11～19 秒/張**；改用 `heic-thumb-dec` 抽最小內嵌縮圖（`240×320` / `312×416`）後，實測降至 **0～1 秒/張**。

6. **手機端 DS file App 限制**：
   - DSM `filestation.api` 僅有單一縮圖端點 `SYNO.FileStation.Thumb`，而 DS file App 在連線 DSM 5.2 時於客戶端即跳過 `.heic` 不發出縮圖請求。手機建議直接用瀏覽器開 DSM File Station（一樣有縮圖 + WASM 預覽），或透過 SMB / WebDAV 搭配支援 HEIC 的檔案 App 瀏覽。
