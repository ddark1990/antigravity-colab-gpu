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
  last_job?: string;
  duration_fmt?: string;
  exec_count?: number;
}

interface WorkSession {
  name: string;
  gpu: string;
  shape: string;
  endpoint: string;
  is_active: boolean;
  started: string;
  ended: string;
  duration_s: number | null;
  duration_fmt: string;
  est_cu: number;
  exec_count: number;
  error_count: number;
  upload_count: number;
  download_count: number;
  event_count: number;
  last_job: string;
  last_status: string;
}

interface ActivityItem {
  ts: number;
  time: string;
  session: string;
  gpu: string;
  kind: string;
  status: string;
  title: string;
  detail: string;
  event_index: number;
}

interface LogEvent {
  index: number;
  time: string;
  type: string;
  status: string;
  title: string;
  detail: string;
  code: string;
  output: string;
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
  work_sessions: WorkSession[];
  recent_activity: ActivityItem[];
  gpu_tiers: GpuTier[];
  history: HistoryPoint[];
  timings: TimingRow[];
  error: string | null;
}

const app = new App({ name: 'Colab GPU', version: '0.2.0' }, {});
let selectedGpu = 'T4';
let busy = false;
let pollTimer: number | null = null;
let inspectedSession: string | null = null;
let inspectedIsActive = false;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function escapeHtml(s: string): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c
  ));
}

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
    svg.innerHTML = `<text x="200" y="34" text-anchor="middle" fill="#8d9bb0" font-size="11">Collecting live samples (${history?.length ?? 0}/2)...</text>`;
    return;
  }
  const vals = history.map((h) => h.rate);
  const maxV = Math.max(2, ...vals) * 1.15;
  const pts = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * 392 + 4;
    const y = 54 - (v / maxV) * 44;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `4,54 ${pts.join(' ')} 396,54`;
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

function renderWorkTable(snap: Snapshot) {
  const wb = $('workBody');
  wb.innerHTML = '';

  // Merge active CLI sessions not yet in history + all work_sessions
  const rows: WorkSession[] = [...(snap.work_sessions || [])];
  const known = new Set(rows.map((r) => r.name));
  for (const s of snap.sessions || []) {
    if (!known.has(s.name)) {
      rows.unshift({
        name: s.name,
        gpu: s.gpu,
        shape: 'STANDARD',
        endpoint: s.details || '',
        is_active: true,
        started: 'Active',
        ended: 'Running now',
        duration_s: null,
        duration_fmt: s.duration_fmt || 'Live',
        est_cu: 0,
        exec_count: s.exec_count ?? 0,
        error_count: 0,
        upload_count: 0,
        download_count: 0,
        event_count: 0,
        last_job: s.last_job || s.details || 'Running',
        last_status: 'running',
      });
    }
  }

  if (rows.length === 0) {
    wb.innerHTML = `<tr><td colspan="8" class="empty">No active or logged Colab sessions found yet. Launch a VM above or run <code>colab new</code>.</td></tr>`;
    return;
  }

  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.className = 'clickable';
    tr.onclick = () => openSessionInspector(r.name, r.is_active);

    const statusBadge = r.is_active
      ? `<span class="chip live">● LIVE</span>`
      : r.last_status === 'err'
        ? `<span class="chip err">STOPPED · ERR</span>`
        : `<span class="chip ok">COMPLETED</span>`;

    const gpuCls = r.gpu === 'CPU' ? 'chip cpu' : 'chip';
    const ioSummary = `${r.exec_count} run${r.exec_count === 1 ? '' : 's'} · ↑${r.upload_count} ↓${r.download_count}`;
    const cuTxt = r.est_cu > 0 ? `~${r.est_cu.toFixed(2)} CU` : (r.gpu === 'CPU' ? '0.00' : '--');

    tr.innerHTML = `
      <td><b>${escapeHtml(r.name)}</b><div style="font-size:10.5px;color:var(--muted)">${escapeHtml(r.started)}</div></td>
      <td>${statusBadge}</td>
      <td><span class="${gpuCls}">${escapeHtml(r.gpu)}</span></td>
      <td style="font-variant-numeric:tabular-nums">${escapeHtml(r.duration_fmt)}</td>
      <td style="font-variant-numeric:tabular-nums">${escapeHtml(cuTxt)}</td>
      <td style="color:var(--muted);white-space:nowrap">${escapeHtml(ioSummary)}</td>
      <td style="max-width:250px"><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(r.last_job)}">${escapeHtml(r.last_job)}</div></td>
      <td></td>
    `;

    const tdAct = tr.lastElementChild as HTMLElement;
    tdAct.style.display = 'flex';
    tdAct.style.gap = '5px';
    tdAct.onclick = (e) => e.stopPropagation();

    const btnLogs = document.createElement('button');
    btnLogs.className = 'sm';
    btnLogs.textContent = 'Logs';
    btnLogs.onclick = () => openSessionInspector(r.name, r.is_active);
    tdAct.appendChild(btnLogs);

    if (r.is_active) {
      const btnGpu = document.createElement('button');
      btnGpu.className = 'sm';
      btnGpu.textContent = 'GPU';
      btnGpu.onclick = () => openSessionInspector(r.name, true, true);

      const btnOpen = document.createElement('button');
      btnOpen.className = 'sm';
      btnOpen.textContent = 'Web';
      btnOpen.onclick = () => openSessionWeb(r.name);

      const btnStop = document.createElement('button');
      btnStop.className = 'sm danger';
      btnStop.textContent = 'Stop';
      btnStop.onclick = () => stopSession(r.name);

      tdAct.append(btnGpu, btnOpen, btnStop);
    }

    wb.appendChild(tr);
  }
}

