import fs from 'node:fs';
import path from 'node:path';

export type ThemeName = 'dark' | 'light';

export interface ServiceSubpageSection {
  tittel: string;
  tekst: string;
}

export interface ServiceSubpage {
  ingress: string;
  avsnitt: ServiceSubpageSection[];
  punkterTittel: string;
  punkter: string[];
  kontaktOverskrift: string;
  kontaktTekst: string;
  kontaktKnappTekst: string;
}

export interface ContentJson {
  _veiledning?: string;
  _rev?: string;
  merkevare: {
    navnDel1: string;
    navnDel2: string;
    menyKompetanse: string;
    menyKontakt: string;
  };
  hero: {
    overtekst: string;
    overskriftLinje1: string;
    overskriftLinje2: string;
    undertekst: string;
    knappTekst: string;
    bildeUrl: string;
    bildeAlt: string;
  };
  sitat: {
    tekst: string;
  };
  tjenester: {
    overtekst: string;
    overskrift: string;
    kort: Array<{
      nummer: string;
      slug?: string;
      tittel: string;
      beskrivelse: string;
      side?: ServiceSubpage;
    }>;
  };
  kontakt: {
    overtekst: string;
    overskrift: string;
    tekst: string;
    epostEtikett: string;
    epostAdresse: string;
    epostPlassholderMerknad: string;
    telefonEtikett: string;
    telefonNummer: string;
    telefonPlassholderMerknad: string;
  };
  bunntekst: {
    slagord: string;
  };
}

export function resolveInitialTheme(
  savedTheme: string | null | undefined,
  prefersLight: boolean,
  prefersDark: boolean
): ThemeName {
  if (savedTheme === 'light' || savedTheme === 'dark') {
    return savedTheme;
  }
  if (prefersLight) return 'light';
  if (prefersDark) return 'dark';
  return 'dark';
}

export function loadContentJson(rootDir: string): ContentJson {
  const raw = fs.readFileSync(path.join(rootDir, 'content.json'), 'utf8');
  return JSON.parse(raw) as ContentJson;
}

export function resolveLocalAssetExists(rootDir: string, assetUrl: string): boolean {
  const relative = assetUrl.replace(/^\//, '');
  return fs.existsSync(path.join(rootDir, relative));
}

export function calculateScrollProgress(
  scrollTop: number,
  scrollHeight: number,
  viewportHeight: number
): number {
  const safeScrollTop = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  const scrollableHeight = Math.max(
    0,
    (Number.isFinite(scrollHeight) ? scrollHeight : 0) -
      (Number.isFinite(viewportHeight) ? viewportHeight : 0)
  );
  if (scrollableHeight <= 0 || safeScrollTop <= 0) {
    return 0;
  }
  if (scrollableHeight - safeScrollTop <= 0.5) {
    return 1;
  }
  return Math.min(1, Math.max(0, safeScrollTop / scrollableHeight));
}

export const LIVE_CONTENT_URL = 'https://enger-peopleadvisory.pages.dev/content.json';

export function calculateDeployBuildProgress(elapsedMs: number): number {
  const safeMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  return Math.min(91.9, 35 + 57 * (1 - Math.exp(-safeMs / 95000)));
}

export function formatDeployDuration(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const totalSeconds = Math.round(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds} s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} min ${seconds} s`;
}

export function resolveLiveContentUrl(hostname: string, timestamp: number): string {
  const isLocalOrPreview =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.run.app');
  const base = isLocalOrPreview ? '/content.json' : LIVE_CONTENT_URL;
  return `${base}?v=${timestamp}`;
}

export const SERVICE_SLUGS = [
  'hr-radgivning',
  'organisasjonsutvikling',
  'lederutvikling',
  'kompetanseutvikling-og-virksomhetsstyring',
] as const;

export function resolveServiceIndexFromHash(
  hash: string,
  slugs: readonly string[] = SERVICE_SLUGS
): number {
  if (!hash || typeof hash !== 'string') return -1;
  const normalized = hash.replace(/^#/, '').trim().toLowerCase();
  if (!normalized.startsWith('tjeneste/')) return -1;
  const slug = normalized.slice('tjeneste/'.length).replace(/\/+$/, '');
  return slugs.findIndex((s) => s.toLowerCase() === slug);
}



