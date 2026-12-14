import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  SERVICE_SLUGS,
  calculateDeployBuildProgress,
  calculateScrollProgress,
  formatDeployDuration,
  loadContentJson,
  resolveInitialTheme,
  resolveLiveContentUrl,
  resolveLocalAssetExists,
  resolveServiceIndexFromHash,
} from './landingPage';
// Import actual Cloudflare Pages Functions to verify security & validation logic directly
import {
  onRequestGet as authGet,
  onRequestPost as authPost,
  signPayload,
} from '../../functions/api/auth.js';
import {
  onRequestPost as loginPost,
  resetRateLimitStore,
} from '../../functions/api/login.js';
import {
  generateRevisionId,
  onRequestPost as savePost,
  validateContentPayload,
} from '../../functions/api/save.js';

const rootDir = process.cwd();
const indexPath = path.join(rootDir, 'index.html');

test('resolveInitialTheme respects saved localStorage first, prefers-color-scheme on first visit, and defaults to dark', () => {
  assert.equal(resolveInitialTheme('light', false, true), 'light');
  assert.equal(resolveInitialTheme('dark', true, false), 'dark');
  assert.equal(resolveInitialTheme(null, true, false), 'light');
  assert.equal(resolveInitialTheme(null, false, true), 'dark');
  assert.equal(resolveInitialTheme(null, false, false), 'dark');
  assert.equal(resolveInitialTheme('invalid', false, false), 'dark');
});

test('content.json contains Norwegian texts, all four service subpages, and valid local hero asset', () => {
  const content = loadContentJson(rootDir);
  assert.equal(content.merkevare.navnDel1, 'Enger');
  assert.equal(content.merkevare.navnDel2, 'PEOPLEADVISORY');
  assert.equal(content.hero.overtekst, 'STRATEGISK HR- OG VIRKSOMHETSRÅDGIVNING');
  assert.equal(content.hero.overskriftLinje1, 'Mennesker. Ledelse.');
  assert.equal(content.hero.overskriftLinje2, 'Forretning.');
  assert.equal(content.hero.knappTekst, 'Ta kontakt for en samtale');
  assert.equal(
    content.sitat.tekst,
    'Gode virksomheter bygges gjennom tydelig ledelse, kompetente mennesker og bevisste beslutninger.'
  );
  assert.equal(content.tjenester.overskrift, 'Kompetanse som skaper langvarig verdi for selskapet');
  assert.equal(content.tjenester.kort.length, 4);
  assert.deepEqual(
    content.tjenester.kort.map((k) => k.tittel),
    [
      'HR-rådgivning',
      'Organisasjonsutvikling',
      'Lederutvikling',
      'Kompetanseutvikling og virksomhetsstyring',
    ]
  );
  assert.deepEqual(
    content.tjenester.kort.map((k) => k.slug),
    [...SERVICE_SLUGS]
  );
  for (const kort of content.tjenester.kort) {
    assert.ok(kort.side, `Missing side object for ${kort.tittel}`);
    assert.ok(kort.side.ingress.length > 40);
    assert.equal(kort.side.avsnitt.length, 3);
    for (const avsnitt of kort.side.avsnitt) {
      assert.ok(avsnitt.tittel.length > 3);
      assert.ok(avsnitt.tekst.length > 40);
    }
    assert.equal(kort.side.punkterTittel, 'Dette kan vi hjelpe med');
    assert.equal(kort.side.punkter.length, 5);
    assert.equal(kort.side.kontaktKnappTekst, 'Ta kontakt for en samtale');
  }
  assert.equal(content.kontakt.epostAdresse, 'post@engeradvisory.no');
  assert.ok(content.kontakt.telefonNummer.startsWith('+47 '));
  assert.equal(resolveLocalAssetExists(rootDir, content.hero.bildeUrl), true);

  const validation = validateContentPayload(content);
  assert.equal(validation.valid, true);
});

test('resolveServiceIndexFromHash maps service subpage hashes cleanly and rejects unknown routes', () => {
  assert.equal(resolveServiceIndexFromHash('#tjeneste/hr-radgivning'), 0);
  assert.equal(resolveServiceIndexFromHash('#tjeneste/organisasjonsutvikling'), 1);
  assert.equal(resolveServiceIndexFromHash('#tjeneste/lederutvikling/'), 2);
  assert.equal(
    resolveServiceIndexFromHash('#tjeneste/kompetanseutvikling-og-virksomhetsstyring'),
    3
  );
  assert.equal(resolveServiceIndexFromHash(''), -1);
  assert.equal(resolveServiceIndexFromHash('#tjenester'), -1);
  assert.equal(resolveServiceIndexFromHash('#kontakt'), -1);
  assert.equal(resolveServiceIndexFromHash('#tjeneste/ukjent-side'), -1);
});

