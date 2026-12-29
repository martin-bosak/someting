import type { ActivityRow } from "../activityLog.js";
import { config } from "../config.js";
import { DNS_PROVIDERS, type DnsDomainRow } from "../dnsConfig.js";
import type { DnsAttempt } from "../dnsLog.js";
import type { GlobalGithubTokenStatus } from "../githubToken.js";
import type { BackupStatus, DatabaseClusterStat, DatabaseOverview, DeploymentSummary, TablePreview } from "../platform.js";
import { escapeHtml, formatBytes, formatCount, sentence, status, statusTone, timeTag } from "./html.js";
import { renderAdminLayout } from "./layout.js";
import { renderDeploymentTable, sortHead } from "./sites.js";

// --- Domains ---

/** "Apply DNS" for a hostname already attached to a site; the server finds the zone. */
export function renderDnsForm(opts: { hostname: string; slug: string }) {
  return `<form class="dns" method="post" action="/admin/dns/apply" style="justify-content:flex-end">
    <input type="hidden" name="hostname" value="${escapeHtml(opts.hostname)}"><input type="hidden" name="slug" value="${escapeHtml(opts.slug)}">
    <span class="dns-status" aria-live="polite"></span><button class="btn" title="Create or update its A record">Apply DNS</button>
    <details hidden><summary>Error detail</summary><pre class="out"></pre></details>
  </form>`;
}

function providerLabel(id: string) {
  return DNS_PROVIDERS.find((provider) => provider.id === id)?.label ?? id;
}

