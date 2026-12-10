import fs from 'node:fs';
import path from 'node:path';

export type ThemeName = 'dark' | 'light';

export interface ContentJson {
  _veiledning?: string;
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
      tittel: string;
      beskrivelse: string;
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
