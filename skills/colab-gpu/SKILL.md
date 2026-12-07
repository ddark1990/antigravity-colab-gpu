---
name: colab-gpu
description: Monitor, control, and offload heavy GPU workloads to Google Colab NVIDIA GPUs (T4, L4, G4 RTX PRO 6000 96GB, A100, H100, and TPUs) using Google AI Ultra / Pro monthly compute units inside Antigravity.
---

# Google Colab GPU Offload & Control (`colab-gpu`)

Use this skill whenever the user wants to check Google Colab compute units, launch or stop cloud GPUs, inspect Colab job logs, or decide whether to offload heavy compute to Google Colab instead of tying up their local machine.

## Key Fact: Separate Quota Pool
Google AI Ultra / Pro **Colab Compute Units** are a **separate monthly pool** (with 90-day rollover) that does **not** consume Gemini or Antigravity usage quota. Always check balance before large runs with `colab_usage_summary` (or open the **Colab GPU** sidebar panel via `open_colab_dashboard`).

## When to Offload to Colab vs. Keep Local

| Workload | Recommended Tier | Why |
|---|---|---|
| **Parallel headless Blender bakes & Cycles renders** (weapons, props, buildings, ships) | `T4` (16 GB, `~1.32 CU/hr`) or `L4` (24 GB, `~4.82 CU/hr`) | Spin up 2–6 VMs in parallel (~2.6 s boot on T4) with zero local GPU/Unity lag. Prefer `CUDA` for `ShaderNodeBevel` baking on T4 and `OPTIX` for Cycles rendering. |
| **Open-weights AI image / texture / audio gen** (Flux, SDXL, Whisper, Kokoro/Bark, rembg) | `L4` (24 GB) or `T4` (16 GB) | Clean batch generation without competing for local VRAM. |
| **Open-weights AI 3D generation** (`TRELLIS`, `Hunyuan3D-2`, `SPAR3D`, `TripoSR`) | `G4` (96 GB, `~10 CU/hr`) or `L4`/`A100` (use `T4` only for lightweight `TripoSR` blockouts) | Best for organic props, rocks, flora, and rough blockouts — keep crisp hero hard-surface assets on native Blender scripts. |
| **Local LLMs / embeddings / batch evals / fine-tuning** (vLLM, LoRA, datasets) | `G4` (96 GB), `A100` (80 GB, `~15 CU/hr`), or `H100` (80 GB, `~22 CU/hr`) | Fits 70B+ models or heavy training runs that exceed consumer GPUs. |
| **JAX / Flax / PyTorch XLA** | `V5E1` / `V6E1` TPUs | Dedicated TPU acceleration via `colab new --tpu V5E1`. |
| **Keep Local (do NOT offload)** | Local PC | Interactive viewports (`blenderwright`, Unity Editor), live PlayMode visual/perf captures, and tiny `< 5 s` scripts. |

## Mandatory Operating Rules
1. **Check balance & active VMs first:** call `colab_usage_summary` or `colab usage` before provisioning.
2. **Use Auto-Fallback on congestion:** high-demand tiers (`G4`, `A100`, `H100`, `L4`) can return HTTP `503` during peak hours — enable Auto-Fallback (`H100 → G4 → A100 → L4 → T4`) or pass `--fallback` so jobs do not stall.
3. **Run independent jobs in parallel:** spin up separate named sessions (`-s worker-1`, `-s worker-2`) when batching multiple assets or experiments.
4. **Always stop finished VMs immediately:** idle Colab GPUs continue burning compute units until stopped (`colab stop -s <name>` or `colab stop --all`), then verify `Active assignments: 0` / `Usage rate: 0.00/hr`.
5. **Respect Standard RAM limits (12.7 GB):** free large auxiliary models (like `rembg` ONNX weights) before loading multi-GB checkpoints, or pass `--high-mem` where supported.
