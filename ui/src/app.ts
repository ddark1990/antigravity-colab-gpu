import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface CuGrant {
  date: string;
  amount: number;
  label: string;
}

interface RolloverBucket {
  label: string;
  granted: string;
  expires: string;
  days_left: number;
  granted_cu: number;
  remaining_cu: number;
  status: 'urgent' | 'soon' | 'ok';
}

interface RolloverSummary {
  mode: 'custom' | 'estimated';
  monthly_grant_cu: number;
  renewal_day: number;
  expiring_soon_cu: number;
  next_expiry_date: string;
  next_expiry_days: number | null;
  next_expiry_cu: number;
  daily_pace_cu?: number;
  daily_pace_t4_hrs?: number;
  daily_pace_g4_hrs?: number;
  untracked_cu: number;
  buckets: RolloverBucket[];
}

interface AccountInfo {
  ok: boolean;
  email: string;
  provider: string;
  expires_in: string;
}

interface SpendSummary {
  today_cu: number;
  week_cu: number;
  month_cu: number;
  total_cu: number;
  sessions_today: number;
  sessions_7d: number;
  sessions_30d: number;
  by_tier: { gpu: string; sessions: number; hours: number; cu: number }[];
}

interface VmTelemetry {
  kernel_busy?: boolean;
  probed_at?: string;
  idle_suspect?: boolean;
  message?: string;
  gpu?: { name: string; vram_used_mb: number; vram_total_mb: number; util_pct: number; temp_c: number; power_w?: number | null } | null;
  ram?: { used_gb: number; total_gb: number; pct: number } | null;
  disk?: { used_gb: number; total_gb: number; free_gb: number; pct: number } | null;
  procs?: string[];
}

interface UiSettings {
  auto_refresh_sec: number;
  show_auto_refresh_in_header: boolean;
  show_tpus: boolean;
  hide_ls_by_default: boolean;
  animations: boolean;
  download_dir?: string;
  monthly_grant_cu?: number;
  renewal_day?: number;
  idle_alert_min?: number;
  cu_grants?: CuGrant[];
}

interface DownloadedFile {
  name: string;
  local_path: string;
  remote_path: string;
  exists: boolean;
  size_fmt: string;
  time: string;
}

interface VmFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  size_fmt: string;
}

interface CliSettings {
  enable_update_check: boolean;
  use_public_api: boolean;
  latest_version: string;
  public_api_supported: boolean;
  tunnel_api_supported: boolean;
  cli_version: string;
  config_path: string;
}

interface GpuTier {
  id: string;
  label: string;
  vram: string;
  arch: string;
  cu_per_hr: number;
  kind?: string;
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
  last_output_tail?: string;
  last_status: string;
  idle_min?: number | null;
  idle_alert?: boolean;
  idle_wasted_cu?: number;
  downloaded_files?: DownloadedFile[];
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
  local_path?: string;
  local_exists?: boolean;
  event_index: number;
}

interface LogEvent {
  index: number;
  time: string;
  type: string;
  status: string;
  title: string;
  detail: string;
  local_path?: string;
  remote_path?: string;
  local_exists?: boolean;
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

interface Snapshot {
  cli_installed: boolean;
  authenticated: boolean;
  account?: AccountInfo;
  updated: string;
  usage: {
    balance: number | null;
    rate_per_hr: number;
    active_assignments: number;
    raw: string;
  };
  rollover?: RolloverSummary;
  spend_summary?: SpendSummary;
  telemetry?: Record<string, VmTelemetry>;
  sessions: SessionItem[];
  work_sessions: WorkSession[];
  recent_activity: ActivityItem[];
  gpu_tiers: GpuTier[];
  history: HistoryPoint[];
  ui_settings?: UiSettings;
  cli_settings?: CliSettings;
  error: string | null;
}

const app = new App({ name: 'Colab GPU', version: '1.0.0' }, {});
let appliedDefaults = false;
let busy = false;
let pollTimer: number | null = null;
let latestSnap: Snapshot | null = null;
let uiSettings: UiSettings = {
  auto_refresh_sec: 15,
  show_auto_refresh_in_header: false,
  show_tpus: false,
  hide_ls_by_default: true,
  animations: true,
  monthly_grant_cu: 400,
  renewal_day: 1,
  idle_alert_min: 10,
  cu_grants: [],
};
let draftGrants: CuGrant[] = [];
let activeTab = 'overview';
let selectedSession: string | null = null;
let selectedSessionActive = false;
let selectedSessionEvents: LogEvent[] = [];
let activeSubtab = 'logs';
let vmFilesPath = '/content';
let logFilter = 'work';
let feedFilter = 'all';
let feedQuery = '';

const isDemo = new URLSearchParams(window.location.search).get('demo') === '1';
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string): string {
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

function switchTab(tab: string) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach((el) => {
    el.classList.toggle('active', (el as HTMLElement).dataset.tab === tab);
  });
  document.querySelectorAll('.panel').forEach((el) => {
    el.classList.toggle('active', el.id === `panel-${tab}`);
  });
  if (tab === 'sessions' && !selectedSession && latestSnap) {
    const merged = getMergedSessions(latestSnap);
    if (merged.length > 0) selectSession(merged[0].name, merged[0].is_active);
  }
}

function getMergedSessions(snap: Snapshot): WorkSession[] {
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
        started: 'Active now',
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
  return rows;
}

function renderGpuGrid(snap: Snapshot) {
  const bal = snap.usage?.balance;
  const tiers = (snap.gpu_tiers || []).filter((t) => uiSettings.show_tpus || t.kind !== 'tpu');
  const maxHrs = bal ? Math.max(1, bal / 1.32) : 1;
  const liveCountByTier: Record<string, number> = {};
  for (const s of snap.sessions || []) {
    const g = (s.gpu || '').toUpperCase();
    liveCountByTier[g] = (liveCountByTier[g] || 0) + 1;
  }
  const grid = $('gpuGrid');
  grid.innerHTML = '';
  for (const t of tiers) {
    const liveN = liveCountByTier[t.id.toUpperCase()] || 0;
    const card = document.createElement('div');
    card.className = `gpu-card${liveN > 0 ? ' active-tier' : ''}`;
    card.title = t.best_for || t.label;
    const hrs = bal !== null && bal !== undefined && t.cu_per_hr > 0 ? bal / t.cu_per_hr : 0;
    const hrsTxt = bal !== null && bal !== undefined && t.cu_per_hr > 0
      ? `~${hrs >= 100 ? Math.round(hrs).toLocaleString() : hrs.toFixed(1)} hrs`
      : '--';
    const pct = bal ? Math.min(100, Math.max(8, (Math.log10(hrs + 1) / Math.log10(maxHrs + 1)) * 100)) : 0;
    card.innerHTML = `
      <div class="gpu-card-top">
        <span class="gpu-id">${esc(t.id)}${liveN > 0 ? ` <span class="chip live" style="margin-left:4px;font-size:9.5px">● ${liveN} LIVE</span>` : ''}</span>
        <span class="gpu-vram">${esc(t.vram)}</span>
      </div>
      <div class="gpu-name" title="${esc(t.best_for || t.label)}">${esc(t.label)}</div>
      <div class="gpu-meta">
        <span class="gpu-hrs">${esc(hrsTxt)}</span>
        <span class="gpu-rate">${t.cu_per_hr} CU/hr</span>
      </div>
      <div class="tier-bar"><div class="tier-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
    `;
    grid.appendChild(card);
  }
}

