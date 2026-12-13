#!/usr/bin/env python3
"""Antigravity MCP App server for Google Colab NVIDIA GPU monitoring & cost control.

Exposes:
  - `open_colab_dashboard` (side pane + global sidebar MCP App entrypoint)
  - `colab_usage_summary` (model-callable usage & active VM check)
  - App-only monitoring & safety tools (`colab_get_status`, `colab_get_session_log`,
    `colab_probe_gpu`, `colab_list_files`, `colab_download_file`, `colab_open_local`,
    `colab_stop_session`, `colab_stop_all`, `colab_session_url`,
    `colab_save_settings`, `colab_check_update`, `colab_clear_history`).
"""
from __future__ import annotations

import glob
import json
import os
import re
import shutil
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from fastmcp import FastMCP
from mcp.types import CallToolResult, TextContent, ToolAnnotations

APP_URI = "ui://colab-gpu/dashboard.html"
SERVER_DIR = Path(__file__).resolve().parent
DEFAULT_HTML_PATH = SERVER_DIR / "dashboard.html"

GPU_TIERS = [
    {"id": "T4",   "label": "NVIDIA T4",               "vram": "16 GB", "arch": "Turing",    "cu_per_hr": 1.32,  "kind": "gpu", "best_for": "Fast boot, batch inference, light GPU scripts"},
    {"id": "L4",   "label": "NVIDIA L4",               "vram": "24 GB", "arch": "Ada",       "cu_per_hr": 4.82,  "kind": "gpu", "best_for": "Image/audio/3D generation, medium ML models"},
    {"id": "G4",   "label": "RTX PRO 6000 Blackwell",  "vram": "96 GB", "arch": "Blackwell", "cu_per_hr": 10.00, "kind": "gpu", "best_for": "96 GB VRAM local LLMs, heavy inference & rendering"},
    {"id": "A100", "label": "NVIDIA A100",             "vram": "80 GB", "arch": "Ampere",    "cu_per_hr": 15.00, "kind": "gpu", "best_for": "Heavy training, fine-tuning & multi-model pipelines"},
    {"id": "H100", "label": "NVIDIA H100",             "vram": "80 GB", "arch": "Hopper",    "cu_per_hr": 22.00, "kind": "gpu", "best_for": "Maximum throughput training & inference"},
    {"id": "V5E1", "label": "Google TPU v5e-1",        "vram": "16 GB", "arch": "TPU v5e",   "cu_per_hr": 3.50,  "kind": "tpu", "best_for": "JAX / Flax / PyTorch XLA workloads"},
    {"id": "V6E1", "label": "Google TPU v6e-1",        "vram": "32 GB", "arch": "Trillium",  "cu_per_hr": 5.50,  "kind": "tpu", "best_for": "Next-gen JAX / XLA training & inference"},
]

TIER_CU_RATE: dict[str, float] = {t["id"]: float(t["cu_per_hr"]) for t in GPU_TIERS}
TIER_CU_RATE["CPU"] = 0.0
TIER_CU_RATE["NONE"] = 0.0

ALLOWED_GPUS = {"CPU", "T4", "L4", "G4", "A100", "H100", "V5E1", "V6E1"}
TPU_TIERS = {"V5E1", "V6E1"}

DEFAULT_UI_SETTINGS: dict[str, Any] = {
    "auto_refresh_sec": 15,
    "show_auto_refresh_in_header": False,
    "show_tpus": False,
    "hide_ls_by_default": True,
    "animations": True,
    "download_dir": str(Path.home() / "Downloads" / "colab-gpu"),
    "monthly_grant_cu": 400.0,
    "renewal_day": 1,
    "idle_alert_min": 10,
    "cu_grants": [],
}
SESSION_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")

mcp = FastMCP("Colab GPU")

PANE_META = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "Colab GPU"},
            {"type": "global", "title": "Colab GPU"},
        ]
    },
}

APP_ONLY_META = {
    "ui": {"visibility": ["app"]},
}

# In-memory burn history, account cache & live probe cache during server lifetime
_BURN_HISTORY: list[dict[str, Any]] = []
_ACCOUNT_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_TELEMETRY_CACHE: dict[str, dict[str, Any]] = {}
_LAST_GOOD_USAGE: dict[str, Any] | None = None
_AUTH_ERR_RE = re.compile(
    r"(not signed|not logged|unauthori[sz]ed|invalid_grant|oauth|login|authenticate|no credentials|401)",
    re.IGNORECASE,
)


def _strip_ansi(s: str) -> str:
    return ANSI_RE.sub("", s)


def _colab_config_dir() -> Path:
    return Path.home() / ".config" / "colab-cli"


def _colab_history_dir() -> Path:
    override = os.environ.get("COLAB_CLI_HISTORY_DIR", "").strip()
    if override:
        return Path(override)
    return _colab_config_dir() / "history"


def _load_ui_settings() -> dict[str, Any]:
    cfg = dict(DEFAULT_UI_SETTINGS)
    fp = _colab_config_dir() / "antigravity-ui.json"
    if fp.is_file():
        try:
            data = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                for k in DEFAULT_UI_SETTINGS:
                    if k in data:
                        cfg[k] = data[k]
        except Exception:
            pass
    return cfg


def _save_ui_settings(patch: dict[str, Any]) -> dict[str, Any]:
    cfg = _load_ui_settings()
    if "auto_refresh_sec" in patch:
        try:
            v = int(patch["auto_refresh_sec"])
            cfg["auto_refresh_sec"] = v if v in (0, 10, 15, 30, 60) else 15
        except Exception:
            pass
    if "download_dir" in patch and str(patch["download_dir"]).strip():
        cfg["download_dir"] = str(patch["download_dir"]).strip()
    for bk in ("show_auto_refresh_in_header", "show_tpus", "hide_ls_by_default", "animations"):
        if bk in patch:
            cfg[bk] = bool(patch[bk])
    if "monthly_grant_cu" in patch:
        try:
            mg = float(patch["monthly_grant_cu"])
            cfg["monthly_grant_cu"] = max(0.0, min(100000.0, round(mg, 2)))
        except Exception:
            pass
    if "renewal_day" in patch:
        try:
            rd = int(patch["renewal_day"])
            cfg["renewal_day"] = max(1, min(28, rd))
        except Exception:
            pass
    if "idle_alert_min" in patch:
        try:
            iam = int(patch["idle_alert_min"])
            cfg["idle_alert_min"] = max(1, min(120, iam))
        except Exception:
            pass
    if "cu_grants" in patch and isinstance(patch["cu_grants"], list):
        clean_grants: list[dict[str, Any]] = []
        for g in patch["cu_grants"][:24]:
            if not isinstance(g, dict):
                continue
            dt_s = str(g.get("date", "")).strip()
            try:
                datetime.strptime(dt_s, "%Y-%m-%d")
                amt = float(g.get("amount", 0))
                if amt > 0:
                    clean_grants.append({
                        "date": dt_s,
                        "amount": round(amt, 2),
                        "label": str(g.get("label") or "CU Grant").strip()[:48],
                    })
            except Exception:
                continue
        clean_grants.sort(key=lambda x: x["date"])
        cfg["cu_grants"] = clean_grants
    fp = _colab_config_dir() / "antigravity-ui.json"
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