export function renderDomainsPage(
  sites: { id: string; slug: string }[],
  domains: any[],
  zones: DnsDomainRow[],
  mailNotes: any[],
  attempts: DnsAttempt[],
  error = "",
) {
  const zoneOf = (hostname: string) =>
    zones
      .filter((zone) => hostname === zone.domain || hostname.endsWith(`.${zone.domain}`))
      .sort((a, b) => b.domain.length - a.domain.length)[0];

  const rows = domains
    .map((domain) => {
      const zone = zoneOf(domain.hostname);
      return `<tr>
        <td><a class="strong" href="https://${escapeHtml(domain.hostname)}" target="_blank" rel="noopener">${escapeHtml(domain.hostname)}</a>${domain.is_primary ? ` <small>primary</small>` : ""}</td>
        <td><a href="/admin/sites/${escapeHtml(domain.site_id)}/detail">${escapeHtml(domain.slug)}</a></td>
        <td class="c-sm muted">${zone ? escapeHtml(providerLabel(zone.provider)) : "Managed elsewhere"}</td>
        <td>${zone ? renderDnsForm({ hostname: domain.hostname, slug: domain.slug }) : ""}</td>
      </tr>`;
    })
    .join("");

  const zoneOptions = zones
    .map((zone) => {
      const provider = DNS_PROVIDERS.find((item) => item.id === zone.provider);
      return `<option value="${escapeHtml(zone.domain)}" data-endpoint="${escapeHtml(provider?.endpoint ?? "")}">.${escapeHtml(zone.domain)}</option>`;
    })
    .join("");

  const zoneRows = zones
    .map(
      (zone) => `<tr><td>${escapeHtml(zone.domain)}</td><td class="muted">${escapeHtml(providerLabel(zone.provider))}</td>
        <td class="tight"><form method="post" action="/admin/config/dns-domains/${escapeHtml(zone.id)}/delete" data-confirm="${escapeHtml(`Remove ${zone.domain} from ${providerLabel(zone.provider)}? Existing DNS records are not touched.`)}"><button class="btn ghost">Remove</button></form></td></tr>`,
    )
    .join("");

  const mailRows = mailNotes
    .map(
      (note) => `<tr><td>${escapeHtml(note.domain)}</td><td class="muted">${escapeHtml(note.mode)}${note.provider ? `, ${escapeHtml(note.provider)}` : ""}</td></tr>${note.notes ? `<tr><td colspan="2" class="muted">${escapeHtml(note.notes)}</td></tr>` : ""}`,
    )
    .join("");

  const attemptRows = attempts
    .map((attempt) => {
      const line = `<span>${timeTag(attempt.at)}</span>${status(attempt.ok ? "OK" : "Failed", attempt.ok ? "good" : "bad")}<strong>${escapeHtml(attempt.hostname || "(no hostname)")}</strong><span class="muted r-detail">${escapeHtml(attempt.provider)}, ${escapeHtml(attempt.ip ?? "no IP")}, ${attempt.durationMs} ms</span>`;
      return attempt.error
        ? `<details class="row"><summary>${line}</summary><pre class="out">${escapeHtml(attempt.error)}</pre></details>`
        : `<div class="row"><div class="line">${line}</div></div>`;
    })
    .join("");

  const content = `${error ? `<p class="note bad" role="alert">${escapeHtml(error)}</p>` : ""}
  <div class="cols">
    <div>
      <section class="sec">
        <div class="bar" data-filter-for="domains"><input class="search" type="search" placeholder="Filter domains" aria-label="Filter domains"></div>
        ${rows ? `<div class="scroll"><table id="domains"><thead><tr><th>Hostname</th><th>Site</th><th class="c-sm">DNS at</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><p class="empty" id="domains-none" hidden>No domain matches this filter.</p>` : `<div class="empty" id="domains">No domains yet. Add the first one on the right.</div>`}
      </section>
      <section class="sec">
        <div class="sec-head"><h2>DNS attempts since the last restart</h2><button type="button" class="btn" data-refresh="dns-log">Refresh</button></div>
        <div id="dns-log">${attemptRows ? `<div class="rows short">${attemptRows}</div>` : `<div class="empty">None yet. Older ones are in <a href="/admin/logs?category=dns">Activity</a>.</div>`}</div>
      </section>
    </div>
    <div>
      <section class="sec">
        <div class="sec-head"><h2>Add domain to a site</h2></div>
        <form method="post" action="/admin/domains" class="inline">
          <label>Hostname <input name="hostname" placeholder="example.com" required></label>
          <label>Site <select name="site_id">${sites.map((site) => `<option value="${escapeHtml(site.id)}">${escapeHtml(site.slug)}</option>`).join("")}</select></label>
          <label class="check"><input type="checkbox" name="is_primary" value="true"> Primary</label>
          <button class="btn primary">Add domain</button>
        </form>
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Create A record</h2></div>
        ${
          zoneOptions
            ? `<form class="dns" method="post" action="${escapeHtml(DNS_PROVIDERS[0].endpoint)}">
          <div class="inline" style="flex:1 1 100%"><label>Subdomain <input name="subdomain" placeholder="app" pattern="[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*" required></label>
          <label>Zone <select name="domain">${zoneOptions}</select></label>
          <button class="btn">Create</button></div>
          <span class="dns-status" aria-live="polite"></span>
          <details hidden><summary>Error detail</summary><pre class="out"></pre></details>
        </form>`
            : `<div class="empty">Add a DNS zone below first.</div>`
        }
      </section>
      <section class="sec">
        <div class="sec-head"><h2>DNS zones</h2><small>Where records can be created</small></div>
        ${zoneRows ? `<table><tbody>${zoneRows}</tbody></table>` : ""}
        <details class="more"><summary>Add zone</summary>
          <form method="post" action="/admin/config/dns-domains" class="inline">
            <label>Domain <input name="domain" placeholder="example.com" required></label>
            <label>Provider <select name="provider" required>${DNS_PROVIDERS.map((provider) => `<option value="${escapeHtml(provider.id)}">${escapeHtml(provider.label)}</option>`).join("")}</select></label>
            <button class="btn">Add zone</button>
          </form>
        </details>
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Mail notes</h2><small>How each domain handles mail</small></div>
        ${mailRows ? `<table><tbody>${mailRows}</tbody></table>` : ""}
        <details class="more"><summary>Add note</summary>
          <form method="post" action="/admin/mail-notes" class="stack">
            <div class="inline"><label>Domain <input name="domain" placeholder="example.com" required></label>
            <label>Mode <select name="mode"><option>external</option><option>forwarding</option><option>smtp-relay</option><option>self-hosted</option></select></label>
            <label>Provider <input name="provider" placeholder="Migadu, Postmark"></label></div>
            <label>Notes <textarea name="notes" rows="2"></textarea></label>
            <button class="btn">Save note</button>
          </form>
        </details>
      </section>
    </div>
  </div>`;
  return renderAdminLayout("Domains", "/admin/domains", content, { meta: `<span>${domains.length} on ${new Set(domains.map((domain) => domain.site_id)).size} sites</span>` });
}