test('index.html has both themes, service subpages, admin login options, loads content.json, has no scroll hint, and exposes no secrets', () => {
  const html = fs.readFileSync(indexPath, 'utf8');
  assert.ok(html.includes('#0d1117'));
  assert.ok(html.includes('#f2efe9'));
  assert.ok(html.includes('#c6a15b'));
  assert.ok(html.includes('#faf6f0'));
  assert.ok(html.includes('#1c1a17'));
  assert.ok(html.includes('#2e4b3f'));
  assert.ok(html.includes('fetch("/content.json"'));
  assert.ok(html.includes('Logg inn med GitHub'));
  assert.ok(html.includes('Brukernavn'));
  assert.ok(html.includes('Passord'));
  assert.ok(html.includes('fetch("/api/login"'));
  assert.ok(!html.includes('Scroll ↓'));
  assert.ok(!html.includes('SCROLL ↓'));
  assert.ok(!html.includes('GITHUB_CLIENT_SECRET'));
  assert.ok(!html.includes('GITHUB_TOKEN'));
  assert.ok(!html.includes('ADMIN_PASSWORD'));
  assert.ok(!html.includes('ADMIN_USERNAME'));
  assert.ok(html.includes('ResizeObserver'));
  assert.ok(html.includes('planleggProgressOppdatering'));
  assert.ok(!html.includes('scrub: 0.12'));
  assert.ok(html.includes('Publisert til GitHub'));
  assert.ok(html.includes('Bygger på Cloudflare'));
  assert.ok(html.includes('Live på siden'));
  assert.ok(
    html.includes('Oppdateringen er ikke live ennå — sjekk Cloudflare Pages-deploymenten')
  );
  assert.ok(html.includes('Prøv igjen'));
  assert.ok(html.includes('https://enger-peopleadvisory.pages.dev/content.json'));
  assert.ok(html.includes('cache: "no-store"'));
  assert.ok(html.includes('id="tjeneste-side-0"'));
  assert.ok(html.includes('id="tjeneste-side-1"'));
  assert.ok(html.includes('id="tjeneste-side-2"'));
  assert.ok(html.includes('id="tjeneste-side-3"'));
  assert.ok(html.includes('data-edit="tjenester.kort.0.side.ingress"'));
  assert.ok(html.includes('data-edit="tjenester.kort.3.side.punkter.4"'));
  assert.ok(html.includes('data-back-to-services'));
  assert.ok(html.includes('data-go-contact'));
});

test('deploy progress curve, Norwegian duration formatter, and live URL resolver behave accurately', () => {
  assert.equal(calculateDeployBuildProgress(0), 35);
  assert.ok(calculateDeployBuildProgress(30_000) > 45);
  assert.ok(calculateDeployBuildProgress(120_000) > calculateDeployBuildProgress(30_000));
  assert.ok(calculateDeployBuildProgress(600_000) < 92);
  assert.ok(calculateDeployBuildProgress(3_600_000) < 92);

  assert.equal(formatDeployDuration(0), '0 s');
  assert.equal(formatDeployDuration(14_200), '14 s');
  assert.equal(formatDeployDuration(60_000), '1 min 0 s');
  assert.equal(formatDeployDuration(134_000), '2 min 14 s');

  assert.equal(
    resolveLiveContentUrl('enger-peopleadvisory.pages.dev', 1700000000),
    'https://enger-peopleadvisory.pages.dev/content.json?v=1700000000'
  );
  assert.equal(
    resolveLiveContentUrl('localhost', 1700000000),
    '/content.json?v=1700000000'
  );
  assert.equal(
    resolveLiveContentUrl('ais-dev-demo.europe-west2.run.app', 1700000000),
    '/content.json?v=1700000000'
  );
});

