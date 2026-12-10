/**
 * Cloudflare Pages Function: /api/login
 *
 * Authenticates admin users with username + password verified strictly server-side
 * against Cloudflare Pages encrypted environment variables:
 *   - ADMIN_USERNAME
 *   - ADMIN_PASSWORD
 *
 * Security model:
 * - Credentials are never stored in code or the repository.
 * - Origin header is verified against the deployment origin.
 * - Both username and password are always compared using constant-time HMAC-SHA-256
 *   comparison (preventing timing and length side channels).
 * - Always returns one generic error message ("Feil brukernavn eller passord.") on
 *   invalid credentials — never reveals whether the username or password was wrong.
 * - Rate limiting: after 5 failed attempts from the same IP within 15 minutes,
 *   further attempts from that IP are blocked for 15 minutes (429 Too Many Requests).
 * - On success, issues the exact same HMAC-SHA-256 signed HttpOnly session cookie
 *   (`enger_admin_session`) used by the GitHub OAuth flow.
 */

import {
  createAdminSessionCookie,
  getBaseOrigin,
  timingSafeEqualStrings,
} from "./auth.js";

const GENERIC_AUTH_ERROR = "Feil brukernavn eller passord.";
const MAX_FAILED_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const BLOCK_DURATION_MS = 15 * 60 * 1000; // 15 minutes
const MAX_TRACKED_IPS = 2000;
const MAX_CREDENTIAL_LENGTH = 256;

// In-memory rate limit store (persists per Worker isolate and in local dev/tests)
const rateLimitStore = new Map();

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function getClientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff && xff.trim()) return xff.split(",")[0].trim();
  return "unknown";
}

function pruneStore(now) {
  if (rateLimitStore.size < MAX_TRACKED_IPS) return;
  for (const [ip, record] of rateLimitStore.entries()) {
    const activeFailures = record.failures.filter((ts) => now - ts < WINDOW_MS);
    if (record.blockedUntil <= now && activeFailures.length === 0) {
      rateLimitStore.delete(ip);
    }
  }
}

async function getEdgeCacheKey(ip) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`rl:${ip}`));
  const hashHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    ""
  );
  return new Request(`https://rate-limit.enger.internal/login/${hashHex}`);
}

async function readRateLimitRecord(ip, now) {
  let record = rateLimitStore.get(ip) || null;

  // Also check Cloudflare edge Cache API when running on Cloudflare Pages
  if (!record && typeof caches !== "undefined" && caches?.default) {
    try {
      const cacheKey = await getEdgeCacheKey(ip);
      const cached = await caches.default.match(cacheKey);
      if (cached) {
        const parsed = await cached.json();
        if (parsed && Array.isArray(parsed.failures) && typeof parsed.blockedUntil === "number") {
          record = parsed;
          rateLimitStore.set(ip, record);
        }
      }
    } catch {
      // Edge cache unavailable in this runtime — rely on isolate memory store
    }
  }

  if (!record) {
    return { failures: [], blockedUntil: 0 };
  }

  const activeFailures = record.failures.filter((ts) => now - ts < WINDOW_MS);
  const blockedUntil = record.blockedUntil > now ? record.blockedUntil : 0;
  return { failures: activeFailures, blockedUntil };
}

async function writeRateLimitRecord(ip, record) {
  rateLimitStore.set(ip, record);
  if (typeof caches !== "undefined" && caches?.default) {
    try {
      const cacheKey = await getEdgeCacheKey(ip);
      const resp = new Response(JSON.stringify(record), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `max-age=${Math.ceil(BLOCK_DURATION_MS / 1000)}`,
        },
      });
      await caches.default.put(cacheKey, resp);
    } catch {
      // Ignore edge cache write failures outside Cloudflare Workers
    }
  }
}

async function clearRateLimitRecord(ip) {
  rateLimitStore.delete(ip);
  if (typeof caches !== "undefined" && caches?.default) {
    try {
      const cacheKey = await getEdgeCacheKey(ip);
      await caches.default.delete(cacheKey);
    } catch {
      // Ignore edge cache delete failures outside Cloudflare Workers
    }
  }
}

export function resetRateLimitStore() {
  rateLimitStore.clear();
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const now = typeof context.now === "number" ? context.now : Date.now();

  // 1. CSRF check: enforce exact Origin header match
  const origin = request.headers.get("Origin");
  const expectedOrigin = getBaseOrigin(request, env);
  if (!origin || origin !== expectedOrigin) {
    return jsonResponse({ error: "Ugyldig opprinnelse (Origin)." }, 403);
  }

  // 2. Check IP rate limit before inspecting credentials
  pruneStore(now);
  const clientIp = getClientIp(request);
  const record = await readRateLimitRecord(clientIp, now);

  if (record.blockedUntil > now) {
    const remainingSeconds = Math.max(1, Math.ceil((record.blockedUntil - now) / 1000));
    const remainingMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
    return jsonResponse(
      {
        error: `For mange mislykkede innloggingsforsøk. Prøv igjen om ${remainingMinutes} ${remainingMinutes === 1 ? "minutt" : "minutter"}.`,
      },
      429,
      { "Retry-After": String(remainingSeconds) }
    );
  }

  // 3. Parse JSON body safely
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: GENERIC_AUTH_ERROR }, 401);
  }

  const submittedUser = typeof body?.username === "string" ? body.username : "";
  const submittedPass = typeof body?.password === "string" ? body.password : "";

  const expectedUser = typeof env.ADMIN_USERNAME === "string" ? env.ADMIN_USERNAME : "";
  const expectedPass = typeof env.ADMIN_PASSWORD === "string" ? env.ADMIN_PASSWORD : "";

  const hasConfiguredCredentials = expectedUser.length > 0 && expectedPass.length > 0;
  const withinBounds =
    submittedUser.length > 0 &&
    submittedPass.length > 0 &&
    submittedUser.length <= MAX_CREDENTIAL_LENGTH &&
    submittedPass.length <= MAX_CREDENTIAL_LENGTH;

  // Always compare both values in constant time (no short-circuiting)
  const [userMatches, passMatches] = await Promise.all([
    timingSafeEqualStrings(submittedUser, expectedUser),
    timingSafeEqualStrings(submittedPass, expectedPass),
  ]);

  const authenticated = hasConfiguredCredentials && withinBounds && userMatches && passMatches;

  if (!authenticated) {
    const updatedFailures = [...record.failures, now];
    const shouldBlock = updatedFailures.length >= MAX_FAILED_ATTEMPTS;
    await writeRateLimitRecord(clientIp, {
      failures: shouldBlock ? [] : updatedFailures,
      blockedUntil: shouldBlock ? now + BLOCK_DURATION_MS : 0,
    });
    return jsonResponse({ error: GENERIC_AUTH_ERROR }, 401);
  }

  // 4. Success: clear rate limit state and issue the exact same signed HttpOnly session cookie
  await clearRateLimitRecord(clientIp);
  const sessionCookie = await createAdminSessionCookie(expectedUser, "password", request, env);

  return jsonResponse(
    {
      ok: true,
      user: { login: expectedUser, method: "password" },
    },
    200,
    {
      "Set-Cookie": sessionCookie,
    }
  );
}