function renderSpendSummary(snap: Snapshot) {
  const sp = snap.spend_summary;
  const grid = $('spendGrid');
  const tiers = $('spendTiers');
  const hint = $('spendHint');
  if (!sp) {
    grid.innerHTML = '';
    tiers.innerHTML = `<div class="hint">No completed session spend recorded yet.</div>`;
    return;
  }
  hint.textContent = `${sp.total_cu.toFixed(2)} CU across all logged sessions`;
  grid.innerHTML = `
    <div class="spend-cell">
      <div class="kpi-label">Today</div>
      <div class="spend-val">${sp.today_cu.toFixed(2)} CU</div>
      <div class="hint">${sp.sessions_today} session${sp.sessions_today === 1 ? '' : 's'}</div>
    </div>
    <div class="spend-cell">
      <div class="kpi-label">Last 7 Days</div>
      <div class="spend-val">${sp.week_cu.toFixed(2)} CU</div>
      <div class="hint">${sp.sessions_7d} session${sp.sessions_7d === 1 ? '' : 's'}</div>
    </div>
    <div class="spend-cell">
      <div class="kpi-label">Last 30 Days</div>
      <div class="spend-val">${sp.month_cu.toFixed(2)} CU</div>
      <div class="hint">${sp.sessions_30d} session${sp.sessions_30d === 1 ? '' : 's'}</div>
    </div>
  `;
  tiers.innerHTML = '';
  if (!sp.by_tier.length) {
    tiers.innerHTML = `<span class="hint">Run a GPU session to see per-tier spend breakdown.</span>`;
  } else {
    for (const bt of sp.by_tier) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = `${bt.gpu}: ${bt.cu.toFixed(2)} CU · ${bt.hours.toFixed(1)}h (${bt.sessions})`;
      tiers.appendChild(chip);
    }
  }
}

function renderRollover(snap: Snapshot) {
  const wrap = $('rolloverList');
  const note = $('rolloverNote');
  const paceEl = $('rolloverPace');
  const r = snap.rollover;
  wrap.innerHTML = '';
  if (r && r.next_expiry_days !== null && r.next_expiry_days <= 30 && r.next_expiry_cu > 0 && (r.daily_pace_cu || 0) > 0) {
    paceEl.style.display = 'block';
    paceEl.className = `pace-callout${r.next_expiry_days <= 7 ? ' urgent' : ''}`;
    paceEl.innerHTML = `<b>Use-it-or-lose-it pace:</b> ${r.next_expiry_cu.toFixed(0)} CU expire in <b>${r.next_expiry_days}d</b> (${esc(r.next_expiry_date)}) &mdash; ~<b>${r.daily_pace_cu?.toFixed(1)} CU/day</b> free to use (~${r.daily_pace_t4_hrs?.toFixed(1)}h T4 or ~${r.daily_pace_g4_hrs?.toFixed(1)}h G4/day).`;
  } else {
    paceEl.style.display = 'none';
    paceEl.innerHTML = '';
  }
  if (!r || (!r.buckets.length && !r.untracked_cu)) {
    wrap.innerHTML = `<div class="empty">Configure your monthly renewal day or add CU grants in Settings to track 90-day expiries.</div>`;
    return;
  }
  for (const b of r.buckets) {
    const div = document.createElement('div');
    div.className = 'feed-item';
    div.style.cursor = 'default';
    const cls = b.remaining_cu <= 0 ? 'chip muted' : (b.status === 'urgent' ? 'chip err' : (b.status === 'soon' ? 'chip warn' : 'chip ok'));
    const lbl = b.remaining_cu <= 0 ? 'USED' : `${b.days_left}d left`;
    div.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="feed-title">${esc(b.label)} <span class="hint" style="font-weight:400">· Granted ${esc(b.granted)}</span></div>
        <div class="feed-sub">${b.remaining_cu.toFixed(1)} / ${b.granted_cu.toFixed(0)} CU remaining · Expires <b>${esc(b.expires)}</b></div>
      </div>
      <div style="text-align:right;flex-shrink:0">
        <span class="${cls}">${esc(lbl)}</span>
      </div>
    `;
    wrap.appendChild(div);
  }
  if (r.untracked_cu > 0) {
    const div = document.createElement('div');
    div.className = 'feed-item';
    div.onclick = () => openSettingsDrawer();
    div.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="feed-title">Additional / Top-up Balance</div>
        <div class="feed-sub">${r.untracked_cu.toFixed(2)} CU above tracked grants · Click to log purchase dates</div>
      </div>
      <div style="text-align:right;flex-shrink:0"><span class="chip muted">UNTRACKED</span></div>
    `;
    wrap.appendChild(div);
  }
  note.textContent = r.mode === 'custom'
    ? 'Tracking your saved CU grant dates (FIFO — oldest units burn first).'
    : `Estimated from ${r.monthly_grant_cu} CU/mo on day ${r.renewal_day} (Google CLI API only exposes total balance; add exact grants in Settings).`;
}

