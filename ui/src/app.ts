import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface GpuTier {
  id: string;
  label: string;
  vram: string;
  arch: string;
  cu_per_hr: number;
  best_for: string;
}

interface SessionItem {
  name: string;
  gpu: string;
  details: string;
}

interface HistoryPoint {
  t: string;
  ts: number;
  balance: number;
  rate: number;
  active: number;
}

interface TimingRow {
  name: string;
  updated: string;
  total_s: number | null;
  stages: Record<string, number>;
}

interface Snapshot {
  cli_installed: boolean;
  authenticated: boolean;
  updated: string;
  usage: {
    balance: number | null;
    rate_per_hr: number;
    active_assignments: number;
    raw: string;
  };
  sessions: SessionItem[];
  gpu_tiers: GpuTier[];
  history: HistoryPoint[];
  timings: TimingRow[];
  error: string | null;
}

const app = new App({ name: 'Colab GPU', version: '1.0.0' }, {});
let selectedGpu = 'T4';
let busy = false;
let pollTimer: number | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function showBanner(msg: string, kind: 'ok' | 'err' = 'ok') {
  const b = $('banner');
  $('bannerMsg').textContent = msg;
  b.className = `banner show ${kind}`;
}

function hideBanner() {
  $('banner').className = 'banner';
}

function renderGpuPills() {
  const gpus = [
    { id: 'T4', label: 'T4 16GB' },
    { id: 'L4', label: 'L4 24GB' },
    { id: 'G4', label: 'G4 96GB' },
    { id: 'A100', label: 'A100 80GB' },
    { id: 'H100', label: 'H100 80GB' },
    { id: 'CPU', label: 'CPU' },
  ];
  const wrap = $('gpuPills');
  wrap.innerHTML = '';
  for (const g of gpus) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `gpu-pill${selectedGpu === g.id ? ' active' : ''}`;
    btn.textContent = g.label;
    btn.onclick = () => {
      selectedGpu = g.id;
      renderGpuPills();
    };
    wrap.appendChild(btn);
  }
}

function renderSparkline(history: HistoryPoint[]) {
  const svg = $('sparkSvg');
  if (!history || history.length < 2) {
    svg.innerHTML = `<text x="200" y="36" text-anchor="middle" fill="#8d9bb0" font-size="11">Collecting live samples (${history?.length ?? 0}/2)...</text>`;
    return;
  }
  const vals = history.map((h) => h.rate);
  const maxV = Math.max(2, ...vals) * 1.15;
  const pts = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * 392 + 4;
    const y = 58 - (v / maxV) * 48;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `4,58 ${pts.join(' ')} 396,58`;
  svg.innerHTML = `
    <defs>
      <linearGradient id="sp" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="#22d3ee" stop-opacity="0.0"/>
      </linearGradient>
    </defs>
    <polygon points="${area}" fill="url(#sp)"/>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#22d3ee" stroke-width="2" stroke-linejoin="round"/>
  `;
  $('sparkHint').textContent = `${history.length} samples (peak ${Math.max(...vals).toFixed(2)} CU/hr)`;
}

