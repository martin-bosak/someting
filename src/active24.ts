import { createHmac } from "node:crypto";
import { config } from "./config.js";
import { assertDomainAssignedTo } from "./dnsConfig.js";

// Active24 has two unrelated APIs. This client talks to rest.active24.cz, the
// one the "Identifier + Secret key" pair from the customer center belongs to:
// requests are signed with HMAC-SHA1 over "<METHOD> <path> <unix-seconds>" and
// sent as Basic <base64(id:signature)>. (api.active24.com is the other one; it
// wants a Bearer token and rejects these credentials with TOKEN_INVALID.)
//
// Zones are addressed by service id, not by name: /v1/user/self/service lists
// the account's domains, and DNS records hang off /v2/service/<id>/dns/record.
const DEFAULT_BASE = "https://rest.active24.cz";

const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

export type Active24Record = {
  id: number;
  type: string;
  /** Fully qualified, e.g. "iotiq.somesoft.net" — even though writes take a relative name. */
  name: string;
  content: string;
  ttl: number;
};

function compactDate(date: Date = new Date()): string {
  return `${date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "")}Z`;
}

async function active24Call(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
  if (!config.ACTIVE24_API_ID || !config.ACTIVE24_API_SECRET) {
    throw new Error("Active24 API credentials are not configured (set ACTIVE24_API_ID and ACTIVE24_API_SECRET).");
  }

  const base = (config.ACTIVE24_API_BASE ?? DEFAULT_BASE).replace(/\/$/, "");
  // The signature covers the path without its query string.
  const canonicalPath = path.split("?")[0];
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha1", config.ACTIVE24_API_SECRET)
    .update(`${method} ${canonicalPath} ${timestamp}`, "utf8")
    .digest("hex");
  const credentials = Buffer.from(`${config.ACTIVE24_API_ID}:${signature}`, "utf8").toString("base64");

  const headers: Record<string, string> = {
    Date: compactDate(),
    Authorization: `Basic ${credentials}`,
    Accept: "application/json",
  };

  let payload: string | undefined;
  if (body !== undefined) {
    payload = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }

  console.log(`[active24] -> ${method} ${path} body=${payload ?? ""}`);

  const res = await fetch(`${base}${path}`, { method, headers, body: payload });
  const raw = await res.text();
  console.log(`[active24] <- ${method} ${path} HTTP ${res.status} body=${raw.slice(0, 2000)}`);

  if (!res.ok) {
    let message: string = raw;
    try {
      const parsed = JSON.parse(raw) as { message?: string; error?: string; errors?: string[] };
      message = parsed.errors?.join(", ") ?? parsed.message ?? parsed.error ?? raw;
    } catch {
      // keep raw
    }
    const hint =
      res.status === 401
        ? " — check ACTIVE24_API_ID/ACTIVE24_API_SECRET (Identifier and Secret key in the Active24 customer center) and any IP restriction on them."
        : "";
    throw new Error(`Active24 ${method} ${path} HTTP ${res.status}: ${String(message).slice(0, 2000)}${hint}`);
  }

  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

// Service ids are stable for the life of a domain, so one lookup per zone per
// process is plenty.
const serviceIdCache = new Map<string, number>();

export async function getActive24ServiceId(domain: string): Promise<number> {
  const zone = domain.toLowerCase();
  const cached = serviceIdCache.get(zone);
  if (cached !== undefined) {
    return cached;
  }

  const response = (await active24Call("GET", "/v1/user/self/service")) as {
    items?: { id: number; serviceName?: string; name?: string }[];
  } | null;

  const items = response?.items ?? [];
  const match = items.find((item) => (item.serviceName ?? "").toLowerCase() === "domain" && item.name === zone);
  if (!match) {
    const known = items
      .filter((item) => (item.serviceName ?? "").toLowerCase() === "domain")
      .map((item) => item.name)
      .join(", ");
    throw new Error(`Domain ${zone} is not in this Active24 account. Domains found: ${known || "(none)"}.`);
  }

  serviceIdCache.set(zone, match.id);
  return match.id;
}

export async function listActive24Records(domain: string): Promise<Active24Record[]> {
  const serviceId = await getActive24ServiceId(domain);
  const response = (await active24Call("GET", `/v2/service/${serviceId}/dns/record?rowsPerPage=200`)) as {
    data?: Active24Record[];
  } | null;
  return response?.data ?? [];
}

export async function createActive24ARecord(opts: {
  domain: string;
  subdomain: string;
  ip?: string;
  ttl?: number;
}) {
  const domain = String(opts.domain || "").toLowerCase();
  await assertDomainAssignedTo(domain, "active24");

  const subdomain = String(opts.subdomain || "").trim().toLowerCase();
  if (!subdomain || !SUBDOMAIN_RE.test(subdomain) || subdomain.length > 63) {
    throw new Error("Subdomain must be a DNS label like 'app' or 'foo.bar'.");
  }

  const ip = (opts.ip ?? config.ACTIVE24_A_RECORD_IP ?? config.WEDOS_A_RECORD_IP ?? "").trim();
  if (!IPV4_RE.test(ip)) {
    throw new Error("Target IPv4 is required (set ACTIVE24_A_RECORD_IP or pass ip).");
  }

  const ttl = opts.ttl && Number.isFinite(opts.ttl) ? Math.max(300, Math.floor(opts.ttl)) : 1800;
  const hostname = `${subdomain}.${domain}`;
  const serviceId = await getActive24ServiceId(domain);

  // Applying the same hostname twice must not stack duplicate A records, so
  // reconcile against what the zone already has. Writes take the name relative
  // to the zone ("iotiq"); reads return it fully qualified.
  const existing = (await listActive24Records(domain)).find(
    (record) => record.type === "A" && record.name === hostname,
  );

  let action: "created" | "updated" | "unchanged";
  if (!existing) {
    await active24Call("POST", `/v2/service/${serviceId}/dns/record`, {
      type: "A",
      name: subdomain,
      content: ip,
      ttl,
    });
    action = "created";
  } else if (existing.content === ip && existing.ttl === ttl) {
    action = "unchanged";
  } else {
    await active24Call("PUT", `/v2/service/${serviceId}/dns/record/${existing.id}`, {
      type: "A",
      name: subdomain,
      content: ip,
      ttl,
    });
    action = "updated";
  }

  return {
    domain,
    subdomain,
    hostname,
    ip,
    ttl,
    action,
    recordId: existing?.id ?? null,
    provider: "active24" as const,
  };
}
