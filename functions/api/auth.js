/**
 * Cloudflare Pages Function: /api/auth
 *
 * Handles GitHub OAuth 2.0 login, callback code exchange, session status checks,
 * and logout strictly server-side.
 *
 * Security model:
 * - GITHUB_CLIENT_SECRET never leaves the Cloudflare Worker runtime.
 * - CSRF protection binds a signed `state` token to an HttpOnly nonce cookie
 *   (`enger_oauth_nonce`) using Web Crypto HMAC-SHA256 + timing-safe comparison.
 * - Admin authorization restricts login to `ALLOWED_GITHUB_USERS` (comma-separated)
 *   or defaults strictly to `REPO_OWNER` so arbitrary GitHub users cannot edit content.
 * - Sessions are stored in an HMAC-SHA256 signed HttpOnly cookie (`enger_admin_session`),
 *   containing only the GitHub username and expiry — never the GitHub access token.
 * - All cookie-authenticated mutations (logout) verify the `Origin` header.
 */

const SESSION_COOKIE = "enger_admin_session";
const NONCE_COOKIE = "enger_oauth_nonce";
const SESSION_TTL_SECONDS = 60 * 60 * 8; // 8 hours
const STATE_TTL_SECONDS = 60 * 10; // 10 minutes

const encoder = new TextEncoder();

function base64UrlEncode(bytes) {
  let binary = "";
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Constant-time string comparison via HMAC-SHA-256 with a fresh ephemeral key so
 * neither content nor length leaks via timing side channels.
 */
export async function timingSafeEqualStrings(a, b) {
  const strA = typeof a === "string" ? a : "";
  const strB = typeof b === "string" ? b : "";
  const ephemeralKeyBytes = new Uint8Array(32);
  crypto.getRandomValues(ephemeralKeyBytes);
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    ephemeralKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const [macA, macB] = await Promise.all([
    crypto.subtle.sign("HMAC", hmacKey, encoder.encode(strA)),
    crypto.subtle.sign("HMAC", hmacKey, encoder.encode(strB)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(macA), new Uint8Array(macB));
}

function randomHex(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function getSigningKey(env, purpose) {
  const rawSecret = env.SESSION_SECRET || env.GITHUB_CLIENT_SECRET || env.ADMIN_PASSWORD;
  if (!rawSecret) {
    throw new Error(
      "Missing server signing secret (SESSION_SECRET, GITHUB_CLIENT_SECRET, or ADMIN_PASSWORD)."
    );
  }
  const derivedMaterial = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`${purpose}:${rawSecret}`)
  );
  return crypto.subtle.importKey(
    "raw",
    derivedMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

export async function signPayload(payloadObj, env, purpose) {
  const key = await getSigningKey(env, purpose);
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payloadObj)));
  const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuffer));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySignedPayload(token, env, purpose) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  try {
    const key = await getSigningKey(env, purpose);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64))
    );
    const actualSig = base64UrlDecode(sigB64);
    if (!timingSafeEqualBytes(expectedSig, actualSig)) return null;
    const json = new TextDecoder().decode(base64UrlDecode(payloadB64));
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  cookieHeader.split(";").forEach((part) => {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) return;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (key) map[key] = decodeURIComponent(val);
  });
  return map;
}

