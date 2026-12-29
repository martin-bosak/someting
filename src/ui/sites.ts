import type { ActivityRow } from "../activityLog.js";
import { config } from "../config.js";
import type {
  BackupStatus,
  SiteOverviewRow,
  SiteRow,
  SiteState,
  WeeklyVisits,
} from "../platform.js";
import { renderActivityRows, renderDnsForm } from "./platform.js";
import { actionForm, escapeHtml, formatBytes, formatCount, icon, sentence, status, statusTone, timeTag, type Tone } from "./html.js";
import { renderAdminLayout } from "./layout.js";

const STATES: Record<SiteState, { label: string; tone: Tone; group: "running" | "stopped" | "problem" }> = {
  running: { label: "Running", tone: "good", group: "running" },
  deploying: { label: "Deploying", tone: "warn", group: "running" },
  stopped: { label: "Stopped", tone: "neutral", group: "stopped" },
  unhealthy: { label: "Unhealthy", tone: "bad", group: "problem" },
  restarting: { label: "Restarting", tone: "bad", group: "problem" },
  down: { label: "Down", tone: "bad", group: "problem" },
  new: { label: "Not deployed", tone: "neutral", group: "stopped" },
  unknown: { label: "Unknown", tone: "neutral", group: "problem" },
};

type DomainRow = { site_id: string; hostname: string; is_primary: boolean };

function stateLabel(site: SiteOverviewRow) {
  const info = STATES[site.state];
  const title =
    site.state === "stopped"
      ? "Stopped on purpose. Start it to bring it back."
      : site.state === "unknown"
        ? "Docker did not answer."
        : site.last_health_error ?? "";
  return status(info.label, info.tone, title);
}

function isUp(state: SiteState) {
  return state === "running" || state === "unhealthy" || state === "restarting" || state === "deploying";
}

function primaryDomain(domains: DomainRow[]) {
  return domains.find((domain) => domain.is_primary) ?? domains[0];
}

