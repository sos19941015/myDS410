# Synology DS410 (ppc853x / e500v2) 純 WireGuard Server 移植與踩坑紀錄

本文件記錄將 Synology `VPNCenter-ppc853x-1.2-2456.spk` 逆向分析後，改裝為純 WireGuard Server 套件（`WireGuardServer-ppc853x-1.0-0009.spk`）的完整環境建置、技術選型與實機除錯踩坑紀錄。

---

## 一、目標設備與系統限制（實測自原版 SPK ELF）

| 項目 | 規格 / 實測值 | 備註 |
| :--- | :--- | :--- |
| 機型 / 平台 | Synology DS410 (`ppc853x`) | 512 MB RAM |
| CPU | Freescale MPC8533E (**PowerPC e500v2**, 32-bit Big-Endian, Book E) | **無傳統 FPU (`f0-f31`)、不支援 `lwsync`**，具備 SPE 擴充 |
| ELF ABI | `Tag_GNU_Power_ABI_FP = 2` (Soft-Float), `Vector = 3` (SPE) | 原版套件以 GCC 4.3.2 編譯 |
| Linux Kernel | **2.6.32**（Synology DSM 5.2 客製化核心） | 內建 `/lib/modules/tun.ko` 與 `iptables` `MASQUERADE` |
| 系統 C 函式庫 | **glibc 2.4** | 極舊，現代 glibc 動態執行檔無法執行 |
| Shell 環境 | BusyBox `sh` / `awk` / 舊版 `iptables` | 不支援 `iptables -C`、`awk -F'\t'` 行為與 GNU awk 不同 |

---

## 二、WireGuard Repository 選型

- ❌ `wireguard-linux`（需 Kernel ≥ 5.6 / 5.4.y）與 `wireguard-linux-compat`（需 Kernel ≥ 3.10）：DS410 為 Linux 2.6.32，無法編譯核心模組。
- ❌ `wireguard-go`：官方 Go (`gc`) **不支援 32-bit PowerPC (`GOARCH=ppc`)**；改用 `gccgo` 則卡在 GCC 9+ 移除 `powerpcspe` 與舊版 `gccgo` 編不過現代 `wireguard-go`。
- ❌ `wireguard-rs`（zx2c4）：已停更且上游標記未完成／不安全。
- ✅ **最終採用（Userspace `/dev/net/tun` 方案）**：
  - **`cloudflare/boringtun`（純 Rust 去 `ring` 修補版）**：資料面加解密與 TUN 封包轉發，靜態編譯約 1.2 MB，低記憶體佔用。
  - **`wireguard-tools`（僅 `wg`）**：純 C 靜態編譯約 195 KB，透過 UAPI Unix Socket (`/var/run/wireguard/wg0.sock`) 控制介面與查詢狀態。
  - **自製 `wg.cgi`（setuid-root 靜態 C 執行檔，66 KB）+ `wg-easy` 風格前端 UI（含離線 QR Code）**。

---

## 三、開發與測試環境（WSL2 Ubuntu 24.04）

### 1. 主機與基礎套件
- OS：Windows 11 + **WSL2 Ubuntu 24.04.4 LTS**
- 安裝套件：
  ```bash
  sudo apt-get update && sudo apt-get install -y build-essential qemu-user-static pkg-config
  ```

### 2. PowerPC 32-bit Soft-Float musl 交叉工具鏈
- 下載來源：`https://musl.cc/powerpc-linux-muslsf-cross.tgz`（GCC 11.2.1 + musl 1.2.x）
- 選擇 `muslsf` 靜態 non-PIE 連結的原因：
  - 徹底擺脫 DS410 系統過舊的 `glibc 2.4` 與現代 glibc 的 `FATAL: kernel too old` 檢查。
  - 經 `objdump` 驗證，其 `libc.a` 內含 **0 個 `lwsync`** 與 **0 個傳統 FPU 指令**。

### 3. Rust 交叉編譯環境
- Toolchain：`rustup` **Nightly** + `rust-src`（使用 `-Z build-std=std,panic_abort -Z json-target-spec` 從原始碼編譯 `core`/`std`）。
- 自訂目標規格 `powerpc-e500v2-linux-muslsf.json` 重點設定：
  ```json
  {
    "abi": "spe",
    "arch": "powerpc",
    "cpu": "e500",
    "env": "musl",
    "features": "+msync,+spe",
    "rustc-abi": "powerpc-spe",
    "panic-strategy": "abort",
    "dynamic-linking": false,
    "position-independent-executables": false,
    "static-position-independent-executables": false,
    "pre-link-args": {
      "gnu-cc": ["-m32", "-static", "-no-pie", "-msoft-float", "-mcpu=8548"]
    }
  }
  ```

### 4. 本地驗證工具（部署前必跑）
1. **指令集稽核（確保無 `SIGILL` 地雷）**：
   ```bash
   powerpc-linux-muslsf-objdump -d <binary> | grep -Ec '\blwsync\b'
   powerpc-linux-muslsf-objdump -d <binary> | grep -Ec '\b(lfd|stfd|lfs|stfs|fadd|fsub|fmul|fdiv|fmadd|fmr|fcmpu)\b'
   ```
   三個產出執行檔（`boringtun-cli`、`wg`、`wg.cgi`）皆驗證為 **0**。
