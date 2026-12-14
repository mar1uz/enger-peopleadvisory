/**
 * Cloudflare Pages Function: /api/save
 *
 * Accepts updated content.json fields from an authenticated admin user, validates
 * the payload strictly, and commits the updated `content.json` directly to the
 * configured GitHub repository via the GitHub Contents API.
 *
 * Security model:
 * - Verifies `Origin` header matches deployment origin (CSRF defense for SameSite=None cookies).
 * - Verifies HMAC-SHA256 signed HttpOnly admin session cookie via `verifyAdminSession`.
 * - GITHUB_TOKEN is read strictly from server environment variables and NEVER sent to the browser.
 * - Rejects unexpected fields, oversized strings, or unsafe URL schemes.
 */

import { verifyAdminSession } from "./auth.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getBaseOrigin(request, env) {
  if (env.APP_URL) {
    return new URL(env.APP_URL).origin;
  }
  return new URL(request.url).origin;
}

function isSafeString(val, maxLen = 600) {
  return typeof val === "string" && val.length <= maxLen;
}

function isSafeImageUrl(val) {
  if (typeof val !== "string" || val.length === 0 || val.length > 500) return false;
  if (val.startsWith("/") && !val.startsWith("//")) return true;
  try {
    const parsed = new URL(val);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateContentPayload(input) {
  if (!input || typeof input !== "object") {
    return { valid: false, error: "Ugyldig innholdsformat." };
  }

  const { merkevare, hero, sitat, tjenester, kontakt, bunntekst } = input;
  if (!merkevare || !hero || !sitat || !tjenester || !kontakt || !bunntekst) {
    return { valid: false, error: "Mangler påkrevde seksjoner i content.json." };
  }

  if (
    !isSafeString(merkevare.navnDel1, 80) ||
    !isSafeString(merkevare.navnDel2, 80) ||
    !isSafeString(merkevare.menyKompetanse, 60) ||
    !isSafeString(merkevare.menyKontakt, 60)
  ) {
    return { valid: false, error: "Ugyldige merkevarefelt." };
  }

  if (
    !isSafeString(hero.overtekst, 140) ||
    !isSafeString(hero.overskriftLinje1, 140) ||
    !isSafeString(hero.overskriftLinje2, 140) ||
    !isSafeString(hero.undertekst, 400) ||
    !isSafeString(hero.knappTekst, 100) ||
    !isSafeImageUrl(hero.bildeUrl) ||
    !isSafeString(hero.bildeAlt, 300)
  ) {
    return { valid: false, error: "Ugyldige hero-felt." };
  }

  if (!isSafeString(sitat.tekst, 400)) {
    return { valid: false, error: "Ugyldig sitattekst." };
  }

  if (
    !isSafeString(tjenester.overtekst, 120) ||
    !isSafeString(tjenester.overskrift, 160) ||
    !Array.isArray(tjenester.kort) ||
    tjenester.kort.length !== 4
  ) {
    return { valid: false, error: "Tjenesteseksjonen må inneholde nøyaktig fire kort." };
  }

  const defaultSlugs = [
    "hr-radgivning",
    "organisasjonsutvikling",
    "lederutvikling",
    "kompetanseutvikling-og-virksomhetsstyring",
  ];

  const sanitizedKort = [];
  for (let i = 0; i < tjenester.kort.length; i++) {
    const kort = tjenester.kort[i];
    if (
      !kort ||
      !isSafeString(kort.nummer, 10) ||
      !isSafeString(kort.tittel, 140) ||
      !isSafeString(kort.beskrivelse, 800)
    ) {
      return { valid: false, error: "Ugyldig tjenestekort." };
    }

    const rawSlug = typeof kort.slug === "string" && kort.slug.trim() ? kort.slug.trim() : defaultSlugs[i];
    if (!/^[a-z0-9-]{2,80}$/.test(rawSlug)) {
      return { valid: false, error: "Ugyldig nettadresse (slug) for tjenestekort." };
    }

    let sanitizedSide;
    if (kort.side !== undefined) {
      const side = kort.side;
      if (
        !side ||
        typeof side !== "object" ||
        !isSafeString(side.ingress, 800) ||
        !Array.isArray(side.avsnitt) ||
        side.avsnitt.length < 1 ||
        side.avsnitt.length > 6 ||
        !isSafeString(side.punkterTittel, 140) ||
        !Array.isArray(side.punkter) ||
        side.punkter.length < 1 ||
        side.punkter.length > 10 ||
        !isSafeString(side.kontaktOverskrift, 200) ||
        !isSafeString(side.kontaktTekst, 500) ||
        !isSafeString(side.kontaktKnappTekst, 100)
      ) {
        return { valid: false, error: "Ugyldig innhold for tjenesteunderside." };
      }

      const sanitizedAvsnitt = [];
      for (const del of side.avsnitt) {
        if (!del || !isSafeString(del.tittel, 160) || !isSafeString(del.tekst, 1200)) {
          return { valid: false, error: "Ugyldig avsnitt på tjenesteunderside." };
        }
        sanitizedAvsnitt.push({
          tittel: del.tittel.trim(),
          tekst: del.tekst.trim(),
        });
      }

      const sanitizedPunkter = [];
      for (const punkt of side.punkter) {
        if (!isSafeString(punkt, 240)) {
          return { valid: false, error: "Ugyldig punkt i punktliste på tjenesteunderside." };
        }
        sanitizedPunkter.push(punkt.trim());
      }

      sanitizedSide = {
        ingress: side.ingress.trim(),
        avsnitt: sanitizedAvsnitt,
        punkterTittel: side.punkterTittel.trim(),
        punkter: sanitizedPunkter,
        kontaktOverskrift: side.kontaktOverskrift.trim(),
        kontaktTekst: side.kontaktTekst.trim(),
        kontaktKnappTekst: side.kontaktKnappTekst.trim(),
      };
    }

    sanitizedKort.push({
      nummer: kort.nummer.trim(),
      slug: rawSlug,
      tittel: kort.tittel.trim(),
      beskrivelse: kort.beskrivelse.trim(),
      ...(sanitizedSide ? { side: sanitizedSide } : {}),
    });
  }

  if (
    !isSafeString(kontakt.overtekst, 120) ||
    !isSafeString(kontakt.overskrift, 140) ||
    !isSafeString(kontakt.tekst, 500) ||
    !isSafeString(kontakt.epostEtikett, 60) ||
    !isSafeString(kontakt.epostAdresse, 160) ||
    !isSafeString(kontakt.epostPlassholderMerknad, 200) ||
    !isSafeString(kontakt.telefonEtikett, 60) ||
    !isSafeString(kontakt.telefonNummer, 80) ||
    !isSafeString(kontakt.telefonPlassholderMerknad, 200)
  ) {
    return { valid: false, error: "Ugyldige kontaktfelt." };
  }

  if (!isSafeString(bunntekst.slagord, 200)) {
    return { valid: false, error: "Ugyldig bunntekst." };
  }

  // Return a strictly whitelisted, cleanly shaped content object
  return {
    valid: true,
    sanitized: {
      _veiledning:
        "Rediger kun teksten mellom anførselstegnene på høyre side. Ikke endre nøkkelnavnene på venstre side.",
      merkevare: {
        navnDel1: merkevare.navnDel1.trim(),
        navnDel2: merkevare.navnDel2.trim(),
        menyKompetanse: merkevare.menyKompetanse.trim(),
        menyKontakt: merkevare.menyKontakt.trim(),
      },
      hero: {
        overtekst: hero.overtekst.trim(),
        overskriftLinje1: hero.overskriftLinje1.trim(),
        overskriftLinje2: hero.overskriftLinje2.trim(),
        undertekst: hero.undertekst.trim(),
        knappTekst: hero.knappTekst.trim(),
        bildeUrl: hero.bildeUrl.trim(),
        bildeAlt: hero.bildeAlt.trim(),
      },
      sitat: {
        tekst: sitat.tekst.trim(),
      },
      tjenester: {
        overtekst: tjenester.overtekst.trim(),
        overskrift: tjenester.overskrift.trim(),
        kort: sanitizedKort,
      },
      kontakt: {
        overtekst: kontakt.overtekst.trim(),
        overskrift: kontakt.overskrift.trim(),
        tekst: kontakt.tekst.trim(),
        epostEtikett: kontakt.epostEtikett.trim(),
        epostAdresse: kontakt.epostAdresse.trim(),
        epostPlassholderMerknad: kontakt.epostPlassholderMerknad.trim(),
        telefonEtikett: kontakt.telefonEtikett.trim(),
        telefonNummer: kontakt.telefonNummer.trim(),
        telefonPlassholderMerknad: kontakt.telefonPlassholderMerknad.trim(),
      },
      bunntekst: {
        slagord: bunntekst.slagord.trim(),
      },
    },
  };
}

function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function generateRevisionId(now = new Date()) {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `${now.toISOString()}-${hex}`;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // 1. CSRF check: enforce exact Origin header match
  const origin = request.headers.get("Origin");
  const expectedOrigin = getBaseOrigin(request, env);
  if (!origin || origin !== expectedOrigin) {
    return jsonResponse({ error: "Ugyldig opprinnelse (Origin)." }, 403);
  }

  // 2. Verify signed server-side admin session
  const adminUser = await verifyAdminSession(request, env);
  if (!adminUser) {
    return jsonResponse({ error: "Du må være logget inn som administrator for å lagre." }, 401);
  }

  // 3. Ensure server-side GitHub repository configuration exists
  const token = env.GITHUB_TOKEN;
  const owner = env.REPO_OWNER;
  const repo = env.REPO_NAME;
  const branch = env.REPO_BRANCH || "main";

  if (!token || !owner || !repo) {
    return jsonResponse(
      {
        error:
          "Serveren mangler GitHub-konfigurasjon (GITHUB_TOKEN, REPO_OWNER, REPO_NAME). Se README.md.",
      },
      500
    );
  }

  // 4. Parse and strictly validate payload
  let rawBody;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Kunne ikke lese JSON-dataene som ble sendt." }, 400);
  }

  const validation = validateContentPayload(rawBody);
  if (!validation.valid) {
    return jsonResponse({ error: validation.error }, 400);
  }

  const contentsApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/content.json`;
  const githubHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "EngerPeopleAdvisory-Admin",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  try {
    // 5. Fetch current content.json SHA from GitHub
    const getResp = await fetch(`${contentsApiUrl}?ref=${encodeURIComponent(branch)}`, {
      headers: githubHeaders,
    });

    let currentSha;
    if (getResp.ok) {
      const existingFile = await getResp.json();
      currentSha = existingFile.sha;
    } else if (getResp.status !== 404) {
      return jsonResponse(
        { error: "Kunne ikke lese gjeldende content.json fra GitHub." },
        500
      );
    }

    // 6. Stamp unique revision marker and commit updated content.json back to the repository
    const rev = generateRevisionId();
    const contentWithRev = {
      _veiledning: validation.sanitized._veiledning,
      _rev: rev,
      merkevare: validation.sanitized.merkevare,
      hero: validation.sanitized.hero,
      sitat: validation.sanitized.sitat,
      tjenester: validation.sanitized.tjenester,
      kontakt: validation.sanitized.kontakt,
      bunntekst: validation.sanitized.bunntekst,
    };
    const formattedJson = `${JSON.stringify(contentWithRev, null, 2)}\n`;
    const putPayload = {
      message: `Oppdater content.json via admin-redigering (${adminUser.login})`,
      content: encodeUtf8Base64(formattedJson),
      branch,
      ...(currentSha ? { sha: currentSha } : {}),
    };

    const putResp = await fetch(contentsApiUrl, {
      method: "PUT",
      headers: githubHeaders,
      body: JSON.stringify(putPayload),
    });

    if (!putResp.ok) {
      const status = putResp.status === 409 ? 409 : 500;
      const errMsg =
        status === 409
          ? "Filen ble endret samtidig av noen andre. Last inn siden på nytt og prøv igjen."
          : "Kunne ikke lagre endringene til GitHub. Kontroller tilgang og miljøvariabler.";
      return jsonResponse({ error: errMsg }, status);
    }

    const commitResult = await putResp.json();
    return jsonResponse({
      ok: true,
      _rev: rev,
      commitSha: commitResult?.commit?.sha || null,
      message:
        "Endringene er lagret i GitHub. Cloudflare Pages publiserer oppdateringen automatisk om kort tid.",
    });
  } catch {
    return jsonResponse({ error: "Nettverksfeil under lagring til GitHub." }, 500);
  }
}