function renderActivityFeed(items: ActivityItem[]) {
  const feed = $('activityFeed');
  feed.innerHTML = '';
  if (!items || items.length === 0) {
    feed.innerHTML = `<div class="empty">No Colab script executions or file transfers logged yet.</div>`;
    return;
  }
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'feed-item';
    row.onclick = () => openSessionInspector(it.session, false);
    const badgeCls = it.kind === 'exec' ? (it.status === 'err' ? 'chip err' : 'chip ok') : 'chip io';
    const badgeLabel = it.kind === 'exec' ? (it.status === 'err' ? 'ERR' : 'RUN') : it.kind.toUpperCase();
    row.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="feed-title">${escapeHtml(it.title)}</div>
        <div class="feed-sub"><b>${escapeHtml(it.session)}</b> (${escapeHtml(it.gpu)}) &bull; ${escapeHtml(it.detail)}</div>
      </div>
      <div style="text-align:right;flex-shrink:0">
        <div><span class="${badgeCls}">${escapeHtml(badgeLabel)}</span></div>
        <div style="font-size:10.5px;color:var(--muted);margin-top:3px">${escapeHtml(it.time)}</div>
      </div>
    `;
    feed.appendChild(row);
  }
}

function renderSnapshot(snap: Snapshot) {
  const dot = $('statusDot');
  const statusText = $('statusText');
  const bal = snap.usage?.balance;
  const rate = snap.usage?.rate_per_hr ?? 0;
  const active = snap.usage?.active_assignments ?? 0;
  const loggedCount = snap.work_sessions?.length ?? 0;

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
  $('kpiActiveSub').textContent = loggedCount > 0 ? `${loggedCount} session${loggedCount === 1 ? '' : 's'} in history` : 'Assigned Colab runtimes';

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

  renderWorkTable(snap);
  renderActivityFeed(snap.recent_activity || []);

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

  // Optional benchmark timings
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

async function openSessionInspector(name: string, isActive: boolean, autoProbeGpu = false) {
  inspectedSession = name;
  inspectedIsActive = isActive;
  const insp = $('inspector');
  insp.classList.add('open');
  $('inspTitle').textContent = `Session Inspector: ${name}`;
  $('inspSub').textContent = isActive ? 'Live VM · showing execution history & optional live GPU probe' : 'Completed session · full stdout/stderr & file transfers from Colab CLI history';
  $('btnInspProbe').style.display = isActive ? 'inline-block' : 'none';
  $('inspGpuBox').style.display = 'none';
  $('inspGpuBox').innerHTML = '';
  $('inspLogs').innerHTML = `<div class="empty">Loading history for ${escapeHtml(name)}...</div>`;
  insp.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  try {
    const res = await app.callServerTool({
      name: 'colab_get_session_log',
      arguments: { name, limit: 40 },
    });
    const sc = res?.structuredContent as { ok?: boolean; total_events?: number; events?: LogEvent[]; message?: string } | undefined;
    if (!sc?.ok || !sc.events?.length) {
      $('inspLogs').innerHTML = `<div class="empty">${escapeHtml(sc?.message || 'No events logged for this session yet.')}</div>`;
    } else {
      $('inspSub').textContent = `${sc.total_events} total events (newest first)`;
      $('inspLogs').innerHTML = sc.events.map((ev) => {
        const badgeCls = ev.type === 'execution'
          ? (ev.status === 'err' ? 'chip err' : 'chip ok')
          : (ev.type === 'upload' || ev.type === 'download') ? 'chip io' : 'chip cpu';
        const outBlock = ev.output ? `<pre class="log-pre">${escapeHtml(ev.output)}</pre>` : '';
        const codeBlock = ev.code
          ? `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:11px;color:var(--cyan)">Show Python code</summary><pre class="log-pre">${escapeHtml(ev.code)}</pre></details>`
          : '';
        return `
          <div class="log-ev">
            <div class="log-ev-head">
              <div><span class="${badgeCls}">${escapeHtml(ev.type.toUpperCase())}</span> <b style="margin-left:6px">${escapeHtml(ev.title)}</b></div>
              <span style="font-size:11px;color:var(--muted)">${escapeHtml(ev.time)}</span>
            </div>
            ${ev.detail && !ev.output ? `<div style="font-size:11.5px;color:var(--muted);margin-top:4px">${escapeHtml(ev.detail)}</div>` : ''}
            ${outBlock}
            ${codeBlock}
          </div>
        `;
      }).join('');
    }
  } catch (e) {
    $('inspLogs').innerHTML = `<div class="empty">Failed to load logs: ${escapeHtml(String(e))}</div>`;
  }

  if (autoProbeGpu && isActive) {
    probeInspectedGpu();
  }
}

