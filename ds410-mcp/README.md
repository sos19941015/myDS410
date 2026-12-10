# DS410 WebTerminal MCP Server

零外部相依（只使用 Windows 內建 Python 標準函式庫），透過 DSM HTTP/HTTPS 與 `WebTerminal` (`term.cgi`) 連線，讓 Agent 直接在 DS410 上執行指令。

## 註冊到 Antigravity (`mcp_config.json`)

在你的 Antigravity MCP 設定檔（通常位於 `~/.gemini/antigravity/mcp_config.json`）的 `mcpServers` 內加入：

```json
{
  "ds410": {
    "command": "python",
    "args": [
      "C:\\path\\to\\myDS410\\ds410-mcp\\ds410_mcp.py"
    ],
    "env": {
      "DS410_URL": "http://你的DS410內網IP:5000",
      "DS410_USER": "你的DSM管理員帳號",
      "DS410_PASS": "你的DSM密碼",
      "DS410_INSECURE": "1"
    }
  }
}
```

## 注意事項
1. `DS410_URL` 可填區網 IP、`http://10.10.0.1:5000`（WireGuard）、DDNS，或直接填 **`https://你的ID.tw2.quickconnect.to`**（程式會自動透過 Synology QuickConnect `Serv.php` 解析直連 IP 或中繼通道）。
2. DSM 套件中心必須已啟動 `WebTerminal`（停用時 `term.cgi` 權限為 `0000` 會拒絕連線）。
3. 修改 `mcp_config.json` 後，在 Antigravity 重新載入／重啟 MCP Server 即可使用 `ds410_exec` 工具。