// --- Activity and deployments ---

export const ACTIVITY_CATEGORIES = ["dns", "route", "domain", "deploy", "site", "database", "mail", "system"] as const;

const CATEGORY_LABELS: Record<string, string> = {
  dns: "DNS",
  route: "Routing",
  domain: "Domains",
  deploy: "Deploys",
  site: "Sites",
  database: "Databases",
  mail: "Mail",
  system: "System",
};

const ACTIVITY_STATUS: Record<string, { label: string; tone: "good" | "bad" | "neutral" }> = {
  ok: { label: "OK", tone: "good" },
  error: { label: "Error", tone: "bad" },
  info: { label: "Info", tone: "neutral" },
};

export function renderActivityRows(entries: ActivityRow[], short = false) {
  return entries
    .map((entry) => {
      const state = ACTIVITY_STATUS[entry.status] ?? { label: entry.status, tone: "neutral" as const };
      const preview = (entry.detail ?? "").split("\n")[0].slice(0, 200);
      const line = `<span>${timeTag(entry.at)}</span>${short ? "" : `<span class="muted r-cat">${escapeHtml(CATEGORY_LABELS[entry.category] ?? entry.category)}</span>`}${status(state.label, state.tone)}<strong>${escapeHtml(entry.action)}</strong>${short ? "" : `<span class="r-target">${escapeHtml(entry.target ?? "")}</span>`}<span class="muted r-detail">${escapeHtml(preview)}${entry.duration_ms != null ? ` ${entry.duration_ms} ms` : ""}</span>`;
      const expandable = entry.detail && (entry.detail.includes("\n") || entry.detail.length > 60);
      return expandable
        ? `<details class="row"><summary>${line}</summary><pre class="out">${escapeHtml(entry.detail)}</pre></details>`
        : `<div class="row"><div class="line">${line}</div></div>`;
    })
    .join("");
}

function activityTabs(active: "activity" | "deployments") {
  const tab = (key: string, href: string, label: string) =>
    `<a href="${href}"${key === active ? ' class="active" aria-current="page"' : ""}>${label}</a>`;
  return `<nav class="tabs" aria-label="Activity">${tab("activity", "/admin/logs", "Everything")}${tab("deployments", "/admin/deployments", "Deployments")}</nav>`;
}

function filterChips(items: Array<{ href: string; label: string; active: boolean }>) {
  return `<div class="chips">${items.map((item) => `<a href="${item.href}"${item.active ? ' class="active" aria-current="true"' : ""}>${item.label}</a>`).join("")}</div>`;
}

export function renderActivityPage(entries: ActivityRow[], active?: string) {
  const chips = filterChips([
    { href: "/admin/logs", label: "All", active: !active },
    ...ACTIVITY_CATEGORIES.map((category) => ({
      href: `/admin/logs?category=${category}`,
      label: CATEGORY_LABELS[category],
      active: active === category,
    })),
  ]);
  const content = `${activityTabs("activity")}
    <div class="bar">${chips}<button type="button" class="btn" data-refresh="activity" style="margin-left:auto">Refresh</button></div>
    <div id="activity">${entries.length ? `<div class="rows">${renderActivityRows(entries)}</div>` : `<div class="empty">Nothing recorded${active ? ` under ${escapeHtml(CATEGORY_LABELS[active] ?? active)}` : ""} yet. Deploys, DNS changes, routes and site actions appear here as they happen.</div>`}</div>`;
  return renderAdminLayout("Activity", "/admin/logs", content);
}