def _load_cli_settings() -> dict[str, Any]:
    fp = _colab_config_dir() / "settings.json"
    out = {
        "enable_update_check": True,
        "use_public_api": False,
        "latest_version": "",
        "public_api_supported": False,
        "tunnel_api_supported": True,
        "cli_version": "",
        "config_path": str(_colab_config_dir()),
    }
    if fp.is_file():
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for k in ("enable_update_check", "use_public_api", "latest_version", "public_api_supported", "tunnel_api_supported"):
                    if k in raw:
                        out[k] = raw[k]
        except Exception:
            pass
    rc, ver = _run_colab("version", timeout=8)
    if rc == 0 and ver:
        out["cli_version"] = ver.splitlines()[0].strip()
    return out


def _save_cli_settings(patch: dict[str, Any]) -> dict[str, Any]:
    fp = _colab_config_dir() / "settings.json"
    raw: dict[str, Any] = {}
    if fp.is_file():
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            raw = {}
    if "enable_update_check" in patch:
        raw["enable_update_check"] = bool(patch["enable_update_check"])
    if "use_public_api" in patch:
        raw["use_public_api"] = bool(patch["use_public_api"])
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(raw, indent=2), encoding="utf-8")
    return _load_cli_settings()


def _find_colab_exe() -> str | None:
    exe = shutil.which("colab")
    if exe:
        return exe
    for cand in (
        Path.home() / ".local" / "bin" / "colab.exe",
        Path.home() / ".local" / "bin" / "colab",
    ):
        if cand.is_file():
            return str(cand)
    return None


def _run_colab(*args: str, timeout: int = 20) -> tuple[int, str]:
    exe = _find_colab_exe()
    if not exe:
        return 127, "google-colab-cli not installed. Run: uv tool install google-colab-cli"
    try:
        r = subprocess.run([exe, *args], capture_output=True, text=True, timeout=timeout)
        out = "\n".join(p for p in (r.stdout.strip(), r.stderr.strip()) if p)
        return r.returncode, out
    except subprocess.TimeoutExpired:
        return 124, f"Timed out after {timeout}s (GPU tier may be congested; try T4 or retry)."
    except Exception as exc:
        return 1, str(exc)


def _parse_usage(raw: str) -> dict[str, Any]:
    bal = None
    rate = 0.0
    active = 0
    m = re.search(r"Current balance:\s*([0-9.]+)", raw)
    if m:
        bal = float(m.group(1))
    m = re.search(r"Usage rate:\s*([0-9.]+)", raw)
    if m:
        rate = float(m.group(1))
    m = re.search(r"Active assignments:\s*(\d+)", raw)
    if m:
        active = int(m.group(1))
    return {
        "balance": bal,
        "rate_per_hr": rate,
        "active_assignments": active,
        "raw": raw,
    }


def _parse_sessions(raw: str) -> list[dict[str, Any]]:
    sessions: list[dict[str, Any]] = []
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("[colab]") or "No active sessions" in s:
            continue
        if s.upper().startswith("NAME") or set(s) <= {"-", " ", "─", "┌", "┐", "└", "┘", "│", "├", "┤", "┬", "┴", "┼"}:
            continue
        # Native google-colab-cli format: "[name] endpoint | Hardware: T4 | Shape: Standard | Variant: GPU"
        m_br = re.match(r"^\[([^\]]+)\]\s*(.*)$", s)
        if m_br:
            name = m_br.group(1).strip()
            rest = m_br.group(2).strip()
            parts = [p.strip() for p in rest.split("|") if p.strip()]
            gpu_match = re.search(r"Hardware:\s*([A-Za-z0-9_]+)", rest, re.IGNORECASE) or re.search(
                r"\b(T4|L4|G4|A100|H100|V5E1|V6E1|CPU)\b", rest, re.IGNORECASE
            )
            gpu = gpu_match.group(1).upper() if gpu_match else "CPU"
            if gpu == "NONE":
                gpu = "CPU"
            sessions.append({
                "name": name,
                "gpu": gpu,
                "details": " · ".join(parts),
            })
            continue
        # Fallback table format
        cleaned = s.strip("│|").strip()
        if not cleaned or cleaned.upper().startswith("NAME"):
            continue
        parts = [p.strip() for p in re.split(r"\s{2,}|\s*[│|]\s*", cleaned) if p.strip()]
        if not parts:
            continue
        name = parts[0].strip("[]")
        details = " · ".join(parts[1:]) if len(parts) > 1 else ""
        gpu_match = re.search(r"\b(T4|L4|G4|A100|H100|V5E1|V6E1|CPU)\b", cleaned, re.IGNORECASE)
        gpu = gpu_match.group(1).upper() if gpu_match else "VM"
        sessions.append({
            "name": name,
            "gpu": gpu,
            "details": details,
        })
    return sessions


def _parse_iso(ts_str: str | None) -> datetime | None:
    if not ts_str:
        return None
    try:
        dt = datetime.fromisoformat(ts_str)
        return dt.astimezone() if dt.tzinfo else dt
    except Exception:
        return None


def _fmt_local_time(dt: datetime | None) -> str:
    if not dt:
        return "--"
    return dt.strftime("%b %d, %I:%M %p").replace(" 0", " ")


def _fmt_duration(sec: float | None) -> str:
    if sec is None or sec < 0:
        return "--"
    s = int(round(sec))
    if s < 60:
        return f"{s}s"
    m, rem = divmod(s, 60)
    if m < 60:
        return f"{m}m {rem:02d}s"
    h, m = divmod(m, 60)
    return f"{h}h {m:02d}m"


def _fmt_bytes(n: int | None) -> str:
    if n is None or n < 0:
        return ""
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.1f} {unit}" if unit != "B" else f"{n} B"
        n /= 1024.0
    return ""


def _describe_file_op(ev: dict[str, Any]) -> tuple[str, str, str]:
    """Return (kind, title, detail) cleanly for every google-colab-cli file_operation."""
    op = str(ev.get("op") or "file").lower()
    remote = str(ev.get("remote") or "")
    local = str(ev.get("local") or "")
    path = str(ev.get("path") or "")
    target = remote or path or local
    # Extract clean basename supporting both POSIX and Windows paths
    fname = re.split(r"[/\\]", target.rstrip("/\\"))[-1] if target else ""
    local_name = re.split(r"[/\\]", local.rstrip("/\\"))[-1] if local else ""

    size_tag = ""
    if local:
        try:
            lp = Path(local)
            if lp.is_file():
                size_tag = f" ({_fmt_bytes(lp.stat().st_size)})"
        except Exception:
            pass

    if op == "upload":
        label = fname or local_name or target or "(unknown path)"
        detail = f"{local or local_name} → {remote}" if (local and remote) else (remote or local)
        return "upload", f"Uploaded {label}{size_tag}", detail
    if op == "download":
        label = fname or local_name or target or "(unknown path)"
        detail = f"{remote} → {local or local_name}" if (remote and local) else (remote or local)
        return "download", f"Downloaded {label}{size_tag}", detail
    if op == "ls":
        loc = path or remote or "/content"
        return "ls", f"Listed {loc}", loc
    if op in ("rm", "remove", "delete"):
        loc = path or remote or target or "(unknown path)"
        return "rm", f"Removed {fname or loc}", loc
    if op == "edit":
        loc = path or remote or target or "(unknown path)"
        return "edit", f"Edited {fname or loc}", loc
    loc = target or "(no path)"
    return op, f"{op.upper()}: {fname or loc}", loc