function renderDraftGrants() {
  const list = $('setGrantsList');
  list.innerHTML = '';
  if (!draftGrants.length) {
    list.innerHTML = `<div class="hint">No custom grants saved — using monthly renewal estimate above.</div>`;
    return;
  }
  draftGrants.forEach((g, idx) => {
    const row = document.createElement('div');
    row.className = 'feed-item';
    row.style.cursor = 'default';
    row.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="feed-title">${esc(g.label)} · ${g.amount} CU</div>
        <div class="feed-sub">Granted ${esc(g.date)} (expires +90d)</div>
      </div>
      <button class="sm danger" type="button">Remove</button>
    `;
    (row.lastElementChild as HTMLButtonElement).onclick = () => {
      draftGrants.splice(idx, 1);
      renderDraftGrants();
    };
    list.appendChild(row);
  });
}

function renderSparkline(history: HistoryPoint[]) {
  const svg = $('sparkSvg');
  if (!history || history.length < 2) {
    svg.innerHTML = `<text x="200" y="38" text-anchor="middle" fill="#8b9bb4" font-size="11">Collecting live samples (${history?.length ?? 0}/2)...</text>`;
    return;
  }
  const vals = history.map((h) => h.rate);
  const maxV = Math.max(2, ...vals) * 1.15;
  const pts = vals.map((v, i) => {
    const x = (i / (vals.length - 1)) * 392 + 4;
    const y = 60 - (v / maxV) * 50;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `4,60 ${pts.join(' ')} 396,60`;
  svg.innerHTML = `
    <defs>
      <linearGradient id="sp" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#3b82f6" stop-opacity="0.0"/>
      </linearGradient>
    </defs>
    <polygon points="${area}" fill="url(#sp)"/>
    <polyline points="${pts.join(' ')}" fill="none" stroke="#3b82f6" stroke-width="1.8" stroke-linejoin="round"/>
  `;
  $('sparkHint').textContent = `${history.length} samples · peak ${Math.max(...vals).toFixed(2)} CU/hr`;
}

function chipForKind(kind: string, status: string): [string, string] {
  if (kind === 'exec' || kind === 'execution') {
    return status === 'err' ? ['chip err', 'ERROR'] : ['chip ok', 'RUN'];
  }
  if (kind === 'upload') return ['chip up', 'UPLOAD'];
  if (kind === 'download') return ['chip dn', 'DOWNLOAD'];
  if (kind === 'ls') return ['chip muted', 'LIST'];
  if (kind === 'rm') return ['chip err', 'DELETE'];
  if (kind === 'edit') return ['chip muted', 'EDIT'];
  return ['chip muted', kind.toUpperCase()];
}

function barColorClass(pct: number): string {
  if (pct >= 88) return 'err';
  if (pct >= 70) return 'warn';
  return 'ok';
}

function renderActiveVmBanner(rows: WorkSession[], telMap: Record<string, VmTelemetry> = {}) {
  const active = rows.filter((r) => r.is_active);
  const card = $('activeVmCard');
  if (active.length === 0) {
    card.style.display = 'none';
    return;
  }
  card.style.display = 'block';
  const list = $('activeVmList');
  list.innerHTML = '';
  for (const r of active) {
    const tel = telMap[r.name];
    let stateChip = `<span class="chip live">● LIVE</span>`;
    if (tel?.kernel_busy) {
      stateChip = `<span class="chip ok">● BUSY (RUNNING)</span>`;
    } else if (r.idle_alert || tel?.idle_suspect) {
      const m = r.idle_min !== null && r.idle_min !== undefined ? `${Math.round(r.idle_min)}m` : 'now';
      const w = r.idle_wasted_cu && r.idle_wasted_cu > 0 ? ` · ~${r.idle_wasted_cu.toFixed(2)} CU` : '';
      stateChip = `<span class="chip err">⚠ IDLE ${esc(m)}${esc(w)}</span>`;
    }

    let telHtml = '';
    if (tel?.kernel_busy) {
      telHtml = `<div class="vm-tel-strip"><span class="chip ok">Kernel busy executing job</span><span class="hint">Checked ${esc(tel.probed_at || '')}</span></div>`;
    } else if (tel?.gpu || tel?.ram || tel?.disk) {
      const parts: string[] = [];
      if (tel.gpu) {
        const vp = tel.gpu.vram_total_mb > 0 ? Math.round((tel.gpu.vram_used_mb / tel.gpu.vram_total_mb) * 100) : 0;
        parts.push(`<span class="vm-tel-item">GPU <b>${tel.gpu.util_pct}%</b> <span class="mini-bar"><span class="mini-bar-fill" style="width:${tel.gpu.util_pct}%"></span></span></span>`);
        parts.push(`<span class="vm-tel-item">VRAM <b>${(tel.gpu.vram_used_mb / 1024).toFixed(1)}/${(tel.gpu.vram_total_mb / 1024).toFixed(0)}G</b> <span class="mini-bar"><span class="mini-bar-fill" style="width:${vp}%"></span></span></span>`);
        parts.push(`<span class="vm-tel-item">${tel.gpu.temp_c}°C${tel.gpu.power_w ? ` · ${tel.gpu.power_w}W` : ''}</span>`);
      }
      if (tel.ram) {
        parts.push(`<span class="vm-tel-item">RAM <b>${tel.ram.used_gb}/${tel.ram.total_gb}G</b></span>`);
      }
      if (tel.disk) {
        parts.push(`<span class="vm-tel-item">Disk <b>${tel.disk.free_gb}G free</b></span>`);
      }
      if (tel.probed_at) parts.push(`<span class="hint">@ ${esc(tel.probed_at)}</span>`);
      telHtml = `<div class="vm-tel-strip">${parts.join('')}</div>`;
    }

    const tailHtml = r.last_output_tail
      ? `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:11px;color:var(--accent);font-weight:500">Latest output tail</summary><pre class="log-pre" style="max-height:110px;margin-top:5px">${esc(r.last_output_tail)}</pre></details>`
      : '';

    const div = document.createElement('div');
    div.className = 'vm-card';
    div.style.alignItems = 'flex-start';
    div.innerHTML = `
      <div class="vm-card-left" style="flex:1;min-width:240px">
        <div class="vm-title">
          ${stateChip}
          <span>${esc(r.name)}</span>
          <span class="chip">${esc(r.gpu)}</span>
          <span class="hint">${esc(r.duration_fmt)}${r.est_cu > 0 ? ` · ~${r.est_cu.toFixed(2)} CU` : ''}</span>
        </div>
        <div class="hint">${esc(r.last_job)}</div>
        ${telHtml}
        ${tailHtml}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"></div>
    `;
    const acts = div.lastElementChild as HTMLElement;
    const bGpu = document.createElement('button');
    bGpu.className = 'sm';
    bGpu.textContent = 'Live GPU';
    bGpu.onclick = () => { switchTab('sessions'); selectSession(r.name, true, true); };

    const bLogs = document.createElement('button');
    bLogs.className = 'sm';
    bLogs.textContent = 'Logs & Files';
    bLogs.onclick = () => { switchTab('sessions'); selectSession(r.name, true); };

    const bWeb = document.createElement('button');
    bWeb.className = 'sm';
    bWeb.textContent = 'Open Web';
    bWeb.onclick = () => openSessionWeb(r.name);

    const bStop = document.createElement('button');
    bStop.className = 'sm danger';
    bStop.textContent = 'Stop VM';
    bStop.onclick = () => stopSession(r.name);

    acts.append(bGpu, bLogs, bWeb, bStop);
    list.appendChild(div);
  }
}

function renderOverviewLists(rows: WorkSession[], activity: ActivityItem[]) {
  const os = $('overviewSessions');
  os.innerHTML = '';
  if (rows.length === 0) {
    os.innerHTML = `<div class="empty">No sessions logged yet. Launch a GPU on the left to start.</div>`;
  } else {
    for (const r of rows.slice(0, 4)) {
      const div = document.createElement('div');
      div.className = 'feed-item';
      div.onclick = () => { switchTab('sessions'); selectSession(r.name, r.is_active); };
      const stChip = r.is_active
        ? `<span class="chip live">● LIVE</span>`
        : r.last_status === 'err' ? `<span class="chip err">ERR</span>` : `<span class="chip ok">DONE</span>`;
      div.innerHTML = `
        <div style="min-width:0;flex:1">
          <div class="feed-title">${esc(r.name)} <span class="${r.gpu === 'CPU' ? 'chip muted' : 'chip'}" style="margin-left:5px">${esc(r.gpu)}</span></div>
          <div class="feed-sub">${esc(r.last_job)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          ${stChip}
          <div class="hint" style="margin-top:3px;font-variant-numeric:tabular-nums">${esc(r.duration_fmt)}${r.est_cu > 0 ? ` · ~${r.est_cu.toFixed(2)} CU` : ''}</div>
        </div>
      `;
      os.appendChild(div);
    }
  }

  const oa = $('overviewActivity');
  oa.innerHTML = '';
  if (!activity || activity.length === 0) {
    oa.innerHTML = `<div class="empty">No runs or file transfers yet.</div>`;
  } else {
    for (const it of activity.slice(0, 5)) {
      const [cls, lbl] = chipForKind(it.kind, it.status);
      const div = document.createElement('div');
      div.className = 'feed-item';
      div.onclick = () => { switchTab('sessions'); selectSession(it.session, false); };
      div.innerHTML = `
        <div style="min-width:0;flex:1">
          <div class="feed-title">${esc(it.title)}</div>
          <div class="feed-sub"><b>${esc(it.session)}</b> · ${esc(it.detail)}</div>
        </div>
        <div style="text-align:right;flex-shrink:0">
          <span class="${cls}">${esc(lbl)}</span>
          <div class="hint" style="margin-top:3px">${esc(it.time)}</div>
        </div>
      `;
      oa.appendChild(div);
    }
  }
}

function renderSessionsList(rows: WorkSession[]) {
  const list = $('sessList');
  list.innerHTML = '';
  if (rows.length === 0) {
    list.innerHTML = `<div class="empty">No Colab sessions found.</div>`;
    return;
  }
  for (const r of rows) {
    const div = document.createElement('div');
    div.className = `sess-item${selectedSession === r.name ? ' selected' : ''}`;
    div.onclick = () => selectSession(r.name, r.is_active);
    const stChip = r.is_active
      ? `<span class="chip live">● LIVE</span>`
      : r.last_status === 'err' ? `<span class="chip err">ERR</span>` : `<span class="chip ok">DONE</span>`;
    div.innerHTML = `
      <div class="sess-row-top">
        <span class="sess-name">${esc(r.name)}</span>
        <div style="display:flex;gap:5px">
          <span class="${r.gpu === 'CPU' ? 'chip muted' : 'chip'}">${esc(r.gpu)}</span>
          ${stChip}
        </div>
      </div>
      <div class="sess-stats">
        <span>${esc(r.duration_fmt)}</span>
        <span>&bull;</span>
        <span>${r.est_cu > 0 ? `~${r.est_cu.toFixed(2)} CU` : '0 CU'}</span>
        <span>&bull;</span>
        <span>${r.exec_count} runs · ↑${r.upload_count} ↓${r.download_count}</span>
      </div>
      <div class="sess-last" title="${esc(r.last_job)}">${esc(r.last_job)}</div>
    `;
    list.appendChild(div);
  }
}

function renderFilteredLogs() {
  const wrap = $('inspLogs');
  let evs = selectedSessionEvents;
  if (logFilter === 'work') {
    evs = evs.filter((e) => e.type !== 'ls');
  } else if (logFilter === 'execution') {
    evs = evs.filter((e) => e.type === 'execution');
  } else if (logFilter === 'transfers') {
    evs = evs.filter((e) => e.type === 'upload' || e.type === 'download');
  } else if (logFilter === 'errors') {
    evs = evs.filter((e) => e.status === 'err');
  }

  if (evs.length === 0) {
    wrap.innerHTML = `<div class="empty">No events match this filter.</div>`;
    return;
  }

  wrap.innerHTML = '';
  for (const ev of evs) {
    const [cls, lbl] = chipForKind(ev.type, ev.status);
    const card = document.createElement('div');
    card.className = 'log-ev';

    const showPath = ev.detail && (ev.type === 'upload' || ev.type === 'download' || ev.type === 'ls' || ev.type === 'rm' || !ev.output);
    card.innerHTML = `
      <div class="log-ev-head">
        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0">
          <span class="${cls}">${esc(lbl)}</span>
          <span class="log-ev-title">${esc(ev.title)}</span>
        </div>
        <span class="hint" style="white-space:nowrap">${esc(ev.time)}</span>
      </div>
      ${showPath ? `<div class="log-ev-path">${esc(ev.detail)}</div>` : ''}
      ${ev.output ? `<pre class="log-pre">${esc(ev.output)}</pre>` : ''}
      ${ev.code ? `<details style="margin-top:7px"><summary style="cursor:pointer;font-size:11px;color:var(--accent);font-weight:500">Inspect Python script</summary><pre class="log-pre">${esc(ev.code)}</pre></details>` : ''}
    `;

    if ((ev.type === 'download' || ev.type === 'upload') && ev.local_path) {
      const bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:6px;margin-top:7px;flex-wrap:wrap';
      if (ev.local_exists) {
        const bOpen = document.createElement('button');
        bOpen.className = 'sm';
        bOpen.textContent = 'Open Folder on PC';
        bOpen.onclick = () => openLocalPath(ev.local_path!);
        bar.appendChild(bOpen);
      }
      const bCopy = document.createElement('button');
      bCopy.className = 'sm';
      bCopy.textContent = 'Copy Local Path';
      bCopy.onclick = () => copyText(ev.local_path!, 'Copied local path');
      bar.appendChild(bCopy);
      card.appendChild(bar);
    }

    wrap.appendChild(card);
  }
}

function switchSubtab(st: string) {
  activeSubtab = st;
  document.querySelectorAll('#inspSubtabs .subtab').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.st === st);
  });
  $('st-logs').style.display = st === 'logs' ? 'block' : 'none';
  $('st-files').style.display = st === 'files' ? 'block' : 'none';
  if (st === 'files' && selectedSession && selectedSessionActive) {
    loadVmFiles(selectedSession, vmFilesPath);
  }
}

