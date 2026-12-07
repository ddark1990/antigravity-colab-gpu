#!/usr/bin/env python3
"""Antigravity MCP App server for Google Colab NVIDIA GPU monitoring & control.

Exposes:
  - `open_colab_dashboard` (side pane + global sidebar MCP App entrypoint)
  - `colab_usage_summary` (model-callable usage & session check)
  - App-only tools (`colab_get_status`, `colab_start_session`, `colab_stop_session`,
    `colab_stop_all`, `colab_session_url`) for live GUI interactivity.
"""
from __future__ import annotations

import glob
import json
import os
import re
import shutil
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from fastmcp import FastMCP
from mcp.types import CallToolResult, TextContent

APP_URI = "ui://colab-gpu/dashboard.html"
SERVER_DIR = Path(__file__).resolve().parent
DEFAULT_HTML_PATH = SERVER_DIR / "dashboard.html"

GPU_TIERS = [
    {"id": "T4",   "label": "NVIDIA T4",               "vram": "16 GB", "arch": "Turing",    "cu_per_hr": 1.32,  "best_for": "Fast boot, Cycles renders, light ML"},
    {"id": "L4",   "label": "NVIDIA L4",               "vram": "24 GB", "arch": "Ada",       "cu_per_hr": 4.82,  "best_for": "TRELLIS / Flux, fast OptiX bakes"},
    {"id": "G4",   "label": "RTX PRO 6000 Blackwell",  "vram": "96 GB", "arch": "Blackwell", "cu_per_hr": 10.00, "best_for": "96 GB VRAM AI 3D, 70B LLMs, heavy Cycles"},
    {"id": "A100", "label": "NVIDIA A100",             "vram": "80 GB", "arch": "Ampere",    "cu_per_hr": 15.00, "best_for": "Heavy training & multi-model pipelines"},
    {"id": "H100", "label": "NVIDIA H100",             "vram": "80 GB", "arch": "Hopper",    "cu_per_hr": 22.00, "best_for": "Maximum throughput training / inference"},
]

ALLOWED_GPUS = {"CPU", "T4", "L4", "G4", "A100", "H100"}
SESSION_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$")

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

# In-memory burn history for live sparkline during server lifetime
_BURN_HISTORY: list[dict[str, Any]] = []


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
        cleaned = s.strip("│").strip()
        if not cleaned or cleaned.upper().startswith("NAME"):
            continue
        parts = [p.strip() for p in re.split(r"\s{2,}|\s*│\s*", cleaned) if p.strip()]
        if not parts:
            continue
        name = parts[0]
        details = " · ".join(parts[1:]) if len(parts) > 1 else ""
        # Infer GPU badge if present
        gpu_match = re.search(r"\b(T4|L4|G4|A100|H100|V5E1|V6E1|CPU)\b", cleaned, re.IGNORECASE)
        gpu = gpu_match.group(1).upper() if gpu_match else "VM"
        sessions.append({
            "name": name,
            "gpu": gpu,
            "details": details,
        })
    return sessions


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
                rows.append({
                    "name": cp_name,
                    "updated": datetime.fromtimestamp(os.path.getmtime(fp)).strftime("%Y-%m-%d %I:%M %p"),
                    "total_s": data.get("TOTAL_S"),
                    "stages": {k: v for k, v in data.items() if k != "TOTAL_S"},
                })
            except Exception:
                continue
    return rows[-20:]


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
            "gpu_tiers": GPU_TIERS,
            "history": [],
            "timings": [],
            "error": "google-colab-cli is not installed. Run: uv tool install google-colab-cli && colab whoami",
        }

    u_rc, u_raw = _run_colab("usage", timeout=15)
    s_rc, s_raw = _run_colab("sessions", timeout=15)
    usage = _parse_usage(u_raw)
    sessions = _parse_sessions(s_raw)
    authenticated = (u_rc == 0 and usage["balance"] is not None)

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

    err = None
    if not authenticated:
        err = "Not signed in to Google Colab CLI. Run `colab whoami` in a terminal to complete one-time OAuth."

    return {
        "cli_installed": True,
        "authenticated": authenticated,
        "updated": now_label,
        "usage": usage,
        "sessions": sessions,
        "sessions_raw": s_raw,
        "gpu_tiers": GPU_TIERS,
        "history": list(_BURN_HISTORY),
        "timings": _scan_optional_timings(),
        "error": err,
    }


