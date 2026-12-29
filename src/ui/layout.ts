import { renderFaviconTags } from "../favicon.js";
import { escapeHtml, icon, type IconName } from "./html.js";
import { PAGE_SCRIPT } from "./script.js";
import { ADMIN_STYLES, MONITORING_STYLES } from "./styles.js";

const NAV: Array<{ href: string; label: string; icon: IconName; match: RegExp }> = [
  { href: "/admin", label: "Sites", icon: "sites", match: /^\/admin(\/sites.*)?$/ },
  { href: "/admin/domains", label: "Domains", icon: "domains", match: /^\/admin\/domains/ },
  { href: "/admin/logs", label: "Activity", icon: "activity", match: /^\/admin\/(logs|deployments)/ },
  { href: "/admin/databases", label: "Databases", icon: "databases", match: /^\/admin\/databases/ },
  { href: "/admin/backups", label: "Backups", icon: "backups", match: /^\/admin\/backups/ },
  { href: "/admin/monitoring", label: "Monitoring", icon: "monitoring", match: /^\/admin\/monitoring/ },
  { href: "/admin/config", label: "Config", icon: "config", match: /^\/admin\/config/ },
];

export type LayoutOptions = {
  /** Shown next to the title. */
  meta?: string;
  /** Buttons at the right end of the title row. */
  actions?: string;
  /** Replaces the whole title row. */
  header?: string;
  bodyClass?: string;
  extraHead?: string;
};

function document(title: string, bodyClass: string, extraHead: string, body: string) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
${renderFaviconTags()}
  <title>${escapeHtml(title)} - Someting</title>
  ${extraHead}
  <style>${ADMIN_STYLES}</style>
</head>
<body${bodyClass ? ` class="${escapeHtml(bodyClass)}"` : ""}>
${body}
</body>
</html>`;
}

export function renderAdminLayout(title: string, currentPath: string, content: string, options: LayoutOptions = {}) {
  const links = NAV.map((item) => {
    const active = item.match.test(currentPath);
    return `<a href="${item.href}"${active ? ' class="active" aria-current="page"' : ""}>${icon(item.icon)}<span>${item.label}</span></a>`;
  }).join("");

  const header =
    options.header ??
    `<header class="head"><h1>${escapeHtml(title)}</h1>${options.meta ? `<div class="head-meta">${options.meta}</div>` : ""}${options.actions ? `<div class="head-actions">${options.actions}</div>` : ""}</header>`;

  return document(
    title,
    options.bodyClass ?? "",
    options.extraHead ?? "",
    `<nav class="side" aria-label="Main">
    <a href="/admin" class="brand"><img src="/favicon.svg" alt="" width="20" height="20">Someting</a>
    <div class="side-links">${links}</div>
    <form method="post" action="/logout"><button class="btn ghost">Log out</button></form>
  </nav>
  <main>
    ${header}
    ${content}
  </main>
  <div id="toast" role="status" aria-live="polite" hidden></div>
  <script>${PAGE_SCRIPT}</script>`,
  );
}

/** The monitoring page brings its own markup and styles; these bring it in line. */
export function renderMonitoringLayout(page: { title: string; content: string; extraHead: string; bodyClass: string }) {
  return renderAdminLayout(page.title, "/admin/monitoring", `<style>${MONITORING_STYLES}</style>${page.content}`, {
    header: "",
    bodyClass: page.bodyClass,
    extraHead: page.extraHead,
  });
}

export function renderLogin(next: string, error = "") {
  return document(
    "Log in",
    "login",
    "",
    `<main>
    <h1><img src="/favicon.svg" alt="" width="24" height="24">Someting</h1>
    ${error ? `<p class="note bad" role="alert">${escapeHtml(error)}</p>` : ""}
    <form method="post" action="/login" class="stack">
      <input type="hidden" name="next" value="${escapeHtml(next)}">
      <label>Username <input name="username" autocomplete="username" required autofocus></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
      <label class="check"><input type="checkbox" name="remember" value="true"> Remember me on this device for 30 days</label>
      <button class="btn primary">Log in</button>
    </form>
  </main>`,
  );
}
