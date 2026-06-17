/**
 * app.js — Copilot Observability frontend
 * Vanilla JS SPA. No bundler required.
 */

/* ── State ──────────────────────────────────────────────────────────────────── */
let currentView  = 'enterprise';
let currentDays  = 30;
let currentOrg   = null;
let currentTeam  = null;
let currentUser  = null;

/* ── Boot ───────────────────────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  // Nav clicks
  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', () => {
      setActiveNav(el.dataset.view);
      navigate(el.dataset.view);
    });
  });

  // Days filter
  document.getElementById('days-filter').addEventListener('change', e => {
    currentDays = parseInt(e.target.value, 10);
    render();
  });

  // Refresh
  document.getElementById('refresh-btn').addEventListener('click', render);

  // Initial render
  render();
});

function setActiveNav(view) {
  currentView = view;
  document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === view));
  const titles = { enterprise: 'Enterprise Summary', orgs: 'Organizations', teams: 'Teams', users: 'Users' };
  document.getElementById('page-title').textContent = titles[view] ?? view;
}

function navigate(view) {
  currentOrg  = null;
  currentTeam = null;
  currentUser = null;
  currentView = view;
  render();
}

function render() {
  const content = document.getElementById('content');
  content.innerHTML = '<div class="loading">Loading…</div>';

  const days = currentDays;

  if (currentView === 'enterprise')   renderEnterprise(days);
  else if (currentView === 'orgs')    renderOrgs(days);
  else if (currentView === 'teams')   renderTeams(days);
  else if (currentView === 'users')   renderUsers(days);
}

/* ── API helpers ─────────────────────────────────────────────────────────────── */
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
  return res.json();
}

function setContent(html) {
  document.getElementById('content').innerHTML = html;
}

function fmt(n) {
  if (n === null || n === undefined) return '—';
  return Number(n).toLocaleString();
}

function fmtDate(d) {
  if (!d) return '—';
  return d.split('T')[0];
}

function badge(text, type = 'muted') {
  return `<span class="badge badge-${type}">${text}</span>`;
}

function noData(msg = 'No data yet.', cmd = 'node ingest/run-daily.mjs') {
  return `<div class="no-data">
    <div>${msg}</div>
    <div class="cta">Run ingestion first: <code>${cmd}</code></div>
  </div>`;
}

