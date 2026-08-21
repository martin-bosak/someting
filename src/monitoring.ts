import { readFileSync } from "node:fs";
import { open, stat, statfs } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { config } from "./config.js";
import { pool } from "./db.js";
import { getBackupStatus, type SiteRow } from "./platform.js";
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

export type HostMetrics = {
  cpuPercent: number | null;
  cpuCount: number;
  loadAvg: [number, number, number];
  memory: { used: number; total: number; available: number; percent: number };
  swap: { used: number; total: number; percent: number };
  disk: { used: number; total: number; available: number; percent: number; path: string };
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

export type MonitoringSnapshot = {
  generatedAt: string;
  host: HostMetrics;
  docker: DockerOverview | null;
  postgresBytes: number | null;
  backup: {
    stale: boolean;
    latestName: string | null;
    latestAgeHours: number | null;
  };
  containers: ContainerStat[];
  sites: MonitoredSite[];
};

type CpuSample = { idle: number; total: number };

let lastCpu: CpuSample | null = null;
let snapshotCache: { at: number; value: MonitoringSnapshot } | null = null;
let inflight: Promise<MonitoringSnapshot> | null = null;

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
  const [host, docker, postgresBytes, backup, sitesResult, containers] = await Promise.all([
    collectHostMetrics(),
    collectDockerOverview(),
    collectPostgresSize(),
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
  const disk = await readDisk(config.HOSTING_ROOT);

  return {
    cpuPercent,
    cpuCount,
    loadAvg: load,
    memory,
    swap,
    disk,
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

async function readDisk(path: string) {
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
    };
  } catch {
    return { used: 0, total: 0, available: 0, percent: 0, path };
  }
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
