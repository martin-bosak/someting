import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  clearLoginFailures,
  clearSessionCookie,
  createSessionCookie,
  isHttpsRequest,
  isLoginThrottled,
  recordLoginFailure,
  safeRedirectPath,
  verifyAdminCredentials,
} from "./auth.js";
import { config } from "./config.js";
import {
  findSitesForGithubPush,
  verifyGithubSignature,
  type GithubPushEvent,
} from "./githubWebhook.js";
import {
  addDomain,
  addMailNote,
  alertIfBackupStale,
  applyPathRouteBySlug,
  applyRouteBySlug,
  createSite,
  provisionDatabase,
  deleteSiteBySlug,
  deleteSiteStorageEntry,
  deploySiteBySlug,
  execInSiteBySlug,
  getBackupStatus,
  getDatabaseOverview,
  getDeploymentLogById,
  getHostingDiskUsage,
  getSiteById,
  getSiteLogsBySlug,
  getSiteRuntimeStats,
  getWeeklyVisits,
  getDatabaseClusterStats,
  listDeploymentLogsForSite,
  listRecentDeployments,
  listSiteOverview,
  listSiteReleases,
  previewTable,
  rollbackSiteBySlug,
  listPlatformState,
  listSiteStorage,
  readDeployAuthBySlug,
  readSiteEnvBySlug,
  readSiteStorageFile,
  recreateSiteBySlug,
  restartSiteBySlug,
  startSiteBySlug,
  stopSiteBySlug,
  updateSiteMetadata,
  writeDeployAuthBySlug,
  writeSiteEnvBySlug,
  writeSiteStorageFile,
} from "./platform.js";
import {
  getGlobalGithubTokenStatus,
  removeGlobalGithubToken,
  saveGlobalGithubToken,
} from "./githubToken.js";
import { getMonitoringSnapshot } from "./monitoring.js";
import { renderMonitoringPage } from "./monitoringPage.js";
import { FAVICON_SVG } from "./favicon.js";
import { applyDnsForHostname, applyDnsForSiteSlug, applyDnsRecord } from "./dnsApply.js";
import { listDnsAttempts } from "./dnsLog.js";
import { listActivity, listActivityForSite, recordActivity, type ActivityRow } from "./activityLog.js";
import {
  addDnsDomain,
  DNS_PROVIDERS,
  listDnsDomains,
  removeDnsDomain,
} from "./dnsConfig.js";
import { renderLogin, renderMonitoringLayout } from "./ui/layout.js";
import {
  ACTIVITY_CATEGORIES,
  renderActivityPage,
  renderBackupsPage,
  renderConfigPage,
  renderDatabaseDetailPage,
  renderDatabasesPage,
  renderDeploymentLog,
  renderDeploymentsPage,
  renderDomainsPage,
  renderTablePreviewPage,
} from "./ui/platform.js";
import {
  renderDeployAuthEditor,
  renderEnvEditor,
  renderExecPage,
  renderNewSitePage,
  renderSiteDetailPage,
  renderSiteLogsPage,
  renderSitesPage,
  renderSiteSettingsPage,
  renderStoragePage,
  renderVisitsCell,
  type SiteContext,
} from "./ui/sites.js";