def _summarize_code_title(code: str, full_out: str = "") -> str:
    # 1. Explicit docstring or top comment
    for line in code.splitlines()[:8]:
        s = line.strip()
        if not s:
            continue
        if s.startswith('"""') or s.startswith("'''"):
            cleaned = s.strip("\"' ").strip()
            if cleaned:
                return cleaned[:92]
        elif s.startswith("#"):
            cleaned = s.lstrip("# ").strip()
            if cleaned and not cleaned.startswith("!"):
                return cleaned[:92]
    # 2. Meaningful step/banner line from stdout (e.g. ">>> [1_BUILD]", "=== GPU & SYSTEM ===", "[AI3D]")
    if full_out:
        steps = re.findall(r">>>\s*\[([^\]]+)\]", full_out)
        if steps:
            if len(steps) == 1:
                return f"Run step: {steps[0]}"[:92]
            return f"Pipeline ({len(steps)} steps: {steps[0]} → {steps[-1]})"[:92]
        for line in full_out.splitlines()[:12]:
            s = line.strip()
            if s.startswith("===") and s.endswith("==="):
                return s.strip("= ").strip()[:92]
            if s.startswith("Zipped "):
                return s[:92]
    # 3. First meaningful non-import code line (including inline `;` statements on 1-liners!)
    for line in code.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith(("import ", "from ")):
            if ";" in s:
                tail = s.split(";", 1)[1].strip()
                if tail:
                    return tail[:92]
            continue
        return s[:92]
    return "Python execution"


def _extract_exec_summary(ev: dict[str, Any]) -> tuple[str, str, str]:
    """Return (status: 'ok'|'err', headline_output, full_output_text)."""
    outputs = ev.get("outputs") or []
    status = "ok"
    chunks: list[str] = []
    err_summary = ""
    for out in outputs:
        otype = out.get("output_type", "")
        if otype == "stream":
            txt = _strip_ansi(str(out.get("text", "")))
            if txt:
                chunks.append(txt)
        elif otype == "error":
            status = "err"
            ename = str(out.get("ename", "Error"))
            evalue = _strip_ansi(str(out.get("evalue", "")))
            err_summary = f"{ename}: {evalue}" if evalue else ename
            tb = out.get("traceback") or []
            if tb:
                chunks.append(_strip_ansi("\n".join(str(t) for t in tb[-6:])))
            else:
                chunks.append(err_summary)
        elif otype in ("execute_result", "display_data"):
            data = out.get("data") or {}
            txt = data.get("text/plain")
            if txt:
                chunks.append(_strip_ansi(str(txt)))
    full_out = "".join(chunks).strip()
    if status == "err" and err_summary:
        headline = err_summary[:140]
    else:
        non_empty = [l.strip() for l in full_out.splitlines() if l.strip()]
        headline = non_empty[-1][:140] if non_empty else "Completed (no stdout)"
    return status, headline, full_out


def _get_account_info(force: bool = False) -> dict[str, Any]:
    """Return signed-in Google account & OAuth token health from `colab whoami` (cached 120s)."""
    now = time.time()
    if not force and _ACCOUNT_CACHE["data"] is not None and (now - _ACCOUNT_CACHE["ts"]) < 120.0:
        return dict(_ACCOUNT_CACHE["data"])
    rc, raw = _run_colab("whoami", timeout=10)
    email = ""
    provider = ""
    expires_in = ""
    if rc == 0 and raw:
        m_e = re.search(r"Email:\s*(\S+)", raw)
        if m_e:
            email = m_e.group(1).strip()
        m_p = re.search(r"Auth provider:\s*(\S+)", raw)
        if m_p:
            provider = m_p.group(1).strip()
        m_x = re.search(r"Expires in:\s*(.+)", raw)
        if m_x:
            expires_in = m_x.group(1).strip()
    data = {
        "ok": rc == 0 and bool(email),
        "email": email,
        "provider": provider,
        "expires_in": expires_in,
    }
    _ACCOUNT_CACHE["ts"] = now
    _ACCOUNT_CACHE["data"] = data
    return dict(data)