def _summary_text(snap: dict[str, Any]) -> str:
    if not snap["cli_installed"]:
        return snap["error"] or "google-colab-cli not installed."
    if not snap["authenticated"]:
        return snap["error"] or "Colab CLI not authenticated."
    u = snap["usage"]
    bal = u["balance"]
    rate = u["rate_per_hr"]
    active = u["active_assignments"]
    sess_str = ", ".join(f"{s['name']} ({s['gpu']})" for s in snap["sessions"]) or "none"
    return (
        f"Colab Compute Units: {bal:.2f} CU | Burn rate: {rate:.2f} CU/hr | "
        f"Active VMs: {active} ({sess_str}). "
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


@mcp.tool(name="open_colab_dashboard", title="Colab GPU", meta=PANE_META)
def open_colab_dashboard() -> CallToolResult:
    """Open the interactive Google Colab NVIDIA GPU & Compute Units dashboard."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=_summary_text(snap))],
        structuredContent=snap,
    )


@mcp.tool(name="colab_usage_summary", title="Check Colab GPU Usage")
def colab_usage_summary() -> CallToolResult:
    """Return current Google Colab compute-unit balance, burn rate, and active GPU sessions."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=_summary_text(snap))],
        structuredContent=snap,
    )


@mcp.tool(name="colab_get_status", meta=APP_ONLY_META)
def colab_get_status() -> CallToolResult:
    """App-only live refresh endpoint for the Colab GPU dashboard."""
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text="ok")],
        structuredContent=snap,
    )


@mcp.tool(name="colab_start_session", meta=APP_ONLY_META)
def colab_start_session(name: str = "gpu-worker", gpu: str = "T4", high_mem: bool = False) -> CallToolResult:
    """App-only action: provision a new Colab GPU or CPU runtime."""
    clean_name = name.strip()
    if not SESSION_NAME_RE.match(clean_name):
        return CallToolResult(
            content=[TextContent(type="text", text="Invalid session name.")],
            structuredContent={"ok": False, "message": "Session name must be 1–32 alphanumeric/dash/underscore characters."},
        )
    gpu_u = gpu.strip().upper()
    if gpu_u not in ALLOWED_GPUS:
        return CallToolResult(
            content=[TextContent(type="text", text="Unsupported GPU.")],
            structuredContent={"ok": False, "message": f"Unsupported GPU '{gpu}'. Choose one of {sorted(ALLOWED_GPUS)}."},
        )

    args = ["new", "-s", clean_name]
    if gpu_u != "CPU":
        args += ["--gpu", gpu_u]
    if high_mem and gpu_u not in ("L4",):
        args.append("--high-mem")

    rc, out = _run_colab(*args, timeout=55)
    snap = _collect_snapshot()
    return CallToolResult(
        content=[TextContent(type="text", text=out or ("Started" if rc == 0 else "Failed"))],
        structuredContent={
            "ok": rc == 0,
            "message": f"Provisioned '{clean_name}' ({gpu_u})" if rc == 0 else (out or "Provision failed"),
            "snapshot": snap,
        },
    )


@mcp.tool(name="colab_stop_session", meta=APP_ONLY_META)
def colab_stop_session(name: str) -> CallToolResult:
    """App-only action: stop a single Colab runtime to stop CU burn."""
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


@mcp.tool(name="colab_stop_all", meta=APP_ONLY_META)
def colab_stop_all() -> CallToolResult:
    """App-only kill switch: stop every active Colab runtime immediately."""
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


@mcp.tool(name="colab_session_url", meta=APP_ONLY_META)
def colab_session_url(name: str) -> CallToolResult:
    """App-only helper: return the Colab web URL attached to an active CLI session."""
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


if __name__ == "__main__":
    mcp.run()