test('calculateScrollProgress tracks real scroll ratio accurately including bounds and height changes', () => {
  assert.equal(calculateScrollProgress(0, 3000, 1000), 0);
  assert.equal(calculateScrollProgress(-50, 3000, 1000), 0);
  assert.equal(calculateScrollProgress(500, 3000, 1000), 0.25);
  assert.equal(calculateScrollProgress(1000, 3000, 1000), 0.5);
  assert.equal(calculateScrollProgress(2000, 3000, 1000), 1);
  assert.equal(calculateScrollProgress(1999.6, 3000, 1000), 1);
  assert.equal(calculateScrollProgress(2080, 3000, 1000), 1);
  assert.equal(calculateScrollProgress(100, 900, 900), 0);
  assert.equal(calculateScrollProgress(100, 700, 900), 0);

  // When a service card expands and document height grows from 3000 to 3250 at same scrollTop
  const beforeExpand = calculateScrollProgress(1000, 3000, 1000);
  const afterExpand = calculateScrollProgress(1000, 3250, 1000);
  assert.equal(beforeExpand, 0.5);
  assert.ok(Math.abs(afterExpand - 1000 / 2250) < 1e-12);
});

test('Cloudflare auth function returns GitHub OAuth URL with HttpOnly CSRF nonce cookie and rejects bad Origin on logout', async () => {
  const env = {
    GITHUB_CLIENT_ID: 'test-client-id',
    GITHUB_CLIENT_SECRET: 'test-client-secret-32-chars-minimum',
    REPO_OWNER: 'enger-owner',
  };

  const urlResp = await authGet({
    request: new Request('https://enger.pages.dev/api/auth?action=url'),
    env,
  });
  assert.equal(urlResp.status, 200);
  const urlData = (await urlResp.json()) as { url: string };
  assert.ok(urlData.url.startsWith('https://github.com/login/oauth/authorize?'));
  assert.ok(urlData.url.includes('client_id=test-client-id'));
  assert.ok(!urlData.url.includes('test-client-secret'));
  const setCookie = urlResp.headers.get('Set-Cookie') || '';
  assert.ok(setCookie.includes('enger_oauth_nonce='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));

  const badLogout = await authPost({
    request: new Request('https://enger.pages.dev/api/auth?action=logout', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    }),
    env,
  });
  assert.equal(badLogout.status, 403);
});