function repoLabel(url: string) {
  return url.replace(/^https:\/\/(www\.)?github\.com\//i, "").replace(/\.git$/, "");
}

function repoLink(url: string) {
  if (!url) {
    return `<span class="muted">none</span>`;
  }
  return /^https?:\/\//i.test(url)
    ? `<a href="${escapeHtml(url.replace(/\.git$/, ""))}" target="_blank" rel="noopener">${escapeHtml(repoLabel(url))}</a>`
    : escapeHtml(url);
}

function powerButton(site: SiteOverviewRow, domains: DomainRow[], full = false) {
  const base = `/admin/sites/${site.id}`;
  const address = primaryDomain(domains)?.hostname ?? site.slug;
  if (isUp(site.state)) {
    return actionForm({
      action: `${base}/stop`,
      label: "Stop",
      icon: "stop",
      className: full ? "danger" : "",
      confirm: `Stop ${site.slug}?\n\n${address} goes offline and stays off until you start it, also after a server reboot. Files, database and releases are kept.`,
      busy: `Stopping ${site.slug}…`,
      done: `${site.slug} is stopped.`,
      disabled: site.state === "deploying",
      title: site.state === "deploying" ? "Wait for the deploy to finish" : `Take ${site.slug} offline`,
    });
  }
  return actionForm({
    action: `${base}/start`,
    label: "Start",
    icon: "play",
    className: full ? "primary" : "",
    busy: `Starting ${site.slug} and checking its health…`,
    done: `${site.slug} was started.`,
    disabled: site.state === "new",
    title: site.state === "new" ? "Deploy it first" : `Bring ${site.slug} online`,
  });
}

function deployButton(site: SiteOverviewRow, iconOnly: boolean) {
  const starts = site.state === "stopped" ? " This also starts the site." : "";
  return actionForm({
    action: `/admin/sites/${site.id}/deploy`,
    label: site.state === "new" ? "Deploy" : "Redeploy",
    icon: "deploy",
    iconOnly,
    confirm: starts ? `Redeploy ${site.slug}?${starts}` : undefined,
    busy: `Deploying ${site.slug}. This can take several minutes; it continues if you leave the page.`,
    done: `${site.slug}: deploy finished.`,
    disabled: site.state === "deploying",
    title: `Pull ${site.branch}, build and go live.${starts}`,
  });
}

function siteMenu(site: SiteOverviewRow, withPages: boolean) {
  const base = `/admin/sites/${site.id}`;
  const id = `menu-${site.id}`;
  const pages = withPages
    ? `${SITE_TABS.map((tab) => `<a href="${base}/${tab.path}">${tab.label}</a>`).join("")}<hr>`
    : "";
  return `<button type="button" class="btn" popovertarget="${id}" aria-label="More actions for ${escapeHtml(site.slug)}" title="More actions">${icon("more")}</button>
    <div class="menu" id="${id}" popover data-site="${escapeHtml(site.slug)}">
      ${pages}
      ${
        isUp(site.state)
          ? actionForm({
              action: `${base}/restart`,
              label: "Restart",
              title: "Restart the process. Does not pick up environment changes.",
              busy: `Restarting ${site.slug}…`,
              done: `${site.slug} was restarted.`,
            })
          : ""
      }
      ${actionForm({
        action: `${base}/recreate`,
        label: "Recreate container",
        title: "New container from the same image. Picks up environment changes.",
        confirm: site.state === "stopped" ? `Recreate ${site.slug}? This also starts the site.` : undefined,
        busy: `Recreating ${site.slug}…`,
        done: `${site.slug} was recreated.`,
      })}
      ${actionForm({ action: `${base}/apply-route`, label: "Apply domain routes", done: `Routes for ${site.slug} applied.` })}
      ${actionForm({ action: `${base}/apply-path-route`, label: "Apply path route", done: `Path route for ${site.slug} applied.` })}
      <hr>
      <a href="/sites/${escapeHtml(site.slug)}/" target="_blank">Open /sites/${escapeHtml(site.slug)}/</a>
    </div>`;
}

export function renderVisitsChart(visits: WeeklyVisits | undefined) {
  const series = visits?.weeks ?? [];
  if (series.length === 0) {
    return "";
  }
  const max = Math.max(1, ...series.map((week) => week.count));
  const barWidth = 4;
  const gap = 1;
  const height = 16;
  const width = series.length * (barWidth + gap) - gap;
  const bars = series
    .map((week, index) => {
      const barHeight = week.count === 0 ? 1 : Math.round((week.count / max) * (height - 2)) + 2;
      const start = new Date(week.start).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      return `<rect x="${index * (barWidth + gap)}" y="${height - barHeight}" width="${barWidth}" height="${barHeight}"><title>${escapeHtml(`${formatCount(week.count)} hits, week of ${start}`)}</title></rect>`;
    })
    .join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Hits per week, last ${series.length} weeks">${bars}</svg>`;
}

export function renderVisitsCell(visits: WeeklyVisits) {
  return `<span class="visits" title="${escapeHtml(`${formatCount(visits.recentTotal)} hits in 10 weeks, ${formatCount(visits.allTime)} in the whole log`)}">${renderVisitsChart(visits)}<span>${formatCount(visits.recentTotal)}</span></span>`;
}

function lastDeployCell(site: SiteOverviewRow) {
  const deployment = site.last_deployment;
  if (!deployment) {
    return `<span class="muted">Never</span>`;
  }
  const tone = statusTone(deployment.status);
  const label = tone === "good" || deployment.status === "running" ? "" : status(sentence(deployment.status), tone);
  return `<a href="/admin/deployments/${escapeHtml(deployment.id)}/logs" title="Open the deploy log">${label ? `${label} ` : ""}${timeTag(deployment.started_at, "rel")}</a>${deployment.commit_sha ? ` <code class="muted">${escapeHtml(deployment.commit_sha.slice(0, 7))}</code>` : ""}`;
}

export function renderSitesPage(
  sites: SiteOverviewRow[],
  domains: DomainRow[],
  health: { disk: { percent: number; freeBytes: number } | null; backup: BackupStatus | null },
) {
  const count = (group: string) => sites.filter((site) => STATES[site.state].group === group).length;
  const diskHigh = health.disk !== null && health.disk.percent >= 85;
  const backupBad = health.backup === null || health.backup.stale;
  const meta = [
    health.disk
      ? `<a href="/admin/monitoring" class="${diskHigh ? "st bad" : "muted"}">Disk ${health.disk.percent}%, ${escapeHtml(formatBytes(health.disk.freeBytes))} free</a>`
      : "",
    `<a href="/admin/backups" class="${backupBad ? "st bad" : "muted"}">${
      health.backup?.latestPostgres ? `Backup ${timeTag(health.backup.latestPostgres.modifiedAt, "rel")}` : "No database backup"
    }</a>`,
  ]
    .filter(Boolean)
    .join("");

  const rows = sites
    .map((site) => {
      const own = domains.filter((domain) => domain.site_id === site.id);
      const primary = primaryDomain(own);
      const others = own.filter((domain) => domain !== primary).map((domain) => domain.hostname);
      const named = site.name && site.name.toLowerCase() !== site.slug.toLowerCase();
      return `<tr data-site="${escapeHtml(site.slug)}" data-state="${site.state}" data-group="${STATES[site.state].group}" data-text="${escapeHtml([site.slug, site.name, site.runtime, repoLabel(site.repo_url), ...own.map((domain) => domain.hostname)].join(" "))}">
        <td data-v="${escapeHtml(site.slug)}"><a class="strong" href="/admin/sites/${site.id}/detail">${escapeHtml(site.slug)}</a>${named ? ` <small class="c-lg">${escapeHtml(site.name)}</small>` : ""}</td>
        <td data-v="${STATES[site.state].group === "problem" ? 0 : STATES[site.state].group === "stopped" ? 1 : 2}">${stateLabel(site)}</td>
        <td class="c-sm">${primary ? `<a href="https://${escapeHtml(primary.hostname)}" target="_blank" rel="noopener">${escapeHtml(primary.hostname)}</a>${others.length ? ` <small title="${escapeHtml(others.join("\n"))}">+${others.length}</small>` : ""}` : `<span class="muted">None</span>`}</td>
        <td class="c-lg muted">${escapeHtml(site.runtime)}</td>
        <td class="num c-md" data-live="cpu"><span class="wait">…</span></td>
        <td class="num c-md" data-live="ram"><span class="wait">…</span></td>
        <td class="c-md" data-visits="${escapeHtml(site.slug)}"><span class="wait">…</span></td>
        <td class="c-md tight" data-v="${site.last_deployment ? site.last_deployment.started_at.getTime() : 0}">${lastDeployCell(site)}</td>
        <td class="tight"><div class="acts">${powerButton(site, own)}${deployButton(site, true)}${siteMenu(site, true)}</div></td>
      </tr>`;
    })
    .join("");

  const chip = (key: string, label: string, n: number) =>
    `<button type="button" data-show="${key}">${label} ${n}</button>`;
  const problems = count("problem");

  const content =
    sites.length === 0
      ? `<div class="empty">No sites yet. <a href="/admin/sites/new">Add the first one</a>.</div>`
      : `<div class="bar" data-filter-for="sites">
      <input class="search" type="search" placeholder="Filter by name, domain, repo" aria-label="Filter sites">
      <div class="chips">${chip("all", "All", sites.length)}${chip("running", "Running", count("running"))}${chip("stopped", "Stopped", count("stopped"))}${problems ? chip("problem", "Problems", problems) : ""}</div>
    </div>
    <div class="scroll"><table id="sites" data-keep-sort>
      <thead><tr>
        ${sortHead("Site", "text")}${sortHead("State", "text")}<th class="c-sm">Domain</th><th class="c-lg">Runtime</th>${sortHead("CPU", "num", "num c-md")}${sortHead("Memory", "num", "num c-md")}${sortHead("Hits, 10 weeks", "num", "c-md")}${sortHead("Last deploy", "num", "c-md")}<th></th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="empty" id="sites-none" hidden>No site matches this filter.</p>`;

  return renderAdminLayout("Sites", "/admin", content, {
    meta,
    actions: `<a class="btn primary" href="/admin/sites/new">Add site</a>`,
  });
}

export function sortHead(label: string, kind: "text" | "num", className = "") {
  return `<th data-sort="${kind}"${className ? ` class="${className}"` : ""}><button type="button">${escapeHtml(label)}</button></th>`;
}

// --- One site ---

const SITE_TABS = [
  { path: "detail", label: "Overview" },
  { path: "logs", label: "Logs" },
  { path: "env", label: "Environment" },
  { path: "storage", label: "Files" },
  { path: "exec", label: "Terminal" },
  { path: "deploy-auth", label: "Deploy auth" },
  { path: "edit", label: "Settings" },
] as const;

export type SiteTab = (typeof SITE_TABS)[number]["path"];

export type SiteContext = { site: SiteOverviewRow; domains: DomainRow[]; saved?: boolean };

function renderSitePage(context: SiteContext, tab: SiteTab, content: string) {
  const { site, domains } = context;
  const base = `/admin/sites/${site.id}`;
  const primary = primaryDomain(domains);
  const current = SITE_TABS.find((item) => item.path === tab)!;
  const header = `<header class="head" data-site="${escapeHtml(site.slug)}" data-state="${site.state}">
      <h1><a class="crumb" href="/admin">Sites</a> <span class="crumb">/</span> ${escapeHtml(site.slug)}</h1>
      <div class="head-meta">${stateLabel(site)}${
        primary
          ? `<a href="https://${escapeHtml(primary.hostname)}" target="_blank" rel="noopener">${escapeHtml(primary.hostname)}</a>`
          : `<a href="/sites/${escapeHtml(site.slug)}/" target="_blank">/sites/${escapeHtml(site.slug)}/</a>`
      }<span>CPU <span data-live="cpu">…</span></span><span>Memory <span data-live="ram">…</span></span></div>
      <div class="head-actions">${powerButton(site, domains, true)}${deployButton(site, false)}${siteMenu(site, false)}</div>
    </header>
    <nav class="tabs" aria-label="${escapeHtml(site.slug)}">${SITE_TABS.map((item) => `<a href="${base}/${item.path}"${item.path === tab ? ' class="active" aria-current="page"' : ""}>${item.label}</a>`).join("")}</nav>`;
  return renderAdminLayout(tab === "detail" ? site.slug : `${site.slug} ${current.label.toLowerCase()}`, `${base}/${tab}`, content, { header });
}

export function renderSiteDetailPage(
  context: SiteContext,
  visits: WeeklyVisits,
  deployments: any[],
  activity: ActivityRow[],
  releases: { activeRelease: string | null; releases: { id: string; active: boolean }[] },
) {
  const { site, domains } = context;
  const base = `/admin/sites/${site.id}`;
  const code = (value: string | null | undefined, fallback: string) =>
    value ? `<code>${escapeHtml(value)}</code>` : `<span class="muted">${fallback}</span>`;

  const facts = [
    ["Repository", `${repoLink(site.repo_url)}`],
    ["Branch", code(site.branch, "main")],
    ...(site.repo_subdir ? [["Subdirectory", code(`${site.repo_subdir}/`, "")]] : []),
    ["Runtime", escapeHtml(site.runtime)],
    ["Build", code(site.build_command, "none")],
    ["Start", code(site.start_command, "runtime default")],
    [
      "Health check",
      `<code>${escapeHtml(site.healthcheck_path ?? "/")}</code> ${status(sentence(site.last_health_status ?? "not checked"), statusTone(site.last_health_status))} <small>${timeTag(site.last_health_checked_at, "rel")}</small>${site.last_health_error ? `<br><small>${escapeHtml(site.last_health_error)}</small>` : ""}`,
    ],
    ["Hits, 10 weeks", renderVisitsCell(visits)],
  ]
    .map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`)
    .join("");

  const domainRows = domains
    .map(
      (domain) => `<tr><td><a href="https://${escapeHtml(domain.hostname)}" target="_blank" rel="noopener">${escapeHtml(domain.hostname)}</a>${domain.is_primary ? ` <small>primary</small>` : ""}</td>
      <td class="num">${renderDnsForm({ hostname: domain.hostname, slug: site.slug })}</td></tr>`,
    )
    .join("");

  const releaseRows = releases.releases
    .map(
      (release) => `<tr><td><code>${escapeHtml(release.id)}</code></td><td class="num">${
        release.active
          ? status("Live", "good")
          : `<div class="acts">${actionForm({
              action: `${base}/rollback`,
              label: "Roll back",
              fields: { release_id: release.id },
              confirm: `Roll back ${site.slug} to release ${release.id}?${site.state === "stopped" ? " This also starts the site." : ""}`,
              busy: `Rolling back ${site.slug}…`,
              done: `${site.slug} was rolled back.`,
            })}</div>`
      }</td></tr>`,
    )
    .join("");

  const webhook = Boolean(config.GITHUB_WEBHOOK_SECRET);

  const content = `<div class="cols">
    <div>
      <section class="sec">
        <div class="sec-head"><h2>Deployments</h2></div>
        ${renderDeploymentTable(deployments)}
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Activity</h2></div>
        ${activity.length ? `<div class="rows short">${renderActivityRows(activity, true)}</div>` : `<div class="empty">Nothing recorded for this site yet.</div>`}
      </section>
    </div>
    <div>
      <section class="sec">
        <div class="sec-head"><h2>Setup</h2><a href="${base}/edit">Edit</a></div>
        <dl class="facts">${facts}</dl>
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Domains</h2></div>
        ${domainRows ? `<table><tbody>${domainRows}</tbody></table>` : `<div class="empty">No domain yet. The site answers at /sites/${escapeHtml(site.slug)}/ once its path route is applied.</div>`}
        <details class="more"><summary>Add domain</summary>
          <form method="post" action="/admin/domains" class="inline">
            <input type="hidden" name="site_id" value="${escapeHtml(site.id)}">
            <input type="hidden" name="back" value="site">
            <label>Hostname <input name="hostname" placeholder="example.com" required></label>
            <label class="check"><input type="checkbox" name="is_primary" value="true"> Primary</label>
            <button class="btn">Add domain</button>
          </form>
        </details>
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Releases</h2><small>The live one and one to go back to</small></div>
        ${releaseRows ? `<table><tbody>${releaseRows}</tbody></table>` : `<div class="empty">No releases on the server yet.</div>`}
      </section>
      <section class="sec">
        <div class="sec-head"><h2>Deploy on push</h2>${status(webhook ? "Ready" : "No secret set", webhook ? "good" : "warn")}</div>
        <p class="hint">Pushes to <code>${escapeHtml(site.branch)}</code> deploy this site when the repository has the webhook described in <a href="/admin/config">Config</a>.${site.state === "stopped" ? " While it is stopped, pushes are ignored." : ""}</p>
      </section>
    </div>
  </div>`;
  return renderSitePage(context, "detail", content);
}

export function renderDeploymentTable(deployments: any[], withSite = false) {
  if (deployments.length === 0) {
    return `<div class="empty">No deployments yet.</div>`;
  }
  const rows = deployments
    .map((deployment) => {
      const seconds = deployment.finished_at
        ? Math.max(0, Math.round((new Date(deployment.finished_at).getTime() - new Date(deployment.started_at).getTime()) / 1000))
        : null;
      const took = seconds === null ? "" : seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
      return `<tr>
        <td class="tight">${timeTag(deployment.started_at)}</td>
        ${withSite ? `<td><a class="strong" href="/admin/sites/${escapeHtml(deployment.site_id)}/detail">${escapeHtml(deployment.slug)}</a></td>` : ""}
        <td>${status(sentence(deployment.status), statusTone(deployment.status))}</td>
        <td class="c-sm muted">${escapeHtml(sentence(deployment.trigger).replace("Github webhook", "GitHub push"))}</td>
        <td class="c-sm">${deployment.commit_sha ? `<code>${escapeHtml(String(deployment.commit_sha).slice(0, 7))}</code>` : ""}</td>
        <td class="c-lg muted">${deployment.release_id ? `<code>${escapeHtml(deployment.release_id)}</code>` : ""}</td>
        <td class="num c-sm">${took}</td>
        <td class="num"><a href="/admin/deployments/${escapeHtml(deployment.id)}/logs">Log</a></td>
      </tr>`;
    })
    .join("");
  return `<div class="scroll"><table><thead><tr><th>Started</th>${withSite ? "<th>Site</th>" : ""}<th>Result</th><th class="c-sm">Trigger</th><th class="c-sm">Commit</th><th class="c-lg">Release</th><th class="num c-sm">Took</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function renderSiteLogsPage(context: SiteContext, logs: string) {
  return renderSitePage(
    context,
    "logs",
    `<div class="bar"><span class="muted">Last 500 lines from the container</span><button type="button" class="btn" data-refresh="site-logs">Refresh</button></div>
    <pre class="out fill" id="site-logs" data-tail tabindex="0" aria-label="Container log">${escapeHtml(logs || "The container has not written anything yet.")}</pre>`,
  );
}

function runtimeOptions(selected: string) {
  return ["html", "static", "node", "python", "php"]
    .map((runtime) => `<option${runtime === selected ? " selected" : ""}>${runtime}</option>`)
    .join("");
}

function siteFields(site: SiteRow | null) {
  const value = (text: string | null | undefined) => escapeHtml(text ?? "");
  return `
      ${site ? "" : `<label>Slug <input name="slug" placeholder="my-site" pattern="[a-z0-9][a-z0-9-]*[a-z0-9]" minlength="3" maxlength="64" required title="Lowercase letters, numbers, hyphens"><span class="hint">Names the folder and container. It cannot change later.</span></label>`}
      <label>Name <input name="name" placeholder="My Site" value="${value(site?.name)}" required></label>
      <label>Runtime <select name="runtime" required>${runtimeOptions(site?.runtime ?? "html")}</select>${site ? `<span class="hint">Redeploy after changing it.</span>` : ""}</label>
      <label class="wide">Repository URL <input name="repo_url" placeholder="https://github.com/user/repo.git or upload://my-site" value="${value(site?.repo_url)}" required></label>
      <label>Branch <input name="branch" placeholder="main" value="${value(site?.branch ?? "main")}" required></label>
      <label>Subdirectory <input name="repo_subdir" placeholder="Empty for the repository root" value="${value(site?.repo_subdir)}"><span class="hint">For monorepos: only this folder is built.</span></label>
      <label>Build command <input name="build_command" placeholder="npm run build" value="${value(site?.build_command)}"></label>
      <label>Start command <input name="start_command" placeholder="npm start" value="${value(site?.start_command)}"></label>
      <label>Health check path <input name="healthcheck_path" value="${value(site?.healthcheck_path ?? "/")}" placeholder="/"></label>`;
}

export function renderNewSitePage() {
  return renderAdminLayout(
    "Add site",
    "/admin/sites/new",
    `<form method="post" action="/admin/sites" class="fields">
      ${siteFields(null)}
      <div class="wide inline"><button class="btn primary">Create site</button><a class="btn" href="/admin">Cancel</a></div>
    </form>`,
    { header: `<header class="head"><h1><a class="crumb" href="/admin">Sites</a> <span class="crumb">/</span> Add site</h1></header>` },
  );
}

export function renderSiteSettingsPage(context: SiteContext) {
  const { site } = context;
  const base = `/admin/sites/${site.id}`;
  return renderSitePage(
    context,
    "edit",
    `${context.saved ? `<p class="note good">Saved. Redeploy the site to use the new settings.</p>` : ""}
    <form method="post" action="${base}/update" class="fields">
      ${siteFields(site)}
      <div class="wide"><button class="btn primary">Save settings</button></div>
    </form>
    <section class="danger-zone">
      <h2>Delete site</h2>
      <p class="hint">Removes the container, its route, the site folder with all files in <code>/data</code>, and its record here. This cannot be undone. To only take it offline, use Stop.</p>
      <form method="post" action="${base}/delete" data-confirm="${escapeHtml(`Permanently delete ${site.slug}?\n\nThis destroys its container, stored files and record.`)}" style="margin-top:8px"><button class="btn danger">Delete ${escapeHtml(site.slug)}</button></form>
    </section>`,
  );
}

export function renderEnvEditor(context: SiteContext, contents: string) {
  const { site } = context;
  const recreate = actionForm({
    action: `/admin/sites/${site.id}/recreate`,
    label: "Recreate now",
    confirm: site.state === "stopped" ? `Recreate ${site.slug}? This also starts the site.` : undefined,
    busy: `Recreating ${site.slug}…`,
    done: `${site.slug} now runs with the saved environment.`,
  });
  return renderSitePage(
    context,
    "env",
    `${context.saved ? `<div class="note good row-note"><span>Saved. The running container still has the old values until it is recreated.</span>${recreate}</div>` : ""}
    <form method="post" action="/admin/sites/${site.id}/env" class="stack">
      <label>Environment file, one NAME=value per line
        <textarea class="fill" name="contents" spellcheck="false" autocomplete="off">${escapeHtml(contents)}</textarea>
      </label>
      <button class="btn primary">Save environment</button>
    </form>`,
  );
}

export function renderStoragePage(
  context: SiteContext,
  subPath: string,
  entries: { name: string; type: string; size: number }[],
  openFile: { path: string; contents: string } | null,
) {
  const { site } = context;
  const base = `/admin/sites/${site.id}/storage`;
  const segments = subPath.split("/").filter(Boolean);
  const crumbs = [
    `<a href="${base}">/data</a>`,
    ...segments.map(
      (segment, index) =>
        `<a href="${base}?path=${encodeURIComponent(segments.slice(0, index + 1).join("/"))}">${escapeHtml(segment)}</a>`,
    ),
  ].join(" / ");

  const rows = [...entries]
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1))
    .map((entry) => {
      const path = subPath ? `${subPath}/${entry.name}` : entry.name;
      const directory = entry.type === "directory";
      const href = directory
        ? `${base}?path=${encodeURIComponent(path)}`
        : `${base}?path=${encodeURIComponent(subPath)}&file=${encodeURIComponent(path)}`;
      return `<tr><td><a class="st-file" href="${escapeHtml(href)}">${icon(directory ? "folder" : "file")}${escapeHtml(entry.name)}${directory ? "/" : ""}</a></td>
        <td class="num">${directory ? "" : escapeHtml(formatBytes(entry.size))}</td>
        <td class="tight"><form method="post" action="${base}/delete" data-confirm="${escapeHtml(directory ? `Delete ${entry.name}/ and everything in it?` : `Delete ${entry.name}?`)}"><input type="hidden" name="dir" value="${escapeHtml(subPath)}"><input type="hidden" name="path" value="${escapeHtml(path)}"><button class="btn ghost">Delete</button></form></td></tr>`;
    })
    .join("");

  return renderSitePage(
    context,
    "storage",
    `<style>.st-file { align-items: center; display: inline-flex; gap: 7px; } .st-file .ic { color: var(--muted); }</style>
    <div class="cols" style="grid-template-columns:minmax(260px,1fr) minmax(0,1.4fr)">
      <section class="sec">
        <div class="sec-head"><h2>${crumbs}</h2><small>Kept across deploys</small></div>
        ${rows ? `<table><tbody>${rows}</tbody></table>` : `<div class="empty">This folder is empty.</div>`}
      </section>
      <section class="sec">
        <div class="sec-head"><h2>${openFile ? "Edit file" : "Write a file"}</h2>${openFile ? `<a href="${escapeHtml(`${base}${subPath ? `?path=${encodeURIComponent(subPath)}` : ""}`)}">New file</a>` : ""}</div>
        <form method="post" action="${base}/write" class="stack">
          <input type="hidden" name="dir" value="${escapeHtml(subPath)}">
          <label>Path in /data <input name="path" value="${escapeHtml(openFile ? openFile.path : subPath ? `${subPath}/` : "")}" placeholder="uploads/example.txt" required></label>
          <label>Contents <textarea name="contents" spellcheck="false" style="height:calc(100vh - 330px);min-height:200px">${escapeHtml(openFile?.contents ?? "")}</textarea></label>
          <span class="hint">Text files up to 1 MB. Missing folders are created; an existing file is overwritten.</span>
          <button class="btn primary">Save file</button>
        </form>
      </section>
    </div>`,
  );
}

