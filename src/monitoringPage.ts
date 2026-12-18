import type { MonitoringSnapshot, MonitoredSite, SiteTraffic } from "./monitoring.js";

export function renderMonitoringPage(snapshot: MonitoringSnapshot) {
  const payload = JSON.stringify(snapshot).replaceAll("<", "\\u003c");
  const content = `
    <header class="monitor-head">
      <div>
        <p class="eyebrow">Instrument cluster</p>
        <h1>Monitoring</h1>
        <p class="lede">Host pressure, who is on each site, and how hits move through the last day — live, filterable, and color-coded.</p>
      </div>
      <div class="monitor-live" aria-live="polite">
        <span class="live-dot" data-live></span>
        <div>
          <strong data-live-label>Live</strong>
          <time datetime="${escapeHtml(snapshot.generatedAt)}" data-bind="generatedAt">${escapeHtml(formatClock(snapshot.generatedAt))}</time>
        </div>
        <button type="button" class="monitor-btn" id="monitor-pause">Pause</button>
        <button type="button" class="monitor-btn" popovertarget="monitor-why" popovertargetaction="toggle">Why these?</button>
      </div>
    </header>

    <div id="monitor-why" popover class="monitor-popover">
      <p class="eyebrow">Beyond the basics</p>
      <h3>What else a VPS actually needs</h3>
      <ul>
        <li><strong>Load &amp; swap</strong> — CPU % can look fine while the box is thrashing.</li>
        <li><strong>Error mix</strong> — 4xx/5xx rate is the first sign a deploy went sideways.</li>
        <li><strong>Latency</strong> — average response time from Caddy access logs.</li>
        <li><strong>Container I/O</strong> — network and disk per site, plus Caddy/Postgres.</li>
        <li><strong>Postgres size &amp; backups</strong> — growth and freshness before the disk fills.</li>
        <li><strong>Database activity</strong> — queries and rows read/written per database, sampled from <code>pg_stat_database</code>. Postgres counts transactions, so an ORM request or autocommit statement is one query.</li>
        <li><strong>Unique visitors</strong> — distinct client IPs, not just raw hits (assets inflate hits).</li>
      </ul>
    </div>

    <section class="monitor-board" id="monitor-root">
      ${renderGauges(snapshot)}
      ${renderTrafficPanel(snapshot)}
      ${renderUsersPanel(snapshot)}
      ${renderDbPanel(snapshot)}
      ${renderSitesTable(snapshot)}
      ${renderPlatformRow(snapshot)}
    </section>
    <script type="application/json" id="monitor-data">${payload}</script>
    <script>${renderMonitorScript()}</script>`;

  return {
    title: "Monitoring",
    bodyClass: "monitor-page",
    hideHero: true,
    extraHead: `<style>${renderMonitorStyles()}</style>`,
    content,
  };
}

function renderGauges(snapshot: MonitoringSnapshot) {
  const { host } = snapshot;
  const cpu = host.cpuPercent ?? 0;
  const ram = host.memory.percent;
  const load = host.loadAvg[0];
  const loadPct = host.cpuCount > 0 ? clamp((load / host.cpuCount) * 100) : 0;
  const disks = host.disks?.length ? host.disks : host.disk ? [host.disk] : [];
  const diskCards = disks
    .map((disk, index) => {
      const key = `disk-${index}`;
      const label = disk.label || disk.path || "Disk";
      const detail = diskDetail(disk);
      return gaugeCard(label, disk.percent, detail, formatPct(disk.percent), key);
    })
    .join("");

  return `
    <div class="monitor-gauges">
      ${gaugeCard("CPU", cpu, `${host.cpuCount} cores`, formatPct(host.cpuPercent), "cpu")}
      ${gaugeCard("Memory", ram, `${formatBytes(host.memory.used)} / ${formatBytes(host.memory.total)}`, formatPct(ram), "ram")}
      <article class="glass extra-card">
        <p class="eyebrow">Headroom</p>
        <dl class="extra-metrics">
          <div><dt>Load</dt><dd data-bind="load">${escapeHtml(load.toFixed(2))} <small>/ ${host.cpuCount}</small></dd></div>
          <div><dt>Swap</dt><dd data-bind="swap">${host.swap.total ? `${formatPct(host.swap.percent)} · ${formatBytes(host.swap.used)}` : "none"}</dd></div>
          <div><dt>Uptime</dt><dd data-bind="uptime">${escapeHtml(formatUptime(host.uptimeSec))}</dd></div>
          <div><dt>Load pressure</dt><dd>
            <span class="mini-bar" data-load-bar style="--p:${loadPct}; --tone:${pressureColor(loadPct)}"></span>
          </dd></div>
        </dl>
      </article>
    </div>
    <div class="monitor-disks" data-disk-count="${disks.length}">
      <div class="panel-head disk-head">
        <div>
          <p class="eyebrow">Storage</p>
          <h2>Disks &amp; volumes</h2>
        </div>
      </div>
      <div class="monitor-disk-gauges">${diskCards || `<div class="chart-empty">No disk metrics.</div>`}</div>
    </div>`;
}

function diskDetail(disk: { used: number; total: number; path?: string }) {
  const path = disk.path && disk.path.length > 42 ? `${disk.path.slice(0, 20)}…${disk.path.slice(-16)}` : disk.path || "";
  return path
    ? `${formatBytes(disk.used)} of ${formatBytes(disk.total)} · ${path}`
    : `${formatBytes(disk.used)} of ${formatBytes(disk.total)}`;
}

function gaugeCard(label: string, percent: number, detail: string, readout: string, key: string) {
  const tone = pressureColor(percent);
  return `<article class="glass gauge-card" data-gauge="${key}">
    <div class="gauge" style="--p:${percent.toFixed(1)}; --tone:${tone}">
      <div class="gauge-ring" aria-hidden="true"></div>
      <div class="gauge-center">
        <strong data-bind="${key}-readout">${escapeHtml(readout)}</strong>
        <span>${escapeHtml(label)}</span>
      </div>
    </div>
    <p class="gauge-detail" data-bind="${key}-detail" title="${escapeHtml(detail)}">${escapeHtml(detail)}</p>
  </article>`;
}

function renderTrafficPanel(snapshot: MonitoringSnapshot) {
  const chips = snapshot.sites
    .map(
      (site) =>
        `<button type="button" class="site-chip is-on" data-slug="${escapeHtml(site.slug)}" style="--site:${site.color}">
          <span class="chip-swatch"></span>${escapeHtml(site.slug)}
        </button>`,
    )
    .join("");

  return `<section class="glass traffic-card">
    <div class="panel-head">
      <div>
        <p class="eyebrow">Traffic</p>
        <h2>Hits over time</h2>
      </div>
      <div class="seg" role="group" aria-label="Time range">
        <button type="button" class="seg-btn is-on" data-range="24h">24h</button>
        <button type="button" class="seg-btn" data-range="7d">7d</button>
      </div>
    </div>
    <div class="chip-row" id="site-filters">${snapshot.sites.length ? `<button type="button" class="site-chip is-on" data-filter="all">All</button>` : ""} ${chips || `<span class="muted">No sites yet</span>`}</div>
    <div class="chart-wrap" id="hits-chart">${renderHitsChart(snapshot, "24h", new Set())}</div>
    <p class="chart-foot"><span data-bind="hits-total">${escapeHtml(formatHitsFoot(snapshot, "24h"))}</span></p>
  </section>`;
}

