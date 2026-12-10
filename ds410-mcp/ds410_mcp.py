#!/usr/bin/env python3
"""
Zero-dependency stdio MCP server for Synology DS410 WebTerminal (term.cgi).
Supports direct LAN/WAN/WireGuard URLs AND Synology QuickConnect (*.quickconnect.to).
Reads DS410_URL, DS410_USER, DS410_PASS, and optional DS410_INSECURE=1 from env.
"""

import http.cookiejar
import json
import os
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request


class DS410Client:
    def __init__(self) -> None:
        self.raw_url = os.environ.get("DS410_URL", "").strip().rstrip("/")
        self.base_url = ""
        self.user = os.environ.get("DS410_USER", "")
        self.passwd = os.environ.get("DS410_PASS", "")
        self.insecure = os.environ.get("DS410_INSECURE", "1") == "1"
        self.syno_token = ""
        self.cwd = "/root"

        self.jar = http.cookiejar.CookieJar()
        self.ssl_ctx = ssl.create_default_context()
        if self.insecure:
            self.ssl_ctx.check_hostname = False
            self.ssl_ctx.verify_mode = ssl.CERT_NONE
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.jar),
            urllib.request.HTTPSHandler(context=self.ssl_ctx),
        )

    def _ensure_config(self) -> None:
        if not self.raw_url or not self.user or not self.passwd:
            raise RuntimeError(
                "Missing DS410_URL, DS410_USER, or DS410_PASS environment variables."
            )

    def _qc_post(self, host: str, payload: list) -> list:
        url = f"https://{host}/Serv.php"
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=data,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10, context=self.ssl_ctx) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    def _probe_dsm(self, candidate_url: str, timeout: float = 3.0) -> bool:
        try:
            url = f"{candidate_url}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=SYNO.API.Auth"
            req = urllib.request.Request(url, method="GET")
            with self.opener.open(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                return bool(data.get("success"))
        except Exception:
            return False

    def _resolve_quickconnect(self, qc_url: str) -> str:
        m = re.match(r"^https?://([^./]+)\.(?:[^/]+\.)?quickconnect\.to", qc_url, re.I)
        if not m:
            return qc_url
        qc_id = m.group(1)

        info_res = self._qc_post(
            "global.quickconnect.to",
            [
                {
                    "version": 1,
                    "command": "get_server_info",
                    "stop_when_error": False,
                    "stop_when_success": False,
                    "id": "dsm_portal_https",
                    "serverID": qc_id,
                },
                {
                    "version": 1,
                    "command": "get_server_info",
                    "stop_when_error": False,
                    "stop_when_success": False,
                    "id": "dsm_portal",
                    "serverID": qc_id,
                },
            ],
        )

        candidates: list[str] = []
        control_host = "global.quickconnect.to"
        for item in info_res if isinstance(info_res, list) else []:
            if item.get("errno") != 0:
                continue
            env = item.get("env") or {}
            if env.get("control_host"):
                control_host = env["control_host"]
            srv = item.get("server") or {}
            svc = item.get("service") or {}
            is_https = (item.get("id") == "dsm_portal_https") or (svc.get("port") == 5001)
            scheme = "https" if is_https else "http"
            port = svc.get("port") or (5001 if is_https else 5000)
            ext_port = svc.get("ext_port") or port

            for iface in srv.get("interface") or []:
                ip = iface.get("ip")
                if ip:
                    candidates.append(f"{scheme}://{ip}:{port}")
            ext = srv.get("external") or {}
            if ext.get("ip") and ext_port:
                candidates.append(f"{scheme}://{ext['ip']}:{ext_port}")
            if srv.get("ddns") and srv.get("ddns") != "NULL" and ext_port:
                candidates.append(f"{scheme}://{srv['ddns']}:{ext_port}")
            if svc.get("relay_dn") and svc.get("https_port"):
                candidates.append(f"https://{svc['relay_dn']}:{svc['https_port']}")
            if svc.get("https_ip") and svc.get("https_port"):
                candidates.append(f"https://{svc['https_ip']}:{svc['https_port']}")
            if svc.get("relay_ip") and svc.get("relay_port"):
                candidates.append(f"http://{svc['relay_ip']}:{svc['relay_port']}")
                candidates.append(f"https://{svc['relay_ip']}:{svc['relay_port']}")

        for c in dict.fromkeys(candidates):
            if self._probe_dsm(c, timeout=2.5):
                return c

        # Fallback to QuickConnect relay tunnel
        for portal_id in ("dsm_portal_https", "dsm_portal"):
            tun_res = self._qc_post(
                control_host,
                [
                    {
                        "version": 1,
                        "command": "request_tunnel",
                        "stop_when_error": False,
                        "stop_when_success": False,
                        "id": portal_id,
                        "serverID": qc_id,
                    }
                ],
            )
            for item in tun_res if isinstance(tun_res, list) else []:
                if item.get("errno") != 0:
                    continue
                svc = item.get("service") or {}
                rip = svc.get("relay_ip")
                rport = svc.get("relay_port")
                if rip and rport:
                    for scheme in ("http", "https"):
                        relay_url = f"{scheme}://{rip}:{rport}"
                        if self._probe_dsm(relay_url, timeout=6.0):
                            return relay_url

        raise RuntimeError(
            f"QuickConnect could not reach '{qc_id}' via direct IP or relay tunnel."
        )

    def _resolve_base_url(self) -> str:
        if self.base_url:
            return self.base_url
        if "quickconnect.to" in self.raw_url.lower():
            self.base_url = self._resolve_quickconnect(self.raw_url)
        else:
            self.base_url = self.raw_url
        return self.base_url

    def login(self) -> None:
        self._ensure_config()
        base = self._resolve_base_url()
        body = urllib.parse.urlencode(
            {"username": self.user, "passwd": self.passwd}
        ).encode("utf-8")
        req = urllib.request.Request(
            f"{base}/webman/login.cgi", data=body, method="POST"
        )
        with self.opener.open(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        if not data.get("success"):
            raise RuntimeError(f"DSM login failed: {data}")
        self.syno_token = data.get("SynoToken", "")

    def exec_cmd(self, cmd: str, cwd: str | None = None) -> dict:
        self._ensure_config()
        if not self.syno_token and not list(self.jar):
            self.login()

        target_cwd = cwd or self.cwd
        for attempt in range(2):
            base = self._resolve_base_url()
            qs = (
                f"?SynoToken={urllib.parse.quote(self.syno_token)}"
                if self.syno_token
                else ""
            )
            url = f"{base}/webman/3rdparty/WebTerminal/term.cgi{qs}"
            body = urllib.parse.urlencode({"cwd": target_cwd, "cmd": cmd}).encode(
                "utf-8"
            )
            headers = {"Content-Type": "application/x-www-form-urlencoded"}
            if self.syno_token:
                headers["X-SYNO-TOKEN"] = self.syno_token
            req = urllib.request.Request(url, data=body, headers=headers, method="POST")
            try:
                with self.opener.open(req, timeout=35) as resp:
                    res = json.loads(resp.read().decode("utf-8", errors="replace"))
                if res.get("cwd"):
                    self.cwd = res["cwd"]
                return res
            except urllib.error.HTTPError as e:
                if e.code == 403 and attempt == 0:
                    self.login()
                    continue
                err_body = e.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"HTTP {e.code}: {err_body}") from e
            except (urllib.error.URLError, TimeoutError):
                if attempt == 0:
                    self.base_url = ""
                    self.login()
                    continue
                raise

        raise RuntimeError("Failed to execute command after re-authentication.")


CLIENT = DS410Client()

TOOLS = [
    {
        "name": "ds410_exec",
        "description": (
            "Execute a shell command as root on Synology DS410 via WebTerminal "
            "(term.cgi). Preserves working directory across calls. Timeout is 25s."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "cmd": {
                    "type": "string",
                    "description": "Shell command to execute on DS410.",
                },
                "cwd": {
                    "type": "string",
                    "description": "Optional working directory (defaults to current cwd, initially /root).",
                },
            },
            "required": ["cmd"],
        },
    }
]