test('Cloudflare save function enforces Origin check, signed admin session, and strict payload validation', async () => {
  const env = {
    GITHUB_CLIENT_SECRET: 'test-client-secret-32-chars-minimum',
    GITHUB_TOKEN: 'test-server-token',
    REPO_OWNER: 'enger-owner',
    REPO_NAME: 'enger-site',
    REPO_BRANCH: 'main',
  };

  // Mismatched origin -> 403
  const badOriginResp = await savePost({
    request: new Request('https://enger.pages.dev/api/save', {
      method: 'POST',
      headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
    env,
  });
  assert.equal(badOriginResp.status, 403);

  // Missing session cookie -> 401
  const unauthResp = await savePost({
    request: new Request('https://enger.pages.dev/api/save', {
      method: 'POST',
      headers: { Origin: 'https://enger.pages.dev', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }),
    env,
  });
  assert.equal(unauthResp.status, 401);

  // Tampered or unauthorized GitHub user -> 401
  const intruderToken = await signPayload(
    { login: 'random-stranger', exp: Math.floor(Date.now() / 1000) + 3600 },
    env,
    'enger-admin-session-v1'
  );
  const intruderResp = await savePost({
    request: new Request('https://enger.pages.dev/api/save', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        Cookie: `enger_admin_session=${encodeURIComponent(intruderToken)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    }),
    env,
  });
  assert.equal(intruderResp.status, 401);

  // Valid owner session with unsafe javascript: image URL -> 400
  const ownerToken = await signPayload(
    { login: 'enger-owner', exp: Math.floor(Date.now() / 1000) + 3600 },
    env,
    'enger-admin-session-v1'
  );
  const badContent = loadContentJson(rootDir);
  badContent.hero.bildeUrl = 'javascript:alert(1)';
  const invalidPayloadResp = await savePost({
    request: new Request('https://enger.pages.dev/api/save', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        Cookie: `enger_admin_session=${encodeURIComponent(ownerToken)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(badContent),
    }),
    env,
  });
  assert.equal(invalidPayloadResp.status, 400);
});

test('Cloudflare save function stamps a unique server _rev into committed content.json and returns it', async () => {
  const revA = generateRevisionId(new Date('2026-12-11T10:00:00.000Z'));
  const revB = generateRevisionId(new Date('2026-12-11T10:00:00.000Z'));
  assert.match(revA, /^2026-12-11T10:00:00\.000Z-[0-9a-f]{8}$/);
  assert.notEqual(revA, revB);

  const env = {
    GITHUB_CLIENT_SECRET: 'test-client-secret-32-chars-minimum',
    GITHUB_TOKEN: 'test-server-token',
    REPO_OWNER: 'mar1uz',
    REPO_NAME: 'enger-peopleadvisory',
    REPO_BRANCH: 'main',
  };
  const ownerToken = await signPayload(
    { login: 'mar1uz', exp: Math.floor(Date.now() / 1000) + 3600 },
    env,
    'enger-admin-session-v1'
  );

  const validContent = {
    ...loadContentJson(rootDir),
    _rev: 'client-forged-rev-should-be-ignored',
  };

  const capturedCommits: Array<Record<string, unknown>> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method || 'GET').toUpperCase();
    if (method === 'GET') {
      return new Response(JSON.stringify({ sha: 'existing-blob-sha' }), { status: 200 });
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body || '{}')) as { content: string };
      const decoded = Buffer.from(body.content, 'base64').toString('utf8');
      capturedCommits.push(JSON.parse(decoded) as Record<string, unknown>);
      return new Response(JSON.stringify({ commit: { sha: 'new-commit-sha' } }), { status: 200 });
    }
    throw new Error(`Unexpected fetch to ${String(url)}`);
  }) as typeof fetch;

  try {
    const saveResp = await savePost({
      request: new Request('https://enger-peopleadvisory.pages.dev/api/save', {
        method: 'POST',
        headers: {
          Origin: 'https://enger-peopleadvisory.pages.dev',
          Cookie: `enger_admin_session=${encodeURIComponent(ownerToken)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(validContent),
      }),
      env,
    });

    assert.equal(saveResp.status, 200);
    const body = (await saveResp.json()) as { ok: boolean; _rev: string; commitSha: string };
    assert.equal(body.ok, true);
    assert.equal(body.commitSha, 'new-commit-sha');
    assert.match(body._rev, /^\d{4}-\d{2}-\d{2}T.*Z-[0-9a-f]{8}$/);
    assert.notEqual(body._rev, 'client-forged-rev-should-be-ignored');
    assert.equal(capturedCommits.length, 1);
    const committedJson = capturedCommits[0] as {
      _rev?: string;
      merkevare?: unknown;
      hero?: unknown;
      tjenester?: { kort?: Array<{ slug?: string; side?: { ingress?: string; punkter?: string[] } }> };
    };
    assert.equal(committedJson._rev, body._rev);
    assert.ok(committedJson.merkevare && committedJson.hero && committedJson.tjenester);
    assert.equal(committedJson.tjenester?.kort?.length, 4);
    assert.equal(committedJson.tjenester?.kort?.[0]?.slug, 'hr-radgivning');
    assert.equal(committedJson.tjenester?.kort?.[3]?.side?.punkter?.length, 5);

    // Invalid subpage payload (empty punkter array) -> 400
    const badSidePayload = JSON.parse(JSON.stringify(validContent));
    badSidePayload.tjenester.kort[0].side.punkter = [];
    const badSideResp = await savePost({
      request: new Request('https://enger-peopleadvisory.pages.dev/api/save', {
        method: 'POST',
        headers: {
          Origin: 'https://enger-peopleadvisory.pages.dev',
          Cookie: `enger_admin_session=${encodeURIComponent(ownerToken)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(badSidePayload),
      }),
      env,
    });
    assert.equal(badSideResp.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Cloudflare login function validates credentials safely, issues shared session cookie, and enforces 5-attempt/15-min IP rate limiting', async () => {
  resetRateLimitStore();
  const env = {
    ADMIN_USERNAME: 'enger-admin',
    ADMIN_PASSWORD: 'V3ry-L0ng-And-Unique-Passphrase-2026!',
    GITHUB_CLIENT_SECRET: 'test-client-secret-32-chars-minimum',
    GITHUB_TOKEN: 'test-server-token',
    REPO_OWNER: 'different-github-owner',
    REPO_NAME: 'enger-site',
    REPO_BRANCH: 'main',
  };

  // 1. Mismatched Origin -> 403
  const badOrigin = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    }),
    env,
  });
  assert.equal(badOrigin.status, 403);

  // 2. Unset env credentials never accept empty input
  const unsetResp = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.11',
      },
      body: JSON.stringify({ username: '', password: '' }),
    }),
    env: {},
  });
  assert.equal(unsetResp.status, 401);
  assert.equal(((await unsetResp.json()) as { error: string }).error, 'Feil brukernavn eller passord.');

  // 3. Wrong username vs wrong password produce identical generic error
  const wrongUser = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.12',
      },
      body: JSON.stringify({ username: 'wrong-user', password: env.ADMIN_PASSWORD }),
    }),
    env,
  });
  const wrongPass = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.13',
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: 'wrong-password' }),
    }),
    env,
  });
  assert.equal(wrongUser.status, 401);
  assert.equal(wrongPass.status, 401);
  assert.equal(
    ((await wrongUser.json()) as { error: string }).error,
    'Feil brukernavn eller passord.'
  );
  assert.equal(
    ((await wrongPass.json()) as { error: string }).error,
    'Feil brukernavn eller passord.'
  );

  // 4. Valid login issues exact same signed HttpOnly cookie accepted by /api/auth?action=status and /api/save
  const okLogin = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.14',
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    }),
    env,
  });
  assert.equal(okLogin.status, 200);
  const okBody = (await okLogin.json()) as { ok: boolean; user: { login: string; method: string } };
  assert.equal(okBody.ok, true);
  assert.equal(okBody.user.login, 'enger-admin');
  const setCookie = okLogin.headers.get('Set-Cookie') || '';
  assert.ok(setCookie.includes('enger_admin_session='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));

  const cookiePair = setCookie.split(';')[0];
  const statusResp = await authGet({
    request: new Request('https://enger.pages.dev/api/auth?action=status', {
      headers: { Cookie: cookiePair },
    }),
    env,
  });
  assert.equal(statusResp.status, 200);
  const statusData = (await statusResp.json()) as { authenticated: boolean; user: { login: string } };
  assert.equal(statusData.authenticated, true);
  assert.equal(statusData.user.login, 'enger-admin');

  // Verify /api/save accepts the password-issued session cookie (reaches 400 payload validation, not 401)
  const saveCheck = await savePost({
    request: new Request('https://enger.pages.dev/api/save', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        Cookie: cookiePair,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    }),
    env,
  });
  assert.equal(saveCheck.status, 400);

  // 5. Rate limiting: 5 failed attempts from same IP within 15 min -> 6th blocked for 15 min
  const baseTime = 1_700_000_000_000;
  const attackerIp = '198.51.100.42';
  for (let i = 0; i < 5; i++) {
    const failResp = await loginPost({
      request: new Request('https://enger.pages.dev/api/login', {
        method: 'POST',
        headers: {
          Origin: 'https://enger.pages.dev',
          'Content-Type': 'application/json',
          'CF-Connecting-IP': attackerIp,
        },
        body: JSON.stringify({ username: env.ADMIN_USERNAME, password: `bad-pass-${i}` }),
      }),
      env,
      now: baseTime + i * 1000,
    });
    assert.equal(failResp.status, 401);
  }

  // 6th attempt within 15 min is blocked even with valid credentials
  const blockedResp = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': attackerIp,
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    }),
    env,
    now: baseTime + 60_000,
  });
  assert.equal(blockedResp.status, 429);
  assert.ok(Number(blockedResp.headers.get('Retry-After')) > 0);
  const blockedBody = (await blockedResp.json()) as { error: string };
  assert.ok(blockedBody.error.includes('For mange mislykkede innloggingsforsøk'));

  // Different IP is unaffected
  const otherIpResp = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.99',
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    }),
    env,
    now: baseTime + 60_000,
  });
  assert.equal(otherIpResp.status, 200);

  // After 15 minutes pass, the previously blocked IP can log in again
  const afterBlockResp = await loginPost({
    request: new Request('https://enger.pages.dev/api/login', {
      method: 'POST',
      headers: {
        Origin: 'https://enger.pages.dev',
        'Content-Type': 'application/json',
        'CF-Connecting-IP': attackerIp,
      },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    }),
    env,
    now: baseTime + 4 * 1000 + 15 * 60 * 1000 + 1000,
  });
  assert.equal(afterBlockResp.status, 200);
});