function renderSavedFilesStrip(ws: WorkSession | undefined) {
  const box = $('inspSavedFiles');
  const files = ws?.downloaded_files || [];
  if (files.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'block';
  box.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <span class="field-lbl" style="color:var(--text);font-weight:600">Saved on Your PC (${files.length} file${files.length === 1 ? '' : 's'})</span>
      <span class="hint">Downloaded from this session</span>
    </div>
  `;
  for (const f of files) {
    const row = document.createElement('div');
    row.className = 'saved-row';
    row.innerHTML = `
      <div style="min-width:0;flex:1">
        <div style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(f.name)} ${f.size_fmt ? `<span class="hint">(${esc(f.size_fmt)})</span>` : ''}</div>
        <div class="hint" style="font-family:var(--mono);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(f.local_path)}">${esc(f.local_path)}</div>
      </div>
      <div style="display:flex;gap:5px;flex-shrink:0"></div>
    `;
    const acts = row.lastElementChild as HTMLElement;
    if (f.exists) {
      const bOpen = document.createElement('button');
      bOpen.className = 'sm';
      bOpen.textContent = 'Open Folder';
      bOpen.onclick = () => openLocalPath(f.local_path);
      acts.appendChild(bOpen);
    }
    const bCopy = document.createElement('button');
    bCopy.className = 'sm';
    bCopy.textContent = 'Copy Path';
    bCopy.onclick = () => copyText(f.local_path, 'Copied path');
    acts.appendChild(bCopy);
    box.appendChild(row);
  }
}

async function openLocalPath(path: string) {
  if (isDemo) { showBanner(`Demo mode — would open ${path}`, 'ok'); return; }
  try {
    const res = await app.callServerTool({ name: 'colab_open_local', arguments: { path } });
    const sc = res?.structuredContent as { ok?: boolean; message?: string } | undefined;
    showBanner(sc?.message || 'Opened', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Open failed: ${String(e)}`, 'err');
  }
}

function copyText(text: string, msg = 'Copied') {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => showBanner(msg, 'ok')).catch(() => showBanner(text, 'ok'));
  } else {
    showBanner(text, 'ok');
  }
}

async function loadVmFiles(name: string, path: string) {
  vmFilesPath = path || '/content';
  $('vmFilesPath').textContent = vmFilesPath;
  const list = $('vmFilesList');
  list.innerHTML = `<div class="empty">Listing ${esc(vmFilesPath)} on ${esc(name)}...</div>`;

  if (isDemo) {
    renderVmFilesEntries(name, [
      { name: 'outputs', path: '/content/outputs', is_dir: true, size: 0, size_fmt: '' },
      { name: 'asset_render_pack.zip', path: '/content/asset_render_pack.zip', is_dir: false, size: 42473577, size_fmt: '40.5 MB' },
      { name: 'mesh_output.glb', path: '/content/mesh_output.glb', is_dir: false, size: 8421000, size_fmt: '8.0 MB' },
    ]);
    return;
  }

  try {
    const res = await app.callServerTool({ name: 'colab_list_files', arguments: { name, path: vmFilesPath } });
    const sc = res?.structuredContent as { ok?: boolean; entries?: VmFileEntry[]; message?: string } | undefined;
    if (!sc?.ok) {
      list.innerHTML = `<div class="empty">${esc(sc?.message || 'Unable to list files.')}</div>`;
      return;
    }
    renderVmFilesEntries(name, sc.entries || []);
  } catch (e) {
    list.innerHTML = `<div class="empty">Error: ${esc(String(e))}</div>`;
  }
}

function renderVmFilesEntries(name: string, entries: VmFileEntry[]) {
  const list = $('vmFilesList');
  list.innerHTML = '';
  if (entries.length === 0) {
    list.innerHTML = `<div class="empty">This folder is empty. Upload a file above or run a script.</div>`;
    return;
  }
  for (const ent of entries) {
    const row = document.createElement('div');
    row.className = 'file-row';
    row.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
        <span class="chip ${ent.is_dir ? 'muted' : 'dn'}">${ent.is_dir ? 'DIR' : 'FILE'}</span>
        <span style="font-family:var(--mono);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ent.name)}</span>
        ${ent.size_fmt ? `<span class="hint">${esc(ent.size_fmt)}</span>` : ''}
      </div>
      <div style="display:flex;gap:5px;flex-shrink:0"></div>
    `;
    const acts = row.lastElementChild as HTMLElement;
    if (ent.is_dir) {
      const bOpen = document.createElement('button');
      bOpen.className = 'sm';
      bOpen.textContent = 'Open';
      bOpen.onclick = () => loadVmFiles(name, ent.path);
      acts.appendChild(bOpen);
    } else {
      const bDl = document.createElement('button');
      bDl.className = 'sm primary';
      bDl.textContent = 'Download to PC';
      bDl.onclick = () => downloadVmFile(name, ent.path);
      acts.appendChild(bDl);
    }
    list.appendChild(row);
  }
}

async function downloadVmFile(name: string, remotePath: string) {
  if (isDemo) { showBanner(`Demo mode — would download ${remotePath} to PC`, 'ok'); return; }
  showBanner(`Downloading ${remotePath} to your PC...`, 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_download_file', arguments: { name, remote_path: remotePath } });
    const sc = res?.structuredContent as { ok?: boolean; local_path?: string; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) {
      renderSnapshot(sc.snapshot);
      const ws = getMergedSessions(sc.snapshot).find((w) => w.name === name);
      renderSavedFilesStrip(ws);
    }
    showBanner(sc?.message || 'Downloaded', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Download failed: ${String(e)}`, 'err');
  }
}

