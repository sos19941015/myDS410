#!/usr/bin/env python3
"""
GeoIPUpdater backend for Synology DS410 (Big-Endian ppc853x / Linux 2.6.32 / DSM 5.2).
Supports updating ALL ~250 countries on DS410 or any selected subset (e.g. TW,JP,US),
using a fast native C converter (geoip-csv2iv4), real kernel smoke-test (ZZ.iv4),
permanent .orig-2016 backup, atomic file replacement, and in-place `iptables -R` reload.
"""

import argparse
import datetime
import gzip
import ipaddress
import json
import os
import re
import shlex
import shutil
import ssl
import struct
import subprocess
import sys
import tempfile
import urllib.request

GEOIP_DIR = "/usr/share/xt_geoip"
BACKUP_DIR = "/usr/share/xt_geoip/.orig-2016"
LOG_FILE = "/var/log/geoip_updater.log"
CRONTAB_FILE = "/etc/crontab"
CSV2IV4_BIN = "/var/packages/GeoIPUpdater/target/bin/geoip-csv2iv4"

ALL_SOURCES = [
    ("GeoLite2 (sapics)", "https://raw.githubusercontent.com/sapics/ip-location-db/master/geolite2-country/geolite2-country-ipv4.csv"),
    ("DB-IP (sapics)", "https://raw.githubusercontent.com/sapics/ip-location-db/master/dbip-country/dbip-country-ipv4.csv"),
]

SANITY_TW_IPS = [
    ("HiNet-1", int(ipaddress.IPv4Address("1.160.0.1"))),
    ("HiNet-2", int(ipaddress.IPv4Address("114.32.0.1"))),
    ("TWM-Mobile", int(ipaddress.IPv4Address("49.216.0.1"))),
]


def log_msg(msg: str, log_lines: list[str] | None = None) -> None:
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    if log_lines is not None:
        log_lines.append(line)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def get_installed_countries() -> list[str]:
    if not os.path.isdir(GEOIP_DIR):
        return []
    ccs = []
    for fn in os.listdir(GEOIP_DIR):
        if re.fullmatch(r"[A-Z0-9]{2}\.iv4", fn):
            ccs.append(fn[:2])
    return sorted(ccs)


def get_active_geoip_rules() -> list[dict]:
    res = subprocess.run(["iptables-save", "-t", "filter"], capture_output=True, text=True)
    if res.returncode != 0:
        return []
    chain_counts: dict[str, int] = {}
    rules = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line.startswith("-A "):
            continue
        tokens = shlex.split(line)
        if len(tokens) < 3:
            continue
        chain = tokens[1]
        num = chain_counts.get(chain, 0) + 1
        chain_counts[chain] = num
        if "-m" in tokens and "geoip" in tokens:
            ccs = []
            for i, tok in enumerate(tokens):
                if i > 0 and tokens[i - 1] in ("--source-country", "--src-cc", "--destination-country", "--dst-cc"):
                    ccs.extend(c.strip().upper() for c in tok.split(",") if c.strip())
            rules.append({
                "chain": chain,
                "rule_num": num,
                "countries": sorted(set(ccs)),
                "args": tokens[2:],
                "raw": line,
            })
    return rules


def read_iv4_info(path: str) -> dict | None:
    if not os.path.isfile(path):
        return None
    st = os.stat(path)
    return {
        "bytes": st.st_size,
        "entries": st.st_size // 8,
        "mtime": datetime.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        "year": datetime.datetime.fromtimestamp(st.st_mtime).year,
    }


