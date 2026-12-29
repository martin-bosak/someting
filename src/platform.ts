import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, readlink, rm, stat, statfs, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import pg from "pg";
import { recordActivity, listActivity } from "./activityLog.js";
import { sendAlert } from "./alerts.js";
import { config } from "./config.js";
import { pool } from "./db.js";
import { readGlobalGithubToken } from "./githubToken.js";
import { runCommand } from "./shell.js";
import {
  deployAuthSchema,
  domainInputSchema,
  mailNoteSchema,
  siteInputSchema,
  siteMetadataUpdateSchema,
} from "./validators.js";

export type SiteRow = {
  id: string;
  slug: string;
  name: string;
  runtime: string;
  repo_url: string;
  branch: string;
  repo_subdir: string;
  build_command: string | null;
  start_command: string | null;
  healthcheck_path: string | null;
  status: string;
  last_health_status: string | null;
  last_health_checked_at: Date | null;
  last_health_error: string | null;
  /** When an operator stopped the site on purpose; null while it should run. */
  stopped_at: Date | null;
};

export type SiteState = "running" | "deploying" | "stopped" | "unhealthy" | "restarting" | "down" | "new" | "unknown";

export type LastDeployment = {
  id: string;
  status: string;
  started_at: Date;
  commit_sha: string | null;
  trigger: string | null;
};

export type SiteOverviewRow = SiteRow & { state: SiteState; last_deployment: LastDeployment | null };

export type DeploymentSummary = {
  id: string;
  site_id: string;
  slug: string;
  status: string;
  started_at: Date;
  finished_at: Date | null;
  commit_sha: string | null;
  release_id: string | null;
  trigger: string | null;
  health_status: string | null;
};

export type DeployTrigger = "manual" | "github_webhook" | "rollback";

export type DeployOptions = {
  trigger?: DeployTrigger;
  expectedCommitSha?: string;
};

export type SiteRelease = {
  id: string;
  active: boolean;
};

export type BackupFileInfo = {
  name: string;
  size: number;
  modifiedAt: Date;
};

export type BackupStatus = {
  backupDir: string;
  files: BackupFileInfo[];
  latestPostgres: BackupFileInfo | null;
  backupLogTail: string;
  stale: boolean;
};

export type SiteRuntimeStat = {
  slug: string;
  running: boolean;
  cpuPercent: string | null;
  memoryUsage: string | null;
  memoryPercent: string | null;
};

export type HealthCheckResult =
  | { ok: true; status: number }
  | { ok: false; status?: number; error: string };

export type DatabaseInfo = {
  name: string;
  sizeBytes: number;
  owner: string;
};

export type DatabaseTableInfo = {
  schema: string;
  name: string;
  kind: string;
  sizeBytes: number;
  approxRows: number;
};

export type DatabaseOverview = {
  name: string;
  sizeBytes: number;
  owner: string;
  schemas: string[];
  tables: DatabaseTableInfo[];
  tableCount: number;
  approxRows: number;
};

export type TablePreview = {
  database: string;
  schema: string;
  table: string;
  columns: string[];
  rows: Array<Record<string, string | null>>;
  limit: number;
};

export type DatabaseClusterStat = {
  name: string;
  sizeBytes: number;
  owner: string;
  tableCount: number;
  approxRows: number;
};

export type ObservabilitySummary = {
  sites: SiteRow[];
  unhealthySites: SiteRow[];
  recentFailedDeployments: Array<{
    id: string;
    slug: string;
    status: string;
    started_at: Date;
    health_status: string | null;
  }>;
  recentErrors: Awaited<ReturnType<typeof listActivity>>;
  backup: BackupStatus;
  runtimeStats: SiteRuntimeStat[];
  visitTotals: Record<string, number>;
  databaseStats: DatabaseClusterStat[];
};

const PG_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export const SYSTEM_DATABASES = new Set(["postgres", "template0", "template1"]);
const PREVIEW_CELL_MAX = 200;

export async function listPlatformState() {
  const [sites, domains, deployments, mailNotes] = await Promise.all([
    pool.query<SiteRow>("select * from sites order by created_at desc"),
    pool.query("select d.*, s.slug from domains d join sites s on s.id = d.site_id order by d.hostname"),
    pool.query("select d.*, s.slug from deployments d join sites s on s.id = d.site_id order by d.started_at desc limit 20"),
    pool.query("select * from mail_notes order by created_at desc"),
  ]);

  return {
    sites: sites.rows,
    domains: domains.rows,
    deployments: deployments.rows,
    mailNotes: mailNotes.rows,
  };
}

/** Recent deployments without their (large) build output. */
export async function listRecentDeployments(options: { limit?: number; failedOnly?: boolean } = {}) {
  const result = await pool.query<DeploymentSummary>(
    `select d.id, d.site_id, s.slug, d.status, d.started_at, d.finished_at, d.commit_sha, d.release_id, d.trigger, d.health_status
     from deployments d
     join sites s on s.id = d.site_id
     ${options.failedOnly ? "where d.status in ('failed', 'rollback_unhealthy', 'rolled_back')" : ""}
     order by d.started_at desc
     limit $1`,
    [options.limit ?? 150],
  );
  return result.rows;
}

/** State of every site container by slug, or null when Docker cannot be asked. */
async function listContainerStates(): Promise<Map<string, string> | null> {
  const result = await runCommand(
    "docker",
    ["ps", "-a", "--filter", "name=^/?site-", "--format", "{{.Names}}|{{.State}}"],
    20_000,
  );
  if (result.code !== 0) {
    return null;
  }
  const states = new Map<string, string>();
  for (const line of result.output.split("\n")) {
    const [name, state] = line.trim().split("|");
    if (name?.startsWith("site-") && state) {
      states.set(name.slice("site-".length), state);
    }
  }
  return states;
}

function resolveSiteState(site: SiteRow, containers: Map<string, string> | null, deploying: boolean): SiteState {
  if (deploying) {
    return "deploying";
  }
  if (!containers) {
    return "unknown";
  }
  const container = containers.get(site.slug);
  if (container === "running") {
    return site.last_health_status === "unhealthy" ? "unhealthy" : "running";
  }
  if (site.stopped_at) {
    return "stopped";
  }
  if (container === "restarting") {
    return "restarting";
  }
  return container === undefined && site.status === "created" ? "new" : "down";
}

/** Every site with its live state and latest deployment, by slug. */
export async function listSiteOverview(onlySlug?: string): Promise<SiteOverviewRow[]> {
  const [sites, containers] = await Promise.all([
    pool.query<SiteRow & { last_deployment: (Omit<LastDeployment, "started_at"> & { started_at: string }) | null; deploying: boolean }>(
      `select s.*,
              (select json_build_object('id', d.id::text, 'status', d.status, 'started_at', d.started_at, 'commit_sha', d.commit_sha, 'trigger', d.trigger)
               from deployments d where d.site_id = s.id order by d.started_at desc limit 1) as last_deployment,
              exists (select 1 from deployments d
                      where d.site_id = s.id and d.status = 'running'
                        and d.started_at > now() - make_interval(secs => $1)) as deploying
       from sites s
       where $2::text is null or s.slug = $2
       order by s.slug`,
      [DEPLOY_TIMEOUT_MS / 1000 + 300, onlySlug ?? null],
    ),
    listContainerStates(),
  ]);
  return sites.rows.map(({ deploying, last_deployment, ...site }) => ({
    ...site,
    state: resolveSiteState(site, containers, deploying),
    last_deployment: last_deployment ? { ...last_deployment, started_at: new Date(last_deployment.started_at) } : null,
  }));
}

export async function createSite(body: unknown) {
  const input = siteInputSchema.parse(body);
  const provision = await runCommand("bash", [
    config.CREATE_SITE_SCRIPT,
    input.slug,
    input.runtime,
    input.repo_url,
    input.branch,
    input.build_command ?? "",
    input.start_command ?? "",
  ]);

  if (provision.code !== 0) {
    throw new Error(provision.output || "Site provisioning failed");
  }

  const result = await pool.query<SiteRow>(
    `insert into sites (slug, name, runtime, repo_url, branch, repo_subdir, build_command, start_command, healthcheck_path)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning *`,
    [
      input.slug,
      input.name,
      input.runtime,
      input.repo_url,
      input.branch,
      input.repo_subdir,
      input.build_command,
      input.start_command,
      input.healthcheck_path,
    ],
  );

  const site = result.rows[0];
  await syncSiteEnv(site);

  await recordActivity({
    category: "site",
    action: "Create site",
    target: input.slug,
    detail: `runtime=${input.runtime} repo=${input.repo_url} branch=${input.branch}${input.repo_subdir ? ` subdir=${input.repo_subdir}` : ""}`,
  });

  return site;
}

