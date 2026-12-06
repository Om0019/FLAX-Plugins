const unpacker = require('../unpacker');
const { fetchJsonWithTimeout } = require('../http');
const { cleanText, extractYear, mapWithConcurrency, raceTitleSearches } = require('./common');

const BASE_URL = 'https://lamovie.org';
const API_URL = `${BASE_URL}/wp-api/v1`;
const SEARCH_TIMEOUT_MS = 6000;
const PLAYER_TIMEOUT_MS = 5500;
const EPISODES_TIMEOUT_MS = 5000;
const PLAYER_CONCURRENCY = 4;

function scoreCandidate(result, title, originalTitle, year, type, extraTitles = []) {
  if (type === 'movie' && result.type !== 'movies') return 0;
  if (type === 'series' && result.type !== 'tvshows') return 0;

  const cleanTitle = cleanText(title);
  const cleanOriginal = cleanText(originalTitle);
  const cleanExtras = extraTitles.map(cleanText).filter(Boolean);

  const titleWithoutYear = String(result.title || '').replace(/\s*\(\d{4}\)\s*$/, '');
  const cleanResult = cleanText(result.title);
  const cleanResultNoYear = cleanText(titleWithoutYear);
  const cleanOriginalResult = cleanText(result.original_title);
  const cleanSlug = cleanText(String(result.slug || '').replace(/-/g, ' '));
  let score = 0;

  // Exact matches against title (with or without year) or slug
  if (cleanTitle && cleanResultNoYear === cleanTitle) score += 10;
  else if (cleanTitle && (cleanResult.includes(cleanTitle) || cleanSlug.includes(cleanTitle))) score += 4;

  if (cleanOriginal && cleanOriginalResult === cleanOriginal) score += 10;
  else if (cleanOriginal && (cleanOriginalResult.includes(cleanOriginal) || cleanSlug.includes(cleanOriginal))) score += 4;

  for (const cleanExtra of cleanExtras) {
    if (cleanResultNoYear === cleanExtra || cleanOriginalResult === cleanExtra) score += 10;
    else if (cleanResult.includes(cleanExtra) || cleanSlug.includes(cleanExtra)) score += 4;
  }

  if (score === 0) return 0;

  if (year) {
    const resultYear = extractYear(result.release_date || result.title || result.slug);
    if (resultYear && Math.abs(resultYear - year) > 1) return 0;
    if (resultYear === year) score += 8;
  }

  return score;
}

function buildSearchQueries(title, originalTitle, extraTitles = []) {
  const seen = new Set();
  const queries = [];

  function add(q) {
    if (!q) return;
    const clean = String(q).trim();
    const key = clean.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    queries.push(clean);
  }

  // Primary titles first
  add(title);
  add(originalTitle);

  // Subtitle / prefix variants (e.g. "Dune: Part Two" -> "Dune", "Avatar: El camino del agua" -> "Avatar")
  for (const t of [title, originalTitle]) {
    if (!t) continue;
    const colonIdx = t.indexOf(':');
    if (colonIdx > 2) add(t.substring(0, colonIdx));
    const dashIdx = t.indexOf(' - ');
    if (dashIdx > 2) add(t.substring(0, dashIdx));

    // Roman numeral variants: II <-> 2, III <-> 3
    if (/\bII\b/i.test(t)) add(t.replace(/\bII\b/gi, '2'));
    if (/\b2\b/.test(t)) add(t.replace(/\b2\b/g, 'II'));
  }

  // Extra localized titles
  for (const extra of extraTitles) {
    add(extra);
    const colonIdx = String(extra || '').indexOf(':');
    if (colonIdx > 2) add(String(extra).substring(0, colonIdx));
  }

  return queries;
}

async function search(title, originalTitle, year, type, userAgent, signal, extraTitles = []) {
  const queries = buildSearchQueries(title, originalTitle, extraTitles);

  async function runQuery(query) {
    const url = new URL(`${API_URL}/search`);
    url.searchParams.set('postType', 'any');
    url.searchParams.set('q', query);
    url.searchParams.set('postsPerPage', '10');

    try {
      const { res, data } = await fetchJsonWithTimeout(url.toString(), {
        headers: { 'User-Agent': userAgent, 'Accept': 'application/json' },
        signal
      }, SEARCH_TIMEOUT_MS);
      if (!res.ok) return null;
      const posts = Array.isArray(data?.data?.posts) ? data.data.posts : [];
      let bestMatch = null;
      let bestScore = 0;

      for (const post of posts) {
        const score = scoreCandidate(post, title, originalTitle, year, type, extraTitles);
        if (score > bestScore) {
          bestMatch = post;
          bestScore = score;
        }
      }

      return bestMatch;
    } catch (error) {
      console.warn(`LaMovie: Search failed for "${query}": ${error.message}`);
      return null;
    }
  }

  // Race the first two high-confidence queries concurrently
  const racedMatch = await raceTitleSearches(queries.slice(0, 2), runQuery);
  if (racedMatch) return racedMatch;

  for (const query of queries.slice(2)) {
    const match = await runQuery(query);
    if (match) return match;
  }

  return null;
}

