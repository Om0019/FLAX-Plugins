const cheerio = require('cheerio');
const unpacker = require('../unpacker');
const { fetchJsonWithTimeout, fetchTextWithTimeout, fetchWithTimeout } = require('../http');
const { cleanText, extractCandidateYears, mapWithConcurrency, raceTitleSearches } = require('./common');
const { firstResultInOrder } = require('../concurrency');
const { createTtlCache } = require('../ttl-cache');
const TOKEN_CONCURRENCY = 3;
const SEARCH_TIMEOUT_MS = 4500;
const MAX_PARALLEL_TITLES = 5;
const PAGE_TIMEOUT_MS = 5500;
const API_TIMEOUT_MS = 5000;
const PROBE_TIMEOUT_MS = 2500;

// Statuses that mean "this host is not serving us right now" rather than "this
// title is not here". They are a property of the caller, not of the request, so
// the next request will get the same answer and there is nothing to retry.
const REFUSAL_STATUSES = new Set([401, 403, 405, 429, 503]);
// How long a refusal is trusted for. Short enough that transient blocks or
// single-route challenges clear quickly rather than disabling the source for minutes.
const REFUSAL_TTL_MS = 60 * 1000;
const refusalCache = createTtlCache({ maxEntries: 4 });
const REFUSAL_KEY = 'sololatino.net';

/**
 * The site sits behind Cloudflare, which scores requests partly on how complete
 * their headers look. A lone User-Agent is the shape of a script, so send what the
 * browser the User-Agent claims to be would actually send.
 */
function browserHeaders(userAgent, extra = {}) {
  return {
    'User-Agent': userAgent,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"macOS"',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    ...extra
  };
}

function noteRefusal(status, where) {
  if (!REFUSAL_STATUSES.has(status)) return false;
  if (refusalCache.get(REFUSAL_KEY) === undefined) {
    console.warn(`SoloLatino: Host refused us with HTTP ${status} at ${where}; skipping this source for ${REFUSAL_TTL_MS / 1000}s`);
  }
  refusalCache.set(REFUSAL_KEY, status, REFUSAL_TTL_MS);
  return true;
}