def send(msg: dict) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def handle_request(req: dict) -> None:
    method = req.get("method")
    req_id = req.get("id")
    params = req.get("params") or {}

    if method == "initialize":
        send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "ds410-webterminal", "version": "1.1.0"},
                },
            }
        )
    elif method == "notifications/initialized":
        return
    elif method == "ping":
        if req_id is not None:
            send({"jsonrpc": "2.0", "id": req_id, "result": {}})
    elif method == "tools/list":
        send({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS}})
    elif method == "tools/call":
        name = params.get("name")
        args = params.get("arguments") or {}
        if name != "ds410_exec":
            send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Unknown tool: {name}"},
                }
            )
            return
        try:
            res = CLIENT.exec_cmd(args["cmd"], args.get("cwd"))
            out = res.get("output", "")
            code = res.get("code", 0)
            cwd = res.get("cwd", "")
            text = f"[cwd: {cwd} | exit: {code}]\n{out}"
            send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": text}],
                        "isError": not res.get("success", False),
                    },
                }
            )
        except Exception as exc:
            send(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": f"Error: {exc}"}],
                        "isError": True,
                    },
                }
            )
    elif req_id is not None:
        send(
            {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32601, "message": f"Method not found: {method}"},
            }
        )


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        handle_request(req)


if __name__ == "__main__":
    main()
