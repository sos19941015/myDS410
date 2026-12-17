# GeoIPUpdater — DS410 防火牆全國家 GeoIP 資料庫安全更新器

Synology DS410（DSM 5.2-5967）內建的 `/usr/share/xt_geoip/*.iv4`（250 個國家／地區代碼）停留在 **2016 年 4 月**且官方不再更新。本套件可在 DS410 上安全、快速地將 **全部支援的 246 國或指定國家（如 `TW,JP,US`）** 更新至最新 GeoLite2（備援 DB-IP）IPv4 清單，並原地重載防火牆規則。

- 最新套件：`GeoIPUpdater-ppc853x-1.0-0002.spk`（90 KB，零常駐行程）

---

## 目錄結構

- `INFO`：DSM SPK 描述檔（`dsmuidir="app"`、`dsmappname="SYNO.SDS.GeoIPUpdater.Application"`）
- `src/`：
  - `geoip_csv2iv4.c`：靜態編譯的 e500v2 原生 C 轉換引擎，將全國家 CSV（~36 萬筆）依國家排序、合併相鄰區間、驗證嚴格遞增無重疊並輸出 Big-Endian `>II` `.iv4`（在 DS410 上全程不到 1 秒）
  - `geoip_cgi.c`：管理員專用 CGI（強制 `POST` + `authenticate.cgi` + `administrators` 群組驗證 + `SynoToken` 防 CSRF）
- `package/scripts/geoip_update.py`：下載（gzip ~2.4 MB）、驗證、Kernel 沙盒試載、備份、原子替換、原地重載與 `/etc/crontab` 排程管理
- `package/app/`：DSM 網頁管理介面（狀態總覽、沙盒試載 Dry-Run、一鍵更新、一鍵還原 2016 原版、每週／每月排程與即時日誌）
- `scripts/`：安裝／移除生命週期腳本（移除時自動清理 `/etc/crontab` 排程與軟連結）

---

## 安全防呆設計（絕不把人鎖在防火牆外）

1. **格式與內容防呆**：驗證全國家更新須 `>= 200` 國與 `>= 10 萬` 筆；含 `TW` 時必檢查中華電信（HiNet）與台灣大哥大指標網段是否存在。
2. **真實 Linux 2.6.32 Kernel 沙盒試載（`ZZ.iv4` + `GEOIP_VERIFY`）**：覆蓋任何正式檔案前，先將生成的 `TW.iv4` 與最大檔案（如 `US.iv4`）以暫存國碼 `ZZ.iv4` 載入未掛載的孤立鏈 `GEOIP_VERIFY`，確認實機 `libxt_geoip.so` + `xt_geoip.ko` 無錯誤載入後才允許動正式檔。
3. **永久備份與一鍵還原**：首次更新前將全部原廠 2016 `.iv4` 備份至 `/usr/share/xt_geoip/.orig-2016/`，隨時可在介面一鍵還原。
4. **原地重載（`iptables -R`）零中斷**：不清空整張防火牆，僅原地替換 `iptables` 中啟用中的 `-m geoip` 規則，全程不中斷 `lo`、`RELATED,ESTABLISHED`（QuickConnect）、區網與 WireGuard 連線。

---

## 踩坑紀錄

1. **DS410 的 `xt_geoip` 格式為 Big-Endian `>II`**：
   - PowerPC 為 Big-Endian 架構，`/lib/iptables/libxt_geoip.so` 直接讀取 `/usr/share/xt_geoip/%s.iv4`（非 `BE/` 子目錄），每筆 8 bytes `[start_u32, end_u32]`，且核心採二分搜尋，**必須嚴格遞增且不可重疊**。
2. **`firewalltool` 沒有 `--reload` 參數**：
   - DSM 5.2 的 `/usr/syno/bin/firewalltool` 僅支援 `-dump_rules` / `-reset` / `-checkrun`，因此改由讀取 `iptables-save -t filter` 精準定位規則編號並以 `iptables -R` 原地重載，既安全又不會中斷連線。
3. **DS410 的 `iptables -F/-X` 會把錯誤印到 `stdout`**：
   - 清理尚未建立的測試鏈 `GEOIP_VERIFY` 時，舊版 `iptables` 會將 `cannot find chain 'GEOIP_VERIFY'` 輸出至 **`stdout`**（而非 `stderr`），若不重導向 `stdout=DEVNULL` 會污染 CGI 的 JSON 回應。
4. **SynoCommunity Python 3.10 憑證路徑**：
   - 系統舊憑證庫可能無法驗證現代 GitHub TLS 憑證，腳本優先嘗試 `/etc/ssl/certs/ca-certificates.crt`，失敗時自動降級並以嚴格的筆數、區間與指標 ISP 驗證確保資料完整。