2. **QEMU e500v2 指令模擬與系統呼叫追蹤**：
   ```bash
   qemu-ppc-static -cpu e500v2 ./wg --version
   qemu-ppc-static -cpu e500v2 ./wg genkey
   qemu-ppc-static -strace -cpu e500v2 ./boringtun-cli --foreground --threads 1 --disable-drop-privileges --disable-multi-queue -v debug wg0
   ```

---

## 四、實戰踩坑紀錄與解法

### 坑 1：PowerPC e500v2 不支援 `lwsync` 與傳統 FPU（`SIGILL`）
- **現象**：標準 PowerPC32 工具鏈會產生傳統 FPU（`lfd`/`stfd`）與 `lwsync` 記憶體屏障指令，在 Book E e500v2 上會直接觸發 `Illegal Instruction`。
- **解法**：C 程式一律加 `-msoft-float -mcpu=8548 -static -no-pie`；Rust 目標啟用 `+msync,+spe` 並指定 `cpu: "e500"`。

### 坑 2：`boringtun` 依賴 `ring` 無法編譯給 32-bit PowerPC
- **現象**：`ring 0.17` 依賴特定架構組合語言，不支援 32-bit PowerPC。
- **解法**：檢查後發現 `boringtun` 僅在 `noise/session.rs`、`noise/handshake.rs`、`noise/rate_limiter.rs` 三處使用 `ring::aead` 與 `ring::constant_time`，且 `Cargo.toml` 本身已有純 Rust `chacha20poly1305`。直接移除 `ring` 並改用 `chacha20poly1305` + 常數時間 XOR 比對函式。

### 坑 3：`tun_linux.rs` 寫死 x86 的 `TUNSETIFF` ioctl 常數
- **現象**：`boringtun` 寫死 `const TUNSETIFF: u64 = 0x4004_54ca;`（x86/ARM 值），但在 **PowerPC Linux** 上 `_IOC_WRITE` 定義不同，實測標頭確認 PowerPC 的 `TUNSETIFF` 為 **`0x8004_54ca`**。
- **解法**：在 `tun_linux.rs` 加上 `#[cfg(any(target_arch = "powerpc", target_arch = "powerpc64"))]` 使用 `0x8004_54ca`。

### 坑 4：Linux 2.6.32 不支援 `IFF_MULTI_QUEUE`
- **現象**：`boringtun` 開啟 TUN 時帶入 `IFF_MULTI_QUEUE`（Linux 3.8+ 才加入），在 2.6.32 會回傳 `EINVAL`。
- **解法**：在 `tun_linux.rs` 中若第一次 `ioctl(TUNSETIFF)` 失敗，自動降級以 `IFF_TUN | IFF_NO_PI` 重試；啟動參數固定加 `--threads 1 --disable-multi-queue`（同時配合單核 DS410）。

### 坑 5：Rust 自訂 musl target 連結失敗三連發
1. **`cannot find -lunwind`**：將工具鏈內的 `libgcc_eh.a` 建立軟連結為 `libunwind.a`。
2. **`cannot find entry symbol _start`（產出 556 bytes 執行檔、QEMU 立刻 Segfault）**：自訂 JSON 移除 `"crt-objects-fallback": "musl"`，讓 GCC 自動帶入 `crt1.o` / `crti.o`。
3. **`undefined reference to _restgpr_*_x`**：Rust 傳遞 `-nodefaultlibs` 漏掉 `libgcc.a`，加上 `RUSTFLAGS="-C link-arg=-lgcc"` 解決。

### 坑 6：`boringtun-cli` 內建 `Daemonize` 死鎖 + DSM 套件中心卡在「啟動中...」
- **現象**：`1.0-0001` 安裝後套件中心永久卡在「啟動中...」。
- **原因**：
  1. `boringtun-cli` 在 `Daemonize::execute()`（`fork`）**之前**就建立了 `tracing_appender::non_blocking` 背景執行緒，在 Linux 2.6.32 + musl 下容易發生多執行緒 fork 死鎖，且父行程未關閉 `sock1` 導致 `sock2.recv()` 永久阻塞。
  2. DSM `synopkg` 會等待啟動腳本的 `stdout/stderr` pipe 關閉，背景程序未重定向會拉住 pipe。
- **解法**：`wireguard.sh` 改用 `boringtun-cli --foreground ... </dev/null >>/var/log/wireguard.log 2>&1 &`，完全繞過 `Daemonize` 並切斷所有標準輸出入 FD；同時在等待 socket 迴圈中每秒檢查 PID 是否存活以快速失敗。

### 坑 7：`sleepyinstant/unix.rs` 使用 `CLOCK_BOOTTIME` 在 2.6.32 失敗
- **現象**：`boringtun` 的 `sleepyinstant/unix.rs` 呼叫 `clock_gettime(CLOCK_BOOTTIME)`（Linux 2.6.39+ 才支援），在 2.6.32 會回傳 `EINVAL`。
- **解法**：改為 Linux 2.6.32 原生支援的 `ClockId::CLOCK_MONOTONIC`。

