import { BAMBU_OFFICIAL_COLORS } from './bambuColors';

const UPSTREAM_CATALOG_URL =
  'https://raw.githubusercontent.com/bambulab/BambuStudio/master/resources/profiles/BBL/filament/filaments_color_codes.json';

const CONFIG_KEY_TSV = 'bambu_catalog_tsv';
const CONFIG_KEY_VERSION = 'bambu_catalog_version';
const CONFIG_KEY_COUNT = 'bambu_catalog_count';
const CONFIG_KEY_UPDATED_AT = 'bambu_catalog_updated_at';
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

export interface BambuCatalogResult {
  version: string;
  count: number;
  tsv: string;
  updated_at: string;
  source: 'upstream' | 'fallback' | 'cache';
}

interface RawBambuColorEntry {
  fila_id?: unknown;
  color_code?: unknown;
  fila_type?: unknown;
  fila_color?: unknown;
  fila_color_name?: {
    zh?: unknown;
    en?: unknown;
  } | null;
}

export function deriveMaterialFromFilaType(filaType: string): string {
  const cleaned = filaType.trim();
  if (!cleaned) return '';
  return cleaned.split(/[\s-]+/)[0] || '';
}

function cleanTsvField(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').trim();
}

function normalizeColorHex(raw: string): string {
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}([0-9A-F]{2})?$/.test(cleaned)) return '';
  return cleaned.length === 6 ? `${cleaned}FF` : cleaned;
}

export function buildFallbackCatalogTsv(): { tsv: string; count: number } {
  const lines: string[] = [];
  for (const [filaId, colorCode, filaType, colorHex, zhName, enName] of BAMBU_OFFICIAL_COLORS) {
    const fid = cleanTsvField(filaId).toUpperCase();
    const cc = cleanTsvField(colorCode).toUpperCase();
    const ftype = cleanTsvField(filaType);
    const mat = cleanTsvField(deriveMaterialFromFilaType(ftype));
    const hex = normalizeColorHex(colorHex);
    const name = cleanTsvField(zhName || enName);
    if (!fid || !ftype || !hex) continue;
    lines.push(`${fid}\t${cc}\t${mat}\t${ftype}\t${hex}\t${name}`);
  }
  return { tsv: lines.join('\n'), count: lines.length };
}

function parseUpstreamCatalogTsv(jsonText: string): { tsv: string; count: number } | null {
  try {
    const parsed = JSON.parse(jsonText) as { data?: unknown };
    if (!parsed || !Array.isArray(parsed.data)) return null;

    const lines: string[] = [];
    for (const rawItem of parsed.data as RawBambuColorEntry[]) {
      const fid = cleanTsvField(typeof rawItem.fila_id === 'string' ? rawItem.fila_id : '').toUpperCase();
      const cc = cleanTsvField(typeof rawItem.color_code === 'string' ? rawItem.color_code : '').toUpperCase();
      const ftype = cleanTsvField(typeof rawItem.fila_type === 'string' ? rawItem.fila_type : '');
      const mat = cleanTsvField(deriveMaterialFromFilaType(ftype));
      const colors = Array.isArray(rawItem.fila_color) ? rawItem.fila_color : [];
      const firstHex = typeof colors[0] === 'string' ? normalizeColorHex(colors[0]) : '';
      const names = rawItem.fila_color_name && typeof rawItem.fila_color_name === 'object' ? rawItem.fila_color_name : null;
      const zh = typeof names?.zh === 'string' ? cleanTsvField(names.zh) : '';
      const en = typeof names?.en === 'string' ? cleanTsvField(names.en) : '';
      const name = zh || en;

      if (!fid || !ftype || !firstHex) continue;
      lines.push(`${fid}\t${cc}\t${mat}\t${ftype}\t${firstHex}\t${name}`);
    }

    if (lines.length < 50) return null;
    return { tsv: lines.join('\n'), count: lines.length };
  } catch {
    return null;
  }
}

export async function computeShortHash(tsv: string): Promise<string> {
  const bytes = new TextEncoder().encode(tsv);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function saveCatalogCache(
  db: D1Database,
  tsv: string,
  version: string,
  count: number,
  now: string,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(CONFIG_KEY_TSV, tsv, now),
    db
      .prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(CONFIG_KEY_VERSION, version, now),
    db
      .prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(CONFIG_KEY_COUNT, String(count), now),
    db
      .prepare(
        `INSERT INTO app_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(CONFIG_KEY_UPDATED_AT, now, now),
  ]);
}

export async function refreshBambuCatalogCache(
  db: D1Database,
  opts?: { skipRemoteFetch?: boolean },
): Promise<BambuCatalogResult> {
  let parsed: { tsv: string; count: number } | null = null;
  let source: 'upstream' | 'fallback' = 'fallback';

  if (!opts?.skipRemoteFetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(UPSTREAM_CATALOG_URL, {
        signal: controller.signal,
        headers: { 'User-Agent': 'FilamentManager-Worker/1.0' },
      });
      if (res.ok) {
        const text = await res.text();
        const upstream = parseUpstreamCatalogTsv(text);
        if (upstream) {
          parsed = upstream;
          source = 'upstream';
        }
      }
    } catch {
      // Fall back cleanly to built-in official catalog
    } finally {
      clearTimeout(timer);
    }
  }

  if (!parsed) {
    parsed = buildFallbackCatalogTsv();
    source = 'fallback';
  }

  const version = await computeShortHash(parsed.tsv);
  const now = new Date().toISOString();
  await saveCatalogCache(db, parsed.tsv, version, parsed.count, now);

  return {
    version,
    count: parsed.count,
    tsv: parsed.tsv,
    updated_at: now,
    source,
  };
}

export async function getBambuCatalog(
  db: D1Database,
  opts?: { forceRefresh?: boolean; skipRemoteFetch?: boolean },
): Promise<BambuCatalogResult> {
  if (!opts?.forceRefresh) {
    const rows = await db
      .prepare('SELECT key, value FROM app_config WHERE key IN (?, ?, ?, ?)')
      .bind(CONFIG_KEY_TSV, CONFIG_KEY_VERSION, CONFIG_KEY_COUNT, CONFIG_KEY_UPDATED_AT)
      .all<{ key: string; value: string }>();

    const map = new Map<string, string>();
    for (const r of rows.results ?? []) {
      map.set(r.key, r.value);
    }

    const tsv = map.get(CONFIG_KEY_TSV) ?? '';
    const version = map.get(CONFIG_KEY_VERSION) ?? '';
    const count = Number(map.get(CONFIG_KEY_COUNT) ?? '0');
    const updatedAt = map.get(CONFIG_KEY_UPDATED_AT) ?? '';

    if (tsv && version && Number.isFinite(count) && count > 0 && updatedAt) {
      const updatedMs = Date.parse(updatedAt);
      if (Number.isFinite(updatedMs) && Date.now() - updatedMs < CATALOG_TTL_MS) {
        return {
          version,
          count,
          tsv,
          updated_at: updatedAt,
          source: 'cache',
        };
      }
    }
  }

  return refreshBambuCatalogCache(db, { skipRemoteFetch: opts?.skipRemoteFetch });
}