async function selectSession(name: string, isActive: boolean, autoProbeGpu = false, initialSubtab = 'logs') {
  selectedSession = name;
  selectedSessionActive = isActive;
  vmFilesPath = '/content';
  const merged = latestSnap ? getMergedSessions(latestSnap) : [];
  if (latestSnap) renderSessionsList(merged);
  const ws = merged.find((w) => w.name === name);
  renderSavedFilesStrip(ws);

  $('inspTitle').textContent = name;
  $('inspSub').textContent = isActive
    ? 'Live Colab GPU runtime · inspect logs, live GPU telemetry, or download files to PC'
    : 'Completed session (cloud VM disk cleared on stop) · downloaded files remain on your PC above';

  $('inspSubtabs').style.display = isActive ? 'inline-flex' : 'none';
  switchSubtab(isActive ? initialSubtab : 'logs');

  const acts = $('inspActions');
  acts.innerHTML = '';
  if (isActive) {
    const bGpu = document.createElement('button');
    bGpu.className = 'sm';
    bGpu.textContent = 'Probe Live GPU';
    bGpu.onclick = () => probeLiveGpu(name);

    const bWeb = document.createElement('button');
    bWeb.className = 'sm';
    bWeb.textContent = 'Open Web';
    bWeb.onclick = () => openSessionWeb(name);

    const bStop = document.createElement('button');
    bStop.className = 'sm danger';
    bStop.textContent = 'Stop VM';
    bStop.onclick = () => stopSession(name);

    acts.append(bGpu, bWeb, bStop);
  } else {
    const bDel = document.createElement('button');
    bDel.className = 'sm danger';
    bDel.textContent = 'Clear Log';
    bDel.onclick = () => clearHistory(name);
    acts.appendChild(bDel);
  }

  $('inspGpuBox').style.display = 'none';
  $('inspLogs').innerHTML = `<div class="empty">Loading session history for ${esc(name)}...</div>`;

  if (isDemo) {
    selectedSessionEvents = getDemoEvents(name);
    renderFilteredLogs();
    if (autoProbeGpu && isActive) {
      $('inspGpuBox').style.display = 'block';
      $('inspGpuBox').innerHTML = `
        <div class="gpu-meter">
          <div><div class="kpi-label">Live GPU</div><b>NVIDIA RTX PRO 6000 Blackwell</b></div>
          <div><div class="kpi-label">VRAM Used</div><b>29,840 / 98,304 MiB (30%)</b></div>
          <div><div class="kpi-label">Util / Temp</div><b>84% · 61°C</b></div>
          <div><div class="kpi-label">Top Process</div><div style="font-family:var(--mono);font-size:11px;color:var(--muted)">python3 (92% CPU)<br>vllm-worker (18% CPU)</div></div>
        </div>
      `;
    }
    return;
  }

  try {
    const res = await app.callServerTool({
      name: 'colab_get_session_log',
      arguments: { name, limit: 60 },
    });
    const sc = res?.structuredContent as { ok?: boolean; total_events?: number; events?: LogEvent[]; message?: string } | undefined;
    selectedSessionEvents = sc?.events || [];
    const workCnt = selectedSessionEvents.filter((e) => e.type !== 'ls').length;
    $('inspSub').textContent = `${workCnt} work events (${sc?.total_events ?? selectedSessionEvents.length} total incl. directory polls)`;
    renderFilteredLogs();
  } catch (e) {
    $('inspLogs').innerHTML = `<div class="empty">Failed to load logs: ${esc(String(e))}</div>`;
  }

  if (autoProbeGpu && isActive) probeLiveGpu(name);
}

async function probeLiveGpu(name: string) {
  const box = $('inspGpuBox');
  box.style.display = 'block';
  box.innerHTML = `<div class="hint" style="padding:8px 0">Probing live NVIDIA GPU, RAM &amp; /content disk on <b>${esc(name)}</b>...</div>`;
  try {
    const res = await app.callServerTool({ name: 'colab_probe_gpu', arguments: { name } });
    const sc = res?.structuredContent as (VmTelemetry & { ok?: boolean }) | undefined;
    if (!sc?.ok) {
      box.innerHTML = `<div class="hint" style="color:var(--danger);padding:8px 0">Telemetry probe failed: ${esc(sc?.message || 'unknown error')}</div>`;
      return;
    }
    if (sc.kernel_busy) {
      box.innerHTML = `
        <div class="gpu-meter" style="grid-template-columns:1fr">
          <div>
            <span class="chip ok">● KERNEL BUSY</span>
            <span style="margin-left:8px;font-weight:500">${esc(sc.message || 'Active job executing on this runtime.')}</span>
            <div class="hint" style="margin-top:4px">Checked at ${esc(sc.probed_at || '')} · Re-probe after the running cell finishes for exact nvidia-smi &amp; VRAM readings.</div>
          </div>
        </div>
      `;
      return;
    }
    const g = sc.gpu;
    const ram = sc.ram;
    const disk = sc.disk;
    const vramPct = g && g.vram_total_mb > 0 ? Math.round((g.vram_used_mb / g.vram_total_mb) * 100) : 0;
    const idleBanner = sc.idle_suspect
      ? `<div class="pace-callout" style="margin-bottom:10px"><b>⚠ Idle GPU detected (0–2% util):</b> This VM appears idle while still billing compute units. Stop it if your work is complete.</div>`
      : '';
    box.innerHTML = `
      ${idleBanner}
      <div class="gpu-meter">
        <div>
          <div class="kpi-label">Live GPU</div>
          <b>${esc(g ? g.name : 'CPU Only')}</b>
          <div class="hint">${g ? `${g.temp_c}°C${g.power_w ? ` · ${g.power_w} W` : ''}` : 'No NVIDIA device'}</div>
        </div>
        <div>
          <div class="kpi-label">GPU Util</div>
          <b>${g ? `${g.util_pct}%` : '--'}</b>
          ${g ? `<div class="bar-track"><div class="bar-fill ${g.util_pct >= 5 ? 'ok' : 'warn'}" style="width:${g.util_pct}%"></div></div>` : ''}
        </div>
        <div>
          <div class="kpi-label">VRAM Used</div>
          <b>${g ? `${g.vram_used_mb.toLocaleString()} / ${g.vram_total_mb.toLocaleString()} MiB (${vramPct}%)` : '--'}</b>
          ${g ? `<div class="bar-track"><div class="bar-fill ${barColorClass(vramPct)}" style="width:${vramPct}%"></div></div>` : ''}
        </div>
        <div>
          <div class="kpi-label">System RAM</div>
          <b>${ram ? `${ram.used_gb} / ${ram.total_gb} GB (${ram.pct}%)` : '--'}</b>
          ${ram ? `<div class="bar-track"><div class="bar-fill ${barColorClass(ram.pct)}" style="width:${ram.pct}%"></div></div>` : ''}
        </div>
        <div>
          <div class="kpi-label">Disk (/content)</div>
          <b>${disk ? `${disk.used_gb} / ${disk.total_gb} GB (${disk.free_gb} GB free)` : '--'}</b>
          ${disk ? `<div class="bar-track"><div class="bar-fill ${barColorClass(disk.pct)}" style="width:${disk.pct}%"></div></div>` : ''}
        </div>
        <div>
          <div class="kpi-label">Top Processes</div>
          <div style="font-family:var(--mono);font-size:10.5px;color:var(--muted)">${(sc.procs || []).slice(0, 4).map(esc).join('<br>')}</div>
        </div>
      </div>
    `;
  } catch (e) {
    box.innerHTML = `<div class="hint" style="color:var(--danger)">Probe error: ${esc(String(e))}</div>`;
  }
}

function renderFullActivityFeed(items: ActivityItem[]) {
  const wrap = $('fullActivityFeed');
  const q = feedQuery.trim().toLowerCase();
  const filtered = (items || []).filter((it) => {
    if (feedFilter === 'exec' && it.kind !== 'exec') return false;
    if (feedFilter === 'upload' && it.kind !== 'upload') return false;
    if (feedFilter === 'download' && it.kind !== 'download') return false;
    if (feedFilter === 'err' && it.status !== 'err') return false;
    if (q && !(`${it.title} ${it.detail} ${it.session} ${it.gpu}`).toLowerCase().includes(q)) return false;
    return true;
  });

  wrap.innerHTML = '';
  if (filtered.length === 0) {
    wrap.innerHTML = `<div class="empty">No matching Colab activity found.</div>`;
    return;
  }
  for (const it of filtered) {
    const [cls, lbl] = chipForKind(it.kind, it.status);
    const div = document.createElement('div');
    div.className = 'feed-item';
    div.onclick = () => { switchTab('sessions'); selectSession(it.session, false); };
    div.innerHTML = `
      <div style="min-width:0;flex:1">
        <div class="feed-title">${esc(it.title)}</div>
        <div class="feed-sub"><b>${esc(it.session)}</b> (${esc(it.gpu)}) &bull; <span style="font-family:var(--mono)">${esc(it.detail)}</span></div>
      </div>
      <div style="text-align:right;flex-shrink:0">
        <span class="${cls}">${esc(lbl)}</span>
        <div class="hint" style="margin-top:3px">${esc(it.time)}</div>
      </div>
    `;
    wrap.appendChild(div);
  }
}

