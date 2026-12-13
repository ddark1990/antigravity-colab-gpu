"""Unit tests for the antigravity-colab-gpu FastMCP server (all 14 tools + annotations)."""
from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "server"))

import colab_gpu_mcp as srv  # noqa: E402

EXPECTED_TOOLS = {
    "open_colab_dashboard",
    "colab_usage_summary",
    "colab_get_status",
    "colab_get_session_log",
    "colab_probe_gpu",
    "colab_stop_session",
    "colab_stop_all",
    "colab_session_url",
    "colab_save_settings",
    "colab_check_update",
    "colab_clear_history",
    "colab_list_files",
    "colab_download_file",
    "colab_open_local",
}

DESTRUCTIVE_TOOLS = {
    "colab_stop_session",
    "colab_stop_all",
    "colab_clear_history",
}


def _fake_snapshot(active_sessions=None):
    sessions = active_sessions or []
    return {
        "cli_installed": True,
        "authenticated": True,
        "account": {"email": "dev@example.com", "expires_in": "59m"},
        "updated": "12:00:00 PM",
        "usage": {
            "balance": 500.0,
            "rate_per_hr": 1.32 if sessions else 0.0,
            "active_assignments": len(sessions),
        },
        "sessions": sessions,
        "work_sessions": [],
        "error": None,
    }


def test_all_14_tools_declare_all_four_annotations():
    tools = asyncio.run(srv.mcp.list_tools())
    by_name = {t.name: t for t in tools}
    assert set(by_name.keys()) == EXPECTED_TOOLS

    for name, tool in by_name.items():
        ann = tool.annotations
        assert ann is not None, f"{name} missing ToolAnnotations"
        wire = ann.model_dump(by_alias=True)
        for key in ("readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"):
            assert isinstance(wire.get(key), bool), f"{name} missing bool {key}"
        if name in DESTRUCTIVE_TOOLS:
            assert wire["destructiveHint"] is True, f"{name} must declare destructiveHint=True"
            assert wire["readOnlyHint"] is False, f"{name} must declare readOnlyHint=False"
        else:
            assert wire["destructiveHint"] is False, f"{name} should declare destructiveHint=False"


def test_dashboard_summary_and_status_tools():
    snap = _fake_snapshot([{"name": "worker-1", "gpu": "T4"}])
    with mock.patch.object(srv, "_collect_snapshot", return_value=snap):
        r1 = srv.open_colab_dashboard()
        r2 = srv.colab_usage_summary()
        r3 = srv.colab_get_status()

    assert "500.00 CU" in r1.content[0].text
    assert r1.structuredContent == snap
    assert "worker-1 (T4)" in r2.content[0].text
    assert r3.content[0].text == "ok"
    assert r3.structuredContent == snap


def test_colab_get_session_log_valid_and_invalid(tmp_path):
    bad = srv.colab_get_session_log("../escape")
    assert bad.structuredContent["ok"] is False

    log_file = tmp_path / "worker-1.jsonl"
    log_file.write_text(
        json.dumps({"event": "exec_start", "timestamp": "2026-12-08T00:00:00Z", "code": "print(1)"}) + "\n",
        encoding="utf-8",
    )
    with mock.patch.object(srv, "_colab_history_dir", return_value=tmp_path):
        ok = srv.colab_get_session_log("worker-1", limit=10)
    assert ok.structuredContent["ok"] is True
    assert len(ok.structuredContent["events"]) == 1


def test_colab_probe_gpu_success_and_busy():
    bad = srv.colab_probe_gpu("bad name!")
    assert bad.structuredContent["ok"] is False

    payload = {
        "gpu": {"name": "Tesla T4", "vram_used_mb": 512, "vram_total_mb": 15360, "util_pct": 12, "temp_c": 45, "power_w": 28.5},
        "ram": {"used_gb": 2.1, "total_gb": 12.7, "pct": 16.5},
        "disk": {"used_gb": 20.0, "total_gb": 100.0, "free_gb": 80.0, "pct": 20.0},
        "procs": ["123 10.0 1.2 python3"],
        "idle_suspect": False,
    }
    fake_proc = SimpleNamespace(returncode=0, stdout="__GPU_PROBE__" + json.dumps(payload), stderr="")
    with mock.patch.object(srv, "_find_colab_exe", return_value="/usr/bin/colab"), \
         mock.patch.object(srv.subprocess, "run", return_value=fake_proc):
        res = srv.colab_probe_gpu("worker-1")
    assert res.structuredContent["ok"] is True
    assert res.structuredContent["gpu"]["name"] == "Tesla T4"
    assert res.structuredContent["kernel_busy"] is False

    with mock.patch.object(srv, "_find_colab_exe", return_value="/usr/bin/colab"), \
         mock.patch.object(srv.subprocess, "run", side_effect=subprocess.TimeoutExpired("colab", 16)):
        busy = srv.colab_probe_gpu("worker-1")
    assert busy.structuredContent["ok"] is True
    assert busy.structuredContent["kernel_busy"] is True


