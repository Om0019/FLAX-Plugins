const crypto = require('crypto');
const { fetchTextWithTimeout, fetchJsonWithTimeout } = require('../http');
const unpacker = require('../unpacker');
const { mapWithConcurrency } = require('./common');
const { deriveLinkKey } = require('./embed69');

const TMDB_API_KEY = (typeof process !== 'undefined' && process.env?.TMDB_API_KEY) || 'af3fa2d2239e9d0e6c04a1076d3df76f';
const BASE_URL = 'https://pelispedia.mov';
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const EMBED_RESOLVE_CONCURRENCY = 2;
const MAX_POW_ATTEMPTS = 500000;
const MAX_POW_MS = 3000;

function yieldEventLoop() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function cleanQualityLabel(quality) {
  const value = String(quality || '').trim();
  return /^\d{3,4}p$/i.test(value) || /^(4k|2160p|1080p|720p|480p|360p)$/i.test(value) ? value : '';
}

function toInternalStream(raw) {
  if (!raw || !raw.url) return null;
  const headers = raw.headers && Object.keys(raw.headers).length > 0 ? raw.headers : null;
  const quality = cleanQualityLabel(raw.quality);
  const label = ['🇲🇽 Latino', quality, raw.servername].filter(Boolean).join(' ').trim();

  return {
    name: 'PelisPedia',
    title: label || raw.title || 'PelisPedia',
    url: raw.url,
    behaviorHints: {
      notWebReady: true,
      ...(headers ? { proxyHeaders: { request: headers } } : {})
    }
  };
}

async function resolveImdbId(tmdbId, type, signal) {
  if (!tmdbId) return null;
  const tmdbType = type === 'series' ? 'tv' : 'movie';
  const url = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`;
  try {
    const { res, data } = await fetchJsonWithTimeout(url, { signal }, 3500);
    return res.ok && data?.imdb_id ? data.imdb_id : null;
  } catch {
    return null;
  }
}

async function solvePow(challenge, difficulty, salt) {
  const prefix = '0'.repeat(difficulty);
  const deadline = Date.now() + MAX_POW_MS;
  let nonce = 0;

  while (nonce < MAX_POW_ATTEMPTS) {
    const hash = crypto.createHash('sha256').update(challenge + nonce).digest('hex');
    if (hash.startsWith(prefix)) {
      const key = crypto.createHash('sha256').update(challenge + nonce + salt).digest();
      return { nonce, key };
    }
    nonce++;

    if ((nonce & 0x3ff) === 0) {
      if (Date.now() > deadline) {
        console.warn(`PelisPedia: PoW (difficulty ${difficulty}) timed out after ${nonce} nonces.`);
        return null;
      }
      await yieldEventLoop();
    }
  }
  return null;
}

async function decryptAesLink(encryptedBase64, keyBuffer) {
  try {
    const raw = Buffer.from(encryptedBase64, 'base64');
    const iv = raw.subarray(0, 16);
    const ciphertext = raw.subarray(16);

    const subtle = globalThis.crypto?.subtle || (typeof crypto !== 'undefined' && crypto.webcrypto?.subtle);
    if (subtle) {
      const cryptoKey = await subtle.importKey(
        'raw',
        keyBuffer,
        { name: 'AES-CBC' },
        false,
        ['decrypt']
      );
      const decryptedBuf = await subtle.decrypt(
        { name: 'AES-CBC', iv },
        cryptoKey,
        ciphertext
      );
      return Buffer.from(decryptedBuf).toString('utf8').replace(/`/g, '').trim();
    }

    const decipher = crypto.createDecipheriv('aes-256-cbc', keyBuffer, iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (err) {
    console.error('PelisPedia decryptAesLink error:', err.message);
    return null;
  }
}

function scoreServer(serverName) {
  const s = String(serverName || '').toLowerCase();
  if (s.includes('voe')) return 1;
  if (s.includes('vidhide') || s.includes('morencius') || s.includes('dintezuvio')) return 2;
  if (s.includes('streamwish') || s.includes('hlswish') || s.includes('hglink')) return 5;
  if (s.includes('filemoon') || s.includes('dood')) return 9;
  return 4;
}