export function buildCookie(name, value, { maxAge, path = "/", secure = true }) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`,
    "HttpOnly",
    secure ? "Secure" : "",
    secure ? "SameSite=None" : "SameSite=Lax",
    secure ? "Partitioned" : "",
  ].filter(Boolean);
  return attrs.join("; ");
}

export function getBaseOrigin(request, env) {
  if (env.APP_URL) {
    return new URL(env.APP_URL).origin;
  }
  return new URL(request.url).origin;
}

export function isHttpsRequest(request, env) {
  const url = new URL(request.url);
  return url.protocol === "https:" || Boolean(env.APP_URL?.startsWith("https://"));
}

export async function createAdminSessionCookie(login, method, request, env) {
  const sessionExp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const sessionToken = await signPayload(
    { login, method, exp: sessionExp },
    env,
    "enger-admin-session-v1"
  );
  return buildCookie(SESSION_COOKIE, sessionToken, {
    maxAge: SESSION_TTL_SECONDS,
    path: "/",
    secure: isHttpsRequest(request, env),
  });
}

function isAllowedUser(githubLogin, env) {
  if (!githubLogin) return false;
  const normalized = githubLogin.toLowerCase();
  if (env.ALLOWED_GITHUB_USERS) {
    const list = env.ALLOWED_GITHUB_USERS.split(",")
      .map((u) => u.trim().toLowerCase())
      .filter(Boolean);
    return list.includes(normalized);
  }
  // Safe default: only the configured repository owner can edit content.
  if (env.REPO_OWNER) {
    return normalized === env.REPO_OWNER.trim().toLowerCase();
  }
  return false;
}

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

function renderCallbackHtml(success, dataOrError) {
  const payload = success
    ? { type: "OAUTH_AUTH_SUCCESS", user: dataOrError }
    : { type: "OAUTH_AUTH_ERROR", error: dataOrError || "Innlogging feilet." };
  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const message = success
    ? "Innlogging fullført. Vinduet lukkes automatisk."
    : "Innlogging ble avbrutt eller feilet. Du kan lukke dette vinduet.";

  return `<!doctype html>
<html lang="nb">
  <head><meta charset="utf-8" /><title>GitHub-innlogging</title></head>
  <body style="font-family: sans-serif; padding: 2rem; background: #0d1117; color: #f2efe9;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = "/";
        }
      })();
    </script>
    <p>${message}</p>
  </body>