function applyUiSettings(s: UiSettings, cli?: CliSettings) {
  uiSettings = { ...uiSettings, ...s };
  document.body.classList.toggle('no-anim', !uiSettings.animations);

  // Header auto-refresh visibility & interval
  const wrap = $('headerAutoWrap');
  wrap.style.display = uiSettings.show_auto_refresh_in_header ? 'inline-flex' : 'none';
  const sec = uiSettings.auto_refresh_sec;
  ($('autoChk') as HTMLInputElement).checked = sec > 0;
  $('headerAutoLbl').textContent = sec > 0 ? `Auto ${sec}s` : 'Auto Off';

  if (!appliedDefaults) {
    appliedDefaults = true;
    logFilter = uiSettings.hide_ls_by_default ? 'work' : 'all';
    document.querySelectorAll('#logFilters .fpill').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.filter === logFilter);
    });
  }

  // Sync Settings drawer inputs
  ($('setPollSec') as HTMLSelectElement).value = String(uiSettings.auto_refresh_sec);
  ($('setShowHeaderAuto') as HTMLInputElement).checked = !!uiSettings.show_auto_refresh_in_header;
  ($('setAnims') as HTMLInputElement).checked = !!uiSettings.animations;
  ($('setHideLs') as HTMLInputElement).checked = !!uiSettings.hide_ls_by_default;
  ($('setShowTpus') as HTMLInputElement).checked = !!uiSettings.show_tpus;
  ($('setDownloadDir') as HTMLInputElement).value = uiSettings.download_dir || '';
  ($('setMonthlyCu') as HTMLInputElement).value = String(uiSettings.monthly_grant_cu ?? 400);
  ($('setRenewalDay') as HTMLInputElement).value = String(uiSettings.renewal_day ?? 1);
  ($('setIdleMin') as HTMLSelectElement).value = String(uiSettings.idle_alert_min ?? 10);
  draftGrants = Array.isArray(uiSettings.cu_grants) ? uiSettings.cu_grants.map((g) => ({ ...g })) : [];
  renderDraftGrants();

  if (cli) {
    ($('setCliUpdate') as HTMLInputElement).checked = !!cli.enable_update_check;
    const pubEl = $('setCliPubApi') as HTMLInputElement;
    pubEl.checked = !!cli.use_public_api;
    pubEl.disabled = !cli.public_api_supported;
    $('cliVerSub').textContent = `${cli.cli_version || 'google-colab-cli'}${cli.latest_version ? ` · latest ${cli.latest_version}` : ''}`;
    $('cliApiSub').textContent = cli.public_api_supported
      ? 'Tunnel API: OK · Public API: Available'
      : 'Unavailable on consumer Google AI Ultra/Pro OAuth (uses Tunnel API)';
  }

  restartPolling();
}

function openSettingsDrawer() {
  $('drawerBackdrop').classList.add('open');
  $('settingsDrawer').classList.add('open');
}

function closeSettingsDrawer() {
  $('drawerBackdrop').classList.remove('open');
  $('settingsDrawer').classList.remove('open');
}

async function saveSettings() {
  const nextUi: UiSettings = {
    auto_refresh_sec: Number(($('setPollSec') as HTMLSelectElement).value) || 0,
    show_auto_refresh_in_header: ($('setShowHeaderAuto') as HTMLInputElement).checked,
    animations: ($('setAnims') as HTMLInputElement).checked,
    hide_ls_by_default: ($('setHideLs') as HTMLInputElement).checked,
    show_tpus: ($('setShowTpus') as HTMLInputElement).checked,
    download_dir: ($('setDownloadDir') as HTMLInputElement).value.trim() || undefined,
    monthly_grant_cu: Number(($('setMonthlyCu') as HTMLInputElement).value) || 0,
    renewal_day: Number(($('setRenewalDay') as HTMLInputElement).value) || 1,
    idle_alert_min: Number(($('setIdleMin') as HTMLSelectElement).value) || 10,
    cu_grants: draftGrants,
  };
  const nextCli = {
    enable_update_check: ($('setCliUpdate') as HTMLInputElement).checked,
    use_public_api: ($('setCliPubApi') as HTMLInputElement).checked,
  };

  if (isDemo) {
    applyUiSettings(nextUi);
    if (latestSnap) renderGpuGrid(latestSnap);
    closeSettingsDrawer();
    showBanner('Settings updated (demo preview)', 'ok');
    return;
  }

  setBusy(true);
  try {
    const res = await app.callServerTool({
      name: 'colab_save_settings',
      arguments: { ui_settings: nextUi, cli_settings: nextCli },
    });
    const sc = res?.structuredContent as { ok?: boolean; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) renderSnapshot(sc.snapshot);
    closeSettingsDrawer();
    showBanner(sc?.message || 'Settings saved', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Save failed: ${String(e)}`, 'err');
  } finally {
    setBusy(false);
  }
}

async function checkCliUpdate() {
  if (isDemo) { showBanner('google-colab-cli is up to date (demo)', 'ok'); return; }
  showBanner('Checking PyPI for google-colab-cli updates...', 'ok');
  try {
    const res = await app.callServerTool({ name: 'colab_check_update', arguments: {} });
    const sc = res?.structuredContent as { ok?: boolean; message?: string } | undefined;
    showBanner(sc?.message || 'Checked', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Update check failed: ${String(e)}`, 'err');
  }
}

async function clearHistory(session = '') {
  if (isDemo) { showBanner('Demo mode — history unchanged', 'ok'); return; }
  setBusy(true);
  try {
    const res = await app.callServerTool({ name: 'colab_clear_history', arguments: { session } });
    const sc = res?.structuredContent as { ok?: boolean; message?: string; snapshot?: Snapshot } | undefined;
    if (sc?.snapshot) {
      if (session && selectedSession === session) {
        selectedSession = null;
        selectedSessionEvents = [];
      }
      renderSnapshot(sc.snapshot);
      if (activeTab === 'sessions') {
        const merged = getMergedSessions(sc.snapshot);
        if (merged.length > 0 && !selectedSession) selectSession(merged[0].name, merged[0].is_active);
        else if (merged.length === 0) $('inspLogs').innerHTML = `<div class="empty">No sessions remaining.</div>`;
      }
    }
    showBanner(sc?.message || 'Cleared history', sc?.ok ? 'ok' : 'err');
  } catch (e) {
    showBanner(`Clear failed: ${String(e)}`, 'err');
  } finally {
    setBusy(false);
  }
}