async function scrape(title, originalTitle, year, type, season, episode, options = {}) {
  const { tmdbId, imdbId: initialImdb, signal } = options;
  if (!tmdbId && !initialImdb) {
    console.warn('PelisPedia: No TMDB ID or IMDb ID available; skipping.');
    return [];
  }

  const userAgent = DEFAULT_USER_AGENT;

  try {
    const imdbId = initialImdb || await resolveImdbId(tmdbId, type, signal);
    if (!imdbId) {
      console.warn(`PelisPedia: No IMDb ID resolved for TMDB ${tmdbId}`);
      return [];
    }

    const epSuffix = type === 'series'
      ? `-${parseInt(season, 10)}x${String(episode).padStart(2, '0')}`
      : '';
    const pageUrl = `${BASE_URL}/vidurl/${imdbId}${epSuffix}/`;

    const { res, text: html } = await fetchTextWithTimeout(pageUrl, {
      headers: {
        'User-Agent': userAgent,
        'Referer': `${BASE_URL}/`,
        'Accept': 'text/html,application/xhtml+xml'
      },
      signal
    }, 5000);

    console.log(`PelisPedia page status for ${imdbId}:`, res.status, 'HTML length:', html?.length);
    if (!res.ok || !html) return [];

    const dataLinkMatch = html.match(/let\s+dataLink\s*=\s*(\[.+?\]);/s)?.[1];
    const key = await deriveLinkKey(html);
    if (!key || !dataLinkMatch) {
      console.log('PelisPedia: could not derive the link key or find dataLink in HTML');
      return [];
    }
    const powResult = { key };

    let dataLink;
    try {
      dataLink = JSON.parse(dataLinkMatch);
    } catch {
      return [];
    }

    const tracks = {};
    for (const t of dataLink) {
      if (t.video_language) tracks[t.video_language] = t;
    }

    const chosenTrack = tracks['LAT'] || tracks['SUB'] || tracks['ESP'] || dataLink[0];
    if (!chosenTrack || !Array.isArray(chosenTrack.sortedEmbeds)) {
      return [];
    }

    const langLabel = chosenTrack.video_language === 'ESP'
      ? 'Castellano'
      : chosenTrack.video_language === 'SUB'
        ? 'Subtitulado'
        : 'Latino';

    const candidates = [];
    const seenUrls = new Set();

    for (const embed of chosenTrack.sortedEmbeds) {
      if (!embed.link || embed.servername === 'download') continue;
      const decryptedUrl = await decryptAesLink(embed.link, powResult.key);
      if (decryptedUrl && /^https?:\/\//i.test(decryptedUrl) && !seenUrls.has(decryptedUrl)) {
        seenUrls.add(decryptedUrl);
        candidates.push({
          url: decryptedUrl,
          servername: embed.servername || '',
          quality: cleanQualityLabel(embed.quality)
        });
      }
    }

    if (candidates.length === 0) return [];

    candidates.sort((a, b) => scoreServer(a.servername) - scoreServer(b.servername));
    const topCandidates = candidates.slice(0, 3);

    console.log(`PelisPedia: Found ${candidates.length} candidates. Resolving top ${topCandidates.length}:`, topCandidates.map((c) => c.servername));

    const resolved = await mapWithConcurrency(topCandidates, EMBED_RESOLVE_CONCURRENCY, async (candidate) => {
      try {
        const streamUrl = await unpacker.resolvePlayerStream(
          candidate.url,
          userAgent,
          pageUrl,
          { signal }
        );
        if (!streamUrl) return null;

        const serverTag = candidate.servername ? ` ${candidate.servername.toUpperCase()}` : '';
        const qualityTag = candidate.quality ? ` • ${candidate.quality}` : '';
        const title = `🇲🇽 ${langLabel}${serverTag}${qualityTag}`.trim();

        let proxyHeaders = {
          'User-Agent': userAgent
        };

        try {
          const streamHost = new URL(streamUrl).hostname.toLowerCase();
          if (streamHost.includes('cloudwindow-route') || streamHost.includes('voe')) {
            proxyHeaders.Referer = candidate.url;
          }
        } catch {}

        return {
          name: 'PelisPedia',
          title,
          url: streamUrl,
          behaviorHints: {
            notWebReady: true,
            proxyHeaders: {
              request: proxyHeaders
            }
          }
        };
      } catch (err) {
        console.warn(`PelisPedia: Error unpacking ${candidate.servername} (${candidate.url}):`, err.message);
        return null;
      }
    });

    return resolved.filter(Boolean);
  } catch (error) {
    console.error(`PelisPedia scrape error for "${title}":`, error.message);
    return [];
  }
}

module.exports = {
  scrape,
  __test: {
    solvePow,
    decryptAesLink,
    toInternalStream,
    scoreServer
  }
};