</html>`;
}

export async function verifyAdminSession(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const sessionToken = cookies[SESSION_COOKIE];
  const session = await verifySignedPayload(sessionToken, env, "enger-admin-session-v1");
  if (!session || !session.login) return null;

  if (session.method === "password") {
    if (
      typeof env.ADMIN_USERNAME !== "string" ||
      env.ADMIN_USERNAME.length === 0 ||
      typeof env.ADMIN_PASSWORD !== "string" ||
      env.ADMIN_PASSWORD.length === 0
    ) {
      return null;
    }
    const matchesAdminUser = await timingSafeEqualStrings(session.login, env.ADMIN_USERNAME);
    return matchesAdminUser ? { login: session.login, method: "password" } : null;
  }

  if (!isAllowedUser(session.login, env)) return null;
  return { login: session.login, method: "github" };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  const isHttps = url.protocol === "https:" || Boolean(env.APP_URL?.startsWith("https://"));

  // 1. Check current admin session status
  if (action === "status") {
    try {
      const user = await verifyAdminSession(request, env);
      return jsonResponse({ authenticated: Boolean(user), user });
    } catch {
      return jsonResponse({ authenticated: false, user: null });
    }
  }

  // 2. Start GitHub OAuth flow (returns authorize URL + sets CSRF nonce cookie)
  if (action === "url") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return jsonResponse(
        {
          error:
            "GitHub OAuth er ikke konfigurert ennå. Sett GITHUB_CLIENT_ID og GITHUB_CLIENT_SECRET i Cloudflare Pages.",
        },
        500
      );
    }

    const nonce = randomHex(24);
    const exp = Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS;
    const signedState = await signPayload({ nonce, exp }, env, "enger-oauth-state-v1");
    const callbackUrl = `${getBaseOrigin(request, env)}/api/auth`;

    const params = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: callbackUrl,
      scope: "read:user",
      state: signedState,
    });

    return jsonResponse(
      { url: `https://github.com/login/oauth/authorize?${params.toString()}` },
      200,
      {
        "Set-Cookie": buildCookie(NONCE_COOKIE, nonce, {
          maxAge: STATE_TTL_SECONDS,
          path: "/api/auth",
          secure: isHttps,
        }),
      }
    );
  }

  // 3. Handle GitHub OAuth callback (?code=...&state=...)
  if (code || oauthError) {
    const clearNonceHeader = buildCookie(NONCE_COOKIE, "", {
      maxAge: 0,
      path: "/api/auth",
      secure: isHttps,
    });

    if (oauthError || !code || !state) {
      return new Response(renderCallbackHtml(false, oauthError || "Ugyldig svar fra GitHub."), {
        status: 400,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie": clearNonceHeader,
        },
      });
    }

    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return new Response(renderCallbackHtml(false, "Serveren mangler GitHub OAuth-nøkler."), {
        status: 500,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie": clearNonceHeader,
        },
      });
    }

    const cookies = parseCookies(request.headers.get("Cookie"));
    const cookieNonce = cookies[NONCE_COOKIE];
    const verifiedState = await verifySignedPayload(state, env, "enger-oauth-state-v1");

    if (
      !verifiedState ||
      !cookieNonce ||
      !timingSafeEqualBytes(encoder.encode(verifiedState.nonce), encoder.encode(cookieNonce))
    ) {
      return new Response(
        renderCallbackHtml(false, "Ugyldig eller utløpt sikkerhetstoken (state). Prøv igjen."),
        {
          status: 400,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": clearNonceHeader,
          },
        }
      );
    }

    try {
      const callbackUrl = `${getBaseOrigin(request, env)}/api/auth`;
      const tokenResp = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "EngerPeopleAdvisory-Admin",
        },
        body: new URLSearchParams({
          client_id: env.GITHUB_CLIENT_ID,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: callbackUrl,
        }),
      });

      const tokenData = await tokenResp.json();
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || "Token-utveksling feilet");
      }

      // Fetch GitHub identity to verify this user is authorized to edit the site
      const userResp = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "EngerPeopleAdvisory-Admin",
        },
      });

      const userData = await userResp.json();
      if (!userResp.ok || !userData.login) {
        throw new Error("Kunne ikke hente brukerprofil fra GitHub.");
      }

      if (!isAllowedUser(userData.login, env)) {
        return new Response(
          renderCallbackHtml(
            false,
            "Denne GitHub-kontoen har ikke redigeringstilgang til denne nettsiden."
          ),
          {
            status: 403,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Set-Cookie": clearNonceHeader,
            },
          }
        );
      }

      const sessionCookieHeader = await createAdminSessionCookie(
        userData.login,
        "github",
        request,
        env
      );

      const headers = new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      headers.append("Set-Cookie", clearNonceHeader);
      headers.append("Set-Cookie", sessionCookieHeader);

      return new Response(renderCallbackHtml(true, { login: userData.login, method: "github" }), {
        status: 200,
        headers,
      });
    } catch {
      return new Response(
        renderCallbackHtml(false, "Innlogging med GitHub feilet. Prøv igjen."),
        {
          status: 500,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": clearNonceHeader,
          },
        }
      );
    }
  }

  return jsonResponse({ error: "Ukjent forespørsel." }, 400);
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const isHttps = url.protocol === "https:" || Boolean(env.APP_URL?.startsWith("https://"));

  // CSRF check: verify Origin matches this deployment
  const origin = request.headers.get("Origin");
  const expectedOrigin = getBaseOrigin(request, env);
  if (!origin || origin !== expectedOrigin) {
    return jsonResponse({ error: "Ugyldig opprinnelse (Origin)." }, 403);
  }

  if (action === "logout") {
    return jsonResponse(
      { ok: true },
      200,
      {
        "Set-Cookie": buildCookie(SESSION_COOKIE, "", {
          maxAge: 0,
          path: "/",
          secure: isHttps,
        }),
      }
    );
  }

  return jsonResponse({ error: "Ukjent handling." }, 400);
}
