import type { SpanishChapterItem, SpanishChapterPages } from './manhwaweb.js';

interface OlympusSeriesItem {
  id: number;
  name: string;
  slug: string;
}

interface OlympusSeriesPageResponse {
  data?: {
    series?: {
      last_page?: number;
      data?: OlympusSeriesItem[];
    };
  };
}

interface OlympusChapterRaw {
  id: number;
  name: string;
}

interface OlympusChaptersResponse {
  data?: OlympusChapterRaw[];
  meta?: {
    last_page?: number;
  };
}

const OLYMPUS_BASE = 'https://olympusbiblioteca.com';
const REQUEST_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const CATALOG_TTL_MS = 30 * 60 * 1000;
const CHAPTERS_CACHE_TTL_MS = 5 * 60 * 1000;

let catalogCache: { expiresAt: number; items: OlympusSeriesItem[] } | null = null;
let catalogInflight: Promise<OlympusSeriesItem[]> | null = null;
const chaptersCache = new Map<string, { expiresAt: number; data: SpanishChapterItem[] }>();

// Known DMCA/localized title aliases on Olympus (direct slug avoids 61-page catalog scan on Workers)
const KNOWN_SLUGS: Record<string, string> = {
  'solo leveling': 'n1v3-1nl-220-225-0235313424',
  'na honjaman level up': 'n1v3-1nl-220-225-0235313424',
  'solo leveling ragnarok': '27-02-20-225-eling456456',
};

const TITLE_ALIASES: Record<string, string[]> = {
  'solo leveling': ['solo subiendo de level', 'subo de nivel solo'],
  'na honjaman level up': ['solo subiendo de level', 'subo de nivel solo'],
};

const SPINOFF_KEYWORDS = [
  'ragnarok',
  'arise',
  'fanbook',
  'modulo',
  'heroinas',
  'gaiden',
  'anthology',
  'spin off',
];

