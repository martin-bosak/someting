import { readFileSync } from "node:fs";
import { open, stat, statfs } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { config } from "./config.js";
import { pool } from "./db.js";
import { getBackupStatus, SYSTEM_DATABASES, type SiteRow } from "./platform.js";
import { runCommand } from "./shell.js";

const SITE_PALETTE = [
  "#5eead4",
  "#a78bfa",
  "#fb7185",
  "#38bdf8",
  "#fbbf24",
  "#34d399",
  "#f472b6",
  "#818cf8",
  "#fb923c",
  "#2dd4bf",
];

const HOURS_24 = 24;
const DAYS_7 = 7;
const LOG_TAIL_BYTES = 12 * 1024 * 1024;
const SNAPSHOT_CACHE_MS = 4000;
const HOUR_MS = 60 * 60 * 1000;
const DB_DAYS = 30;
const DB_SAMPLE_MS = 5 * 60 * 1000;
const DB_RETENTION_DAYS = 35;
const DB_ACTIVITY_CACHE_MS = 60_000;
const DB_METRICS = ["queries", "rollbacks", "rowsRead", "rowsWritten"] as const;

export type DiskMetrics = {
  used: number;
  total: number;
  available: number;
  percent: number;
  path: string;
  label: string;
};

export type HostMetrics = {
  cpuPercent: number | null;
  cpuCount: number;
  loadAvg: [number, number, number];
  memory: { used: number; total: number; available: number; percent: number };
  swap: { used: number; total: number; percent: number };
  /** Primary disk (hosting root) — kept for older clients. */
  disk: DiskMetrics;
  /** All monitored filesystems (root, Docker volume, etc.). */
  disks: DiskMetrics[];
  uptimeSec: number;
  hostname: string;
};

export type DockerOverview = {
  containers: number;
  running: number;
  paused: number;
  stopped: number;
  images: number;
  ncpu: number;
  memTotal: number | null;
};

export type ContainerStat = {
  name: string;
  slug: string | null;
  kind: "site" | "platform";
  running: boolean;
  cpuPercent: number | null;
  memoryUsage: string | null;
  memoryPercent: number | null;
  netIO: string | null;
  blockIO: string | null;
};

export type HourlyPoint = { t: number; hits: number };
export type DailyPoint = { t: number; hits: number };

export type SiteTraffic = {
  hits1h: number;
  hits24h: number;
  unique15m: number;
  unique1h: number;
  unique24h: number;
  status2xx: number;
  status4xx: number;
  status5xx: number;
  avgDurationMs: number | null;
  bytes24h: number;
  hourly: HourlyPoint[];
  daily: DailyPoint[];
};

export type MonitoredSite = {
  id: string;
  slug: string;
  name: string;
  runtime: string;
  status: string;
  health: string | null;
  color: string;
  container: ContainerStat | null;
  traffic: SiteTraffic;
};

type DbMetric = (typeof DB_METRICS)[number];

/** One array per metric, aligned with DbActivity.hours or DbActivity.days. */
export type DbMetricSeries = Record<DbMetric, number[]>;

export type DatabaseActivity = {
  name: string;
  color: string;
  connections: number;
  hourly: DbMetricSeries;
  daily: DbMetricSeries;
};

export type DbActivity = {
  timezone: string;
  sampleMinutes: number;
  /** Start of the oldest hour with data, or null before the second sample. */
  trackingSince: string | null;
  /** Hour bucket starts (epoch ms), oldest first — the last 24h incl. the current hour. */
  hours: number[];
  /** Calendar dates (YYYY-MM-DD in `timezone`), oldest first — the last 30 days incl. today. */
  days: string[];
  databases: DatabaseActivity[];
};

export type MonitoringSnapshot = {
  generatedAt: string;
  host: HostMetrics;
  docker: DockerOverview | null;
  postgresBytes: number | null;
  dbActivity: DbActivity | null;
  backup: {
    stale: boolean;
    latestName: string | null;
    latestAgeHours: number | null;
  };
  containers: ContainerStat[];
  sites: MonitoredSite[];
};

type CpuSample = { idle: number; total: number };

const DISK_CACHE_MS = 60_000;