function renderUsersPanel(snapshot: MonitoringSnapshot) {
  return `<section class="glass users-card">
    <div class="panel-head">
      <div>
        <p class="eyebrow">Audience</p>
        <h2>Active users</h2>
      </div>
      <div class="seg" role="group" aria-label="Active window">
        <button type="button" class="seg-btn is-on" data-users="unique15m">15m</button>
        <button type="button" class="seg-btn" data-users="unique1h">1h</button>
        <button type="button" class="seg-btn" data-users="unique24h">24h</button>
      </div>
    </div>
    <p class="chart-foot">Unique client IPs from Caddy access logs — a proxy for people, not hits.</p>
    <div id="users-bars">${renderUserBars(snapshot, "unique15m", new Set())}</div>
  </section>`;
}

// Chart, chips and table are filled by renderDb() in the page script.
function renderDbPanel(snapshot: MonitoringSnapshot) {
  const unavailable = snapshot.dbActivity
    ? ""
    : `<div class="chart-empty">Database activity is unavailable right now.</div>`;
  return `<section class="glass db-card">
    <div class="panel-head">
      <div>
        <p class="eyebrow">Database</p>
        <h2>Activity over time</h2>
      </div>
      <div class="panel-controls">
        <div class="seg" role="group" aria-label="Database metric">
          <button type="button" class="seg-btn is-on" data-db-metric="queries">Queries</button>
          <button type="button" class="seg-btn" data-db-metric="rowsWritten">Writes</button>
          <button type="button" class="seg-btn" data-db-metric="rowsRead">Reads</button>
        </div>
        <div class="seg" role="group" aria-label="Database time range">
          <button type="button" class="seg-btn is-on" data-db-range="24h">24h</button>
          <button type="button" class="seg-btn" data-db-range="7d">7d</button>
          <button type="button" class="seg-btn" data-db-range="30d">30d</button>
        </div>
      </div>
    </div>
    <div class="chip-row" id="db-filters"></div>
    <div class="chart-wrap" id="db-chart">${unavailable}</div>
    <p class="chart-foot" data-bind="db-foot"></p>
  </section>
  <section class="glass db-list-card">
    <div class="panel-head">
      <div>
        <p class="eyebrow">Per database</p>
        <h2>Last 24h</h2>
      </div>
    </div>
    <div class="table-scroll">
      <table class="monitor-table db-table">
        <thead>
          <tr>
            <th>Database</th>
            <th title="Open connections right now">Conn</th>
            <th>Queries</th>
            <th>Writes</th>
            <th title="Share of transactions that rolled back. Python pools (SQLAlchemy) roll back read-only sessions, so a high share is not always an error.">Rollback</th>
          </tr>
        </thead>
        <tbody id="db-body"></tbody>
      </table>
    </div>
  </section>`;
}

function renderSitesTable(snapshot: MonitoringSnapshot) {
  const rows = snapshot.sites.length
    ? snapshot.sites.map((site) => renderSiteRow(site)).join("")
    : `<tr><td colspan="8" class="muted">No websites registered yet.</td></tr>`;

  return `<section class="glass table-card">
    <div class="panel-head">
      <div>
        <p class="eyebrow">Fleet</p>
        <h2>Every website</h2>
      </div>
    </div>
    <div class="table-scroll">
      <table class="monitor-table">
        <thead>
          <tr>
            <th>Site</th>
            <th>Health</th>
            <th>CPU</th>
            <th>RAM</th>
            <th>Hits 24h</th>
            <th>Users 15m</th>
            <th>5xx</th>
            <th>Avg</th>
          </tr>
        </thead>
        <tbody id="sites-body">${rows}</tbody>
      </table>
    </div>
  </section>`;
}

function renderSiteRow(site: MonitoredSite) {
  const health = site.health === "healthy" ? "good" : site.health === "unhealthy" ? "bad" : "neutral";
  const cpu = site.container?.cpuPercent;
  const mem = site.container?.memoryPercent;
  return `<tr data-slug="${escapeHtml(site.slug)}">
    <td>
      <span class="site-dot" style="background:${site.color}"></span>
      <div>
        <strong>${escapeHtml(site.name || site.slug)}</strong>
        <small>${escapeHtml(site.slug)} · ${escapeHtml(site.runtime)}</small>
      </div>
    </td>
    <td><span class="status-pill ${health}">${escapeHtml(site.health ?? site.status)}</span></td>
    <td>${cpu == null ? "—" : `${cpu.toFixed(1)}%`}</td>
    <td>${mem == null ? escapeHtml(site.container?.memoryUsage ?? "—") : `${mem.toFixed(1)}%`}</td>
    <td>${site.traffic.hits24h.toLocaleString("en-GB")}</td>
    <td>${site.traffic.unique15m.toLocaleString("en-GB")}</td>
    <td class="${site.traffic.status5xx ? "hot-num" : ""}">${site.traffic.status5xx}</td>
    <td>${site.traffic.avgDurationMs == null ? "—" : `${site.traffic.avgDurationMs.toFixed(0)} ms`}</td>
  </tr>`;
}

function renderPlatformRow(snapshot: MonitoringSnapshot) {
  const errors = snapshot.sites.reduce((sum, site) => sum + site.traffic.status4xx + site.traffic.status5xx, 0);
  const ok = snapshot.sites.reduce((sum, site) => sum + site.traffic.status2xx, 0);
  const total = ok + errors;
  const errPct = total ? (errors / total) * 100 : 0;
  const pg = snapshot.postgresBytes;
  const running = snapshot.docker?.running ?? snapshot.containers.filter((c) => c.running).length;
  const all = snapshot.docker?.containers ?? snapshot.containers.length;
  const platform = snapshot.containers.filter((c) => c.kind === "platform");

  const platformRows = platform
    .map(
      (c) => `<li>
        <span><strong>${escapeHtml(c.name)}</strong></span>
        <small>${c.running ? `CPU ${c.cpuPercent?.toFixed(1) ?? "—"}% · ${escapeHtml(c.memoryUsage ?? "—")} · net ${escapeHtml(c.netIO ?? "—")}` : "stopped"}</small>
      </li>`,
    )
    .join("");

  return `
    <section class="glass mix-card">
      <div class="panel-head"><div><p class="eyebrow">Quality</p><h2>Status mix</h2></div></div>
      <div class="mix-wrap" data-mix-wrap style="--ok:${total ? (ok / total) * 100 : 100}">
        <div class="mix-ring" aria-hidden="true"></div>
        <div class="mix-hole">
          <strong data-bind="err-pct">${formatPct(errPct)}</strong>
          <span>errors 24h</span>
        </div>
      </div>
      <ul class="mix-legend">
        <li><span class="swatch ok"></span>2xx/3xx <span data-bind="mix-ok">${ok.toLocaleString("en-GB")}</span></li>
        <li><span class="swatch warn"></span>4xx <span data-bind="mix-4xx">${snapshot.sites.reduce((s, x) => s + x.traffic.status4xx, 0)}</span></li>
        <li><span class="swatch bad"></span>5xx <span data-bind="mix-5xx">${snapshot.sites.reduce((s, x) => s + x.traffic.status5xx, 0)}</span></li>
      </ul>
    </section>
    <section class="glass platform-card">
      <div class="panel-head"><div><p class="eyebrow">Platform</p><h2>Services &amp; data</h2></div></div>
      <dl class="extra-metrics">
        <div><dt>Containers</dt><dd>${running} running / ${all}</dd></div>
        <div><dt>Postgres</dt><dd>${pg == null ? "—" : formatBytes(pg)}</dd></div>
        <div><dt>Backup</dt><dd><span class="status-pill ${snapshot.backup.stale ? "warn" : "good"}">${snapshot.backup.stale ? "stale" : "fresh"}</span> ${escapeHtml(snapshot.backup.latestName ?? "none")}</dd></div>
        <div><dt>Host</dt><dd>${escapeHtml(snapshot.host.hostname)}</dd></div>
      </dl>
      <ul class="stack-list platform-list">${platformRows || `<li class="muted">No platform containers visible</li>`}</ul>
    </section>`;
}