def test_colab_stop_session_and_stop_all():
    snap = _fake_snapshot([])
    assert srv.colab_stop_session("   ").structuredContent["ok"] is False

    with mock.patch.object(srv, "_run_colab", return_value=(0, "Stopped")) as run_mock, \
         mock.patch.object(srv, "_collect_snapshot", return_value=snap):
        r_one = srv.colab_stop_session("worker-1")
        r_all = srv.colab_stop_all()

    assert r_one.structuredContent["ok"] is True
    assert r_all.structuredContent["ok"] is True
    run_mock.assert_any_call("stop", "-s", "worker-1", timeout=30)
    run_mock.assert_any_call("stop", "--all", timeout=30)


def test_colab_session_url_and_check_update():
    with mock.patch.object(srv, "_run_colab", return_value=(0, "Open https://colab.research.google.com/drive/abc")):
        res = srv.colab_session_url("worker-1")
    assert res.structuredContent["ok"] is True
    assert res.structuredContent["url"] == "https://colab.research.google.com/drive/abc"

    with mock.patch.object(srv, "_run_colab", return_value=(0, "Already up to date")):
        upd = srv.colab_check_update()
    assert upd.structuredContent["ok"] is True
    assert "up to date" in upd.structuredContent["message"].lower()


def test_colab_save_settings():
    snap = _fake_snapshot([])
    with mock.patch.object(srv, "_save_ui_settings") as ui_mock, \
         mock.patch.object(srv, "_save_cli_settings") as cli_mock, \
         mock.patch.object(srv, "_collect_snapshot", return_value=snap):
        res = srv.colab_save_settings(ui_settings={"idle_alert_min": 15}, cli_settings={"default_gpu": "T4"})
    assert res.structuredContent["ok"] is True
    ui_mock.assert_called_once_with({"idle_alert_min": 15})
    cli_mock.assert_called_once_with({"default_gpu": "T4"})


def test_colab_clear_history_protects_active_sessions(tmp_path):
    active_log = tmp_path / "active-vm.jsonl"
    done_log = tmp_path / "finished-vm.jsonl"
    active_log.write_text("{}\n", encoding="utf-8")
    done_log.write_text("{}\n", encoding="utf-8")

    snap = _fake_snapshot([{"name": "active-vm", "gpu": "T4"}])
    with mock.patch.object(srv, "_collect_snapshot", return_value=snap), \
         mock.patch.object(srv, "_colab_history_dir", return_value=tmp_path):
        blocked = srv.colab_clear_history("active-vm")
        cleared = srv.colab_clear_history("")

    assert blocked.structuredContent["ok"] is False
    assert active_log.exists()
    assert cleared.structuredContent["ok"] is True
    assert cleared.structuredContent["removed"] == 1
    assert not done_log.exists()


def test_colab_list_files_and_download_file(tmp_path):
    assert srv.colab_list_files("bad name").structuredContent["ok"] is False

    listing = {"path": "/content", "exists": True, "entries": [{"name": "out.png", "path": "/content/out.png", "is_dir": False, "size": 2048}]}
    fake_proc = SimpleNamespace(returncode=0, stdout="__VM_FILES__" + json.dumps(listing), stderr="")
    with mock.patch.object(srv, "_find_colab_exe", return_value="/usr/bin/colab"), \
         mock.patch.object(srv.subprocess, "run", return_value=fake_proc):
        listed = srv.colab_list_files("worker-1", "/content")
    assert listed.structuredContent["ok"] is True
    assert listed.structuredContent["entries"][0]["name"] == "out.png"

    assert srv.colab_download_file("bad name", "/content/x").structuredContent["ok"] is False

    def _fake_download(*args, **kwargs):
        Path(args[4]).write_bytes(b"hello")
        return (0, "ok")

    with mock.patch.object(srv, "_run_colab", side_effect=_fake_download), \
         mock.patch.object(srv, "_collect_snapshot", return_value=_fake_snapshot([])):
        dl = srv.colab_download_file("worker-1", "/content/out.png", local_dir=str(tmp_path))
    assert dl.structuredContent["ok"] is True
    assert (tmp_path / "out.png").read_bytes() == b"hello"


def test_colab_open_local(tmp_path):
    target = tmp_path / "result.txt"
    target.write_text("ok", encoding="utf-8")

    with mock.patch.object(srv.subprocess, "Popen") as popen_mock:
        res = srv.colab_open_local(str(target))
    assert res.structuredContent["ok"] is True
    assert popen_mock.called

    missing = srv.colab_open_local(str(tmp_path / "does_not_exist" / "deep" / "file.bin"))
    assert missing.structuredContent["ok"] is False


def test_transient_timeout_does_not_falsely_report_logged_out():
    prev = srv._LAST_GOOD_USAGE
    try:
        srv._LAST_GOOD_USAGE = {"balance": 123.45, "rate_per_hr": 0.0, "active_assignments": 0, "raw": ""}
        with mock.patch.object(srv, "_find_colab_exe", return_value="/usr/bin/colab"), \
             mock.patch.object(srv, "_run_colab", side_effect=[(124, "Timed out after 25s"), (0, ""), (0, "0.1.0")]), \
             mock.patch.object(srv, "_get_account_info", return_value={"email": "dev@example.com", "expires_in": "45m"}), \
             mock.patch.object(srv, "_scan_cli_history", return_value=([], [], {})):
            snap = srv._collect_snapshot()
        assert snap["authenticated"] is True
        assert snap["usage"]["balance"] == 123.45
        assert "Not signed in" not in (snap["error"] or "")
        assert "timed out" in (snap["error"] or "").lower()
    finally:
        srv._LAST_GOOD_USAGE = prev
