import { fetchManhwaWebChapters, fetchManhwaWebPages } from './sources/manhwaweb.js';
import { fetchOlympusChapters, fetchOlympusPages } from './sources/olympus.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const { pathname, searchParams } = url;

    if (pathname === '/health') {
      return jsonResponse({ status: 'ok', service: 'koma-es-scraper', runtime: 'cloudflare-workers' });
    }

    if (pathname === '/chapters') {
      const title = (searchParams.get('title') ?? '').trim();
      const order = searchParams.get('order') === 'desc' ? 'desc' : 'asc';
      if (!title) {
        return jsonResponse({ error: 'Query parameter "title" is required.' }, 400);
      }

      try {
        let chapters = await fetchManhwaWebChapters(title, order);
        if (chapters.length === 0) {
          chapters = await fetchOlympusChapters(title, order);
        }
        return jsonResponse({ data: chapters, title, order });
      } catch (err) {
        console.error('Worker /chapters error:', err);
        return jsonResponse({ error: 'Failed to fetch Spanish chapters' }, 502);
      }
    }

    if (pathname === '/pages') {
      const id = (searchParams.get('id') ?? '').trim();
      if (!id) {
        return jsonResponse({ error: 'Query parameter "id" is required.' }, 400);
      }

      try {
        const result = id.startsWith('ol:')
          ? await fetchOlympusPages(id)
          : await fetchManhwaWebPages(id);
        if (!result) {
          return jsonResponse({ error: 'Chapter not found', id }, 404);
        }

        const baseUrl = `${url.protocol}//${url.host}`;
        const proxiedPages = result.pages.map(
          (pageUrl) => `${baseUrl}/image?url=${encodeURIComponent(pageUrl)}`
        );

        return jsonResponse({
          chapter: result.chapter,
          title: result.title,
          pages: proxiedPages,
        });
      } catch (err) {
        console.error('Worker /pages error:', err);
        return jsonResponse({ error: 'Failed to fetch Spanish chapter pages' }, 502);
      }
    }

    if (pathname === '/image') {
      const targetUrl = (searchParams.get('url') ?? '').trim();
      if (!targetUrl) {
        return jsonResponse({ error: 'Query parameter "url" is required.' }, 400);
      }

      let parsed: URL;
      try {
        parsed = new URL(targetUrl);
      } catch {
        return jsonResponse({ error: 'Invalid URL.' }, 400);
      }

      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return jsonResponse({ error: 'Unsupported protocol.' }, 400);
      }

      try {
        const referer =
          parsed.hostname.includes('imolbl') || parsed.hostname.includes('olympus')
            ? 'https://olympusbiblioteca.com/'
            : 'https://manhwaweb.com/';

        const upstream = await fetch(parsed.toString(), {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Referer: referer,
          },
        });

        if (!upstream.ok) {
          return jsonResponse({ error: 'Failed to fetch upstream image' }, upstream.status);
        }

        return new Response(upstream.body, {
          status: 200,
          headers: {
            'Content-Type': upstream.headers.get('content-type') || 'image/webp',
            'Cache-Control': 'public, max-age=86400',
            ...CORS_HEADERS,
          },
        });
      } catch (err) {
        console.error('Worker /image error:', err);
        return jsonResponse({ error: 'Image proxy error' }, 502);
      }
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};