export function renderDeploymentsPage(deployments: DeploymentSummary[], failedOnly: boolean) {
  const content = `${activityTabs("deployments")}
    <div class="bar">${filterChips([
      { href: "/admin/deployments", label: "All", active: !failedOnly },
      { href: "/admin/deployments?show=failed", label: "Failed and rolled back", active: failedOnly },
    ])}<button type="button" class="btn" data-refresh="deployments" style="margin-left:auto">Refresh</button></div>
    <div id="deployments">${deployments.length === 0 && failedOnly ? `<div class="empty">No failed deployments.</div>` : renderDeploymentTable(deployments, true)}</div>`;
  return renderAdminLayout("Activity", "/admin/deployments", content);
}

export function renderDeploymentLog(deployment: {
  id: string;
  site_id: string;
  slug: string;
  status: string;
  output: string;
  started_at: Date;
  finished_at: Date | null;
  commit_sha?: string | null;
  release_id?: string | null;
  trigger?: string | null;
}) {
  const header = `<header class="head">
      <h1><a class="crumb" href="/admin/deployments">Deployments</a> <span class="crumb">/</span> ${escapeHtml(deployment.slug)} #${escapeHtml(deployment.id)}</h1>
      <div class="head-meta">${status(sentence(deployment.status), statusTone(deployment.status))}<span>Started ${timeTag(deployment.started_at)}</span>${deployment.finished_at ? `<span>Finished ${timeTag(deployment.finished_at)}</span>` : ""}${deployment.commit_sha ? `<span>Commit <code>${escapeHtml(deployment.commit_sha.slice(0, 7))}</code></span>` : ""}${deployment.release_id ? `<span>Release <code>${escapeHtml(deployment.release_id)}</code></span>` : ""}</div>
      <div class="head-actions"><a class="btn" href="/admin/sites/${escapeHtml(deployment.site_id)}/detail">Open site</a></div>
    </header>`;
  return renderAdminLayout(
    `${deployment.slug} deploy ${deployment.id}`,
    "/admin/deployments",
    `<pre class="out" style="max-height:calc(100vh - 76px)" data-tail tabindex="0" aria-label="Deploy log">${escapeHtml(deployment.output || (deployment.finished_at ? "No output was captured." : "Still running. The output is saved when the deploy finishes."))}</pre>`,
    { header },
  );
}

// --- Databases ---

export function renderDatabasesPage(databases: DatabaseClusterStat[]) {
  const total = databases.reduce((sum, database) => sum + database.sizeBytes, 0);
  const rows = [...databases]
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .map(
      (database) => `<tr>
        <td data-v="${escapeHtml(database.name)}"><a class="strong" href="/admin/databases/${encodeURIComponent(database.name)}">${escapeHtml(database.name)}</a></td>
        <td class="c-sm muted">${escapeHtml(database.owner)}</td>
        <td class="num" data-v="${database.sizeBytes}">${escapeHtml(formatBytes(database.sizeBytes))}</td>
        <td class="num" data-v="${database.tableCount}">${formatCount(database.tableCount)}</td>
        <td class="num" data-v="${database.approxRows}">${formatCount(database.approxRows)}</td>
      </tr>`,
    )
    .join("");
  const content = rows
    ? `<div class="scroll" style="max-width:860px"><table data-keep-sort><thead><tr>${sortHead("Database", "text")}<th class="c-sm">Owner</th>${sortHead("Size", "num", "num")}${sortHead("Tables", "num", "num")}${sortHead("Rows, about", "num", "num")}</tr></thead><tbody>${rows}</tbody></table></div>`
    : `<div class="empty">No databases yet. Create one with the provision_database tool.</div>`;
  return renderAdminLayout("Databases", "/admin/databases", content, {
    meta: `<span>${databases.length} databases, ${escapeHtml(formatBytes(total))}</span><span>Read-only</span>`,
  });
}