function renderSnapshot(snap: Snapshot) {
  latestSnap = snap;
  if (snap.ui_settings) {
    applyUiSettings(snap.ui_settings, snap.cli_settings);
  }
  const dot = $('statusDot');
  const statusText = $('statusText');
  const bal = snap.usage?.balance;
  const rate = snap.usage?.rate_per_hr ?? 0;
  const active = snap.usage?.active_assignments ?? 0;
  const rows = getMergedSessions(snap);

  if (snap.error) {
    dot.className = 'dot err';
    statusText.textContent = `Needs setup · ${snap.updated}`;
    showBanner(snap.error, 'err');
  } else if (rate > 0) {
    dot.className = 'dot burn';
    statusText.textContent = `Burning ${rate.toFixed(2)} CU/hr · ${snap.updated}`;
  } else {
    dot.className = 'dot';
    statusText.textContent = `Idle (0.00 CU/hr) · ${snap.updated}`;
  }

  const acctEl = $('acctPill');
  if (snap.account?.ok && snap.account.email) {
    acctEl.style.display = 'inline-flex';
    const exp = snap.account.expires_in ? ` · token ${snap.account.expires_in}` : '';
    acctEl.textContent = `${snap.account.email}${exp}`;
  } else {
    acctEl.style.display = 'none';
  }

  $('kpiBal').textContent = bal !== null && bal !== undefined ? `${bal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} CU` : '--';
  const balSub = $('kpiBalSub');
  if (snap.rollover && snap.rollover.next_expiry_days !== null && snap.rollover.next_expiry_cu > 0) {
    const tag = snap.rollover.mode === 'estimated' ? 'Est. next expiry' : 'Next expiry';
    balSub.textContent = `${tag}: ${snap.rollover.next_expiry_cu.toFixed(0)} CU in ${snap.rollover.next_expiry_days}d (${snap.rollover.next_expiry_date})`;
    balSub.style.color = snap.rollover.next_expiry_days <= 14 ? 'var(--warn)' : '';
  } else {
    balSub.textContent = 'Monthly grant · 90-day rollover';
    balSub.style.color = '';
  }
  const rateEl = $('kpiRate');
  rateEl.textContent = `${rate.toFixed(2)} / hr`;
  rateEl.className = `kpi-val ${rate > 0 ? 'c-warn' : 'c-ok'}`;
  const todaySp = snap.spend_summary?.today_cu ?? 0;
  $('kpiRateSub').textContent = rate > 0
    ? `~${(rate / 60).toFixed(3)} CU/min · ${todaySp.toFixed(2)} CU today`
    : (todaySp > 0 ? `0 burning · ${todaySp.toFixed(2)} CU spent today` : 'Zero compute units burning');

  $('kpiActive').textContent = String(active);
  $('kpiActiveSub').textContent = `${rows.length} session${rows.length === 1 ? '' : 's'} tracked`;

  if (bal !== null && bal !== undefined && rate > 0) {
    const hrs = bal / rate;
    $('kpiRunway').textContent = `${hrs >= 100 ? Math.round(hrs) : hrs.toFixed(1)} hrs`;
    $('kpiRunwaySub').textContent = `At live ${rate.toFixed(2)} CU/hr burn`;
  } else if (bal !== null && bal !== undefined) {
    $('kpiRunway').textContent = `~${Math.round(bal / 10)}h G4`;
    $('kpiRunwaySub').textContent = `or ~${Math.round(bal / 1.32).toLocaleString()}h on T4 16GB`;
  } else {
    $('kpiRunway').textContent = '--';
  }

  $('cntSessions').textContent = String(rows.length);
  $('cntActivity').textContent = String((snap.recent_activity || []).length);

  renderActiveVmBanner(rows, snap.telemetry || {});
  renderGpuGrid(snap);
  renderSpendSummary(snap);
  renderRollover(snap);
  renderSparkline(snap.history || []);
  renderOverviewLists(rows, snap.recent_activity || []);
  renderSessionsList(rows);
  renderFullActivityFeed(snap.recent_activity || []);
}

function setBusy(v: boolean) {
  busy = v;
  ($('btnStopAll') as HTMLButtonElement).disabled = v;
  ($('btnRefresh') as HTMLButtonElement).disabled = v;
}

async function refreshNow() {
  if (busy || isDemo) return;
  const btn = $('btnRefresh');
  btn.classList.add('spinning');
  try {
    const res = await app.callServerTool({ name: 'colab_get_status', arguments: {} });
    if (res?.structuredContent) {
      renderSnapshot(res.structuredContent as unknown as Snapshot);
    }
  } catch (e) {
    showBanner(`Refresh failed: ${String(e)}`, 'err');
  } finally {
    btn.classList.remove('spinning');
  }
}

async function stopSession(name: string) {
  if (isDemo) return;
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
  if (isDemo) return;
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
  if (isDemo) return;
  try {
    const res = await app.callServerTool({ name: 'colab_session_url', arguments: { name } });
    const sc = res?.structuredContent as { ok?: boolean; url?: string; message?: string } | undefined;
    if (sc?.url) await app.openLink({ url: sc.url });
    else showBanner(sc?.message || 'Could not retrieve Colab URL', 'err');
  } catch (e) {
    showBanner(`Open URL failed: ${String(e)}`, 'err');
  }
}

function restartPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (isDemo) return;
  const chk = $('autoChk') as HTMLInputElement;
  const sec = uiSettings.auto_refresh_sec;
  if (sec > 0 && chk.checked) {
    pollTimer = window.setInterval(() => refreshNow(), sec * 1000);
  }
}

function setupPolling() {
  const chk = $('autoChk') as HTMLInputElement;
  chk.onchange = () => restartPolling();
  restartPolling();
}

function getDemoSnapshot(): Snapshot {
  return {
    cli_installed: true,
    authenticated: true,
    account: { ok: true, email: 'demo@example.com', provider: 'oauth2', expires_in: '54m' },
    updated: '5:40:12 PM',
    usage: { balance: 2846.50, rate_per_hr: 11.32, active_assignments: 2, raw: '' },
    spend_summary: {
      today_cu: 2.77, week_cu: 14.35, month_cu: 48.20, total_cu: 61.90,
      sessions_today: 3, sessions_7d: 9, sessions_30d: 24,
      by_tier: [
        { gpu: 'G4', sessions: 4, hours: 2.1, cu: 21.0 },
        { gpu: 'T4', sessions: 16, hours: 14.5, cu: 19.14 },
        { gpu: 'L4', sessions: 4, hours: 1.67, cu: 8.06 },
      ],
    },
    rollover: {
      mode: 'estimated', monthly_grant_cu: 400, renewal_day: 1,
      expiring_soon_cu: 246.5, next_expiry_date: 'Dec 18, 2026', next_expiry_days: 11, next_expiry_cu: 246.5,
      daily_pace_cu: 22.4, daily_pace_t4_hrs: 17.0, daily_pace_g4_hrs: 2.2, untracked_cu: 1646.5,
      buckets: [
        { label: 'Sep Monthly Grant', granted: 'Sep 19, 2026', expires: 'Dec 18, 2026', days_left: 11, granted_cu: 400, remaining_cu: 246.5, status: 'soon' },
        { label: 'Oct Monthly Grant', granted: 'Oct 19, 2026', expires: 'Jan 17, 2027', days_left: 41, granted_cu: 400, remaining_cu: 400, status: 'ok' },
        { label: 'Nov Monthly Grant', granted: 'Nov 19, 2026', expires: 'Feb 17, 2027', days_left: 72, granted_cu: 400, remaining_cu: 400, status: 'ok' },
      ],
    },
    telemetry: {
      'llm-eval-g4': {
        kernel_busy: false, probed_at: '5:39:50 PM', idle_suspect: false,
        gpu: { name: 'NVIDIA RTX PRO 6000 Blackwell', vram_used_mb: 29840, vram_total_mb: 98304, util_pct: 84, temp_c: 61, power_w: 184.5 },
        ram: { used_gb: 18.4, total_gb: 53.0, pct: 34.7 },
        disk: { used_gb: 31.2, total_gb: 225.0, free_gb: 193.8, pct: 13.9 },
        procs: ['1420 92.0 14.2 python3', '1499 18.4 6.1 vllm-worker'],
      },
    },
    sessions: [
      { name: 'llm-eval-g4', gpu: 'G4', details: 'RTX PRO 6000 96GB' },
      { name: 'train-worker', gpu: 'T4', details: 'Tesla T4 16GB' },
    ],
    work_sessions: [
      {
        name: 'llm-eval-g4', gpu: 'G4', shape: 'STANDARD', endpoint: 'gpu-g4-s-01',
        is_active: true, started: 'Dec 7, 5:28 PM', ended: 'Running now',
        duration_s: 740, duration_fmt: '12m 20s', est_cu: 2.06,
        exec_count: 5, error_count: 0, upload_count: 2, download_count: 1, event_count: 11,
        last_job: 'Run batch inference & benchmark suite (96GB VRAM)', last_status: 'running',
        downloaded_files: [
          { name: 'eval_results.parquet', local_path: '~/Downloads/colab-gpu/llm-eval-g4/eval_results.parquet', remote_path: '/content/eval_results.parquet', exists: true, size_fmt: '40.5 MB', time: 'Dec 7, 5:36 PM' },
        ],
      },
      {
        name: 'train-worker', gpu: 'T4', shape: 'STANDARD', endpoint: 'gpu-t4-s-02',
        is_active: true, started: 'Dec 7, 5:14 PM', ended: 'Running now',
        duration_s: 1580, duration_fmt: '26m 20s', est_cu: 0.58,
        exec_count: 9, error_count: 0, upload_count: 4, download_count: 3, event_count: 19,
        last_job: 'Fine-tune LoRA adapter (epoch 3/3)', last_status: 'running',
      },
      {
        name: 'embed-batch', gpu: 'T4', shape: 'STANDARD', endpoint: 'gpu-t4-s-03',
        is_active: false, started: 'Dec 7, 5:08 PM', ended: 'Dec 7, 5:14 PM',
        duration_s: 359, duration_fmt: '5m 59s', est_cu: 0.13,
        exec_count: 4, error_count: 0, upload_count: 1, download_count: 3, event_count: 10,
        last_job: 'Downloaded embeddings_v2.npy (18.4 MB)', last_status: 'ok',
      },
    ],
    recent_activity: [
      { ts: 1, time: 'Dec 7, 5:39 PM', session: 'llm-eval-g4', gpu: 'G4', kind: 'exec', status: 'ok', title: 'Run batch evaluation benchmark (vLLM)', detail: 'Completed 1,200 prompts in 18.4s (VRAM peak 29.2 GB)', event_index: 9 },
      { ts: 2, time: 'Dec 7, 5:37 PM', session: 'train-worker', gpu: 'T4', kind: 'exec', status: 'ok', title: 'Fine-tune LoRA adapter (epoch 3/3)', detail: 'Loss 0.412 -> 0.184 | saved checkpoint to /content/ckpt', event_index: 15 },
      { ts: 3, time: 'Dec 7, 5:35 PM', session: 'llm-eval-g4', gpu: 'G4', kind: 'download', status: 'ok', title: 'Downloaded eval_results.parquet (40.5 MB)', detail: '/content/eval_results.parquet → ~/Downloads/colab-gpu/llm-eval-g4/eval_results.parquet', event_index: 14 },
      { ts: 4, time: 'Dec 7, 5:14 PM', session: 'embed-batch', gpu: 'T4', kind: 'exec', status: 'ok', title: 'Generate vector embeddings batch', detail: 'Encoded 25,000 docs in 5.72s on Tesla T4', event_index: 7 },
      { ts: 5, time: 'Dec 7, 5:12 PM', session: 'embed-batch', gpu: 'T4', kind: 'upload', status: 'ok', title: 'Uploaded corpus_chunk.jsonl (4.2 MB)', detail: './data/corpus_chunk.jsonl → /content/corpus_chunk.jsonl', event_index: 2 },
    ],
    gpu_tiers: [
      { id: 'T4', label: 'NVIDIA T4', vram: '16 GB', arch: 'Turing', cu_per_hr: 1.32, best_for: 'Fast boot, Cycles renders' },
      { id: 'L4', label: 'NVIDIA L4', vram: '24 GB', arch: 'Ada', cu_per_hr: 4.82, best_for: 'Fast OptiX bakes, Flux' },
      { id: 'G4', label: 'RTX PRO 6000 Blackwell', vram: '96 GB', arch: 'Blackwell', cu_per_hr: 10.0, best_for: '96GB VRAM 3D/LLMs' },
      { id: 'A100', label: 'NVIDIA A100', vram: '80 GB', arch: 'Ampere', cu_per_hr: 15.0, best_for: 'Heavy training' },
      { id: 'H100', label: 'NVIDIA H100', vram: '80 GB', arch: 'Hopper', cu_per_hr: 22.0, best_for: 'Max throughput' },
    ],
    history: [
      { t: '5:10', ts: 1, balance: 2847.7, rate: 1.32, active: 1 },
      { t: '5:15', ts: 2, balance: 2847.5, rate: 2.64, active: 2 },
      { t: '5:20', ts: 3, balance: 2847.2, rate: 1.32, active: 1 },
      { t: '5:28', ts: 4, balance: 2847.0, rate: 11.32, active: 2 },
      { t: '5:35', ts: 5, balance: 2846.7, rate: 11.32, active: 2 },
      { t: '5:40', ts: 6, balance: 2846.5, rate: 11.32, active: 2 },
    ],
    error: null,
  };
}

