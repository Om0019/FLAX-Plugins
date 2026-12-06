/* Prepended to every provider. Plain ES5 on purpose: it runs before anything else. */
(function (g) {
  'use strict';

  // ---- timers: absent on Nuvio TV. Honour the delay with a microtask spin, which is
  // what the other providers do there; clearTimeout stops it.
  var timerId = 0;
  var live = {};
  var spinTimers = typeof g.setTimeout !== 'function';
  if (spinTimers) {
    g.setTimeout = function (fn, ms) {
      var id = ++timerId;
      var due = Date.now() + (Number(ms) || 0);
      live[id] = true;
      var args = Array.prototype.slice.call(arguments, 2);
      (function tick() {
        if (!live[id]) return;
        if (Date.now() >= due) { delete live[id]; fn.apply(null, args); return; }
        Promise.resolve().then(tick);
      })();
      return id;
    };
    g.clearTimeout = function (id) { delete live[id]; };
    g.setInterval = function () { return 0; };
    g.clearInterval = function () {};
  }

  // ---- timers: a host may keep a plugin "running" until every timer it ever scheduled has
  // fired, cleared or not. A 12 s budget timer then holds every plugin for 12 s even when it
  // finished in one. So no long timer is ever armed: a delay is a chain of short native
  // timers that re-checks the clock, and clearTimeout stops the chain at once.
  if (!spinTimers) {
    var nativeSet = g.setTimeout;
    var nativeClear = typeof g.clearTimeout === 'function' ? g.clearTimeout : function () {};
    var CHUNK_MS = 150;
    var chains = {};
    var chainId = 0;
    g.setTimeout = function (fn, ms) {
      var id = ++chainId;
      var due = Date.now() + (Number(ms) || 0);
      var args = Array.prototype.slice.call(arguments, 2);
      function arm() {
        var left = due - Date.now();
        chains[id] = nativeSet(function () {
          if (!(id in chains)) return;
          if (due - Date.now() > 0) { arm(); return; }
          delete chains[id];
          fn.apply(null, args);
        }, Math.max(0, Math.min(left, CHUNK_MS)));
      }
      arm();
      return id;
    };
    g.clearTimeout = function (id) {
      if (!(id in chains)) return;
      var handle = chains[id];
      delete chains[id];
      nativeClear(handle);
    };
  }

  // ---- URL / URLSearchParams: Nuvio's are partial (searchParams.set() does not reach
  // href), and the scrapers build request URLs that way. Replaced only when broken.
  function enc(s) { return encodeURIComponent(s).replace(/%20/g, '+').replace(/[!'()~]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  function dec(s) { try { return decodeURIComponent(String(s).replace(/\+/g, ' ')); } catch (e) { return s; } }

  function SearchParams(init) {
    this._p = [];
    if (init == null) return;
    if (typeof init === 'object' && typeof init.length !== 'number' && !init._p) {
      for (var k in init) if (Object.prototype.hasOwnProperty.call(init, k)) this._p.push([String(k), String(init[k])]);
    } else if (init._p) {
      this._p = init._p.map(function (e) { return e.slice(); });
    } else if (typeof init === 'object') {
      for (var i = 0; i < init.length; i++) this._p.push([String(init[i][0]), String(init[i][1])]);
    } else {
      var s = String(init).replace(/^\?/, '');
      if (s) s.split('&').forEach(function (part) {
        if (!part) return;
        var eq = part.indexOf('=');
        this._p.push(eq < 0 ? [dec(part), ''] : [dec(part.slice(0, eq)), dec(part.slice(eq + 1))]);
      }, this);
    }
  }
  SearchParams.prototype = {
    append: function (k, v) { this._p.push([String(k), String(v)]); },
    delete: function (k) { this._p = this._p.filter(function (e) { return e[0] !== String(k); }); },
    get: function (k) { for (var i = 0; i < this._p.length; i++) if (this._p[i][0] === String(k)) return this._p[i][1]; return null; },
    getAll: function (k) { return this._p.filter(function (e) { return e[0] === String(k); }).map(function (e) { return e[1]; }); },
    has: function (k) { return this.get(k) !== null; },
    set: function (k, v) {
      k = String(k); v = String(v);
      var found = false;
      this._p = this._p.filter(function (e) { if (e[0] !== k) return true; if (found) return false; e[1] = v; found = true; return true; });
      if (!found) this._p.push([k, v]);
    },
    forEach: function (fn, thisArg) { this._p.forEach(function (e) { fn.call(thisArg, e[1], e[0], this); }, this); },
    keys: function () { return this._p.map(function (e) { return e[0]; })[Symbol.iterator](); },
    values: function () { return this._p.map(function (e) { return e[1]; })[Symbol.iterator](); },
    entries: function () { return this._p.map(function (e) { return [e[0], e[1]]; })[Symbol.iterator](); },
    toString: function () { return this._p.map(function (e) { return enc(e[0]) + '=' + enc(e[1]); }).join('&'); }
  };
  if (typeof Symbol !== 'undefined' && Symbol.iterator) SearchParams.prototype[Symbol.iterator] = SearchParams.prototype.entries;

  var DEFAULT_PORTS = { 'http:': '80', 'https:': '443', 'ftp:': '21', 'ws:': '80', 'wss:': '443' };
  var URL_RE = /^([a-zA-Z][a-zA-Z0-9+.\-]*:)(?:\/\/([^\/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/;

  function normPath(path) {
    var out = [];
    path.split('/').forEach(function (seg, i, all) {
      if (seg === '..') { if (out.length > 1) out.pop(); if (i === all.length - 1) out.push(''); }
      else if (seg === '.') { if (i === all.length - 1) out.push(''); }
      else out.push(seg);
    });
    return out.join('/') || '/';
  }

  function Url(input, base) {
    input = String(input).trim();
    var m = URL_RE.exec(input);
    if (!m) {
      if (base === undefined) throw new TypeError('Invalid URL: ' + input);
      var b = base instanceof Url ? base : new Url(base);
      var rest = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(input.replace(/^\/\//, '')) ;
      if (input.indexOf('//') === 0) return new Url(b.protocol + input);
      var path = rest[1], search = rest[2] || '', hash = rest[3] || '';
      if (path === '') { path = b.pathname; if (!rest[2]) search = b._params.toString() ? '?' + b._params.toString() : ''; }
      else if (path.charAt(0) !== '/') path = b.pathname.replace(/[^\/]*$/, '') + path;
      return new Url(b.protocol + '//' + b.host + normPath(path) + search + hash);
    }
    this.protocol = m[1].toLowerCase();
    var auth = m[2] || '';
    var at = auth.lastIndexOf('@');
    var userinfo = at >= 0 ? auth.slice(0, at) : '';
    var hostport = (at >= 0 ? auth.slice(at + 1) : auth).toLowerCase();
    this.username = userinfo.split(':')[0] || '';
    this.password = userinfo.indexOf(':') >= 0 ? userinfo.slice(userinfo.indexOf(':') + 1) : '';
    var pm = /^(.*?)(?::(\d*))?$/.exec(hostport);
    this.hostname = pm[1];
    this.port = pm[2] && pm[2] !== DEFAULT_PORTS[this.protocol] ? pm[2] : '';
    var p = m[3] || '';
    if (m[2] !== undefined) p = normPath(p.charAt(0) === '/' || p === '' ? p || '/' : '/' + p);
    this.pathname = p.replace(/ /g, '%20');
    this._params = new SearchParams(m[4] || '');
    this.hash = m[5] && m[5] !== '#' ? m[5] : '';
    var self = this;
    Object.defineProperty(this, 'searchParams', { get: function () { return self._params; }, enumerable: true });
  }
  Object.defineProperties(Url.prototype, {
    host: { get: function () { return this.hostname + (this.port ? ':' + this.port : ''); } },
    origin: { get: function () { return /^(https?|wss?|ftp):$/.test(this.protocol) ? this.protocol + '//' + this.host : 'null'; } },
    search: {
      get: function () { var s = this._params.toString(); return s ? '?' + s : ''; },
      set: function (v) { this._params = new SearchParams(v); }
    },
    href: {
      get: function () {
        var auth = this.username ? this.username + (this.password ? ':' + this.password : '') + '@' : '';
        return this.protocol + '//' + auth + this.host + this.pathname + this.search + this.hash;
      }
    }
  });
  Url.prototype.toString = function () { return this.href; };
  Url.prototype.toJSON = function () { return this.href; };

  var needsUrl = true;
  try {
    var probe = new g.URL('https://a.example/p?x=1');
    probe.searchParams.set('y', '2');
    needsUrl = String(probe.href || probe).indexOf('y=2') < 0;
    if (!needsUrl && new g.URL('../z?q=1', 'https://a.example/b/c/d').href !== 'https://a.example/b/z?q=1') needsUrl = true;
  } catch (e) { needsUrl = true; }
  if (needsUrl || g.__FORCE_URL_POLYFILL__) { g.URL = Url; g.URLSearchParams = SearchParams; }
  else if (typeof g.URLSearchParams !== 'function') g.URLSearchParams = SearchParams;

  // ---- per-call budget. Nuvio TV has a blocking fetch and no timers, so a stuck host cannot
  // be interrupted; what can be done is to refuse every request made after the deadline so the
  // chain of awaits unwinds at once, and to stop the timer stand-in so nothing keeps spinning
  // once the result is delivered.
  var flax = g.__flax = { deadline: 0 };
  flax.stopTimers = function () { if (spinTimers) live = {}; };
  function expiredResponse() {
    return {
      ok: false, status: 0, statusText: 'deadline exceeded', url: '',
      headers: { get: function () { return null; } },
      text: function () { return Promise.resolve(''); },
      json: function () { return Promise.resolve(null); }
    };
  }

  // ---- fetch: a URLSearchParams body is not understood by every bridge; send a string.
  if (typeof g.fetch === 'function' && !g.fetch.__flax) {
    var nativeFetch = g.fetch;
    g.fetch = function (url, options) {
      options = options || {};
      if (flax.deadline && Date.now() > flax.deadline) return Promise.resolve(expiredResponse());
      if (options.body && typeof options.body === 'object' && typeof options.body.append === 'function' && typeof options.body.toString === 'function') {
        var headers = {};
        var src = options.headers || {};
        for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) headers[k] = src[k];
        var hasType = Object.keys(headers).some(function (h) { return h.toLowerCase() === 'content-type'; });
        if (!hasType) headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
        options = Object.assign({}, options, { body: options.body.toString(), headers: headers });
      }
      return nativeFetch.call(g, String(url), options);
    };
    g.fetch.__flax = true;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