let lastCpu: CpuSample | null = null;
let snapshotCache: { at: number; value: MonitoringSnapshot } | null = null;
let inflight: Promise<MonitoringSnapshot> | null = null;
let diskCache: { at: number; value: DiskMetrics[] } | null = null;
let diskInflight: Promise<DiskMetrics[]> | null = null;

export function colorForSiteIndex(index: number) {
  return SITE_PALETTE[index % SITE_PALETTE.length];
}

export async function getMonitoringSnapshot(force = false): Promise<MonitoringSnapshot> {
  if (!force && snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_CACHE_MS) {
    return snapshotCache.value;
  }
  if (inflight) {
    return inflight;
  }
  inflight = collectSnapshot()
    .then((value) => {
      snapshotCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

async function collectSnapshot(): Promise<MonitoringSnapshot> {
  const [host, docker, postgresBytes, dbActivity, backup, sitesResult, containers] = await Promise.all([
    collectHostMetrics(),
    collectDockerOverview(),
    collectPostgresSize(),
    getDbActivity().catch(() => null),
    getBackupStatus().catch(() => null),
    pool.query<SiteRow>("select * from sites order by slug"),
    collectContainerStats(),
  ]);

  const sites = sitesResult.rows;
  const containerBySlug = new Map(
    containers.filter((item) => item.slug).map((item) => [item.slug as string, item]),
  );

  const monitored: MonitoredSite[] = await Promise.all(
    sites.map(async (site, index) => {
      const traffic = await collectSiteTraffic(site.slug);
      return {
        id: String(site.id),
        slug: site.slug,
        name: site.name,
        runtime: site.runtime,
        status: site.status,
        health: site.last_health_status,
        color: colorForSiteIndex(index),
        container: containerBySlug.get(site.slug) ?? null,
        traffic,
      };
    }),
  );

  const latest = backup?.latestPostgres ?? null;
  const latestAgeHours =
    latest != null ? (Date.now() - latest.modifiedAt.getTime()) / (60 * 60 * 1000) : null;

  return {
    generatedAt: new Date().toISOString(),
    host,
    docker,
    postgresBytes,
    dbActivity,
    backup: {
      stale: backup?.stale ?? true,
      latestName: latest?.name ?? null,
      latestAgeHours,
    },
    containers,
    sites: monitored,
  };
}

async function collectHostMetrics(): Promise<HostMetrics> {
  const cpuCount = os.cpus().length || 1;
  const load = os.loadavg() as [number, number, number];
  const cpuPercent = await sampleCpuPercent();
  const memory = readMemory();
  const swap = readSwap();
  const disks = await collectDisks();
  const disk = disks.find((entry) => entry.path === config.HOSTING_ROOT) ?? disks[0] ?? {
    used: 0,
    total: 0,
    available: 0,
    percent: 0,
    path: config.HOSTING_ROOT,
    label: "Hosting",
  };

  return {
    cpuPercent,
    cpuCount,
    loadAvg: load,
    memory,
    swap,
    disk,
    disks,
    uptimeSec: os.uptime(),
    hostname: os.hostname(),
  };
}

async function sampleCpuPercent(): Promise<number | null> {
  if (!lastCpu) {
    lastCpu = readCpuSample();
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  const current = readCpuSample();
  if (!current) {
    return null;
  }
  const previous = lastCpu;
  lastCpu = current;
  if (!previous) {
    return null;
  }
  const idleDelta = current.idle - previous.idle;
  const totalDelta = current.total - previous.total;
  if (totalDelta <= 0) {
    return 0;
  }
  const used = 1 - idleDelta / totalDelta;
  return clampPercent(used * 100);
}

function readCpuSample(): CpuSample | null {
  try {
    const statText = readFileSync("/proc/stat", "utf8");
    const line = statText.split("\n")[0] ?? "";
    const parts = line.trim().split(/\s+/).slice(1).map(Number);
    if (parts.length >= 4 && parts.every((n) => Number.isFinite(n))) {
      const idle = parts[3] + (parts[4] ?? 0);
      const total = parts.reduce((sum, n) => sum + n, 0);
      return { idle, total };
    }
  } catch {
    // Windows / no procfs — fall through to os.cpus()
  }

  const cpus = os.cpus();
  if (!cpus.length) {
    return null;
  }
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function readMemory() {
  const meminfo = parseMeminfo();
  if (meminfo) {
    const total = meminfo.MemTotal ?? os.totalmem();
    const available = meminfo.MemAvailable ?? meminfo.MemFree ?? os.freemem();
    const used = Math.max(0, total - available);
    return {
      used,
      total,
      available,
      percent: total > 0 ? clampPercent((used / total) * 100) : 0,
    };
  }
  const total = os.totalmem();
  const available = os.freemem();
  const used = Math.max(0, total - available);
  return {
    used,
    total,
    available,
    percent: total > 0 ? clampPercent((used / total) * 100) : 0,
  };
}

function readSwap() {
  const meminfo = parseMeminfo();
  const total = meminfo?.SwapTotal ?? 0;
  const free = meminfo?.SwapFree ?? 0;
  const used = Math.max(0, total - free);
  return {
    used,
    total,
    percent: total > 0 ? clampPercent((used / total) * 100) : 0,
  };
}

let meminfoCache: { at: number; value: Record<string, number> } | null = null;

function parseMeminfo(): Record<string, number> | null {
  if (meminfoCache && Date.now() - meminfoCache.at < 1000) {
    return meminfoCache.value;
  }
  let text = "";
  try {
    text = readFileSync("/proc/meminfo", "utf8");
  } catch {
    return null;
  }
  const value: Record<string, number> = {};
  for (const line of text.split("\n")) {
    const match = line.match(/^(\w+):\s+(\d+)\s+kB/);
    if (match) {
      value[match[1]] = Number(match[2]) * 1024;
    }
  }
  meminfoCache = { at: Date.now(), value };
  return value;
}

async function readDisk(path: string, label: string): Promise<DiskMetrics> {
  try {
    const stats = await statfs(path);
    const total = Number(stats.blocks) * Number(stats.bsize);
    const available = Number(stats.bavail) * Number(stats.bsize);
    const used = Math.max(0, total - available);
    return {
      used,
      total,
      available,
      percent: total > 0 ? clampPercent((used / total) * 100) : 0,
      path,
      label,
    };
  } catch {
    return { used: 0, total: 0, available: 0, percent: 0, path, label };
  }
}

function parseDfBytes(output: string): Array<{ total: number; used: number; available: number; percent: number; mount: string }> {
  const rows: Array<{ total: number; used: number; available: number; percent: number; mount: string }> = [];
  for (const line of output.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("Filesystem")) {
      continue;
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length < 6) {
      continue;
    }
    const total = Number(parts[1]);
    const used = Number(parts[2]);
    const available = Number(parts[3]);
    const mount = parts.slice(5).join(" ");
    if (!Number.isFinite(total) || total <= 0) {
      continue;
    }
    rows.push({
      total,
      used: Number.isFinite(used) ? used : Math.max(0, total - available),
      available: Number.isFinite(available) ? available : 0,
      percent: clampPercent(((Number.isFinite(used) ? used : total - available) / total) * 100),
      mount,
    });
  }
  return rows;
}

function labelForHostMount(hostPath: string): string {
  if (hostPath === "/") {
    return "Root";
  }
  if (hostPath === "/var/lib/docker" || hostPath === "/var/lib/containerd") {
    return "Docker volume";
  }
  const volume = hostPath.match(/^\/mnt\/(HC_Volume_[^/]+)$/i);
  if (volume) {
    return `Volume ${volume[1].replace(/^HC_Volume_/i, "")}`;
  }
  return hostPath;
}

/** Only top-level disks we care about — never overlayfs/container rootfs mounts. */
function isMonitoredHostPath(hostPath: string): boolean {
  if (hostPath === "/" || hostPath === "/var/lib/docker") {
    return true;
  }
  return /^\/mnt\/HC_Volume_[^/]+$/i.test(hostPath);
}

function normalizeHostMount(mount: string): string | null {
  if (!mount.startsWith("/host")) {
    return null;
  }
  return mount === "/host" ? "/" : mount.slice("/host".length) || "/";
}

async function collectDisksFromHost(): Promise<DiskMetrics[]> {
  // Control-plane "/" is a container overlay on the Docker volume — not the VPS root.
  // Only df the two host paths we care about (avoids hundreds of overlayfs mounts).
  const result = await runCommand(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      "/:/host:ro",
      "--entrypoint",
      "df",
      "caddy:2-alpine",
      "-B1",
      "-P",
      "/host",
      "/host/var/lib/docker",
    ],
    20_000,
  );
  if (result.code !== 0) {
    return [];
  }

  const preferred: DiskMetrics[] = [];
  const seen = new Set<string>();

  for (const row of parseDfBytes(result.output)) {
    const hostPath = normalizeHostMount(row.mount);
    if (!hostPath || !isMonitoredHostPath(hostPath)) {
      continue;
    }

    const fingerprint = `${row.total}:${row.used}:${row.available}`;
    if (seen.has(fingerprint)) {
      continue;
    }
    seen.add(fingerprint);

    preferred.push({
      used: row.used,
      total: row.total,
      available: row.available,
      percent: row.percent,
      path: hostPath,
      label: labelForHostMount(hostPath),
    });
  }

  preferred.sort((a, b) => b.percent - a.percent);
  return preferred;
}

async function collectDisks(): Promise<DiskMetrics[]> {
  if (diskCache && Date.now() - diskCache.at < DISK_CACHE_MS) {
    return diskCache.value;
  }
  if (diskInflight) {
    return diskInflight;
  }

  diskInflight = (async () => {
    try {
      const fromHost = await collectDisksFromHost();
      const value =
        fromHost.length > 0
          ? fromHost
          : [await readDisk(config.HOSTING_ROOT, "Hosting")].filter((disk) => disk.total > 0);
      diskCache = { at: Date.now(), value };
      return value;
    } finally {
      diskInflight = null;
    }
  })();

  return diskInflight;
}

async function collectDockerOverview(): Promise<DockerOverview | null> {
  const result = await runCommand(
    "docker",
    [
      "info",
      "--format",
      "{{.Containers}}|{{.ContainersRunning}}|{{.ContainersPaused}}|{{.ContainersStopped}}|{{.Images}}|{{.NCPU}}|{{.MemTotal}}",
    ],
    8_000,
  );
  if (result.code !== 0) {
    return null;
  }
  const [containers, running, paused, stopped, images, ncpu, memTotal] = result.output
    .trim()
    .split("|");
  return {
    containers: Number(containers) || 0,
    running: Number(running) || 0,
    paused: Number(paused) || 0,
    stopped: Number(stopped) || 0,
    images: Number(images) || 0,
    ncpu: Number(ncpu) || 0,
    memTotal: Number(memTotal) || null,
  };
}

async function collectPostgresSize(): Promise<number | null> {
  try {
    const result = await pool.query<{ bytes: string }>("select pg_database_size(current_database()) as bytes");
    const bytes = Number(result.rows[0]?.bytes);
    return Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

type DbStatRow = {
  datname: string;
  sampled_at: Date;
  stats_reset: Date | null;
  queries: string;
  rollbacks: string;
  rows_read: string;
  rows_written: string;
};

type DbBucketRow = {
  datname: string;
  key: string;
  queries: string;
  rollbacks: string;
  rows_read: string;
  rows_written: string;
};

let dbSampling = false;
let dbActivityCache: { at: number; value: DbActivity } | null = null;

/**
 * pg_stat_database only keeps lifetime counters, so every DB_SAMPLE_MS we diff
 * them against the previous reading (db_stat_last) and add the delta to hourly
 * buckets. Call from the web server only — the MCP stdio process imports this
 * module too and must not sample.
 */
export function startDbActivitySampler() {
  const run = async () => {
    if (dbSampling) return;
    dbSampling = true;
    try {
      await sampleDbActivity();
    } catch (err) {
      console.error("[monitoring] db activity sample failed:", err instanceof Error ? err.message : err);
    } finally {
      dbSampling = false;
    }
  };
  void run();
  setInterval(run, DB_SAMPLE_MS).unref();
}

async function sampleDbActivity() {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const current = await client.query<DbStatRow>(
      `select datname, now() as sampled_at, stats_reset,
              xact_commit + xact_rollback as queries,
              xact_rollback as rollbacks,
              tup_returned as rows_read,
              tup_inserted + tup_updated + tup_deleted as rows_written
         from pg_stat_database
        where datname is not null and datname <> all($1::text[])`,
      [[...SYSTEM_DATABASES]],
    );
    const previous = await client.query<DbStatRow>("select * from db_stat_last");
    const previousByName = new Map(previous.rows.map((row) => [row.datname, row]));

    const buckets: string[] = [];
    const names: string[] = [];
    const values: Record<DbMetric, number[]> = { queries: [], rollbacks: [], rowsRead: [], rowsWritten: [] };

    for (const row of current.rows) {
      const prev = previousByName.get(row.datname);
      if (!prev) continue; // first reading of a database is only a baseline

      const now = dbCounters(row);
      const before = dbCounters(prev);
      // A stats reset (or crash recovery) zeroes the counters: everything since is new.
      const reset =
        (row.stats_reset?.getTime() ?? null) !== (prev.stats_reset?.getTime() ?? null) ||
        DB_METRICS.some((metric) => now[metric] < before[metric]);
      const delta = Object.fromEntries(
        DB_METRICS.map((metric) => [metric, reset ? now[metric] : now[metric] - before[metric]]),
      ) as Record<DbMetric, number>;
      if (DB_METRICS.every((metric) => delta[metric] === 0)) continue;

      for (const slice of hourSlices(prev.sampled_at.getTime(), row.sampled_at.getTime())) {
        buckets.push(new Date(slice.hour).toISOString());
        names.push(row.datname);
        for (const metric of DB_METRICS) {
          values[metric].push(Math.round(delta[metric] * slice.end) - Math.round(delta[metric] * slice.start));
        }
      }
    }

    if (buckets.length) {
      await client.query(
        `insert into db_activity_hourly (bucket, datname, queries, rollbacks, rows_read, rows_written)
         select * from unnest($1::timestamptz[], $2::text[], $3::bigint[], $4::bigint[], $5::bigint[], $6::bigint[])
         on conflict (bucket, datname) do update set
           queries = db_activity_hourly.queries + excluded.queries,
           rollbacks = db_activity_hourly.rollbacks + excluded.rollbacks,
           rows_read = db_activity_hourly.rows_read + excluded.rows_read,
           rows_written = db_activity_hourly.rows_written + excluded.rows_written`,
        [buckets, names, values.queries, values.rollbacks, values.rowsRead, values.rowsWritten],
      );
    }

    const rows = current.rows;
    await client.query(
      `insert into db_stat_last (datname, sampled_at, stats_reset, queries, rollbacks, rows_read, rows_written)
       select * from unnest($1::text[], $2::timestamptz[], $3::timestamptz[], $4::bigint[], $5::bigint[], $6::bigint[], $7::bigint[])
       on conflict (datname) do update set
         sampled_at = excluded.sampled_at,
         stats_reset = excluded.stats_reset,
         queries = excluded.queries,
         rollbacks = excluded.rollbacks,
         rows_read = excluded.rows_read,
         rows_written = excluded.rows_written`,
      [
        rows.map((row) => row.datname),
        rows.map((row) => row.sampled_at.toISOString()),
        rows.map((row) => row.stats_reset?.toISOString() ?? null),
        rows.map((row) => row.queries),
        rows.map((row) => row.rollbacks),
        rows.map((row) => row.rows_read),
        rows.map((row) => row.rows_written),
      ],
    );
    await client.query("delete from db_stat_last where datname <> all($1::text[])", [rows.map((row) => row.datname)]);
    await client.query(`delete from db_activity_hourly where bucket < now() - interval '${DB_RETENTION_DAYS} days'`);
    await client.query("commit");
    dbActivityCache = null;
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function dbCounters(row: Pick<DbStatRow, "queries" | "rollbacks" | "rows_read" | "rows_written">): Record<DbMetric, number> {
  return {
    queries: Number(row.queries) || 0,
    rollbacks: Number(row.rollbacks) || 0,
    rowsRead: Number(row.rows_read) || 0,
    rowsWritten: Number(row.rows_written) || 0,
  };
}

/**
 * Clock hours covered by [from, to) with the cumulative fraction of the span at
 * each slice's start/end, so a delta spread with Math.round(delta * end) -
 * Math.round(delta * start) sums back to exactly delta. Also spreads the gap
 * after control-plane downtime instead of piling it into one hour.
 */
function hourSlices(from: number, to: number) {
  const start = Math.max(from, to - DB_RETENTION_DAYS * 24 * HOUR_MS);
  if (to <= start) {
    return [{ hour: Math.floor(to / HOUR_MS) * HOUR_MS, start: 0, end: 1 }];
  }
  const slices: Array<{ hour: number; start: number; end: number }> = [];
  for (let at = start; at < to; ) {
    const hour = Math.floor(at / HOUR_MS) * HOUR_MS;
    const next = Math.min(to, hour + HOUR_MS);
    slices.push({ hour, start: (at - start) / (to - start), end: (next - start) / (to - start) });
    at = next;
  }
  return slices;
}

async function getDbActivity(): Promise<DbActivity> {
  if (dbActivityCache && Date.now() - dbActivityCache.at < DB_ACTIVITY_CACHE_MS) {
    return dbActivityCache.value;
  }
  const value = await collectDbActivity();
  dbActivityCache = { at: Date.now(), value };
  return value;
}

async function collectDbActivity(): Promise<DbActivity> {
  const timezone = config.MONITORING_TIMEZONE;
  const [live, hourly, daily, meta] = await Promise.all([
    pool.query<{ datname: string; connections: number }>(
      `select datname, numbackends as connections
         from pg_stat_database
        where datname is not null and datname <> all($1::text[])
        order by datname`,
      [[...SYSTEM_DATABASES]],
    ),
    pool.query<DbBucketRow>(
      `select datname, (extract(epoch from bucket) * 1000)::bigint::text as key,
              queries, rollbacks, rows_read, rows_written
         from db_activity_hourly
        where bucket >= date_trunc('hour', now()) - interval '${HOURS_24 - 1} hours'`,
    ),
    pool.query<DbBucketRow>(
      `select datname, to_char(bucket at time zone $1, 'YYYY-MM-DD') as key,
              sum(queries) as queries, sum(rollbacks) as rollbacks,
              sum(rows_read) as rows_read, sum(rows_written) as rows_written
         from db_activity_hourly
        where bucket >= now() - interval '${DB_DAYS + 1} days'
        group by 1, 2`,
      [timezone],
    ),
    pool.query<{ today: string; hour: string; since: Date | null }>(
      `select to_char(now() at time zone $1, 'YYYY-MM-DD') as today,
              (extract(epoch from date_trunc('hour', now())) * 1000)::bigint::text as hour,
              (select min(bucket) from db_activity_hourly) as since`,
      [timezone],
    ),
  ]);

  const currentHour = Number(meta.rows[0].hour);
  const hours = Array.from({ length: HOURS_24 }, (_, i) => currentHour - (HOURS_24 - 1 - i) * HOUR_MS);
  const days = lastDays(meta.rows[0].today, DB_DAYS);

  const databases: DatabaseActivity[] = live.rows.map((row, index) => ({
    name: row.datname,
    color: colorForSiteIndex(index),
    connections: Number(row.connections) || 0,
    hourly: emptyDbSeries(hours.length),
    daily: emptyDbSeries(days.length),
  }));
  const byName = new Map(databases.map((db) => [db.name, db]));
  fillDbSeries(hourly.rows, new Map(hours.map((t, i) => [String(t), i])), byName, "hourly");
  fillDbSeries(daily.rows, new Map(days.map((day, i) => [day, i])), byName, "daily");

  return {
    timezone,
    sampleMinutes: DB_SAMPLE_MS / 60_000,
    trackingSince: meta.rows[0].since?.toISOString() ?? null,
    hours,
    days,
    databases,
  };
}

function emptyDbSeries(length: number): DbMetricSeries {
  return {
    queries: new Array<number>(length).fill(0),
    rollbacks: new Array<number>(length).fill(0),
    rowsRead: new Array<number>(length).fill(0),
    rowsWritten: new Array<number>(length).fill(0),
  };
}

function fillDbSeries(
  rows: DbBucketRow[],
  indexByKey: Map<string, number>,
  byName: Map<string, DatabaseActivity>,
  field: "hourly" | "daily",
) {
  for (const row of rows) {
    const db = byName.get(row.datname);
    const index = indexByKey.get(row.key);
    if (!db || index == null) continue;
    const counters = dbCounters(row);
    for (const metric of DB_METRICS) {
      db[field][metric][index] = counters[metric];
    }
  }
}

/** `count` calendar dates ending at `today` (YYYY-MM-DD); UTC date math keeps DST out of it. */
function lastDays(today: string, count: number) {
  const [y, m, d] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, i) =>
    new Date(Date.UTC(y, m - 1, d - (count - 1 - i))).toISOString().slice(0, 10),
  );
}

async function collectContainerStats(): Promise<ContainerStat[]> {
  const [ps, stats] = await Promise.all([
    runCommand(
      "docker",
      ["ps", "-a", "--format", "{{.Names}}\t{{.State}}"],
      8_000,
    ),
    runCommand(
      "docker",
      [
        "stats",
        "--no-stream",
        "--format",
        "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.NetIO}}\t{{.BlockIO}}",
      ],
      20_000,
    ),
  ]);

  const statsByName = new Map<string, Omit<ContainerStat, "name" | "slug" | "kind" | "running">>();
  if (stats.code === 0) {
    for (const line of stats.output.split("\n")) {
      if (!line.trim()) continue;
      const [name, cpuPercent, memoryUsage, memoryPercent, netIO, blockIO] = line.split("\t");
      if (!name) continue;
      statsByName.set(name, {
        cpuPercent: parsePercent(cpuPercent),
        memoryUsage: memoryUsage?.trim() || null,
        memoryPercent: parsePercent(memoryPercent),
        netIO: netIO?.trim() || null,
        blockIO: blockIO?.trim() || null,
      });
    }
  }

  const containers: ContainerStat[] = [];
  if (ps.code === 0) {
    for (const line of ps.output.split("\n")) {
      if (!line.trim()) continue;
      const [name, state] = line.split("\t");
      if (!name) continue;
      const slug = name.startsWith("site-") ? name.slice("site-".length) : null;
      const extra = statsByName.get(name);
      containers.push({
        name,
        slug,
        kind: slug ? "site" : "platform",
        running: (state ?? "").toLowerCase() === "running" || extra != null,
        cpuPercent: extra?.cpuPercent ?? null,
        memoryUsage: extra?.memoryUsage ?? null,
        memoryPercent: extra?.memoryPercent ?? null,
        netIO: extra?.netIO ?? null,
        blockIO: extra?.blockIO ?? null,
      });
    }
  } else {
    for (const [name, extra] of statsByName) {
      const slug = name.startsWith("site-") ? name.slice("site-".length) : null;
      containers.push({
        name,
        slug,
        kind: slug ? "site" : "platform",
        running: true,
        ...extra,
      });
    }
  }

  containers.sort((a, b) => a.name.localeCompare(b.name));
  return containers;
}

async function collectSiteTraffic(slug: string): Promise<SiteTraffic> {
  const empty = emptyTraffic();
  const logPath = join(config.HOSTING_ROOT, "caddy", "data", `access-${slug}.log`);
  const content = await readLogTail(logPath, LOG_TAIL_BYTES);
  if (!content) {
    return empty;
  }

  const now = Date.now();
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;
  const min15 = now - 15 * 60 * 1000;
  const hour1 = now - hourMs;
  const day1 = now - dayMs;
  const day7 = now - DAYS_7 * dayMs;

  const hourly = new Array<number>(HOURS_24).fill(0);
  const daily = new Array<number>(DAYS_7).fill(0);
  const ips15 = new Set<string>();
  const ips1h = new Set<string>();
  const ips24h = new Set<string>();

  let hits1h = 0;
  let hits24h = 0;
  let status2xx = 0;
  let status4xx = 0;
  let status5xx = 0;
  let durationSum = 0;
  let durationCount = 0;
  let bytes24h = 0;

  for (const line of content.split("\n")) {
    if (!line) continue;
    const parsed = parseAccessLine(line);
    if (!parsed) continue;
    const { ts, status, ip, duration, size } = parsed;
    if (ts < day7 || ts > now + 60_000) continue;

    const dayIdx = Math.floor((now - ts) / dayMs);
    if (dayIdx >= 0 && dayIdx < DAYS_7) {
      daily[dayIdx] += 1;
    }

    if (ts >= day1) {
      hits24h += 1;
      bytes24h += size;
      const hourIdx = Math.floor((now - ts) / hourMs);
      if (hourIdx >= 0 && hourIdx < HOURS_24) {
        hourly[hourIdx] += 1;
      }
      if (ip) ips24h.add(ip);
      if (status >= 200 && status < 400) status2xx += 1;
      else if (status >= 400 && status < 500) status4xx += 1;
      else if (status >= 500) status5xx += 1;
      if (duration > 0) {
        durationSum += duration;
        durationCount += 1;
      }
    }

    if (ts >= hour1) {
      hits1h += 1;
      if (ip) ips1h.add(ip);
    }
    if (ts >= min15 && ip) {
      ips15.add(ip);
    }
  }

  const hourlySeries: HourlyPoint[] = [];
  for (let i = HOURS_24 - 1; i >= 0; i--) {
    hourlySeries.push({ t: now - (i + 1) * hourMs, hits: hourly[i] });
  }
  const dailySeries: DailyPoint[] = [];
  for (let i = DAYS_7 - 1; i >= 0; i--) {
    dailySeries.push({ t: now - (i + 1) * dayMs, hits: daily[i] });
  }

  return {
    hits1h,
    hits24h,
    unique15m: ips15.size,
    unique1h: ips1h.size,
    unique24h: ips24h.size,
    status2xx,
    status4xx,
    status5xx,
    avgDurationMs: durationCount ? (durationSum / durationCount) * 1000 : null,
    bytes24h,
    hourly: hourlySeries,
    daily: dailySeries,
  };
}

function emptyTraffic(): SiteTraffic {
  const now = Date.now();
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;
  return {
    hits1h: 0,
    hits24h: 0,
    unique15m: 0,
    unique1h: 0,
    unique24h: 0,
    status2xx: 0,
    status4xx: 0,
    status5xx: 0,
    avgDurationMs: null,
    bytes24h: 0,
    hourly: Array.from({ length: HOURS_24 }, (_, i) => ({
      t: now - (HOURS_24 - i) * hourMs,
      hits: 0,
    })),
    daily: Array.from({ length: DAYS_7 }, (_, i) => ({
      t: now - (DAYS_7 - i) * dayMs,
      hits: 0,
    })),
  };
}

function parseAccessLine(line: string) {
  const tsMatch = line.match(/"ts":\s*([0-9.]+)/);
  if (!tsMatch) return null;
  const ts = parseFloat(tsMatch[1]) * 1000;
  if (!Number.isFinite(ts)) return null;
  const statusMatch = line.match(/"status":\s*(\d+)/);
  const ipMatch = line.match(/"client_ip":"([^"]+)"/) ?? line.match(/"remote_ip":"([^"]+)"/);
  const durationMatch = line.match(/"duration":\s*([0-9.]+)/);
  const sizeMatch = line.match(/"size":\s*(\d+)/);
  return {
    ts,
    status: statusMatch ? Number(statusMatch[1]) : 0,
    ip: ipMatch?.[1] ?? "",
    duration: durationMatch ? parseFloat(durationMatch[1]) : 0,
    size: sizeMatch ? Number(sizeMatch[1]) : 0,
  };
}

async function readLogTail(path: string, maxBytes: number) {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size === 0) {
      return "";
    }
    handle = await open(path, "r");
    const start = Math.max(0, info.size - maxBytes);
    const length = info.size - start;
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const newline = text.indexOf("\n");
      if (newline !== -1) {
        text = text.slice(newline + 1);
      }
    }
    return text;
  } catch {
    return "";
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function parsePercent(value: string | undefined) {
  if (!value) return null;
  const n = Number.parseFloat(value.replace("%", "").trim());
  return Number.isFinite(n) ? n : null;
}

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}