def iv4_contains_ip(path: str, ip_int: int) -> bool:
    data = open(path, "rb").read()
    lo, hi = 0, (len(data) // 8) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        s, e = struct.unpack_from(">II", data, mid * 8)
        if ip_int < s:
            hi = mid - 1
        elif ip_int > e:
            lo = mid + 1
        else:
            return True
    return False


def download_all_csv(dest_csv: str, log_lines: list[str]) -> str:
    contexts = []
    if os.path.isfile("/etc/ssl/certs/ca-certificates.crt"):
        contexts.append(("system-ca", ssl.create_default_context(cafile="/etc/ssl/certs/ca-certificates.crt")))
    else:
        contexts.append(("default-ca", ssl.create_default_context()))
    contexts.append(("unverified-ca", ssl._create_unverified_context()))

    last_err = None
    for name, url in ALL_SOURCES:
        for ctx_name, ctx in contexts:
            try:
                req = urllib.request.Request(
                    url,
                    headers={
                        "User-Agent": "DS410-GeoIPUpdater/1.0",
                        "Accept-Encoding": "gzip",
                    },
                )
                with urllib.request.urlopen(req, timeout=45, context=ctx) as resp:
                    enc = (resp.headers.get("Content-Encoding") or "").lower()
                    if enc == "gzip":
                        with gzip.GzipFile(fileobj=resp) as gz, open(dest_csv, "wb") as out:
                            shutil.copyfileobj(gz, out, 65536)
                    else:
                        with open(dest_csv, "wb") as out:
                            shutil.copyfileobj(resp, out, 65536)
                sz = os.path.getsize(dest_csv)
                if sz < 500_000:
                    raise ValueError(f"CSV unexpectedly small ({sz} bytes)")
                log_msg(f"Downloaded {name} ({sz} bytes, TLS={ctx_name})", log_lines)
                return name
            except Exception as e:
                last_err = e
                if ctx_name != "unverified-ca" and "CERTIFICATE_VERIFY_FAILED" in str(e):
                    continue
                log_msg(f"Source {name} failed ({ctx_name}): {e}", log_lines)
                break
    raise RuntimeError(f"All GeoIP sources failed: {last_err}")


def convert_csv_to_iv4(csv_path: str, out_dir: str, filter_ccs: list[str] | None) -> dict:
    if os.path.isfile(CSV2IV4_BIN) and os.access(CSV2IV4_BIN, os.X_OK):
        cmd = [CSV2IV4_BIN, csv_path, out_dir]
        if filter_ccs:
            cmd.append(",".join(filter_ccs))
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"geoip-csv2iv4 failed (rc={r.returncode}): {r.stderr.strip()}")
        return json.loads(r.stdout)

    # Pure-Python fallback (for local Windows/non-NAS testing)
    import socket
    os.makedirs(out_dir, exist_ok=True)
    allow = set(filter_ccs) if filter_ccs else None
    buckets: dict[str, list[tuple[int, int]]] = {}
    with open(csv_path, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            parts = line.strip().split(",")
            if len(parts) < 3:
                continue
            cc = parts[2].strip().upper()
            if len(cc) != 2 or not cc.isalpha():
                continue
            if allow is not None and cc not in allow:
                continue
            try:
                s = struct.unpack(">I", socket.inet_aton(parts[0]))[0]
                e = struct.unpack(">I", socket.inet_aton(parts[1]))[0]
            except OSError:
                continue
            if s <= e:
                buckets.setdefault(cc, []).append((s, e))

    counts = {}
    total_ranges = 0
    for cc, arr in sorted(buckets.items()):
        arr.sort()
        merged = []
        for s, e in arr:
            if merged and s <= merged[-1][1] + 1:
                if e > merged[-1][1]:
                    merged[-1] = (merged[-1][0], e)
            else:
                merged.append((s, e))
        buf = bytearray(len(merged) * 8)
        for i, (s, e) in enumerate(merged):
            struct.pack_into(">II", buf, i * 8, s, e)
        out_p = os.path.join(out_dir, f"{cc}.iv4")
        with open(out_p, "wb") as ofp:
            ofp.write(buf)
        counts[cc] = len(merged)
        total_ranges += len(merged)
    return {"countries": counts, "country_count": len(counts), "total_ranges": total_ranges}


def kernel_smoke_test_file(iv4_path: str, label: str, log_lines: list[str]) -> None:
    zz_file = os.path.join(GEOIP_DIR, "ZZ.iv4")
    if os.path.exists(zz_file):
        raise RuntimeError(f"Refusing to overwrite existing {zz_file}")
    chain = "GEOIP_VERIFY"
    try:
        shutil.copyfile(iv4_path, zz_file)
        os.chmod(zz_file, 0o644)
        subprocess.run(["iptables", "-F", chain], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["iptables", "-X", chain], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        r1 = subprocess.run(["iptables", "-N", chain], capture_output=True, text=True)
        if r1.returncode != 0:
            raise RuntimeError(f"iptables -N {chain} failed: {r1.stderr.strip()}")
        r2 = subprocess.run(
            ["iptables", "-A", chain, "-m", "geoip", "--source-country", "ZZ", "-j", "ACCEPT"],
            capture_output=True,
            text=True,
        )
        if r2.returncode != 0:
            raise RuntimeError(f"Kernel xt_geoip rejected {label}: {r2.stderr.strip()}")
        log_msg(f"Kernel smoke-test PASSED for {label} ({os.path.getsize(iv4_path)} bytes)", log_lines)
    finally:
        subprocess.run(["iptables", "-F", chain], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["iptables", "-X", chain], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if os.path.exists(zz_file):
            os.unlink(zz_file)


def reload_all_geoip_rules_inplace(log_lines: list[str]) -> int:
    rules = get_active_geoip_rules()
    if not rules:
        log_msg("No active geoip rules in iptables filter table; files updated on disk.", log_lines)
        return 0
    reloaded = 0
    for rule in rules:
        cmd = ["iptables", "-R", rule["chain"], str(rule["rule_num"])] + rule["args"]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"iptables -R {rule['chain']} #{rule['rule_num']} failed: {r.stderr.strip()}")
        log_msg(f"Reloaded in-place: {rule['chain']} #{rule['rule_num']} ({','.join(rule['countries'])})", log_lines)
        reloaded += 1
    return reloaded


def get_schedule_status() -> dict:
    if not os.path.isfile(CRONTAB_FILE):
        return {"schedule": "off", "line": ""}
    with open(CRONTAB_FILE, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            if "geoip_update.py" in line and not line.lstrip().startswith("#"):
                if "\t1\t*\t*" in line or " 1 * *" in line:
                    return {"schedule": "monthly", "line": line.strip()}
                if "\t*\t*\t0\t" in line or " * * 0 " in line:
                    return {"schedule": "weekly", "line": line.strip()}
                return {"schedule": "custom", "line": line.strip()}
    return {"schedule": "off", "line": ""}


def set_schedule(freq: str, countries: list[str] | None, log_lines: list[str]) -> dict:
    lines = []
    if os.path.isfile(CRONTAB_FILE):
        with open(CRONTAB_FILE, "r", encoding="utf-8", errors="ignore") as f:
            lines = [l for l in f.readlines() if "geoip_update.py" not in l]

    mode_args = f"--countries {','.join(countries)}" if countries else "--all"
    cmd = f"/usr/bin/python /var/packages/GeoIPUpdater/target/scripts/geoip_update.py {mode_args} --reload"
    if freq == "monthly":
        lines.append(f"0\t4\t1\t*\t*\troot\t{cmd}\n")
    elif freq == "weekly":
        lines.append(f"0\t4\t*\t*\t0\troot\t{cmd}\n")

    tmp = CRONTAB_FILE + ".geoip.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.writelines(lines)
    os.chmod(tmp, 0o644)
    os.replace(tmp, CRONTAB_FILE)
    subprocess.run(["killall", "-HUP", "crond"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    log_msg(f"Updated auto-schedule -> {freq} ({mode_args})", log_lines)
    return get_schedule_status()


def do_status() -> dict:
    installed = get_installed_countries()
    rules = get_active_geoip_rules()
    active_ccs = sorted({c for r in rules for c in r["countries"]})
    focus_ccs = sorted(set(["TW"] + active_ccs))

    updated_cnt = 0
    for cc in installed:
        info = read_iv4_info(os.path.join(GEOIP_DIR, f"{cc}.iv4"))
        if info and info["year"] >= 2020:
            updated_cnt += 1

    focus_info = {}
    for cc in focus_ccs:
        info = read_iv4_info(os.path.join(GEOIP_DIR, f"{cc}.iv4"))
        if info:
            focus_info[cc] = info

    backup_cnt = 0
    if os.path.isdir(BACKUP_DIR):
        backup_cnt = len([f for f in os.listdir(BACKUP_DIR) if f.endswith(".iv4")])
    if backup_cnt == 0 and os.path.isfile(os.path.join(GEOIP_DIR, "TW.iv4.orig")):
        backup_cnt = 1

    logs = []
    if os.path.isfile(LOG_FILE):
        with open(LOG_FILE, "r", encoding="utf-8", errors="ignore") as f:
            logs = [l.rstrip("\n") for l in f.readlines()[-60:]]

    return {
        "ok": True,
        "installed_countries_count": len(installed),
        "updated_countries_count": updated_cnt,
        "backup_count": backup_cnt,
        "active_rules": [{"chain": r["chain"], "rule_num": r["rule_num"], "countries": r["countries"]} for r in rules],
        "focus": focus_info,
        "schedule": get_schedule_status(),
        "logs": logs,
    }


def do_restore(reload_fw: bool, log_lines: list[str]) -> dict:
    restored = 0
    if os.path.isdir(BACKUP_DIR):
        for fn in sorted(os.listdir(BACKUP_DIR)):
            if not re.fullmatch(r"[A-Z0-9]{2}\.iv4", fn):
                continue
            src = os.path.join(BACKUP_DIR, fn)
            dst = os.path.join(GEOIP_DIR, fn)
            tmp = dst + ".tmp"
            shutil.copy2(src, tmp)
            os.chmod(tmp, 0o644)
            os.replace(tmp, dst)
            restored += 1

    legacy_tw = os.path.join(GEOIP_DIR, "TW.iv4.orig")
    if restored == 0 and os.path.isfile(legacy_tw):
        dst = os.path.join(GEOIP_DIR, "TW.iv4")
        tmp = dst + ".tmp"
        shutil.copy2(legacy_tw, tmp)
        os.chmod(tmp, 0o644)
        os.replace(tmp, dst)
        restored = 1

    if restored == 0:
        raise RuntimeError("No original 2016 backup found to restore.")

    log_msg(f"Restored {restored} original .iv4 file(s) from backup.", log_lines)
    reloaded = reload_all_geoip_rules_inplace(log_lines) if reload_fw else 0
    return {"ok": True, "action": "restore", "restored": restored, "reloaded_rules": reloaded, "messages": log_lines}


def do_update(all_mode: bool, req_countries: list[str] | None, dry_run: bool, reload_fw: bool, log_lines: list[str]) -> dict:
    installed = set(get_installed_countries())
    if all_mode:
        target_ccs = None  # convert all, then install intersection with installed (or all valid ISO2)
        mode_desc = "ALL countries"
    else:
        target_ccs = sorted({c.upper() for c in (req_countries or ["TW"]) if re.fullmatch(r"[A-Za-z]{2}", c)})
        if not target_ccs:
            raise ValueError("No valid 2-letter country codes specified.")
        mode_desc = ",".join(target_ccs)

    log_msg(f"Starting GeoIP {'DRY-RUN' if dry_run else 'UPDATE'} (mode={mode_desc})...", log_lines)

    tmpdir = tempfile.mkdtemp(prefix="geoip_upd_")
    try:
        csv_path = os.path.join(tmpdir, "all.csv")
        out_dir = os.path.join(tmpdir, "iv4")
        source_name = download_all_csv(csv_path, log_lines)
        summary = convert_csv_to_iv4(csv_path, out_dir, target_ccs)
        counts: dict[str, int] = summary["countries"]

        if all_mode:
            if summary["country_count"] < 200 or summary["total_ranges"] < 100_000:
                raise RuntimeError(
                    f"Sanity check failed: only {summary['country_count']} countries / {summary['total_ranges']} ranges"
                )
            apply_ccs = sorted(cc for cc in counts if not installed or cc in installed)
        else:
            apply_ccs = [cc for cc in target_ccs if cc in counts]
            missing = [cc for cc in target_ccs if cc not in counts]
            if missing:
                raise RuntimeError(f"Requested country code(s) not found in feed: {','.join(missing)}")

        # Sanity check TW whenever TW is included
        if "TW" in apply_ccs:
            tw_p = os.path.join(out_dir, "TW.iv4")
            if counts["TW"] < 200:
                raise RuntimeError(f"TW sanity failed: only {counts['TW']} ranges")
            for label, ip_int in SANITY_TW_IPS:
                if not iv4_contains_ip(tw_p, ip_int):
                    raise RuntimeError(f"TW sanity failed: {label} missing")
            log_msg(f"TW sanity check PASSED ({counts['TW']} ranges)", log_lines)

        # Kernel smoke-test on TW (if present) and the largest updated file
        if os.path.isdir(GEOIP_DIR):
            test_ccs = []
            if "TW" in apply_ccs:
                test_ccs.append("TW")
            largest_cc = max(apply_ccs, key=lambda c: counts[c])
            if largest_cc not in test_ccs:
                test_ccs.append(largest_cc)
            for cc in test_ccs:
                kernel_smoke_test_file(os.path.join(out_dir, f"{cc}.iv4"), f"{cc}.iv4", log_lines)

        if dry_run:
            log_msg(
                f"DRY-RUN PASSED: {len(apply_ccs)} countries ready ({sum(counts[c] for c in apply_ccs)} ranges). No live files modified.",
                log_lines,
            )
            return {
                "ok": True,
                "action": "dryrun",
                "source": source_name,
                "countries_ready": len(apply_ccs),
                "total_ranges": sum(counts[c] for c in apply_ccs),
                "tw_ranges": counts.get("TW"),
                "messages": log_lines,
            }

        # Permanent backup before first write
        os.makedirs(BACKUP_DIR, exist_ok=True)
        backed_up = 0
        legacy_tw = os.path.join(GEOIP_DIR, "TW.iv4.orig")
        tw_bk = os.path.join(BACKUP_DIR, "TW.iv4")
        if os.path.isfile(legacy_tw) and not os.path.exists(tw_bk):
            shutil.copy2(legacy_tw, tw_bk)
            backed_up += 1

        for cc in apply_ccs:
            live_p = os.path.join(GEOIP_DIR, f"{cc}.iv4")
            bk_p = os.path.join(BACKUP_DIR, f"{cc}.iv4")
            if os.path.isfile(live_p) and not os.path.exists(bk_p):
                shutil.copy2(live_p, bk_p)
                backed_up += 1
        if backed_up:
            log_msg(f"Backed up {backed_up} original file(s) to {BACKUP_DIR}", log_lines)

        # Atomic replacement
        for cc in apply_ccs:
            src_p = os.path.join(out_dir, f"{cc}.iv4")
            dst_p = os.path.join(GEOIP_DIR, f"{cc}.iv4")
            tmp_p = dst_p + ".tmp"
            shutil.copyfile(src_p, tmp_p)
            os.chmod(tmp_p, 0o644)
            os.replace(tmp_p, dst_p)

        log_msg(f"Atomically updated {len(apply_ccs)} .iv4 file(s) ({sum(counts[c] for c in apply_ccs)} total ranges)", log_lines)

        reloaded = 0
        if reload_fw:
            reloaded = reload_all_geoip_rules_inplace(log_lines)

        return {
            "ok": True,
            "action": "update",
            "source": source_name,
            "countries_updated": len(apply_ccs),
            "total_ranges": sum(counts[c] for c in apply_ccs),
            "tw_ranges": counts.get("TW"),
            "reloaded_rules": reloaded,
            "messages": log_lines,
        }
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def main() -> int:
    ap = argparse.ArgumentParser(description="DS410 All-Countries GeoIP Firewall Updater")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--all", action="store_true")
    ap.add_argument("--countries", default="")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--reload", action="store_true")
    ap.add_argument("--restore", action="store_true")
    ap.add_argument("--set-schedule", choices=("off", "weekly", "monthly"))
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    log_lines: list[str] = []
    try:
        if args.status:
            out = do_status()
        elif args.set_schedule:
            ccs = [c.strip().upper() for c in args.countries.split(",") if c.strip()] if args.countries and not args.all else None
            sched = set_schedule(args.set_schedule, ccs, log_lines)
            out = {"ok": True, "action": "schedule", "schedule": sched, "messages": log_lines}
        elif args.restore:
            out = do_restore(args.reload, log_lines)
        else:
            ccs = [c.strip().upper() for c in args.countries.split(",") if c.strip()] if args.countries else None
            all_mode = args.all or not ccs
            out = do_update(all_mode, ccs, args.dry_run, args.reload, log_lines)

        if args.json:
            print(json.dumps(out, ensure_ascii=False))
        else:
            for m in out.get("messages", []):
                print(m)
            if args.status:
                print(json.dumps(out, ensure_ascii=False, indent=2))
        return 0
    except Exception as e:
        log_msg(f"ERROR: {e}", log_lines)
        if args.json:
            print(json.dumps({"ok": False, "error": str(e), "messages": log_lines}, ensure_ascii=False))
        else:
            print(f"[ERR] {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
