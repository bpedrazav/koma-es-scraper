import type { SpanishChapterItem, SpanishChapterPages } from './manhwaweb.js';

interface AnzSuggestion {
  value?: string;
  data?: string;
}

interface AnzSearchResponse {
  suggestions?: AnzSuggestion[];
}

const ANZMANGA_BASE = 'https://www.anzmanga25.com';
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

const EXCLUDED_IMAGE_PATTERNS = [
  'loading.gif',
  'logo',
  'avatar',
  'cover',
  'banner',
  'favicon',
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

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scoreSuggestion(queryNorm: string, item: AnzSuggestion): number {
  if (!item.data) return 0;
  const candidates = [item.value ?? '', item.data.replace(/-/g, ' ')]
    .map(normalizeTitle)
    .filter(Boolean);

  let best = 0;
  for (const cand of candidates) {
    const hasUnexpectedVariant = VARIANT_KEYWORDS.some(
      (kw) => cand.includes(kw) && !queryNorm.includes(kw)
    );
    if (hasUnexpectedVariant) continue;

    if (cand === queryNorm) {
      best = Math.max(best, 100);
    } else if (cand.startsWith(`${queryNorm} `) || cand.endsWith(` ${queryNorm}`)) {
      best = Math.max(best, 65);
    } else if (cand.includes(queryNorm)) {
      best = Math.max(best, 50);
    } else {
      const qWords = new Set(queryNorm.split(' ').filter(Boolean));
      const cWords = cand.split(' ').filter(Boolean);
      const overlap = cWords.filter((w) => qWords.has(w)).length;
      if (overlap > 0 && qWords.size > 0) {
        const ratio = overlap / Math.max(qWords.size, cWords.length);
        best = Math.max(best, Math.round(ratio * 45));
      }
    }
  }
  return best;
}

async function fetchText(url: string, timeoutMs = 10000): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchAnzMangaChapters(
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

  const searchRaw = await fetchText(
    `${ANZMANGA_BASE}/search?query=${encodeURIComponent(title.trim())}`,
    9000
  );
  if (!searchRaw) return [];

  let suggestions: AnzSuggestion[] = [];
  try {
    const parsed = JSON.parse(searchRaw) as AnzSearchResponse;
    suggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : [];
  } catch {
    return [];
  }

  const best = suggestions
    .map((item) => ({ item, score: scoreSuggestion(queryNorm, item) }))
    .filter((entry) => entry.score >= 45)
    .sort((a, b) => b.score - a.score)[0];

  if (!best?.item.data) return [];
  const slug = best.item.data.trim();

  const html = await fetchText(
    `${ANZMANGA_BASE}/manga/${encodeURIComponent(slug)}`,
    10000
  );
  if (!html) return [];

  const pattern = new RegExp(
    `href=["']${escapeRegExp(ANZMANGA_BASE)}/manga/${escapeRegExp(slug)}/([^"'#?]+)["']`,
    'gi'
  );

  const seen = new Set<string>();
  const chapters: Array<SpanishChapterItem & { numeric: number }> = [];

  for (const match of html.matchAll(pattern)) {
    const segment = (match[1] ?? '').trim();
    if (!segment || segment.includes('/')) continue;
    const lower = segment.toLowerCase();
    if (lower === 'rss' || lower === 'cover') continue;
    if (seen.has(segment)) continue;
    seen.add(segment);

    const directNum = Number.parseFloat(segment);
    const firstNumMatch = segment.match(/\d+(?:\.\d+)?/);
    const numeric = Number.isFinite(directNum)
      ? directNum
      : firstNumMatch
        ? Number.parseFloat(firstNumMatch[0])
        : 0;

    chapters.push({
      id: `az:${slug}:${segment}`,
      chapter: segment,
      title: `Capítulo ${segment}`,
      thumbnailUrl: null,
      numeric,
    });
  }

  if (chapters.length === 0) return [];

  chapters.sort((a, b) => (order === 'desc' ? b.numeric - a.numeric : a.numeric - b.numeric));

  const result = chapters.map(({ numeric: _n, ...rest }) => rest);
  chaptersCache.set(cacheKey, {
    expiresAt: Date.now() + CHAPTERS_CACHE_TTL_MS,
    data: result,
  });
  return result;
}

export async function fetchAnzMangaPages(
  id: string
): Promise<SpanishChapterPages | null> {
  if (!id.startsWith('az:')) return null;
  const rest = id.slice(3);
  const sep = rest.indexOf(':');
  if (sep <= 0) return null;

  const slug = rest.slice(0, sep).trim();
  const segment = rest.slice(sep + 1).trim();
  if (!slug || !segment) return null;

  const html = await fetchText(
    `${ANZMANGA_BASE}/manga/${encodeURIComponent(slug)}/${encodeURIComponent(segment)}`,
    12000
  );
  if (!html) return null;

  const pages: string[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(/<img[^>]*\bdata-src=['"]([^'"]+)['"][^>]*>/gi)) {
    const imgUrl = (match[1] ?? '').trim();
    if (!imgUrl.startsWith('http://') && !imgUrl.startsWith('https://')) continue;
    const lower = imgUrl.toLowerCase();
    if (EXCLUDED_IMAGE_PATTERNS.some((p) => lower.includes(p))) continue;
    if (seen.has(imgUrl)) continue;
    seen.add(imgUrl);
    pages.push(imgUrl);
  }

  if (pages.length === 0) return null;

  return {
    chapter: segment,
    title: null,
    pages,
  };
}