def _scan_cli_history(active_names: set[str], idle_alert_min: int = 10) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    """Read google-colab-cli ~/.config/colab-cli/history/*.jsonl into session summaries, recent jobs & spend rollup."""
    hdir = _colab_history_dir()
    empty_spend = {
        "today_cu": 0.0, "week_cu": 0.0, "month_cu": 0.0, "total_cu": 0.0,
        "sessions_today": 0, "sessions_7d": 0, "sessions_30d": 0, "by_tier": [],
    }
    if not hdir.is_dir():
        return [], [], empty_spend

    now_dt = datetime.now().astimezone()
    today_start = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    week_cutoff = now_dt - timedelta(days=7)
    month_cutoff = now_dt - timedelta(days=30)

    session_summaries: list[dict[str, Any]] = []
    recent_events: list[dict[str, Any]] = []
    tier_totals: dict[str, dict[str, Any]] = {}
    today_cu = week_cu = month_cu = total_cu = 0.0
    sess_today = sess_7d = sess_30d = 0

    for fp in sorted(hdir.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True):
        sess_name = fp.stem
        try:
            raw_lines = fp.read_text(encoding="utf-8", errors="ignore").splitlines()
        except Exception:
            continue

        events: list[dict[str, Any]] = []
        for line in raw_lines:
            line = line.strip()
            if not line:
                continue
            try:
                events.append(json.loads(line))
            except Exception:
                continue
        if not events:
            continue

        gpu = "CPU"
        shape = "STANDARD"
        endpoint = ""
        started_dt: datetime | None = None
        ended_dt: datetime | None = None
        last_dt: datetime | None = None
        last_work_dt: datetime | None = None
        exec_count = 0
        error_count = 0
        upload_count = 0
        download_count = 0
        last_job = ""
        last_status = "ok"
        last_output_tail = ""
        downloaded_map: dict[str, dict[str, Any]] = {}

        for idx, ev in enumerate(events):
            etype = ev.get("event_type", "")
            dt = _parse_iso(ev.get("timestamp"))
            if dt:
                if started_dt is None:
                    started_dt = dt
                last_dt = dt

            if etype == "session_created":
                acc = str(ev.get("accelerator") or "NONE").upper()
                gpu = "CPU" if acc in ("NONE", "", "DEFAULT") else acc
                shape = str(ev.get("machine_shape") or "STANDARD").upper()
                endpoint = str(ev.get("endpoint") or "")
                started_dt = dt or started_dt
                last_work_dt = dt or last_work_dt
                ended_dt = None
            elif etype == "session_terminated":
                ended_dt = dt
            elif etype == "execution":
                exec_count += 1
                if dt:
                    last_work_dt = dt
                code = str(ev.get("code") or "")
                st, headline, full_out = _extract_exec_summary(ev)
                title = _summarize_code_title(code, full_out)
                if st == "err":
                    error_count += 1
                last_job = title
                last_status = st
                non_empty_lines = [ln.rstrip() for ln in full_out.splitlines() if ln.strip()]
                if non_empty_lines:
                    last_output_tail = "\n".join(non_empty_lines[-6:])[-800:]
                recent_events.append({
                    "ts": dt.timestamp() if dt else 0.0,
                    "time": _fmt_local_time(dt),
                    "session": sess_name,
                    "gpu": gpu,
                    "kind": "exec",
                    "status": st,
                    "title": title,
                    "detail": headline,
                    "event_index": idx,
                })
            elif etype == "file_operation":
                kind, title, detail = _describe_file_op(ev)
                local_p = str(ev.get("local") or "")
                remote_p = str(ev.get("remote") or ev.get("path") or "")
                local_exists = bool(local_p and Path(local_p).exists())
                if kind == "upload":
                    upload_count += 1
                    if dt:
                        last_work_dt = dt
                elif kind == "download":
                    download_count += 1
                    if dt:
                        last_work_dt = dt
                    if local_p:
                        lp = Path(local_p)
                        downloaded_map[local_p] = {
                            "name": lp.name,
                            "local_path": local_p,
                            "remote_path": remote_p,
                            "exists": local_exists,
                            "size_fmt": _fmt_bytes(lp.stat().st_size) if lp.is_file() else "",
                            "time": _fmt_local_time(dt),
                        }
                if kind != "ls":
                    last_job = title
                    recent_events.append({
                        "ts": dt.timestamp() if dt else 0.0,
                        "time": _fmt_local_time(dt),
                        "session": sess_name,
                        "gpu": gpu,
                        "kind": kind,
                        "status": "ok",
                        "title": title,
                        "detail": detail,
                        "local_path": local_p,
                        "local_exists": local_exists,
                        "event_index": idx,
                    })

        is_active = sess_name in active_names
        end_ref = now_dt if is_active else (ended_dt or last_dt)
        duration_s = (end_ref - started_dt).total_seconds() if (started_dt and end_ref) else None
        rate = TIER_CU_RATE.get(gpu, 0.0)
        est_cu = round((duration_s / 3600.0) * rate, 3) if (duration_s and rate > 0) else 0.0

        # Passive idle detection for active VMs (no kernel interference)
        idle_min: float | None = None
        idle_alert = False
        idle_wasted_cu = 0.0
        if is_active:
            ref_act = last_work_dt or started_dt
            if ref_act:
                idle_min = max(0.0, round((now_dt - ref_act).total_seconds() / 60.0, 1))
                # If a live probe confirmed the kernel is busy, never falsely flag idle!
                cached_tel = _TELEMETRY_CACHE.get(sess_name)
                probe_busy = bool(cached_tel and (cached_tel.get("kernel_busy") or (cached_tel.get("gpu") or {}).get("util_pct", 0) >= 5))
                if idle_min >= idle_alert_min and rate > 0 and not probe_busy:
                    idle_alert = True
                    idle_wasted_cu = round((idle_min / 60.0) * rate, 2)

        # Aggregate spend summary across Today / 7d / 30d / All
        ref_ts = end_ref or started_dt
        total_cu += est_cu
        if ref_ts:
            if ref_ts >= today_start:
                today_cu += est_cu
                sess_today += 1
            if ref_ts >= week_cutoff:
                week_cu += est_cu
                sess_7d += 1
            if ref_ts >= month_cutoff:
                month_cu += est_cu
                sess_30d += 1
        if gpu not in tier_totals:
            tier_totals[gpu] = {"gpu": gpu, "sessions": 0, "hours": 0.0, "cu": 0.0}
        tier_totals[gpu]["sessions"] += 1
        if duration_s and duration_s > 0:
            tier_totals[gpu]["hours"] += duration_s / 3600.0
        tier_totals[gpu]["cu"] += est_cu

        session_summaries.append({
            "name": sess_name,
            "gpu": gpu,
            "shape": shape,
            "endpoint": endpoint,
            "is_active": is_active,
            "started": _fmt_local_time(started_dt),
            "ended": "Running now" if is_active else _fmt_local_time(ended_dt or last_dt),
            "duration_s": round(duration_s, 1) if duration_s is not None else None,
            "duration_fmt": _fmt_duration(duration_s),
            "est_cu": est_cu,
            "exec_count": exec_count,
            "error_count": error_count,
            "upload_count": upload_count,
            "download_count": download_count,
            "event_count": len(events),
            "last_job": last_job or ("Active VM" if is_active else "Session closed"),
            "last_output_tail": last_output_tail,
            "last_status": "running" if is_active else last_status,
            "idle_min": idle_min,
            "idle_alert": idle_alert,
            "idle_wasted_cu": idle_wasted_cu,
            "downloaded_files": list(downloaded_map.values())[-12:][::-1],
            "sort_ts": (last_dt.timestamp() if last_dt else fp.stat().st_mtime),
        })

    by_tier = sorted(
        [
            {"gpu": v["gpu"], "sessions": v["sessions"], "hours": round(v["hours"], 2), "cu": round(v["cu"], 2)}
            for v in tier_totals.values()
        ],
        key=lambda x: (-x["cu"], -x["sessions"]),
    )
    spend_summary = {
        "today_cu": round(today_cu, 2),
        "week_cu": round(week_cu, 2),
        "month_cu": round(month_cu, 2),
        "total_cu": round(total_cu, 2),
        "sessions_today": sess_today,
        "sessions_7d": sess_7d,
        "sessions_30d": sess_30d,
        "by_tier": by_tier,
    }
    session_summaries.sort(key=lambda r: (0 if r["is_active"] else 1, -r["sort_ts"]))
    recent_events.sort(key=lambda r: -r["ts"])
    return session_summaries[:20], recent_events[:24], spend_summary


def _read_session_log_events(name: str, limit: int = 50) -> dict[str, Any]:
    hdir = _colab_history_dir()
    fp = hdir / f"{name}.jsonl"
    if not fp.is_file():
        return {"ok": False, "session": name, "message": f"No history log found for '{name}'.", "events": []}

    raw_lines = fp.read_text(encoding="utf-8", errors="ignore").splitlines()
    parsed: list[dict[str, Any]] = []
    for idx, line in enumerate(raw_lines):
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except Exception:
            continue
        etype = ev.get("event_type", "event")
        dt = _parse_iso(ev.get("timestamp"))
        item: dict[str, Any] = {
            "index": idx,
            "time": _fmt_local_time(dt),
            "type": etype,
            "status": "ok",
            "title": etype,
            "detail": "",
            "code": "",
            "output": "",
        }
        if etype == "session_created":
            acc = str(ev.get("accelerator") or "CPU").upper()
            item["title"] = f"Session created ({acc} · {ev.get('machine_shape', 'STANDARD')})"
            item["detail"] = str(ev.get("endpoint") or "")
        elif etype == "session_terminated":
            item["title"] = f"Session terminated ({ev.get('reason', 'stopped')})"
        elif etype == "file_operation":
            kind, title, detail = _describe_file_op(ev)
            local_p = str(ev.get("local") or "")
            remote_p = str(ev.get("remote") or ev.get("path") or "")
            item["type"] = kind
            item["title"] = title
            item["detail"] = detail
            item["local_path"] = local_p
            item["remote_path"] = remote_p
            item["local_exists"] = bool(local_p and Path(local_p).exists())
        elif etype == "execution":
            code = str(ev.get("code") or "")
            st, headline, full_out = _extract_exec_summary(ev)
            item["status"] = st
            item["title"] = _summarize_code_title(code, full_out)
            item["detail"] = headline
            item["code"] = code[:2000] + ("\n... [truncated]" if len(code) > 2000 else "")
            item["output"] = full_out[-6000:] if len(full_out) > 6000 else full_out
        parsed.append(item)

    # Newest first for quick inspection
    parsed.reverse()
    return {
        "ok": True,
        "session": name,
        "total_events": len(parsed),
        "events": parsed[: max(1, min(limit, 100))],
    }


