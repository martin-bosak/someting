import type { FastifyReply, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isActiveAdminUser, verifyAdminUser } from "./adminUsers.js";
import { config } from "./config.js";

const sessionCookieName = "someting_session";
const sessionTtlSeconds = 12 * 60 * 60;
const rememberTtlSeconds = 30 * 24 * 60 * 60;

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

export async function verifyAdminCredentials(username: string, password: string) {
  return verifyAdminUser(username, password);
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  const header = request.headers.authorization;

  if (header?.startsWith("Basic ")) {
    if (isLoginThrottled(request)) {
      return reply.code(429).header("Retry-After", "900").send("Too many failed login attempts. Try again later.");
    }

    const decoded = Buffer.from(header.slice("Basic ".length), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) {
      recordLoginFailure(request);
      return unauthorized(request, reply);
    }
    const username = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);

    if (await verifyAdminCredentials(username, password)) {
      return;
    }

    recordLoginFailure(request);
    return unauthorized(request, reply);
  }

  if (await hasValidSession(request)) {
    return;
  }

  if (request.url.startsWith("/mcp")) {
    return unauthorized(request, reply);
  }

  return reply.redirect(`/login?next=${encodeURIComponent(request.url)}`);
}

export function createSessionCookie(username: string, remember = false, secure = false) {
  const ttlSeconds = remember ? rememberTtlSeconds : sessionTtlSeconds;
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ username, expiresAt })).toString("base64url");
  const signature = sign(payload);
  return `${sessionCookieName}=${payload}.${signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${ttlSeconds}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure = false) {
  return `${sessionCookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
}

/** Caddy terminates TLS and forwards X-Forwarded-Proto; mark the cookie Secure when the browser used HTTPS. */
export function isHttpsRequest(request: FastifyRequest) {
  return request.headers["x-forwarded-proto"] === "https";
}

/**
 * Only same-origin relative paths are allowed as a post-login redirect.
 * "//host" and "/\host" are protocol-relative URLs that browsers send off-site.
 */
export function safeRedirectPath(value: unknown, fallback = "/admin") {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return fallback;
  }
  if (value.startsWith("//") || value.startsWith("/\\") || /[\r\n]/.test(value)) {
    return fallback;
  }
  return value;
}

// Failed-login throttle: after maxFailures within the window, a client is
// refused until the window passes. Keyed on the client IP Caddy forwards
// (Caddy overwrites X-Forwarded-For for untrusted clients, so the outside
// world cannot spoof it).
const failureWindowMs = 15 * 60 * 1000;
const maxFailures = 10;
const loginFailures = new Map<string, { count: number; firstAt: number }>();

function clientKey(request: FastifyRequest) {
  const forwarded = request.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  return first || request.ip;
}

export function isLoginThrottled(request: FastifyRequest) {
  const entry = loginFailures.get(clientKey(request));
  if (!entry) {
    return false;
  }
  if (Date.now() - entry.firstAt > failureWindowMs) {
    loginFailures.delete(clientKey(request));
    return false;
  }
  return entry.count >= maxFailures;
}

export function recordLoginFailure(request: FastifyRequest) {
  const key = clientKey(request);
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now - entry.firstAt > failureWindowMs) {
    loginFailures.set(key, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
  if (loginFailures.size > 10_000) {
    for (const [k, v] of loginFailures) {
      if (now - v.firstAt > failureWindowMs) loginFailures.delete(k);
    }
  }
}

export function clearLoginFailures(request: FastifyRequest) {
  loginFailures.delete(clientKey(request));
}

const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF guard for state-changing requests. Sibling subdomains of the admin host
 * count as "same-site", so SameSite=Lax alone does not stop a page on another
 * hosted site from submitting admin forms with the session cookie. Browsers
 * always send Sec-Fetch-Site and/or Origin on such requests; non-browser
 * clients (curl, MCP, the CLI) send neither and are not affected.
 */
export function isCrossOriginUnsafeRequest(request: FastifyRequest) {
  if (!unsafeMethods.has(request.method)) {
    return false;
  }

  const fetchSite = request.headers["sec-fetch-site"];
  if (typeof fetchSite === "string") {
    return fetchSite !== "same-origin" && fetchSite !== "none";
  }

  const origin = request.headers.origin;
  if (typeof origin === "string" && origin !== "") {
    try {
      return origin === "null" || new URL(origin).host !== request.headers.host;
    } catch {
      return true;
    }
  }

  return false;
}

async function hasValidSession(request: FastifyRequest) {
  const token = parseCookies(request.headers.cookie ?? "")[sessionCookieName];
  if (!token) {
    return false;
  }

  const [payload, signature] = token.split(".");
  if (!payload || !signature || !safeEqual(signature, sign(payload))) {
    return false;
  }

  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      username?: string;
      expiresAt?: number;
    };

    return (
      typeof session.username === "string" &&
      Number(session.expiresAt) > Math.floor(Date.now() / 1000) &&
      (await isActiveAdminUser(session.username))
    );
  } catch {
    return false;
  }
}

function parseCookies(header: string) {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const separator = part.indexOf("=");
        return [part.slice(0, separator), decodeURIComponent(part.slice(separator + 1))];
      }),
  );
}

function sign(payload: string) {
  return createHmac("sha256", config.SESSION_SECRET ?? config.ADMIN_PASSWORD).update(payload).digest("base64url");
}

function unauthorized(request: FastifyRequest, reply: FastifyReply) {
  return reply
    .header("WWW-Authenticate", 'Basic realm="Someting Admin"')
    .code(401)
    .send("Authentication required");
}
