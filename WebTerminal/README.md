# WebTerminal（DS410 免開 SSH 網頁 Root 終端機）

走 DSM 5000 / 5001 HTTP(S) 通道的網頁版 root 終端機套件，無須對外開放 Port 22 SSH，即可在 DSM 桌面視窗（或透過 `ds410-mcp`）安全操作 NAS。

- 最新套件：`WebTerminal-ppc853x-1.0-0002.spk`

---

## 目錄結構

- `INFO`：DSM SPK 描述檔（`dsmuidir="app"`、`dsmappname="SYNO.SDS.WebTerminal.Application"`）
- `scripts/`：安裝、升級、移除與啟停腳本
- `src/term_cgi.c`：核心 CGI 後端（靜態交叉編譯）
- `package/app/`：DSM 3rdparty 前端（`config`、`index.html`、`term.js`）

---

## 安全機制設計

1. **強制 `POST` + `SynoToken` 防 CSRF**：拒絕 `GET` 請求，並將前端帶入的 `SynoToken` 交給 `/usr/syno/synoman/webman/modules/authenticate.cgi` 驗證。
2. **嚴格管理員身分檢查**：取得 `authenticate.cgi` 回傳的帳號後，進一步檢查是否為 `admin` 或屬於 `administrators` 群組，一般 DSM 使用者帳號一律回傳 `403 Forbidden`。
3. **環境變數清理與絕對路徑**：重設危險環境變數，固定安全 `PATH`，並於 `25 秒` 超時後自動終止子行程避免卡死 CGI。
4. **前端操作便利性**：提供快捷按鈕、歷史指令（`↑`/`↓`）、與一般可選取複製的 `<pre>` 輸出視窗（避免部分終端元件拉選文字放開後無法複製的問題）。

---

## 踩坑紀錄

- **快速鍵與複製問題**：早期使用反白自動清除或特殊 PTY 渲染時，使用者拉選文字放開後選取會消失；改為標準可選取 `<pre>` 區塊 + 快捷指令列後可正常 Ctrl+C 複製。
- **SynoToken 傳遞**：經 QuickConnect 或 DSM iframe 呼叫 CGI 時，需同時支援 `X-SYNO-TOKEN` Header 與 Query String `SynoToken` 參數。