export async function registerRoutes(app: FastifyInstance) {
  app.get("/healthz", async () => ({ ok: true }));

  app.post("/webhooks/github", async (request, reply) => {
    const rawBody = request.rawBody;
    if (!rawBody) {
      return reply.code(400).send({ ok: false, error: "Missing request body" });
    }
    if (!config.GITHUB_WEBHOOK_SECRET) {
      return reply.code(503).send({ ok: false, error: "GITHUB_WEBHOOK_SECRET is not configured" });
    }
    const signature = request.headers["x-hub-signature-256"];
    if (!verifyGithubSignature(rawBody, typeof signature === "string" ? signature : undefined)) {
      await recordActivity({
        category: "deploy",
        action: "GitHub webhook rejected",
        status: "error",
        detail: "Invalid X-Hub-Signature-256",
      });
      return reply.code(401).send({ ok: false, error: "Invalid signature" });
    }

    const event = request.headers["x-github-event"];
    if (event !== "push") {
      return reply.send({ ok: true, ignored: true, reason: `event=${String(event)}` });
    }

    let payload: GithubPushEvent;
    try {
      payload = JSON.parse(rawBody.toString("utf8")) as GithubPushEvent;
    } catch {
      return reply.code(400).send({ ok: false, error: "Invalid JSON payload" });
    }

    const sites = await findSitesForGithubPush(payload.repository ?? {}, payload.ref ?? "");
    if (sites.length === 0) {
      await recordActivity({
        category: "deploy",
        action: "GitHub webhook ignored",
        status: "info",
        detail: `No matching site for ${payload.repository?.full_name ?? "unknown"}@${payload.ref ?? ""}`,
      });
      return reply.send({ ok: true, ignored: true, reason: "no_matching_site" });
    }

    const results = [];
    for (const site of sites) {
      try {
        const [current] = site.stopped_at ? await listSiteOverview(site.slug) : [];
        if (current?.state === "stopped") {
          results.push({ slug: site.slug, status: "skipped", reason: "site_stopped" });
          await recordActivity({
            category: "deploy",
            action: "GitHub webhook skipped",
            target: site.slug,
            status: "info",
            detail: "The site is stopped. Start or redeploy it to bring in the new commit.",
          });
          continue;
        }
        const result = await deploySiteBySlug(site.slug, {
          trigger: "github_webhook",
          expectedCommitSha: payload.head_commit?.id ?? undefined,
        });
        results.push({ slug: site.slug, status: result.status });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        results.push({ slug: site.slug, status: "error", error: message });
        await recordActivity({
          category: "deploy",
          action: "GitHub webhook deploy failed",
          target: site.slug,
          status: "error",
          detail: message,
        });
      }
    }

    return reply.send({ ok: true, deployed: results });
  });

  app.get("/favicon.svg", async (_request, reply) => {
    return reply
      .header("Cache-Control", "public, max-age=86400, immutable")
      .type("image/svg+xml; charset=utf-8")
      .send(FAVICON_SVG);
  });

  app.get("/favicon.ico", async (_request, reply) => {
    return reply.code(302).redirect("/favicon.svg");
  });

  app.get("/login", async (request, reply) => {
    const next = safeRedirectPath((request.query as { next?: unknown }).next);
    return reply.type("text/html").send(renderLogin(next));
  });

  app.post("/login", async (request, reply) => {
    const body = request.body as { username?: string; password?: string; next?: string; remember?: string };
    const next = safeRedirectPath(body.next);
    const remember = body.remember === "true" || body.remember === "on";

    if (isLoginThrottled(request)) {
      return reply.code(429).type("text/html").send(renderLogin(next, "Too many failed attempts. Try again in 15 minutes."));
    }

    if (!(await verifyAdminCredentials(body.username ?? "", body.password ?? ""))) {
      recordLoginFailure(request);
      return reply.code(401).type("text/html").send(renderLogin(next, "Invalid username or password."));
    }

    clearLoginFailures(request);
    return reply
      .header("Set-Cookie", createSessionCookie(body.username ?? "", remember, isHttpsRequest(request)))
      .redirect(next);
  });

  app.post("/logout", async (request, reply) => {
    return reply.header("Set-Cookie", clearSessionCookie(isHttpsRequest(request))).redirect("/login");
  });

  app.get("/", async (_request, reply) => reply.redirect("/admin"));

  app.get("/admin", async (_request, reply) => {
    const [sites, state, disk, backup] = await Promise.all([
      listSiteOverview(),
      listPlatformState(),
      getHostingDiskUsage(),
      getBackupStatus().catch(() => null),
    ]);
    if (backup) {
      void alertIfBackupStale(backup);
    }
    return reply.type("text/html").send(renderSitesPage(sites, state.domains, { disk, backup }));
  });

  // Merged into the Sites page; old bookmarks keep working.
  app.get("/admin/websites", async (_request, reply) => reply.redirect("/admin"));
  app.get("/admin/observability", async (_request, reply) => reply.redirect("/admin"));

  // docker stats samples for about two seconds, so the page asks for it afterwards.
  app.get("/admin/sites/live.json", async () => {
    const [sites, stats] = await Promise.all([listSiteOverview(), getSiteRuntimeStats()]);
    const bySlug = new Map(stats.map((stat) => [stat.slug, stat]));
    return {
      sites: Object.fromEntries(
        sites.map((site) => {
          const stat = bySlug.get(site.slug);
          return [
            site.slug,
            {
              state: site.state,
              cpu: stat?.cpuPercent ?? null,
              ram: stat?.memoryUsage?.split("/")[0].trim().replace(/([\d.]+)([KMG])iB/, "$1 $2B") ?? null,
              ramPercent: Number.parseFloat(stat?.memoryPercent ?? "") || 0,
            },
          ];
        }),
      ),
    };
  });

  app.get("/admin/sites/visits.json", async () => {
    const state = await listPlatformState();
    const entries = await Promise.all(
      state.sites.map(async (site) => {
        const visits = await getWeeklyVisits(site.slug);
        return [site.slug, { total: visits.recentTotal, html: renderVisitsCell(visits) }] as const;
      }),
    );
    return { sites: Object.fromEntries(entries) };
  });

  app.get("/admin/domains", async (_request, reply) => {
    return reply.type("text/html").send(await domainsPage());
  });

  app.get("/admin/sites/new", async (_request, reply) => {
    return reply.type("text/html").send(renderNewSitePage());
  });

  app.get("/admin/sites/:id/edit", async (request, reply) => {
    return reply.type("text/html").send(renderSiteSettingsPage(await siteContext(request)));
  });

  app.get("/admin/sites/:id/detail", async (request, reply) => {
    const context = await siteContext(request);
    const { slug } = context.site;
    const [visits, deployments, activity, releases] = await Promise.all([
      getWeeklyVisits(slug),
      listDeploymentLogsForSite(slug).catch(() => []),
      listActivityForSite(slug, 40).catch(() => []),
      listSiteReleases(slug).catch(() => ({ activeRelease: null, releases: [] })),
    ]);
    return reply.type("text/html").send(renderSiteDetailPage(context, visits, deployments, activity, releases));
  });

  app.post("/admin/sites/:id/update", async (request, reply) => {
    const site = await getSite(request.params);
    await updateSiteMetadata(Number(site.id), request.body);
    return reply.redirect(`/admin/sites/${site.id}/edit?saved=1`);
  });

  app.post("/admin/sites/:id/delete", async (request, reply) => {
    const site = await getSite(request.params);
    await deleteSiteBySlug(site.slug);
    return reply.redirect("/admin");
  });

  app.post("/admin/sites", async (request, reply) => {
    await createSite(request.body);
    return reply.redirect("/admin");
  });

  app.post("/admin/domains", async (request, reply) => {
    await addDomain(request.body);
    const { back, site_id } = request.body as { back?: string; site_id?: string };
    return reply.redirect(back === "site" && /^\d+$/.test(site_id ?? "") ? `/admin/sites/${site_id}/detail` : "/admin/domains");
  });

  app.post("/admin/mail-notes", async (request, reply) => {
    await addMailNote(request.body);
    return reply.redirect("/admin/domains");
  });

  app.get("/admin/config", async (_request, reply) => {
    return reply.type("text/html").send(renderConfigPage(await getGlobalGithubTokenStatus()));
  });

  app.post("/admin/config/github-token", async (request, reply) => {
    const body = request.body as { token?: string } | undefined;
    try {
      await saveGlobalGithubToken(body?.token ?? "");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).type("text/html").send(renderConfigPage(await getGlobalGithubTokenStatus(), message));
    }
    await recordActivity({ category: "system", action: "Save global GitHub token" });
    return reply.redirect("/admin/config");
  });

  app.post("/admin/config/github-token/delete", async (_request, reply) => {
    await removeGlobalGithubToken();
    await recordActivity({ category: "system", action: "Remove global GitHub token" });
    return reply.redirect("/admin/config");
  });

  app.post("/admin/config/dns-domains", async (request, reply) => {
    const body = request.body as { domain?: string; provider?: string };
    try {
      await addDnsDomain(body.domain ?? "", body.provider ?? "");
      await recordActivity({
        category: "dns",
        action: "Assign domain to provider",
        target: (body.domain ?? "").toLowerCase(),
        detail: `provider=${body.provider ?? ""}`,
      });
      return reply.redirect("/admin/domains");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).type("text/html").send(await domainsPage(message));
    }
  });

  app.post("/admin/config/dns-domains/:id/delete", async (request, reply) => {
    const raw = String((request.params as { id?: string }).id ?? "");
    if (/^\d+$/.test(raw)) {
      await removeDnsDomain(Number(raw));
      await recordActivity({
        category: "dns",
        action: "Unassign domain from provider",
        target: `dns_domain#${raw}`,
      });
    }
    return reply.redirect("/admin/domains");
  });

  // Per-provider endpoints: the Domains page cards pin the registrar, so the
  // provider comes from the URL rather than from the zone assignment.
  for (const provider of DNS_PROVIDERS) {
    app.post(provider.endpoint, async (request, reply) => {
      const body = request.body as { domain?: string; subdomain?: string; ip?: string; ttl?: string };
      try {
        const result = await applyDnsRecord({
          provider: provider.id,
          domain: body.domain ?? "",
          subdomain: body.subdomain ?? "",
          ip: body.ip,
          ttl: body.ttl ? Number(body.ttl) : undefined,
        });
        return reply.type("application/json").send({ ok: true, ...result });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return reply.code(400).type("application/json").send({ ok: false, error: message });
      }
    });
  }

  // Hostname-level apply: works out the zone and its registrar itself, so the
  // "Apply DNS" buttons next to a configured domain need no provider input.
  app.post("/admin/dns/apply", async (request, reply) => {
    const body = request.body as { hostname?: string; ip?: string; ttl?: string; slug?: string };
    try {
      const result = await applyDnsForHostname(body.hostname ?? "", {
        ip: body.ip,
        ttl: body.ttl ? Number(body.ttl) : undefined,
        siteSlug: body.slug,
      });
      return reply.type("application/json").send({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).type("application/json").send({ ok: false, error: message });
    }
  });

  app.get("/admin/dns/log.json", async (_request, reply) => {
    return reply.type("application/json").send({ attempts: listDnsAttempts() });
  });

  app.post("/admin/databases", async (request, reply) => {
    const result = await provisionDatabase(request.body);
    return reply.type("application/json").send(result);
  });

  app.get("/admin/databases", async (_request, reply) => {
    const databases = await getDatabaseClusterStats();
    return reply.type("text/html").send(renderDatabasesPage(databases));
  });

  app.get("/admin/databases/:name", async (request, reply) => {
    const name = String((request.params as { name?: string }).name ?? "");
    const overview = await getDatabaseOverview(name);
    return reply.type("text/html").send(renderDatabaseDetailPage(overview));
  });

  app.get("/admin/databases/:name/tables/:schema/:table", async (request, reply) => {
    const params = request.params as { name?: string; schema?: string; table?: string };
    const preview = await previewTable(String(params.name ?? ""), String(params.schema ?? ""), String(params.table ?? ""));
    return reply.type("text/html").send(renderTablePreviewPage(preview));
  });

  app.post("/admin/sites/:id/rollback", async (request, reply) => {
    const site = await getSite(request.params);
    const body = request.body as { release_id?: string };
    const releaseId = (body.release_id ?? "").trim();
    if (!releaseId) {
      throw new Error("release_id is required");
    }
    await rollbackSiteBySlug(site.slug, releaseId);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.get("/admin/backups", async (_request, reply) => {
    const backup = await getBackupStatus();
    return reply.type("text/html").send(renderBackupsPage(backup));
  });

  app.get("/admin/monitoring", async (_request, reply) => {
    const snapshot = await getMonitoringSnapshot();
    return reply.type("text/html").send(renderMonitoringLayout(renderMonitoringPage(snapshot)));
  });

  app.get("/admin/monitoring.json", async (_request, reply) => {
    return getMonitoringSnapshot();
  });

  app.post("/admin/sites/:id/deploy", async (request, reply) => {
    const site = await getSite(request.params);
    await deploySiteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.post("/admin/sites/:id/apply-route", async (request, reply) => {
    const site = await getSite(request.params);
    await applyRouteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  // Applies DNS for every hostname attached to the site (same scope as
  // apply-route). JSON, so the detail page can report per-hostname outcomes.
  app.post("/admin/sites/:id/apply-dns", async (request, reply) => {
    const site = await getSite(request.params);
    try {
      const result = await applyDnsForSiteSlug(site.slug);
      return reply.type("application/json").send({ ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).type("application/json").send({ ok: false, error: message });
    }
  });

  app.post("/admin/sites/:id/apply-path-route", async (request, reply) => {
    const site = await getSite(request.params);
    await applyPathRouteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.post("/admin/sites/:id/restart", async (request, reply) => {
    const site = await getSite(request.params);
    await restartSiteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.post("/admin/sites/:id/stop", async (request, reply) => {
    const site = await getSite(request.params);
    await stopSiteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.post("/admin/sites/:id/start", async (request, reply) => {
    const site = await getSite(request.params);
    await startSiteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.post("/admin/sites/:id/recreate", async (request, reply) => {
    const site = await getSite(request.params);
    await recreateSiteBySlug(site.slug);
    return reply.redirect(`/admin/sites/${site.id}/detail`);
  });

  app.get("/admin/sites/:id/exec", async (request, reply) => {
    return reply.type("text/html").send(renderExecPage(await siteContext(request), null));
  });

  app.post("/admin/sites/:id/exec", async (request, reply) => {
    const context = await siteContext(request);
    const command = ((request.body as { command?: string }).command ?? "").trim();
    if (!command) {
      return reply.type("text/html").send(renderExecPage(context, { command: "", exitCode: null, output: "Command is required." }));
    }
    try {
      const result = await execInSiteBySlug(context.site.slug, command);
      return reply.type("text/html").send(renderExecPage(context, result));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.type("text/html").send(renderExecPage(context, { command, exitCode: null, output: message }));
    }
  });

  app.get("/admin/sites/:id/logs", async (request, reply) => {
    const context = await siteContext(request);
    const logs = await getSiteLogsBySlug(context.site.slug, 500).catch((err) => (err instanceof Error ? err.message : String(err)));
    if (!String(request.headers.accept ?? "").includes("text/html")) {
      return reply.type("text/plain").send(logs);
    }
    return reply.type("text/html").send(renderSiteLogsPage(context, logs));
  });

  app.get("/admin/deployments", async (request, reply) => {
    const failedOnly = (request.query as { show?: string }).show === "failed";
    const deployments = await listRecentDeployments({ failedOnly });
    return reply.type("text/html").send(renderDeploymentsPage(deployments, failedOnly));
  });

  app.get("/admin/logs", async (request, reply) => {
    const query = request.query as { category?: string };
    const category = ACTIVITY_CATEGORIES.includes(query.category as any)
      ? (query.category as ActivityRow["category"])
      : undefined;
    const entries = await listActivity({ limit: 300, category });
    return reply.type("text/html").send(renderActivityPage(entries, category));
  });

  app.get("/admin/logs.json", async (request, reply) => {
    const query = request.query as { category?: string };
    const category = ACTIVITY_CATEGORIES.includes(query.category as any)
      ? (query.category as ActivityRow["category"])
      : undefined;
    const entries = await listActivity({ limit: 300, category });
    return reply.type("application/json").send({ entries });
  });

  app.get("/admin/deployments/:id/logs", async (request, reply) => {
    const id = Number((request.params as { id?: string }).id);
    const deployment = await getDeploymentLogById(id);
    return reply.type("text/html").send(renderDeploymentLog(deployment));
  });

  app.get("/admin/sites/:id/env", async (request, reply) => {
    const context = await siteContext(request);
    const contents = await readSiteEnvBySlug(context.site.slug);
    return reply.type("text/html").send(renderEnvEditor(context, contents));
  });

  app.post("/admin/sites/:id/env", async (request, reply) => {
    const site = await getSite(request.params);
    const body = request.body as { contents?: string };
    await writeSiteEnvBySlug(site.slug, body.contents ?? "");
    return reply.redirect(`/admin/sites/${site.id}/env?saved=1`);
  });

  app.get("/admin/sites/:id/storage", async (request, reply) => {
    const context = await siteContext(request);
    const { site } = context;
    const query = request.query as { path?: string; file?: string };
    const subPath = typeof query.path === "string" ? query.path : "";
    const listing = await listSiteStorage(site.slug, subPath);

    let openFile: { path: string; contents: string } | null = null;
    if (typeof query.file === "string" && query.file) {
      try {
        openFile = { path: query.file, contents: await readSiteStorageFile(site.slug, query.file) };
      } catch (err) {
        openFile = { path: query.file, contents: `# Could not read file: ${err instanceof Error ? err.message : String(err)}` };
      }
    }

    return reply.type("text/html").send(renderStoragePage(context, subPath, listing.entries, openFile));
  });

  app.post("/admin/sites/:id/storage/write", async (request, reply) => {
    const site = await getSite(request.params);
    const body = request.body as { path?: string; contents?: string; dir?: string };
    await writeSiteStorageFile(site.slug, body.path ?? "", body.contents ?? "");
    return reply.redirect(`/admin/sites/${site.id}/storage${body.dir ? `?path=${encodeURIComponent(body.dir)}` : ""}`);
  });

  app.post("/admin/sites/:id/storage/delete", async (request, reply) => {
    const site = await getSite(request.params);
    const body = request.body as { path?: string; dir?: string };
    await deleteSiteStorageEntry(site.slug, body.path ?? "");
    return reply.redirect(`/admin/sites/${site.id}/storage${body.dir ? `?path=${encodeURIComponent(body.dir)}` : ""}`);
  });

  app.get("/admin/sites/:id/deploy-auth", async (request, reply) => {
    const context = await siteContext(request);
    const auth = await readDeployAuthBySlug(context.site.slug);
    return reply.type("text/html").send(renderDeployAuthEditor(context, auth));
  });

  app.post("/admin/sites/:id/deploy-auth", async (request, reply) => {
    const site = await getSite(request.params);
    await writeDeployAuthBySlug(site.slug, request.body);
    return reply.redirect(`/admin/sites/${site.id}/deploy-auth?saved=1`);
  });
}

async function getSite(params: unknown) {
  const raw = String((params as { id?: string }).id ?? "");
  if (!/^\d+$/.test(raw)) {
    throw new Error("Site not found");
  }
  const id = Number(raw);
  return getSiteById(id);
}

/** What every page of one site shows in its header. */
async function siteContext(request: FastifyRequest): Promise<SiteContext> {
  const { slug } = await getSite(request.params);
  const [[site], state] = await Promise.all([listSiteOverview(slug), listPlatformState()]);
  if (!site) {
    throw new Error("Site not found");
  }
  return {
    site,
    domains: state.domains.filter((domain) => domain.site_id === site.id),
    saved: (request.query as { saved?: string }).saved === "1",
  };
}

async function domainsPage(error = "") {
  const [state, zones] = await Promise.all([listPlatformState(), listDnsDomains()]);
  const sites = [...state.sites].sort((a, b) => a.slug.localeCompare(b.slug));
  return renderDomainsPage(sites, state.domains, zones, state.mailNotes, listDnsAttempts(), error);
}