def _scan_optional_timings() -> list[dict[str, Any]]:
    env_dirs = os.environ.get("COLAB_TIMINGS_DIRS", "").strip()
    if not env_dirs:
        return []
    rows: list[dict[str, Any]] = []
    for root in env_dirs.split(os.pathsep):
        root = root.strip()
        if not root or not os.path.isdir(root):
            continue
        for fp in sorted(glob.glob(os.path.join(root, "**", "colab_timings.json"), recursive=True)):
            try:
                data = json.loads(Path(fp).read_text(encoding="utf-8"))
                cp_name = Path(fp).parent.parent.name
                total_v = data.get("TOTAL_S", data.get("total_s"))
                rows.append({
                    "name": cp_name,
                    "updated": datetime.fromtimestamp(os.path.getmtime(fp)).strftime("%Y-%m-%d %I:%M %p"),
                    "total_s": float(total_v) if total_v is not None else None,
                    "stages": {k: v for k, v in data.items() if k not in ("TOTAL_S", "total_s")},
                })
            except Exception:
                continue
    return rows[-20:]


def _compute_rollover_buckets(balance: float | None, ui_cfg: dict[str, Any]) -> dict[str, Any]:
    """Compute FIFO 90-day Compute Unit rollover buckets from custom grants or monthly renewal estimate.
    Google Colab consumes oldest grants first (FIFO), so remaining live balance lives in the newest grants first.
    """
    today = datetime.now().date()
    raw_grants = ui_cfg.get("cu_grants") or []
    monthly_cu = float(ui_cfg.get("monthly_grant_cu") or 400.0)
    renewal_day = max(1, min(28, int(ui_cfg.get("renewal_day") or 1)))
    mode = "custom" if raw_grants else "estimated"

    grants: list[dict[str, Any]] = []
    if raw_grants:
        for g in raw_grants:
            try:
                gd = datetime.strptime(str(g["date"]), "%Y-%m-%d").date()
                amt = float(g["amount"])
                exp = gd + timedelta(days=90)
                if amt > 0 and exp >= today:
                    grants.append({
                        "label": str(g.get("label") or "CU Grant"),
                        "grant_date": gd,
                        "expires_date": exp,
                        "granted_cu": amt,
                    })
            except Exception:
                continue
    elif monthly_cu > 0:
        # Build the 3 active monthly renewal grants within the 90-day window
        y, m = today.year, today.month
        if today.day < renewal_day:
            m -= 1
            if m == 0:
                m, y = 12, y - 1
        for k in range(3):
            cy, cm = y, m - k
            while cm <= 0:
                cm += 12
                cy -= 1
            gd = datetime(cy, cm, renewal_day).date()
            exp = gd + timedelta(days=90)
            if exp >= today:
                grants.append({
                    "label": f"{gd.strftime('%b')} Monthly Grant",
                    "grant_date": gd,
                    "expires_date": exp,
                    "granted_cu": monthly_cu,
                })

    # Sort newest -> oldest to allocate live remaining balance (FIFO burns oldest first)
    grants.sort(key=lambda x: x["grant_date"], reverse=True)
    rem_pool = float(balance) if balance is not None else 0.0
    buckets: list[dict[str, Any]] = []
    for g in grants:
        alloc = min(g["granted_cu"], max(0.0, rem_pool))
        rem_pool = max(0.0, rem_pool - alloc)
        days_left = (g["expires_date"] - today).days
        status = "urgent" if days_left <= 7 else ("soon" if days_left <= 14 else "ok")
        buckets.append({
            "label": g["label"],
            "granted": g["grant_date"].strftime("%b %d, %Y"),
            "expires": g["expires_date"].strftime("%b %d, %Y"),
            "days_left": days_left,
            "granted_cu": round(g["granted_cu"], 2),
            "remaining_cu": round(alloc, 2),
            "status": status,
        })

    # Order oldest (expiring soonest) -> newest for display
    buckets.reverse()
    untracked_cu = round(rem_pool, 2) if (balance is not None and rem_pool > 0.05) else 0.0
    active_buckets = [b for b in buckets if b["remaining_cu"] > 0.01]
    next_exp = active_buckets[0] if active_buckets else None
    expiring_soon_cu = round(sum(b["remaining_cu"] for b in active_buckets if b["days_left"] <= 14), 2)
    next_days = next_exp["days_left"] if next_exp else None
    next_cu = next_exp["remaining_cu"] if next_exp else 0.0
    daily_pace = round(next_cu / max(1, next_days), 1) if (next_days is not None and next_cu > 0) else 0.0

    return {
        "mode": mode,
        "monthly_grant_cu": monthly_cu,
        "renewal_day": renewal_day,
        "expiring_soon_cu": expiring_soon_cu,
        "next_expiry_date": next_exp["expires"] if next_exp else "",
        "next_expiry_days": next_days,
        "next_expiry_cu": next_cu,
        "daily_pace_cu": daily_pace,
        "daily_pace_t4_hrs": round(daily_pace / 1.32, 1) if daily_pace > 0 else 0.0,
        "daily_pace_g4_hrs": round(daily_pace / 10.0, 1) if daily_pace > 0 else 0.0,
        "untracked_cu": untracked_cu,
        "buckets": buckets,
    }


