import type { SpanishChapterItem, SpanishChapterPages } from './manhwaweb.js';

interface ComickSearchItem {
  title?: string;
  slug?: string;
  hid?: string;
}

interface ComickChapterRaw {
  hid?: string;
  chap?: string | number | null;
  title?: string | null;
  lang?: string;
  up_count?: number;
}

interface ComickChapterListResponse {
  data?: ComickChapterRaw[];
  pagination?: {
    last_page?: number;
  };
}

const COMICK_BASE = 'https://comick.art';
const REQUEST_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

const VARIANT_KEYWORDS = [
  'fan colored',
  'colored',
  'promo',
  'ragnarok',
  'arise',
  'volume',
  'doujinshi',
  'anthology',
  'spin off',
  'ibun',
  'trinity',
  'revenge',
  'gaiden',
  'fanbook',
  'modulo',
  'heroinas',
  'side story',
];

const CHAPTERS_CACHE_TTL_MS = 5 * 60 * 1000;
const chaptersCache = new Map<string, { expiresAt: number; data: SpanishChapterItem[] }>();

function normalizeTitle(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function scoreCandidate(queryNorm: string, item: ComickSearchItem): number {
  if (!item.slug) return 0;
  const cand = normalizeTitle(item.title ?? '');
  if (!cand) return 0;

  const hasUnexpectedVariant = VARIANT_KEYWORDS.some(
    (kw) => cand.includes(kw) && !queryNorm.includes(kw)
  );
  if (hasUnexpectedVariant) return 0;

  if (cand === queryNorm) return 100;
  if (cand.startsWith(`${queryNorm} `) || cand.endsWith(` ${queryNorm}`)) return 65;
  if (cand.includes(queryNorm)) return 50;

  const qWords = new Set(queryNorm.split(' ').filter(Boolean));
  const cWords = cand.split(' ').filter(Boolean);
  const overlap = cWords.filter((w) => qWords.has(w)).length;
  if (overlap > 0 && qWords.size > 0) {
    const ratio = overlap / Math.max(qWords.size, cWords.length);
    return Math.round(ratio * 45);
  }
  return 0;
}

async function fetchJson<T>(url: string, timeoutMs = 9000): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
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

async function fetchChaptersForLang(
  slug: string,
  lang: 'es-419' | 'es'
): Promise<Array<ComickChapterRaw & { fallbackLang: string }>> {
  const first = await fetchJson<ComickChapterListResponse>(
    `${COMICK_BASE}/api/comics/${encodeURIComponent(slug)}/chapter-list?lang=${lang}&page=1`,
    9000
  );
  const collected: Array<ComickChapterRaw & { fallbackLang: string }> = (
    first?.data ?? []
  ).map((ch) => ({ ...ch, fallbackLang: lang }));

  const lastPage = Math.min(first?.pagination?.last_page ?? 1, 25);
  if (lastPage > 1) {
    const pageNums = Array.from({ length: lastPage - 1 }, (_, i) => i + 2);
    const BATCH_SIZE = 6;
    for (let i = 0; i < pageNums.length; i += BATCH_SIZE) {
      const batch = pageNums.slice(i, i + BATCH_SIZE);
      const responses = await Promise.all(
        batch.map((p) =>
          fetchJson<ComickChapterListResponse>(
            `${COMICK_BASE}/api/comics/${encodeURIComponent(slug)}/chapter-list?lang=${lang}&page=${p}`,
            9000
          )
        )
      );
      for (const r of responses) {
        for (const ch of r?.data ?? []) {
          collected.push({ ...ch, fallbackLang: lang });
        }
      }
    }
  }

  return collected;
}

function extractImagesFromHtml(html: string): string[] {
  const match =
    html.match(/"images":(\[\{[\s\S]*?\}\])/) ??
    html.match(/"images":(\[[^\]]*\])/);
  if (!match?.[1]) return [];

  try {
    const parsed = JSON.parse(match[1]) as Array<{ url?: string }>;
    if (!Array.isArray(parsed)) return [];
    const urls = parsed
      .map((entry) => (typeof entry?.url === 'string' ? entry.url.trim() : ''))
      .filter((u) => u.startsWith('https://'));
    return [...new Set(urls)];
  } catch {
    return [];
  }
}

export async function fetchComickChapters(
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

  const searchRes = await fetchJson<{ data?: ComickSearchItem[] }>(
    `${COMICK_BASE}/api/search?q=${encodeURIComponent(title.trim())}`,
    9000
  );
  const candidates = Array.isArray(searchRes?.data) ? searchRes.data : [];
  if (candidates.length === 0) return [];

  const best = candidates
    .map((item) => ({ item, score: scoreCandidate(queryNorm, item) }))
    .filter((entry) => entry.score >= 45)
    .sort((a, b) => b.score - a.score)[0];

  if (!best?.item.slug) return [];
  const slug = best.item.slug.trim();

  const [es419, es] = await Promise.all([
    fetchChaptersForLang(slug, 'es-419'),
    fetchChaptersForLang(slug, 'es'),
  ]);

  const combined = [...es419, ...es];
  if (combined.length === 0) return [];

  const byChapter = new Map<
    string,
    { item: SpanishChapterItem; numeric: number; upCount: number }
  >();

  for (const ch of combined) {
    const hid = typeof ch.hid === 'string' ? ch.hid.trim() : '';
    const chapRaw =
      ch.chap !== undefined && ch.chap !== null ? String(ch.chap).trim() : '';
    if (!hid || !chapRaw) continue;

    const cleanChap = chapRaw.replace(/:/g, '');
    if (!cleanChap) continue;

    const numeric = Number.parseFloat(cleanChap);
    const dedupKey = Number.isFinite(numeric) ? String(numeric) : cleanChap;
    const upCount = typeof ch.up_count === 'number' ? ch.up_count : 0;
    const existing = byChapter.get(dedupKey);
    if (existing && upCount <= existing.upCount) {
      continue;
    }

    const itemLang = (ch.lang || ch.fallbackLang || 'es-419').replace(/:/g, '');
    const titleText =
      typeof ch.title === 'string' && ch.title.trim()
        ? ch.title.trim()
        : `Capítulo ${cleanChap}`;

    byChapter.set(dedupKey, {
      item: {
        id: `ck:${slug}:${hid}:${cleanChap}:${itemLang}`,
        chapter: cleanChap,
        title: titleText,
        thumbnailUrl: null,
      },
      numeric: Number.isFinite(numeric) ? numeric : 0,
      upCount,
    });
  }

  const list = Array.from(byChapter.values());
  list.sort((a, b) => (order === 'desc' ? b.numeric - a.numeric : a.numeric - b.numeric));

  const result = list.map((entry) => entry.item);
  chaptersCache.set(cacheKey, {
    expiresAt: Date.now() + CHAPTERS_CACHE_TTL_MS,
    data: result,
  });
  return result;
}

export async function fetchComickPages(
  id: string
): Promise<SpanishChapterPages | null> {
  if (!id.startsWith('ck:')) return null;
  const parts = id.slice(3).split(':');
  if (parts.length < 4) return null;

  const [slug, hid, chap, lang] = parts;
  if (!slug || !hid || !chap || !lang) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const url = `${COMICK_BASE}/comic/${encodeURIComponent(slug)}/${encodeURIComponent(hid)}-chapter-${encodeURIComponent(chap)}-${encodeURIComponent(lang)}`;
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const html = await res.text();
    const pages = extractImagesFromHtml(html);
    if (pages.length === 0) return null;

    return {
      chapter: chap,
      title: null,
      pages,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