function getDemoEvents(name: string): LogEvent[] {
  return [
    { index: 3, time: 'Dec 7, 5:39 PM', type: 'execution', status: 'ok', title: `Run batch evaluation on ${name}`, detail: 'Completed in 18.4s', code: 'import torch\nprint(torch.cuda.get_device_name(0))', output: '[GPU] NVIDIA RTX PRO 6000 Blackwell (96 GB VRAM)\n[DONE] Evaluated 1,200 prompts in 18.4s' },
    { index: 2, time: 'Dec 7, 5:36 PM', type: 'download', status: 'ok', title: 'Downloaded eval_results.parquet (40.5 MB)', detail: '/content/eval_results.parquet → ~/Downloads/colab-gpu/llm-eval-g4/eval_results.parquet', code: '', output: '' },
    { index: 1, time: 'Dec 7, 5:30 PM', type: 'upload', status: 'ok', title: 'Uploaded dataset_sample.jsonl (4.2 MB)', detail: './data/dataset_sample.jsonl → /content/dataset_sample.jsonl', code: '', output: '' },
  ];
}

// Event bindings
document.querySelectorAll('.tab').forEach((el) => {
  (el as HTMLButtonElement).onclick = () => switchTab((el as HTMLElement).dataset.tab || 'overview');
});
$('btnAllSessions').onclick = () => switchTab('sessions');
$('btnAllActivity').onclick = () => switchTab('activity');
$('btnRefresh').onclick = () => refreshNow();
$('btnStopAll').onclick = () => stopAll();
$('bannerClose').onclick = () => hideBanner();
$('btnSettings').onclick = () => openSettingsDrawer();
$('btnCloseDrawer').onclick = () => closeSettingsDrawer();
$('drawerBackdrop').onclick = () => closeSettingsDrawer();
$('btnSaveSettings').onclick = () => saveSettings();
$('btnEditGrants').onclick = () => openSettingsDrawer();
$('btnAddGrant').onclick = () => {
  const date = ($('grantDate') as HTMLInputElement).value.trim();
  const amount = Number(($('grantAmt') as HTMLInputElement).value);
  const label = ($('grantLbl') as HTMLInputElement).value.trim() || 'CU Grant';
  if (!date || !amount || amount <= 0) {
    showBanner('Enter a valid grant date and CU amount', 'err');
    return;
  }
  draftGrants.push({ date, amount, label });
  ($('grantAmt') as HTMLInputElement).value = '';
  ($('grantLbl') as HTMLInputElement).value = '';
  renderDraftGrants();
};
$('btnCheckUpdate').onclick = () => checkCliUpdate();
$('btnClearHistory').onclick = () => clearHistory('');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSettingsDrawer(); });

document.querySelectorAll('#logFilters .fpill').forEach((el) => {
  (el as HTMLButtonElement).onclick = () => {
    logFilter = (el as HTMLElement).dataset.filter || 'work';
    document.querySelectorAll('#logFilters .fpill').forEach((b) => b.classList.toggle('active', b === el));
    renderFilteredLogs();
  };
});

document.querySelectorAll('#feedFilters .fpill').forEach((el) => {
  (el as HTMLButtonElement).onclick = () => {
    feedFilter = (el as HTMLElement).dataset.ff || 'all';
    document.querySelectorAll('#feedFilters .fpill').forEach((b) => b.classList.toggle('active', b === el));
    if (latestSnap) renderFullActivityFeed(latestSnap.recent_activity || []);
  };
});

$('feedSearch').addEventListener('input', (e) => {
  feedQuery = (e.target as HTMLInputElement).value;
  if (latestSnap) renderFullActivityFeed(latestSnap.recent_activity || []);
});

$('btnVmRefresh').onclick = () => { if (selectedSession) loadVmFiles(selectedSession, vmFilesPath); };
$('btnVmUp').onclick = () => {
  if (!selectedSession) return;
  const parent = vmFilesPath.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';
  loadVmFiles(selectedSession, parent);
};
document.querySelectorAll('#inspSubtabs .subtab').forEach((el) => {
  (el as HTMLButtonElement).onclick = () => switchSubtab((el as HTMLElement).dataset.st || 'logs');
});

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    renderSnapshot(result.structuredContent as unknown as Snapshot);
  }
};
app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

(async () => {
  if (isDemo) {
    renderSnapshot(getDemoSnapshot());
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    if (tabParam) switchTab(tabParam);
    if (tabParam === 'sessions') selectSession('llm-eval-g4', true, true);
    if (new URLSearchParams(window.location.search).get('drawer') === '1') openSettingsDrawer();
    return;
  }
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  setupPolling();
  refreshNow();
})();