def _collect_snapshot() -> dict[str, Any]:
    cli_ok = _find_colab_exe() is not None
    if not cli_ok:
        return {
            "cli_installed": False,
            "authenticated": False,
            "updated": datetime.now().strftime("%I:%M:%S %p"),
            "usage": {"balance": None, "rate_per_hr": 0.0, "active_assignments": 0, "raw": ""},
            "sessions": [],
            "sessions_raw": "",
            "work_sessions": [],
            "recent_activity": [],
            "gpu_tiers": GPU_TIERS,
            "history": [],
            "timings": [],
            "error": "google-colab-cli is not installed. Run: uv tool install google-colab-cli && colab whoami",
        }

    global _LAST_GOOD_USAGE
    u_rc, u_raw = _run_colab("usage", timeout=25)
    s_rc, s_raw = _run_colab("sessions", timeout=20)
    usage = _parse_usage(u_raw)
    ui_cfg = _load_ui_settings()
    sessions = _parse_sessions(s_raw)
    account = _get_account_info()

    transient_err: str | None = None
    if u_rc == 0 and usage["balance"] is not None:
        _LAST_GOOD_USAGE = dict(usage)
        authenticated = True
    else:
        looks_like_auth_err = bool(_AUTH_ERR_RE.search(u_raw or "")) and not account.get("email")
        if not looks_like_auth_err and (u_rc == 124 or account.get("email") or _LAST_GOOD_USAGE is not None):
            # Transient timeout / network hiccup while signed in — do not falsely claim logged out.
            authenticated = True
            if _LAST_GOOD_USAGE is not None:
                usage = dict(_LAST_GOOD_USAGE)
            transient_err = (
                "Colab CLI request timed out (network busy) — showing last known balance and retrying automatically."
                if u_rc == 124
                else f"Temporary Colab CLI error ({(u_raw or 'retry').splitlines()[0][:120]}) — retrying automatically."
            )
        else:
            authenticated = False
    active_names = {s["name"] for s in sessions}
    # Prune telemetry cache for stopped sessions
    for k in list(_TELEMETRY_CACHE.keys()):
        if k not in active_names:
            _TELEMETRY_CACHE.pop(k, None)
    work_sessions, recent_activity, spend_summary = _scan_cli_history(
        active_names, idle_alert_min=int(ui_cfg.get("idle_alert_min", 10))
    )

    # Enrich active sessions with latest job title & live telemetry cache
    by_name = {w["name"]: w for w in work_sessions}
    for s in sessions:
        w = by_name.get(s["name"])
        if w:
            s["last_job"] = w["last_job"]
            s["duration_fmt"] = w["duration_fmt"]
            s["exec_count"] = w["exec_count"]
        if s["name"] in _TELEMETRY_CACHE:
            s["telemetry"] = _TELEMETRY_CACHE[s["name"]]

    now_label = datetime.now().strftime("%I:%M:%S %p")
    if usage["balance"] is not None:
        _BURN_HISTORY.append({
            "t": now_label,
            "ts": int(time.time()),
            "balance": usage["balance"],
            "rate": usage["rate_per_hr"],
            "active": usage["active_assignments"],
        })
        if len(_BURN_HISTORY) > 60:
            del _BURN_HISTORY[:-60]

    err = transient_err
    if not authenticated:
        err = "Not signed in to Google Colab CLI. Run `colab whoami` in a terminal to complete one-time OAuth."

    return {
        "cli_installed": True,
        "authenticated": authenticated,
        "account": account,
        "updated": now_label,
        "usage": usage,
        "rollover": _compute_rollover_buckets(usage["balance"], ui_cfg),
        "spend_summary": spend_summary,
        "telemetry": dict(_TELEMETRY_CACHE),
        "sessions": sessions,
        "sessions_raw": s_raw,
        "work_sessions": work_sessions,
        "recent_activity": recent_activity,
        "gpu_tiers": GPU_TIERS,
        "history": list(_BURN_HISTORY),
        "timings": _scan_optional_timings(),
        "ui_settings": ui_cfg,
        "cli_settings": _load_cli_settings(),
        "error": err,
    }


def _summary_text(snap: dict[str, Any]) -> str:
    if not snap["cli_installed"]:
        return snap["error"] or "google-colab-cli not installed."
    if not snap["authenticated"]:
        return snap["error"] or "Colab CLI not authenticated."
    u = snap["usage"]
    bal = u["balance"]
    if bal is None:
        return snap.get("error") or "Colab usage temporarily unavailable; retrying."
    rate = u["rate_per_hr"]
    active = u["active_assignments"]
    sess_str = ", ".join(f"{s['name']} ({s['gpu']})" for s in snap["sessions"]) or "none"
    hist_cnt = len(snap.get("work_sessions") or [])
    return (
        f"Colab Compute Units: {bal:.2f} CU | Burn rate: {rate:.2f} CU/hr | "
        f"Active VMs: {active} ({sess_str}) | Logged sessions: {hist_cnt}. "
        f"Est. runway: ~{bal/1.32:.0f}h T4 / ~{bal/4.82:.0f}h L4 / ~{bal/10.0:.0f}h G4 (96GB) / ~{bal/15.0:.0f}h A100."
    )