/* ── Enterprise view ─────────────────────────────────────────────────────────── */
async function renderEnterprise(days) {
  let data;
  try { data = await api(`/api/enterprise?days=${days}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  if (!data.enterprise) {
    setContent(noData('GITHUB_ENTERPRISE not configured.', 'cp .env.example .env && edit .env'));
    return;
  }

  const s = data.summary;
  const hasTrend = data.trend?.length > 0;

  const cards = `
    <div class="cards">
      ${kpiCard('Latest Active Users', fmt(s.latest_active), 'As of ' + (s.latest_day ?? '—'), 'blue')}
      ${kpiCard('Latest Engaged Users', fmt(s.latest_engaged), 'Users who took AI action', 'green')}
      ${kpiCard('Avg Active / Day', fmt(s.avg_active_users), `Over ${days} days`, 'purple')}
      ${kpiCard('Total Accepts', fmt(s.total_accepts), `IDE completions accepted (${days}d)`, 'green')}
    </div>`;

  const trendHtml = hasTrend
    ? sparklineChart('Usage Trend', data.trend, 'day', ['total_active_users', 'total_engaged_users'], ['Active Users', 'Engaged Users'], ['#58a6ff', '#3fb950'])
    : noData('No enterprise metrics yet.');

  const logHtml = data.ingestion?.length
    ? `<div class="section-header">Ingestion Log</div>
       <div class="table-wrap"><table class="ingest-log">
         <thead><tr><th>Type</th><th>Date</th><th>Status</th><th>Inserted</th><th>Fetched At</th></tr></thead>
         <tbody>${data.ingestion.map(r => `
           <tr>
             <td>${r.report_type}</td>
             <td>${r.report_date ?? '—'}</td>
             <td>${r.status === 'ok' ? badge('ok', 'green') : badge(r.status, 'red')}</td>
             <td>${fmt(r.rows_inserted)}</td>
             <td>${fmtDate(r.fetched_at)}</td>
           </tr>`).join('')}
         </tbody>
       </table></div>`
    : '';

  setContent(`
    <div class="section-header">Enterprise: ${data.enterprise}</div>
    ${cards}
    ${trendHtml}
    ${logHtml}
  `);
}

/* ── Orgs view ───────────────────────────────────────────────────────────────── */
async function renderOrgs(days) {
  let data;
  try { data = await api(`/api/orgs`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  if (!data.orgs?.length) {
    setContent(noData('No organizations configured.', 'Set GITHUB_ORGS= in .env'));
    return;
  }

  if (currentOrg) {
    await renderOrgDetail(currentOrg, days);
    return;
  }

  const rows = data.orgs.map(org => {
    if (org.message) return `<tr><td>${org.org}</td><td colspan="5"><span class="badge badge-muted">${org.message}</span></td></tr>`;
    const util = org.seats_active_this_cycle && org.total_seats
      ? `${Math.round((org.seats_active_this_cycle / org.total_seats) * 100)}%`
      : '—';
    return `<tr>
      <td><a onclick="drillOrg('${org.org}')">${org.org}</a></td>
      <td>${fmt(org.total_seats)}</td>
      <td>${fmt(org.seats_active_this_cycle)}</td>
      <td>${fmt(org.seats_inactive_this_cycle)}</td>
      <td>${util}</td>
      <td>${fmtDate(org.snapshotted_at)}</td>
    </tr>`;
  }).join('');

  setContent(`
    <div class="section-header">Organizations</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Org</th><th>Total Seats</th><th>Active</th><th>Inactive</th><th>Utilization</th><th>Snapshot</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  `);
}

async function renderOrgDetail(org, days) {
  let data;
  try { data = await api(`/api/orgs/${org}?days=${days}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  const u = data.seat_utilization;
  const cards = `<div class="cards">
    ${kpiCard('Total Seats', fmt(u.total), '', 'blue')}
    ${kpiCard('Active This Cycle', fmt(u.active), '', 'green')}
    ${kpiCard('Inactive', fmt(u.inactive), '', 'yellow')}
    ${kpiCard('Stale ≥30d', fmt(u.stale_30d), 'No activity in 30+ days', 'red')}
    ${kpiCard('Pending Cancel', fmt(u.pending_cancel), '', 'muted')}
  </div>`;

  const trend = data.metrics_trend?.length
    ? sparklineChart('Usage Trend', data.metrics_trend, 'day', ['total_active_users', 'ide_completions_accepts'], ['Active Users', 'Accepts'], ['#58a6ff', '#3fb950'])
    : '';

  const staleRows = (data.inactive_seats ?? []).slice(0, 20).map(s => `<tr>
    <td><a onclick="drillUser('${org}','${s.user_login}')">${s.user_login}</a></td>
    <td>${fmtDate(s.last_activity_at)}</td>
    <td>${s.last_activity_editor ?? '—'}</td>
    <td>${s.pending_cancellation_date ? badge('pending cancel', 'yellow') : ''}</td>
  </tr>`).join('');

  setContent(`
    <button onclick="backToOrgs()" style="margin-bottom:16px;background:none;border:1px solid var(--border);color:var(--muted);cursor:pointer;padding:6px 12px;border-radius:6px;">← Back</button>
    <div class="section-header">Org: ${org}</div>
    ${cards}
    ${trend}
    ${staleRows ? `<div class="section-header">Stale / Inactive Seats (sample)</div>
      <div class="table-wrap"><table>
        <thead><tr><th>User</th><th>Last Active</th><th>Editor</th><th></th></tr></thead>
        <tbody>${staleRows}</tbody>
      </table></div>` : '<div class="no-data">No stale seats found.</div>'}
  `);
}

window.drillOrg = (org) => { currentOrg = org; renderOrgs(currentDays); };
window.backToOrgs = () => { currentOrg = null; renderOrgs(currentDays); };

/* ── Teams view ──────────────────────────────────────────────────────────────── */
async function renderTeams(days) {
  const orgs = await getOrgs();
  if (!orgs.length) { setContent(noData('No orgs configured.')); return; }

  const org = currentOrg ?? orgs[0];

  if (currentTeam) {
    await renderTeamDetail(org, currentTeam, days);
    return;
  }

  let data;
  try { data = await api(`/api/teams/${org}?days=${days}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  const orgSelector = orgs.length > 1
    ? `<select onchange="switchOrg(this.value)" style="margin-bottom:16px">
        ${orgs.map(o => `<option ${o === org ? 'selected' : ''} value="${o}">${o}</option>`).join('')}
       </select>`
    : '';

  if (!data.has_data) {
    setContent(orgSelector + `<div class="caveat">⚠ ${data.caveat}</div>` + noData(`No team data for "${org}".`));
    return;
  }

  const rows = data.teams.map(t => `<tr>
    <td><a onclick="drillTeam('${org}','${t.team_slug}')">${t.team_slug}</a></td>
    <td>${fmt(t.member_count)}</td>
    <td>${fmt(t.active_users)}</td>
    <td>${fmt(t.ide_completions_accepts)}</td>
    <td>${fmt(t.ide_chat_turns)}</td>
    <td>${t.latest_day}</td>
  </tr>`).join('');

  setContent(`
    ${orgSelector}
    <div class="caveat">⚠ ${data.caveat}</div>
    <div class="section-header">Teams in ${org} (last ${days} days)</div>
    <div class="table-wrap"><table>
      <thead><tr><th>Team</th><th>Members</th><th>Active Users</th><th>Accepts</th><th>Chat Turns</th><th>Latest Day</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  `);
}

async function renderTeamDetail(org, team, days) {
  let data;
  try { data = await api(`/api/teams/${org}/${team}?days=${days}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  const trend = data.trend?.length
    ? sparklineChart(`Team: ${team}`, data.trend, 'day', ['active_users', 'ide_completions_accepts'], ['Active', 'Accepts'], ['#58a6ff', '#3fb950'])
    : noData(`No trend data for team "${team}".`);

  const memberRows = (data.members_latest_day ?? []).map(m => `<tr>
    <td><a onclick="drillUser('${org}','${m.user_id}')">${m.user_id}</a></td>
    <td>${fmt(m.ide_completions_accepts)}</td>
    <td>${fmt(m.ide_chat_turns)}</td>
  </tr>`).join('');

  setContent(`
    <button onclick="backToTeams()" style="margin-bottom:16px;background:none;border:1px solid var(--border);color:var(--muted);cursor:pointer;padding:6px 12px;border-radius:6px;">← Back</button>
    <div class="section-header">Team: ${team} (${org})</div>
    ${trend}
    ${memberRows ? `<div class="section-header">Members (latest day)</div>
      <div class="table-wrap"><table>
        <thead><tr><th>User</th><th>Accepts</th><th>Chat Turns</th></tr></thead>
        <tbody>${memberRows}</tbody>
      </table></div>` : '<div class="no-data">No member data.</div>'}
  `);
}

window.drillTeam = (org, team) => { currentOrg = org; currentTeam = team; setActiveNav('teams'); renderTeams(currentDays); };
window.backToTeams = () => { currentTeam = null; renderTeams(currentDays); };
window.switchOrg = (org) => { currentOrg = org; render(); };

/* ── Users view ──────────────────────────────────────────────────────────────── */
async function renderUsers(days) {
  const orgs = await getOrgs();
  if (!orgs.length) { setContent(noData('No orgs configured.')); return; }

  const org = currentOrg ?? orgs[0];

  if (currentUser) {
    await renderUserDetail(org, currentUser, days);
    return;
  }

  const filter = document.querySelector('[data-user-filter].active')?.dataset.userFilter ?? '';
  let data;
  try { data = await api(`/api/users/${org}?limit=50&filter=${filter}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  const orgSelector = orgs.length > 1
    ? `<select onchange="switchOrg(this.value)" style="margin-bottom:16px">
        ${orgs.map(o => `<option ${o === org ? 'selected' : ''} value="${o}">${o}</option>`).join('')}
       </select>`
    : '';

  if (!data.users?.length) {
    setContent(orgSelector + noData(`No user data for "${org}".`));
    return;
  }

  const rows = data.users.map(u => {
    const daysAgo = u.last_activity_at
      ? Math.floor((Date.now() - new Date(u.last_activity_at).getTime()) / 86_400_000)
      : null;
    const staleBadge = daysAgo === null
      ? badge('never active', 'red')
      : daysAgo > 30
        ? badge(`${daysAgo}d ago`, 'yellow')
        : badge(`${daysAgo}d ago`, 'green');

    return `<tr>
      <td><a onclick="drillUser('${org}','${u.user_login}')">${u.user_login}</a></td>
      <td>${staleBadge}</td>
      <td>${u.last_activity_editor ?? '—'}</td>
      <td>${fmt(u.ide_completions_accepts)}</td>
      <td>${fmt(u.ide_chat_turns)}</td>
      <td>${u.latest_usage_day ?? '—'}</td>
    </tr>`;
  }).join('');

  setContent(`
    ${orgSelector}
    <div class="section-header">Users in ${org} (${data.total} total, showing ${data.users.length})</div>
    <div class="table-wrap"><table>
      <thead><tr><th>User</th><th>Last Active</th><th>Editor</th><th>Accepts</th><th>Chat Turns</th><th>Usage Day</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  `);
}

async function renderUserDetail(org, username, days) {
  let data;
  try { data = await api(`/api/users/${org}/${username}?days=${days}`); }
  catch (e) { setContent(`<div class="error">${escHtml(e.message)}</div>`); return; }

  const seat = data.seat;
  const daysAgo = data.days_since_active;

  const cards = `<div class="cards">
    ${kpiCard('Last Active', daysAgo !== null ? `${daysAgo}d ago` : 'Never', seat?.last_activity_editor ?? '', daysAgo === null ? 'red' : daysAgo > 30 ? 'yellow' : 'green')}
    ${kpiCard('Seat Plan', seat?.plan_type ?? '—', '', 'blue')}
    ${kpiCard('Seat Created', fmtDate(seat?.seat_created_at), '', 'muted')}
    ${kpiCard('Teams', fmt(data.teams?.length), data.teams?.map(t => t.team_slug).join(', ') ?? '', 'purple')}
  </div>`;

  const trend = data.usage?.length
    ? sparklineChart('Daily Usage', data.usage, 'day', ['ide_completions_accepts', 'ide_chat_turns'], ['Accepts', 'Chat'], ['#58a6ff', '#3fb950'])
    : noData('No usage data in the selected range.');

  setContent(`
    <button onclick="backToUsers()" style="margin-bottom:16px;background:none;border:1px solid var(--border);color:var(--muted);cursor:pointer;padding:6px 12px;border-radius:6px;">← Back</button>
    <div class="section-header">User: ${username} (${org})</div>
    ${cards}
    ${trend}
  `);
}

window.drillUser = (org, user) => { currentOrg = org; currentUser = user; setActiveNav('users'); renderUsers(currentDays); };
window.backToUsers = () => { currentUser = null; renderUsers(currentDays); };

/* ── Shared helpers ─────────────────────────────────────────────────────────── */
async function getOrgs() {
  try {
    const h = await api('/api/health');
    return h.orgs ?? [];
  } catch { return []; }
}

function kpiCard(label, value, sub = '', color = 'blue') {
  return `<div class="card ${color}">
    <div class="card-label">${label}</div>
    <div class="card-value">${value}</div>
    ${sub ? `<div class="card-sub">${sub}</div>` : ''}
  </div>`;
}

/**
 * Minimal ASCII-like sparkline chart using an inline SVG.
 * No external charting library needed.
 */
function sparklineChart(title, data, xKey, yKeys, labels, colors) {
  if (!data.length) return noData('No trend data.');

  const W = 800, H = 160, PAD = { top: 10, right: 20, bottom: 30, left: 50 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const xLabels = data.map(d => d[xKey]);
  const xStep   = plotW / Math.max(data.length - 1, 1);

  // Compute global max for y scale
  const allVals = data.flatMap(d => yKeys.map(k => d[k] ?? 0));
  const yMax    = Math.max(...allVals, 1);

  function x(i)   { return PAD.left + i * xStep; }
  function y(val) { return PAD.top + plotH - (val / yMax) * plotH; }

  // Build polyline paths
  const paths = yKeys.map((key, ki) => {
    const pts = data.map((d, i) => `${x(i).toFixed(1)},${y(d[key] ?? 0).toFixed(1)}`).join(' ');
    return `<polyline points="${pts}" fill="none" stroke="${colors[ki]}" stroke-width="2" opacity="0.9"/>`;
  });

  // X-axis labels (every nth to avoid crowding)
  const every = Math.max(1, Math.floor(data.length / 6));
  const xAxisLabels = xLabels
    .map((lbl, i) => ({ lbl, i }))
    .filter(({ i }) => i % every === 0 || i === data.length - 1)
    .map(({ lbl, i }) =>
      `<text x="${x(i).toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="10" fill="#8b949e">${lbl.slice(5)}</text>`
    ).join('');

  // Y-axis ticks
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(frac => {
    const val = Math.round(yMax * frac);
    const yPos = y(val);
    return `<line x1="${PAD.left}" y1="${yPos.toFixed(1)}" x2="${PAD.left + plotW}" y2="${yPos.toFixed(1)}" stroke="#30363d" stroke-width="0.5"/>
            <text x="${PAD.left - 4}" y="${(yPos + 4).toFixed(1)}" text-anchor="end" font-size="10" fill="#8b949e">${fmt(val)}</text>`;
  }).join('');

  // Legend
  const legend = yKeys.map((k, i) =>
    `<rect x="${PAD.left + i * 120}" y="${H + 10}" width="12" height="4" fill="${colors[i]}" rx="2"/>
     <text x="${PAD.left + i * 120 + 16}" y="${H + 17}" font-size="11" fill="#8b949e">${labels[i]}</text>`
  ).join('');

  return `<div class="chart-wrap">
    <div class="chart-title">${title}</div>
    <svg viewBox="0 0 ${W} ${H + 30}" style="width:100%;max-height:220px">
      ${yTicks}
      ${paths.join('')}
      ${xAxisLabels}
      ${legend}
    </svg>
  </div>`;
}