export async function updateSiteMetadata(siteId: number, body: unknown) {
  const site = await getSiteById(siteId);
  const input = siteMetadataUpdateSchema.parse(body);
  await pool.query(
    `update sites
     set name = $1, repo_url = $2, branch = $3, repo_subdir = $4,
         build_command = $5, start_command = $6, healthcheck_path = $7,
         updated_at = now()
     where id = $8`,
    [
      input.name,
      input.repo_url,
      input.branch,
      input.repo_subdir,
      input.build_command ?? null,
      input.start_command ?? null,
      input.healthcheck_path,
      site.id,
    ],
  );

  if (input.runtime && input.runtime !== site.runtime) {
    await changeSiteRuntime(site.slug, input.runtime);
  }

  const result = await pool.query<SiteRow>("select * from sites where id = $1", [site.id]);
  await syncSiteEnv(result.rows[0]);

  await recordActivity({
    category: "site",
    action: "Update site metadata",
    target: site.slug,
    detail: `name=${input.name} repo=${input.repo_url} branch=${input.branch}${input.repo_subdir ? ` subdir=${input.repo_subdir}` : ""}`,
  });

  return result.rows[0];
}

// Swap a site's runtime template (Dockerfile + compose.yaml) and update the
// DB row. The next deploy_site / recreate_site rebuilds the container against
// the new template — this call alone does not restart anything.
const RUNTIME_VALUES = new Set(["php", "node", "python", "static", "html"]);

const DEPLOY_TIMEOUT_MS = 30 * 60 * 1000;

export async function changeSiteRuntime(slug: string, runtime: string) {
  if (!RUNTIME_VALUES.has(runtime)) {
    throw new Error(`Unknown runtime: ${runtime}`);
  }
  const site = await getSiteBySlug(slug);
  if (site.runtime === runtime) {
    return { site, runtime, changed: false };
  }

  const templateDir = join(config.HOSTING_ROOT, "templates", runtime);
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);

  const dockerfile = await readFile(join(templateDir, "Dockerfile"), "utf8").catch(() => {
    throw new Error(`Template not found for runtime "${runtime}".`);
  });
  const composeFile = await readFile(join(templateDir, "compose.yaml"), "utf8").catch(() => {
    throw new Error(`Template compose file not found for runtime "${runtime}".`);
  });

  await mkdir(siteDir, { recursive: true });
  await writeFile(join(siteDir, "Dockerfile"), dockerfile, { mode: 0o644 });
  await writeFile(join(siteDir, "compose.yaml"), composeFile, { mode: 0o644 });

  await pool.query("update sites set runtime = $1, updated_at = now() where id = $2", [
    runtime,
    site.id,
  ]);

  const updated = await getSiteBySlug(slug);
  await syncSiteEnv(updated);

  return {
    site: updated,
    runtime,
    changed: true,
    next_steps: "Run deploy_site or recreate_site to rebuild the container with the new runtime.",
  };
}

// Tear a site fully down: stop+remove its compose project, drop its Caddy
// route files, reload Caddy, delete the on-disk site directory, and delete
// the DB row (cascades domains + deployments). Idempotent enough to recover
// from a partially-deleted site.
export async function deleteSiteBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);
  const steps: { step: string; ok: boolean; output: string }[] = [];

  const composeFile = join(siteDir, "compose.yaml");
  const composeExists = await stat(composeFile).then(() => true).catch(() => false);
  if (composeExists) {
    const down = await runCommand(
      "docker",
      [
        "compose",
        "--env-file",
        join(siteDir, "site.env"),
        "-p",
        `site-${slug}`,
        "down",
        "--remove-orphans",
        "-v",
      ],
      5 * 60 * 1000,
      { cwd: siteDir },
    );
    steps.push({ step: "docker compose down", ok: down.code === 0, output: down.output });
  } else {
    const rm = await runCommand("docker", ["rm", "-f", `site-${slug}`], 60_000);
    steps.push({ step: "docker rm -f", ok: rm.code === 0, output: rm.output });
  }

  const networkRm = await removeSiteNetwork(slug);
  steps.push({
    step: "remove site network",
    ok: networkRm.code === 0 || /not found/i.test(networkRm.output),
    output: networkRm.output,
  });

  const caddyHost = join(config.HOSTING_ROOT, "caddy", "sites", `${slug}.caddy`);
  const caddyPath = join(config.HOSTING_ROOT, "caddy", "paths", `${slug}.caddy`);
  await rm(caddyHost, { force: true });
  await rm(caddyPath, { force: true });
  steps.push({ step: "remove caddy route files", ok: true, output: `${caddyHost}\n${caddyPath}` });

  const reload = await runCommand(
    "docker",
    ["exec", "hosting-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile"],
    60_000,
  );
  steps.push({ step: "caddy reload", ok: reload.code === 0, output: reload.output });

  await rm(siteDir, { recursive: true, force: true });
  steps.push({ step: "remove site directory", ok: true, output: siteDir });

  await pool.query("delete from sites where id = $1", [site.id]);
  steps.push({ step: "delete db row", ok: true, output: `site id ${site.id}` });

  await recordActivity({
    category: "site",
    action: "Delete site",
    target: slug,
    detail: steps.map((s) => `${s.ok ? "ok" : "FAIL"} ${s.step}`).join("\n"),
  });

  return { slug, deleted: true, steps };
}

export async function addDomain(body: unknown) {
  const input = domainInputSchema.parse(body);
  const result = await pool.query(
    `insert into domains (site_id, hostname, is_primary)
     values ($1, $2, $3)
     returning *`,
    [input.site_id, input.hostname, input.is_primary],
  );
  const domain = result.rows[0];

  const site = await pool.query<SiteRow>("select * from sites where id = $1", [input.site_id]);
  const slug = site.rowCount === 1 ? site.rows[0].slug : `site#${input.site_id}`;
  await recordActivity({
    category: "domain",
    action: "Add domain",
    target: input.hostname,
    detail: `site=${slug}${input.is_primary ? " (primary)" : ""}`,
  });

  if (site.rowCount === 1) {
    try {
      await applyRouteBySlug(site.rows[0].slug);
    } catch (err) {
      console.error(`[addDomain] auto apply-route failed for ${site.rows[0].slug}:`, err);
    }
  }

  return domain;
}

export async function addMailNote(body: unknown) {
  const input = mailNoteSchema.parse(body);
  const result = await pool.query(
    `insert into mail_notes (domain, mode, provider, notes)
     values ($1, $2, $3, $4)
     returning *`,
    [input.domain, input.mode, input.provider, input.notes],
  );
  await recordActivity({
    category: "mail",
    action: "Save mail note",
    target: input.domain,
    detail: `mode=${input.mode}${input.provider ? ` provider=${input.provider}` : ""}`,
  });
  return result.rows[0];
}

// Provision a fresh database + owning role in the shared Postgres instance for
// a hosted site to use. Uses the control-plane's own DATABASE_URL, which
// connects as the POSTGRES_USER superuser created by compose.yaml — so it has
// CREATE ROLE / CREATE DATABASE rights.
const DB_NAME_RE = /^[a-z][a-z0-9_]{1,62}$/;

export async function provisionDatabase(body: unknown) {
  const input = body as { name?: unknown; password?: unknown };
  const name = typeof input.name === "string" ? input.name : "";
  if (!DB_NAME_RE.test(name)) {
    throw new Error(
      "Database name must start with a lowercase letter and contain only lowercase letters, digits, and underscores (2–63 chars).",
    );
  }

  const supplied = typeof input.password === "string" ? input.password.trim() : "";
  const password = supplied || randomBytes(18).toString("base64url");

  const client = await pool.connect();
  try {
    // CREATE ROLE/DATABASE don't accept bind parameters, so build the SQL
    // server-side with format() to get correct quoting of both the identifier
    // and the password literal.
    const roleSql = await client.query<{ sql: string }>(
      "select format('create role %I with login password %L', $1::text, $2::text) as sql",
      [name, password],
    );
    await client.query(roleSql.rows[0].sql);

    try {
      const dbSql = await client.query<{ sql: string }>(
        "select format('create database %I owner %I', $1::text, $2::text) as sql",
        [name, name],
      );
      await client.query(dbSql.rows[0].sql);
      // Postgres grants CONNECT/TEMP on every database to PUBLIC by default,
      // which lets each site's role log into every other site's database.
      // The owner keeps its implicit rights.
      const revokeSql = await client.query<{ sql: string }>(
        "select format('revoke connect, temporary on database %I from public', $1::text) as sql",
        [name],
      );
      await client.query(revokeSql.rows[0].sql);
    } catch (err) {
      const cleanupSql = await client.query<{ sql: string }>(
        "select format('drop role if exists %I', $1::text) as sql",
        [name],
      );
      await client.query(cleanupSql.rows[0].sql).catch(() => {});
      throw err;
    }
  } finally {
    client.release();
  }

  await recordActivity({ category: "database", action: "Provision database", target: name });

  const host = "postgres";
  const port = 5432;
  return {
    name,
    username: name,
    password,
    host,
    port,
    database: name,
    connection_string: `postgres://${name}:${encodeURIComponent(password)}@${host}:${port}/${name}`,
  };
}

