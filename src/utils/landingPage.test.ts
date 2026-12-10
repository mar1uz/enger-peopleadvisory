import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  loadContentJson,
  resolveInitialTheme,
  resolveLocalAssetExists,
} from './landingPage';
// Import actual Cloudflare Pages Functions to verify security & validation logic directly
import {
  onRequestGet as authGet,
  onRequestPost as authPost,
  signPayload,
} from '../../functions/api/auth.js';
import {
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

test('content.json contains exact Norwegian texts and valid local hero asset', () => {
  const content = loadContentJson(rootDir);
  assert.equal(content.merkevare.navnDel1, 'Enger');
  assert.equal(content.merkevare.navnDel2, 'PEOPLEADVISORY');
  assert.equal(content.hero.overtekst, 'STRATEGISK HR- OG VIRKSOMHETSRÅDGIVNING');
  assert.equal(content.hero.overskriftLinje1, 'Menneskelig innsikt.');
  assert.equal(content.hero.overskriftLinje2, 'Strategisk kraft.');
  assert.equal(content.hero.knappTekst, 'Ta kontakt for en samtale');
  assert.equal(
    content.sitat.tekst,
    'Gode beslutninger starter med mennesker man forstår — og en strategi man tror på.'
  );
  assert.equal(content.tjenester.overskrift, 'Kompetanse som skaper verdi');
  assert.equal(content.tjenester.kort.length, 4);
  assert.deepEqual(
    content.tjenester.kort.map((k) => k.tittel),
    [
      'Strategisk HR-rådgivning',
      'Organisasjonsutvikling',
      'Lederstøtte',
      'Arbeidsrett',
    ]
  );
  assert.equal(content.kontakt.epostAdresse, 'post@engerpeopleadvisory.no');
  assert.equal(content.kontakt.telefonNummer, '+47 00 00 00 00');
  assert.equal(resolveLocalAssetExists(rootDir, content.hero.bildeUrl), true);

  const validation = validateContentPayload(content);
  assert.equal(validation.valid, true);
});

test('index.html has both dark & light themes, loads content.json, has no scroll hint, and exposes no secrets', () => {
  const html = fs.readFileSync(indexPath, 'utf8');
  assert.ok(html.includes('#0d1117'));
  assert.ok(html.includes('#f2efe9'));
  assert.ok(html.includes('#c6a15b'));
  assert.ok(html.includes('#faf6f0'));
  assert.ok(html.includes('#1c1a17'));
  assert.ok(html.includes('#2e4b3f'));
  assert.ok(html.includes('fetch("/content.json"'));
  assert.ok(!html.includes('Scroll ↓'));
  assert.ok(!html.includes('SCROLL ↓'));
  assert.ok(!html.includes('GITHUB_CLIENT_SECRET'));
  assert.ok(!html.includes('GITHUB_TOKEN'));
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