export function renderDatabaseDetailPage(overview: DatabaseOverview) {
  const base = `/admin/databases/${encodeURIComponent(overview.name)}`;
  const rows = overview.tables
    .map(
      (table) => `<tr>
        <td data-v="${escapeHtml(table.name)}"><a href="${base}/tables/${encodeURIComponent(table.schema)}/${encodeURIComponent(table.name)}"><code>${escapeHtml(table.name)}</code></a></td>
        <td class="muted"><code>${escapeHtml(table.schema)}</code></td>
        <td class="c-sm muted">${escapeHtml(table.kind)}</td>
        <td class="num" data-v="${table.sizeBytes}">${escapeHtml(formatBytes(table.sizeBytes))}</td>
        <td class="num" data-v="${table.approxRows}">${formatCount(table.approxRows)}</td>
      </tr>`,
    )
    .join("");
  const content = rows
    ? `<div class="bar" data-filter-for="tables"><input class="search" type="search" placeholder="Filter tables" aria-label="Filter tables"></div>
      <div class="scroll" style="max-width:960px"><table id="tables" data-keep-sort><thead><tr>${sortHead("Table", "text")}<th>Schema</th><th class="c-sm">Kind</th>${sortHead("Size", "num", "num")}${sortHead("Rows, about", "num", "num")}</tr></thead><tbody>${rows}</tbody></table></div>
      <p class="empty" id="tables-none" hidden>No table matches this filter.</p>`
    : `<div class="empty">This database has no tables or views.</div>`;
  return renderAdminLayout(overview.name, base, content, {
    header: `<header class="head"><h1><a class="crumb" href="/admin/databases">Databases</a> <span class="crumb">/</span> ${escapeHtml(overview.name)}</h1><div class="head-meta"><span>${escapeHtml(formatBytes(overview.sizeBytes))}</span><span>${formatCount(overview.tableCount)} tables</span><span>about ${formatCount(overview.approxRows)} rows</span><span>Owner ${escapeHtml(overview.owner)}</span></div></header>`,
  });
}