function renderHitsChart(snapshot: MonitoringSnapshot, range: "24h" | "7d", hidden: Set<string>) {
  const sites = snapshot.sites.filter((site) => !hidden.has(site.slug));
  const series = sites.map((site) => ({
    color: site.color,
    slug: site.slug,
    values: (range === "24h" ? site.traffic.hourly : site.traffic.daily).map((p) => p.hits),
    times: (range === "24h" ? site.traffic.hourly : site.traffic.daily).map((p) => p.t),
  }));
  const n = series[0]?.values.length ?? (range === "24h" ? 24 : 7);
  const times = series[0]?.times ?? [];
  const stacked = Array.from({ length: n }, (_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));
  const max = Math.max(1, ...stacked);

  const w = 720;
  const h = 220;
  const padL = 8;
  const padR = 8;
  const padT = 16;
  const padB = 28;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const gap = n > 12 ? 0.28 : 0.34;
  const slot = innerW / n;
  const barW = slot * (1 - gap);

  const bars: string[] = [];
  for (let i = 0; i < n; i++) {
    let y = padT + innerH;
    const x = padL + i * slot + (slot - barW) / 2;
    for (const site of series) {
      const value = site.values[i] ?? 0;
      if (value <= 0) continue;
      const bh = (value / max) * innerH;
      y -= bh;
      bars.push(
        `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${bh.toFixed(2)}" rx="3" fill="${site.color}"><title>${escapeHtml(site.slug)} · ${value} hits</title></rect>`,
      );
    }
  }

  const labels: string[] = [];
  const step = range === "24h" ? 3 : 1;
  for (let i = 0; i < n; i += step) {
    const t = times[i];
    if (t == null) continue;
    const x = padL + i * slot + slot / 2;
    labels.push(
      `<text x="${x.toFixed(1)}" y="${h - 8}" text-anchor="middle">${escapeHtml(formatTick(t, range))}</text>`,
    );
  }

  if (!snapshot.sites.length) {
    return `<div class="chart-empty">No traffic series yet. Hits appear here after Caddy writes access logs.</div>`;
  }

  return `<svg class="hits-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Hits per website over ${range}">
    <line class="axis" x1="${padL}" x2="${w - padR}" y1="${padT + innerH}" y2="${padT + innerH}" />
    ${bars.join("")}
    ${labels.join("")}
  </svg>`;
}

function renderUserBars(snapshot: MonitoringSnapshot, key: keyof SiteTraffic, hidden: Set<string>) {
  const rows = snapshot.sites.filter((site) => !hidden.has(site.slug));
  if (!rows.length) {
    return `<div class="chart-empty">No sites to show.</div>`;
  }
  const max = Math.max(1, ...rows.map((site) => Number(site.traffic[key]) || 0));
  return `<ul class="user-bars">${rows
    .map((site) => {
      const value = Number(site.traffic[key]) || 0;
      const pct = (value / max) * 100;
      const heat = value === 0 ? "is-zero" : value >= 8 ? "is-hot" : value >= 3 ? "is-warm" : "is-cool";
      return `<li class="${heat}">
        <span class="user-label"><span class="site-dot" style="background:${site.color}"></span>${escapeHtml(site.slug)}</span>
        <span class="user-track"><span class="user-fill" style="width:${pct}%; background:${site.color}"></span></span>
        <strong>${value}</strong>
      </li>`;
    })
    .join("")}</ul>`;
}

function formatHitsFoot(snapshot: MonitoringSnapshot, range: "24h" | "7d") {
  const total = snapshot.sites.reduce(
    (sum, site) => sum + (range === "24h" ? site.traffic.hits24h : site.traffic.daily.reduce((s, p) => s + p.hits, 0)),
    0,
  );
  return `${total.toLocaleString("en-GB")} hits · stacked by website`;
}

function formatTick(ts: number, range: "24h" | "7d") {
  const d = new Date(ts);
  if (range === "7d") {
    return d.toLocaleDateString("en-GB", { weekday: "short" });
  }
  return d.toLocaleTimeString("en-GB", { hour: "2-digit" });
}

