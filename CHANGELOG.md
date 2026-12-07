# Changelog

## v1.0.0 — 2026-12-07
- **Full UI Redesign:** Clean 3-tab flagship layout (**Overview & Launch**, **Sessions & Logs**, **Activity Feed**), 4 hero KPI cards with crisp SVG icons, clickable visual NVIDIA GPU tier cards with per-tier hours remaining, and a live-billing Active VM control banner.
- **Smart Auto-Fallback Launch:** Automatically cascades across NVIDIA GPU tiers (`H100 → G4 → A100 → L4 → T4`) when a requested tier returns `503` congestion.
- **Automatic Session Work History & Exact File Transfer Details:** Auto-parses `~/.config/colab-cli/history/*.jsonl` with exact file names, file sizes, `remote ↔ local` paths, human-readable pipeline step titles, and smart filtering (`Work`, `Runs Only`, `Uploads & Downloads`, `Errors`, `All Events`).
- **Live GPU Telemetry & Quick-Run Console:** Probe real-time `nvidia-smi` (VRAM, GPU utilization %, temperature, top processes) and run 1-click diagnostics or custom Python snippets on active VMs right inside Antigravity.
- **Contributor Demo Mode (`?demo=1`):** Preview the full UI in any browser without Colab auth or compute-unit burn.