export function renderTablePreviewPage(preview: TablePreview) {
  const database = `/admin/databases/${encodeURIComponent(preview.database)}`;
  const body = preview.rows
    .map(
      (row) =>
        `<tr>${preview.columns
          .map((column) => {
            const value = row[column];
            return value === null
              ? `<td class="muted">null</td>`
              : `<td title="${escapeHtml(value)}"><div class="cell">${escapeHtml(value)}</div></td>`;
          })
          .join("")}</tr>`,
    )
    .join("");
  const content = `<style>.cell { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }</style>
    ${body ? `<div class="scroll"><table><thead><tr>${preview.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>` : `<div class="empty">This table has no rows.</div>`}`;
  return renderAdminLayout(`${preview.schema}.${preview.table}`, database, content, {
    header: `<header class="head"><h1><a class="crumb" href="/admin/databases">Databases</a> <span class="crumb">/</span> <a class="crumb" href="${database}">${escapeHtml(preview.database)}</a> <span class="crumb">/</span> ${escapeHtml(preview.schema)}.${escapeHtml(preview.table)}</h1><div class="head-meta"><span>First ${preview.limit} rows at most, read-only, long values shortened</span></div></header>`,
  });
}

// --- Backups ---

export function renderBackupsPage(backup: BackupStatus) {
  const rows = backup.files
    .map(
      (file) => `<tr><td><code>${escapeHtml(file.name)}</code></td><td class="num">${escapeHtml(formatBytes(file.size))}</td><td class="num">${timeTag(file.modifiedAt)}</td></tr>`,
    )
    .join("");
  const total = backup.files.reduce((sum, file) => sum + file.size, 0);
  const content = `<p class="note warn">These copies are on the same server as the sites. Keep a recent one elsewhere too.</p>
  <div class="cols">
    <section class="sec">
      ${rows ? `<div class="bar" data-filter-for="backups"><input class="search" type="search" placeholder="Filter by database or date" aria-label="Filter backups"></div><div class="scroll"><table id="backups"><thead><tr><th>File</th><th class="num">Size</th><th class="num">Made</th></tr></thead><tbody>${rows}</tbody></table></div><p class="empty" id="backups-none" hidden>No file matches this filter.</p>` : `<div class="empty">No backup files in <code>${escapeHtml(backup.backupDir)}</code>.</div>`}
    </section>
    <div>
      <section class="sec"><div class="sec-head"><h2>Last backup run</h2></div><pre class="out" style="max-height:360px" data-tail tabindex="0" aria-label="Backup log">${escapeHtml(backup.backupLogTail || "No log yet.")}</pre></section>
      <section class="sec"><div class="sec-head"><h2>Restoring</h2></div>
        <ol class="steps">
          <li>Database: open an SSH tunnel and load the newest <code>postgres-*.sql.gz</code> with <code>psql</code> or <code>pg_restore</code>.</li>
          <li>Site files: unpack the site's <code>shared/</code> archive into <code>/srv/hosting/sites/&lt;slug&gt;/</code>.</li>
          <li>Code and routes: unpack <code>sites-code.tar.gz</code> and <code>caddy.tar.gz</code> from a local <code>_BACKUP</code> folder, then reload Caddy.</li>
        </ol>
        <p class="hint" style="margin-top:6px">Exact commands are in <code>docs/backup.md</code>.</p>
      </section>
    </div>
  </div>`;
  return renderAdminLayout("Backups", "/admin/backups", content, {
    meta: `${status(backup.stale ? "Stale or missing" : "Up to date", backup.stale ? "bad" : "good")}${backup.latestPostgres ? `<span>Newest ${timeTag(backup.latestPostgres.modifiedAt, "rel")}</span>` : ""}<span>${backup.files.length} files, ${escapeHtml(formatBytes(total))}</span><span><code>${escapeHtml(backup.backupDir)}</code></span>`,
  });
}

// --- Config ---

export function renderConfigPage(token: GlobalGithubTokenStatus, error = "") {
  const host = config.MANAGEMENT_HOST === "localhost" ? "your-admin-host" : config.MANAGEMENT_HOST;
  const secret = Boolean(config.GITHUB_WEBHOOK_SECRET);
  const content = `<div style="max-width:860px">
    <section class="sec">
      <div class="sec-head"><h2>Global GitHub token</h2>${token.configured ? status(`Saved ${token.savedAt.toISOString().slice(0, 10)}, ends in ${token.hint}`, "good") : status("Not set", "warn")}</div>
      <p class="hint">Deploys every <code>https://github.com</code> site that has no credentials of its own. It needs read access to the contents of those repositories.</p>
      ${error ? `<p class="note bad" role="alert" style="margin-top:8px">${escapeHtml(error)}</p>` : ""}
      <form method="post" action="/admin/config/github-token" class="inline" style="margin-top:8px">
        <label>${token.configured ? "New token" : "Token"} <input name="token" type="password" autocomplete="off" spellcheck="false" required></label>
        <button class="btn primary">${token.configured ? "Replace token" : "Save token"}</button>
      </form>
      ${token.configured ? `<form method="post" action="/admin/config/github-token/delete" data-confirm="Remove the global GitHub token? Sites that rely on it can no longer deploy from private repositories." style="margin-top:8px"><button class="btn danger">Remove token</button></form>` : ""}
    </section>
    <section class="sec">
      <div class="sec-head"><h2>Deploy on push</h2>${status(secret ? "Secret set" : "No secret set", secret ? "good" : "warn")}</div>
      <p class="hint">Add this webhook to a GitHub repository to deploy its sites on every push. Stopped sites are skipped.</p>
      <dl class="facts" style="margin-top:8px">
        <dt>Payload URL</dt><dd><code>${escapeHtml(`https://${host}/webhooks/github`)}</code></dd>
        <dt>Content type</dt><dd><code>application/json</code></dd>
        <dt>Secret</dt><dd>The value of <code>GITHUB_WEBHOOK_SECRET</code> on the server</dd>
        <dt>Events</dt><dd>Just the push event</dd>
      </dl>
    </section>
    <p class="hint">DNS zones moved to <a href="/admin/domains">Domains</a>.</p>
  </div>`;
  return renderAdminLayout("Config", "/admin/config", content);
}