### 坑 8（最隱蔽）：`musl 1.2` 的 `time64` syscall `#403` 撞到 Synology 2.6.32 自訂 syscall
- **現象**：`boringtun-cli` 在實機 DS410 成功建立 `wg0` 與 `wg0.sock` 後，隨即在 `std/src/sys/pal/unix/time.rs:107` panic：`Os { code: 22, kind: InvalidInput, message: "Invalid argument" }`。
- **原因**：`musl 1.2` 實作 `__clock_gettime64` 時會先嘗試 Linux 5.1+ 的 **syscall `#403`**，並預期舊核心回傳 `-ENOSYS (-38)` 才降級到 **syscall `#246` (`clock_gettime`)**。但 Synology 修改過的 2.6.32 核心在 300～410 號段註冊了自己的 `SYNO*` 系統呼叫，導致 `#403` 回傳 **`-EINVAL (-22)`**，使 `musl` 誤判參數錯誤而沒有降級！
- **解法**：撰寫 C 相容層 `compat_2632.c`，以連結器旗標 `-Wl,--wrap=__clock_gettime64 -Wl,--wrap=__clock_gettime -Wl,--wrap=__timerfd_settime64` 攔截 `musl` 內部的 64-bit 時間函式，直接用 PowerPC `sc` 呼叫 Linux 2.6.32 原生 **syscall `#246` (`clock_gettime`)** 與 **`#311` (`timerfd_settime`)**，並透過 `qemu-ppc-static -strace` 驗證輸出已變為 `clock_gettime(...)` 而非 `clock_gettime64(...)`。

### 坑 9：DSM 5.2 主選單 UI 不顯示 & CGI `Unauthorized`
- **UI 不顯示**：DSM 5.2 主選單 App 必須採用與 `VPNCenter` 相同的原生 ExtJS 格式（`app/config` 內指定 `"wg.js": { "SYNO.SDS.WireGuard.Instance": { "type": "app", "appWindow": "SYNO.SDS.WireGuard.MainWindow" } }`，並在 `wg.js` 繼承 `SYNO.SDS.AppInstance` 與 `SYNO.SDS.AppWindow`），不可用 `.url` + `legacy`。
- **CGI `Unauthorized`**：DSM 5.2 的驗證程式位於 **`/usr/syno/synoman/webman/modules/authenticate.cgi`**（不是 `/webman/authenticate.cgi`），且前端請求需從 `window.parent.SYNO.SDS.Session.SynoToken` 取出 CSRF Token 帶在 `X-SYNO-TOKEN` header 與 query string 中。

### 坑 10：DSM 5.2 BusyBox `awk -F'\t'` 與 `iptables -C` 相容性
- **現象**：新增 Client 後日誌已顯示 `Peer added`，但 Web UI 沒顯示清單。
- **原因**：DSM 5.2 BusyBox 的 `awk -F'\t'` 解析 `wg show wg0 dump` 異常，導致 JSON 中未加引號的數值欄位出現空值／非數字，`JSON.parse()` 失敗。
- **解法**：改用 `grep -F` + `cut -f` 切欄並以 `tr -cd '0-9'` 強制淨化所有數值欄位；防火牆規則移除 `iptables -C`，改用 `iptables -D ... 2>/dev/null || true; iptables -A ...`。

---

## 五、版本演進總覽

| 版本 | 主要變更 |
| :--- | :--- |
| `1.0-0001` | 初版：靜態 `boringtun-cli`（純 Rust + PowerPC `TUNSETIFF` + 2.6.32 `IFF_MULTI_QUEUE` 降級）+ `wg` + `wg.cgi` |
| `1.0-0002` | 改為 `--foreground` 背景執行修正 `Daemonize` 死鎖與 `synopkg` 卡死；UI 加入日誌檢視；移除 `iptables -C` |
| `1.0-0003` | 修正 `sleepyinstant/unix.rs` 的 `CLOCK_BOOTTIME` → `CLOCK_MONOTONIC` |
| `1.0-0004` | 加入 `--remap-path-prefix` 縮短 panic 路徑以利無 SSH 檢視日誌定位 `time.rs:107` |
| `1.0-0005` | 加入 `compat_2632.c` 攔截 `__clock_gettime64` / `__timerfd_settime64` 直接走 syscall `#246`/`#311` → **DS410 實機成功啟動 `wg0`！** |
| `1.0-0006` | 比照 `VPNCenter` 實作原生 DSM 5.2 ExtJS 視窗（`wg.js` + `app/config`） |
| `1.0-0007` | 修正 DSM 5.2 `modules/authenticate.cgi` 路徑與 `SynoToken` 傳遞 |
| `1.0-0008` | 全面改版為 `wg-easy` 風格 UI（Clients / Settings / Logs、Toggle 開關、離線 QR Code、完整 `WG_*` 參數） |
| `1.0-0009` | 修正 BusyBox `awk` JSON 破損問題（改用 `cut -f` + 純數字過濾）並加入 `/etc/ddns.conf` 自動帶入 `WG_HOST` |