function slugifyTitle(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' y ')
    .replace(/\band\b/g, 'y')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function extractSlug(url) {
  const match = url.match(/\/(?:pelicula|serie)\/([^/?#]+)/);
  return match?.[1] || '';
}


function scoreCandidate(result, targetTitle, originalTargetTitle, year, extraTitles = []) {
  const cleanTargetTitle = cleanText(targetTitle);
  const cleanOriginalTitle = cleanText(originalTargetTitle);
  const cleanExtraTitles = extraTitles.map(cleanText).filter(Boolean);
  const cleanResultTitle = cleanText(result.title);
  const slug = extractSlug(result.url);
  const cleanSlug = cleanText(slug.replace(/-/g, ' '));
  let score = 0;

  if (year) {
    const yearStr = year.toString();
    const candidateYears = extractCandidateYears(result.title, slug);
    if (candidateYears.size > 0 && !candidateYears.has(yearStr)) {
      return 0;
    }
  }

  if (cleanTargetTitle && cleanResultTitle === cleanTargetTitle) score += 5;
  if (cleanOriginalTitle && cleanResultTitle === cleanOriginalTitle) score += 4;
  if (cleanSlug && cleanSlug === cleanTargetTitle) score += 5;
  if (cleanSlug && cleanSlug === cleanOriginalTitle) score += 4;

  if (cleanTargetTitle && (cleanResultTitle.includes(cleanTargetTitle) || cleanTargetTitle.includes(cleanResultTitle))) {
    score += 2;
  }
  if (cleanOriginalTitle && (cleanResultTitle.includes(cleanOriginalTitle) || cleanOriginalTitle.includes(cleanResultTitle))) {
    score += 2;
  }

  for (const cleanExtra of cleanExtraTitles) {
    if (cleanResultTitle === cleanExtra || cleanSlug === cleanExtra) score += 4;
    else if (cleanResultTitle.includes(cleanExtra) || cleanExtra.includes(cleanResultTitle)) score += 2;
  }

  if (score === 0) return 0;

  if (year) {
    const yearStr = year.toString();
    if (result.title.includes(yearStr) || cleanResultTitle.includes(yearStr) || cleanSlug.includes(yearStr)) {
      score += 8;
    }
  }

  return score;
}

function buildFallbackUrls(type, title, originalTitle, extraTitles = []) {
  const basePath = type === 'series' ? 'serie' : 'pelicula';
  const candidates = [];
  const seen = new Set();

  for (const value of [title, originalTitle, ...extraTitles]) {
    const slug = slugifyTitle(value);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    candidates.push({
      url: `https://sololatino.net/${basePath}/${slug}`,
      title: value || slug
    });
  }

  return candidates;
}

function extractPageIdentityText(html) {
  const $ = cheerio.load(html || '');
  return [
    $('title').text(),
    $('meta[property="og:title"]').attr('content'),
    $('meta[name="description"]').attr('content'),
    $('h1').first().text(),
    $('h2').first().text()
  ].filter(Boolean).join(' ');
}

function pageHasRequestedYear(html, year) {
  if (!year) return true;
  const identityText = extractPageIdentityText(html);
  const years = extractCandidateYears(identityText);
  return years.has(year.toString());
}

async function probeFallbackCandidate(candidate, year, userAgent, signal) {
  const { res: probeRes, text: html } = await fetchTextWithTimeout(candidate.url, {
    headers: browserHeaders(userAgent),
    signal
  }, PROBE_TIMEOUT_MS);

  if (!probeRes.ok) {
    // Worth a line of its own: a refusal here and a genuine 404 both used to end as
    // a bare "No matching content found", which reads as "the site does not have
    // this title" when it can equally mean the host turned us away.
    console.warn(`SoloLatino: Fallback probe ${candidate.url} returned HTTP ${probeRes.status}`);
    noteRefusal(probeRes.status, 'fallback probe');
    return null;
  }
  if (year && !pageHasRequestedYear(html, year)) {
    console.log(`SoloLatino: Rejecting fallback ${candidate.url}; page does not contain requested year ${year}`);
    return null;
  }

  return candidate;
}

function scorePlayerToken(playerInfo) {
  const label = (playerInfo.name || '').toLowerCase();

  if (label.includes('principal') || label.includes('pelisserieshoy')) return 0;
  if (label.includes('latino') || label.includes('slplayer') || label.includes('servidor 1')) return 1;
  if (label.includes('servidor 2') || label.includes('premium')) return 2;
  if (label.includes('vip') || label.includes('hydrax') || label.includes('fembed')) return 9;
  return 4;
}

function sortPlayerTokens(playerTokens) {
  return [...playerTokens].sort((a, b) => scorePlayerToken(a) - scorePlayerToken(b));
}

function qHash(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0).toString(16);
}

function extractQv(html) {
  const qkMatch = html.match(/var\s+_qk\s*=\s*(\[[^\]]+\])/)?.[1];
  if (!qkMatch) return '';
  try {
    const qk = JSON.parse(qkMatch);
    const q9Match = html.match(/function\s+_q9\(\)\s*\{\s*return\s+([^;]+);\s*\}/);
    if (q9Match) {
      const indices = [...q9Match[1].matchAll(/_qk\[(\d+)\]/g)].map((m) => parseInt(m[1], 10));
      if (indices.length > 0) {
        return indices.map((idx) => qk[idx] || '').join('');
      }
    }
    return (qk[1] || '') + (qk[3] || '') + (qk[0] || '') + (qk[2] || '');
  } catch (_) {
    return '';
  }
}

function cleanServerLabel(label) {
  if (!label) return 'Principal';
  const cleaned = label.replace(/[^\p{L}\p{N}\s+]/gu, '').trim();
  return cleaned || 'Principal';
}

const PELISSERIESHOY_ORIGIN = 'https://player.pelisserieshoy.com';
const PELISSERIESHOY_MAX_SERVERS = 4;
const PELISSERIESHOY_CONCURRENCY = 3;
const PELISSERIESHOY_SERVER_TIMEOUT_MS = 2500;

function pelisserieshoyHeaders(userAgent, streamUrl) {
  return {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': userAgent,
    'Referer': streamUrl,
    'Origin': PELISSERIESHOY_ORIGIN
  };
}

/**
 * Turns one entry of the pelisserieshoy server list into a direct stream.
 * For MP4 it resolves the redirect; for HLS it constructs the player proxy URL with signature.
 */
async function resolvePelisserieshoyServer(serverValue, serverName, token, qv, qt, userAgent, streamUrl, signal) {
  const { res: playValRes, data: playValJson } = await fetchJsonWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
    method: 'POST',
    headers: pelisserieshoyHeaders(userAgent, streamUrl),
    signal,
    body: new URLSearchParams({
      a: '2',
      v: serverValue,
      tok: token,
      rt: qv,
      tk: qt,
      ao: 'https://sololatino.net'
    })
  }, PELISSERIESHOY_SERVER_TIMEOUT_MS);

  if (!playValRes.ok || !playValJson) return null;

  // Case 1: Direct MP4 redirect
  if (playValJson.type === 'mp4' && playValJson.u) {
    const pathUrl = `${PELISSERIESHOY_ORIGIN}${playValJson.u}`;
    const redirectCheck = await fetchWithTimeout(pathUrl, {
      method: 'GET',
      headers: { 'User-Agent': userAgent, 'Referer': streamUrl },
      redirect: 'manual',
      signal
    }, PELISSERIESHOY_SERVER_TIMEOUT_MS);

    const directUrl = [301, 302].includes(redirectCheck.status)
      ? redirectCheck.headers.get('location')
      : null;
    if (!directUrl) return null;

    // Verify reachable and not 404/expired link
    try {
      const probe = await fetchWithTimeout(directUrl, {
        method: 'HEAD',
        headers: { 'User-Agent': userAgent, 'Range': 'bytes=0-100' },
        signal
      }, 1500);
      if ([404, 410, 403].includes(probe.status)) {
        console.warn(`SoloLatino: pelisserieshoy MP4 link is not reachable (HTTP ${probe.status})`);
        return null;
      }
    } catch (_) {}

    const formattedUrl = directUrl.includes('.bin') ? `${directUrl}#.mp4` : directUrl;
    return {
      name: 'SoloLatino',
      title: `🇲🇽 ${cleanServerLabel(serverName)} [MP4]`,
      url: formattedUrl,
      behaviorHints: {
        notWebReady: true,
        proxyHeaders: {
          request: {
            'User-Agent': userAgent
          }
        }
      }
    };
  }

  // Case 2: HLS stream with security signature
  if (playValJson.u) {
    if (playValJson.sig) {
      const hlsProxyUrl = `${PELISSERIESHOY_ORIGIN}/p.php?url=${encodeURIComponent(playValJson.u)}&sig=${encodeURIComponent(playValJson.sig)}`;

      // Fast playability probe: confirm master playlist returns 200 with #EXTM3U
      try {
        const probe = await fetchTextWithTimeout(hlsProxyUrl, {
          headers: { 'User-Agent': userAgent, 'Referer': `${PELISSERIESHOY_ORIGIN}/` },
          signal
        }, 1500);
        if (!probe.res.ok || !probe.text.includes('#EXTM3U')) {
          return null;
        }
      } catch (_) {
        return null;
      }

      return {
        name: 'SoloLatino',
        title: `🇲🇽 ${cleanServerLabel(serverName)} [HLS]`,
        url: hlsProxyUrl,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': userAgent,
              'Referer': `${PELISSERIESHOY_ORIGIN}/`
            }
          }
        }
      };
    }

    if (playValJson.u.startsWith('/')) {
      return {
        name: 'SoloLatino',
        title: `🇲🇽 ${cleanServerLabel(serverName)}`,
        url: `${PELISSERIESHOY_ORIGIN}${playValJson.u}`,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': userAgent,
              'Referer': `${PELISSERIESHOY_ORIGIN}/`
            }
          }
        }
      };
    }

    if (playValJson.u.startsWith('http')) {
      return {
        name: 'SoloLatino',
        title: `🇲🇽 ${cleanServerLabel(serverName)}`,
        url: playValJson.u,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': userAgent
            }
          }
        }
      };
    }
  }

  return null;
}