@mcp.resource(
    APP_URI,
    name="Colab GPU Dashboard",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def dashboard_html() -> str:
    override = os.environ.get("COLAB_GPU_APP_HTML", "").strip()
    path = Path(override) if override else DEFAULT_HTML_PATH
    return path.read_text(encoding="utf-8")


@mcp.tool(
    name="open_colab_dashboard",
    title="Colab GPU",
    meta=PANE_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def open_colab_dashboard() -> CallToolResult:
    """Open the interactive Google Colab NVIDIA GPU & Compute Units dashboard by querying local colab CLI status."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=_summary_text(snap))],
        structuredContent=snap,
    )


@mcp.tool(
    name="colab_usage_summary",
    title="Check Colab GPU Usage",
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_usage_summary() -> CallToolResult:
    """Return current Google Colab compute-unit balance, burn rate, active VMs, and recent logged sessions via the colab CLI."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=_summary_text(snap))],
        structuredContent=snap,
    )


@mcp.tool(
    name="colab_get_status",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_get_status() -> CallToolResult:
    """App-only live refresh endpoint for the Colab GPU dashboard; queries local colab CLI status and history."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text="ok")],
        structuredContent=snap,
    )


@mcp.tool(
    name="colab_get_session_log",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=True,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def colab_get_session_log(name: str, limit: int = 40) -> CallToolResult:
    """App-only inspector: read local JSONL execution & file-transfer history for a Colab session."""
    clean = name.strip()
    if not SESSION_NAME_RE.match(clean):
        return CallToolResult(
            content=[TextContent(type="text", text="Invalid session name")],
            structuredContent={"ok": False, "message": "Invalid session name", "events": []},
        )
    res = _read_session_log_events(clean, limit=limit)
    return CallToolResult(
        content=[TextContent(type="text", text=f"{len(res.get('events', []))} events")],
        structuredContent=res,
    )


@mcp.tool(
    name="colab_probe_gpu",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_probe_gpu(name: str) -> CallToolResult:
    """App-only telemetry: execute a read-only probe via `colab exec` on an active Colab VM to inspect GPU util, VRAM, temp, power, RAM, /content disk & top processes."""
    clean = name.strip()
    if not SESSION_NAME_RE.match(clean):
        return CallToolResult(
            content=[TextContent(type="text", text="Invalid session name")],
            structuredContent={"ok": False, "message": "Invalid session name"},
        )
    probe_code = (
        "# Live VM Telemetry Probe (GPU + RAM + /content Disk + Top Processes)\n"
        "import json, os, shutil, subprocess\n"
        "info = {'gpu': None, 'ram': None, 'disk': None, 'procs': [], 'idle_suspect': False}\n"
        "if shutil.which('nvidia-smi'):\n"
        "    q = subprocess.check_output(['nvidia-smi', '--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], text=True).strip()\n"
        "    if q:\n"
        "        parts = [p.strip() for p in q.splitlines()[0].split(',')]\n"
        "        if len(parts) >= 5:\n"
        "            pw = None\n"
        "            if len(parts) >= 6:\n"
        "                try: pw = round(float(parts[5]), 1)\n"
        "                except Exception: pw = None\n"
        "            info['gpu'] = {'name': parts[0], 'vram_used_mb': int(float(parts[1])), 'vram_total_mb': int(float(parts[2])), 'util_pct': int(float(parts[3])), 'temp_c': int(float(parts[4])), 'power_w': pw}\n"
        "try:\n"
        "    mem = {}\n"
        "    for ln in open('/proc/meminfo'):\n"
        "        k, v = ln.split(':', 1)\n"
        "        mem[k.strip()] = int(v.strip().split()[0])\n"
        "    tot_kb = mem.get('MemTotal', 0)\n"
        "    avail_kb = mem.get('MemAvailable', mem.get('MemFree', 0))\n"
        "    if tot_kb > 0:\n"
        "        used_gb = round((tot_kb - avail_kb) / 1048576.0, 2)\n"
        "        tot_gb = round(tot_kb / 1048576.0, 2)\n"
        "        info['ram'] = {'used_gb': used_gb, 'total_gb': tot_gb, 'pct': round((tot_kb - avail_kb) * 100.0 / tot_kb, 1)}\n"
        "except Exception: pass\n"
        "try:\n"
        "    du = shutil.disk_usage('/content' if os.path.isdir('/content') else '/')\n"
        "    info['disk'] = {'used_gb': round(du.used / (1024**3), 1), 'total_gb': round(du.total / (1024**3), 1), 'free_gb': round(du.free / (1024**3), 1), 'pct': round(du.used * 100.0 / max(1, du.total), 1)}\n"
        "except Exception: pass\n"
        "ps = subprocess.check_output(['ps', '-eo', 'pid,pcpu,pmem,comm', '--sort=-pcpu'], text=True).splitlines()[1:7]\n"
        "info['procs'] = [l.strip() for l in ps if l.strip()]\n"
        "top_cpu = 0.0\n"
        "for row in info['procs']:\n"
        "    toks = row.split()\n"
        "    if len(toks) >= 4 and toks[3] not in ('ps', 'python3', 'ipykernel_launc'):\n"
        "        try: top_cpu = max(top_cpu, float(toks[1]))\n"
        "        except Exception: pass\n"
        "g_util = (info['gpu'] or {}).get('util_pct', 0)\n"
        "info['idle_suspect'] = (g_util <= 2 and top_cpu < 8.0)\n"
        "print('__GPU_PROBE__' + json.dumps(info))\n"
    )
    exe = _find_colab_exe()
    if not exe:
        return CallToolResult(
            content=[TextContent(type="text", text="colab CLI missing")],
            structuredContent={"ok": False, "message": "google-colab-cli not installed"},
        )
    try:
        r = subprocess.run([exe, "exec", "-s", clean, "--timeout", "12"], input=probe_code, capture_output=True, text=True, timeout=16)
        out = r.stdout + "\n" + r.stderr
        for line in out.splitlines():
            if "__GPU_PROBE__" in line:
                payload = json.loads(line.split("__GPU_PROBE__", 1)[1])
                payload["probed_at"] = datetime.now().strftime("%I:%M:%S %p")
                payload["kernel_busy"] = False
                _TELEMETRY_CACHE[clean] = dict(payload)
                return CallToolResult(
                    content=[TextContent(type="text", text="ok")],
                    structuredContent={"ok": True, "session": clean, **payload},
                )
        if "timed out" in out.lower() or r.returncode == 124:
            busy_payload = {"kernel_busy": True, "probed_at": datetime.now().strftime("%I:%M:%S %p"), "idle_suspect": False}
            _TELEMETRY_CACHE[clean] = busy_payload
            return CallToolResult(
                content=[TextContent(type="text", text="Kernel busy")],
                structuredContent={
                    "ok": True, "session": clean, "kernel_busy": True,
                    "message": "Kernel is BUSY actively executing a job (GPU is working; detailed metrics resume when the cell finishes).",
                    **busy_payload,
                },
            )
        return CallToolResult(
            content=[TextContent(type="text", text=out.strip()[:200])],
            structuredContent={"ok": False, "session": clean, "message": out.strip()[:240] or "Probe returned no GPU data"},
        )
    except subprocess.TimeoutExpired:
        busy_payload = {"kernel_busy": True, "probed_at": datetime.now().strftime("%I:%M:%S %p"), "idle_suspect": False}
        _TELEMETRY_CACHE[clean] = busy_payload
        return CallToolResult(
            content=[TextContent(type="text", text="Kernel busy")],
            structuredContent={
                "ok": True, "session": clean, "kernel_busy": True,
                "message": "Kernel is BUSY actively executing a job (GPU is working; detailed metrics resume when the cell finishes).",
                **busy_payload,
            },
        )
    except Exception as exc:
        return CallToolResult(
            content=[TextContent(type="text", text=str(exc))],
            structuredContent={"ok": False, "session": clean, "message": str(exc)},
        )


@mcp.tool(
    name="colab_stop_session",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=True,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_stop_session(name: str) -> CallToolResult:
    """App-only destructive action: execute `colab stop -s <name>` to terminate a single Colab runtime and stop CU burn."""
    clean_name = name.strip()
    if not clean_name:
        return CallToolResult(
            content=[TextContent(type="text", text="Missing session name")],
            structuredContent={"ok": False, "message": "Missing session name"},
        )
    rc, out = _run_colab("stop", "-s", clean_name, timeout=30)
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=out or "Stopped")],
        structuredContent={
            "ok": rc == 0,
            "message": f"Stopped '{clean_name}'" if rc == 0 else out,
            "snapshot": snap,
        },
    )


@mcp.tool(
    name="colab_stop_all",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=True,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_stop_all() -> CallToolResult:
    """App-only destructive kill switch: execute `colab stop --all` to terminate every active Colab runtime immediately."""
    rc, out = _run_colab("stop", "--all", timeout=30)
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=out or "Stopped all sessions")],
        structuredContent={
            "ok": rc == 0,
            "message": "Stopped all active Colab sessions" if rc == 0 else out,
            "snapshot": snap,
        },
    )


@mcp.tool(
    name="colab_session_url",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_session_url(name: str) -> CallToolResult:
    """App-only helper: execute `colab url -s <name>` to retrieve the Colab web URL attached to an active CLI session."""
    rc, out = _run_colab("url", "-s", name.strip(), timeout=15)
    url = ""
    for tok in out.split():
        if tok.startswith("https://"):
            url = tok.strip()
            break
    return CallToolResult(
        content=[TextContent(type="text", text=url or out)],
        structuredContent={"ok": bool(url), "url": url, "message": out},
    )


@mcp.tool(
    name="colab_save_settings",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def colab_save_settings(ui_settings: dict[str, Any] | None = None, cli_settings: dict[str, Any] | None = None) -> CallToolResult:
    """App-only action: write dashboard UX preferences and local google-colab-cli settings.json options to disk."""
    if ui_settings:
        _save_ui_settings(ui_settings)
    if cli_settings:
        _save_cli_settings(cli_settings)
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text="Settings saved")],
        structuredContent={"ok": True, "message": "Settings saved", "snapshot": snap},
    )


@mcp.tool(
    name="colab_check_update",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_check_update() -> CallToolResult:
    """App-only helper: execute local `colab update` CLI subprocess to query PyPI for newer google-colab-cli releases (does not install)."""
    rc, out = _run_colab("update", timeout=20)
    return CallToolResult(
        content=[TextContent(type="text", text=out or "Checked")],
        structuredContent={"ok": rc == 0, "message": out or "Up to date"},
    )


@mcp.tool(
    name="colab_clear_history",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=True,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def colab_clear_history(session: str = "") -> CallToolResult:
    """App-only destructive maintenance: delete completed local session history JSONL files from disk (never removes active sessions)."""
    snap_pre = _collect_snapshot()
    active_names = {s["name"] for s in snap_pre.get("sessions", [])}
    hdir = _colab_history_dir()
    removed = 0
    if hdir.is_dir():
        clean = session.strip()
        if clean:
            if not SESSION_NAME_RE.match(clean):
                return CallToolResult(
                    content=[TextContent(type="text", text="Invalid session name")],
                    structuredContent={"ok": False, "message": "Invalid session name"},
                )
            if clean in active_names:
                return CallToolResult(
                    content=[TextContent(type="text", text="Cannot clear active session")],
                    structuredContent={"ok": False, "message": f"Stop '{clean}' before clearing its history."},
                )
            fp = hdir / f"{clean}.jsonl"
            if fp.is_file():
                fp.unlink()
                removed = 1
        else:
            for fp in list(hdir.glob("*.jsonl")):
                if fp.stem not in active_names:
                    fp.unlink()
                    removed += 1
    snap = _collect_snapshot()
    msg = f"Cleared {removed} completed session log{'s' if removed != 1 else ''}"
    return CallToolResult(
        content=[TextContent(type="text", text=msg)],
        structuredContent={"ok": True, "removed": removed, "message": msg, "snapshot": snap},
    )


@mcp.tool(
    name="colab_list_files",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_list_files(name: str, path: str = "/content") -> CallToolResult:
    """App-only file browser: execute a read-only directory scan via `colab exec` on an active Colab VM to list files and folders."""
    clean = name.strip()
    if not SESSION_NAME_RE.match(clean):
        return CallToolResult(
            content=[TextContent(type="text", text="Invalid session name")],
            structuredContent={"ok": False, "message": "Invalid session name", "entries": []},
        )
    target = (path or "/content").strip()
    if not target.startswith("/"):
        target = "/content/" + target
    exe = _find_colab_exe()
    if not exe:
        return CallToolResult(
            content=[TextContent(type="text", text="colab CLI missing")],
            structuredContent={"ok": False, "message": "google-colab-cli not installed", "entries": []},
        )
    list_code = (
        f"# Browse VM files: {target}\n"
        "import json, os\n"
        f"p = {target!r}\n"
        "rows = []\n"
        "if os.path.isdir(p):\n"
        "    for e in sorted(os.scandir(p), key=lambda x: (not x.is_dir(), x.name.lower()))[:100]:\n"
        "        try:\n"
        "            st = e.stat()\n"
        "            rows.append({'name': e.name, 'path': e.path, 'is_dir': e.is_dir(), 'size': 0 if e.is_dir() else st.st_size})\n"
        "        except Exception:\n"
        "            pass\n"
        "print('__VM_FILES__' + json.dumps({'path': p, 'exists': os.path.isdir(p), 'entries': rows}))\n"
    )
    try:
        r = subprocess.run([exe, "exec", "-s", clean, "--timeout", "20"], input=list_code, capture_output=True, text=True, timeout=25)
        out = r.stdout + "\n" + r.stderr
        for line in out.splitlines():
            if "__VM_FILES__" in line:
                payload = json.loads(line.split("__VM_FILES__", 1)[1])
                for ent in payload.get("entries", []):
                    ent["size_fmt"] = "" if ent.get("is_dir") else _fmt_bytes(ent.get("size"))
                return CallToolResult(
                    content=[TextContent(type="text", text=f"{len(payload.get('entries', []))} items")],
                    structuredContent={"ok": True, "session": clean, **payload},
                )
        return CallToolResult(
            content=[TextContent(type="text", text=out.strip()[:200])],
            structuredContent={"ok": False, "session": clean, "path": target, "message": out.strip()[:240] or "Failed to list files", "entries": []},
        )
    except Exception as exc:
        return CallToolResult(
            content=[TextContent(type="text", text=str(exc))],
            structuredContent={"ok": False, "session": clean, "path": target, "message": str(exc), "entries": []},
        )


@mcp.tool(
    name="colab_download_file",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=True,
    ),
)
def colab_download_file(name: str, remote_path: str, local_dir: str = "") -> CallToolResult:
    """App-only action: execute `colab download` to copy a file from an active Colab VM and write it to local disk."""
    clean = name.strip()
    rpath = remote_path.strip()
    if not SESSION_NAME_RE.match(clean) or not rpath:
        return CallToolResult(
            content=[TextContent(type="text", text="Invalid arguments")],
            structuredContent={"ok": False, "message": "Provide a valid session name and remote path."},
        )
    base_dir = Path(local_dir.strip()) if local_dir.strip() else Path(_load_ui_settings()["download_dir"]) / clean
    base_dir.mkdir(parents=True, exist_ok=True)
    fname = re.split(r"[/\\]", rpath.rstrip("/\\"))[-1] or "download.bin"
    dest = base_dir / fname
    rc, out = _run_colab("download", "-s", clean, rpath, str(dest), timeout=180)
    snap = _collect_snapshot()
    size_fmt = _fmt_bytes(dest.stat().st_size) if (rc == 0 and dest.is_file()) else ""
    msg = f"Saved to {dest} ({size_fmt})" if rc == 0 else (out or "Download failed")
    return CallToolResult(
        content=[TextContent(type="text", text=msg)],
        structuredContent={
            "ok": rc == 0,
            "local_path": str(dest) if rc == 0 else "",
            "size_fmt": size_fmt,
            "message": msg,
            "snapshot": snap,
        },
    )


@mcp.tool(
    name="colab_open_local",
    meta=APP_ONLY_META,
    annotations=ToolAnnotations(
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=True,
        openWorldHint=False,
    ),
)
def colab_open_local(path: str) -> CallToolResult:
    """App-only helper: launch the OS file explorer (Explorer/Finder/xdg-open) to reveal a downloaded local file or folder."""
    p = Path(path.strip().strip('"'))
    if not p.exists():
        # Fall back to parent folder if file was moved/cleaned
        if p.parent.is_dir():
            p = p.parent
        else:
            return CallToolResult(
                content=[TextContent(type="text", text=f"Path not found: {p}")],
                structuredContent={"ok": False, "message": f"Path not found on disk: {p}"},
            )
    try:
        if os.name == "nt":
            if p.is_file():
                subprocess.Popen(["explorer", "/select,", str(p)])
            else:
                subprocess.Popen(["explorer", str(p)])
        elif shutil.which("open"):
            subprocess.Popen(["open", "-R", str(p)] if p.is_file() else ["open", str(p)])
        elif shutil.which("xdg-open"):
            subprocess.Popen(["xdg-open", str(p.parent if p.is_file() else p)])
        else:
            return CallToolResult(
                content=[TextContent(type="text", text=str(p))],
                structuredContent={"ok": False, "message": f"No OS file manager available; path is {p}"},
            )
        return CallToolResult(
            content=[TextContent(type="text", text=f"Opened {p}")],
            structuredContent={"ok": True, "message": f"Opened {p.name} in file explorer"},
        )
    except Exception as exc:
        return CallToolResult(
            content=[TextContent(type="text", text=str(exc))],
            structuredContent={"ok": False, "message": str(exc)},
        )


if __name__ == "__main__":
    mcp.run()
