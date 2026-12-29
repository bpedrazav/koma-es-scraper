import cors from 'cors';
import 'dotenv/config';
import express from 'express';
import {
  fetchAllSpanishChapters,
  fetchSpanishPagesById,
  getRefererForImageHost,
  isAllowedScraperImageHost,
  type SpanishChapterItem,
} from './sources/index.js';

const app = express();
const PORT = process.env.PORT || 4000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(cors());
app.use(express.json());

function createRateLimiter(maxRequests: number, windowMs: number): express.RequestHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 2000) {
      for (const [key, entry] of hits) {
        if (entry.resetAt <= now) hits.delete(key);
      }
    }

    const ip = req.ip || 'unknown';
    const current = hits.get(ip);
    if (!current || current.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (current.count >= maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many requests' });
      return;
    }

    current.count += 1;
    next();
  };
}

const apiLimiter = createRateLimiter(60, 60_000);
const imageLimiter = createRateLimiter(400, 60_000);

function getBaseUrl(req: express.Request): string {
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = req.headers['x-forwarded-proto']?.toString().split(',')[0]?.trim() || req.protocol;
  return `${proto}://${req.get('host')}`;
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'koma-es-scraper' });
});

app.get('/chapters', apiLimiter, async (req, res) => {
  const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
  const order = req.query.order === 'desc' ? 'desc' : 'asc';

  if (!title) {
    res.status(400).json({ error: 'Query parameter "title" is required.' });
    return;
  }

  try {
    const chapters: SpanishChapterItem[] = await fetchAllSpanishChapters(title, order);
    res.json({ data: chapters, title, order });
  } catch (err) {
    console.error('Error in /chapters:', err);
    res.status(502).json({ error: 'Failed to fetch Spanish chapters' });
  }
});

app.get('/pages', apiLimiter, async (req, res) => {
  const id = typeof req.query.id === 'string' ? req.query.id.trim() : '';

  if (!id) {
    res.status(400).json({ error: 'Query parameter "id" is required.' });
    return;
  }

  try {
    const result = await fetchSpanishPagesById(id);
    if (!result) {
      res.status(404).json({ error: 'Chapter not found', id });
      return;
    }

    const baseUrl = getBaseUrl(req);
    const proxiedPages = result.pages.map(
      (pageUrl) => `${baseUrl}/image?url=${encodeURIComponent(pageUrl)}`
    );

    res.json({
      chapter: result.chapter,
      title: result.title,
      pages: proxiedPages,
    });
  } catch (err) {
    console.error('Error in /pages:', err);
    res.status(502).json({ error: 'Failed to fetch Spanish chapter pages' });
  }
});

app.get('/image', imageLimiter, async (req, res) => {
  const targetUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!targetUrl) {
    res.status(400).json({ error: 'Query parameter "url" is required.' });
    return;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    res.status(400).json({ error: 'Invalid URL.' });
    return;
  }

  if (parsed.protocol !== 'https:' || !isAllowedScraperImageHost(parsed.hostname)) {
    res.status(403).json({ error: 'Image host not allowed.' });
    return;
  }

  try {
    const referer = getRefererForImageHost(parsed.hostname);
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    };
    if (referer) {
      headers.Referer = referer;
    }

    const upstream = await fetch(parsed.toString(), {
      headers,
      signal: AbortSignal.timeout(12000),
    });

    if (!upstream.ok) {
      res.status(upstream.status).json({ error: 'Failed to fetch upstream image' });
      return;
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      res.status(502).json({ error: 'Upstream did not return an image' });
      return;
    }

    const contentLengthHeader = upstream.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: 'Image too large' });
      return;
    }

    const arrayBuffer = await upstream.arrayBuffer();
    if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: 'Image too large' });
      return;
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(arrayBuffer));
  } catch (err) {
    console.error('Error in /image:', err);
    res.status(502).json({ error: 'Image proxy error' });
  }
});

app.listen(PORT, () => {
  console.log(`koma-es-scraper running on http://localhost:${PORT}`);
});
