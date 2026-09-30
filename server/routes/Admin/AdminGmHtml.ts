// src/routes/Admin/AdminGmHtml.ts
//
// HTML + CSS + vanilla JS for the GM panel. Same look-and-feel as the admin
// dashboard so operators don't have to context-switch.
//
// The page is intentionally self-contained: no external CSS / fonts /
// scripts, every interaction hits /admin/gm/* through fetch(), and the
// admin key is held in sessionStorage so a page refresh doesn't ask for it
// again (until the tab is closed).

export const adminGmCsp = [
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

export function renderAdminGmHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Clash Battle GM Panel</title>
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
    .wrap { max-width: 1240px; margin: 0 auto; padding: 28px 20px 34px; }
    .topbar {
      display: flex; justify-content: space-between; align-items: flex-start;
      gap: 12px; margin-bottom: 18px;
    }
    h1 { margin: 0 0 4px; font-size: 22px; letter-spacing: 0.4px; }
    .sub { color: var(--muted); font-size: 13px; }
    .right-actions { display: flex; gap: 8px; align-items: center; }
    .pill {
      border-radius: 999px;
      border: 1px solid var(--border);
      padding: 6px 12px;
      font-size: 12px;
      background: rgba(3, 10, 21, 0.7);
      color: var(--muted);
    }
    .pill.ok { color: var(--ok); border-color: rgba(52,211,153,0.35); }
    .pill.bad { color: var(--bad); border-color: rgba(248,113,113,0.35); }
    button, input, select, textarea {
      font-family: inherit;
      font-size: 13px;
    }
    .btn {
      background: var(--accent);
      color: #051226;
      border: 0;
      padding: 7px 14px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 600;
      letter-spacing: 0.2px;
    }
    .btn.ghost {
      background: transparent;
      color: var(--text);
      border: 1px solid var(--border);
    }
    .btn.bad { background: var(--bad); color: #2a0a0d; }
    .btn.warn { background: var(--warn); color: #2a1d05; }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    input, select, textarea {
      background: rgba(3, 10, 21, 0.55);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 10px;
      width: 100%;
    }
    input:focus, select:focus { outline: 2px solid var(--accent); }
    label { font-size: 12px; color: var(--muted); display: block; margin-bottom: 4px; }
    .grid { display: grid; gap: 14px; }
    .grid.cols-2 { grid-template-columns: 1.2fr 1fr; }
    .grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 16px 18px;
      box-shadow: var(--shadow);
    }
    .card h2 { margin: 0 0 12px; font-size: 15px; letter-spacing: 0.3px; color: var(--accent-2); }
    .card .row { display: grid; gap: 10px; }
    .card .row.h { grid-template-columns: 1fr 110px; align-items: end; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
    }
    th, td {
      text-align: left;
      padding: 6px 8px;
      border-bottom: 1px solid var(--border);
    }
    th { color: var(--muted); font-weight: 500; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
    tr:hover td { background: rgba(96,165,250,0.06); cursor: pointer; }
    .stat-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
    .stat {
      background: var(--panel-2);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 8px 12px;
      min-width: 90px;
    }
    .stat .lbl { font-size: 10px; text-transform: uppercase; color: var(--muted); letter-spacing: 0.5px; }
    .stat .val { font-size: 17px; font-weight: 700; }
    .toast {
      position: fixed; right: 18px; bottom: 18px;
      background: var(--panel-2); color: var(--text);
      border: 1px solid var(--border); border-radius: 10px;
      padding: 12px 16px; font-size: 13px;
      box-shadow: var(--shadow);
      max-width: 360px;
      transform: translateY(20px); opacity: 0;
      transition: transform 0.18s ease, opacity 0.18s ease;
      pointer-events: none;
    }
    .toast.show { transform: translateY(0); opacity: 1; }
    .toast.ok { border-color: rgba(52,211,153,0.6); }
    .toast.bad { border-color: rgba(248,113,113,0.6); }
    .gate {
      max-width: 360px;
      margin: 8% auto 0;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 22px;
      box-shadow: var(--shadow);
    }
    .empty { color: var(--muted); font-style: italic; font-size: 12.5px; padding: 6px 2px; }
    .nav {
      display: flex; gap: 8px; margin-bottom: 18px; flex-wrap: wrap;
    }
    .nav a {
      text-decoration: none; color: var(--text);
      padding: 6px 12px; border-radius: 999px;
      border: 1px solid var(--border); font-size: 12px;
      background: rgba(3, 10, 21, 0.55);
    }
    .nav a:hover { border-color: var(--accent-2); color: var(--accent-2); }
    .pill-id {
      background: rgba(96,165,250,0.15);
      color: var(--accent);
      padding: 2px 8px; border-radius: 999px; font-size: 11px;
      font-family: ui-monospace, Consolas, monospace;
    }
  </style>
</head>
<body>
  <div id="gate" class="gate" hidden>
    <h1>GM Panel</h1>
    <div class="sub" style="margin-bottom:14px;">Enter the admin key to continue.</div>
    <label>Admin key</label>
    <input id="gate-key" type="password" placeholder="X-Admin-Key" autocomplete="off" />
    <div style="margin-top:12px; text-align:right;">
      <button id="gate-enter" class="btn">Enter</button>
    </div>
    <div id="gate-error" class="empty" style="color: var(--bad); margin-top: 8px;"></div>
  </div>

  <div class="wrap" id="app" hidden>
    <div class="topbar">
      <div>
        <h1>GM Panel</h1>
        <div class="sub">Player moderation, grants, and progression overrides.</div>
      </div>
      <div class="right-actions">
        <span id="server-time" class="pill">…</span>
        <button id="signout" class="btn ghost">Sign out</button>
      </div>
    </div>

    <div class="nav">
      <a href="/admin/dashboard">&larr; Dashboard</a>
      <a href="/monitor" target="_blank" rel="noreferrer">Colyseus monitor</a>
      <a href="/debug/grid" target="_blank" rel="noreferrer">Grid debug</a>
    </div>

    <div class="grid cols-2">
      <!-- Search panel -->
      <div class="card">
        <h2>Find player</h2>
        <div class="row h">
          <div>
            <label>Email, nickname or user id</label>
            <input id="search-q" placeholder="player@example.com" />
          </div>
          <div>
            <button id="search-btn" class="btn" style="width:100%; margin-top:18px;">Search</button>
          </div>
        </div>
        <table style="margin-top:14px;">
          <thead>
            <tr>
              <th>ID</th>
              <th>Nickname</th>
              <th>Email</th>
              <th>Trophies</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody id="search-body">
            <tr><td class="empty" colspan="5">Type a query and press Search.</td></tr>
          </tbody>
        </table>
      </div>

      <!-- Active player panel -->
      <div class="card">
        <h2>Active player <span id="active-id" class="pill-id" hidden></span></h2>
        <div id="active-empty" class="empty">Pick a player from the list.</div>
        <div id="active-body" hidden>
          <div class="stat-row">
            <div class="stat"><div class="lbl">Level</div><div class="val" id="a-level">-</div></div>
            <div class="stat"><div class="lbl">Trophies</div><div class="val" id="a-trophies">-</div></div>
            <div class="stat"><div class="lbl">Best</div><div class="val" id="a-best">-</div></div>
            <div class="stat"><div class="lbl">Wins</div><div class="val" id="a-wins">-</div></div>
            <div class="stat"><div class="lbl">Losses</div><div class="val" id="a-losses">-</div></div>
            <div class="stat"><div class="lbl">Streak</div><div class="val" id="a-streak">-</div></div>
          </div>

          <div style="display:grid; gap:8px; grid-template-columns:1fr 1fr;">
            <div>
              <label>Nickname</label>
              <div style="display:flex; gap:6px;">
                <input id="a-nickname" />
                <button class="btn ghost" id="btn-rename">Save</button>
              </div>
            </div>
            <div>
              <label>Set trophies</label>
              <div style="display:flex; gap:6px;">
                <input id="a-set-trophies" type="number" min="0" />
                <button class="btn ghost" id="btn-set-trophies">Apply</button>
              </div>
            </div>
          </div>

          <h2 style="margin-top:18px;">Grants</h2>
          <div style="display:grid; gap:8px; grid-template-columns: 1fr 1fr 1fr;">
            <div>
              <label>Currency id</label>
              <input id="a-currency-id" placeholder="gold | gems" />
            </div>
            <div>
              <label>Δ amount</label>
              <input id="a-currency-delta" type="number" value="100" />
            </div>
            <div style="display:flex; align-items:end;">
              <button class="btn" id="btn-grant-currency" style="width:100%">Grant</button>
            </div>
          </div>

          <div style="display:grid; gap:8px; grid-template-columns: 1fr 1fr 1fr; margin-top:10px;">
            <div>
              <label>Unit id</label>
              <input id="a-unit-id" placeholder="unit_knight" />
            </div>
            <div>
              <label>Δ copies</label>
              <input id="a-unit-delta" type="number" value="10" />
            </div>
            <div style="display:flex; align-items:end; gap:6px;">
              <button class="btn" id="btn-grant-unit" style="flex:1">Copies</button>
              <button class="btn ghost" id="btn-set-level" title="Set level (uses Δ copies field as level)">Lvl</button>
            </div>
          </div>

          <h2 style="margin-top:18px;">Moderation</h2>
          <div style="display:grid; gap:8px; grid-template-columns: 1fr 1fr;">
            <div>
              <label>Ban reason</label>
              <input id="a-ban-reason" placeholder="Cheating" />
            </div>
            <div>
              <label>Until (ISO, blank = permanent)</label>
              <input id="a-ban-until" placeholder="2026-12-31T00:00:00Z" />
            </div>
          </div>
          <div style="display:flex; gap:8px; margin-top:10px;">
            <button class="btn bad" id="btn-ban">Ban</button>
            <button class="btn warn" id="btn-kick">Kick (60s ban)</button>
            <button class="btn ghost" id="btn-unban">Unban</button>
          </div>

          <h2 style="margin-top:18px;">Recent matches</h2>
          <table>
            <thead>
              <tr>
                <th>Match</th>
                <th>Arena</th>
                <th>Mode</th>
                <th>Result</th>
                <th>ΔTrophies</th>
                <th>Ended</th>
              </tr>
            </thead>
            <tbody id="a-matches">
              <tr><td class="empty" colspan="6">No matches.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px;">
      <h2>Inventory</h2>
      <div class="grid cols-3">
        <div>
          <h2 style="font-size:13px; margin-bottom:8px;">Currencies</h2>
          <table>
            <thead><tr><th>Id</th><th>Amount</th></tr></thead>
            <tbody id="a-currencies"><tr><td class="empty" colspan="2">-</td></tr></tbody>
          </table>
        </div>
        <div style="grid-column: span 2;">
          <h2 style="font-size:13px; margin-bottom:8px;">Units</h2>
          <table>
            <thead><tr><th>Unit</th><th>Level</th><th>Copies</th></tr></thead>
            <tbody id="a-units"><tr><td class="empty" colspan="3">-</td></tr></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>

  <script>
  (function() {
    const KEY_STORAGE = 'cb_admin_key';
    let adminKey = sessionStorage.getItem(KEY_STORAGE) || '';
    let activePlayer = null;

    const $ = (id) => document.getElementById(id);
    const gate = $('gate');
    const app = $('app');
    const toast = $('toast');

    function showToast(text, kind) {
      toast.textContent = text;
      toast.className = 'toast show ' + (kind || '');
      clearTimeout(showToast._t);
      showToast._t = setTimeout(() => { toast.classList.remove('show'); }, 2600);
    }

    function authHeaders() {
      return { 'Content-Type': 'application/json', 'X-Admin-Key': adminKey };
    }

    async function api(path, opts) {
      const init = opts || {};
      init.headers = Object.assign({}, init.headers || {}, authHeaders());
      const r = await fetch(path, init);
      const ok = r.ok;
      let body = null;
      try { body = await r.json(); } catch (_) {}
      if (!ok) throw new Error((body && body.error) || ('HTTP ' + r.status));
      return body;
    }

    async function tryAuthenticate(key) {
      adminKey = key;
      const r = await fetch('/admin/auth/check', { headers: authHeaders() });
      if (!r.ok) throw new Error('Invalid admin key');
      const body = await r.json();
      sessionStorage.setItem(KEY_STORAGE, key);
      $('server-time').textContent = new Date(body.serverTime).toLocaleTimeString();
      return body;
    }

    function showApp() {
      gate.hidden = true;
      app.hidden = false;
    }
    function showGate() {
      gate.hidden = false;
      app.hidden = true;
    }

    $('gate-enter').addEventListener('click', async () => {
      const key = $('gate-key').value.trim();
      if (!key) return;
      try {
        await tryAuthenticate(key);
        showApp();
      } catch (e) {
        $('gate-error').textContent = e.message || 'Auth failed';
      }
    });
    $('gate-key').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') $('gate-enter').click();
    });

    $('signout').addEventListener('click', () => {
      sessionStorage.removeItem(KEY_STORAGE);
      adminKey = '';
      showGate();
    });

    async function runSearch() {
      const q = $('search-q').value.trim();
      const body = $('search-body');
      if (!q) {
        body.innerHTML = '<tr><td class="empty" colspan="5">Type a query and press Search.</td></tr>';
        return;
      }
      try {
        const res = await api('/admin/gm/search?q=' + encodeURIComponent(q));
        const hits = res.hits || [];
        if (!hits.length) {
          body.innerHTML = '<tr><td class="empty" colspan="5">No matches.</td></tr>';
          return;
        }
        body.innerHTML = hits.map(h => {
          const status = h.isBanned
            ? '<span class="pill bad">banned</span>'
            : h.isGuest ? '<span class="pill">guest</span>' : '<span class="pill ok">active</span>';
          return '<tr data-id="' + h.userId + '">' +
            '<td><span class="pill-id">#' + h.userId + '</span></td>' +
            '<td>' + escapeHtml(h.nickname || h.displayName || '-') + '</td>' +
            '<td>' + escapeHtml(h.email) + '</td>' +
            '<td>' + h.trophies + ' / ' + h.bestTrophies + '</td>' +
            '<td>' + status + '</td>' +
          '</tr>';
        }).join('');
        body.querySelectorAll('tr[data-id]').forEach(tr => {
          tr.addEventListener('click', () => loadPlayer(Number(tr.dataset.id)));
        });
      } catch (e) {
        showToast(e.message, 'bad');
      }
    }

    $('search-btn').addEventListener('click', runSearch);
    $('search-q').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearch();
    });

    async function loadPlayer(userId) {
      try {
        const res = await api('/admin/gm/player/' + userId);
        activePlayer = res.player;
        renderPlayer(res.player);
      } catch (e) {
        showToast(e.message, 'bad');
      }
    }

    function renderPlayer(p) {
      $('active-id').textContent = '#' + p.userId;
      $('active-id').hidden = false;
      $('active-empty').hidden = true;
      $('active-body').hidden = false;

      $('a-level').textContent = p.level;
      $('a-trophies').textContent = p.trophies;
      $('a-best').textContent = p.bestTrophies;
      $('a-wins').textContent = p.wins;
      $('a-losses').textContent = p.losses;
      $('a-streak').textContent = p.winStreak + ' (best ' + p.bestWinStreak + ')';
      $('a-nickname').value = p.nickname || '';
      $('a-set-trophies').value = p.trophies;
      $('a-ban-reason').value = p.banReason || '';
      $('a-ban-until').value = p.bannedUntil || '';

      const cur = $('a-currencies');
      if (!p.currencies.length) {
        cur.innerHTML = '<tr><td class="empty" colspan="2">-</td></tr>';
      } else {
        cur.innerHTML = p.currencies.map(c =>
          '<tr><td>' + escapeHtml(c.currencyId) + '</td><td>' + c.amount + '</td></tr>'
        ).join('');
      }

      const units = $('a-units');
      if (!p.units.length) {
        units.innerHTML = '<tr><td class="empty" colspan="3">-</td></tr>';
      } else {
        units.innerHTML = p.units.map(u =>
          '<tr><td>' + escapeHtml(u.unitId) + '</td><td>' + u.level + '</td><td>' + u.copies + '</td></tr>'
        ).join('');
      }

      const matches = $('a-matches');
      if (!p.recentMatches.length) {
        matches.innerHTML = '<tr><td class="empty" colspan="6">No matches.</td></tr>';
      } else {
        matches.innerHTML = p.recentMatches.map(m => {
          const result = m.isWin ? '<span class="pill ok">win</span>'
            : m.isDraw ? '<span class="pill">draw</span>'
            : '<span class="pill bad">loss</span>';
          return '<tr><td><span class="pill-id">' + escapeHtml(m.matchId.slice(0,12)) + '…</span></td>' +
            '<td>' + escapeHtml(m.arenaId) + '</td>' +
            '<td>' + escapeHtml(m.modeId) + '</td>' +
            '<td>' + result + '</td>' +
            '<td>' + (m.trophiesDelta >= 0 ? '+' : '') + m.trophiesDelta + '</td>' +
            '<td>' + (m.endedAt ? new Date(m.endedAt).toLocaleString() : '-') + '</td></tr>';
        }).join('');
      }
    }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
      }[c]));
    }

    async function postAction(path, payload, okMsg) {
      if (!activePlayer) { showToast('No player selected', 'bad'); return; }
      try {
        await api(path, { method: 'POST', body: JSON.stringify(payload) });
        showToast(okMsg, 'ok');
        await loadPlayer(activePlayer.userId);
      } catch (e) {
        showToast(e.message, 'bad');
      }
    }

    $('btn-rename').addEventListener('click', () => {
      postAction('/admin/gm/set-nickname', {
        userId: activePlayer.userId,
        nickname: $('a-nickname').value.trim(),
      }, 'Nickname updated');
    });

    $('btn-set-trophies').addEventListener('click', () => {
      postAction('/admin/gm/set-trophies', {
        userId: activePlayer.userId,
        trophies: Number($('a-set-trophies').value),
      }, 'Trophies updated');
    });

    $('btn-grant-currency').addEventListener('click', () => {
      postAction('/admin/gm/grant-currency', {
        userId: activePlayer.userId,
        currencyId: $('a-currency-id').value.trim(),
        delta: Number($('a-currency-delta').value),
      }, 'Currency granted');
    });

    $('btn-grant-unit').addEventListener('click', () => {
      postAction('/admin/gm/grant-unit', {
        userId: activePlayer.userId,
        unitId: $('a-unit-id').value.trim(),
        delta: Number($('a-unit-delta').value),
      }, 'Unit copies granted');
    });

    $('btn-set-level').addEventListener('click', () => {
      const lvl = Number($('a-unit-delta').value);
      if (!Number.isInteger(lvl) || lvl < 1) { showToast('Level must be a positive integer', 'bad'); return; }
      postAction('/admin/gm/set-unit-level', {
        userId: activePlayer.userId,
        unitId: $('a-unit-id').value.trim(),
        level: lvl,
      }, 'Unit level set');
    });

    $('btn-ban').addEventListener('click', () => {
      if (!confirm('Ban user #' + activePlayer.userId + '?')) return;
      postAction('/admin/gm/ban', {
        userId: activePlayer.userId,
        reason: $('a-ban-reason').value.trim(),
        untilIso: $('a-ban-until').value.trim() || null,
      }, 'User banned');
    });

    $('btn-kick').addEventListener('click', () => {
      postAction('/admin/gm/kick', {
        userId: activePlayer.userId,
        reason: $('a-ban-reason').value.trim(),
      }, 'User kicked (60s ban)');
    });

    $('btn-unban').addEventListener('click', () => {
      postAction('/admin/gm/unban', {
        userId: activePlayer.userId,
      }, 'User unbanned');
    });

    // Boot
    (async () => {
      if (!adminKey) { showGate(); return; }
      try {
        await tryAuthenticate(adminKey);
        showApp();
      } catch (_) {
        showGate();
      }
    })();
  })();
  </script>
</body>
</html>`;
}
