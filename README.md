# Antigravity Colab GPU (`colab-gpu`)

[![License: MIT](https://img.shields.io/badge/License-MIT-22d3ee.svg)](LICENSE)
[![Antigravity MCP App](https://img.shields.io/badge/Antigravity-MCP%20App%20(SEP--1865)-76b900.svg)](plugin.json)
[![Release](https://img.shields.io/badge/release-v1.0.0-brightgreen.svg)](https://github.com/ddark1990/antigravity-colab-gpu/releases)
[![M8ven Score](https://m8ven.ai/badge/mcp/ddark1990-antigravity-colab-gpu-zqtj3c?v=95e1eb246fd2bf28a921346e4242631a)](https://m8ven.ai/mcp/ddark1990-antigravity-colab-gpu-zqtj3c?s=readme)

A native, open-source **Google Antigravity MCP App plugin** for **monitoring Google Colab NVIDIA GPUs, compute units, live hardware telemetry, job logs, and spend** (`T4`, `L4`, `G4 RTX PRO 6000 96GB Blackwell`, `A100`, `H100`, plus optional Google TPUs) right inside Antigravity's **left sidebar** and **side pane**.

> **Why this exists:** Google AI Ultra & Pro plans bundle **monthly Google Colab compute units** (with 90-day rollover) in a **completely separate pool** from your Antigravity / Gemini usage quota — enough for **hundreds of hours on a 96 GB Blackwell RTX PRO 6000 (`G4`)** or **thousands of hours on a `T4`**. This plugin gives you a clean, distraction-free live cockpit inside Antigravity to see what's running, monitor GPU/VRAM/RAM/disk usage, track expiring rollover units, inspect job logs & downloaded files, and kill idle VMs with one click.

---

## Screenshots

### Overview, Compute Runway, Spend & Live Billing Guard
![Colab GPU Overview Dashboard](assets/preview-overview.png)

### Master-Detail Sessions, Live GPU Telemetry & Downloaded Files
![Colab GPU Session Inspector & Live Telemetry](assets/preview-sessions.png)

---

## Features

- **Native Antigravity MCP App (`SEP-1865`):** Custom vector icon in both the **left sidebar (`Colab GPU`)** and the **side pane `+` menu**, adapting automatically to Antigravity's dark/light theme tokens.
- **Live Compute Units, Spend & Kill Switch:** Tracks `colab usage` & `colab sessions` with real-time burn rate (`CU/hr` + `CU/min`), live burn sparkline, **Today / Last 7 Days / Last 30 Days + per-tier spend rollup**, per-tier runway cards (highlighting live active tiers), and 1-click **Stop VM** / **Stop ALL VMs** controls.
- **90-Day FIFO Rollover & Expiry Tracker:** Tracks oldest-first monthly grants or exact logged grant dates, counting down days until expiry with a **"Use-It-or-Lose-It" daily burn pace** callout (`CU/day`, `T4 hrs/day`, `G4 hrs/day`) whenever units are within 30 days of expiring.
- **Live GPU, VRAM, System RAM & `/content` Disk Telemetry:** Probe any active VM for live `nvidia-smi` utilization %, VRAM, temperature, power draw, RAM headroom, `/content` disk free space, and top processes — with graceful **Kernel BUSY** detection when a long job is actively crunching (no false timeout errors).
- **Passive Idle-Burn Alerts & Output Tail:** Automatically flags active billing VMs sitting idle past your configurable threshold (`5 / 10 / 15 / 30 min`) with estimated wasted CUs right next to **Stop VM**, plus a collapsible **Latest Output Tail** preview directly on active VM cards.
- **Account & OAuth Health Pill:** Displays your signed-in Google account email and OAuth token expiry (`colab whoami`) right in the header.
- **Automatic Session History, Logs & VM File Downloads:** Auto-syncs `~/.config/colab-cli/history/*.jsonl` with ANSI-cleaned stdout/stderr, Python scripts, **VM Files (`/content`)** browsing + 1-click downloads to PC, and a **Saved on Your PC** strip with **Open Folder** / **Copy Path**.
- **Bundled Agent Skill (`skills/colab-gpu/SKILL.md`):** Teaches your Antigravity agents when to offload heavy compute to Colab GPUs, how to pick tiers, and to always stop VMs cleanly to `0.00/hr` when finished.
- **Contributor Demo Mode (`?demo=1`):** Open `server/dashboard.html?demo=1` in any browser to preview UI changes instantly without burning compute units.

---

## Best Use Cases for Colab GPU Offload

| Workload | Recommended Tier | Why |
|---|---|---|
| **Parallel headless Blender bakes & Cycles renders** | `T4` (16 GB) / `L4` (24 GB) | Batch 2–6 assets in parallel (~2.6s T4 boot) with 0% local GPU / game-engine slowdown |
| **Open-weights image, texture & audio generation** | `L4` (24 GB) / `T4` (16 GB) | Run Flux, SDXL, Whisper, Kokoro/Bark, or `rembg` without fighting for local VRAM |
| **Open-weights 3D mesh generation** (`TRELLIS`, `Hunyuan3D-2`, `TripoSR`) | `G4` (96 GB) / `L4` / `A100` | Great for organic props, terrain pieces, and rapid blockouts |
| **Local LLMs, fine-tuning & batch evals** (vLLM, LoRA, embeddings) | `G4` (96 GB) / `A100` / `H100` | Fits 70B+ models and heavy training jobs beyond consumer GPUs |
| **JAX / Flax / PyTorch XLA** | `V5E1` / `V6E1` TPUs | Dedicated TPU runtimes toggleable right inside Settings |
| **Keep Local** | Your PC | Interactive 3D/game viewports, live PlayMode QA, tiny `< 5s` scripts |

---

## Quick Install (2 Commands — No Restart Required)

### 1. One-time Colab CLI setup
Install [`uv`](https://docs.astral.sh/uv/) and Google's official [`google-colab-cli`](https://github.com/googlecolab/google-colab-cli), then sign in once (stores OAuth cleanly in your OS keyring):

```bash
uv tool install google-colab-cli
colab whoami
colab usage
```

### 2. Clone into Antigravity's plugins folder

**Windows (PowerShell):**
```powershell
git clone https://github.com/ddark1990/antigravity-colab-gpu.git "$HOME\.gemini\config\plugins\colab-gpu"
```

**macOS / Linux:**
```bash
git clone https://github.com/ddark1990/antigravity-colab-gpu.git ~/.gemini/config/plugins/colab-gpu
```

Antigravity auto-discovers `plugin.json` and adds **Colab GPU** to your left sidebar and side-pane `+` menu immediately.

> **Updating an existing install:** Run `git pull` inside `~/.gemini/config/plugins/colab-gpu`, then toggle `colab-gpu` off/on once in Antigravity's **Plugins** manager so the cached Python MCP server restarts.

---

## Architecture

```mermaid
flowchart LR
    UI["Antigravity Sidebar / Side Pane<br/>(server/dashboard.html · SEP-1865)"]
    MCP["FastMCP Server<br/>(server/colab_gpu_mcp.py)"]
    CLI["google-colab-cli<br/>(OS Keyring OAuth)"]
    HIST["~/.config/colab-cli/history/*.jsonl<br/>(Auto Session & Job Logs)"]
    CLOUD["Google Colab NVIDIA GPUs<br/>(T4 · L4 · G4 96GB · A100 · H100)"]

    UI <-->|MCP App JSON-RPC| MCP
    MCP --> CLI
    MCP --> HIST
    CLI <--> CLOUD
```

---

## Developing & Contributing

Pull requests, new GPU diagnostics, cost guards, and UI enhancements are very welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for the full dev workflow.

```bash
cd ui
npm install
npm run build
# Preview UI instantly in any browser without burning compute units:
# Open server/dashboard.html?demo=1
```

## Security & Privacy
- **100% local execution:** The MCP server runs locally over stdio and only invokes Google's official `colab` CLI and reads your local `~/.config/colab-cli/history/` folder.
- **Zero hardcoded keys, paths, or telemetry:** No credentials or external endpoints are bundled or contacted by this plugin.

## License
[MIT](LICENSE)