function normalizeTitle(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function fetchJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function getCatalog(): Promise<OlympusSeriesItem[]> {
  if (catalogCache && catalogCache.expiresAt > Date.now()) {
    return catalogCache.items;
  }
  if (catalogInflight) return catalogInflight;

  catalogInflight = (async () => {
    const first = await fetchJson<OlympusSeriesPageResponse>(
      `${OLYMPUS_BASE}/api/series?direction=asc&page=1&type=comic`
    );
    const firstItems = first?.data?.series?.data ?? [];
    const lastPage = first?.data?.series?.last_page ?? 1;
    const all: OlympusSeriesItem[] = [...firstItems];

    const pageNums = Array.from({ length: Math.max(0, lastPage - 1) }, (_, i) => i + 2);
    const BATCH_SIZE = 15;
    for (let i = 0; i < pageNums.length; i += BATCH_SIZE) {
      const batch = pageNums.slice(i, i + BATCH_SIZE);
      const responses = await Promise.all(
        batch.map((p) =>
          fetchJson<OlympusSeriesPageResponse>(
            `${OLYMPUS_BASE}/api/series?direction=asc&page=${p}&type=comic`
          )
        )
      );
      for (const r of responses) {
        if (r?.data?.series?.data) {
          all.push(...r.data.series.data);
        }
      }
    }

    if (all.length > 0) {
      catalogCache = { expiresAt: Date.now() + CATALOG_TTL_MS, items: all };
    }
    catalogInflight = null;
    return all;
  })();

  return catalogInflight;
}

function scoreSeries(queryNorm: string, item: OlympusSeriesItem): number {
  const cand = normalizeTitle(item.name);
  if (!cand) return 0;

  const hasUnexpectedSpinoff = SPINOFF_KEYWORDS.some(
    (kw) => cand.includes(kw) && !queryNorm.includes(kw)
  );
  if (hasUnexpectedSpinoff) return 0;

  const aliases = TITLE_ALIASES[queryNorm] ?? [];
  if (aliases.includes(cand)) return 95;

  if (cand === queryNorm) return 100;
  if (cand.startsWith(`${queryNorm} `) || cand.endsWith(` ${queryNorm}`)) return 65;
  if (cand.includes(queryNorm)) return 50;

  const qWords = new Set(queryNorm.split(' ').filter(Boolean));
  const cWords = cand.split(' ').filter(Boolean);
  const overlap = cWords.filter((w) => qWords.has(w)).length;
  if (overlap > 0 && qWords.size > 0 && overlap >= Math.min(2, qWords.size)) {
    return Math.round((overlap / Math.max(qWords.size, cWords.length)) * 45);
  }
  return 0;
}

export async function fetchOlympusChapters(
  title: string,
  order: 'asc' | 'desc' = 'asc'
): Promise<SpanishChapterItem[]> {
  const queryNorm = normalizeTitle(title);
  if (!queryNorm) return [];

  const cacheKey = `${queryNorm}:${order}`;
  const cached = chaptersCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const directSlug = KNOWN_SLUGS[queryNorm];
  let slug = directSlug ?? '';

  if (!slug) {
    const catalog = await getCatalog();
    if (catalog.length === 0) return [];

    const best = catalog
      .map((item) => ({ item, score: scoreSeries(queryNorm, item) }))
      .filter((x) => x.score >= 45)
      .sort((a, b) => b.score - a.score)[0];

    if (!best) return [];
    slug = best.item.slug;
  }
  const firstPage = await fetchJson<OlympusChaptersResponse>(
    `${OLYMPUS_BASE}/api/series/${encodeURIComponent(slug)}/chapters?page=1&direction=asc&type=comic`
  );
  const rawChapters: OlympusChapterRaw[] = [...(firstPage?.data ?? [])];
  const lastPage = firstPage?.meta?.last_page ?? 1;

  if (lastPage > 1) {
    const restPages = Array.from({ length: lastPage - 1 }, (_, i) => i + 2);
    const restResponses = await Promise.all(
      restPages.map((p) =>
        fetchJson<OlympusChaptersResponse>(
          `${OLYMPUS_BASE}/api/series/${encodeURIComponent(slug)}/chapters?page=${p}&direction=asc&type=comic`
        )
      )
    );
    for (const r of restResponses) {
      if (r?.data) rawChapters.push(...r.data);
    }
  }

  if (rawChapters.length === 0) return [];

  const seen = new Set<string>();
  const chapters: Array<SpanishChapterItem & { numeric: number }> = [];

  for (const ch of rawChapters) {
    const chStr = ch.name ? String(ch.name).trim() : null;
    const dedupKey = chStr ?? String(ch.id);
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const numeric = chStr !== null ? Number.parseFloat(chStr) : Number.NaN;
    chapters.push({
      id: `ol:${ch.id}:${slug}`,
      chapter: chStr,
      title: chStr ? `Capítulo ${chStr}` : null,
      thumbnailUrl: null,
      numeric: Number.isFinite(numeric) ? numeric : 0,
    });
  }

  chapters.sort((a, b) => (order === 'desc' ? b.numeric - a.numeric : a.numeric - b.numeric));

  const result = chapters.map(({ numeric: _n, ...rest }) => rest);
  chaptersCache.set(cacheKey, {
    expiresAt: Date.now() + CHAPTERS_CACHE_TTL_MS,
    data: result,
  });
  return result;
}

export async function fetchOlympusPages(id: string): Promise<SpanishChapterPages | null> {
  if (!id.startsWith('ol:')) return null;
  const rest = id.slice(3);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;

  const chapterId = rest.slice(0, sep);
  const slug = rest.slice(sep + 1);
  if (!chapterId || !slug) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(
      `${OLYMPUS_BASE}/capitulo/${encodeURIComponent(chapterId)}/comic-${encodeURIComponent(slug)}`,
      { headers: REQUEST_HEADERS, signal: controller.signal }
    );
    if (!res.ok) return null;
    const html = await res.text();
    const rawImgs = [
      ...html.matchAll(/https:\/\/[^"'\s]+\.(?:webp|jpg|jpeg|png)/gi),
    ]
      .map((m) => m[0])
      .filter((u) => u.includes('/comics/'));

    const pages = [...new Set(rawImgs)];
    if (pages.length === 0) return null;

    return {
      chapter: null,
      title: null,
      pages,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