async function getEpisodePostId(seriesId, season, episode, userAgent, signal) {
  if (!seriesId || !season || !episode) return null;

  const url = new URL(`${API_URL}/single/episodes/list`);
  url.searchParams.set('_id', seriesId);
  url.searchParams.set('season', season);
  url.searchParams.set('page', '1');
  url.searchParams.set('postsPerPage', '80');

  try {
    const { res, data } = await fetchJsonWithTimeout(url.toString(), {
      headers: { 'User-Agent': userAgent, 'Accept': 'application/json' },
      signal
    }, EPISODES_TIMEOUT_MS);
    if (!res.ok) return null;
    const posts = Array.isArray(data?.data?.posts) ? data.data.posts : [];
    const match = posts.find((post) => String(post.episode_number || post.episode) === String(episode));
    return match?._id || null;
  } catch (error) {
    console.warn(`LaMovie: Episode lookup failed for ${seriesId} S${season}E${episode}: ${error.message}`);
    return null;
  }
}

function isVoeUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /(^|\.)voe(?:-?un-?bl?o?ck)?\.[a-z]{2,}$/i.test(host);
  } catch {
    return false;
  }
}

function isDoodUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.includes('dsvplay.com') || host.includes('dood');
  } catch {
    return false;
  }
}

function isDummyEmbed(url) {
  if (!url || typeof url !== 'string') return true;
  if (/^magnet:/i.test(url)) return true;
  if (url.includes('lamovie.org/embed.html')) return true;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return true;
  return false;
}

function extractCandidates(playerData) {
  const rawEmbeds = Array.isArray(playerData?.data?.embeds) ? playerData.data.embeds : [];
  const rawDownloads = Array.isArray(playerData?.data?.downloads) ? playerData.data.downloads : [];

  const candidates = [];
  const seenUrls = new Set();

  function addCandidate(url, server, lang, quality) {
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    candidates.push({ url, server, lang, quality });
  }

  // Direct player embeds (e.g. vimeos.net)
  for (const embed of rawEmbeds) {
    if (embed?.url && !isDummyEmbed(embed.url)) {
      addCandidate(
        embed.url,
        embed.server || 'Online',
        embed.lang || 'Latino',
        embed.quality || 'Full HD'
      );
    }
  }

  // Streamable direct hosts from downloads (VOE, Doodstream only; ignore file lockers / torrents)
  for (const dl of rawDownloads) {
    const dlUrl = dl?.url;
    if (!dlUrl) continue;
    if (isVoeUrl(dlUrl)) {
      const cleaned = dlUrl.replace(/\/download\/?$/, '');
      addCandidate(cleaned, 'VOE', dl.lang || 'Latino', dl.quality || '1080p');
    } else if (isDoodUrl(dlUrl)) {
      const cleaned = dlUrl.replace(/\/d\//, '/e/');
      addCandidate(cleaned, 'Doodstream', dl.lang || 'Latino', dl.quality || 'HD');
    }
  }

  return candidates;
}

async function scrape(title, originalTitle, year, type, season, episode, options = {}) {
  const { signal, extraTitles = [] } = options;
  const userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  try {
    const match = await search(title, originalTitle, year, type, userAgent, signal, extraTitles);
    if (!match) {
      console.log(`LaMovie: No matching content found for "${title}"`);
      return [];
    }

    let postId = match._id;
    if (type === 'series') {
      postId = await getEpisodePostId(match._id, season, episode, userAgent, signal);
      if (!postId) {
        console.log(`LaMovie: No episode found for "${title}" S${season}E${episode}`);
        return [];
      }
    }

    const playerUrl = new URL(`${API_URL}/player`);
    playerUrl.searchParams.set('postId', postId);
    playerUrl.searchParams.set('demo', '0');

    const { res: playerRes, data: playerData } = await fetchJsonWithTimeout(playerUrl.toString(), {
      headers: { 'User-Agent': userAgent, 'Accept': 'application/json', 'Referer': BASE_URL },
      signal
    }, PLAYER_TIMEOUT_MS);
    if (!playerRes.ok) return [];

    const candidates = extractCandidates(playerData);
    console.log(`LaMovie: Found ${candidates.length} candidate(s) for ${match.title}`);
    if (candidates.length === 0) return [];

    return await mapWithConcurrency(candidates, PLAYER_CONCURRENCY, async (candidate, index) => {
      const resolvedUrl = await unpacker.resolvePlayerStream(candidate.url, userAgent, BASE_URL, { signal });
      if (!resolvedUrl) return null;

      const titleParts = [
        '🇲🇽',
        candidate.lang || 'Latino',
        candidate.quality || candidate.server || `Opcion ${index + 1}`
      ].filter(Boolean);

      return {
        name: 'LaMovie',
        title: titleParts.join(' ').trim(),
        url: resolvedUrl,
        behaviorHints: {
          notWebReady: true,
          proxyHeaders: {
            request: {
              'User-Agent': userAgent,
              'Referer': candidate.url
            }
          }
        }
      };
    });
  } catch (error) {
    console.error(`LaMovie scrape error for "${title}":`, error.message);
    return [];
  }
}

module.exports = { scrape };
