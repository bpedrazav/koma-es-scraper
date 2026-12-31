export interface SpanishChapterItem {
  id: string;
  chapter: string | null;
  title?: string | null;
  thumbnailUrl?: string | null;
}

export interface SpanishChapterPages {
  chapter: string | null;
  title: string | null;
  pages: string[];
}

interface ManhwaWebSearchItem {
  _id: string;
  name_esp?: string;
  the_real_name?: string;
  _imagen?: string;
  _numero_cap?: number;
}

interface ManhwaWebChapterRaw {
  chapter?: number | string;
  link?: string;
  create?: number;
  versions?: Array<{
    link?: string;
    create?: number;
  }>;
}

interface ManhwaWebDetailResponse {
  _id: string;
  name_esp?: string;
  the_real_name?: string;
  _imagen?: string;
  chapters?: ManhwaWebChapterRaw[];
}

interface ManhwaWebChapterResponse {
  name?: string;
  chapter?: number | string;
  img?: string[];
}

const API_BASE = 'https://api.manhwaweb.com';
const REQUEST_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Origin: 'https://manhwaweb.com',
  Referer: 'https://manhwaweb.com/',
};

function deleet(input: string): string {
  return input
    .replace(/3/g, 'e')
    .replace(/1/g, 'i')
    .replace(/0/g, 'o')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't');
}

function normalizeTitle(input: string): string {
  return deleet(
    input
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  )
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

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

const CHAPTERS_CACHE_TTL_MS = 5 * 60 * 1000;
const chaptersCache = new Map<string, { expiresAt: number; data: SpanishChapterItem[] }>();

function scoreCandidate(queryNorm: string, item: ManhwaWebSearchItem): number {
  const idSlug = item._id.replace(/_\d+$/, '').replace(/-/g, ' ');
  const candidates = [item.name_esp, item.the_real_name, idSlug]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map(normalizeTitle);

  let best = 0;
  for (const cand of candidates) {
    const hasUnexpectedSpinoff = SPINOFF_KEYWORDS.some(
      (kw) => cand.includes(kw) && !queryNorm.includes(kw)
    );
    if (hasUnexpectedSpinoff) continue;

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

async function fetchJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text || text === 'error') return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function extractLeerSlug(link?: string): string {
  if (!link) return '';
  const leerIdx = link.indexOf('/leer/');
  return leerIdx >= 0 ? link.slice(leerIdx + '/leer/'.length).trim() : '';
}

function resolveChapterSlug(ch: ManhwaWebChapterRaw): string {
  if (Array.isArray(ch.versions) && ch.versions.length > 0) {
    const validVersions = ch.versions
      .map((v) => ({
        slug: extractLeerSlug(v.link),
        create: typeof v.create === 'number' ? v.create : 0,
      }))
      .filter((v) => Boolean(v.slug))
      .sort((a, b) => b.create - a.create);
    if (validVersions.length > 0) {
      return validVersions[0].slug;
    }
  }
  return extractLeerSlug(ch.link);
}

export async function fetchManhwaWebChapters(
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

  const searchRes = await fetchJson<{ data?: ManhwaWebSearchItem[] }>(
    `${API_BASE}/manhwa/library?buscar=${encodeURIComponent(title.trim())}`
  );
  const items = Array.isArray(searchRes?.data) ? searchRes.data : [];
  if (items.length === 0) return [];

  const ranked = items
    .map((item) => ({ item, score: scoreCandidate(queryNorm, item) }))
    .filter((entry) => entry.score >= 30)
    .sort((a, b) => b.score - a.score || (b.item._numero_cap ?? 0) - (a.item._numero_cap ?? 0))
    .slice(0, 3);

  let detail: ManhwaWebDetailResponse | null = null;
  let matchedItem: ManhwaWebSearchItem | null = null;
  for (const candidate of ranked) {
    const res = await fetchJson<ManhwaWebDetailResponse>(
      `${API_BASE}/manhwa/see/${encodeURIComponent(candidate.item._id)}`
    );
    if (res && Array.isArray(res.chapters) && res.chapters.length > 0) {
      detail = res;
      matchedItem = candidate.item;
      break;
    }
  }

  const rawChapters = Array.isArray(detail?.chapters) ? detail.chapters : [];
  if (!matchedItem || rawChapters.length === 0) return [];

  const seenChapters = new Set<string>();
  const chapters: Array<SpanishChapterItem & { numeric: number }> = [];

  for (const ch of rawChapters) {
    const slug = resolveChapterSlug(ch);
    if (!slug) continue;

    const chStr = ch.chapter !== undefined && ch.chapter !== null ? String(ch.chapter) : null;
    const dedupKey = chStr ?? slug;
    if (seenChapters.has(dedupKey)) continue;
    seenChapters.add(dedupKey);

    const numeric = chStr !== null ? Number.parseFloat(chStr) : Number.NaN;
    chapters.push({
      id: `mw:${slug}`,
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

export async function fetchManhwaWebPages(id: string): Promise<SpanishChapterPages | null> {
  const slug = id.startsWith('mw:') ? id.slice(3) : id;
  if (!slug) return null;

  const candidates = new Set<string>([slug]);
  const base = slug.replace(/_\d+$/, '');
  if (base !== slug) {
    candidates.add(base);
  }
  candidates.add(`${base}_01`);
  candidates.add(`${base}_02`);
  candidates.add(`${base}_03`);

  for (const candidate of candidates) {
    const data = await fetchJson<ManhwaWebChapterResponse>(
      `${API_BASE}/chapters/see_new/${encodeURIComponent(candidate)}`
    );
    if (data && Array.isArray(data.img) && data.img.length > 0) {
      return {
        chapter: data.chapter !== undefined && data.chapter !== null ? String(data.chapter) : null,
        title: data.name ?? null,
        pages: data.img,
      };
    }
  }

  return null;
}