function assertPgIdent(value: string, label: string) {
  if (!PG_IDENT_RE.test(value)) {
    throw new Error(`Invalid ${label}: must match ${PG_IDENT_RE}`);
  }
}

async function withDatabaseClient<T>(database: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  assertPgIdent(database, "database name");
  if (SYSTEM_DATABASES.has(database)) {
    throw new Error(`System database '${database}' is not available in Database Admin`);
  }

  const url = new URL(config.DATABASE_URL);
  url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function listDatabases(): Promise<DatabaseInfo[]> {
  const result = await pool.query<{ name: string; size_bytes: string; owner: string }>(
    `select d.datname as name,
            pg_database_size(d.oid)::text as size_bytes,
            pg_catalog.pg_get_userbyid(d.datdba) as owner
     from pg_database d
     where not d.datistemplate
       and d.datname <> all($1::text[])
     order by pg_database_size(d.oid) desc, d.datname`,
    [[...SYSTEM_DATABASES]],
  );

  return result.rows.map((row) => ({
    name: row.name,
    sizeBytes: Number(row.size_bytes) || 0,
    owner: row.owner,
  }));
}

export async function getDatabaseOverview(name: string): Promise<DatabaseOverview> {
  assertPgIdent(name, "database name");
  const listed = await listDatabases();
  const meta = listed.find((db) => db.name === name);
  if (!meta) {
    throw new Error(`Database '${name}' not found`);
  }

  return withDatabaseClient(name, async (client) => {
    const schemasResult = await client.query<{ schema: string }>(
      `select n.nspname as schema
       from pg_namespace n
       where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
         and n.nspname not like 'pg_temp%'
         and n.nspname not like 'pg_toast_temp%'
       order by n.nspname`,
    );

    const tablesResult = await client.query<{
      schema: string;
      name: string;
      kind: string;
      size_bytes: string;
      approx_rows: string;
    }>(
      `select n.nspname as schema,
              c.relname as name,
              case c.relkind
                when 'r' then 'table'
                when 'p' then 'partitioned_table'
                when 'v' then 'view'
                when 'm' then 'materialized_view'
                else c.relkind::text
              end as kind,
              coalesce(pg_total_relation_size(c.oid), 0)::text as size_bytes,
              coalesce(s.n_live_tup, 0)::text as approx_rows
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_stat_user_tables s on s.relid = c.oid
       where c.relkind in ('r', 'p', 'v', 'm')
         and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
         and n.nspname not like 'pg_temp%'
         and n.nspname not like 'pg_toast_temp%'
       order by coalesce(pg_total_relation_size(c.oid), 0) desc, n.nspname, c.relname`,
    );

    const tables: DatabaseTableInfo[] = tablesResult.rows.map((row) => ({
      schema: row.schema,
      name: row.name,
      kind: row.kind,
      sizeBytes: Number(row.size_bytes) || 0,
      approxRows: Number(row.approx_rows) || 0,
    }));

    return {
      name: meta.name,
      sizeBytes: meta.sizeBytes,
      owner: meta.owner,
      schemas: schemasResult.rows.map((row) => row.schema),
      tables,
      tableCount: tables.filter((table) => table.kind === "table" || table.kind === "partitioned_table").length,
      approxRows: tables.reduce((sum, table) => sum + table.approxRows, 0),
    };
  });
}

export async function previewTable(
  database: string,
  schema: string,
  table: string,
  limit = 50,
): Promise<TablePreview> {
  assertPgIdent(database, "database name");
  assertPgIdent(schema, "schema");
  assertPgIdent(table, "table");
  const rowLimit = Math.min(Math.max(1, Math.floor(limit) || 50), 100);

  const listed = await listDatabases();
  if (!listed.some((db) => db.name === database)) {
    throw new Error(`Database '${database}' not found`);
  }

  return withDatabaseClient(database, async (client) => {
    const exists = await client.query(
      `select 1
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1
         and c.relname = $2
         and c.relkind in ('r', 'p', 'v', 'm')
       limit 1`,
      [schema, table],
    );
    if (exists.rowCount !== 1) {
      throw new Error(`Relation ${schema}.${table} not found in ${database}`);
    }

    const sqlResult = await client.query<{ sql: string }>(
      "select format('select * from %I.%I limit %s', $1::text, $2::text, $3::int) as sql",
      [schema, table, rowLimit],
    );
    const preview = await client.query(sqlResult.rows[0].sql);
    const columns = preview.fields.map((field) => field.name);
    const rows = preview.rows.map((row) => {
      const out: Record<string, string | null> = {};
      for (const column of columns) {
        const value = (row as Record<string, unknown>)[column];
        if (value === null || value === undefined) {
          out[column] = null;
        } else if (typeof value === "string") {
          out[column] = value.length > PREVIEW_CELL_MAX ? `${value.slice(0, PREVIEW_CELL_MAX)}…` : value;
        } else if (value instanceof Date) {
          out[column] = value.toISOString();
        } else if (typeof value === "object") {
          const json = JSON.stringify(value);
          out[column] = json.length > PREVIEW_CELL_MAX ? `${json.slice(0, PREVIEW_CELL_MAX)}…` : json;
        } else {
          out[column] = String(value);
        }
      }
      return out;
    });

    return {
      database,
      schema,
      table,
      columns,
      rows,
      limit: rowLimit,
    };
  });
}

export async function getDatabaseClusterStats(): Promise<DatabaseClusterStat[]> {
  const databases = await listDatabases();
  return mapWithConcurrency(databases, 4, async (db) => {
    try {
      return await withDatabaseClient(db.name, async (client) => {
        const result = await client.query<{ table_count: string; approx_rows: string }>(
          `select
             count(*) filter (where c.relkind in ('r', 'p'))::text as table_count,
             coalesce(sum(coalesce(s.n_live_tup, 0)), 0)::text as approx_rows
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           left join pg_stat_user_tables s on s.relid = c.oid
           where c.relkind in ('r', 'p', 'v', 'm')
             and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
             and n.nspname not like 'pg_temp%'
             and n.nspname not like 'pg_toast_temp%'`,
        );
        const row = result.rows[0];
        return {
          name: db.name,
          sizeBytes: db.sizeBytes,
          owner: db.owner,
          tableCount: Number(row?.table_count) || 0,
          approxRows: Number(row?.approx_rows) || 0,
        };
      });
    } catch {
      return {
        name: db.name,
        sizeBytes: db.sizeBytes,
        owner: db.owner,
        tableCount: 0,
        approxRows: 0,
      };
    }
  });
}

export async function getSiteById(id: number) {
  const result = await pool.query<SiteRow>("select * from sites where id = $1", [id]);

  if (result.rowCount !== 1) {
    throw new Error("Site not found");
  }

  return result.rows[0];
}

export async function getSiteBySlug(slug: string) {
  const result = await pool.query<SiteRow>("select * from sites where slug = $1", [slug]);

  if (result.rowCount !== 1) {
    throw new Error("Site not found");
  }

  return result.rows[0];
}

export async function deploySiteBySlug(slug: string, options: DeployOptions = {}) {
  const site = await getSiteBySlug(slug);
  const trigger = options.trigger ?? "manual";
  await syncSiteEnv(site);
  // Before the deployment row exists, so a failure here is reported, not left "running".
  await ensureSiteNetworks([site.slug]);
  const globalToken = await readGlobalGithubToken();
  const deployment = await pool.query<{ id: string }>(
    "insert into deployments (site_id, status, trigger) values ($1, 'running', $2) returning id",
    [site.id, trigger],
  );
  const deploymentId = deployment.rows[0].id;
  await markSiteStarted(site.id);

  // Next.js builds on a small VPS routinely take 10+ minutes. A timeout here
  // kills only the bash wrapper, not docker compose, so the new container still
  // goes live while the deploy is recorded as failed and the health check and
  // rollback are skipped. Give real builds enough room.
  const result = await runCommand("bash", [config.DEPLOY_SCRIPT, site.slug], DEPLOY_TIMEOUT_MS, {
    env: { GITHUB_ACCESS_TOKEN: globalToken ?? "" },
  });
  const markers = parseDeployMarkers(result.output);
  const commitSha = options.expectedCommitSha ?? markers.commitSha ?? null;
  const releaseId = markers.releaseId ?? null;

  let status = result.code === 0 ? "succeeded" : "failed";
  let healthStatus: string | null = null;
  let finalOutput = result.output;

  if (result.code === 0) {
    const health = await checkSiteHealth(site.slug, site.healthcheck_path ?? "/");
    healthStatus = health.ok ? "healthy" : "unhealthy";
    await updateSiteHealth(site.id, health);

    if (!health.ok) {
      status = "failed";
      const restored = await restorePreviousRelease(site.slug, markers.previousCurrent);
      finalOutput += `\nHealth check failed: ${formatHealthError(health)}`;
      if (restored) {
        finalOutput += "\nRestored previous release after failed health check.";
        status = "rolled_back";
        healthStatus = "rolled_back";
      }
      await sendAlert({
        level: "error",
        title: "Deploy health check failed",
        message: `Site ${site.slug} failed health check after deploy`,
        target: site.slug,
        detail: formatHealthError(health),
      });
    }
  } else if (markers.previousCurrent) {
    finalOutput += "\nDeploy script attempted to restore previous release after build failure.";
    status = "failed";
  }

  await pool.query(
    `update deployments
     set status = $1, output = $2, finished_at = now(), commit_sha = $3, release_id = $4, health_status = $5
     where id = $6`,
    [status, finalOutput.slice(-60000), commitSha, releaseId, healthStatus, deploymentId],
  );

  const siteStatus =
    status === "succeeded" ? "deployed" : status === "rolled_back" ? "deployed" : "deploy_failed";
  await pool.query("update sites set status = $1, updated_at = now() where id = $2", [siteStatus, site.id]);

  await recordActivity({
    category: "deploy",
    action: trigger === "github_webhook" ? "GitHub webhook deploy" : "Deploy site",
    target: site.slug,
    status: status === "succeeded" || status === "rolled_back" ? "ok" : "error",
    detail: `${status}${commitSha ? ` commit=${commitSha.slice(0, 7)}` : ""}${healthStatus ? ` health=${healthStatus}` : ""}\n${finalOutput.slice(-4000)}`,
  });

  if (status === "failed") {
    await sendAlert({
      level: "error",
      title: "Deploy failed",
      message: `Deploy failed for ${site.slug}`,
      target: site.slug,
      detail: finalOutput.slice(-2000),
    });
  }

  return {
    site,
    status,
    healthStatus,
    commitSha,
    releaseId,
    output: finalOutput,
  };
}

export async function getDeploymentLogById(id: number) {
  const result = await pool.query(
    `select d.id, d.site_id, d.status, d.output, d.started_at, d.finished_at, d.commit_sha, d.release_id, d.trigger, d.health_status, s.slug
     from deployments d
     join sites s on s.id = d.site_id
     where d.id = $1`,
    [id],
  );

  if (result.rowCount !== 1) {
    throw new Error("Deployment not found");
  }

  return result.rows[0] as {
    id: string;
    site_id: string;
    slug: string;
    status: string;
    output: string;
    started_at: Date;
    finished_at: Date | null;
    commit_sha: string | null;
    release_id: string | null;
    trigger: string | null;
    health_status: string | null;
  };
}

export async function listDeploymentLogsForSite(slug: string) {
  const site = await getSiteBySlug(slug);
  const result = await pool.query(
    `select id, status, output, started_at, finished_at, commit_sha, release_id, trigger, health_status
     from deployments
     where site_id = $1
     order by started_at desc
     limit 20`,
    [site.id],
  );

  return result.rows;
}

export async function applyRouteBySlug(slug: string) {
  const started = Date.now();
  const site = await getSiteBySlug(slug);
  const domains = await pool.query<{ hostname: string }>(
    "select hostname from domains where site_id = $1 order by is_primary desc, hostname",
    [site.id],
  );

  if (domains.rowCount === 0) {
    await recordActivity({
      category: "route",
      action: "Apply domain route",
      target: site.slug,
      status: "error",
      detail: "No domains configured for this site.",
      durationMs: Date.now() - started,
    });
    throw new Error("Add at least one domain before applying a route.");
  }

  const hostnames = domains.rows.map((row) => row.hostname);
  try {
    await writeCaddyRoute(site.slug, hostnames);
    const reload = await runCommand("docker", ["exec", "hosting-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile"], 60_000);

    if (reload.code !== 0) {
      throw new Error(reload.output || "Caddy reload failed");
    }
  } catch (err) {
    await recordActivity({
      category: "route",
      action: "Apply domain route",
      target: site.slug,
      status: "error",
      detail: `${hostnames.join(", ")}\n${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - started,
    });
    throw err;
  }

  await recordActivity({
    category: "route",
    action: "Apply domain route",
    target: site.slug,
    status: "ok",
    detail: `Caddy reverse-proxy route for: ${hostnames.join(", ")}`,
    durationMs: Date.now() - started,
  });

  return { site, hostnames };
}

export async function applyPathRouteBySlug(slug: string) {
  const started = Date.now();
  const site = await getSiteBySlug(slug);
  try {
    await writeCaddyPathRoute(site.slug);
    const reload = await runCommand("docker", ["exec", "hosting-caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile"], 60_000);

    if (reload.code !== 0) {
      throw new Error(reload.output || "Caddy reload failed");
    }
  } catch (err) {
    await recordActivity({
      category: "route",
      action: "Apply path route",
      target: site.slug,
      status: "error",
      detail: `/sites/${site.slug}/\n${err instanceof Error ? err.message : String(err)}`,
      durationMs: Date.now() - started,
    });
    throw err;
  }

  await recordActivity({
    category: "route",
    action: "Apply path route",
    target: site.slug,
    status: "ok",
    detail: `Caddy path route at /sites/${site.slug}/`,
    durationMs: Date.now() - started,
  });

  return {
    site,
    path: `/sites/${site.slug}/`,
  };
}

export async function getSiteLogsBySlug(slug: string, tail = 250) {
  await getSiteBySlug(slug);
  const result = await runCommand("docker", ["logs", "--tail", String(tail), `site-${slug}`], 60_000);
  return result.output || "No logs returned.";
}

/** Forget a deliberate stop: the site is being brought up again. */
async function markSiteStarted(siteId: string | number) {
  await pool.query(
    `update sites
     set stopped_at = null,
         last_health_status = nullif(last_health_status, 'stopped'),
         updated_at = now()
     where id = $1 and stopped_at is not null`,
    [siteId],
  );
}

/**
 * Take a site offline without touching its image, files or database. Docker
 * keeps it down across daemon restarts and reboots (restart: unless-stopped).
 */
export async function stopSiteBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  const deploying = await pool.query(
    "select 1 from deployments where site_id = $1 and status = 'running' and started_at > now() - make_interval(secs => $2) limit 1",
    [site.id, DEPLOY_TIMEOUT_MS / 1000 + 300],
  );
  if (deploying.rows.length > 0) {
    throw Object.assign(new Error(`${slug} is being deployed right now. Wait for the deploy to finish, then stop it.`), { statusCode: 409 });
  }

  const result = await runCommand("docker", ["stop", `site-${slug}`], 60_000);
  if (result.code !== 0) {
    await recordActivity({ category: "site", action: "Stop site", target: slug, status: "error", detail: result.output });
    throw new Error(result.output || `docker stop site-${slug} failed`);
  }
  await pool.query(
    `update sites
     set stopped_at = now(), last_health_status = 'stopped', last_health_error = null,
         last_health_checked_at = now(), updated_at = now()
     where id = $1`,
    [site.id],
  );
  await recordActivity({ category: "site", action: "Stop site", target: slug });
  return { slug, state: "stopped" as const, output: result.output };
}

/** Start a stopped site on its current release; creates the container if it is gone. */
export async function startSiteBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  await ensureSiteNetworks([site.slug]);
  const result = await runCommand("docker", ["start", `site-${slug}`], 60_000);
  if (result.code !== 0 && /no such container/i.test(result.output)) {
    return recreateSiteBySlug(slug);
  }
  if (result.code !== 0) {
    await recordActivity({ category: "site", action: "Start site", target: slug, status: "error", detail: result.output });
    throw new Error(result.output || `docker start site-${slug} failed`);
  }
  await markSiteStarted(site.id);

  const health = await checkSiteHealth(site.slug, site.healthcheck_path ?? "/");
  await updateSiteHealth(site.id, health);
  await recordActivity({
    category: "site",
    action: "Start site",
    target: slug,
    status: health.ok ? "ok" : "error",
    detail: health.ok ? "healthy" : `unhealthy: ${formatHealthError(health)}`,
  });
  return { site, output: result.output, health };
}

export async function restartSiteBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  const result = await runCommand("docker", ["restart", `site-${slug}`], 60_000);
  if (result.code !== 0) {
    await recordActivity({
      category: "site",
      action: "Restart site",
      target: slug,
      status: "error",
      detail: result.output,
    });
    throw new Error(result.output || `docker restart site-${slug} failed`);
  }
  await markSiteStarted(site.id);
  await recordActivity({ category: "site", action: "Restart site", target: slug });
  return { site, output: result.output };
}

export async function recreateSiteBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  await syncSiteEnv(site);
  await ensureSiteNetworks([site.slug]);
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);
  const result = await runCommand(
    "docker",
    [
      "compose",
      "--env-file",
      join(siteDir, "site.env"),
      "-p",
      `site-${slug}`,
      "up",
      "-d",
      "--remove-orphans",
    ],
    5 * 60 * 1000,
    { cwd: siteDir },
  );
  if (result.code !== 0) {
    await recordActivity({
      category: "site",
      action: "Recreate site",
      target: slug,
      status: "error",
      detail: result.output.slice(-4000),
    });
    throw new Error(result.output || `recreate failed for site-${slug}`);
  }

  const health = await checkSiteHealth(site.slug, site.healthcheck_path ?? "/");
  await updateSiteHealth(site.id, health);
  if (!health.ok) {
    await sendAlert({
      level: "warning",
      title: "Recreate health check failed",
      message: `Site ${site.slug} is unhealthy after recreate`,
      target: site.slug,
      detail: formatHealthError(health),
    });
  }

  await recordActivity({
    category: "site",
    action: "Recreate site",
    target: slug,
    detail: health.ok ? "healthy" : `unhealthy: ${formatHealthError(health)}`,
  });
  return { site, output: result.output, health };
}

export async function execInSiteBySlug(slug: string, command: string) {
  await getSiteBySlug(slug);
  if (!command.trim()) {
    throw new Error("Command is required.");
  }
  const result = await runCommand(
    "docker",
    ["exec", `site-${slug}`, "sh", "-lc", command],
    60_000,
  );
  return {
    slug,
    command,
    exitCode: result.code,
    output: result.output,
  };
}

export async function readSiteEnvBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  const envPath = join(config.HOSTING_ROOT, "sites", site.slug, ".env");
  return readFile(envPath, "utf8").catch(() => "");
}

export async function writeSiteEnvBySlug(slug: string, contents: string) {
  const site = await getSiteBySlug(slug);
  const envPath = join(config.HOSTING_ROOT, "sites", site.slug, ".env");
  await writeFile(envPath, contents, { mode: 0o600 });
  return { site, envPath };
}

export async function readDeployAuthBySlug(slug: string) {
  const site = await getSiteBySlug(slug);
  const deployEnv = join(config.HOSTING_ROOT, "sites", site.slug, "deploy.env");
  const contents = await readFile(deployEnv, "utf8").catch(() => "");
  const globalTokenConfigured = Boolean(await readGlobalGithubToken());

  if (contents.includes("GIT_AUTH_MODE=https-token")) {
    const tokenB64 = readEnvValue(contents, "GIT_TOKEN_B64");
    return {
      mode: "https-token",
      username: readEnvValue(contents, "GIT_USERNAME") || "x-access-token",
      hasSecret: contents.includes("GIT_TOKEN_B64="),
      globalTokenConfigured,
      token: tokenB64 ? Buffer.from(tokenB64, "base64").toString("utf8") : "",
    };
  }

  if (contents.includes("GIT_AUTH_MODE=ssh-key")) {
    const keyPath = readEnvValue(contents, "GIT_SSH_KEY_PATH");
    return {
      mode: "ssh-key",
      hasSecret: true,
      globalTokenConfigured,
      privateKey: keyPath ? await readFile(keyPath, "utf8").catch(() => "") : "",
    };
  }

  if (contents.includes("GIT_AUTH_MODE=none")) {
    return { mode: "none", hasSecret: false, globalTokenConfigured };
  }

  // No credentials of its own: deploy-site.sh falls back to the global token,
  // but only for https://github.com repos. The token itself is never returned.
  return {
    mode: "global",
    hasSecret: globalTokenConfigured && /^https:\/\/github\.com\//i.test(site.repo_url),
    globalTokenConfigured,
  };
}

export async function writeDeployAuthBySlug(slug: string, body: unknown) {
  const site = await getSiteBySlug(slug);
  const input = deployAuthSchema.parse(body);
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);
  const deployEnv = join(siteDir, "deploy.env");
  const deployKey = join(siteDir, "deploy_key");

  if (input.mode === "global") {
    await rm(deployEnv, { force: true });
    await rm(deployKey, { force: true });
    return { site, mode: input.mode };
  }

  await mkdir(siteDir, { recursive: true });

  if (input.mode === "none") {
    // Written out, because a missing deploy.env means "use the global token".
    await rm(deployKey, { force: true });
    await writeFile(deployEnv, "GIT_AUTH_MODE=none\n", { mode: 0o600 });
    return { site, mode: input.mode };
  }

  if (input.mode === "https-token") {
    const token = Buffer.from(input.token, "utf8").toString("base64");
    await rm(deployKey, { force: true });
    await writeFile(
      deployEnv,
      `GIT_AUTH_MODE=https-token\nGIT_USERNAME=${shellQuote(input.username)}\nGIT_TOKEN_B64=${shellQuote(token)}\n`,
      { mode: 0o600 },
    );
    return { site, mode: input.mode };
  }

  await writeFile(deployKey, normalizePrivateKey(input.private_key), { mode: 0o600 });
  await writeFile(deployEnv, `GIT_AUTH_MODE=ssh-key\nGIT_SSH_KEY_PATH=${shellQuote(deployKey)}\n`, { mode: 0o600 });
  return { site, mode: input.mode };
}

async function syncSiteEnv(site: SiteRow) {
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);
  await mkdir(siteDir, { recursive: true });
  const envPath = join(siteDir, "site.env");
  const body =
    `SITE_SLUG=${shellQuote(site.slug)}\n` +
    `RUNTIME=${shellQuote(site.runtime)}\n` +
    `REPO_URL=${shellQuote(site.repo_url)}\n` +
    `BRANCH=${shellQuote(site.branch)}\n` +
    `REPO_SUBDIR=${shellQuote(site.repo_subdir ?? "")}\n` +
    `BUILD_COMMAND=${shellQuote(site.build_command ?? "")}\n` +
    `START_COMMAND=${shellQuote(site.start_command ?? "")}\n` +
    `HEALTHCHECK_PATH=${shellQuote(site.healthcheck_path ?? "/")}\n` +
    `SERVICE_PORT=8080\n`;
  await writeFile(envPath, body, { mode: 0o600 });
  await syncManagedBuildFiles(site, siteDir);
  await writeSiteHardening(site, siteDir);
  await ensureSharedOwnership(site, siteDir);
}

const MANAGED_MARKER = "# Managed by someting";

// Dockerfile and compose.yaml are copied from templates/<runtime>. Copies that
// still start with the "Managed by someting" header follow the template on
// every deploy/recreate, so template fixes (non-root user, per-site network)
// reach existing sites; deleting the header keeps a hand-edited copy as is.
async function syncManagedBuildFiles(site: SiteRow, siteDir: string) {
  const templateDir = join(config.HOSTING_ROOT, "templates", site.runtime);
  for (const file of ["Dockerfile", "compose.yaml"]) {
    const template = await readFile(join(templateDir, file), "utf8").catch(() => null);
    if (template === null) {
      continue;
    }
    const target = join(siteDir, file);
    const current = await readFile(target, "utf8").catch(() => null);
    if (current !== null && !current.startsWith(MANAGED_MARKER)) {
      continue;
    }
    const normalized = template.replace(/\r\n/g, "\n");
    if (current !== normalized) {
      await writeFile(target, normalized, { mode: 0o644 });
    }
  }
}

// The user each managed template runs as; /data (sites/<slug>/shared) must be
// writable by it. html/static sites only serve files and never write /data.
const RUNTIME_DATA_OWNER: Record<string, string> = { node: "1000:1000", python: "1000:1000", php: "33:33" };

async function ensureSharedOwnership(site: SiteRow, siteDir: string) {
  const owner = RUNTIME_DATA_OWNER[site.runtime];
  const dockerfile = await readFile(join(siteDir, "Dockerfile"), "utf8").catch(() => "");
  if (!owner || !dockerfile.startsWith(MANAGED_MARKER)) {
    return;
  }
  const shared = join(siteDir, "shared");
  await mkdir(shared, { recursive: true });
  // Recursive on every run: a correct top directory can still hold files a
  // root-run container wrote earlier. -h/-P: never follow symlinks a site may
  // have planted in /data, so this root process only touches /data itself.
  // -c lists what changed, so unchanged runs stay out of the activity log.
  const result = await runCommand("chown", ["-R", "-h", "-P", "-c", owner, shared], 10 * 60 * 1000);
  const changed = result.output.trim().split("\n").filter(Boolean).length;
  if (result.code !== 0 || changed > 0) {
    await recordActivity({
      category: "site",
      action: "Set data directory owner",
      target: site.slug,
      status: result.code === 0 ? "ok" : "error",
      detail: result.code === 0 ? `${shared} -> ${owner} (${changed} entries)` : result.output.slice(-2000),
    });
  }
}

export function siteNetworkName(slug: string) {
  return `site-${slug}-net`;
}

function sitePeers() {
  return [
    { container: config.CADDY_CONTAINER, alias: null },
    { container: config.POSTGRES_CONTAINER, alias: "postgres" },
  ];
}

async function containerNetworks(container: string): Promise<Set<string> | null> {
  const result = await runCommand(
    "docker",
    ["inspect", "-f", "{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}", container],
    30_000,
  );
  if (result.code !== 0) {
    return null;
  }
  return new Set(result.output.trim().split(/\s+/).filter(Boolean));
}

// Every site container sits on its own Docker network, shared only with Caddy
// (to serve it) and Postgres (under its usual "postgres" name), so a
// compromised site cannot reach the control plane, other sites or anything
// else on the platform network. Docker keeps these attachments across
// restarts but not when Caddy or Postgres is recreated, so this also runs at
// startup and every 30 seconds. Idempotent; returns what it changed.
export async function ensureSiteNetworks(onlySlugs?: string[]) {
  const slugs =
    onlySlugs ?? (await pool.query<{ slug: string }>("select slug from sites order by slug")).rows.map((row) => row.slug);
  const changes: string[] = [];
  if (slugs.length === 0) {
    return changes;
  }

  const listed = await runCommand("docker", ["network", "ls", "--format", "{{.Name}}"], 30_000);
  if (listed.code !== 0) {
    throw new Error(`docker network ls failed: ${listed.output}`);
  }
  const existing = new Set(listed.output.trim().split(/\s+/).filter(Boolean));
  for (const slug of slugs) {
    const network = siteNetworkName(slug);
    if (existing.has(network)) {
      continue;
    }
    const created = await runCommand("docker", ["network", "create", "--label", `someting.site=${slug}`, network], 60_000);
    if (created.code !== 0 && !/already exists/i.test(created.output)) {
      throw new Error(`Could not create ${network}: ${created.output}`);
    }
    changes.push(`created ${network}`);
  }

  for (const peer of sitePeers()) {
    const attached = await containerNetworks(peer.container);
    if (!attached) {
      throw new Error(`Container ${peer.container} not found; cannot attach it to site networks.`);
    }
    for (const slug of slugs) {
      const network = siteNetworkName(slug);
      if (attached.has(network)) {
        continue;
      }
      const args = ["network", "connect", ...(peer.alias ? ["--alias", peer.alias] : []), network, peer.container];
      const connected = await runCommand("docker", args, 60_000);
      if (connected.code !== 0 && !/already exists/i.test(connected.output)) {
        throw new Error(`Could not attach ${peer.container} to ${network}: ${connected.output}`);
      }
      changes.push(`attached ${peer.container} to ${network}`);
    }
  }
  return changes;
}

async function removeSiteNetwork(slug: string) {
  const network = siteNetworkName(slug);
  for (const peer of sitePeers()) {
    await runCommand("docker", ["network", "disconnect", "-f", network, peer.container], 60_000);
  }
  return runCommand("docker", ["network", "rm", network], 60_000);
}

export function startSiteNetworkReconciler(onError: (err: unknown) => void, onChange: (changes: string[]) => void) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      const changes = await ensureSiteNetworks();
      if (changes.length > 0) {
        onChange(changes);
      }
    } catch (err) {
      onError(err);
    } finally {
      running = false;
    }
  }, 30_000);
  timer.unref();
}

const HARDENING_OVERRIDE = "compose.override.yaml";

// Container hardening shared by every site. Existing sites keep the
// compose.yaml they were provisioned with, so the hardening lives in a
// compose.override.yaml that docker compose merges automatically (deploy,
// recreate, rollback and restore all run compose from the site directory
// without -f). It is regenerated on every deploy/recreate.
//  - no-new-privileges: setuid binaries cannot escalate inside the container
//  - pids_limit: a fork bomb or runaway spawner cannot exhaust host PIDs
//  - mem_limit: one site cannot push the whole VPS into OOM
//  - cap_drop: capabilities no web app needs (NET_RAW also stops raw-packet
//    tricks against Caddy/Postgres on the site's network)
async function writeSiteHardening(site: SiteRow, siteDir: string) {
  const overridePath = join(siteDir, HARDENING_OVERRIDE);
  const compose = await readFile(join(siteDir, "compose.yaml"), "utf8").catch(() => null);
  // Only target the "app" service every template defines; a hand-written
  // compose file with other service names is left alone.
  if (compose !== null && !/^ {2}app:\s*$/m.test(compose)) {
    await rm(overridePath, { force: true });
    return;
  }

  const lines = [
    "# Generated by someting (writeSiteHardening in src/platform.ts) on every",
    "# deploy/recreate. Do not edit: changes are overwritten.",
    "services:",
    "  app:",
    "    security_opt:",
    "      - no-new-privileges:true",
    "    cap_drop:",
    "      - NET_RAW",
    "      - MKNOD",
    "      - SYS_CHROOT",
    "      - SETFCAP",
    "      - AUDIT_WRITE",
    "    pids_limit: 1024",
    "    mem_limit: 2g",
  ];

  if (site.runtime === "php") {
    const hardeningDir = join(siteDir, "hardening");
    await mkdir(hardeningDir, { recursive: true });
    await writeFile(
      join(hardeningDir, "php-security.ini"),
      "; someting: production error handling, no version banner\n" +
        "expose_php = Off\ndisplay_errors = Off\ndisplay_startup_errors = Off\nlog_errors = On\n",
      { mode: 0o644 },
    );
    await writeFile(
      join(hardeningDir, "apache-security.conf"),
      "# someting: hide Apache version and OS\nServerTokens Prod\nServerSignature Off\nTraceEnable Off\n",
      { mode: 0o644 },
    );
    lines.push(
      "    volumes:",
      "      - ./hardening/php-security.ini:/usr/local/etc/php/conf.d/zz-someting-security.ini:ro",
      "      - ./hardening/apache-security.conf:/etc/apache2/conf-enabled/zz-someting-security.conf:ro",
    );
  }

  await writeFile(overridePath, `${lines.join("\n")}\n`, { mode: 0o644 });
}

// Postgres grants CONNECT and TEMP on every database to PUBLIC by default, so
// every site's role could log into every other site's database (and the
// platform's own). Revoke that on startup for all existing databases. Owners
// keep their implicit rights; any non-owner role that is connected right now
// gets an explicit grant first so nothing in use breaks. Idempotent.
export async function hardenDatabaseAccess() {
  const client = await pool.connect();
  const hardened: string[] = [];
  try {
    const dbs = await client.query<{ datname: string }>(
      `select datname from pg_database
       where not datistemplate and datname <> 'postgres'
         and (has_database_privilege('public', oid, 'CONNECT') or has_database_privilege('public', oid, 'TEMPORARY'))`,
    );
    for (const { datname } of dbs.rows) {
      const users = await client.query<{ usename: string }>(
        `select distinct a.usename
         from pg_stat_activity a
         join pg_roles r on r.rolname = a.usename
         join pg_database d on d.datname = a.datname
         where a.datname = $1 and not r.rolsuper and r.oid <> d.datdba`,
        [datname],
      );
      for (const { usename } of users.rows) {
        const grant = await client.query<{ sql: string }>(
          "select format('grant connect on database %I to %I', $1::text, $2::text) as sql",
          [datname, usename],
        );
        await client.query(grant.rows[0].sql);
      }
      const revoke = await client.query<{ sql: string }>(
        "select format('revoke connect, temporary on database %I from public', $1::text) as sql",
        [datname],
      );
      await client.query(revoke.rows[0].sql);
      hardened.push(datname);
    }
  } finally {
    client.release();
  }

  if (hardened.length > 0) {
    await recordActivity({
      category: "database",
      action: "Restrict database access",
      detail: `Revoked PUBLIC connect/temp on: ${hardened.join(", ")}`,
    });
  }
  return hardened;
}

async function writeCaddyRoute(slug: string, hostnames: string[]) {
  const sitesDir = join(config.HOSTING_ROOT, "caddy", "sites");
  await mkdir(sitesDir, { recursive: true });

  // Baseline security headers. "?" only sets a header the app did not send
  // itself, so a site can still choose its own policy. Server banners
  // (Apache/PHP/Next.js/uvicorn versions) are stripped. Kept inline rather
  // than as a Caddyfile snippet: the Caddyfile is a single-file bind mount, so
  // a replaced copy is not seen by a running Caddy until it restarts.
  const body = `${hostnames.join(", ")} {
	header {
		?Strict-Transport-Security "max-age=31536000"
		?X-Content-Type-Options "nosniff"
		?Referrer-Policy "strict-origin-when-cross-origin"
		?X-Frame-Options "SAMEORIGIN"
		-Server
		-X-Powered-By
	}
	encode zstd gzip
	log {
		output file /data/access-${slug}.log
	}
	reverse_proxy site-${slug}:8080
}
`;

  await writeFile(join(sitesDir, `${slug}.caddy`), body, { mode: 0o644 });
}

async function writeCaddyPathRoute(slug: string) {
  const pathsDir = join(config.HOSTING_ROOT, "caddy", "paths");
  await mkdir(pathsDir, { recursive: true });

  // Path routes are served from the admin host, i.e. the admin origin. The CSP
  // sandbox gives the hosted page an opaque origin so its scripts cannot read
  // admin pages or ride the admin session, and Set-Cookie is dropped so a
  // hosted app cannot plant cookies on the admin host. Use a domain route for
  // anything that needs cookies or same-origin storage.
  const body = `redir /sites/${slug} /sites/${slug}/
handle_path /sites/${slug}/* {
	header {
		+Content-Security-Policy "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"
		-Set-Cookie
		-Server
		-X-Powered-By
	}
	reverse_proxy site-${slug}:8080
}
`;

  await writeFile(join(pathsDir, `${slug}.caddy`), body, { mode: 0o644 });
}

export async function getVisitCount(slug: string) {
  try {
    const logPath = join(config.HOSTING_ROOT, "caddy", "data", `access-${slug}.log`);
    const output = await runCommand("wc", ["-l", logPath]);
    if (output.code === 0) {
      return parseInt(output.output.split(" ")[0] || "0", 10);
    }
  } catch (e) {
    // ignore
  }
  return 0;
}

export type WeeklyVisits = {
  weeks: { start: number; count: number }[];
  recentTotal: number;
  allTime: number;
};

// Parse the Caddy JSON access log and bucket hits into the last `weeks` rolling
// 7-day windows (oldest first). Each line carries a numeric `ts` (unix seconds);
// we grab it with a cheap regex and fall back to JSON.parse for odd formats.
export async function getWeeklyVisits(slug: string, weeks = 10): Promise<WeeklyVisits> {
  const logPath = join(config.HOSTING_ROOT, "caddy", "data", `access-${slug}.log`);
  const now = Date.now();
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const buckets = new Array<number>(weeks).fill(0);
  let recentTotal = 0;
  let allTime = 0;

  let content = "";
  try {
    content = await readFile(logPath, "utf8");
  } catch {
    // no log yet — return empty buckets
  }

  if (content) {
    for (const line of content.split("\n")) {
      if (!line) continue;

      let tsMs: number | null = null;
      const match = line.match(/"ts":\s*([0-9.]+)/);
      if (match) {
        tsMs = parseFloat(match[1]) * 1000;
      } else {
        try {
          const obj = JSON.parse(line) as { ts?: unknown };
          if (typeof obj.ts === "number") {
            tsMs = obj.ts * 1000;
          } else if (typeof obj.ts === "string") {
            const parsed = Date.parse(obj.ts);
            if (!Number.isNaN(parsed)) tsMs = parsed;
          }
        } catch {
          continue;
        }
      }
      if (tsMs === null || Number.isNaN(tsMs)) continue;

      allTime += 1;
      const idx = Math.floor((now - tsMs) / weekMs); // 0 = current rolling week
      if (idx >= 0 && idx < weeks) {
        buckets[idx] += 1;
        recentTotal += 1;
      }
    }
  }

  const series: { start: number; count: number }[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    series.push({ start: now - (i + 1) * weekMs, count: buckets[i] });
  }

  return { weeks: series, recentTotal, allTime };
}

// --- Persistent site storage (the ./shared dir mounted at /data in the container) ---

function siteStorageRoot(slug: string) {
  return resolve(config.HOSTING_ROOT, "sites", slug, "shared");
}

// Resolve a caller-supplied path against a site's shared/ dir, rejecting any
// path that would escape it (e.g. "../" or absolute paths).
function resolveStoragePath(slug: string, relPath: string) {
  const root = siteStorageRoot(slug);
  const target = resolve(root, relPath ?? "");
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("Path escapes the site storage directory.");
  }
  return { root, target };
}

export async function listSiteStorage(slug: string, subPath = "") {
  await getSiteBySlug(slug);
  const { root, target } = resolveStoragePath(slug, subPath);
  await mkdir(root, { recursive: true });
  const entries = await readdir(target, { withFileTypes: true }).catch((err) => {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  });

  const items = await Promise.all(
    entries.map(async (entry) => {
      const info = await stat(join(target, entry.name)).catch(() => null);
      return {
        name: entry.name,
        type: entry.isDirectory() ? "directory" : "file",
        size: info?.size ?? 0,
      };
    }),
  );

  return { slug, path: subPath || "/", entries: items };
}

export async function readSiteStorageFile(slug: string, filePath: string) {
  await getSiteBySlug(slug);
  const { target } = resolveStoragePath(slug, filePath);
  const info = await stat(target);
  if (info.isDirectory()) {
    throw new Error(`${filePath} is a directory.`);
  }
  if (info.size > 1_000_000) {
    throw new Error(`${filePath} is ${info.size} bytes; too large to read (limit 1 MB).`);
  }
  return readFile(target, "utf8");
}

export async function writeSiteStorageFile(slug: string, filePath: string, contents: string) {
  await getSiteBySlug(slug);
  const { root, target } = resolveStoragePath(slug, filePath);
  if (target === root) {
    throw new Error("A file path is required.");
  }
  await mkdir(join(target, ".."), { recursive: true });
  await writeFile(target, contents);
  return { slug, path: filePath, bytes: Buffer.byteLength(contents) };
}

export async function deleteSiteStorageEntry(slug: string, entryPath: string) {
  await getSiteBySlug(slug);
  const { root, target } = resolveStoragePath(slug, entryPath);
  if (target === root) {
    throw new Error("Refusing to delete the storage root.");
  }
  await rm(target, { recursive: true, force: true });
  return { slug, path: entryPath, deleted: true };
}

function readEnvValue(contents: string, key: string) {
  const line = contents.split("\n").find((item) => item.startsWith(`${key}=`));
  if (!line) {
    return "";
  }

  return line.slice(key.length + 1).replace(/^'|'$/g, "").replaceAll("'\\''", "'");
}

function formatHealthError(health: HealthCheckResult) {
  if (health.ok) {
    return `HTTP ${health.status}`;
  }
  return health.error ?? (health.status ? `HTTP ${health.status}` : "unknown");
}

function parseDeployMarkers(output: string) {
  let commitSha: string | null = null;
  let releaseId: string | null = null;
  let previousCurrent: string | null = null;
  for (const line of output.split("\n")) {
    if (line.startsWith("SOMETING_COMMIT_SHA=")) {
      commitSha = line.slice("SOMETING_COMMIT_SHA=".length).trim() || null;
    } else if (line.startsWith("SOMETING_RELEASE_ID=")) {
      releaseId = line.slice("SOMETING_RELEASE_ID=".length).trim() || null;
    } else if (line.startsWith("SOMETING_PREVIOUS_CURRENT=")) {
      previousCurrent = line.slice("SOMETING_PREVIOUS_CURRENT=".length).trim() || null;
    }
  }
  return { commitSha, releaseId, previousCurrent };
}

export async function checkSiteHealth(slug: string, healthcheckPath = "/"): Promise<HealthCheckResult> {
  const path = healthcheckPath.startsWith("/") ? healthcheckPath : `/${healthcheckPath}`;
  const url = `http://site-${slug}:8080${path}`;
  const attempts = 6;
  const delayMs = 5000;
  let lastError = "unknown error";
  let lastStatus: number | undefined;

  for (let i = 0; i < attempts; i++) {
    // Probe from inside the Caddy container: it shares every site's network,
    // the control plane deliberately does not. busybox wget follows redirects,
    // prints each status line with -S and exits non-zero on 4xx/5xx.
    const probe = await runCommand(
      "docker",
      ["exec", config.CADDY_CONTAINER, "wget", "-q", "-S", "-O", "/dev/null", "-T", "15", url],
      30_000,
    );
    const statuses = [...probe.output.matchAll(/HTTP\/\d(?:\.\d)?\s+(\d{3})/g)].map((match) => Number(match[1]));
    const status = statuses.length > 0 ? statuses[statuses.length - 1] : undefined;
    if (status !== undefined) {
      lastStatus = status;
    }
    if (probe.code === 0) {
      return { ok: true as const, status: status ?? 200 };
    }
    lastError =
      status !== undefined
        ? `HTTP ${status}`
        : probe.output.trim().split("\n").pop() || `health probe exited with ${probe.code}`;
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  return { ok: false as const, status: lastStatus, error: lastError };
}

async function updateSiteHealth(siteId: string | number, health: HealthCheckResult) {
  await pool.query(
    `update sites
     set last_health_status = $1,
         last_health_checked_at = now(),
         last_health_error = $2,
         stopped_at = null,
         updated_at = now()
     where id = $3`,
    [health.ok ? "healthy" : "unhealthy", health.ok ? null : formatHealthError(health), siteId],
  );
}

async function restorePreviousRelease(slug: string, previousCurrent: string | null) {
  if (!previousCurrent) {
    return false;
  }
  const siteDir = join(config.HOSTING_ROOT, "sites", slug);
  const siteEnv = join(siteDir, "site.env");
  try {
    await stat(previousCurrent);
  } catch {
    return false;
  }
  await runCommand("ln", ["-sfn", previousCurrent, join(siteDir, "current")]);
  await ensureSiteNetworks([slug]);
  const up = await runCommand(
    "docker",
    ["compose", "--env-file", siteEnv, "-p", `site-${slug}`, "up", "-d", "--remove-orphans"],
    5 * 60 * 1000,
    { cwd: siteDir },
  );
  return up.code === 0;
}

export async function listSiteReleases(slug: string): Promise<{ activeRelease: string | null; releases: SiteRelease[] }> {
  await getSiteBySlug(slug);
  const siteDir = join(config.HOSTING_ROOT, "sites", slug);
  const releasesDir = join(siteDir, "releases");
  const currentLink = join(siteDir, "current");

  let activeRelease: string | null = null;
  try {
    const target = await readlink(currentLink);
    const resolved = resolve(siteDir, target);
    const match = resolved.replace(/\\/g, "/").match(/\/releases\/(\d{14})/);
    activeRelease = match?.[1] ?? basename(resolved);
  } catch {
    activeRelease = null;
  }

  const entries = await readdir(releasesDir, { withFileTypes: true }).catch(() => []);
  const releaseIds = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();

  return {
    activeRelease,
    releases: releaseIds.map((id) => ({ id, active: id === activeRelease })),
  };
}

export async function rollbackSiteBySlug(slug: string, releaseId: string) {
  const site = await getSiteBySlug(slug);
  const siteDir = join(config.HOSTING_ROOT, "sites", site.slug);
  const releaseDir = join(siteDir, "releases", releaseId);
  await stat(releaseDir).catch(() => {
    throw new Error(`Release ${releaseId} not found for ${slug}.`);
  });

  const deployment = await pool.query<{ id: string }>(
    "insert into deployments (site_id, status, trigger, release_id) values ($1, 'running', 'rollback', $2) returning id",
    [site.id, releaseId],
  );
  const deploymentId = deployment.rows[0].id;

  if (site.repo_subdir) {
    await runCommand("ln", ["-sfn", join(releaseDir, site.repo_subdir), join(siteDir, "current")]);
  } else {
    await runCommand("ln", ["-sfn", releaseDir, join(siteDir, "current")]);
  }

  const siteEnv = join(siteDir, "site.env");
  await ensureSiteNetworks([site.slug]);
  const up = await runCommand(
    "docker",
    ["compose", "--env-file", siteEnv, "-p", `site-${slug}`, "up", "-d", "--remove-orphans"],
    5 * 60 * 1000,
    { cwd: siteDir },
  );
  if (up.code !== 0) {
    await pool.query(
      `update deployments set status = 'failed', output = $1, finished_at = now() where id = $2`,
      [up.output.slice(-60000), deploymentId],
    );
    throw new Error(up.output || "docker compose up failed during rollback");
  }

  const health = await checkSiteHealth(site.slug, site.healthcheck_path ?? "/");
  await updateSiteHealth(site.id, health);
  const status = health.ok ? "rolled_back" : "rollback_unhealthy";
  const healthStatus = health.ok ? "healthy" : "unhealthy";

  await pool.query(
    `update deployments
     set status = $1, output = $2, finished_at = now(), health_status = $3
     where id = $4`,
    [status, `Rolled back to release ${releaseId}`, healthStatus, deploymentId],
  );

  await recordActivity({
    category: "deploy",
    action: "Rollback site",
    target: slug,
    status: health.ok ? "ok" : "error",
    detail: `release=${releaseId} health=${healthStatus}`,
  });

  if (!health.ok) {
    await sendAlert({
      level: "error",
      title: "Rollback unhealthy",
      message: `Rollback for ${slug} to ${releaseId} completed but health check failed`,
      target: slug,
      detail: formatHealthError(health),
    });
  }

  return { site, releaseId, status, health };
}

export async function getBackupStatus(): Promise<BackupStatus> {
  const backupDir = config.BACKUP_DIR;
  const logPath = join(config.HOSTING_ROOT, "logs", "backup.log");
  await mkdir(backupDir, { recursive: true });

  const names = await readdir(backupDir).catch(() => []);
  const files: BackupFileInfo[] = [];
  for (const name of names) {
    const filePath = join(backupDir, name);
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile()) {
      continue;
    }
    files.push({ name, size: info.size, modifiedAt: info.mtime });
  }
  files.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());

  // The nightly job writes one dump per database plus postgres-globals-*;
  // report the platform database's dump, falling back to any database dump.
  const isDump = (file: BackupFileInfo) =>
    file.name.startsWith("postgres-") &&
    !file.name.startsWith("postgres-globals-") &&
    (file.name.endsWith(".sql.gz") || file.name.endsWith(".dump"));
  const platformDb = (() => {
    try {
      return decodeURIComponent(new URL(config.DATABASE_URL).pathname.slice(1));
    } catch {
      return "";
    }
  })();
  const latestPostgres =
    (platformDb ? files.find((file) => isDump(file) && file.name.startsWith(`postgres-${platformDb}-`)) : undefined) ??
    files.find(isDump) ??
    null;

  const stale = !latestPostgres || Date.now() - latestPostgres.modifiedAt.getTime() > 36 * 60 * 60 * 1000;

  const backupLogTail = await readFile(logPath, "utf8")
    .then((content) => content.split("\n").slice(-40).join("\n"))
    .catch(() => "No backup log yet.");

  return { backupDir, files, latestPostgres, backupLogTail, stale };
}

/** At most one alert an hour, however often the status is looked at. */
export async function alertIfBackupStale(backup: BackupStatus) {
  if (!backup.stale) {
    return;
  }
  await sendAlert(
    {
      level: "warning",
      title: "Backup may be stale",
      message: backup.latestPostgres
        ? `Latest Postgres backup is older than 36 hours (${backup.latestPostgres.name})`
        : "No Postgres backup files found on the VPS",
      target: "postgres",
    },
    "backup-stale",
  );
}

/** Used share of the disk that holds the sites, as df reports it. */
export async function getHostingDiskUsage() {
  const info = await statfs(config.HOSTING_ROOT).catch(() => null);
  if (!info) {
    return null;
  }
  const used = info.blocks - info.bfree;
  const usable = used + info.bavail;
  return usable > 0 ? { percent: Math.ceil((used / usable) * 100), freeBytes: info.bavail * info.bsize } : null;
}

export async function getSiteRuntimeStats(): Promise<SiteRuntimeStat[]> {
  const sites = await pool.query<SiteRow>("select slug from sites order by slug");

  // One docker call for every running container instead of two per site, so
  // the observability page does not stall when there are many sites.
  const dockerStats = await runCommand(
    "docker",
    ["stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}"],
    25_000,
  );

  const byName = new Map<string, { cpuPercent: string; memoryUsage: string; memoryPercent: string }>();
  if (dockerStats.code === 0) {
    for (const line of dockerStats.output.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const [name, cpuPercent, memoryUsage, memoryPercent] = trimmed.split("|");
      if (name) {
        byName.set(name, {
          cpuPercent: cpuPercent ?? "",
          memoryUsage: memoryUsage ?? "",
          memoryPercent: memoryPercent ?? "",
        });
      }
    }
  }

  return sites.rows.map((site) => {
    const entry = byName.get(`site-${site.slug}`);
    if (!entry) {
      return { slug: site.slug, running: false, cpuPercent: null, memoryUsage: null, memoryPercent: null };
    }
    return {
      slug: site.slug,
      running: true,
      cpuPercent: entry.cpuPercent || null,
      memoryUsage: entry.memoryUsage || null,
      memoryPercent: entry.memoryPercent || null,
    };
  });
}

export async function getObservabilitySummary(): Promise<ObservabilitySummary> {
  const [sitesResult, failedDeployments, recentErrors, backup, runtimeStats, databaseStats] = await Promise.all([
    pool.query<SiteRow>("select * from sites order by slug"),
    pool.query<{
      id: string;
      slug: string;
      status: string;
      started_at: Date;
      health_status: string | null;
    }>(
      `select d.id, s.slug, d.status, d.started_at, d.health_status
       from deployments d
       join sites s on s.id = d.site_id
       where d.status in ('failed', 'rollback_unhealthy', 'rolled_back')
       order by d.started_at desc
       limit 10`,
    ),
    listActivity({ limit: 20 }),
    getBackupStatus(),
    getSiteRuntimeStats(),
    getDatabaseClusterStats(),
  ]);

  const sites = sitesResult.rows;
  const unhealthySites = sites.filter((site) => site.last_health_status === "unhealthy");
  const visitTotals: Record<string, number> = {};
  await Promise.all(
    sites.map(async (site) => {
      const visits = await getWeeklyVisits(site.slug);
      visitTotals[site.slug] = visits.recentTotal;
    }),
  );

  await alertIfBackupStale(backup);

  return {
    sites,
    unhealthySites,
    recentFailedDeployments: failedDeployments.rows,
    recentErrors: recentErrors.filter((entry) => entry.status === "error"),
    backup,
    runtimeStats,
    visitTotals,
    databaseStats,
  };
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function normalizePrivateKey(value: string) {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trimEnd() + "\n";
}
