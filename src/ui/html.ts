/** Small HTML helpers shared by every admin screen. */

export function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function formatCount(value: number) {
  return new Intl.NumberFormat("en-US").format(Math.max(0, Math.floor(value)));
}

const serverTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

/**
 * A timestamp the page script rewrites in the viewer's time zone: "rel" as
 * "5 h ago", "abs" as "28 Dec, 10:34". Without the script it reads in UTC.
 */
export function timeTag(value: unknown, style: "abs" | "rel" = "abs") {
  if (!value) {
    return "";
  }
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    return escapeHtml(value);
  }
  return `<time datetime="${date.toISOString()}" data-t="${style}">${escapeHtml(serverTime.format(date))} UTC</time>`;
}

export type Tone = "good" | "warn" | "bad" | "neutral";

export function statusTone(status: unknown): Tone {
  const normalized = String(status ?? "").toLowerCase();
  if (["failed", "error", "down", "unhealthy"].some((value) => normalized.includes(value))) {
    return "bad";
  }
  if (["running", "queued", "created", "pending", "rolled_back"].some((value) => normalized.includes(value))) {
    return "warn";
  }
  if (["deployed", "succeeded", "success", "healthy"].some((value) => normalized.includes(value))) {
    return "good";
  }
  return "neutral";
}

export function status(label: string, tone: Tone, title = "") {
  return `<span class="st ${tone}"${title ? ` title="${escapeHtml(title)}"` : ""}>${escapeHtml(label)}</span>`;
}

// One authored set: 16px grid, 1.5px stroke, round joins.
const ICONS = {
  play: '<path d="M5 3.5v9l7.5-4.5z"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1"/>',
  deploy: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v2.6h-2.6"/>',
  more: '<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.4"/>',
  sites: '<rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6h11"/>',
  domains: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c3.4 3.4 3.4 7.6 0 11M8 2.5c-3.4 3.4-3.4 7.6 0 11"/>',
  activity: '<path d="M2 8.5h2.6L6.5 3.5l3 9 1.9-4H14"/>',
  databases: '<ellipse cx="8" cy="4.2" rx="5" ry="1.9"/><path d="M3 4.2v7.6c0 1 2.2 1.9 5 1.9s5-.9 5-1.9V4.2M3 8c0 1 2.2 1.9 5 1.9S13 9 13 8"/>',
  backups: '<path d="M2.5 6h11v6.5h-11zM3.5 3h9l1 3h-11zM6.5 8.7h3"/>',
  monitoring: '<path d="M2.5 13.5h11M4.5 11V8M8 11V3.5M11.5 11V6"/>',
  config: '<path d="M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6"/><circle cx="10" cy="5" r="1.5"/><circle cx="6" cy="11" r="1.5"/>',
  folder: '<path d="M2 4.5V12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8L6.5 3.5H3a1 1 0 0 0-1 1z"/>',
  file: '<path d="M4 2.5h5L12.5 6v7.5H4zM9 2.5V6h3.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName) {
  return `<svg class="ic" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** "rolled_back" as "Rolled back". */
export function sentence(value: unknown) {
  const text = String(value ?? "").replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A POST button. The page script submits it in place and reports the result. */
export function actionForm(opts: {
  action: string;
  label: string;
  className?: string;
  icon?: IconName;
  iconOnly?: boolean;
  title?: string;
  confirm?: string;
  busy?: string;
  done?: string;
  fields?: Record<string, string>;
  disabled?: boolean;
}) {
  const attrs = [
    opts.confirm ? `data-confirm="${escapeHtml(opts.confirm)}"` : "",
    opts.busy ? `data-busy="${escapeHtml(opts.busy)}"` : "",
    opts.done ? `data-done="${escapeHtml(opts.done)}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const fields = Object.entries(opts.fields ?? {})
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("");
  const label = opts.iconOnly ? "" : `<span>${escapeHtml(opts.label)}</span>`;
  return `<form method="post" action="${escapeHtml(opts.action)}" data-async ${attrs}>${fields}<button class="btn ${opts.className ?? ""}"${opts.iconOnly ? ` aria-label="${escapeHtml(opts.label)}"` : ""}${opts.title ?? opts.iconOnly ? ` title="${escapeHtml(opts.title ?? opts.label)}"` : ""}${opts.disabled ? " disabled" : ""}>${opts.icon ? icon(opts.icon) : ""}${label}</button></form>`;
}
