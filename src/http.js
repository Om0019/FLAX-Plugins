const DEFAULT_TIMEOUT_MS = 6000;

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&#038;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function normalizeUrl(value, baseUrl) {
  if (!value) return null;

  let url = decodeHtmlEntities(value).trim();
  url = url.replace(/\\\//g, '/');

  try {
    return new URL(url, baseUrl).toString();
  } catch {
    return null;
  }
}

let currentInvocationSubrequests = 0;
const MAX_SAFE_SUBREQUESTS = 45;

function countSubrequest(url) {
  currentInvocationSubrequests += 1;
  const isCloudflare = typeof WebSocketPair !== 'undefined' || typeof EdgeRuntime !== 'undefined' || (typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers');
  if (isCloudflare && currentInvocationSubrequests > 48) {
    throw new Error(`Subrequest limit reached: ${url}`);
  }
}

function hasSubrequestBudget() {
  return currentInvocationSubrequests < MAX_SAFE_SUBREQUESTS;
}

function resetSubrequests() {
  currentInvocationSubrequests = 0;
}

/**
 * Shared timeout/abort plumbing. `consume` decides how much of the exchange the
 * deadline covers: returning the response ends it at the headers, while reading
 * the body inside `consume` keeps the timer and the caller's signal armed until
 * the body is done.
 */
async function fetchWithDeadline(url, options, timeoutMs, consume) {
  countSubrequest(url);
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const externalSignal = options.signal;
  const abortFromExternalSignal = () => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', abortFromExternalSignal, { once: true });
    }
  }

  const { signal, ...fetchOptions } = options;

  try {
    const res = await fetch(url, {
      ...fetchOptions,
      signal: controller.signal
    });

    return await consume(res);
  } catch (error) {
    if (error.name === 'AbortError') {
      if (!timedOut) {
        throw new Error(`Fetch aborted: ${url}`);
      }
      throw new Error(`Fetch timeout after ${timeoutMs}ms: ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', abortFromExternalSignal);
    }
  }
}

/**
 * Fetches with a deadline on the response *headers* only. Once they arrive the
 * timer is cleared and the caller owns the body, so use this solely when the body
 * is streamed rather than buffered and is bounded some other way — the /proxy
 * route, where pipeline() ends the read when the client disconnects, and HEAD or
 * manual-redirect probes that never read a body at all.
 *
 * If you intend to buffer the body, use fetchTextWithTimeout/fetchJsonWithTimeout.
 * Reading a body off this response is unbounded and, because the caller's signal
 * is unhooked at the headers, uncancellable.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return fetchWithDeadline(url, options, timeoutMs, (res) => res);
}

/**
 * Fetches and buffers the body under a single deadline covering headers *and*
 * body, honouring the caller's signal throughout. A host that returns headers
 * promptly and then trickles (or stalls on) the body is the common failure here,
 * and it is invisible to a headers-only timeout.
 */
async function fetchTextWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return fetchWithDeadline(url, options, timeoutMs, async (res) => ({
    res,
    text: await res.text()
  }));
}

/**
 * Reads at most `maxBytes` from a response and cancels the rest of the transfer.
 * Used by fetchBoundedTextWithTimeout when a Range header cannot be relied on to
 * cap what the server sends back — either because the caller deliberately omits
 * one (a host that 403s on a ranged request to a manifest URL) or because the
 * server is free to ignore it anyway. Without this cap, `res.text()` buffers
 * whatever arrives until the timeout fires, which is unbounded bandwidth and
 * event-loop time for a body that turns out to be large or mislabeled.
 */
async function readBoundedText(res, maxBytes) {
  if (!res.body) return '';

  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

/**
 * As fetchTextWithTimeout, but the byte cap is enforced by us reading the stream
 * rather than by a Range header the server is asked (or trusted) to honour. Use
 * this for a probe that must not send Range at all — some CDNs 403 a ranged
 * request to a manifest URL that a plain GET serves fine — while still needing
 * the same bounded-read guarantee a Range header would otherwise provide.
 */
async function fetchBoundedTextWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = 2048) {
  return fetchWithDeadline(url, options, timeoutMs, async (res) => ({
    res,
    text: await readBoundedText(res, maxBytes)
  }));
}

/**
 * As fetchTextWithTimeout, but parses the body as JSON. `data` is null when the
 * body is absent or not valid JSON, so callers can inspect res.ok/res.status and
 * handle an error page without a parse failure masking the real status.
 */
async function fetchJsonWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const { res, text } = await fetchTextWithTimeout(url, options, timeoutMs);

  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  return { res, text, data };
}

/**
 * Puts a deadline on reading the body of a response obtained through
 * fetchWithTimeout, whose own deadline covers headers only (see its docstring).
 * Needed when a response's shape — e.g. "is this actually a playlist?" — can only
 * be known after headers arrive, so the decision to buffer the body is made too
 * late for fetchTextWithTimeout's single up-front deadline to help. Canceling the
 * body on timeout tears down the underlying connection so the stuck read settles
 * instead of hanging forever.
 */
async function readTextWithDeadline(res, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    res.body?.cancel().catch(() => {});
  }, timeoutMs);

  try {
    return await res.text();
  } catch (error) {
    if (timedOut) {
      throw new Error(`Body read timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  decodeHtmlEntities,
  fetchBoundedTextWithTimeout,
  fetchJsonWithTimeout,
  fetchTextWithTimeout,
  fetchWithTimeout,
  hasSubrequestBudget,
  normalizeUrl,
  readTextWithDeadline,
  resetSubrequests
};