function renderSnapshot(snap: Snapshot) {
  const dot = $('statusDot');
  const statusText = $('statusText');
  const bal = snap.usage?.balance;
  const rate = snap.usage?.rate_per_hr ?? 0;
  const active = snap.usage?.active_assignments ?? 0;

  if (snap.error) {
    dot.className = 'dot err';
    statusText.textContent = `Needs setup · ${snap.updated}`;
    showBanner(snap.error, 'err');
  } else if (rate > 0) {
    dot.className = 'dot burn';
    statusText.textContent = `Burning ${rate.toFixed(2)} CU/hr · Updated ${snap.updated}`;
  } else {
    dot.className = 'dot';
    statusText.textContent = `Idle (0 CU/hr) · Updated ${snap.updated}`;
  }

  $('kpiBal').textContent = bal !== null && bal !== undefined ? `${bal.toFixed(2)} CU` : '--';
  const rateEl = $('kpiRate');
  rateEl.textContent = `${rate.toFixed(2)} / hr`;
  rateEl.className = `kpi-val ${rate > 0 ? 'c-warn' : 'c-ok'}`;
  $('kpiRateSub').textContent = rate > 0 ? `~${(rate / 60).toFixed(3)} CU / minute` : 'Zero compute units burning';

  $('kpiActive').textContent = String(active);
  if (bal !== null && bal !== undefined && rate > 0) {
    const hrs = bal / rate;
    $('kpiRunway').textContent = `${hrs >= 100 ? hrs.toFixed(0) : hrs.toFixed(1)} hrs`;
    $('kpiRunwaySub').textContent = `At live ${rate.toFixed(2)} CU/hr burn`;
  } else if (bal !== null && bal !== undefined) {
    $('kpiRunway').textContent = `~${Math.round(bal / 10)}h G4`;
    $('kpiRunwaySub').textContent = 'Idle · est. 96 GB Blackwell hrs';
  } else {
    $('kpiRunway').textContent = '--';
  }

  // Sessions table
  const sb = $('sessBody');
  sb.innerHTML = '';
  if (!snap.sessions || snap.sessions.length === 0) {
    sb.innerHTML = `<tr><td colspan="3" class="empty">No active Colab GPU sessions running.</td></tr>`;
  } else {
    for (const s of snap.sessions) {
      const tr = document.createElement('tr');
      const tdName = document.createElement('td');
      tdName.innerHTML = `<b>${escapeHtml(s.name)}</b>` + (s.details ? `<div style="font-size:11px;color:var(--muted)">${escapeHtml(s.details)}</div>` : '');
      const tdGpu = document.createElement('td');
      tdGpu.innerHTML = `<span class="chip">${escapeHtml(s.gpu)}</span>`;
      const tdAct = document.createElement('td');
      tdAct.style.display = 'flex';
      tdAct.style.gap = '6px';

      const btnOpen = document.createElement('button');
      btnOpen.textContent = 'Open';
      btnOpen.onclick = () => openSessionWeb(s.name);

      const btnStop = document.createElement('button');
      btnStop.className = 'danger';
      btnStop.textContent = 'Stop';
      btnStop.onclick = () => stopSession(s.name);

      tdAct.append(btnOpen, btnStop);
      tr.append(tdName, tdGpu, tdAct);
      sb.appendChild(tr);
    }
  }

  // GPU Tier runway bars
  const tl = $('tierList');
  tl.innerHTML = '';
  const tiers = snap.gpu_tiers || [];
  const maxHrs = bal ? Math.max(1, bal / 1.32) : 1;
  for (const t of tiers) {
    const hrs = bal !== null && bal !== undefined ? bal / t.cu_per_hr : 0;
    const pct = bal ? Math.min(100, Math.max(4, Math.log10(hrs + 1) / Math.log10(maxHrs + 1) * 100)) : 0;
    const row = document.createElement('div');
    row.className = 'tier-row';
    row.innerHTML = `
      <div class="tier-top">
        <span><b>${escapeHtml(t.label)}</b> <span class="tier-meta">(${escapeHtml(t.vram)} &bull; ~${t.cu_per_hr} CU/hr)</span></span>
        <b>${bal !== null && bal !== undefined ? `${hrs >= 100 ? Math.round(hrs) : hrs.toFixed(1)} hrs` : '--'}</b>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
    `;
    tl.appendChild(row);
  }

  renderSparkline(snap.history || []);

  // Optional timings
  const tc = $('timingsCard');
  if (snap.timings && snap.timings.length > 0) {
    tc.style.display = 'block';
    const tb = $('timingsBody');
    tb.innerHTML = snap.timings.map((r) => {
      const br = Object.entries(r.stages || {}).map(([k, v]) => `${escapeHtml(k)}: ${v}s`).join(' · ');
      return `<tr><td><b>${escapeHtml(r.name)}</b></td><td>${escapeHtml(r.updated)}</td><td><b>${r.total_s ? `${r.total_s.toFixed(1)}s` : '--'}</b></td><td style="color:var(--muted);font-size:11.5px">${br}</td></tr>`;
    }).join('');
  } else {
    tc.style.display = 'none';
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
}

function setBusy(v: boolean) {
  busy = v;
  ($('btnRefresh') as HTMLButtonElement).disabled = v;
  ($('btnStopAll') as HTMLButtonElement).disabled = v;
  ($('btnLaunch') as HTMLButtonElement).disabled = v;
}

async function refreshNow() {
  if (busy) return;
  setBusy(true);
  try {
    const res = await app.callServerTool({ name: 'colab_get_status', arguments: {} });
    if (res.structuredContent) {
      renderSnapshot(res.structuredContent as unknown as Snapshot);
    }
  } catch (e) {
    showBanner(`Refresh failed: ${e}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function launchVm() {
  if (busy) return;
  const name = ($('sessName') as HTMLInputElement).value.trim() || 'gpu-worker';
  const highMem = ($('highMemChk') as HTMLInputElement).checked;
  setBusy(true);
  showBanner(`Provisioning '${name}' on ${selectedGpu}... (can take up to 45s on higher tiers)`, 'ok');
  try {
    const res = await app.callServerTool({
      name: 'colab_start_session',
      arguments: { name, gpu: selectedGpu, high_mem: highMem },
    });
    const sc = res.structuredContent as any;
    showBanner(sc?.message || 'Done', sc?.ok ? 'ok' : 'err');
    if (sc?.snapshot) renderSnapshot(sc.snapshot as Snapshot);
  } catch (e) {
    showBanner(`Launch error: ${e}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function stopSession(name: string) {
  if (busy) return;
  setBusy(true);
  showBanner(`Stopping '${name}'...`, 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_stop_session', arguments: { name } });
    const sc = res.structuredContent as any;
    showBanner(sc?.message || `Stopped ${name}`, sc?.ok ? 'ok' : 'err');
    if (sc?.snapshot) renderSnapshot(sc.snapshot as Snapshot);
  } catch (e) {
    showBanner(`Stop failed: ${e}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function stopAll() {
  if (busy) return;
  setBusy(true);
  showBanner('Stopping ALL active Colab runtimes...', 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_stop_all', arguments: {} });
    const sc = res.structuredContent as any;
    showBanner(sc?.message || 'Stopped all sessions', sc?.ok ? 'ok' : 'err');
    if (sc?.snapshot) renderSnapshot(sc.snapshot as Snapshot);
  } catch (e) {
    showBanner(`Stop-all failed: ${e}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function openSessionWeb(name: string) {
  try {
    const res = await app.callServerTool({ name: 'colab_session_url', arguments: { name } });
    const sc = res.structuredContent as any;
    if (sc?.ok && sc?.url) {
      const caps = app.getHostCapabilities() as any;
      if (caps?.openLinks) {
        await app.openLink({ url: sc.url });
      } else {
        showBanner(`Colab URL: ${sc.url}`, 'ok');
      }
    } else {
      showBanner(sc?.message || 'Could not resolve Colab URL', 'err');
    }
  } catch (e) {
    showBanner(`Open URL failed: ${e}`, 'err');
  }
}

function setupPolling() {
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    if (($('autoChk') as HTMLInputElement).checked && !busy) {
      refreshNow();
    }
  }, 15000);
}

// Register handlers BEFORE app.connect() per SEP-1865 / Antigravity MCP Apps spec
app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    renderSnapshot(result.structuredContent as unknown as Snapshot);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

$('btnRefresh').onclick = () => refreshNow();
$('btnStopAll').onclick = () => stopAll();
$('btnLaunch').onclick = () => launchVm();
$('bannerClose').onclick = () => hideBanner();
renderGpuPills();

(async () => {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  setupPolling();
  // Fetch immediately in case launched directly as a sidebar view
  refreshNow();
})();
