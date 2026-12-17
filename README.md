# myDS410 — Synology DS410 (ppc853x / e500v2 / DSM 5.2) 自製套件與工具集

針對 **Synology DS410**（PowerPC Freescale MPC8533E / **e500v2**、Linux Kernel **2.6.32.12**、**DSM 5.2**）開發與交叉編譯的 5 套 SPK 與遠端 MCP 管理工具。

---

## 套件與工具總覽

| 資料夾 | 最新 SPK / 程式 | 主要語言 | 功能說明 |
|---|---|---|---|
| [`WireGuardServer/`](./WireGuardServer) | `WireGuardServer-ppc853x-1.0-0009.spk` | Rust + C + Shell + JS | 基於 `boringtun`（userspace）+ `wireguard-tools` 的僅 WireGuard VPN 伺服器與 DSM 網頁管理介面（含 QR Code、Peer 管理、NAT、DDNS 自動帶入） |
| [`WebTerminal/`](./WebTerminal) | `WebTerminal-ppc853x-1.0-0002.spk` | C + HTML/JS | 走 DSM 5000/5001 通道、免開 SSH Port 的網頁 root 終端機（含管理員群組驗證、SynoToken 防 CSRF） |
| [`HeicTools/`](./HeicTools) | `HeicTools-ppc853x-1.0-0006.spk` | C + C++ + WASM | 靜態編譯 `heif-dec` / `heif-info`，並整合 File Station **極速內嵌縮圖（0～1 秒）** 與 **瀏覽器端 WASM 原圖預覽** |
| [`MyDSFile/`](./MyDSFile) | `MyDSFile-ppc853x-1.0-0004.spk` | HTML/CSS/JS + PWA + WASM | 跨平台 File Station PWA（零常駐行程），支援手機手勢切圖、雙擊/雙指縮放、返回鍵導覽、HEIC 背景預載、影片縮圖、自動帶入 Domain 與 QR 碼安裝 |
| [`GeoIPUpdater/`](./GeoIPUpdater) | `GeoIPUpdater-ppc853x-1.0-0002.spk` | C + Python 3 + HTML/JS | 更新 DS410 防火牆 2016 舊版 `xt_geoip` 資料庫（支援全部 246 國或指定國家），含真實 Kernel 沙盒試載、`.orig-2016` 備份還原、原地 `iptables -R` 重載與自動排程 |
| [`ds410-mcp/`](./ds410-mcp) | `ds410_mcp.py` | Python 3 | 透過 WebTerminal + Synology QuickConnect / 區網讓 AI Agent（MCP）安全執行遠端維運指令 |

---

## DS410（e500v2 + Linux 2.6.32）共同踩坑紀錄

1. **PowerPC e500v2 沒有傳統 FPU，也不支援 `lwsync`**：
   - `e500v2` 使用 SPE 浮點指令，若編譯器發出傳統 PowerPC FPU 指令（`lfd`/`stfd`/`fadd` 等）或 POWER4+ 的 `lwsync`（`0x7c2004ac`），在實機上會直接 **`SIGILL`（Illegal instruction）**。
   - 解法：C/C++ 交叉編譯務必加上 `-msoft-float -mcpu=8548 -static -no-pie`，且連結 `libstdc++` / C++ 靜態庫後再用 `objdump -d` 檢查，將殘留的 `lwsync`（`0x7c2004ac`）二進位替換為 `sync`（`0x7c0004ac`）。
   - Rust 編譯需使用 `powerpc-unknown-linux-gnuspe`（或 muslsf）目標，並開啟 `+crt-static`。

2. **Linux 2.6.32 缺少現代 syscall（`clock_gettime64`、`O_PATH`）**：
   - 新版 musl libc（1.2+）預設呼叫 `clock_gettime64`（syscall 403）或 `open(..., O_PATH)`（給 `realpath` 使用），在 2.6.32 核心會回傳 `ENOSYS` 或 `EINVAL`，導致程式 panic（例如 `boringtun` 啟動時 `time.rs` panic）或 `realpath` 失敗。
   - 解法：使用 `-Wl,--wrap=__clock_gettime64 -Wl,--wrap=__clock_gettime` 轉接舊版 `gettimeofday` / `SYS_clock_gettime`。

3. **SPK 打包格式要求**：
   - 必須使用 GNU tar 格式（`tar --format=gnu --owner=0 --group=0`），且 `INFO` 與 `scripts/*` 不可含 Windows CRLF（`\r\n`），權限須為 `scripts/*` `755`、`INFO` `644`。
   - 有 UI 的套件需設定 `dsmuidir="app"`（或 `"ui"`）與 `dsmappname`，DSM 會自動建立 `/usr/syno/synoman/webman/3rdparty/<package>` 軟連結。

4. **DSM 5.2 CGI 安全驗證標準流程**：
   - 呼叫 `/usr/syno/synoman/webman/modules/authenticate.cgi` 只會驗證「是否有登入 DSM」並回傳帳號名稱，**不會檢查是否為管理員**。
   - 高權限 CGI（如 root 終端機、VPN 設定、GeoIP 防火牆更新）必須額外檢查該帳號是否為 `root`、`admin` 或屬於 `administrators` 群組，並強制 `POST` + `SynoToken` 驗證以防止 CSRF。

5. **Go 語言不支援 32-bit PowerPC（`e500v2`）**：
   - 像 `wireguard-go`、CrowdSec 等 Go 生態軟體無法直接編譯至 32-bit PowerPC，在 DS410 上應優先選用靜態 C（musl）、Rust（`gnuspe`）或純前端 WASM（將重運算移至瀏覽器端）。