export function renderExecPage(
  context: SiteContext,
  result: { command: string; exitCode: number | null; output: string } | null,
) {
  const { site } = context;
  return renderSitePage(
    context,
    "exec",
    `<form method="post" action="/admin/sites/${site.id}/exec" class="inline" style="margin-bottom:10px">
      <label style="flex:1 1 320px">Command <input class="mono" name="command" placeholder="ls -la" autofocus autocomplete="off" spellcheck="false" value="${escapeHtml(result?.command ?? "")}" required></label>
      <button class="btn primary">Run</button>
    </form>
    ${
      result
        ? `<div class="bar">${status(`Exit code ${result.exitCode ?? "unknown"}`, result.exitCode === 0 ? "good" : "bad")}</div><pre class="out" style="max-height:calc(100vh - 230px)" tabindex="0">${escapeHtml(result.output || "(no output)")}</pre>`
        : `<p class="hint">Runs once inside the site's container with a 60 second limit. It cannot answer prompts.</p>`
    }`,
  );
}

export function renderDeployAuthEditor(
  context: SiteContext,
  auth: { mode: string; username?: string; hasSecret: boolean; globalTokenConfigured: boolean; token?: string; privateKey?: string },
) {
  const { site } = context;
  const action = `/admin/sites/${site.id}/deploy-auth`;
  const isGitHubHttps = /^https:\/\/github\.com\//i.test(site.repo_url);
  const labels: Record<string, string> = {
    global: "Global GitHub token",
    "https-token": "Its own access token",
    "ssh-key": "Its own SSH key",
    none: "No credentials",
  };
  const globalNote = !auth.globalTokenConfigured
    ? `No global token is saved yet. Add it in <a href="/admin/config">Config</a>.`
    : !isGitHubHttps
      ? "It is only sent to https://github.com repositories, so it does not apply to this site."
      : auth.mode === "global"
        ? `In use for this site. Manage it in <a href="/admin/config">Config</a>.`
        : "Switching removes the credentials saved for this site.";

  return renderSitePage(
    context,
    "deploy-auth",
    `${context.saved ? `<p class="note good">Saved. The next deploy uses it.</p>` : ""}
    <dl class="facts" style="max-width:860px;margin-bottom:18px"><dt>Deploys use</dt><dd class="strong">${escapeHtml(labels[auth.mode] ?? auth.mode)}</dd><dt>Repository</dt><dd>${repoLink(site.repo_url)}</dd></dl>
    <section class="sec">
      <h2>Global GitHub token</h2>
      <p class="hint">${globalNote}</p>
      ${auth.mode === "global" ? "" : `<form method="post" action="${action}" style="margin-top:6px"><input type="hidden" name="mode" value="global"><button class="btn primary">Use global token</button></form>`}
    </section>
    <div class="fields" style="gap:18px 24px">
      <section>
        <h2>Own access token</h2>
        <form method="post" action="${action}" class="stack">
          <input type="hidden" name="mode" value="https-token">
          <label>Username <input name="username" value="${escapeHtml(auth.username ?? "x-access-token")}" required></label>
          <label>Token <span class="secret"><input id="site-token" name="token" type="password" autocomplete="off" value="${escapeHtml(auth.mode === "https-token" ? auth.token ?? "" : "")}" required><button class="btn" type="button" data-reveal="site-token">Show</button></span></label>
          <button class="btn">Save token</button>
        </form>
      </section>
      <section>
        <h2>Own SSH key</h2>
        <form method="post" action="${action}" class="stack">
          <input type="hidden" name="mode" value="ssh-key">
          <label>Private key <span class="secret"><textarea id="site-key" class="masked" name="private_key" rows="5" spellcheck="false" autocomplete="off" placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" required>${escapeHtml(auth.mode === "ssh-key" ? auth.privateKey ?? "" : "")}</textarea><button class="btn" type="button" data-reveal="site-key" style="align-self:start">Show</button></span></label>
          <button class="btn">Save SSH key</button>
        </form>
      </section>
    </div>
    ${
      auth.mode === "none"
        ? ""
        : `<section class="danger-zone"><h2>No credentials</h2><p class="hint">Removes what is saved for this site and stops using the global token too. For public repositories and uploaded sites.</p><form method="post" action="${action}" data-confirm="${escapeHtml(`Remove deploy credentials for ${site.slug}? Private repositories can no longer be deployed.`)}" style="margin-top:8px"><input type="hidden" name="mode" value="none"><button class="btn danger">Clear credentials</button></form></section>`
    }`,
  );
}
