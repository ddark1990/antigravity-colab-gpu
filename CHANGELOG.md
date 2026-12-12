# Changelog

## v1.0.1 — 2026-12-12
- **MCP Spec & Trust Hygiene:** Declared explicit `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on all 14 MCP tools, clarified subprocess/`colab exec` tool descriptions, added an offline `pytest` unit test suite covering all 14 tools, and added the M8ven Verified Publisher badge.

## v1.0.0 — 2026-12-07
- **Pure GPU Monitor & Cost-Control Cockpit:** Clean 3-tab monochrome layout (**Overview**, **Sessions & Logs**, **Activity Feed**), custom vector plugin icon (`assets/logo.svg`), 4 hero KPI cards, read-only Compute Runway cards with active-tier highlights, and a live-billing Active VM guard with 1-click **Stop VM** / **Stop ALL VMs**.
- **Live GPU, VRAM, System RAM & `/content` Disk Telemetry:** Real-time `nvidia-smi` (GPU %, VRAM, temp, power), RAM & `/content` disk headroom bars, top processes, graceful **Kernel BUSY** detection while long jobs run, and passive **Idle-Burn Warning** badges with configurable threshold (`5 / 10 / 15 / 30 min`).
- **90-Day FIFO Rollover & Expiry Tracker:** Tracks oldest-first monthly grants or exact user-logged grant dates with a **"Use-It-or-Lose-It" daily burn pace** callout when units expire within 30 days.
- **Compute Spend Rollup & Account Health:** Live **Today / Last 7 Days / Last 30 Days** + per-GPU tier spend summary, signed-in Google account & OAuth expiry pill (`colab whoami`), and collapsible **Latest Output Tail** previews on active VM cards.
- **Session History, Log Inspector & VM File Downloads:** Auto-parses `~/.config/colab-cli/history/*.jsonl` with exact file sizes, `remote ↔ local` paths, `/content` VM file browser + 1-click downloads to PC, **Saved on Your PC** strip, and `?demo=1` contributor preview mode.