async function probeInspectedGpu() {
  if (!inspectedSession || !inspectedIsActive) return;
  const box = $('inspGpuBox');
  box.style.display = 'block';
  box.innerHTML = `<div class="note-box">Probing live NVIDIA GPU &amp; running processes on <b>${escapeHtml(inspectedSession)}</b>...</div>`;
  try {
    const res = await app.callServerTool({
      name: 'colab_probe_gpu',
      arguments: { name: inspectedSession },
    });
    const sc = res?.structuredContent as {
      ok?: boolean;
      message?: string;
      gpu?: { name: string; vram_used_mb: number; vram_total_mb: number; util_pct: number; temp_c: number } | null;
      procs?: string[];
    } | undefined;
    if (!sc?.ok) {
      box.innerHTML = `<div class="note-box" style="color:var(--danger)">GPU probe failed: ${escapeHtml(sc?.message || 'unknown error')}</div>`;
      return;
    }
    const g = sc.gpu;
    const vramPct = g && g.vram_total_mb > 0 ? Math.round((g.vram_used_mb / g.vram_total_mb) * 100) : 0;
    box.innerHTML = `
      <div class="gpu-meter">
        <div><div class="kpi-label">Live GPU</div><b>${escapeHtml(g ? g.name : 'CPU Only')}</b></div>
        <div><div class="kpi-label">VRAM</div><b>${g ? `${g.vram_used_mb} / ${g.vram_total_mb} MiB (${vramPct}%)` : '--'}</b></div>
        <div><div class="kpi-label">GPU Util / Temp</div><b>${g ? `${g.util_pct}% · ${g.temp_c}°C` : '--'}</b></div>
        <div><div class="kpi-label">Top Processes</div><div style="font-size:10.5px;color:var(--muted);font-family:monospace">${(sc.procs || []).slice(0, 3).map(escapeHtml).join('<br>')}</div></div>
      </div>
    `;
  } catch (e) {
    box.innerHTML = `<div class="note-box" style="color:var(--danger)">Probe error: ${escapeHtml(String(e))}</div>`;
  }
}

