import Fastify from "fastify";
import formbody from "@fastify/formbody";
import { Readable } from "node:stream";
import { ensureConfiguredAdminUser } from "./adminUsers.js";
import { isCrossOriginUnsafeRequest, requireAdmin } from "./auth.js";
import { config } from "./config.js";
import { migrate, pool } from "./db.js";
import { registerMcpHttpRoutes } from "./mcpHttp.js";
import { startDbActivitySampler } from "./monitoring.js";
import { ensureSiteNetworks, hardenDatabaseAccess, startSiteNetworkReconciler } from "./platform.js";
import { registerRoutes } from "./routes.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

const app = Fastify({
  logger: true,
});

await app.register(formbody);

// GitHub caps webhook payloads at 25 MB; push events are far smaller. The raw
// body is buffered here (before Fastify's own bodyLimit runs) so the HMAC can
// be checked, so the size has to be enforced here too or an unauthenticated
// caller could stream an unbounded body into memory.
const maxWebhookBodyBytes = 5 * 1024 * 1024;

class PayloadTooLargeError extends Error {
  statusCode = 413;
  constructor() {
    super("Payload too large");
  }
}

app.addHook("preParsing", async (request, _reply, payload) => {
  const pathOnly = request.url.split("?")[0] ?? "";
  if (pathOnly !== "/webhooks/github" || request.method !== "POST") {
    return payload;
  }

  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxWebhookBodyBytes) {
    throw new PayloadTooLargeError();
  }

  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of payload as AsyncIterable<Buffer>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += buffer.length;
    if (received > maxWebhookBodyBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks);
  request.rawBody = raw;
  return Readable.from(raw);
});

app.addHook("preHandler", async (request, reply) => {
  const pathOnly = request.url.split("?")[0] ?? "";

  if (pathOnly === "/webhooks/github") {
    return; // authenticated by its HMAC signature, called server-to-server
  }
  if (isCrossOriginUnsafeRequest(request)) {
    return reply.code(403).send("Cross-site request blocked.");
  }
  if (pathOnly === "/healthz" || pathOnly === "/login") {
    return;
  }
  if (pathOnly === "/favicon.svg" || pathOnly === "/favicon.ico") {
    return;
  }

  return requireAdmin(request, reply);
});

// Baseline browser hardening for every admin page. The admin UI is never meant
// to be framed (clickjacking) or content-sniffed.
app.addHook("onSend", async (request, reply, payload) => {
  if (request.headers["x-forwarded-proto"] === "https" && !reply.hasHeader("Strict-Transport-Security")) {
    reply.header("Strict-Transport-Security", "max-age=31536000");
  }
  if (!reply.hasHeader("X-Frame-Options")) reply.header("X-Frame-Options", "DENY");
  if (!reply.hasHeader("Content-Security-Policy")) reply.header("Content-Security-Policy", "frame-ancestors 'none'");
  if (!reply.hasHeader("X-Content-Type-Options")) reply.header("X-Content-Type-Options", "nosniff");
  if (!reply.hasHeader("Referrer-Policy")) reply.header("Referrer-Policy", "same-origin");
  return payload;
});

app.setErrorHandler((error, _request, reply) => {
  app.log.error(error);
  const statusCode = (error as { statusCode?: number }).statusCode;
  const code = typeof statusCode === "number" && statusCode >= 400 && statusCode < 500 ? statusCode : 500;
  reply.code(code).send(error instanceof Error ? error.message : "Unexpected error");
});

await migrate();
await ensureConfiguredAdminUser();
try {
  const hardened = await hardenDatabaseAccess();
  if (hardened.length > 0) {
    app.log.info({ databases: hardened }, "Revoked PUBLIC connect/temp on databases");
  }
} catch (err) {
  app.log.error({ err }, "Could not restrict database access");
}
try {
  const changes = await ensureSiteNetworks();
  if (changes.length > 0) {
    app.log.info({ changes }, "Site networks reconciled");
  }
} catch (err) {
  app.log.error({ err }, "Could not reconcile site networks");
}
startSiteNetworkReconciler(
  (err) => app.log.error({ err }, "Site network reconcile failed"),
  (changes) => app.log.warn({ changes }, "Site networks re-attached"),
);
startDbActivitySampler();
await registerMcpHttpRoutes(app);
await registerRoutes(app);

const shutdown = async () => {
  await app.close();
  await pool.end();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: "0.0.0.0", port: config.PORT });