/**
 * SoloLatino's native player (pelisserieshoy).
 * Performs the required token and anti-bot handshake (rt, tk, ao) to extract playable streams.
 */
async function resolvePelisserieshoy(streamUrl, userAgent, signal) {
  const { res: pageRes, text: html } = await fetchTextWithTimeout(streamUrl, {
    headers: { 'User-Agent': userAgent, 'Referer': 'https://sololatino.net/' },
    signal
  }, PAGE_TIMEOUT_MS);
  if (!pageRes.ok || !html) return [];

  const token = html.match(/const\s+_t\s*=\s*['"]([^'"]+)['"]/)?.[1];
  if (!token) return [];

  const qc = html.match(/var\s+_qc\s*=\s*['"]([^'"]+)['"]/)?.[1] || '';
  const qv = extractQv(html);
  const qt = qHash((qv || '') + '|clk|' + qc);

  // Register the click the player would have made with the anti-bot parameters
  await fetchWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
    method: 'POST',
    headers: pelisserieshoyHeaders(userAgent, streamUrl),
    signal,
    body: new URLSearchParams({
      a: 'click',
      tok: token,
      ts: '1',
      rt: qv,
      tk: qt,
      ao: 'https://sololatino.net'
    })
  }, API_TIMEOUT_MS);

  const { res: sListRes, data: sListJson } = await fetchJsonWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
    method: 'POST',
    headers: pelisserieshoyHeaders(userAgent, streamUrl),
    signal,
    body: new URLSearchParams({
      a: '1',
      tok: token,
      rt: qv,
      tk: qt,
      ao: 'https://sololatino.net'
    })
  }, API_TIMEOUT_MS);

  if (!sListRes.ok || !sListJson) return [];

  const serverList = (sListJson.langs_s && sListJson.langs_s.LAT) || sListJson.s || [];
  if (!Array.isArray(serverList) || serverList.length === 0) return [];

  const candidates = serverList.slice(0, PELISSERIESHOY_MAX_SERVERS).map((entry) => ({
    name: Array.isArray(entry) ? entry[0] : 'Servidor',
    value: Array.isArray(entry) ? entry[1] : entry
  })).filter((c) => Boolean(c.value));

  const results = await mapWithConcurrency(candidates, PELISSERIESHOY_CONCURRENCY, async (c) => {
    try {
      return await resolvePelisserieshoyServer(c.value, c.name, token, qv, qt, userAgent, streamUrl, signal);
    } catch (error) {
      console.warn(`SoloLatino: pelisserieshoy server ${c.name} failed: ${error.message}`);
      return null;
    }
  });

  return results.filter(Boolean);
}

