import { fetchAnzMangaChapters, fetchAnzMangaPages } from './anzmanga.js';
import { fetchComickChapters, fetchComickPages } from './comick.js';
import {
  fetchManhwaWebChapters,
  fetchManhwaWebPages,
  type SpanishChapterItem,
  type SpanishChapterPages,
} from './manhwaweb.js';
import { fetchOlympusChapters, fetchOlympusPages } from './olympus.js';

export type { SpanishChapterItem, SpanishChapterPages };

export async function fetchAllSpanishChapters(
  title: string,
  order: 'asc' | 'desc' = 'asc'
): Promise<SpanishChapterItem[]> {
  const results = await Promise.allSettled([
    fetchComickChapters(title, order),
    fetchManhwaWebChapters(title, order),
    fetchAnzMangaChapters(title, order),
  ]);

  const byChapter = new Map<string, SpanishChapterItem & { numeric: number }>();

  for (const settled of results) {
    if (settled.status !== 'fulfilled') continue;
    for (const ch of settled.value) {
      const numeric =
        ch.chapter !== null ? Number.parseFloat(ch.chapter) : Number.NaN;
      const key = Number.isFinite(numeric)
        ? `n:${numeric}`
        : `s:${ch.chapter ?? ch.id}`;
      if (!byChapter.has(key)) {
        byChapter.set(key, {
          ...ch,
          numeric: Number.isFinite(numeric) ? numeric : 0,
        });
      }
    }
  }

  if (byChapter.size === 0) {
    try {
      const olympusChapters = await fetchOlympusChapters(title, order);
      for (const ch of olympusChapters) {
        const numeric =
          ch.chapter !== null ? Number.parseFloat(ch.chapter) : Number.NaN;
        const key = Number.isFinite(numeric)
          ? `n:${numeric}`
          : `s:${ch.chapter ?? ch.id}`;
        if (!byChapter.has(key)) {
          byChapter.set(key, {
            ...ch,
            numeric: Number.isFinite(numeric) ? numeric : 0,
          });
        }
      }
    } catch {
      // Ignore Olympus fallback errors
    }
  }

  if (byChapter.size === 0) return [];

  const merged = Array.from(byChapter.values());
  merged.sort((a, b) => (order === 'desc' ? b.numeric - a.numeric : a.numeric - b.numeric));
  return merged.map(({ numeric: _n, ...rest }) => rest);
}

export async function fetchSpanishPagesById(
  id: string
): Promise<SpanishChapterPages | null> {
  if (id.startsWith('ck:')) return fetchComickPages(id);
  if (id.startsWith('az:')) return fetchAnzMangaPages(id);
  if (id.startsWith('ol:')) return fetchOlympusPages(id);
  return fetchManhwaWebPages(id);
}

const ALLOWED_IMAGE_HOST_SUFFIXES = [
  'img1mw.xyz',
  'img2mw.xyz',
  'manhwaweb.com',
  'comicknew.pictures',
  'comick.pictures',
  'comick.art',
  'imolbl1.site',
  'imolbl2.site',
  'olympusbiblioteca.com',
  'anzmanga25.com',
  'drive.google.com',
  'googleusercontent.com',
  'blogspot.com',
  'imgur.com',
];

export function isAllowedScraperImageHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '::1' ||
    host.startsWith('127.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host)
  ) {
    return false;
  }
  return ALLOWED_IMAGE_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

export function getRefererForImageHost(hostname: string): string | null {
  const host = hostname.toLowerCase();
  if (host.includes('drive.google') || host.includes('googleusercontent')) {
    return null;
  }
  if (host.includes('comick')) return 'https://comick.art/';
  if (host.includes('anzmanga')) return 'https://www.anzmanga25.com/';
  if (host.includes('imolbl') || host.includes('olympus')) {
    return 'https://olympusbiblioteca.com/';
  }
  return 'https://manhwaweb.com/';
}