function formatClock(iso: string) {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatPct(value: number | null) {
  if (value == null || Number.isNaN(value)) return "—";
  return `${value.toFixed(0)}%`;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${units[i]}`;
}

function formatUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function pressureColor(percent: number) {
  if (percent >= 85) return "oklch(0.74 0.19 18)";
  if (percent >= 70) return "oklch(0.82 0.16 75)";
  return "oklch(0.8 0.14 170)";
}

function clamp(n: number) {
  return Math.min(100, Math.max(0, n));
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderMonitorStyles() {
  return `
    @property --p {
      syntax: "<number>";
      inherits: true;
      initial-value: 0;
    }
    body.monitor-page {
      color-scheme: light;
    }
    body.monitor-page h1 {
      font-size: clamp(2.2rem, 6vw, 3.6rem);
      letter-spacing: -.07em;
      line-height: .92;
      max-width: none;
      margin-bottom: .4rem;
    }
    body.monitor-page .shell { max-width: 1360px; }
    body.monitor-page .top-menu-inner { gap: 1rem; }
    body.monitor-page .monitor-logout { margin-left: auto; }
    .monitor-head {
      align-items: end;
      display: grid;
      gap: 1rem;
      grid-template-columns: minmax(0, 1fr) auto;
      margin-bottom: 1.1rem;
    }
    .monitor-live {
      align-items: center;
      background: rgba(255,255,255,.62);
      border: 2px solid var(--line);
      border-radius: 999px;
      display: flex;
      gap: .7rem;
      padding: .45rem .5rem .45rem .85rem;
    }
    .monitor-live time { color: var(--muted); display: block; font-size: .75rem; }
    .live-dot {
      background: #3dcf7a;
      border-radius: 50%;
      box-shadow: 0 0 0 0 rgba(61, 207, 122, .7);
      display: inline-block;
      height: 10px;
      width: 10px;
      animation: livepulse 1.8s ease-out infinite;
    }
    .live-dot.is-paused { animation: none; background: #c4a574; box-shadow: none; }
    @keyframes livepulse {
      70% { box-shadow: 0 0 0 10px transparent; }
      100% { box-shadow: 0 0 0 0 transparent; }
    }
    .monitor-btn {
      background: var(--ink);
      border: 0;
      border-radius: 999px;
      color: #fffaf0;
      cursor: pointer;
      font: inherit;
      font-size: .78rem;
      font-weight: 800;
      min-height: 2.1rem;
      padding: .35rem .8rem;
    }
    .monitor-btn:hover { transform: translateY(-1px); }
    .monitor-popover {
      background: rgba(255,252,244,.96);
      border: 2px solid var(--line);
      border-radius: 22px;
      box-shadow: 12px 16px 0 rgba(38,50,56,.12);
      inset: unset;
      margin: auto;
      max-width: 34rem;
      padding: 1.2rem 1.3rem;
    }
    .monitor-popover::backdrop { background: oklch(0.25 0.03 250 / .35); backdrop-filter: blur(8px); }
    .monitor-popover ul { margin: .6rem 0 0; padding-left: 1.1rem; }
    .monitor-popover li { margin: .35rem 0; }
    .monitor-board {
      background:
        radial-gradient(ellipse at 12% -10%, oklch(0.45 0.12 250 / .45), transparent 42%),
        radial-gradient(ellipse at 90% 0%, oklch(0.42 0.1 330 / .35), transparent 36%),
        linear-gradient(165deg, oklch(0.22 0.03 260), oklch(0.16 0.025 260));
      border: 2px solid var(--line);
      border-radius: 32px 26px 36px 24px;
      box-shadow: var(--shadow);
      color: oklch(0.93 0.02 90);
      display: grid;
      gap: 1rem;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      padding: clamp(.9rem, 2vw, 1.25rem);
      position: relative;
    }
    .monitor-board::after {
      border: 1px dashed oklch(0.85 0.04 90 / .18);
      border-radius: inherit;
      content: "";
      inset: .5rem;
      pointer-events: none;
      position: absolute;
    }
    .glass {
      background: color-mix(in oklch, white 8%, transparent);
      border: 1px solid oklch(0.9 0.03 90 / .12);
      border-radius: 22px;
      box-shadow: inset 0 1px 0 oklch(1 0 0 / .08);
      padding: 1rem 1.05rem 1.05rem;
      position: relative;
      z-index: 1;
      backdrop-filter: blur(16px) saturate(1.3);
      -webkit-backdrop-filter: blur(16px) saturate(1.3);
      transition: transform .4s cubic-bezier(.2,.8,.2,1), opacity .4s;
    }
    @starting-style {
      .glass { opacity: 0; transform: translateY(10px) scale(.985); }
    }
    .monitor-gauges { display: grid; gap: 1rem; grid-column: 1 / -1; grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .monitor-disks { grid-column: 1 / -1; display: grid; gap: .85rem; min-width: 0; }
    .disk-head { margin: 0; }
    .disk-head h2 { font-size: 1.15rem; margin: .15rem 0 0; letter-spacing: -.02em; }
    .monitor-disk-gauges { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); min-width: 0; }
    .gauge-card { align-items: center; display: grid; justify-items: center; min-width: 0; overflow: hidden; text-align: center; }
    .monitor-disk-gauges .gauge-card { animation: none; opacity: 1; transform: none; }
    .gauge {
      --p: 0;
      aspect-ratio: 1;
      display: grid;
      place-items: center;
      position: relative;
      width: min(100%, 9.5rem);
    }
    .gauge-ring {
      background: conic-gradient(var(--tone) calc(var(--p) * 1%), oklch(0.3 0.02 260) 0);
      border-radius: 50%;
      inset: 0;
      mask: radial-gradient(farthest-side, transparent calc(63% - 1px), #000 64%);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(63% - 1px), #000 64%);
      position: absolute;
      transition: --p .8s cubic-bezier(.2,.8,.2,1);
    }
    .gauge-center { display: grid; gap: .1rem; position: relative; z-index: 1; }
    .gauge-center strong { font-size: clamp(1.6rem, 3vw, 2.1rem); letter-spacing: -.06em; line-height: 1; }
    .gauge-center span { color: oklch(0.8 0.03 90 / .7); font-size: .72rem; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
    .gauge-detail {
      color: oklch(0.82 0.03 90 / .72);
      font-size: .8rem;
      margin: .55rem 0 0;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .extra-card .extra-metrics, .platform-card .extra-metrics {
      display: grid; gap: .65rem; margin: 0;
    }
    .extra-metrics div { display: flex; justify-content: space-between; gap: 1rem; align-items: baseline; }
    .extra-metrics dt { color: oklch(0.78 0.03 90 / .65); font-size: .72rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
    .extra-metrics dd { font-weight: 700; margin: 0; text-align: right; }
    .extra-metrics small { color: oklch(0.78 0.03 90 / .55); font-weight: 600; }
    .mini-bar {
      background: oklch(0.3 0.02 260);
      border-radius: 999px;
      display: block;
      height: .55rem;
      overflow: hidden;
      width: 7.5rem;
    }
    .mini-bar::after {
      background: var(--tone);
      content: "";
      display: block;
      height: 100%;
      width: calc(var(--p) * 1%);
      transition: width .6s ease;
    }
    .traffic-card { grid-column: span 8; }
    .users-card { grid-column: span 4; }
    .db-card { grid-column: span 8; }
    .db-list-card { grid-column: span 4; }
    .panel-controls { display: flex; flex-wrap: wrap; gap: .4rem; justify-content: flex-end; }
    .db-table th, .db-table td { padding-left: .35rem; padding-right: .35rem; white-space: nowrap; }
    .db-table th:not(:first-child), .db-table td:not(:first-child) { text-align: right; }
    .table-card { grid-column: 1 / -1; }
    .mix-card { grid-column: span 4; }
    .platform-card { grid-column: span 8; }
    .panel-head { align-items: start; display: flex; gap: 1rem; justify-content: space-between; margin-bottom: .7rem; }
    .monitor-board h2 { font-size: 1.35rem; letter-spacing: -.04em; margin: 0; }
    .monitor-board .eyebrow { color: oklch(0.82 0.08 80); }
    .seg { background: oklch(0.2 0.02 260 / .7); border-radius: 999px; display: flex; padding: .15rem; }
    .seg-btn, .site-chip {
      background: transparent;
      border: 0;
      border-radius: 999px;
      color: oklch(0.86 0.03 90 / .8);
      cursor: pointer;
      font: inherit;
      font-size: .75rem;
      font-weight: 800;
      padding: .32rem .7rem;
    }
    .seg-btn.is-on, .site-chip.is-on {
      background: oklch(1 0 0 / .12);
      color: white;
    }
    .chip-row { display: flex; flex-wrap: wrap; gap: .4rem; margin-bottom: .8rem; }
    .site-chip { border: 1px solid color-mix(in oklch, var(--site) 45%, transparent); }
    .site-chip.is-on { box-shadow: inset 0 0 0 1px var(--site); }
    .chip-swatch, .site-dot {
      background: var(--site, currentColor);
      border-radius: 50%;
      display: inline-block;
      height: .55rem;
      margin-right: .4rem;
      width: .55rem;
    }
    .chart-wrap { min-height: 220px; }
    .hits-svg { display: block; width: 100%; height: auto; overflow: visible; }
    .hits-svg .axis { stroke: oklch(0.85 0.03 90 / .18); }
    .hits-svg text { fill: oklch(0.8 0.03 90 / .65); font-size: 11px; }
    .chart-foot { color: oklch(0.8 0.03 90 / .65); font-size: .8rem; margin: .45rem 0 0; }
    .chart-empty { color: oklch(0.8 0.03 90 / .6); padding: 2rem 0; text-align: center; }
    .user-bars { display: grid; gap: .55rem; list-style: none; margin: .8rem 0 0; padding: 0; }
    .user-bars li { align-items: center; display: grid; gap: .55rem; grid-template-columns: minmax(5rem, .34fr) 1fr auto; }
    .user-label { align-items: center; display: flex; font-size: .82rem; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .user-track { background: oklch(0.3 0.02 260); border-radius: 999px; height: .7rem; overflow: hidden; }
    .user-fill { border-radius: inherit; display: block; height: 100%; min-width: 0; transition: width .6s cubic-bezier(.2,.8,.2,1); }
    .user-bars .is-zero { opacity: .45; }
    .user-bars .is-hot strong { color: oklch(0.78 0.16 25); }
    .user-bars .is-warm strong { color: oklch(0.86 0.14 75); }
    .user-bars .is-cool strong { color: oklch(0.86 0.1 190); }
    .table-scroll { overflow-x: auto; }
    .monitor-table { border-collapse: collapse; width: 100%; }
    .monitor-table th {
      color: oklch(0.78 0.03 90 / .6);
      font-size: .68rem;
      font-weight: 800;
      letter-spacing: .08em;
      padding: .45rem .5rem;
      text-align: left;
      text-transform: uppercase;
    }
    .monitor-table td {
      border-top: 1px solid oklch(0.85 0.03 90 / .1);
      padding: .7rem .5rem;
      vertical-align: middle;
    }
    .monitor-table td:first-child { align-items: center; display: flex; gap: .55rem; }
    .monitor-table td:first-child small { color: oklch(0.78 0.03 90 / .55); display: block; }
    .monitor-table .status-pill { border-color: oklch(0.9 0.03 90 / .25); color: #1b2428; }
    .hot-num { color: oklch(0.78 0.16 25); font-weight: 800; }
    .mix-wrap {
      aspect-ratio: 1;
      display: grid;
      margin: .4rem auto .8rem;
      place-items: center;
      position: relative;
      width: min(100%, 9.5rem);
    }
    .mix-ring {
      background: conic-gradient(oklch(0.78 0.14 170) 0 calc(var(--ok) * 1%), oklch(0.74 0.19 18) 0);
      border-radius: 50%;
      inset: 0;
      mask: radial-gradient(farthest-side, transparent 58%, #000 59%);
      -webkit-mask: radial-gradient(farthest-side, transparent 58%, #000 59%);
      position: absolute;
    }
    .mix-hole { position: relative; text-align: center; z-index: 1; }
    .mix-hole strong { display: block; font-size: 1.5rem; letter-spacing: -.05em; }
    .mix-hole span { color: oklch(0.8 0.03 90 / .65); font-size: .72rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
    .mix-legend { display: grid; gap: .35rem; list-style: none; margin: 0; padding: 0; }
    .mix-legend .swatch { border-radius: 4px; display: inline-block; height: .65rem; margin-right: .45rem; width: .65rem; }
    .swatch.ok { background: oklch(0.78 0.14 170); }
    .swatch.warn { background: oklch(0.82 0.16 75); }
    .swatch.bad { background: oklch(0.74 0.19 18); }
    .platform-list { margin-top: .9rem; }
    .platform-list li {
      background: oklch(1 0 0 / .05);
      border: 1px solid oklch(0.9 0.03 90 / .1);
      color: inherit;
    }
    .platform-list small { color: oklch(0.8 0.03 90 / .65); }
    .muted { color: oklch(0.8 0.03 90 / .55); }
    @media (max-width: 980px) {
      .monitor-head { grid-template-columns: 1fr; }
      .monitor-gauges, .monitor-disks, .traffic-card, .users-card, .db-card, .db-list-card, .mix-card, .platform-card { grid-column: 1 / -1; }
      .monitor-gauges { grid-template-columns: 1fr 1fr; }
    }
    @media (max-width: 620px) {
      .monitor-gauges { grid-template-columns: 1fr; }
      .monitor-live { flex-wrap: wrap; }
    }
    @media (prefers-reduced-motion: reduce) {
      .live-dot { animation: none; }
      .glass, .gauge-ring, .user-fill { transition: none; }
    }
  `;
}

function renderMonitorScript() {
  return `
  (function () {
    var root = document.getElementById("monitor-root");
    var dataEl = document.getElementById("monitor-data");
    if (!root || !dataEl) return;
    var state = {
      snapshot: JSON.parse(dataEl.textContent || "{}"),
      hidden: {},
      range: "24h",
      users: "unique15m",
      db: { metric: "queries", range: "24h", hidden: {} },
      paused: false,
      timer: null
    };
    var DB_METRIC_LABELS = { queries: "queries", rowsWritten: "rows written", rowsRead: "rows read" };

    function visibleSites(snapshot) {
      return (snapshot.sites || []).filter(function (s) { return !state.hidden[s.slug]; });
    }

    function pressureColor(p) {
      if (p >= 85) return "oklch(0.74 0.19 18)";
      if (p >= 70) return "oklch(0.82 0.16 75)";
      return "oklch(0.8 0.14 170)";
    }
    function formatPct(v) { return v == null || isNaN(v) ? "—" : Math.round(v) + "%"; }
    function formatBytes(bytes) {
      if (!isFinite(bytes) || bytes <= 0) return "0 B";
      var units = ["B","KB","MB","GB","TB"], n = bytes, i = 0;
      while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
      return (n >= 10 || i === 0 ? n.toFixed(0) : n.toFixed(1)) + " " + units[i];
    }
    function formatUptime(sec) {
      var d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
      if (d > 0) return d + "d " + h + "h";
      if (h > 0) return h + "h " + m + "m";
      return m + "m";
    }
    function formatTick(ts, range) {
      var d = new Date(ts);
      return range === "7d"
        ? d.toLocaleDateString("en-GB", { weekday: "short" })
        : d.toLocaleTimeString("en-GB", { hour: "2-digit" });
    }
    function esc(v) {
      return String(v == null ? "" : v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }
    function formatCompact(n) {
      return Number(n || 0).toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
    }
    function dayLabel(day, style) {
      var d = new Date(day + "T12:00:00Z");
      if (style === "short") return d.toLocaleDateString("en-GB", { weekday: "short" });
      if (style === "date") return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
    }

    function setGauge(key, percent, readout, detail) {
      var card = root.querySelector('[data-gauge="' + key + '"]');
      if (!card) return;
      var gauge = card.querySelector(".gauge");
      if (gauge) {
        gauge.style.setProperty("--p", String(Number(percent || 0).toFixed(1)));
        gauge.style.setProperty("--tone", pressureColor(percent || 0));
      }
      var r = card.querySelector('[data-bind="' + key + '-readout"]');
      var d = card.querySelector('[data-bind="' + key + '-detail"]');
      if (r) r.textContent = readout;
      if (d) d.textContent = detail;
    }

    function renderChart(snapshot) {
      var wrap = document.getElementById("hits-chart");
      if (!wrap) return;
      var sites = visibleSites(snapshot);
      if (!snapshot.sites.length) {
        wrap.innerHTML = '<div class="chart-empty">No traffic series yet. Hits appear here after Caddy writes access logs.</div>';
        return;
      }
      var series = sites.map(function (site) {
        var pts = state.range === "24h" ? site.traffic.hourly : site.traffic.daily;
        return { color: site.color, slug: site.slug, values: pts.map(function (p) { return p.hits; }), times: pts.map(function (p) { return p.t; }) };
      });
      var n = series[0] ? series[0].values.length : (state.range === "24h" ? 24 : 7);
      var times = series[0] ? series[0].times : [];
      var stacked = [];
      for (var i = 0; i < n; i++) {
        var sum = 0;
        for (var s = 0; s < series.length; s++) sum += series[s].values[i] || 0;
        stacked.push(sum);
      }
      var max = Math.max(1, Math.max.apply(null, stacked));
      var w = 720, h = 220, padL = 8, padR = 8, padT = 16, padB = 28;
      var innerW = w - padL - padR, innerH = h - padT - padB;
      var gap = n > 12 ? 0.28 : 0.34, slot = innerW / n, barW = slot * (1 - gap);
      var bars = "";
      for (i = 0; i < n; i++) {
        var y = padT + innerH;
        var x = padL + i * slot + (slot - barW) / 2;
        for (s = 0; s < series.length; s++) {
          var value = series[s].values[i] || 0;
          if (value <= 0) continue;
          var bh = (value / max) * innerH;
          y -= bh;
          bars += '<rect x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + barW.toFixed(2) + '" height="' + bh.toFixed(2) + '" rx="3" fill="' + series[s].color + '"><title>' + esc(series[s].slug) + " · " + value + " hits</title></rect>";
        }
      }
      var labels = "";
      var step = state.range === "24h" ? 3 : 1;
      for (i = 0; i < n; i += step) {
        if (times[i] == null) continue;
        labels += '<text x="' + (padL + i * slot + slot / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle">' + esc(formatTick(times[i], state.range)) + "</text>";
      }
      wrap.innerHTML = '<svg class="hits-svg" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="Hits per website"><line class="axis" x1="' + padL + '" x2="' + (w - padR) + '" y1="' + (padT + innerH) + '" y2="' + (padT + innerH) + '" />' + bars + labels + "</svg>";
      var foot = root.querySelector('[data-bind="hits-total"]');
      var total = 0;
      visibleSites(snapshot).forEach(function (site) {
        total += state.range === "24h" ? site.traffic.hits24h : site.traffic.daily.reduce(function (a, p) { return a + p.hits; }, 0);
      });
      if (foot) foot.textContent = total.toLocaleString("en-GB") + " hits · stacked by website";
    }

    function renderUsers(snapshot) {
      var mount = document.getElementById("users-bars");
      if (!mount) return;
      var rows = visibleSites(snapshot);
      if (!rows.length) { mount.innerHTML = '<div class="chart-empty">No sites to show.</div>'; return; }
      var max = 1;
      rows.forEach(function (site) { max = Math.max(max, Number(site.traffic[state.users]) || 0); });
      mount.innerHTML = '<ul class="user-bars">' + rows.map(function (site) {
        var value = Number(site.traffic[state.users]) || 0;
        var pct = (value / max) * 100;
        var heat = value === 0 ? "is-zero" : value >= 8 ? "is-hot" : value >= 3 ? "is-warm" : "is-cool";
        return '<li class="' + heat + '"><span class="user-label"><span class="site-dot" style="background:' + site.color + '"></span>' + esc(site.slug) + '</span><span class="user-track"><span class="user-fill" style="width:' + pct + "%; background:" + site.color + '"></span></span><strong>' + value + "</strong></li>";
      }).join("") + "</ul>";
    }

    function renderTable(snapshot) {
      var body = document.getElementById("sites-body");
      if (!body) return;
      if (!snapshot.sites.length) {
        body.innerHTML = '<tr><td colspan="8" class="muted">No websites registered yet.</td></tr>';
        return;
      }
      body.innerHTML = snapshot.sites.map(function (site) {
        var health = site.health === "healthy" ? "good" : site.health === "unhealthy" ? "bad" : "neutral";
        var cpu = site.container && site.container.cpuPercent;
        var mem = site.container && site.container.memoryPercent;
        var cpuText = cpu == null ? "—" : cpu.toFixed(1) + "%";
        var memText = mem == null ? esc((site.container && site.container.memoryUsage) || "—") : mem.toFixed(1) + "%";
        var avg = site.traffic.avgDurationMs == null ? "—" : site.traffic.avgDurationMs.toFixed(0) + " ms";
        var dim = state.hidden[site.slug] ? ' style="opacity:.4"' : "";
        return "<tr data-slug=\\"" + esc(site.slug) + "\\"" + dim + "><td><span class=\\"site-dot\\" style=\\"background:" + site.color + "\\"></span><div><strong>" + esc(site.name || site.slug) + "</strong><small>" + esc(site.slug) + " · " + esc(site.runtime) + "</small></div></td><td><span class=\\"status-pill " + health + "\\">" + esc(site.health || site.status) + "</span></td><td>" + cpuText + "</td><td>" + memText + "</td><td>" + Number(site.traffic.hits24h).toLocaleString("en-GB") + "</td><td>" + Number(site.traffic.unique15m).toLocaleString("en-GB") + "</td><td class=\\"" + (site.traffic.status5xx ? "hot-num" : "") + "\\">" + site.traffic.status5xx + "</td><td>" + avg + "</td></tr>";
      }).join("");
    }

    // Stacked bars like the hits chart; tick labels anchor to the newest bar.
    function stackedBarsSvg(series, ticks, titles, step, unit, aria) {
      var n = ticks.length;
      var stacked = [];
      for (var i = 0; i < n; i++) {
        var sum = 0;
        for (var s = 0; s < series.length; s++) sum += series[s].values[i] || 0;
        stacked.push(sum);
      }
      var max = Math.max(1, Math.max.apply(null, stacked));
      var w = 720, h = 220, padL = 8, padR = 8, padT = 16, padB = 28;
      var innerW = w - padL - padR, innerH = h - padT - padB;
      var gap = n > 12 ? 0.28 : 0.34, slot = innerW / n, barW = slot * (1 - gap);
      var bars = "";
      for (i = 0; i < n; i++) {
        var y = padT + innerH;
        var x = padL + i * slot + (slot - barW) / 2;
        for (s = 0; s < series.length; s++) {
          var value = series[s].values[i] || 0;
          if (value <= 0) continue;
          var bh = (value / max) * innerH;
          y -= bh;
          bars += '<rect x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + barW.toFixed(2) + '" height="' + bh.toFixed(2) + '" rx="3" fill="' + series[s].color + '"><title>' + esc(series[s].name) + " · " + esc(titles[i]) + " · " + value.toLocaleString("en-GB") + " " + esc(unit) + "</title></rect>";
        }
      }
      var labels = "";
      for (i = 0; i < n; i++) {
        if ((n - 1 - i) % step !== 0) continue;
        labels += '<text x="' + (padL + i * slot + slot / 2).toFixed(1) + '" y="' + (h - 8) + '" text-anchor="middle">' + esc(ticks[i]) + "</text>";
      }
      return '<svg class="hits-svg" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="' + esc(aria) + '"><line class="axis" x1="' + padL + '" x2="' + (w - padR) + '" y1="' + (padT + innerH) + '" y2="' + (padT + innerH) + '" />' + bars + labels + "</svg>";
    }

    function dbWindow(activity) {
      if (state.db.range === "24h") {
        return {
          key: "hourly", from: 0, step: 3, unit: "hour",
          ticks: activity.hours.map(function (t) { return formatTick(t, "24h"); }),
          titles: activity.hours.map(function (t) { return new Date(t).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }); })
        };
      }
      var n = state.db.range === "7d" ? 7 : 30;
      var days = activity.days.slice(-n);
      return {
        key: "daily", from: activity.days.length - days.length, step: n > 7 ? 5 : 1, unit: "day",
        ticks: days.map(function (d) { return dayLabel(d, n > 7 ? "date" : "short"); }),
        titles: days.map(function (d) { return dayLabel(d, "full"); })
      };
    }

    function renderDbChips(activity) {
      var mount = document.getElementById("db-filters");
      if (!mount) return;
      var names = activity.databases.map(function (db) { return db.name; }).join("|");
      if (mount.getAttribute("data-names") === names) return;
      mount.setAttribute("data-names", names);
      var anyHidden = activity.databases.some(function (db) { return state.db.hidden[db.name]; });
      mount.innerHTML = '<button type="button" class="site-chip' + (anyHidden ? "" : " is-on") + '" data-db-filter="all">All</button> ' + activity.databases.map(function (db) {
        return '<button type="button" class="site-chip' + (state.db.hidden[db.name] ? "" : " is-on") + '" data-db="' + esc(db.name) + '" style="--site:' + db.color + '"><span class="chip-swatch"></span>' + esc(db.name) + "</button>";
      }).join(" ");
    }

    function renderDbTable(activity) {
      var body = document.getElementById("db-body");
      if (!body) return;
      if (!activity || !activity.databases.length) {
        body.innerHTML = '<tr><td colspan="5" class="muted">No databases.</td></tr>';
        return;
      }
      function total(values) { return values.reduce(function (a, v) { return a + v; }, 0); }
      var rows = activity.databases.map(function (db) {
        var queries = total(db.hourly.queries);
        return { db: db, queries: queries, writes: total(db.hourly.rowsWritten), rollbackPct: queries ? (total(db.hourly.rollbacks) / queries) * 100 : null };
      }).sort(function (a, b) { return b.queries - a.queries || a.db.name.localeCompare(b.db.name); });
      body.innerHTML = rows.map(function (r) {
        var dim = state.db.hidden[r.db.name] ? ' style="opacity:.4"' : "";
        var rollback = r.rollbackPct == null ? "—" : r.rollbackPct.toFixed(r.rollbackPct < 10 ? 1 : 0) + "%";
        return "<tr" + dim + '><td><span class="site-dot" style="background:' + r.db.color + '"></span><strong>' + esc(r.db.name) + "</strong></td><td>" + r.db.connections + '</td><td title="' + r.queries.toLocaleString("en-GB") + '">' + formatCompact(r.queries) + '</td><td title="' + r.writes.toLocaleString("en-GB") + '">' + formatCompact(r.writes) + "</td><td>" + rollback + "</td></tr>";
      }).join("");
    }

    function renderDb(snapshot) {
      var wrap = document.getElementById("db-chart");
      if (!wrap) return;
      var activity = snapshot.dbActivity;
      var foot = root.querySelector('[data-bind="db-foot"]');
      renderDbTable(activity);
      if (!activity || !activity.databases.length) {
        wrap.innerHTML = '<div class="chart-empty">' + (activity ? "No databases yet." : "Database activity is unavailable right now.") + "</div>";
        if (foot) foot.textContent = "";
        return;
      }
      renderDbChips(activity);
      var win = dbWindow(activity);
      var label = DB_METRIC_LABELS[state.db.metric];
      var series = activity.databases.filter(function (db) { return !state.db.hidden[db.name]; }).map(function (db) {
        return { name: db.name, color: db.color, values: db[win.key][state.db.metric].slice(win.from) };
      });
      wrap.innerHTML = stackedBarsSvg(series, win.ticks, win.titles, win.step, label, "Database " + label + " per " + win.unit);
      var sum = 0, peak = 0;
      for (var i = 0; i < win.ticks.length; i++) {
        var bar = 0;
        for (var s = 0; s < series.length; s++) bar += series[s].values[i] || 0;
        sum += bar;
        peak = Math.max(peak, bar);
      }
      if (foot) {
        var since = activity.trackingSince
          ? "tracking since " + new Date(activity.trackingSince).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
          : "first numbers arrive with the next sample (every " + activity.sampleMinutes + " min)";
        foot.textContent = formatCompact(sum) + " " + label + " · peak " + formatCompact(peak) + "/" + win.unit + " · " + since + (win.key === "daily" ? " · days in " + activity.timezone : "");
      }
    }

    function applySnapshot(snapshot) {
      state.snapshot = snapshot;
      var host = snapshot.host || {};
      setGauge("cpu", host.cpuPercent || 0, formatPct(host.cpuPercent), (host.cpuCount || 0) + " cores");
      setGauge("ram", host.memory ? host.memory.percent : 0, formatPct(host.memory && host.memory.percent), formatBytes(host.memory && host.memory.used) + " / " + formatBytes(host.memory && host.memory.total));
      var disks = (host.disks && host.disks.length) ? host.disks : (host.disk ? [host.disk] : []);
      function diskDetailText(disk) {
        var path = disk.path || "";
        if (path.length > 42) path = path.slice(0, 20) + "…" + path.slice(-16);
        return formatBytes(disk.used) + " of " + formatBytes(disk.total) + (path ? " · " + path : "");
      }
      var diskMount = root.querySelector(".monitor-disk-gauges");
      if (diskMount && diskMount.children.length !== disks.length) {
        diskMount.innerHTML = disks.map(function (disk, index) {
          var tone = pressureColor(disk.percent || 0);
          var label = disk.label || disk.path || "Disk";
          var detail = diskDetailText(disk);
          return '<article class="glass gauge-card" data-gauge="disk-' + index + '"><div class="gauge" style="--p:' + Number(disk.percent || 0).toFixed(1) + '; --tone:' + tone + '"><div class="gauge-ring" aria-hidden="true"></div><div class="gauge-center"><strong data-bind="disk-' + index + '-readout">' + formatPct(disk.percent) + '</strong><span>' + esc(label) + '</span></div></div><p class="gauge-detail" data-bind="disk-' + index + '-detail" title="' + esc(detail) + '">' + esc(detail) + '</p></article>';
        }).join("");
      }
      disks.forEach(function (disk, index) {
        setGauge("disk-" + index, disk.percent || 0, formatPct(disk.percent), diskDetailText(disk));
      });
      var loadEl = root.querySelector('[data-bind="load"]');
      if (loadEl) loadEl.innerHTML = (host.loadAvg && host.loadAvg[0] != null ? Number(host.loadAvg[0]).toFixed(2) : "—") + " <small>/ " + (host.cpuCount || 0) + "</small>";
      var swapEl = root.querySelector('[data-bind="swap"]');
      if (swapEl) swapEl.textContent = host.swap && host.swap.total ? formatPct(host.swap.percent) + " · " + formatBytes(host.swap.used) : "none";
      var upEl = root.querySelector('[data-bind="uptime"]');
      if (upEl) upEl.textContent = formatUptime(host.uptimeSec || 0);
      var loadBar = root.querySelector("[data-load-bar]");
      if (loadBar) {
        var loadPct = host.cpuCount ? Math.min(100, Math.max(0, ((host.loadAvg && host.loadAvg[0]) || 0) / host.cpuCount * 100)) : 0;
        loadBar.style.setProperty("--p", String(loadPct));
        loadBar.style.setProperty("--tone", pressureColor(loadPct));
      }
      var okHits = 0, hits4 = 0, hits5 = 0;
      (snapshot.sites || []).forEach(function (site) {
        okHits += site.traffic.status2xx || 0;
        hits4 += site.traffic.status4xx || 0;
        hits5 += site.traffic.status5xx || 0;
      });
      var mixTotal = okHits + hits4 + hits5;
      var errPct = mixTotal ? ((hits4 + hits5) / mixTotal) * 100 : 0;
      var mixWrap = root.querySelector("[data-mix-wrap]");
      if (mixWrap) mixWrap.style.setProperty("--ok", String(mixTotal ? (okHits / mixTotal) * 100 : 100));
      var errEl = root.querySelector('[data-bind="err-pct"]');
      if (errEl) errEl.textContent = formatPct(errPct);
      var okEl = root.querySelector('[data-bind="mix-ok"]');
      if (okEl) okEl.textContent = okHits.toLocaleString("en-GB");
      var e4 = root.querySelector('[data-bind="mix-4xx"]');
      if (e4) e4.textContent = String(hits4);
      var e5 = root.querySelector('[data-bind="mix-5xx"]');
      if (e5) e5.textContent = String(hits5);
      var timeEl = document.querySelector('[data-bind="generatedAt"]');
      if (timeEl) timeEl.textContent = new Date(snapshot.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      renderChart(snapshot);
      renderUsers(snapshot);
      renderTable(snapshot);
      renderDb(snapshot);
    }

    function paint(fn) {
      if (document.startViewTransition) document.startViewTransition(fn);
      else fn();
    }

    var filtersEl = document.getElementById("site-filters");
    if (filtersEl) filtersEl.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var btn = t.closest("button");
      if (!btn) return;
      if (btn.getAttribute("data-filter") === "all") {
        state.hidden = {};
        root.querySelectorAll(".site-chip[data-slug]").forEach(function (c) { c.classList.add("is-on"); });
        btn.classList.add("is-on");
      } else {
        var slug = btn.getAttribute("data-slug");
        if (!slug) return;
        state.hidden[slug] = !state.hidden[slug];
        btn.classList.toggle("is-on", !state.hidden[slug]);
        var anyHidden = Object.keys(state.hidden).some(function (k) { return state.hidden[k]; });
        var allBtn = root.querySelector('[data-filter="all"]');
        if (allBtn) allBtn.classList.toggle("is-on", !anyHidden);
      }
      paint(function () {
        renderChart(state.snapshot);
        renderUsers(state.snapshot);
        renderTable(state.snapshot);
      });
    });

    root.querySelectorAll("[data-range]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.range = btn.getAttribute("data-range");
        root.querySelectorAll("[data-range]").forEach(function (b) { b.classList.toggle("is-on", b === btn); });
        paint(function () { renderChart(state.snapshot); });
      });
    });
    root.querySelectorAll("[data-users]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.users = btn.getAttribute("data-users");
        root.querySelectorAll("[data-users]").forEach(function (b) { b.classList.toggle("is-on", b === btn); });
        paint(function () { renderUsers(state.snapshot); });
      });
    });

    var dbFiltersEl = document.getElementById("db-filters");
    if (dbFiltersEl) dbFiltersEl.addEventListener("click", function (ev) {
      var t = ev.target;
      var btn = t && t.closest ? t.closest("button") : null;
      if (!btn) return;
      if (btn.getAttribute("data-db-filter") === "all") {
        state.db.hidden = {};
      } else {
        var name = btn.getAttribute("data-db");
        if (!name) return;
        state.db.hidden[name] = !state.db.hidden[name];
      }
      dbFiltersEl.removeAttribute("data-names");
      paint(function () { renderDb(state.snapshot); });
    });
    root.querySelectorAll("[data-db-metric]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.db.metric = btn.getAttribute("data-db-metric");
        root.querySelectorAll("[data-db-metric]").forEach(function (b) { b.classList.toggle("is-on", b === btn); });
        paint(function () { renderDb(state.snapshot); });
      });
    });
    root.querySelectorAll("[data-db-range]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.db.range = btn.getAttribute("data-db-range");
        root.querySelectorAll("[data-db-range]").forEach(function (b) { b.classList.toggle("is-on", b === btn); });
        paint(function () { renderDb(state.snapshot); });
      });
    });
    renderDb(state.snapshot);

    var pauseBtn = document.getElementById("monitor-pause");
    var liveDot = document.querySelector("[data-live]");
    var liveLabel = document.querySelector("[data-live-label]");
    function setPaused(next) {
      state.paused = next;
      if (pauseBtn) pauseBtn.textContent = next ? "Resume" : "Pause";
      if (liveDot) liveDot.classList.toggle("is-paused", next);
      if (liveLabel) liveLabel.textContent = next ? "Paused" : "Live";
    }
    pauseBtn?.addEventListener("click", function () { setPaused(!state.paused); });

    async function tick() {
      if (state.paused || document.hidden) return;
      try {
        var res = await fetch("/admin/monitoring.json", { headers: { Accept: "application/json" } });
        if (!res.ok) return;
        applySnapshot(await res.json());
      } catch (e) {}
    }
    state.timer = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) tick();
    });
  })();`;
}