/**
 * SoloLatino Scraper
 */
async function scrape(title, originalTitle, year, type, season, episode, options = {}) {
  const { signal, extraTitles = [] } = options;
  const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  // A refusal is about the caller, not the title, so a fresh one means every
  // request this scraper would make is already answered. Bailing here hands the
  // orchestrator its empty result immediately instead of ten seconds from now.
  const activeRefusal = refusalCache.get(REFUSAL_KEY);
  if (activeRefusal !== undefined) {
    console.log(`SoloLatino: Skipping source; host last refused us with HTTP ${activeRefusal}`);
    return [];
  }

  let hostRefused = false;

  async function performSearch(searchQuery) {
    const searchUrl = `https://sololatino.net/buscar?q=${encodeURIComponent(searchQuery)}`;
    const { res, text: html } = await fetchTextWithTimeout(searchUrl, {
      headers: browserHeaders(userAgent),
      signal
    }, SEARCH_TIMEOUT_MS);
    console.log(`SoloLatino search HTTP status for ${searchQuery}: ${res.status}`);
    if (!res.ok) {
      // Only /buscar sits behind Cloudflare's browser challenge; the title pages
      // themselves are served normally. So a refused search is not a refusal of the
      // host: it just means falling through to the direct URL guesses below, and the
      // page and handshake requests still record a genuine host-wide refusal.
      if (REFUSAL_STATUSES.has(res.status)) hostRefused = true;
      return null;
    }
    const $ = cheerio.load(html);
    const results = [];

    $('a').each((i, el) => {
      const href = $(el).attr('href') || '';
      const text = $(el).text().trim().replace(/\s+/g, ' ');
      const isMovieLink = href.includes('/pelicula/');
      const isSeriesLink = href.includes('/serie/');

      if (href && (isMovieLink || isSeriesLink)) {
        if ((type === 'movie' && isMovieLink) || (type === 'series' && isSeriesLink)) {
          results.push({ url: href, title: text });
        }
      }
    });

    const uniqueResults = [];
    const seenUrls = new Set();
    for (const r of results) {
      if (r.url.includes('/serie/') && !/\/serie\/[^/]+\/?$/.test(r.url)) {
        continue;
      }

      if (!seenUrls.has(r.url)) {
        seenUrls.add(r.url);
        uniqueResults.push(r);
      }
    }

    let bestMatch = null;
    let bestScore = 0;

    for (const r of uniqueResults) {
      const score = scoreCandidate(r, title, originalTitle, year, extraTitles);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = r;
      }
    }

    // The count separates the two ways a search comes back empty: zero candidates
    // means the response carried no result links at all (an interstitial or a
    // layout change), while candidates that all scored zero means the page was
    // fine and the scoring rejected them.
    console.log(`SoloLatino performSearch("${searchQuery}") found ${uniqueResults.length} candidate(s), best score ${bestScore}`);

    return bestMatch;
  }

  try {
    // PLUGIN ONLY: every title is searched at once (priority order still decides the winner)
    // and every guessed page address is probed at once. Done one after another, a title the
    // site does not have cost a round trip per title and per guess, and on a slow site that
    // alone used up the whole time limit.
    const triedClean = new Set();
    const searchTitles = [];
    for (const candidateTitle of [title, originalTitle, ...extraTitles]) {
      const clean = cleanText(candidateTitle);
      if (!clean || triedClean.has(clean)) continue;
      triedClean.add(clean);
      searchTitles.push(candidateTitle);
    }
    let bestMatch = await raceTitleSearches(searchTitles.slice(0, MAX_PARALLEL_TITLES), performSearch);

    if (!bestMatch && refusalCache.get(REFUSAL_KEY) === undefined) {
      const guesses = buildFallbackUrls(type, title, originalTitle, extraTitles);
      bestMatch = await raceTitleSearches(guesses, async (candidate) => {
        // A page refusal means the whole host is turning us away; stop guessing.
        if (refusalCache.get(REFUSAL_KEY) !== undefined) return null;
        try {
          const probedCandidate = await probeFallbackCandidate(candidate, year, userAgent, signal);
          if (probedCandidate) console.log(`SoloLatino: Using direct URL fallback ${probedCandidate.url}`);
          return probedCandidate || null;
        } catch (err) {
          console.warn(`SoloLatino: Fallback probe failed for ${candidate.url}:`, err.message);
          return null;
        }
      });
    }

    if (!bestMatch) {
      console.log(`SoloLatino: No matching content found for "${title}"`);
      return [];
    }

    // Determine target page URL based on movie vs TV series episode
    let targetPageUrl = bestMatch.url;
    if (type === 'series') {
      // Structure: https://sololatino.net/serie/slug/temporada-X/episodio-Y
      // Ensure there are no trailing slashes in bestMatch.url
      const baseUrlClean = bestMatch.url.replace(/\/$/, '');
      targetPageUrl = `${baseUrlClean}/temporada-${season}/episodio-${episode}`;
    }

    console.log(`SoloLatino: Matched content URL: ${targetPageUrl}`);

    // 2. Establish session cookies and load the content page. The page request
    // carries no cookies, so it does not depend on the handshake and there is no
    // reason to queue behind it — running them one after the other spent a whole
    // round trip inside the longest scraper budget of the six, which is the one
    // that most often decides whether the orchestrator's fast return fires.
    // Settled rather than Promise.all: a rejection here must not leave the other
    // request's rejection unhandled, and the handshake failure is still the one
    // reported first.
    const csrfRequest = fetchWithTimeout('https://sololatino.net/sanctum/csrf-cookie', {
      headers: browserHeaders(userAgent, {
        'Accept': 'application/json',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin'
      }),
      signal
    }, API_TIMEOUT_MS);
    const pageRequest = fetchTextWithTimeout(targetPageUrl, {
      headers: browserHeaders(userAgent),
      signal
    }, PAGE_TIMEOUT_MS);

    const [csrfOutcome, pageOutcome] = await Promise.allSettled([csrfRequest, pageRequest]);
    if (csrfOutcome.status === 'rejected') throw csrfOutcome.reason;
    if (pageOutcome.status === 'rejected') throw pageOutcome.reason;

    const csrfRes = csrfOutcome.value;
    if (!csrfRes.ok) {
      console.warn(`SoloLatino: Sanctum handshake failed with status ${csrfRes.status}`);
      noteRefusal(csrfRes.status, 'sanctum handshake');
      return [];
    }

    const setCookies = typeof csrfRes.headers.getSetCookie === 'function' ? csrfRes.headers.getSetCookie() : [];
    let xsrfCookieVal = '';
    let sessionCookieVal = '';
    for (const cookie of setCookies) {
      if (cookie.startsWith('XSRF-TOKEN=')) {
        xsrfCookieVal = cookie.split(';')[0].substring('XSRF-TOKEN='.length);
      } else if (cookie.startsWith('sololatinonet-session=')) {
        sessionCookieVal = cookie.split(';')[0].substring('sololatinonet-session='.length);
      }
    }

    if (!xsrfCookieVal) {
      console.warn('SoloLatino: Sanctum response did not return XSRF-TOKEN cookie.');
      return [];
    }

    const decodedXSRF = decodeURIComponent(xsrfCookieVal);
    const cookieString = `XSRF-TOKEN=${xsrfCookieVal}; sololatinonet-session=${sessionCookieVal}`;

    // 3. Read the content page (movie or episode details) fetched above for the
    // CSRF token and the player tokens.
    const { res: pageRes, text: pageHtml } = pageOutcome.value;
    if (!pageRes.ok) {
      console.warn(`SoloLatino: Failed to fetch target page: ${targetPageUrl} (${pageRes.status})`);
      noteRefusal(pageRes.status, 'content page');
      return [];
    }
    const pageDoc = cheerio.load(pageHtml);

    // Read the CSRF token from HTML metadata
    const csrfToken = pageDoc('meta[name="csrf-token"]').attr('content');
    if (!csrfToken) {
      console.warn('SoloLatino: CSRF token not found in meta tags.');
      return [];
    }

    // Extract all player tokens from the server buttons
    const playerTokens = [];
    pageDoc('.server-btn').each((i, el) => {
      const token = pageDoc(el).attr('data-player-token');
      const serverName = pageDoc(el).text().trim() || `Servidor ${i + 1}`;
      if (token) {
        playerTokens.push({
          name: serverName,
          token: token
        });
      }
    });

    console.log(`SoloLatino: Found ${playerTokens.length} player tokens`);
    const sortedPlayerTokens = sortPlayerTokens(playerTokens);

    async function resolveToken(pInfo) {
      try {
        const { res: apiRes, data: apiJson } = await fetchJsonWithTimeout('https://sololatino.net/api/player-url', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-XSRF-TOKEN': decodedXSRF,
            'User-Agent': userAgent,
            'Cookie': cookieString,
            'Referer': targetPageUrl,
            'Origin': 'https://sololatino.net'
          },
          signal,
          body: JSON.stringify({ t: pInfo.token })
        }, API_TIMEOUT_MS);

        if (apiRes.status === 200 && apiJson && apiJson.url) {
          const streamUrl = apiJson.url;
          if (streamUrl.includes('player.pelisserieshoy.com')) {
            const pelisStreams = await resolvePelisserieshoy(streamUrl, userAgent, signal);
            return pelisStreams || [];
          }

          const isIframe = apiJson.type === 'iframe' || streamUrl.includes('embed') || streamUrl.includes('player') || streamUrl.includes('/f/');
          let directUrl = null;
          if (isIframe) {
            try {
              directUrl = await unpacker.resolvePlayerStream(streamUrl, userAgent, 'https://sololatino.net/', { signal });
            } catch (e) {
              console.error(`SoloLatino: Error unpacking iframe ${streamUrl}:`, e.message);
            }
          } else {
            directUrl = streamUrl;
          }

          if (directUrl) {
            return [{
              name: 'SoloLatino',
              title: `🇲🇽 ${pInfo.name}`,
              url: directUrl,
              behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                  request: {
                    'User-Agent': userAgent,
                    'Referer': streamUrl || 'https://sololatino.net/'
                  }
                }
              }
            }];
          }
        } else {
          console.warn(`SoloLatino: API /api/player-url returned status ${apiRes.status} for server ${pInfo.name}`);
        }
      } catch (err) {
        console.error(`SoloLatino: Error requesting player URL for server ${pInfo.name}:`, err.message);
      }
      return [];
    }

    // Prioritize speed & effectiveness:
    // If SoloLatino's native Principal player is present, resolve it first.
    // It answers in <1s with high-bitrate direct MP4 and HLS streams.
    const principalTokens = sortedPlayerTokens.filter((t) => scorePlayerToken(t) === 0);
    const fallbackTokens = sortedPlayerTokens.filter((t) => scorePlayerToken(t) > 0 && scorePlayerToken(t) < 8);

    if (principalTokens.length > 0) {
      const principalResults = await resolveToken(principalTokens[0]);
      if (principalResults && principalResults.length > 0) {
        return principalResults;
      }
    }

    // Fallback if Principal token wasn't present or returned no streams
    const fallbackResults = await mapWithConcurrency(fallbackTokens, TOKEN_CONCURRENCY, resolveToken);
    return fallbackResults.flat();
  } catch (error) {
    console.error(`SoloLatino scrape error for "${title}":`, error.message);
    return [];
  }
}

module.exports = {
  scrape,
  __test: {
    scoreCandidate,
    extractPageIdentityText,
    pageHasRequestedYear,
    buildFallbackUrls,
    browserHeaders,
    refusalCache,
    REFUSAL_KEY,
    REFUSAL_STATUSES
  }
};
