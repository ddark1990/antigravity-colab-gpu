---
name: colab-gpu
description: Monitor and control Google Colab NVIDIA GPU sessions (T4, L4, G4 RTX PRO 6000 96GB, A100, H100) and Google AI Ultra monthly compute units directly inside Antigravity via google-colab-cli and the Colab GPU MCP App dashboard.
---

# Colab GPU (Google AI Ultra / Pro Compute Units)

Use this skill whenever the user wants to check their Google Colab compute-unit balance, see how many NVIDIA GPU hours remain across tiers (`T4`, `L4`, `G4` 96 GB Blackwell, `A100`, `H100`), launch or stop remote GPU runtimes, or open the live **Colab GPU** dashboard inside Antigravity.

## Quick actions
- **Open the interactive GUI:** call `open_colab_dashboard` (opens in the Antigravity side pane or full-page from the left sidebar).
- **Check balance & active VMs in chat:** call `colab_usage_summary` (or run `colab usage && colab sessions`).
- **Always tear down idle VMs:** compute units drain as long as a GPU runtime stays assigned. Stop finished sessions with `colab stop -s <name>` (or click **Stop ALL VMs** in the dashboard).

## Prerequisites (one-time)
1. Install Google's official CLI: `uv tool install google-colab-cli`
2. Sign in once with your Google AI Ultra / Pro account: `colab whoami`
