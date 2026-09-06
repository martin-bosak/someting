import { createActive24ARecord } from "./active24.js";
import { recordActivity } from "./activityLog.js";
import { pool } from "./db.js";
import { listDnsDomains, providerMeta, type DnsProvider } from "./dnsConfig.js";
import { recordDnsAttempt } from "./dnsLog.js";
import { createWedosARecord } from "./wapi.js";

// One place where "apply DNS for this hostname" is implemented: split the
// hostname against the configured zones, pick the registrar that zone is
// assigned to, create the A record, and write both logs. The admin UI buttons,
// the per-provider endpoints, and the MCP tool all funnel through here so an
// A-record created by an agent is logged exactly like one clicked in the UI.

export type DnsTarget = {
  hostname: string;
  domain: string;
  subdomain: string;
  provider: DnsProvider;
};

export type DnsApplyResult = DnsTarget & {
  ip: string;
  ttl: number;
  /** Active24 reconciles against the existing zone; WAPI always adds a row. */
  action: "created" | "updated" | "unchanged";
};

export type DnsApplyOptions = {
  ip?: string;
  ttl?: number;
  /** Recorded in the activity detail so the event shows on the site's detail page. */
  siteSlug?: string;
};

function normalizeHostname(raw: string): string {
  return String(raw || "").trim().toLowerCase().replace(/\.$/, "");
}

// Longest-suffix match against the zones on the Config page: for
// `iotiq.somesoft.net` that is `somesoft.net`, leaving `iotiq` as the record.
export async function resolveDnsTarget(hostnameRaw: string): Promise<DnsTarget> {
  const hostname = normalizeHostname(hostnameRaw);
  if (!hostname) {
    throw new Error("Hostname is required.");
  }

  const zones = (await listDnsDomains())
    .filter((row) => hostname === row.domain || hostname.endsWith(`.${row.domain}`))
    .sort((a, b) => b.domain.length - a.domain.length);

  const zone = zones[0];
  if (!zone) {
    throw new Error(
      `No configured DNS zone matches ${hostname}. Assign its base domain to a registrar on the Config page first.`,
    );
  }
  if (hostname === zone.domain) {
    throw new Error(
      `${hostname} is the zone apex. Only sub-domain A records are automated — create the apex record at the registrar.`,
    );
  }

  return {
    hostname,
    domain: zone.domain,
    subdomain: hostname.slice(0, hostname.length - zone.domain.length - 1),
    provider: zone.provider,
  };
}

// Create the record through a pinned provider. Failures are logged and rethrown
// — the caller decides whether that is a 400 or a tool error.
export async function applyDnsRecord(
  opts: { domain: string; subdomain: string; provider: DnsProvider } & DnsApplyOptions,
): Promise<DnsApplyResult> {
  const started = Date.now();
  const domain = String(opts.domain || "").toLowerCase();
  const subdomain = String(opts.subdomain || "").trim().toLowerCase();
  const meta = providerMeta(opts.provider);
  const action = `Create A record (${meta.logLabel})`;
  const siteNote = opts.siteSlug ? ` · site=${opts.siteSlug}` : "";

  try {
    const created =
      opts.provider === "wedos"
        ? { ...(await createWedosARecord({ domain, subdomain, ip: opts.ip, ttl: opts.ttl })), action: "created" as const }
        : await createActive24ARecord({ domain, subdomain, ip: opts.ip, ttl: opts.ttl });

    recordDnsAttempt({
      at: new Date().toISOString(),
      provider: opts.provider,
      domain: created.domain,
      subdomain: created.subdomain,
      hostname: created.hostname,
      ip: created.ip,
      ttl: created.ttl,
      ok: true,
      durationMs: Date.now() - started,
    });
    await recordActivity({
      category: "dns",
      action,
      target: created.hostname,
      status: "ok",
      detail: `${created.action} ${created.hostname} → ${created.ip} (TTL ${created.ttl})${siteNote}`,
      durationMs: Date.now() - started,
    });

    return {
      hostname: created.hostname,
      domain: created.domain,
      subdomain: created.subdomain,
      provider: opts.provider,
      ip: created.ip,
      ttl: created.ttl,
      action: created.action,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hostname = subdomain && domain ? `${subdomain}.${domain}` : domain || subdomain;

    recordDnsAttempt({
      at: new Date().toISOString(),
      provider: opts.provider,
      domain,
      subdomain,
      hostname,
      ip: opts.ip,
      ok: false,
      error: message,
      durationMs: Date.now() - started,
    });
    await recordActivity({
      category: "dns",
      action,
      target: hostname,
      status: "error",
      detail: `${message}${siteNote}`,
      durationMs: Date.now() - started,
    });

    throw err;
  }
}

export async function applyDnsForHostname(hostname: string, opts: DnsApplyOptions = {}): Promise<DnsApplyResult> {
  const target = await resolveDnsTarget(hostname);
  return applyDnsRecord({ ...target, ...opts });
}

export type DnsApplyForSiteResult = {
  slug: string;
  applied: DnsApplyResult[];
  failed: { hostname: string; error: string }[];
};

// Apply DNS for every hostname attached to a site, mirroring apply_route's
// "all domains of the site" scope. One bad hostname does not stop the rest.
export async function applyDnsForSiteSlug(slug: string, opts: DnsApplyOptions = {}): Promise<DnsApplyForSiteResult> {
  const domains = await pool.query<{ hostname: string }>(
    `select d.hostname from domains d
     join sites s on s.id = d.site_id
     where s.slug = $1
     order by d.is_primary desc, d.hostname`,
    [slug],
  );

  if (domains.rowCount === 0) {
    throw new Error(`Site ${slug} has no domains. Add one before applying DNS.`);
  }

  const applied: DnsApplyResult[] = [];
  const failed: { hostname: string; error: string }[] = [];

  for (const row of domains.rows) {
    try {
      applied.push(await applyDnsForHostname(row.hostname, { ...opts, siteSlug: slug }));
    } catch (err) {
      failed.push({ hostname: row.hostname, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { slug, applied, failed };
}
