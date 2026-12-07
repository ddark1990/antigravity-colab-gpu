# Antigravity Colab GPU (`colab-gpu` Plugin)

A native **Antigravity MCP App plugin** that brings your **Google AI Ultra / Pro Google Colab NVIDIA GPU compute units** directly into Antigravity's **left sidebar** and **side pane** — complete with live compute-unit monitoring, per-GPU runway gauges (`T4`, `L4`, `G4 RTX PRO 6000 96GB`, `A100`, `H100`), 1-click cloud GPU launch, and an emergency **Stop ALL VMs** kill switch.

> **Why this exists:** Google AI Ultra plans bundle **1,000–2,000 monthly Google Colab compute units** (with 90-day rollover) in a **completely separate pool** from your Gemini / Antigravity usage quota — worth ~200 hours/month on a 96 GB Blackwell RTX PRO 6000 (`G4`) or 1,500+ hours on a `T4`, and almost nobody knows they have it or has a clean way to track and control it inside Antigravity.

## Features
- **Native Antigravity GUI (MCP App / SEP-1865):** Opens full-page from the **left sidebar (`Colab GPU`)**, from the **side pane `+` menu**, or inline when an agent calls `open_colab_dashboard`. Automatically adapts to Antigravity's light/dark theme tokens.
- **Live Compute Unit Monitor:** Auto-polls `colab usage` and `colab sessions` every 15 seconds with a live burn-rate trend sparkline.
- **Automatic Session Work History & Job Feed:** Auto-reads `~/.config/colab-cli/history/*.jsonl` so you immediately see **both active and completed sessions** (GPU tier, duration, estimated compute units burned, script runs, uploads/downloads) plus a live chronological activity feed.
- **Click-to-Inspect Session Logs & Live GPU Probe:** Click any session or job to inspect full ANSI-cleaned stdout/stderr output and Python code — or click **GPU** on any running VM to run a live `nvidia-smi` + `ps` probe (VRAM used/total, GPU utilization %, temperature, active processes).
- **Estimated Hours Remaining by NVIDIA Tier:** Instantly shows how many hours your balance buys across **T4 (16 GB)**, **L4 (24 GB)**, **G4 RTX PRO 6000 Blackwell (96 GB)**, **A100 (80 GB)**, and **H100 (80 GB)**.
- **1-Click VM Launch & Kill Switch:** Spin up a named GPU/CPU VM (with optional High-RAM), open its attached Colab web view, stop individual sessions, or hit **Stop ALL VMs** so idle runtimes never drain compute units.
- **Bundled Agent Skill (`skills/colab-gpu/SKILL.md`):** Teaches your Antigravity agents to check balance via `colab_usage_summary` and tear down sessions cleanly.
- **Optional Job Timings Table:** Set `COLAB_TIMINGS_DIRS` (path-separated directories) to automatically display recorded `colab_timings.json` offload benchmarks (e.g. headless Blender Cycles/OptiX runs or open-weights 3D/AI pipelines).

## Prerequisites (one-time)
1. Install [`uv`](https://docs.astral.sh/uv/) and Google's official Colab CLI:
   ```bash
   uv tool install google-colab-cli
   ```
2. Sign in once with your Google AI Ultra / Pro account (caches OAuth token in your OS keyring):
   ```bash
   colab whoami
   colab usage
   ```

## Install into Antigravity (2 commands, no restart needed)
Clone straight into Antigravity's user plugins directory:

**Windows (PowerShell):**
```powershell
git clone https://github.com/ddark1990/antigravity-colab-gpu.git "$HOME\.gemini\config\plugins\colab-gpu"
```

**macOS / Linux:**
```bash
git clone https://github.com/ddark1990/antigravity-colab-gpu.git ~/.gemini/config/plugins/colab-gpu
```

Antigravity auto-discovers `plugin.json` and adds **Colab GPU** to your left sidebar and side pane `+` menu immediately.

## Building the UI from source
`server/dashboard.html` is pre-bundled (self-contained single-file HTML with `@modelcontextprotocol/ext-apps` inlined for strict CSP compliance). To modify and rebuild the UI:
```bash
cd ui
npm install
npm run build
```

## License
MIT — see [LICENSE](LICENSE).