function setBusy(v: boolean) {
  busy = v;
  ($('btnLaunch') as HTMLButtonElement).disabled = v;
  ($('btnStopAll') as HTMLButtonElement).disabled = v;
  ($('btnRefresh') as HTMLButtonElement).disabled = v;
}

async function refreshNow() {
  if (busy) return;
  try {
    const res = await app.callServerTool({ name: 'colab_get_status', arguments: {} });
    if (res?.structuredContent) {
      renderSnapshot(res.structuredContent as unknown as Snapshot);
    }
  } catch (e) {
    showBanner(`Refresh failed: ${String(e)}`, 'err');
  }
}

async function launchVm() {
  const name = ($('sessName') as HTMLInputElement).value.trim() || 'gpu-worker';
  const highMem = ($('highMemChk') as HTMLInputElement).checked;
  setBusy(true);
  showBanner(`Provisioning '${name}' on ${selectedGpu}... (can take 5–45s)`, 'ok');
  try {
    const res = await app.callServerTool({
      name: 'colab_start_session',
      arguments: { name, gpu: selectedGpu, high_mem: highMem },
    });
    const sc = res?.structuredContent as { ok?: boolean; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) renderSnapshot(sc.snapshot);
    showBanner(sc?.message || 'Done', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Launch error: ${String(e)}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function stopSession(name: string) {
  setBusy(true);
  showBanner(`Stopping '${name}'...`, 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_stop_session', arguments: { name } });
    const sc = res?.structuredContent as { ok?: boolean; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) renderSnapshot(sc.snapshot);
    showBanner(sc?.message || `Stopped ${name}`, sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Stop failed: ${String(e)}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function stopAll() {
  setBusy(true);
  showBanner('Stopping ALL active Colab sessions...', 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_stop_all', arguments: {} });
    const sc = res?.structuredContent as { ok?: boolean; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) renderSnapshot(sc.snapshot);
    showBanner(sc?.message || 'All sessions stopped', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Stop all failed: ${String(e)}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function openSessionWeb(name: string) {
  try {
    const res = await app.callServerTool({ name: 'colab_session_url', arguments: { name } });
    const sc = res?.structuredContent as { ok?: boolean; url?: string; message?: string } | undefined;
    if (sc?.url) {
      await app.openLink({ url: sc.url });
    } else {
      showBanner(sc?.message || 'Could not retrieve Colab URL', 'err');
    }
  } catch (e) {
    showBanner(`Open URL failed: ${String(e)}`, 'err');
  }
}

function setupPolling() {
  const chk = $('autoChk') as HTMLInputElement;
  const restart = () => {
    if (pollTimer !== null) window.clearInterval(pollTimer);
    pollTimer = chk.checked ? window.setInterval(() => refreshNow(), 15000) : null;
  };
  chk.onchange = restart;
  restart();
}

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
$('btnInspClose').onclick = () => $('inspector').classList.remove('open');
$('btnInspProbe').onclick = () => probeInspectedGpu();
renderGpuPills();

(async () => {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  setupPolling();
  refreshNow();
})();
