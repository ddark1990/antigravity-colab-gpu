# Antigravity Colab GPU (`colab-gpu`)

[![License: MIT](https://img.shields.io/badge/License-MIT-22d3ee.svg)](LICENSE)
[![Antigravity MCP App](https://img.shields.io/badge/Antigravity-MCP%20App%20(SEP--1865)-76b900.svg)](plugin.json)
[![Release](https://img.shields.io/badge/release-v1.0.0-brightgreen.svg)](https://github.com/ddark1990/antigravity-colab-gpu/releases)

A native, open-source **Google Antigravity MCP App plugin** for monitoring and controlling **Google Colab NVIDIA GPUs** (`T4`, `L4`, `G4 RTX PRO 6000 96GB Blackwell`, `A100`, `H100`) right from Antigravity's **left sidebar** and **side pane**.

> **Why this exists:** Google AI Ultra & Pro plans bundle **monthly Google Colab compute units** (with 90-day rollover) in a **completely separate pool** from your Antigravity / Gemini usage quota — worth **~200+ hours/month on a 96 GB Blackwell RTX PRO 6000 (`G4`)** or **1,500+ hours/month on a `T4`**. Almost nobody realizes they have this cloud GPU pool sitting unused, or has a clean native GUI inside Antigravity to spin up workers, inspect live VRAM & logs, and prevent idle burn.

---

## Screenshots

### Overview, GPU Tier Picker & Live Billing Control
![Colab GPU Overview Dashboard](assets/preview-overview.png)

### Master-Detail Sessions, Live GPU Telemetry & Quick-Run Console
![Colab GPU Session Inspector & Live Telemetry](assets/preview-sessions.png)

---

## Features

- **Native Antigravity MCP App (`SEP-1865`):** Lives in both the **left sidebar (`Colab GPU`)** and the **side pane `+` menu**, adapting automatically to Antigravity's dark/light theme tokens.
- **Live Compute Units & Burn Guard:** Polls `colab usage` & `colab sessions` every 15s with real-time burn rate (`CU/hr` + `CU/min`), live sparkline, and an emergency **Stop ALL VMs** kill switch.
- **Visual GPU Tier Picker + Smart Auto-Fallback:** Clickable cards for `T4 (16 GB)`, `L4 (24 GB)`, `G4 RTX PRO 6000 Blackwell (96 GB)`, `A100 (80 GB)`, `H100 (80 GB)`, and `CPU` showing exact hours remaining from your live balance. Enable **Auto-Fallback** to automatically cascade down tiers when high-demand GPUs return HTTP `503`.
- **Automatic Work History & Activity Feed:** Auto-syncs every active and completed session from `~/.config/colab-cli/history/*.jsonl` — showing duration, estimated compute units spent, script runs, and file uploads/downloads with exact file names, file sizes, and `remote ↔ local` paths.
- **Click-to-Inspect Logs + Live `nvidia-smi` Probe + Quick-Run Console:** Inspect full ANSI-cleaned stdout/stderr and Python scripts with filter pills (`Work`, `Runs Only`, `Uploads & Downloads`, `Errors`, `All`), probe live VRAM/utilization/temperature/top processes on active VMs, or run 1-click diagnostics (`nvidia-smi`, `Disk & RAM`, `PyTorch CUDA`, `List /content`) and custom Python snippets directly from the dashboard.
- **Bundled Agent Skill (`skills/colab-gpu/SKILL.md`):** Lets your Antigravity agents check balance via `colab_usage_summary` and tear down GPU sessions cleanly when jobs finish.
- **Contributor Demo Mode (`?demo=1`):** Open `server/dashboard.html?demo=1` in any browser to preview and iterate on UI changes in 1 second without burning Colab compute units.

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
