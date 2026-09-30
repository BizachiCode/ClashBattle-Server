// src/routes/Admin/AdminDashboardHtml.ts
//
// Static HTML + CSS bundle for the admin dashboard. Kept in its own file so
// the route handlers stay small and the gigantic template literal does not
// dilute the route table when reading server/routes/Admin/*.ts.

export const adminDashboardCsp = [
  "default-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join("; ");

export function renderAdminDashboardHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Clash Battle Admin Dashboard</title>
  <style>
    :root {
      --bg-1: #0b1220;
      --bg-2: #111a2e;
      --panel: #151f34;
      --panel-2: #1c2944;
      --text: #e5edf8;
      --muted: #94a7c5;
      --ok: #34d399;
      --warn: #f59e0b;
      --bad: #f87171;
      --accent: #60a5fa;
      --accent-2: #38bdf8;
      --border: #2b3d5e;
      --shadow: 0 12px 36px rgba(0, 0, 0, 0.38);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background:
        radial-gradient(circle at 10% -20%, #1d4ed8 0%, transparent 42%),
        radial-gradient(circle at 90% -10%, #0e7490 0%, transparent 46%),
        linear-gradient(160deg, var(--bg-1), var(--bg-2));
      color: var(--text);
      font-family: "Manrope", "Segoe UI", sans-serif;
      letter-spacing: 0.1px;
    }
    .wrap {
      max-width: 1240px;
      margin: 0 auto;
      padding: 28px 20px 34px;
    }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      margin-bottom: 14px;
    }
    .title-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .status-pill {
      border-radius: 999px;
      border: 1px solid var(--border);
      padding: 6px 10px;
      font-size: 12px;
      background: rgba(3, 10, 21, 0.7);
      color: var(--muted);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 16px;
      margin-top: 16px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin-top: 16px;
    }
    .panel {
      background: linear-gradient(180deg, rgba(18,27,45,0.96), rgba(22,33,53,0.96));
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px 14px 12px;
      box-shadow: var(--shadow);
      backdrop-filter: blur(4px);
    }
    h1 {
      margin: 0;
      font-size: 30px;
      font-weight: 800;
      line-height: 1.05;
      background: linear-gradient(90deg, #dbeafe 0%, #93c5fd 50%, #67e8f9 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      background-clip: text;
      color: transparent;
    }
    h2 {
      margin: 0 0 8px;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.4px;
      text-transform: uppercase;
      color: var(--accent-2);
    }
    .row {
      display: flex;
      gap: 10px;
      align-items: center;
      flex-wrap: wrap;
      margin-top: 8px;
    }
    input, button {
      border: 1px solid var(--border);
      background: #0d1524;
      color: var(--text);
      border-radius: 10px;
      padding: 8px 10px;
      font-size: 13px;
      transition: border-color 120ms ease, transform 120ms ease, background 120ms ease;
    }
    input:focus {
      outline: none;
      border-color: var(--accent);
      box-shadow: 0 0 0 2px rgba(96, 165, 250, 0.2);
    }
    button {
      cursor: pointer;
      font-weight: 600;
    }
    button:hover { transform: translateY(-1px); }
    button.primary {
      background: linear-gradient(180deg, #2563eb, #1d4ed8);
      border-color: #3b82f6;
    }
    button.warn {
      background: linear-gradient(180deg, #92400e, #78350f);
      border-color: #d97706;
    }
    .muted { color: var(--muted); font-size: 12px; margin-top: 8px; }
    .badge {
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      border: 1px solid var(--border);
      background: rgba(3, 10, 21, 0.7);
    }
    .ok { color: var(--ok); border-color: rgba(52, 211, 153, 0.35); }
    .warn-text { color: var(--warn); border-color: rgba(245, 158, 11, 0.35); }
    .bad { color: var(--bad); border-color: rgba(248, 113, 113, 0.35); }
    .full-width { width: 100%; }
    .kpi {
      background: rgba(9, 16, 29, 0.65);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 11px;
    }
    .kpi .label {
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .kpi .value {
      font-size: 22px;
      font-weight: 800;
      margin-top: 3px;
      line-height: 1.1;
    }
    .kpi .sub {
      margin-top: 3px;
      color: var(--muted);
      font-size: 11px;
    }
    .bar-wrap {
      margin-top: 9px;
      border: 1px solid var(--border);
      border-radius: 999px;
      height: 10px;
      overflow: hidden;
      background: rgba(3, 10, 21, 0.7);
    }
    .bar-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #2563eb, #38bdf8);
      transition: width 200ms ease;
    }
    .bar-fill.warn {
      background: linear-gradient(90deg, #b45309, #f59e0b);
    }
    .bar-fill.bad {
      background: linear-gradient(90deg, #b91c1c, #ef4444);
    }
    .bar-label {
      margin-top: 6px;
      color: var(--muted);
      font-size: 12px;
    }
    .table-wrap {
      overflow: auto;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: rgba(4, 10, 21, 0.52);
      margin-top: 8px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
    }
    th, td {
      text-align: left;
      padding: 8px;
      border-bottom: 1px solid rgba(37, 54, 80, 0.55);
      white-space: nowrap;
    }
    th {
      color: var(--muted);
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    tr:last-child td { border-bottom: none; }
    .section-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
      gap: 16px;
      margin-top: 16px;
    }
    .highlight-ok { color: var(--ok); }
    .highlight-bad { color: var(--bad); }
    .highlight-warn { color: var(--warn); }
    .mono {
      font-family: "Consolas", "Menlo", monospace;
      font-size: 11px;
    }
    .muted-value {
      color: var(--muted);
    }
    @media (max-width: 720px) {
      .wrap { padding: 20px 12px 24px; }
      h1 { font-size: 25px; }
      .topbar { flex-direction: column; align-items: stretch; }
      .status-pill { width: fit-content; }
      input#adminKey { min-width: 100%; }
      .row > * { flex: 1 1 auto; }
      .section-grid {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="title-wrap">
        <h1>Clash Battle Admin Dashboard</h1>
        <div class="muted">Telemetry, stress matches, and runtime diagnostics.</div>
        <div class="muted" style="margin-top:6px;">
          <a href="/admin/gm" style="color:#60a5fa; text-decoration:none; margin-right:14px;">&rarr; GM panel</a>
          <a href="/monitor" target="_blank" rel="noreferrer" style="color:#60a5fa; text-decoration:none; margin-right:14px;">&rarr; Colyseus monitor</a>
          <a href="/debug/grid" target="_blank" rel="noreferrer" style="color:#60a5fa; text-decoration:none;">&rarr; Grid debug</a>
        </div>
      </div>
      <div id="pollState" class="status-pill">Poll: waiting authentication</div>
    </div>

    <div class="panel">
      <h2>Login</h2>
      <div class="row">
        <input id="adminKey" type="password" placeholder="Admin API Key" style="min-width: 320px;" />
        <button id="saveKey" class="primary">Save + Validate</button>
        <span id="authState" class="badge">Not authenticated</span>
      </div>
      <div class="muted">The key is stored in this browser session only.</div>
    </div>

    <div class="panel" style="margin-top: 16px;">
      <h2>Bot-vs-Bot Stress Runner</h2>
      <div class="row">
        <input id="matches" type="number" min="1" max="500" value="10" />
        <input id="modeId" type="text" placeholder="modeId (optional)" />
        <input id="arenaId" type="text" placeholder="arenaId (optional)" />
        <input id="preferredRegion" type="text" placeholder="region (optional)" />
        <button id="startStress" class="primary">Start Run</button>
        <button id="stopStress" class="warn">Stop Run</button>
        <button id="refreshNow">Refresh</button>
      </div>
      <div id="actionState" class="muted"></div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="label">Run status</div>
        <div id="kpiRun" class="value muted-value">-</div>
        <div id="kpiRunSub" class="sub">No active run</div>
      </div>
      <div class="kpi">
        <div class="label">Matches</div>
        <div id="kpiMatches" class="value">-</div>
        <div id="kpiMatchesSub" class="sub">created / requested</div>
      </div>
      <div class="kpi">
        <div class="label">Completion</div>
        <div id="kpiCompletion" class="value">-</div>
        <div id="kpiCompletionSub" class="sub">finished + cancelled</div>
      </div>
      <div class="kpi">
        <div class="label">Avg duration</div>
        <div id="kpiDuration" class="value">-</div>
        <div id="kpiDurationSub" class="sub">seconds</div>
      </div>
      <div class="kpi">
        <div class="label">CPU process</div>
        <div id="kpiCpu" class="value">-</div>
        <div id="kpiCpuSub" class="sub">event loop: -</div>
      </div>
      <div class="kpi">
        <div class="label">RAM process</div>
        <div id="kpiRam" class="value">-</div>
        <div id="kpiRamSub" class="sub">heap: -</div>
      </div>
      <div class="kpi">
        <div class="label">Battle rooms</div>
        <div id="kpiRooms" class="value">-</div>
        <div id="kpiRoomsSub" class="sub">stress rooms: -</div>
      </div>
      <div class="kpi">
        <div class="label">Network estimate</div>
        <div id="kpiTraffic" class="value">-</div>
        <div id="kpiTrafficSub" class="sub">out / in</div>
      </div>
    </div>

    <div class="panel" style="margin-top: 16px;">
      <h2>Realtime Health</h2>
      <div class="bar-label" id="completionLabel">Completion rate: -</div>
      <div class="bar-wrap"><div id="completionBar" class="bar-fill"></div></div>
      <div class="bar-label" id="pipelineLabel">Telemetry queue usage: -</div>
      <div class="bar-wrap"><div id="pipelineBar" class="bar-fill"></div></div>
      <div class="bar-label" id="crashLabel">Crash share in telemetry: -</div>
      <div class="bar-wrap"><div id="crashBar" class="bar-fill warn"></div></div>
      <div class="bar-label" id="memoryLabel">System memory usage: -</div>
      <div class="bar-wrap"><div id="memoryBar" class="bar-fill"></div></div>
    </div>

    <div class="section-grid">
      <div class="panel">
        <h2>Server Runtime</h2>
        <div id="runtimeSummary" class="muted">No data</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Metric</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody id="runtimeTableBody">
              <tr><td colspan="2" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <h2>Match Quality</h2>
        <div id="qualitySummary" class="muted">No data</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Incident</th>
                <th>Count</th>
              </tr>
            </thead>
            <tbody id="incidentsTableBody">
              <tr><td colspan="2" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
        <div class="table-wrap" style="margin-top: 10px;">
          <table>
            <thead>
              <tr>
                <th>End Reason</th>
                <th>Matches</th>
              </tr>
            </thead>
            <tbody id="reasonsTableBody">
              <tr><td colspan="2" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="section-grid">
      <div class="panel">
        <h2>Telemetry Events (24h)</h2>
        <div id="telemetrySummary" class="muted">No data</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Count</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody id="eventsTableBody">
              <tr><td colspan="3" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <h2>Card Balance Sample</h2>
        <div id="cardsSummary" class="muted">No data</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Card</th>
                <th>Win Rate</th>
                <th>Pick Rate</th>
                <th>Presence</th>
                <th>Matches</th>
              </tr>
            </thead>
            <tbody id="cardsTableBody">
              <tr><td colspan="5" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="grid">
      <div class="panel">
        <h2>Battle Rooms Runtime</h2>
        <div class="muted">Estimated bytes are sampled and approximate.</div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Room</th>
                <th>Match</th>
                <th>Region</th>
                <th>Clients</th>
                <th>Units</th>
                <th>State Bytes</th>
                <th>Out/s</th>
                <th>In/s</th>
                <th>Step p95</th>
                <th>Catch-up</th>
              </tr>
            </thead>
            <tbody id="roomsTableBody">
              <tr><td colspan="10" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <h2>Recent Stress Matches</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Match</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody id="recentMatchesBody">
              <tr><td colspan="4" class="muted">No data</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <script>
    const ADMIN_KEY_STORAGE = "cb_admin_key";
    const REFRESH_INTERVAL_MS = 5000;
    const refs = {
      adminKey: document.getElementById("adminKey"),
      saveKey: document.getElementById("saveKey"),
      authState: document.getElementById("authState"),
      pollState: document.getElementById("pollState"),
      refreshNow: document.getElementById("refreshNow"),
      matches: document.getElementById("matches"),
      modeId: document.getElementById("modeId"),
      arenaId: document.getElementById("arenaId"),
      preferredRegion: document.getElementById("preferredRegion"),
      startStress: document.getElementById("startStress"),
      stopStress: document.getElementById("stopStress"),
      actionState: document.getElementById("actionState"),
      kpiRun: document.getElementById("kpiRun"),
      kpiRunSub: document.getElementById("kpiRunSub"),
      kpiMatches: document.getElementById("kpiMatches"),
      kpiMatchesSub: document.getElementById("kpiMatchesSub"),
      kpiCompletion: document.getElementById("kpiCompletion"),
      kpiCompletionSub: document.getElementById("kpiCompletionSub"),
      kpiDuration: document.getElementById("kpiDuration"),
      kpiDurationSub: document.getElementById("kpiDurationSub"),
      kpiCpu: document.getElementById("kpiCpu"),
      kpiCpuSub: document.getElementById("kpiCpuSub"),
      kpiRam: document.getElementById("kpiRam"),
      kpiRamSub: document.getElementById("kpiRamSub"),
      kpiRooms: document.getElementById("kpiRooms"),
      kpiRoomsSub: document.getElementById("kpiRoomsSub"),
      kpiTraffic: document.getElementById("kpiTraffic"),
      kpiTrafficSub: document.getElementById("kpiTrafficSub"),
      completionLabel: document.getElementById("completionLabel"),
      completionBar: document.getElementById("completionBar"),
      pipelineLabel: document.getElementById("pipelineLabel"),
      pipelineBar: document.getElementById("pipelineBar"),
      crashLabel: document.getElementById("crashLabel"),
      crashBar: document.getElementById("crashBar"),
      memoryLabel: document.getElementById("memoryLabel"),
      memoryBar: document.getElementById("memoryBar"),
      runtimeSummary: document.getElementById("runtimeSummary"),
      runtimeTableBody: document.getElementById("runtimeTableBody"),
      qualitySummary: document.getElementById("qualitySummary"),
      incidentsTableBody: document.getElementById("incidentsTableBody"),
      reasonsTableBody: document.getElementById("reasonsTableBody"),
      telemetrySummary: document.getElementById("telemetrySummary"),
      eventsTableBody: document.getElementById("eventsTableBody"),
      cardsSummary: document.getElementById("cardsSummary"),
      cardsTableBody: document.getElementById("cardsTableBody"),
      roomsTableBody: document.getElementById("roomsTableBody"),
      recentMatchesBody: document.getElementById("recentMatchesBody"),
    };

    let adminKey = sessionStorage.getItem(ADMIN_KEY_STORAGE) || "";
    let authenticated = false;
    let refreshTimer = null;
    refs.adminKey.value = adminKey;
    updateAuthState("Not authenticated", "bad");

    function updateAuthState(text, variant) {
      refs.authState.textContent = text;
      refs.authState.className = "badge " + variant;
      refs.pollState.textContent = authenticated
        ? ("Poll: every " + Math.round(REFRESH_INTERVAL_MS / 1000) + "s")
        : "Poll: waiting authentication";
    }

    function setAction(message) {
      refs.actionState.textContent = message;
    }

    async function request(path, init = {}) {
      const headers = Object.assign({}, init.headers || {});
      if (init.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (adminKey) headers["x-admin-key"] = adminKey;

      const res = await fetch(path, Object.assign({}, init, { headers }));
      const text = await res.text();
      let body = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = { raw: text };
        }
      }
      if (!res.ok) {
        throw new Error((body && body.error) || text || ("HTTP_" + res.status));
      }
      return body;
    }

    function formatInt(value) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "0";
      return Math.round(number).toLocaleString("en-US");
    }

    function formatFloat(value, digits) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "0";
      return number.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
    }

    function formatRatioPercent(value, digits) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "0%";
      const clamped = Math.max(0, Math.min(1, number));
      return formatFloat(clamped * 100, digits) + "%";
    }

    function formatPercent(value, digits) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "0%";
      return formatFloat(number, digits) + "%";
    }

    function formatSeconds(value) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "0s";
      if (number < 60) return formatFloat(number, 1) + "s";
      return formatFloat(number / 60, 1) + "m";
    }

    function formatBytes(value) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) return "0 B";
      const units = ["B", "KB", "MB", "GB", "TB"];
      let idx = 0;
      let current = number;
      while (current >= 1024 && idx < units.length - 1) {
        current /= 1024;
        idx += 1;
      }
      return formatFloat(current, current >= 10 || idx === 0 ? 0 : 1) + " " + units[idx];
    }

    function formatBytesPerSec(value) {
      return formatBytes(value) + "/s";
    }

    function formatDateTime(value) {
      if (!value || typeof value !== "string") return "-";
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return "-";
      return date.toLocaleString("en-US", {
        hour12: false,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    }

    function escapeHtml(value) {
      return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
    }

    function setBar(element, ratio, variant) {
      const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
      element.style.width = (clamped * 100).toFixed(1) + "%";
      element.className = "bar-fill" + (variant ? " " + variant : "");
    }

    function renderRows(body, rows, emptyColumns) {
      if (!Array.isArray(rows) || rows.length <= 0) {
        body.innerHTML = '<tr><td colspan="' + String(emptyColumns) + '" class="muted">No data</td></tr>';
        return;
      }
      body.innerHTML = rows.join("");
    }

    function renderSummary(data) {
      const stress = data && data.stressStatus ? data.stressStatus : {};
      const totals = stress.totals || {};
      const config = stress.config || {};
      const runtime = stress.runtime || {};
      const rooms = stress.rooms || {};
      const quality = data && data.matchQualityOverview ? data.matchQualityOverview : {};
      const qualityTotals = quality.totals || {};
      const telemetry = data && data.telemetryOverview ? data.telemetryOverview : {};
      const telemetryTotals = telemetry.totals || {};
      const telemetryFunnel = data && data.telemetryFunnel ? data.telemetryFunnel : {};
      const funnelSteps = Array.isArray(telemetryFunnel.steps) ? telemetryFunnel.steps : [];
      const pipeline = data && data.pipeline ? data.pipeline : {};
      const cards = data && data.cardBalanceInsights && Array.isArray(data.cardBalanceInsights.cards)
        ? data.cardBalanceInsights.cards
        : [];
      const roomDetails = Array.isArray(rooms.details) ? rooms.details : [];
      const recentMatches = Array.isArray(stress.recentMatches) ? stress.recentMatches : [];
      const incidents = quality.incidents || {};

      refs.kpiRun.textContent = stress.running ? "Running" : "Idle";
      refs.kpiRun.className = "value " + (stress.running ? "highlight-ok" : "muted-value");
      refs.kpiRunSub.textContent = stress.runId
        ? String(stress.runId) + " | region " + String(config.preferredRegion || "-")
        : "No active run";

      refs.kpiMatches.textContent = formatInt(totals.createdMatches) + " / " + formatInt(config.requestedMatches);
      refs.kpiMatchesSub.textContent = formatInt(totals.activeMatches) + " active, " + formatInt(totals.failedMatches) + " failed";

      refs.kpiCompletion.textContent = formatRatioPercent(totals.completionRate, 1);
      refs.kpiCompletionSub.textContent =
        formatInt(totals.finishedMatches) +
        " finished, " +
        formatInt(totals.cancelledMatches) +
        " cancelled, catch-up " +
        formatInt(rooms.totalCatchUpBursts);

      refs.kpiDuration.textContent = formatSeconds(totals.avgDurationSec);
      refs.kpiDurationSub.textContent = "p95: " + formatSeconds(qualityTotals.p95DurationSec);

      refs.kpiCpu.textContent =
        formatPercent(runtime.cpuPercent, 1) +
        " host / " +
        formatPercent(runtime.cpuCorePercent, 1) +
        " core";
      refs.kpiCpuSub.textContent =
        "event loop: " +
        formatFloat(runtime.eventLoopLagMs, 1) +
        "ms | step p95 max " +
        formatFloat(rooms.p95StepMsMax, 2) +
        "ms";

      refs.kpiRam.textContent = formatFloat(runtime.rssMb, 1) + " MB";
      refs.kpiRamSub.textContent =
        "heap " + formatFloat(runtime.heapUsedMb, 1) + "/" + formatFloat(runtime.heapTotalMb, 1) + " MB";

      refs.kpiRooms.textContent = formatInt(rooms.battleRoomsActive);
      refs.kpiRoomsSub.textContent = formatInt(rooms.stressRoomsActive) + " stress, max clients " + formatInt(rooms.maxClientsInBattleRoom);

      refs.kpiTraffic.textContent =
        formatBytesPerSec(rooms.totalEstimatedOutgoingBps) + " out";
      refs.kpiTrafficSub.textContent =
        formatBytesPerSec(rooms.totalEstimatedIncomingBps) +
        " in (diag " +
        formatInt(rooms.diagnosticsRequestedRooms) +
        "/" +
        formatInt(rooms.battleRoomsActive) +
        ")";

      const completionRate = Number(totals.completionRate) || 0;
      refs.completionLabel.textContent = "Completion rate: " + formatRatioPercent(completionRate, 1);
      setBar(refs.completionBar, completionRate, completionRate >= 0.75 ? "" : completionRate >= 0.5 ? "warn" : "bad");

      const queueUsage = Number(pipeline.queueCapacity) > 0
        ? Number(pipeline.queueSize || 0) / Number(pipeline.queueCapacity)
        : 0;
      refs.pipelineLabel.textContent = "Telemetry queue usage: " + formatRatioPercent(queueUsage, 1);
      setBar(refs.pipelineBar, queueUsage, queueUsage > 0.75 ? "warn" : "");

      const crashShare =
        Number(telemetryTotals.events) > 0
          ? Number(telemetryTotals.crashEvents || 0) / Number(telemetryTotals.events)
          : 0;
      refs.crashLabel.textContent = "Crash share in telemetry: " + formatRatioPercent(crashShare, 1);
      setBar(refs.crashBar, crashShare, crashShare > 0.15 ? "bad" : crashShare > 0.05 ? "warn" : "");

      const systemMemUsage = Number(runtime.systemMemoryUsageRate) || 0;
      refs.memoryLabel.textContent =
        "System memory usage: " + formatRatioPercent(systemMemUsage, 1) +
        " (" + formatFloat(runtime.usedSystemMemoryMb, 1) + " / " + formatFloat(runtime.totalSystemMemoryMb, 1) + " MB)";
      setBar(refs.memoryBar, systemMemUsage, systemMemUsage > 0.9 ? "bad" : systemMemUsage > 0.8 ? "warn" : "");

      refs.runtimeSummary.textContent =
        "PID " + formatInt(runtime.processId) +
        " | Node " + String(runtime.nodeVersion || "-") +
        " | uptime " + formatSeconds(runtime.uptimeSeconds);

      renderRows(
        refs.runtimeTableBody,
        [
          "<tr><td>CPU cores</td><td>" + formatInt(runtime.cpuCount) + "</td></tr>",
          "<tr><td>Battle step avg (weighted)</td><td>" + formatFloat(rooms.avgStepMsWeighted, 2) + " ms</td></tr>",
          "<tr><td>Battle step p95/p99 (max room)</td><td>" + formatFloat(rooms.p95StepMsMax, 2) + " / " + formatFloat(rooms.p99StepMsMax, 2) + " ms</td></tr>",
          "<tr><td>Catch-up bursts (all rooms)</td><td>" + formatInt(rooms.totalCatchUpBursts) + "</td></tr>",
          "<tr><td>Catch-up hard-limit hits</td><td>" + formatInt(rooms.totalCatchUpHardLimitHits) + "</td></tr>",
          "<tr><td>Diagnostics skipped rooms</td><td>" + formatInt(rooms.diagnosticsSkippedRooms) + "</td></tr>",
          "<tr><td>Load avg (1m / 5m / 15m)</td><td>" +
            formatFloat(runtime.loadAverage1m, 2) + " / " +
            formatFloat(runtime.loadAverage5m, 2) + " / " +
            formatFloat(runtime.loadAverage15m, 2) + "</td></tr>",
          "<tr><td>Telemetry queue</td><td>" + formatInt(pipeline.queueSize) + " / " + formatInt(pipeline.queueCapacity) + "</td></tr>",
          "<tr><td>Telemetry dropped/failed</td><td>" + formatInt(pipeline.droppedEvents) + " / " + formatInt(pipeline.totalFailed) + "</td></tr>",
          "<tr><td>Heap usage</td><td>" + formatRatioPercent(runtime.heapUsageRate, 1) + "</td></tr>",
          "<tr><td>Process RSS</td><td>" + formatFloat(runtime.rssMb, 1) + " MB</td></tr>",
          "<tr><td>Process heap</td><td>" + formatFloat(runtime.heapUsedMb, 1) + " / " + formatFloat(runtime.heapTotalMb, 1) + " MB</td></tr>",
          "<tr><td>System memory free</td><td>" + formatFloat(runtime.freeSystemMemoryMb, 1) + " MB</td></tr>",
          "<tr><td>Platform</td><td>" + escapeHtml(runtime.platform || "-") + "</td></tr>",
        ],
        2,
      );

      refs.qualitySummary.textContent =
        "Completion " + formatRatioPercent(qualityTotals.completionRate, 1) +
        " | Draw rate " + formatRatioPercent(qualityTotals.drawRate, 1) +
        " | Avg " + formatSeconds(qualityTotals.avgDurationSec);

      renderRows(
        refs.incidentsTableBody,
        [
          "<tr><td>Disconnects</td><td>" + formatInt(incidents.disconnectEvents) + "</td></tr>",
          "<tr><td>Reconnects</td><td>" + formatInt(incidents.reconnectEvents) + "</td></tr>",
          "<tr><td>Reconnect timeouts</td><td>" + formatInt(incidents.reconnectTimeoutEvents) + "</td></tr>",
          "<tr><td>Play-card rejections</td><td>" + formatInt(incidents.playCardRejectedEvents) + "</td></tr>",
        ],
        2,
      );

      renderRows(
        refs.reasonsTableBody,
        (Array.isArray(quality.resultReasons) ? quality.resultReasons : [])
          .slice(0, 8)
          .map(function (item) {
            return "<tr><td>" + escapeHtml(item.reason || "unknown") + "</td><td>" + formatInt(item.count) + "</td></tr>";
          }),
        2,
      );

      const funnelFirstUsers = funnelSteps.length > 0 ? Number(funnelSteps[0].users || 0) : 0;
      const funnelLastUsers = funnelSteps.length > 0 ? Number(funnelSteps[funnelSteps.length - 1].users || 0) : 0;
      const funnelConversion = funnelFirstUsers > 0 ? funnelLastUsers / funnelFirstUsers : 0;

      refs.telemetrySummary.textContent =
        formatInt(telemetryTotals.events) + " events, " +
        formatInt(telemetryTotals.uniqueActors) + " unique actors, " +
        formatInt(telemetryTotals.crashEvents) + " crash events, funnel " +
        formatRatioPercent(funnelConversion, 1);

      const totalTelemetryEvents = Math.max(1, Number(telemetryTotals.events) || 0);
      renderRows(
        refs.eventsTableBody,
        (Array.isArray(telemetry.topEvents) ? telemetry.topEvents : [])
          .slice(0, 12)
          .map(function (item) {
            const share = Number(item.count || 0) / totalTelemetryEvents;
            return "<tr><td>" + escapeHtml(item.eventName || "-") + "</td><td>" + formatInt(item.count) + "</td><td>" + formatRatioPercent(share, 1) + "</td></tr>";
          }),
        3,
      );

      refs.cardsSummary.textContent =
        formatInt((data.cardBalanceInsights && data.cardBalanceInsights.totals && data.cardBalanceInsights.totals.matches) || 0) +
        " finished matches sampled";

      renderRows(
        refs.cardsTableBody,
        cards.slice(0, 12).map(function (item) {
          return "<tr>" +
            '<td class="mono">' + escapeHtml(item.cardId || "-") + "</td>" +
            "<td>" + (item.winRate === null ? "-" : formatRatioPercent(item.winRate, 1)) + "</td>" +
            "<td>" + formatRatioPercent(item.pickRate, 2) + "</td>" +
            "<td>" + formatRatioPercent(item.presenceRate, 2) + "</td>" +
            "<td>" + formatInt(item.matchesSeen) + "</td>" +
          "</tr>";
        }),
        5,
      );

      renderRows(
        refs.roomsTableBody,
        roomDetails.slice(0, 30).map(function (room) {
          return "<tr>" +
            '<td class="mono">' + escapeHtml(String(room.roomId || "-").slice(0, 12)) + "</td>" +
            '<td class="mono">' + escapeHtml(String(room.matchId || "-").slice(0, 16)) + "</td>" +
            "<td>" + escapeHtml(room.region || "-") + "</td>" +
            "<td>" + formatInt(room.clients) + "</td>" +
            "<td>" + formatInt(room.units) + "</td>" +
            "<td>" + formatBytes(room.estimatedStateBytes) + "</td>" +
            "<td>" + formatBytesPerSec(room.estimatedOutgoingBps) + "</td>" +
            "<td>" + formatBytesPerSec(room.estimatedIncomingBps) + "</td>" +
            "<td>" + formatFloat(room.p95StepMs, 2) + "ms</td>" +
            "<td>" + formatInt(room.catchUpBursts) + "</td>" +
          "</tr>";
        }),
        10,
      );

      renderRows(
        refs.recentMatchesBody,
        recentMatches.slice(0, 25).map(function (match) {
          return "<tr>" +
            '<td class="mono">' + escapeHtml(String(match.matchId || "-").slice(0, 22)) + "</td>" +
            "<td>" + escapeHtml(match.status || "-") + "</td>" +
            "<td>" + (match.durationSec === null ? "-" : formatSeconds(match.durationSec)) + "</td>" +
            "<td>" + formatDateTime(match.startedAt) + "</td>" +
          "</tr>";
        }),
        4,
      );
    }

    async function verifyAuth(showMessage = true) {
      if (!adminKey) {
        authenticated = false;
        updateAuthState("Not authenticated", "bad");
        return false;
      }
      try {
        await request("/admin/auth/check");
        authenticated = true;
        updateAuthState("Authenticated", "ok");
        if (showMessage) setAction("Admin key validated.");
        return true;
      } catch (error) {
        authenticated = false;
        updateAuthState("Invalid key", "bad");
        if (showMessage) {
          setAction("Authentication failed: " + String(error.message || error));
        }
        return false;
      }
    }

    async function ensureAuthenticated() {
      if (authenticated) return true;
      return verifyAuth(false);
    }

    refs.saveKey.onclick = async () => {
      adminKey = refs.adminKey.value.trim();
      sessionStorage.setItem(ADMIN_KEY_STORAGE, adminKey);
      const ok = await verifyAuth(true);
      if (ok) {
        await refreshAll();
        startAutoRefresh();
      }
    };

    refs.startStress.onclick = async () => {
      try {
        if (!(await ensureAuthenticated())) {
          setAction("Start failed: invalid admin key.");
          return;
        }
        const payload = {
          matches: Number(refs.matches.value || 10),
        };
        if (refs.modeId.value.trim()) payload.modeId = refs.modeId.value.trim();
        if (refs.arenaId.value.trim()) payload.arenaId = refs.arenaId.value.trim();
        if (refs.preferredRegion.value.trim()) {
          payload.preferredRegion = refs.preferredRegion.value.trim();
        }
        const data = await request("/admin/stress/bot-battles/start", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        setAction("Stress run started: " + (data.runId || "ok"));
        await refreshAll();
      } catch (error) {
        setAction("Start failed: " + String(error.message || error));
      }
    };

    refs.refreshNow.onclick = async () => {
      await refreshAll();
    };

    refs.stopStress.onclick = async () => {
      try {
        if (!(await ensureAuthenticated())) {
          setAction("Stop failed: invalid admin key.");
          return;
        }
        const data = await request("/admin/stress/bot-battles/stop", {
          method: "POST",
          body: JSON.stringify({}),
        });
        setAction("Stop requested: running=" + String(data.running));
        await refreshAll();
      } catch (error) {
        setAction("Stop failed: " + String(error.message || error));
      }
    };

    async function refreshAll() {
      if (!(await ensureAuthenticated())) return;

      try {
        const data = await request("/admin/dashboard/summary");
        renderSummary(data);
      } catch (error) {
        const message = String(error.message || error);
        setAction("Refresh failed: " + message);
        if (message.toLowerCase().includes("unauthorized")) {
          authenticated = false;
          updateAuthState("Invalid key", "bad");
        }
      }
    }

    function startAutoRefresh() {
      if (refreshTimer !== null) {
        clearInterval(refreshTimer);
      }
      refreshTimer = setInterval(() => {
        refreshAll().catch(() => {});
      }, REFRESH_INTERVAL_MS);
    }

    if (adminKey) {
      verifyAuth(false).then((ok) => {
        if (!ok) return;
        refreshAll().catch(() => {});
        startAutoRefresh();
      });
    }
  </script>
</body>
</html>`;
}

