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

var __create = Object.create;
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
var __objRest = (source, exclude) => {
  var target = {};
  for (var prop in source)
    if (__hasOwnProp.call(source, prop) && exclude.indexOf(prop) < 0)
      target[prop] = source[prop];
  if (source != null && __getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(source)) {
      if (exclude.indexOf(prop) < 0 && __propIsEnum.call(source, prop))
        target[prop] = source[prop];
    }
  return target;
};
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// build/shims/process.js
var env, process;
var init_process = __esm({
  "build/shims/process.js"() {
    env = {};
    if (typeof globalThis !== "undefined" && globalThis.TMDB_API_KEY) env.TMDB_API_KEY = globalThis.TMDB_API_KEY;
    process = { env };
  }
});

// node_modules/base64-js/index.js
var require_base64_js = __commonJS({
  "node_modules/base64-js/index.js"(exports2) {
    "use strict";
    init_process();
    init_buffer_global();
    exports2.byteLength = byteLength;
    exports2.toByteArray = toByteArray;
    exports2.fromByteArray = fromByteArray;
    var lookup = [];
    var revLookup = [];
    var Arr = typeof Uint8Array !== "undefined" ? Uint8Array : Array;
    var code = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (i = 0, len = code.length; i < len; ++i) {
      lookup[i] = code[i];
      revLookup[code.charCodeAt(i)] = i;
    }
    var i;
    var len;
    revLookup["-".charCodeAt(0)] = 62;
    revLookup["_".charCodeAt(0)] = 63;
    function getLens(b64) {
      var len2 = b64.length;
      if (len2 % 4 > 0) {
        throw new Error("Invalid string. Length must be a multiple of 4");
      }
      var validLen = b64.indexOf("=");
      if (validLen === -1) validLen = len2;
      var placeHoldersLen = validLen === len2 ? 0 : 4 - validLen % 4;
      return [validLen, placeHoldersLen];
    }
    function byteLength(b64) {
      var lens = getLens(b64);
      var validLen = lens[0];
      var placeHoldersLen = lens[1];
      return (validLen + placeHoldersLen) * 3 / 4 - placeHoldersLen;
    }
    function _byteLength(b64, validLen, placeHoldersLen) {
      return (validLen + placeHoldersLen) * 3 / 4 - placeHoldersLen;
    }
    function toByteArray(b64) {
      var tmp;
      var lens = getLens(b64);
      var validLen = lens[0];
      var placeHoldersLen = lens[1];
      var arr = new Arr(_byteLength(b64, validLen, placeHoldersLen));
      var curByte = 0;
      var len2 = placeHoldersLen > 0 ? validLen - 4 : validLen;
      var i2;
      for (i2 = 0; i2 < len2; i2 += 4) {
        tmp = revLookup[b64.charCodeAt(i2)] << 18 | revLookup[b64.charCodeAt(i2 + 1)] << 12 | revLookup[b64.charCodeAt(i2 + 2)] << 6 | revLookup[b64.charCodeAt(i2 + 3)];
        arr[curByte++] = tmp >> 16 & 255;
        arr[curByte++] = tmp >> 8 & 255;
        arr[curByte++] = tmp & 255;
      }
      if (placeHoldersLen === 2) {
        tmp = revLookup[b64.charCodeAt(i2)] << 2 | revLookup[b64.charCodeAt(i2 + 1)] >> 4;
        arr[curByte++] = tmp & 255;
      }
      if (placeHoldersLen === 1) {
        tmp = revLookup[b64.charCodeAt(i2)] << 10 | revLookup[b64.charCodeAt(i2 + 1)] << 4 | revLookup[b64.charCodeAt(i2 + 2)] >> 2;
        arr[curByte++] = tmp >> 8 & 255;
        arr[curByte++] = tmp & 255;
      }
      return arr;
    }
    function tripletToBase64(num) {
      return lookup[num >> 18 & 63] + lookup[num >> 12 & 63] + lookup[num >> 6 & 63] + lookup[num & 63];
    }
    function encodeChunk(uint8, start, end) {
      var tmp;
      var output = [];
      for (var i2 = start; i2 < end; i2 += 3) {
        tmp = (uint8[i2] << 16 & 16711680) + (uint8[i2 + 1] << 8 & 65280) + (uint8[i2 + 2] & 255);
        output.push(tripletToBase64(tmp));
      }
      return output.join("");
    }
    function fromByteArray(uint8) {
      var tmp;
      var len2 = uint8.length;
      var extraBytes = len2 % 3;
      var parts = [];
      var maxChunkLength = 16383;
      for (var i2 = 0, len22 = len2 - extraBytes; i2 < len22; i2 += maxChunkLength) {
        parts.push(encodeChunk(uint8, i2, i2 + maxChunkLength > len22 ? len22 : i2 + maxChunkLength));
      }
      if (extraBytes === 1) {
        tmp = uint8[len2 - 1];
        parts.push(
          lookup[tmp >> 2] + lookup[tmp << 4 & 63] + "=="
        );
      } else if (extraBytes === 2) {
        tmp = (uint8[len2 - 2] << 8) + uint8[len2 - 1];
        parts.push(
          lookup[tmp >> 10] + lookup[tmp >> 4 & 63] + lookup[tmp << 2 & 63] + "="
        );
      }
      return parts.join("");
    }
  }
});

// node_modules/ieee754/index.js
var require_ieee754 = __commonJS({
  "node_modules/ieee754/index.js"(exports2) {
    init_process();
    init_buffer_global();
    exports2.read = function(buffer, offset, isLE, mLen, nBytes) {
      var e, m;
      var eLen = nBytes * 8 - mLen - 1;
      var eMax = (1 << eLen) - 1;
      var eBias = eMax >> 1;
      var nBits = -7;
      var i = isLE ? nBytes - 1 : 0;
      var d = isLE ? -1 : 1;
      var s = buffer[offset + i];
      i += d;
      e = s & (1 << -nBits) - 1;
      s >>= -nBits;
      nBits += eLen;
      for (; nBits > 0; e = e * 256 + buffer[offset + i], i += d, nBits -= 8) {
      }
      m = e & (1 << -nBits) - 1;
      e >>= -nBits;
      nBits += mLen;
      for (; nBits > 0; m = m * 256 + buffer[offset + i], i += d, nBits -= 8) {
      }
      if (e === 0) {
        e = 1 - eBias;
      } else if (e === eMax) {
        return m ? NaN : (s ? -1 : 1) * Infinity;
      } else {
        m = m + Math.pow(2, mLen);
        e = e - eBias;
      }
      return (s ? -1 : 1) * m * Math.pow(2, e - mLen);
    };
    exports2.write = function(buffer, value, offset, isLE, mLen, nBytes) {
      var e, m, c;
      var eLen = nBytes * 8 - mLen - 1;
      var eMax = (1 << eLen) - 1;
      var eBias = eMax >> 1;
      var rt = mLen === 23 ? Math.pow(2, -24) - Math.pow(2, -77) : 0;
      var i = isLE ? 0 : nBytes - 1;
      var d = isLE ? 1 : -1;
      var s = value < 0 || value === 0 && 1 / value < 0 ? 1 : 0;
      value = Math.abs(value);
      if (isNaN(value) || value === Infinity) {
        m = isNaN(value) ? 1 : 0;
        e = eMax;
      } else {
        e = Math.floor(Math.log(value) / Math.LN2);
        if (value * (c = Math.pow(2, -e)) < 1) {
          e--;
          c *= 2;
        }
        if (e + eBias >= 1) {
          value += rt / c;
        } else {
          value += rt * Math.pow(2, 1 - eBias);
        }
        if (value * c >= 2) {
          e++;
          c /= 2;
        }
        if (e + eBias >= eMax) {
          m = 0;
          e = eMax;
        } else if (e + eBias >= 1) {
          m = (value * c - 1) * Math.pow(2, mLen);
          e = e + eBias;
        } else {
          m = value * Math.pow(2, eBias - 1) * Math.pow(2, mLen);
          e = 0;
        }
      }
      for (; mLen >= 8; buffer[offset + i] = m & 255, i += d, m /= 256, mLen -= 8) {
      }
      e = e << mLen | m;
      eLen += mLen;
      for (; eLen > 0; buffer[offset + i] = e & 255, i += d, e /= 256, eLen -= 8) {
      }
      buffer[offset + i - d] |= s * 128;
    };
  }
});

// node_modules/buffer/index.js
var require_buffer = __commonJS({
  "node_modules/buffer/index.js"(exports2) {
    "use strict";
    init_process();
    init_buffer_global();
    var base64 = require_base64_js();
    var ieee754 = require_ieee754();
    var customInspectSymbol = typeof Symbol === "function" && typeof Symbol["for"] === "function" ? Symbol["for"]("nodejs.util.inspect.custom") : null;
    exports2.Buffer = Buffer3;
    exports2.SlowBuffer = SlowBuffer;
    exports2.INSPECT_MAX_BYTES = 50;
    var K_MAX_LENGTH = 2147483647;
    exports2.kMaxLength = K_MAX_LENGTH;
    Buffer3.TYPED_ARRAY_SUPPORT = typedArraySupport();
    if (!Buffer3.TYPED_ARRAY_SUPPORT && typeof console !== "undefined" && typeof console.error === "function") {
      console.error(
        "This browser lacks typed array (Uint8Array) support which is required by `buffer` v5.x. Use `buffer` v4.x if you require old browser support."
      );
    }
    function typedArraySupport() {
      try {
        const arr = new Uint8Array(1);
        const proto = { foo: function() {
          return 42;
        } };
        Object.setPrototypeOf(proto, Uint8Array.prototype);
        Object.setPrototypeOf(arr, proto);
        return arr.foo() === 42;
      } catch (e) {
        return false;
      }
    }
    Object.defineProperty(Buffer3.prototype, "parent", {
      enumerable: true,
      get: function() {
        if (!Buffer3.isBuffer(this)) return void 0;
        return this.buffer;
      }
    });
    Object.defineProperty(Buffer3.prototype, "offset", {
      enumerable: true,
      get: function() {
        if (!Buffer3.isBuffer(this)) return void 0;
        return this.byteOffset;
      }
    });
    function createBuffer(length) {
      if (length > K_MAX_LENGTH) {
        throw new RangeError('The value "' + length + '" is invalid for option "size"');
      }
      const buf = new Uint8Array(length);
      Object.setPrototypeOf(buf, Buffer3.prototype);
      return buf;
    }
    function Buffer3(arg, encodingOrOffset, length) {
      if (typeof arg === "number") {
        if (typeof encodingOrOffset === "string") {
          throw new TypeError(
            'The "string" argument must be of type string. Received type number'
          );
        }
        return allocUnsafe(arg);
      }
      return from(arg, encodingOrOffset, length);
    }
    Buffer3.poolSize = 8192;
    function from(value, encodingOrOffset, length) {
      if (typeof value === "string") {
        return fromString(value, encodingOrOffset);
      }
      if (ArrayBuffer.isView(value)) {
        return fromArrayView(value);
      }
      if (value == null) {
        throw new TypeError(
          "The first argument must be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object. Received type " + typeof value
        );
      }
      if (isInstance(value, ArrayBuffer) || value && isInstance(value.buffer, ArrayBuffer)) {
        return fromArrayBuffer(value, encodingOrOffset, length);
      }
      if (typeof SharedArrayBuffer !== "undefined" && (isInstance(value, SharedArrayBuffer) || value && isInstance(value.buffer, SharedArrayBuffer))) {
        return fromArrayBuffer(value, encodingOrOffset, length);
      }
      if (typeof value === "number") {
        throw new TypeError(
          'The "value" argument must not be of type number. Received type number'
        );
      }
      const valueOf = value.valueOf && value.valueOf();
      if (valueOf != null && valueOf !== value) {
        return Buffer3.from(valueOf, encodingOrOffset, length);
      }
      const b = fromObject(value);
      if (b) return b;
      if (typeof Symbol !== "undefined" && Symbol.toPrimitive != null && typeof value[Symbol.toPrimitive] === "function") {
        return Buffer3.from(value[Symbol.toPrimitive]("string"), encodingOrOffset, length);
      }
      throw new TypeError(
        "The first argument must be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object. Received type " + typeof value
      );
    }
    Buffer3.from = function(value, encodingOrOffset, length) {
      return from(value, encodingOrOffset, length);
    };
    Object.setPrototypeOf(Buffer3.prototype, Uint8Array.prototype);
    Object.setPrototypeOf(Buffer3, Uint8Array);
    function assertSize(size) {
      if (typeof size !== "number") {
        throw new TypeError('"size" argument must be of type number');
      } else if (size < 0) {
        throw new RangeError('The value "' + size + '" is invalid for option "size"');
      }
    }
    function alloc(size, fill, encoding) {
      assertSize(size);
      if (size <= 0) {
        return createBuffer(size);
      }
      if (fill !== void 0) {
        return typeof encoding === "string" ? createBuffer(size).fill(fill, encoding) : createBuffer(size).fill(fill);
      }
      return createBuffer(size);
    }
    Buffer3.alloc = function(size, fill, encoding) {
      return alloc(size, fill, encoding);
    };
    function allocUnsafe(size) {
      assertSize(size);
      return createBuffer(size < 0 ? 0 : checked(size) | 0);
    }
    Buffer3.allocUnsafe = function(size) {
      return allocUnsafe(size);
    };
    Buffer3.allocUnsafeSlow = function(size) {
      return allocUnsafe(size);
    };
    function fromString(string, encoding) {
      if (typeof encoding !== "string" || encoding === "") {
        encoding = "utf8";
      }
      if (!Buffer3.isEncoding(encoding)) {
        throw new TypeError("Unknown encoding: " + encoding);
      }
      const length = byteLength(string, encoding) | 0;
      let buf = createBuffer(length);
      const actual = buf.write(string, encoding);
      if (actual !== length) {
        buf = buf.slice(0, actual);
      }
      return buf;
    }
    function fromArrayLike(array) {
      const length = array.length < 0 ? 0 : checked(array.length) | 0;
      const buf = createBuffer(length);
      for (let i = 0; i < length; i += 1) {
        buf[i] = array[i] & 255;
      }
      return buf;
    }
    function fromArrayView(arrayView) {
      if (isInstance(arrayView, Uint8Array)) {
        const copy = new Uint8Array(arrayView);
        return fromArrayBuffer(copy.buffer, copy.byteOffset, copy.byteLength);
      }
      return fromArrayLike(arrayView);
    }
    function fromArrayBuffer(array, byteOffset, length) {
      if (byteOffset < 0 || array.byteLength < byteOffset) {
        throw new RangeError('"offset" is outside of buffer bounds');
      }
      if (array.byteLength < byteOffset + (length || 0)) {
        throw new RangeError('"length" is outside of buffer bounds');
      }
      let buf;
      if (byteOffset === void 0 && length === void 0) {
        buf = new Uint8Array(array);
      } else if (length === void 0) {
        buf = new Uint8Array(array, byteOffset);
      } else {
        buf = new Uint8Array(array, byteOffset, length);
      }
      Object.setPrototypeOf(buf, Buffer3.prototype);
      return buf;
    }
    function fromObject(obj) {
      if (Buffer3.isBuffer(obj)) {
        const len = checked(obj.length) | 0;
        const buf = createBuffer(len);
        if (buf.length === 0) {
          return buf;
        }
        obj.copy(buf, 0, 0, len);
        return buf;
      }
      if (obj.length !== void 0) {
        if (typeof obj.length !== "number" || numberIsNaN(obj.length)) {
          return createBuffer(0);
        }
        return fromArrayLike(obj);
      }
      if (obj.type === "Buffer" && Array.isArray(obj.data)) {
        return fromArrayLike(obj.data);
      }
    }
    function checked(length) {
      if (length >= K_MAX_LENGTH) {
        throw new RangeError("Attempt to allocate Buffer larger than maximum size: 0x" + K_MAX_LENGTH.toString(16) + " bytes");
      }
      return length | 0;
    }
    function SlowBuffer(length) {
      if (+length != length) {
        length = 0;
      }
      return Buffer3.alloc(+length);
    }
    Buffer3.isBuffer = function isBuffer(b) {
      return b != null && b._isBuffer === true && b !== Buffer3.prototype;
    };
    Buffer3.compare = function compare(a, b) {
      if (isInstance(a, Uint8Array)) a = Buffer3.from(a, a.offset, a.byteLength);
      if (isInstance(b, Uint8Array)) b = Buffer3.from(b, b.offset, b.byteLength);
      if (!Buffer3.isBuffer(a) || !Buffer3.isBuffer(b)) {
        throw new TypeError(
          'The "buf1", "buf2" arguments must be one of type Buffer or Uint8Array'
        );
      }
      if (a === b) return 0;
      let x = a.length;
      let y = b.length;
      for (let i = 0, len = Math.min(x, y); i < len; ++i) {
        if (a[i] !== b[i]) {
          x = a[i];
          y = b[i];
          break;
        }
      }
      if (x < y) return -1;
      if (y < x) return 1;
      return 0;
    };
    Buffer3.isEncoding = function isEncoding(encoding) {
      switch (String(encoding).toLowerCase()) {
        case "hex":
        case "utf8":
        case "utf-8":
        case "ascii":
        case "latin1":
        case "binary":
        case "base64":
        case "ucs2":
        case "ucs-2":
        case "utf16le":
        case "utf-16le":
          return true;
        default:
          return false;
      }
    };
    Buffer3.concat = function concat(list, length) {
      if (!Array.isArray(list)) {
        throw new TypeError('"list" argument must be an Array of Buffers');
      }
      if (list.length === 0) {
        return Buffer3.alloc(0);
      }
      let i;
      if (length === void 0) {
        length = 0;
        for (i = 0; i < list.length; ++i) {
          length += list[i].length;
        }
      }
      const buffer = Buffer3.allocUnsafe(length);
      let pos = 0;
      for (i = 0; i < list.length; ++i) {
        let buf = list[i];
        if (isInstance(buf, Uint8Array)) {
          if (pos + buf.length > buffer.length) {
            if (!Buffer3.isBuffer(buf)) buf = Buffer3.from(buf);
            buf.copy(buffer, pos);
          } else {
            Uint8Array.prototype.set.call(
              buffer,
              buf,
              pos
            );
          }
        } else if (!Buffer3.isBuffer(buf)) {
          throw new TypeError('"list" argument must be an Array of Buffers');
        } else {
          buf.copy(buffer, pos);
        }
        pos += buf.length;
      }
      return buffer;
    };
    function byteLength(string, encoding) {
      if (Buffer3.isBuffer(string)) {
        return string.length;
      }
      if (ArrayBuffer.isView(string) || isInstance(string, ArrayBuffer)) {
        return string.byteLength;
      }
      if (typeof string !== "string") {
        throw new TypeError(
          'The "string" argument must be one of type string, Buffer, or ArrayBuffer. Received type ' + typeof string
        );
      }
      const len = string.length;
      const mustMatch = arguments.length > 2 && arguments[2] === true;
      if (!mustMatch && len === 0) return 0;
      let loweredCase = false;
      for (; ; ) {
        switch (encoding) {
          case "ascii":
          case "latin1":
          case "binary":
            return len;
          case "utf8":
          case "utf-8":
            return utf8ToBytes(string).length;
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return len * 2;
          case "hex":
            return len >>> 1;
          case "base64":
            return base64ToBytes(string).length;
          default:
            if (loweredCase) {
              return mustMatch ? -1 : utf8ToBytes(string).length;
            }
            encoding = ("" + encoding).toLowerCase();
            loweredCase = true;
        }
      }
    }
    Buffer3.byteLength = byteLength;
    function slowToString(encoding, start, end) {
      let loweredCase = false;
      if (start === void 0 || start < 0) {
        start = 0;
      }
      if (start > this.length) {
        return "";
      }
      if (end === void 0 || end > this.length) {
        end = this.length;
      }
      if (end <= 0) {
        return "";
      }
      end >>>= 0;
      start >>>= 0;
      if (end <= start) {
        return "";
      }
      if (!encoding) encoding = "utf8";
      while (true) {
        switch (encoding) {
          case "hex":
            return hexSlice(this, start, end);
          case "utf8":
          case "utf-8":
            return utf8Slice(this, start, end);
          case "ascii":
            return asciiSlice(this, start, end);
          case "latin1":
          case "binary":
            return latin1Slice(this, start, end);
          case "base64":
            return base64Slice(this, start, end);
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return utf16leSlice(this, start, end);
          default:
            if (loweredCase) throw new TypeError("Unknown encoding: " + encoding);
            encoding = (encoding + "").toLowerCase();
            loweredCase = true;
        }
      }
    }
    Buffer3.prototype._isBuffer = true;
    function swap(b, n, m) {
      const i = b[n];
      b[n] = b[m];
      b[m] = i;
    }
    Buffer3.prototype.swap16 = function swap16() {
      const len = this.length;
      if (len % 2 !== 0) {
        throw new RangeError("Buffer size must be a multiple of 16-bits");
      }
      for (let i = 0; i < len; i += 2) {
        swap(this, i, i + 1);
      }
      return this;
    };
    Buffer3.prototype.swap32 = function swap32() {
      const len = this.length;
      if (len % 4 !== 0) {
        throw new RangeError("Buffer size must be a multiple of 32-bits");
      }
      for (let i = 0; i < len; i += 4) {
        swap(this, i, i + 3);
        swap(this, i + 1, i + 2);
      }
      return this;
    };
    Buffer3.prototype.swap64 = function swap64() {
      const len = this.length;
      if (len % 8 !== 0) {
        throw new RangeError("Buffer size must be a multiple of 64-bits");
      }
      for (let i = 0; i < len; i += 8) {
        swap(this, i, i + 7);
        swap(this, i + 1, i + 6);
        swap(this, i + 2, i + 5);
        swap(this, i + 3, i + 4);
      }
      return this;
    };
    Buffer3.prototype.toString = function toString() {
      const length = this.length;
      if (length === 0) return "";
      if (arguments.length === 0) return utf8Slice(this, 0, length);
      return slowToString.apply(this, arguments);
    };
    Buffer3.prototype.toLocaleString = Buffer3.prototype.toString;
    Buffer3.prototype.equals = function equals(b) {
      if (!Buffer3.isBuffer(b)) throw new TypeError("Argument must be a Buffer");
      if (this === b) return true;
      return Buffer3.compare(this, b) === 0;
    };
    Buffer3.prototype.inspect = function inspect() {
      let str = "";
      const max = exports2.INSPECT_MAX_BYTES;
      str = this.toString("hex", 0, max).replace(/(.{2})/g, "$1 ").trim();
      if (this.length > max) str += " ... ";
      return "<Buffer " + str + ">";
    };
    if (customInspectSymbol) {
      Buffer3.prototype[customInspectSymbol] = Buffer3.prototype.inspect;
    }
    Buffer3.prototype.compare = function compare(target, start, end, thisStart, thisEnd) {
      if (isInstance(target, Uint8Array)) {
        target = Buffer3.from(target, target.offset, target.byteLength);
      }
      if (!Buffer3.isBuffer(target)) {
        throw new TypeError(
          'The "target" argument must be one of type Buffer or Uint8Array. Received type ' + typeof target
        );
      }
      if (start === void 0) {
        start = 0;
      }
      if (end === void 0) {
        end = target ? target.length : 0;
      }
      if (thisStart === void 0) {
        thisStart = 0;
      }
      if (thisEnd === void 0) {
        thisEnd = this.length;
      }
      if (start < 0 || end > target.length || thisStart < 0 || thisEnd > this.length) {
        throw new RangeError("out of range index");
      }
      if (thisStart >= thisEnd && start >= end) {
        return 0;
      }
      if (thisStart >= thisEnd) {
        return -1;
      }
      if (start >= end) {
        return 1;
      }
      start >>>= 0;
      end >>>= 0;
      thisStart >>>= 0;
      thisEnd >>>= 0;
      if (this === target) return 0;
      let x = thisEnd - thisStart;
      let y = end - start;
      const len = Math.min(x, y);
      const thisCopy = this.slice(thisStart, thisEnd);
      const targetCopy = target.slice(start, end);
      for (let i = 0; i < len; ++i) {
        if (thisCopy[i] !== targetCopy[i]) {
          x = thisCopy[i];
          y = targetCopy[i];
          break;
        }
      }
      if (x < y) return -1;
      if (y < x) return 1;
      return 0;
    };
    function bidirectionalIndexOf(buffer, val, byteOffset, encoding, dir) {
      if (buffer.length === 0) return -1;
      if (typeof byteOffset === "string") {
        encoding = byteOffset;
        byteOffset = 0;
      } else if (byteOffset > 2147483647) {
        byteOffset = 2147483647;
      } else if (byteOffset < -2147483648) {
        byteOffset = -2147483648;
      }
      byteOffset = +byteOffset;
      if (numberIsNaN(byteOffset)) {
        byteOffset = dir ? 0 : buffer.length - 1;
      }
      if (byteOffset < 0) byteOffset = buffer.length + byteOffset;
      if (byteOffset >= buffer.length) {
        if (dir) return -1;
        else byteOffset = buffer.length - 1;
      } else if (byteOffset < 0) {
        if (dir) byteOffset = 0;
        else return -1;
      }
      if (typeof val === "string") {
        val = Buffer3.from(val, encoding);
      }
      if (Buffer3.isBuffer(val)) {
        if (val.length === 0) {
          return -1;
        }
        return arrayIndexOf(buffer, val, byteOffset, encoding, dir);
      } else if (typeof val === "number") {
        val = val & 255;
        if (typeof Uint8Array.prototype.indexOf === "function") {
          if (dir) {
            return Uint8Array.prototype.indexOf.call(buffer, val, byteOffset);
          } else {
            return Uint8Array.prototype.lastIndexOf.call(buffer, val, byteOffset);
          }
        }
        return arrayIndexOf(buffer, [val], byteOffset, encoding, dir);
      }
      throw new TypeError("val must be string, number or Buffer");
    }
    function arrayIndexOf(arr, val, byteOffset, encoding, dir) {
      let indexSize = 1;
      let arrLength = arr.length;
      let valLength = val.length;
      if (encoding !== void 0) {
        encoding = String(encoding).toLowerCase();
        if (encoding === "ucs2" || encoding === "ucs-2" || encoding === "utf16le" || encoding === "utf-16le") {
          if (arr.length < 2 || val.length < 2) {
            return -1;
          }
          indexSize = 2;
          arrLength /= 2;
          valLength /= 2;
          byteOffset /= 2;
        }
      }
      function read(buf, i2) {
        if (indexSize === 1) {
          return buf[i2];
        } else {
          return buf.readUInt16BE(i2 * indexSize);
        }
      }
      let i;
      if (dir) {
        let foundIndex = -1;
        for (i = byteOffset; i < arrLength; i++) {
          if (read(arr, i) === read(val, foundIndex === -1 ? 0 : i - foundIndex)) {
            if (foundIndex === -1) foundIndex = i;
            if (i - foundIndex + 1 === valLength) return foundIndex * indexSize;
          } else {
            if (foundIndex !== -1) i -= i - foundIndex;
            foundIndex = -1;
          }
        }
      } else {
        if (byteOffset + valLength > arrLength) byteOffset = arrLength - valLength;
        for (i = byteOffset; i >= 0; i--) {
          let found = true;
          for (let j = 0; j < valLength; j++) {
            if (read(arr, i + j) !== read(val, j)) {
              found = false;
              break;
            }
          }
          if (found) return i;
        }
      }
      return -1;
    }
    Buffer3.prototype.includes = function includes(val, byteOffset, encoding) {
      return this.indexOf(val, byteOffset, encoding) !== -1;
    };
    Buffer3.prototype.indexOf = function indexOf(val, byteOffset, encoding) {
      return bidirectionalIndexOf(this, val, byteOffset, encoding, true);
    };
    Buffer3.prototype.lastIndexOf = function lastIndexOf(val, byteOffset, encoding) {
      return bidirectionalIndexOf(this, val, byteOffset, encoding, false);
    };
    function hexWrite(buf, string, offset, length) {
      offset = Number(offset) || 0;
      const remaining = buf.length - offset;
      if (!length) {
        length = remaining;
      } else {
        length = Number(length);
        if (length > remaining) {
          length = remaining;
        }
      }
      const strLen = string.length;
      if (length > strLen / 2) {
        length = strLen / 2;
      }
      let i;
      for (i = 0; i < length; ++i) {
        const parsed = parseInt(string.substr(i * 2, 2), 16);
        if (numberIsNaN(parsed)) return i;
        buf[offset + i] = parsed;
      }
      return i;
    }
    function utf8Write(buf, string, offset, length) {
      return blitBuffer(utf8ToBytes(string, buf.length - offset), buf, offset, length);
    }
    function asciiWrite(buf, string, offset, length) {
      return blitBuffer(asciiToBytes(string), buf, offset, length);
    }
    function base64Write(buf, string, offset, length) {
      return blitBuffer(base64ToBytes(string), buf, offset, length);
    }
    function ucs2Write(buf, string, offset, length) {
      return blitBuffer(utf16leToBytes(string, buf.length - offset), buf, offset, length);
    }
    Buffer3.prototype.write = function write(string, offset, length, encoding) {
      if (offset === void 0) {
        encoding = "utf8";
        length = this.length;
        offset = 0;
      } else if (length === void 0 && typeof offset === "string") {
        encoding = offset;
        length = this.length;
        offset = 0;
      } else if (isFinite(offset)) {
        offset = offset >>> 0;
        if (isFinite(length)) {
          length = length >>> 0;
          if (encoding === void 0) encoding = "utf8";
        } else {
          encoding = length;
          length = void 0;
        }
      } else {
        throw new Error(
          "Buffer.write(string, encoding, offset[, length]) is no longer supported"
        );
      }
      const remaining = this.length - offset;
      if (length === void 0 || length > remaining) length = remaining;
      if (string.length > 0 && (length < 0 || offset < 0) || offset > this.length) {
        throw new RangeError("Attempt to write outside buffer bounds");
      }
      if (!encoding) encoding = "utf8";
      let loweredCase = false;
      for (; ; ) {
        switch (encoding) {
          case "hex":
            return hexWrite(this, string, offset, length);
          case "utf8":
          case "utf-8":
            return utf8Write(this, string, offset, length);
          case "ascii":
          case "latin1":
          case "binary":
            return asciiWrite(this, string, offset, length);
          case "base64":
            return base64Write(this, string, offset, length);
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return ucs2Write(this, string, offset, length);
          default:
            if (loweredCase) throw new TypeError("Unknown encoding: " + encoding);
            encoding = ("" + encoding).toLowerCase();
            loweredCase = true;
        }
      }
    };
    Buffer3.prototype.toJSON = function toJSON() {
      return {
        type: "Buffer",
        data: Array.prototype.slice.call(this._arr || this, 0)
      };
    };
    function base64Slice(buf, start, end) {
      if (start === 0 && end === buf.length) {
        return base64.fromByteArray(buf);
      } else {
        return base64.fromByteArray(buf.slice(start, end));
      }
    }
    function utf8Slice(buf, start, end) {
      end = Math.min(buf.length, end);
      const res = [];
      let i = start;
      while (i < end) {
        const firstByte = buf[i];
        let codePoint = null;
        let bytesPerSequence = firstByte > 239 ? 4 : firstByte > 223 ? 3 : firstByte > 191 ? 2 : 1;
        if (i + bytesPerSequence <= end) {
          let secondByte, thirdByte, fourthByte, tempCodePoint;
          switch (bytesPerSequence) {
            case 1:
              if (firstByte < 128) {
                codePoint = firstByte;
              }
              break;
            case 2:
              secondByte = buf[i + 1];
              if ((secondByte & 192) === 128) {
                tempCodePoint = (firstByte & 31) << 6 | secondByte & 63;
                if (tempCodePoint > 127) {
                  codePoint = tempCodePoint;
                }
              }
              break;
            case 3:
              secondByte = buf[i + 1];
              thirdByte = buf[i + 2];
              if ((secondByte & 192) === 128 && (thirdByte & 192) === 128) {
                tempCodePoint = (firstByte & 15) << 12 | (secondByte & 63) << 6 | thirdByte & 63;
                if (tempCodePoint > 2047 && (tempCodePoint < 55296 || tempCodePoint > 57343)) {
                  codePoint = tempCodePoint;
                }
              }
              break;
            case 4:
              secondByte = buf[i + 1];
              thirdByte = buf[i + 2];
              fourthByte = buf[i + 3];
              if ((secondByte & 192) === 128 && (thirdByte & 192) === 128 && (fourthByte & 192) === 128) {
                tempCodePoint = (firstByte & 15) << 18 | (secondByte & 63) << 12 | (thirdByte & 63) << 6 | fourthByte & 63;
                if (tempCodePoint > 65535 && tempCodePoint < 1114112) {
                  codePoint = tempCodePoint;
                }
              }
          }
        }
        if (codePoint === null) {
          codePoint = 65533;
          bytesPerSequence = 1;
        } else if (codePoint > 65535) {
          codePoint -= 65536;
          res.push(codePoint >>> 10 & 1023 | 55296);
          codePoint = 56320 | codePoint & 1023;
        }
        res.push(codePoint);
        i += bytesPerSequence;
      }
      return decodeCodePointsArray(res);
    }
    var MAX_ARGUMENTS_LENGTH = 4096;
    function decodeCodePointsArray(codePoints) {
      const len = codePoints.length;
      if (len <= MAX_ARGUMENTS_LENGTH) {
        return String.fromCharCode.apply(String, codePoints);
      }
      let res = "";
      let i = 0;
      while (i < len) {
        res += String.fromCharCode.apply(
          String,
          codePoints.slice(i, i += MAX_ARGUMENTS_LENGTH)
        );
      }
      return res;
    }
    function asciiSlice(buf, start, end) {
      let ret = "";
      end = Math.min(buf.length, end);
      for (let i = start; i < end; ++i) {
        ret += String.fromCharCode(buf[i] & 127);
      }
      return ret;
    }
    function latin1Slice(buf, start, end) {
      let ret = "";
      end = Math.min(buf.length, end);
      for (let i = start; i < end; ++i) {
        ret += String.fromCharCode(buf[i]);
      }
      return ret;
    }
    function hexSlice(buf, start, end) {
      const len = buf.length;
      if (!start || start < 0) start = 0;
      if (!end || end < 0 || end > len) end = len;
      let out = "";
      for (let i = start; i < end; ++i) {
        out += hexSliceLookupTable[buf[i]];
      }
      return out;
    }
    function utf16leSlice(buf, start, end) {
      const bytes = buf.slice(start, end);
      let res = "";
      for (let i = 0; i < bytes.length - 1; i += 2) {
        res += String.fromCharCode(bytes[i] + bytes[i + 1] * 256);
      }
      return res;
    }
    Buffer3.prototype.slice = function slice(start, end) {
      const len = this.length;
      start = ~~start;
      end = end === void 0 ? len : ~~end;
      if (start < 0) {
        start += len;
        if (start < 0) start = 0;
      } else if (start > len) {
        start = len;
      }
      if (end < 0) {
        end += len;
        if (end < 0) end = 0;
      } else if (end > len) {
        end = len;
      }
      if (end < start) end = start;
      const newBuf = this.subarray(start, end);
      Object.setPrototypeOf(newBuf, Buffer3.prototype);
      return newBuf;
    };
    function checkOffset(offset, ext, length) {
      if (offset % 1 !== 0 || offset < 0) throw new RangeError("offset is not uint");
      if (offset + ext > length) throw new RangeError("Trying to access beyond buffer length");
    }
    Buffer3.prototype.readUintLE = Buffer3.prototype.readUIntLE = function readUIntLE(offset, byteLength2, noAssert) {
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) checkOffset(offset, byteLength2, this.length);
      let val = this[offset];
      let mul = 1;
      let i = 0;
      while (++i < byteLength2 && (mul *= 256)) {
        val += this[offset + i] * mul;
      }
      return val;
    };
    Buffer3.prototype.readUintBE = Buffer3.prototype.readUIntBE = function readUIntBE(offset, byteLength2, noAssert) {
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) {
        checkOffset(offset, byteLength2, this.length);
      }
      let val = this[offset + --byteLength2];
      let mul = 1;
      while (byteLength2 > 0 && (mul *= 256)) {
        val += this[offset + --byteLength2] * mul;
      }
      return val;
    };
    Buffer3.prototype.readUint8 = Buffer3.prototype.readUInt8 = function readUInt8(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 1, this.length);
      return this[offset];
    };
    Buffer3.prototype.readUint16LE = Buffer3.prototype.readUInt16LE = function readUInt16LE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 2, this.length);
      return this[offset] | this[offset + 1] << 8;
    };
    Buffer3.prototype.readUint16BE = Buffer3.prototype.readUInt16BE = function readUInt16BE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 2, this.length);
      return this[offset] << 8 | this[offset + 1];
    };
    Buffer3.prototype.readUint32LE = Buffer3.prototype.readUInt32LE = function readUInt32LE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return (this[offset] | this[offset + 1] << 8 | this[offset + 2] << 16) + this[offset + 3] * 16777216;
    };
    Buffer3.prototype.readUint32BE = Buffer3.prototype.readUInt32BE = function readUInt32BE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return this[offset] * 16777216 + (this[offset + 1] << 16 | this[offset + 2] << 8 | this[offset + 3]);
    };
    Buffer3.prototype.readBigUInt64LE = defineBigIntMethod(function readBigUInt64LE(offset) {
      offset = offset >>> 0;
      validateNumber(offset, "offset");
      const first = this[offset];
      const last = this[offset + 7];
      if (first === void 0 || last === void 0) {
        boundsError(offset, this.length - 8);
      }
      const lo = first + this[++offset] * 2 ** 8 + this[++offset] * 2 ** 16 + this[++offset] * 2 ** 24;
      const hi = this[++offset] + this[++offset] * 2 ** 8 + this[++offset] * 2 ** 16 + last * 2 ** 24;
      return BigInt(lo) + (BigInt(hi) << BigInt(32));
    });
    Buffer3.prototype.readBigUInt64BE = defineBigIntMethod(function readBigUInt64BE(offset) {
      offset = offset >>> 0;
      validateNumber(offset, "offset");
      const first = this[offset];
      const last = this[offset + 7];
      if (first === void 0 || last === void 0) {
        boundsError(offset, this.length - 8);
      }
      const hi = first * 2 ** 24 + this[++offset] * 2 ** 16 + this[++offset] * 2 ** 8 + this[++offset];
      const lo = this[++offset] * 2 ** 24 + this[++offset] * 2 ** 16 + this[++offset] * 2 ** 8 + last;
      return (BigInt(hi) << BigInt(32)) + BigInt(lo);
    });
    Buffer3.prototype.readIntLE = function readIntLE(offset, byteLength2, noAssert) {
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) checkOffset(offset, byteLength2, this.length);
      let val = this[offset];
      let mul = 1;
      let i = 0;
      while (++i < byteLength2 && (mul *= 256)) {
        val += this[offset + i] * mul;
      }
      mul *= 128;
      if (val >= mul) val -= Math.pow(2, 8 * byteLength2);
      return val;
    };
    Buffer3.prototype.readIntBE = function readIntBE(offset, byteLength2, noAssert) {
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) checkOffset(offset, byteLength2, this.length);
      let i = byteLength2;
      let mul = 1;
      let val = this[offset + --i];
      while (i > 0 && (mul *= 256)) {
        val += this[offset + --i] * mul;
      }
      mul *= 128;
      if (val >= mul) val -= Math.pow(2, 8 * byteLength2);
      return val;
    };
    Buffer3.prototype.readInt8 = function readInt8(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 1, this.length);
      if (!(this[offset] & 128)) return this[offset];
      return (255 - this[offset] + 1) * -1;
    };
    Buffer3.prototype.readInt16LE = function readInt16LE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 2, this.length);
      const val = this[offset] | this[offset + 1] << 8;
      return val & 32768 ? val | 4294901760 : val;
    };
    Buffer3.prototype.readInt16BE = function readInt16BE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 2, this.length);
      const val = this[offset + 1] | this[offset] << 8;
      return val & 32768 ? val | 4294901760 : val;
    };
    Buffer3.prototype.readInt32LE = function readInt32LE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return this[offset] | this[offset + 1] << 8 | this[offset + 2] << 16 | this[offset + 3] << 24;
    };
    Buffer3.prototype.readInt32BE = function readInt32BE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return this[offset] << 24 | this[offset + 1] << 16 | this[offset + 2] << 8 | this[offset + 3];
    };
    Buffer3.prototype.readBigInt64LE = defineBigIntMethod(function readBigInt64LE(offset) {
      offset = offset >>> 0;
      validateNumber(offset, "offset");
      const first = this[offset];
      const last = this[offset + 7];
      if (first === void 0 || last === void 0) {
        boundsError(offset, this.length - 8);
      }
      const val = this[offset + 4] + this[offset + 5] * 2 ** 8 + this[offset + 6] * 2 ** 16 + (last << 24);
      return (BigInt(val) << BigInt(32)) + BigInt(first + this[++offset] * 2 ** 8 + this[++offset] * 2 ** 16 + this[++offset] * 2 ** 24);
    });
    Buffer3.prototype.readBigInt64BE = defineBigIntMethod(function readBigInt64BE(offset) {
      offset = offset >>> 0;
      validateNumber(offset, "offset");
      const first = this[offset];
      const last = this[offset + 7];
      if (first === void 0 || last === void 0) {
        boundsError(offset, this.length - 8);
      }
      const val = (first << 24) + // Overflow
      this[++offset] * 2 ** 16 + this[++offset] * 2 ** 8 + this[++offset];
      return (BigInt(val) << BigInt(32)) + BigInt(this[++offset] * 2 ** 24 + this[++offset] * 2 ** 16 + this[++offset] * 2 ** 8 + last);
    });
    Buffer3.prototype.readFloatLE = function readFloatLE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return ieee754.read(this, offset, true, 23, 4);
    };
    Buffer3.prototype.readFloatBE = function readFloatBE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 4, this.length);
      return ieee754.read(this, offset, false, 23, 4);
    };
    Buffer3.prototype.readDoubleLE = function readDoubleLE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 8, this.length);
      return ieee754.read(this, offset, true, 52, 8);
    };
    Buffer3.prototype.readDoubleBE = function readDoubleBE(offset, noAssert) {
      offset = offset >>> 0;
      if (!noAssert) checkOffset(offset, 8, this.length);
      return ieee754.read(this, offset, false, 52, 8);
    };
    function checkInt(buf, value, offset, ext, max, min) {
      if (!Buffer3.isBuffer(buf)) throw new TypeError('"buffer" argument must be a Buffer instance');
      if (value > max || value < min) throw new RangeError('"value" argument is out of bounds');
      if (offset + ext > buf.length) throw new RangeError("Index out of range");
    }
    Buffer3.prototype.writeUintLE = Buffer3.prototype.writeUIntLE = function writeUIntLE(value, offset, byteLength2, noAssert) {
      value = +value;
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) {
        const maxBytes = Math.pow(2, 8 * byteLength2) - 1;
        checkInt(this, value, offset, byteLength2, maxBytes, 0);
      }
      let mul = 1;
      let i = 0;
      this[offset] = value & 255;
      while (++i < byteLength2 && (mul *= 256)) {
        this[offset + i] = value / mul & 255;
      }
      return offset + byteLength2;
    };
    Buffer3.prototype.writeUintBE = Buffer3.prototype.writeUIntBE = function writeUIntBE(value, offset, byteLength2, noAssert) {
      value = +value;
      offset = offset >>> 0;
      byteLength2 = byteLength2 >>> 0;
      if (!noAssert) {
        const maxBytes = Math.pow(2, 8 * byteLength2) - 1;
        checkInt(this, value, offset, byteLength2, maxBytes, 0);
      }
      let i = byteLength2 - 1;
      let mul = 1;
      this[offset + i] = value & 255;
      while (--i >= 0 && (mul *= 256)) {
        this[offset + i] = value / mul & 255;
      }
      return offset + byteLength2;
    };
    Buffer3.prototype.writeUint8 = Buffer3.prototype.writeUInt8 = function writeUInt8(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 1, 255, 0);
      this[offset] = value & 255;
      return offset + 1;
    };
    Buffer3.prototype.writeUint16LE = Buffer3.prototype.writeUInt16LE = function writeUInt16LE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 2, 65535, 0);
      this[offset] = value & 255;
      this[offset + 1] = value >>> 8;
      return offset + 2;
    };
    Buffer3.prototype.writeUint16BE = Buffer3.prototype.writeUInt16BE = function writeUInt16BE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 2, 65535, 0);
      this[offset] = value >>> 8;
      this[offset + 1] = value & 255;
      return offset + 2;
    };
    Buffer3.prototype.writeUint32LE = Buffer3.prototype.writeUInt32LE = function writeUInt32LE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 4, 4294967295, 0);
      this[offset + 3] = value >>> 24;
      this[offset + 2] = value >>> 16;
      this[offset + 1] = value >>> 8;
      this[offset] = value & 255;
      return offset + 4;
    };
    Buffer3.prototype.writeUint32BE = Buffer3.prototype.writeUInt32BE = function writeUInt32BE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 4, 4294967295, 0);
      this[offset] = value >>> 24;
      this[offset + 1] = value >>> 16;
      this[offset + 2] = value >>> 8;
      this[offset + 3] = value & 255;
      return offset + 4;
    };
    function wrtBigUInt64LE(buf, value, offset, min, max) {
      checkIntBI(value, min, max, buf, offset, 7);
      let lo = Number(value & BigInt(4294967295));
      buf[offset++] = lo;
      lo = lo >> 8;
      buf[offset++] = lo;
      lo = lo >> 8;
      buf[offset++] = lo;
      lo = lo >> 8;
      buf[offset++] = lo;
      let hi = Number(value >> BigInt(32) & BigInt(4294967295));
      buf[offset++] = hi;
      hi = hi >> 8;
      buf[offset++] = hi;
      hi = hi >> 8;
      buf[offset++] = hi;
      hi = hi >> 8;
      buf[offset++] = hi;
      return offset;
    }
    function wrtBigUInt64BE(buf, value, offset, min, max) {
      checkIntBI(value, min, max, buf, offset, 7);
      let lo = Number(value & BigInt(4294967295));
      buf[offset + 7] = lo;
      lo = lo >> 8;
      buf[offset + 6] = lo;
      lo = lo >> 8;
      buf[offset + 5] = lo;
      lo = lo >> 8;
      buf[offset + 4] = lo;
      let hi = Number(value >> BigInt(32) & BigInt(4294967295));
      buf[offset + 3] = hi;
      hi = hi >> 8;
      buf[offset + 2] = hi;
      hi = hi >> 8;
      buf[offset + 1] = hi;
      hi = hi >> 8;
      buf[offset] = hi;
      return offset + 8;
    }
    Buffer3.prototype.writeBigUInt64LE = defineBigIntMethod(function writeBigUInt64LE(value, offset = 0) {
      return wrtBigUInt64LE(this, value, offset, BigInt(0), BigInt("0xffffffffffffffff"));
    });
    Buffer3.prototype.writeBigUInt64BE = defineBigIntMethod(function writeBigUInt64BE(value, offset = 0) {
      return wrtBigUInt64BE(this, value, offset, BigInt(0), BigInt("0xffffffffffffffff"));
    });
    Buffer3.prototype.writeIntLE = function writeIntLE(value, offset, byteLength2, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) {
        const limit = Math.pow(2, 8 * byteLength2 - 1);
        checkInt(this, value, offset, byteLength2, limit - 1, -limit);
      }
      let i = 0;
      let mul = 1;
      let sub = 0;
      this[offset] = value & 255;
      while (++i < byteLength2 && (mul *= 256)) {
        if (value < 0 && sub === 0 && this[offset + i - 1] !== 0) {
          sub = 1;
        }
        this[offset + i] = (value / mul >> 0) - sub & 255;
      }
      return offset + byteLength2;
    };
    Buffer3.prototype.writeIntBE = function writeIntBE(value, offset, byteLength2, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) {
        const limit = Math.pow(2, 8 * byteLength2 - 1);
        checkInt(this, value, offset, byteLength2, limit - 1, -limit);
      }
      let i = byteLength2 - 1;
      let mul = 1;
      let sub = 0;
      this[offset + i] = value & 255;
      while (--i >= 0 && (mul *= 256)) {
        if (value < 0 && sub === 0 && this[offset + i + 1] !== 0) {
          sub = 1;
        }
        this[offset + i] = (value / mul >> 0) - sub & 255;
      }
      return offset + byteLength2;
    };
    Buffer3.prototype.writeInt8 = function writeInt8(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 1, 127, -128);
      if (value < 0) value = 255 + value + 1;
      this[offset] = value & 255;
      return offset + 1;
    };
    Buffer3.prototype.writeInt16LE = function writeInt16LE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 2, 32767, -32768);
      this[offset] = value & 255;
      this[offset + 1] = value >>> 8;
      return offset + 2;
    };
    Buffer3.prototype.writeInt16BE = function writeInt16BE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 2, 32767, -32768);
      this[offset] = value >>> 8;
      this[offset + 1] = value & 255;
      return offset + 2;
    };
    Buffer3.prototype.writeInt32LE = function writeInt32LE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 4, 2147483647, -2147483648);
      this[offset] = value & 255;
      this[offset + 1] = value >>> 8;
      this[offset + 2] = value >>> 16;
      this[offset + 3] = value >>> 24;
      return offset + 4;
    };
    Buffer3.prototype.writeInt32BE = function writeInt32BE(value, offset, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) checkInt(this, value, offset, 4, 2147483647, -2147483648);
      if (value < 0) value = 4294967295 + value + 1;
      this[offset] = value >>> 24;
      this[offset + 1] = value >>> 16;
      this[offset + 2] = value >>> 8;
      this[offset + 3] = value & 255;
      return offset + 4;
    };
    Buffer3.prototype.writeBigInt64LE = defineBigIntMethod(function writeBigInt64LE(value, offset = 0) {
      return wrtBigUInt64LE(this, value, offset, -BigInt("0x8000000000000000"), BigInt("0x7fffffffffffffff"));
    });
    Buffer3.prototype.writeBigInt64BE = defineBigIntMethod(function writeBigInt64BE(value, offset = 0) {
      return wrtBigUInt64BE(this, value, offset, -BigInt("0x8000000000000000"), BigInt("0x7fffffffffffffff"));
    });
    function checkIEEE754(buf, value, offset, ext, max, min) {
      if (offset + ext > buf.length) throw new RangeError("Index out of range");
      if (offset < 0) throw new RangeError("Index out of range");
    }
    function writeFloat(buf, value, offset, littleEndian, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) {
        checkIEEE754(buf, value, offset, 4, 34028234663852886e22, -34028234663852886e22);
      }
      ieee754.write(buf, value, offset, littleEndian, 23, 4);
      return offset + 4;
    }
    Buffer3.prototype.writeFloatLE = function writeFloatLE(value, offset, noAssert) {
      return writeFloat(this, value, offset, true, noAssert);
    };
    Buffer3.prototype.writeFloatBE = function writeFloatBE(value, offset, noAssert) {
      return writeFloat(this, value, offset, false, noAssert);
    };
    function writeDouble(buf, value, offset, littleEndian, noAssert) {
      value = +value;
      offset = offset >>> 0;
      if (!noAssert) {
        checkIEEE754(buf, value, offset, 8, 17976931348623157e292, -17976931348623157e292);
      }
      ieee754.write(buf, value, offset, littleEndian, 52, 8);
      return offset + 8;
    }
    Buffer3.prototype.writeDoubleLE = function writeDoubleLE(value, offset, noAssert) {
      return writeDouble(this, value, offset, true, noAssert);
    };
    Buffer3.prototype.writeDoubleBE = function writeDoubleBE(value, offset, noAssert) {
      return writeDouble(this, value, offset, false, noAssert);
    };
    Buffer3.prototype.copy = function copy(target, targetStart, start, end) {
      if (!Buffer3.isBuffer(target)) throw new TypeError("argument should be a Buffer");
      if (!start) start = 0;
      if (!end && end !== 0) end = this.length;
      if (targetStart >= target.length) targetStart = target.length;
      if (!targetStart) targetStart = 0;
      if (end > 0 && end < start) end = start;
      if (end === start) return 0;
      if (target.length === 0 || this.length === 0) return 0;
      if (targetStart < 0) {
        throw new RangeError("targetStart out of bounds");
      }
      if (start < 0 || start >= this.length) throw new RangeError("Index out of range");
      if (end < 0) throw new RangeError("sourceEnd out of bounds");
      if (end > this.length) end = this.length;
      if (target.length - targetStart < end - start) {
        end = target.length - targetStart + start;
      }
      const len = end - start;
      if (this === target && typeof Uint8Array.prototype.copyWithin === "function") {
        this.copyWithin(targetStart, start, end);
      } else {
        Uint8Array.prototype.set.call(
          target,
          this.subarray(start, end),
          targetStart
        );
      }
      return len;
    };
    Buffer3.prototype.fill = function fill(val, start, end, encoding) {
      if (typeof val === "string") {
        if (typeof start === "string") {
          encoding = start;
          start = 0;
          end = this.length;
        } else if (typeof end === "string") {
          encoding = end;
          end = this.length;
        }
        if (encoding !== void 0 && typeof encoding !== "string") {
          throw new TypeError("encoding must be a string");
        }
        if (typeof encoding === "string" && !Buffer3.isEncoding(encoding)) {
          throw new TypeError("Unknown encoding: " + encoding);
        }
        if (val.length === 1) {
          const code = val.charCodeAt(0);
          if (encoding === "utf8" && code < 128 || encoding === "latin1") {
            val = code;
          }
        }
      } else if (typeof val === "number") {
        val = val & 255;
      } else if (typeof val === "boolean") {
        val = Number(val);
      }
      if (start < 0 || this.length < start || this.length < end) {
        throw new RangeError("Out of range index");
      }
      if (end <= start) {
        return this;
      }
      start = start >>> 0;
      end = end === void 0 ? this.length : end >>> 0;
      if (!val) val = 0;
      let i;
      if (typeof val === "number") {
        for (i = start; i < end; ++i) {
          this[i] = val;
        }
      } else {
        const bytes = Buffer3.isBuffer(val) ? val : Buffer3.from(val, encoding);
        const len = bytes.length;
        if (len === 0) {
          throw new TypeError('The value "' + val + '" is invalid for argument "value"');
        }
        for (i = 0; i < end - start; ++i) {
          this[i + start] = bytes[i % len];
        }
      }
      return this;
    };
    var errors = {};
    function E(sym, getMessage, Base) {
      errors[sym] = class NodeError extends Base {
        constructor() {
          super();
          Object.defineProperty(this, "message", {
            value: getMessage.apply(this, arguments),
            writable: true,
            configurable: true
          });
          this.name = `${this.name} [${sym}]`;
          this.stack;
          delete this.name;
        }
        get code() {
          return sym;
        }
        set code(value) {
          Object.defineProperty(this, "code", {
            configurable: true,
            enumerable: true,
            value,
            writable: true
          });
        }
        toString() {
          return `${this.name} [${sym}]: ${this.message}`;
        }
      };
    }
    E(
      "ERR_BUFFER_OUT_OF_BOUNDS",
      function(name) {
        if (name) {
          return `${name} is outside of buffer bounds`;
        }
        return "Attempt to access memory outside buffer bounds";
      },
      RangeError
    );
    E(
      "ERR_INVALID_ARG_TYPE",
      function(name, actual) {
        return `The "${name}" argument must be of type number. Received type ${typeof actual}`;
      },
      TypeError
    );
    E(
      "ERR_OUT_OF_RANGE",
      function(str, range, input) {
        let msg = `The value of "${str}" is out of range.`;
        let received = input;
        if (Number.isInteger(input) && Math.abs(input) > 2 ** 32) {
          received = addNumericalSeparator(String(input));
        } else if (typeof input === "bigint") {
          received = String(input);
          if (input > BigInt(2) ** BigInt(32) || input < -(BigInt(2) ** BigInt(32))) {
            received = addNumericalSeparator(received);
          }
          received += "n";
        }
        msg += ` It must be ${range}. Received ${received}`;
        return msg;
      },
      RangeError
    );
    function addNumericalSeparator(val) {
      let res = "";
      let i = val.length;
      const start = val[0] === "-" ? 1 : 0;
      for (; i >= start + 4; i -= 3) {
        res = `_${val.slice(i - 3, i)}${res}`;
      }
      return `${val.slice(0, i)}${res}`;
    }
    function checkBounds(buf, offset, byteLength2) {
      validateNumber(offset, "offset");
      if (buf[offset] === void 0 || buf[offset + byteLength2] === void 0) {
        boundsError(offset, buf.length - (byteLength2 + 1));
      }
    }
    function checkIntBI(value, min, max, buf, offset, byteLength2) {
      if (value > max || value < min) {
        const n = typeof min === "bigint" ? "n" : "";
        let range;
        if (byteLength2 > 3) {
          if (min === 0 || min === BigInt(0)) {
            range = `>= 0${n} and < 2${n} ** ${(byteLength2 + 1) * 8}${n}`;
          } else {
            range = `>= -(2${n} ** ${(byteLength2 + 1) * 8 - 1}${n}) and < 2 ** ${(byteLength2 + 1) * 8 - 1}${n}`;
          }
        } else {
          range = `>= ${min}${n} and <= ${max}${n}`;
        }
        throw new errors.ERR_OUT_OF_RANGE("value", range, value);
      }
      checkBounds(buf, offset, byteLength2);
    }
    function validateNumber(value, name) {
      if (typeof value !== "number") {
        throw new errors.ERR_INVALID_ARG_TYPE(name, "number", value);
      }
    }
    function boundsError(value, length, type) {
      if (Math.floor(value) !== value) {
        validateNumber(value, type);
        throw new errors.ERR_OUT_OF_RANGE(type || "offset", "an integer", value);
      }
      if (length < 0) {
        throw new errors.ERR_BUFFER_OUT_OF_BOUNDS();
      }
      throw new errors.ERR_OUT_OF_RANGE(
        type || "offset",
        `>= ${type ? 1 : 0} and <= ${length}`,
        value
      );
    }
    var INVALID_BASE64_RE = /[^+/0-9A-Za-z-_]/g;
    function base64clean(str) {
      str = str.split("=")[0];
      str = str.trim().replace(INVALID_BASE64_RE, "");
      if (str.length < 2) return "";
      while (str.length % 4 !== 0) {
        str = str + "=";
      }
      return str;
    }
    function utf8ToBytes(string, units) {
      units = units || Infinity;
      let codePoint;
      const length = string.length;
      let leadSurrogate = null;
      const bytes = [];
      for (let i = 0; i < length; ++i) {
        codePoint = string.charCodeAt(i);
        if (codePoint > 55295 && codePoint < 57344) {
          if (!leadSurrogate) {
            if (codePoint > 56319) {
              if ((units -= 3) > -1) bytes.push(239, 191, 189);
              continue;
            } else if (i + 1 === length) {
              if ((units -= 3) > -1) bytes.push(239, 191, 189);
              continue;
            }
            leadSurrogate = codePoint;
            continue;
          }
          if (codePoint < 56320) {
            if ((units -= 3) > -1) bytes.push(239, 191, 189);
            leadSurrogate = codePoint;
            continue;
          }
          codePoint = (leadSurrogate - 55296 << 10 | codePoint - 56320) + 65536;
        } else if (leadSurrogate) {
          if ((units -= 3) > -1) bytes.push(239, 191, 189);
        }
        leadSurrogate = null;
        if (codePoint < 128) {
          if ((units -= 1) < 0) break;
          bytes.push(codePoint);
        } else if (codePoint < 2048) {
          if ((units -= 2) < 0) break;
          bytes.push(
            codePoint >> 6 | 192,
            codePoint & 63 | 128
          );
        } else if (codePoint < 65536) {
          if ((units -= 3) < 0) break;
          bytes.push(
            codePoint >> 12 | 224,
            codePoint >> 6 & 63 | 128,
            codePoint & 63 | 128
          );
        } else if (codePoint < 1114112) {
          if ((units -= 4) < 0) break;
          bytes.push(
            codePoint >> 18 | 240,
            codePoint >> 12 & 63 | 128,
            codePoint >> 6 & 63 | 128,
            codePoint & 63 | 128
          );
        } else {
          throw new Error("Invalid code point");
        }
      }
      return bytes;
    }
    function asciiToBytes(str) {
      const byteArray = [];
      for (let i = 0; i < str.length; ++i) {
        byteArray.push(str.charCodeAt(i) & 255);
      }
      return byteArray;
    }
    function utf16leToBytes(str, units) {
      let c, hi, lo;
      const byteArray = [];
      for (let i = 0; i < str.length; ++i) {
        if ((units -= 2) < 0) break;
        c = str.charCodeAt(i);
        hi = c >> 8;
        lo = c % 256;
        byteArray.push(lo);
        byteArray.push(hi);
      }
      return byteArray;
    }
    function base64ToBytes(str) {
      return base64.toByteArray(base64clean(str));
    }
    function blitBuffer(src, dst, offset, length) {
      let i;
      for (i = 0; i < length; ++i) {
        if (i + offset >= dst.length || i >= src.length) break;
        dst[i + offset] = src[i];
      }
      return i;
    }
    function isInstance(obj, type) {
      return obj instanceof type || obj != null && obj.constructor != null && obj.constructor.name != null && obj.constructor.name === type.name;
    }
    function numberIsNaN(obj) {
      return obj !== obj;
    }
    var hexSliceLookupTable = (function() {
      const alphabet = "0123456789abcdef";
      const table = new Array(256);
      for (let i = 0; i < 16; ++i) {
        const i16 = i * 16;
        for (let j = 0; j < 16; ++j) {
          table[i16 + j] = alphabet[i] + alphabet[j];
        }
      }
      return table;
    })();
    function defineBigIntMethod(fn) {
      return typeof BigInt === "undefined" ? BufferBigIntNotDefined : fn;
    }
    function BufferBigIntNotDefined() {
      throw new Error("BigInt not supported");
    }
  }
});

// build/shims/buffer-global.js
var import_buffer;
var init_buffer_global = __esm({
  "build/shims/buffer-global.js"() {
    import_buffer = __toESM(require_buffer());
  }
});

// src/http.js
var require_http = __commonJS({
  "src/http.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var DEFAULT_TIMEOUT_MS = 6e3;
    function decodeHtmlEntities(value) {
      return String(value || "").replace(/&amp;/g, "&").replace(/&#038;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    }
    function normalizeUrl(value, baseUrl) {
      if (!value) return null;
      let url = decodeHtmlEntities(value).trim();
      url = url.replace(/\\\//g, "/");
      try {
        return new URL(url, baseUrl).toString();
      } catch (e) {
        return null;
      }
    }
    var currentInvocationSubrequests = 0;
    var MAX_SAFE_SUBREQUESTS = 45;
    function countSubrequest(url) {
      currentInvocationSubrequests += 1;
      const isCloudflare = typeof WebSocketPair !== "undefined" || typeof EdgeRuntime !== "undefined" || typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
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
    function fetchWithDeadline(url, options, timeoutMs, consume) {
      return __async(this, null, function* () {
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
            externalSignal.addEventListener("abort", abortFromExternalSignal, { once: true });
          }
        }
        const _a = options, { signal } = _a, fetchOptions = __objRest(_a, ["signal"]);
        try {
          const res = yield fetch(url, __spreadProps(__spreadValues({}, fetchOptions), {
            signal: controller.signal
          }));
          return yield consume(res);
        } catch (error) {
          if (error.name === "AbortError") {
            if (!timedOut) {
              throw new Error(`Fetch aborted: ${url}`);
            }
            throw new Error(`Fetch timeout after ${timeoutMs}ms: ${url}`);
          }
          throw error;
        } finally {
          clearTimeout(timeoutId);
          if (externalSignal) {
            externalSignal.removeEventListener("abort", abortFromExternalSignal);
          }
        }
      });
    }
    function fetchWithTimeout(_0) {
      return __async(this, arguments, function* (url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
        return fetchWithDeadline(url, options, timeoutMs, (res) => res);
      });
    }
    function fetchTextWithTimeout(_0) {
      return __async(this, arguments, function* (url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
        return fetchWithDeadline(url, options, timeoutMs, (res) => __async(null, null, function* () {
          return {
            res,
            text: yield res.text()
          };
        }));
      });
    }
    function readBoundedText(res, maxBytes) {
      return __async(this, null, function* () {
        if (!res.body) return "";
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (total < maxBytes) {
            const { done, value } = yield reader.read();
            if (done) break;
            chunks.push(import_buffer.Buffer.from(value));
            total += value.length;
          }
        } finally {
          yield reader.cancel().catch(() => {
          });
        }
        return import_buffer.Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8");
      });
    }
    function fetchBoundedTextWithTimeout(_0) {
      return __async(this, arguments, function* (url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = 2048) {
        return fetchWithDeadline(url, options, timeoutMs, (res) => __async(null, null, function* () {
          return {
            res,
            text: yield readBoundedText(res, maxBytes)
          };
        }));
      });
    }
    function fetchJsonWithTimeout(_0) {
      return __async(this, arguments, function* (url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
        const { res, text } = yield fetchTextWithTimeout(url, options, timeoutMs);
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (e) {
          data = null;
        }
        return { res, text, data };
      });
    }
    function readTextWithDeadline(_0) {
      return __async(this, arguments, function* (res, timeoutMs = DEFAULT_TIMEOUT_MS) {
        let timedOut = false;
        const timer = setTimeout(() => {
          var _a;
          timedOut = true;
          (_a = res.body) == null ? void 0 : _a.cancel().catch(() => {
          });
        }, timeoutMs);
        try {
          return yield res.text();
        } catch (error) {
          if (timedOut) {
            throw new Error(`Body read timed out after ${timeoutMs}ms`);
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }
      });
    }
    module2.exports = {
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
  }
});

// src/ttl-cache.js
var require_ttl_cache = __commonJS({
  "src/ttl-cache.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var SWEEP_INTERVAL_MS = 30 * 1e3;
    function createTtlCache({ maxEntries = 500 } = {}) {
      const entries = /* @__PURE__ */ new Map();
      let lastSweptAt = 0;
      function sweepExpired(now) {
        lastSweptAt = now;
        for (const [key, entry] of entries) {
          if (entry.expiresAt <= now) entries.delete(key);
        }
      }
      function enforceMaxEntries() {
        while (entries.size > maxEntries) {
          const oldestKey = entries.keys().next().value;
          if (oldestKey === void 0) break;
          entries.delete(oldestKey);
        }
      }
      function prune() {
        sweepExpired(Date.now());
        enforceMaxEntries();
      }
      function pruneOnWrite() {
        const now = Date.now();
        if (entries.size > maxEntries || now - lastSweptAt >= SWEEP_INTERVAL_MS) {
          sweepExpired(now);
        }
        enforceMaxEntries();
      }
      return {
        get(key) {
          const entry = entries.get(key);
          if (!entry) return void 0;
          if (entry.expiresAt <= Date.now()) {
            entries.delete(key);
            return void 0;
          }
          return entry.value;
        },
        set(key, value, ttlMs) {
          entries.delete(key);
          entries.set(key, { value, expiresAt: Date.now() + ttlMs });
          pruneOnWrite();
          return value;
        },
        delete(key) {
          return entries.delete(key);
        },
        get size() {
          return entries.size;
        },
        prune,
        clear() {
          entries.clear();
        }
      };
    }
    module2.exports = { createTtlCache };
  }
});

// src/tmdb.js
var require_tmdb = __commonJS({
  "src/tmdb.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var { fetchJsonWithTimeout } = require_http();
    var { createTtlCache } = require_ttl_cache();
    var TMDB_API_KEY = (typeof process !== "undefined" && process.env ? process.env.TMDB_API_KEY : void 0) || "af3fa2d2239e9d0e6c04a1076d3df76f";
    var TMDB_BASE_URL = "https://api.themoviedb.org/3";
    var TMDB_TIMEOUT_MS = 5e3;
    var TMDB_CACHE_TTL_MS = 6 * 60 * 60 * 1e3;
    var TMDB_CACHE_MAX_ENTRIES = 1e3;
    var TMDB_RETRY_DELAY_MS = 250;
    var TMDB_RETRY_MAX_ELAPSED_MS = 1500;
    function isRetryableTmdbStatus(status) {
      return status === 429 || status >= 500 && status <= 599;
    }
    function delay(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    var responseCache = createTtlCache({ maxEntries: TMDB_CACHE_MAX_ENTRIES });
    function fetchFromTMDB(_0) {
      return __async(this, arguments, function* (path, params = {}) {
        const queryParams = new URLSearchParams(__spreadValues({
          api_key: TMDB_API_KEY
        }, params));
        const url = `${TMDB_BASE_URL}${path}?${queryParams.toString()}`;
        const cached = responseCache.get(url);
        if (cached !== void 0) {
          return cached;
        }
        const startedAt = Date.now();
        let lastError = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (attempt > 0) yield delay(TMDB_RETRY_DELAY_MS);
          const { res, data } = yield fetchJsonWithTimeout(url, {}, TMDB_TIMEOUT_MS);
          if (res.ok) {
            if (data === null) {
              throw new Error(`TMDB API returned an unparseable body at ${path}`);
            }
            return responseCache.set(url, data, TMDB_CACHE_TTL_MS);
          }
          lastError = new Error(`TMDB API Error: ${res.status} ${res.statusText} at ${path}`);
          const worthRetrying = attempt === 0 && isRetryableTmdbStatus(res.status) && Date.now() - startedAt <= TMDB_RETRY_MAX_ELAPSED_MS;
          if (!worthRetrying) break;
          console.warn(`TMDB: ${res.status} at ${path}; retrying once.`);
        }
        throw lastError;
      });
    }
    function findByImdbId(imdbId) {
      return __async(this, null, function* () {
        var _a, _b;
        try {
          const data = yield fetchFromTMDB(`/find/${imdbId}`, {
            external_source: "imdb_id",
            language: "es-MX"
          });
          const movieResult = (_a = data.movie_results) == null ? void 0 : _a[0];
          const tvResult = (_b = data.tv_results) == null ? void 0 : _b[0];
          if (movieResult) {
            const year = movieResult.release_date ? new Date(movieResult.release_date).getFullYear() : null;
            return {
              id: movieResult.id,
              imdbId,
              type: "movie",
              title: movieResult.title || movieResult.original_title,
              originalTitle: movieResult.original_title,
              year
            };
          } else if (tvResult) {
            const year = tvResult.first_air_date ? new Date(tvResult.first_air_date).getFullYear() : null;
            return {
              id: tvResult.id,
              imdbId,
              type: "series",
              title: tvResult.name || tvResult.original_name,
              originalTitle: tvResult.original_name,
              year
            };
          }
          return null;
        } catch (error) {
          console.error(`Error finding IMDb ID ${imdbId} on TMDB:`, error.message);
          return null;
        }
      });
    }
    function getMetaDetails(_0, _1) {
      return __async(this, arguments, function* (type, tmdbId, options = {}) {
        var _a, _b, _c;
        const tmdbType = type === "series" ? "tv" : "movie";
        const { includeEpisodes = true } = options;
        try {
          const data = yield fetchFromTMDB(`/${tmdbType}/${tmdbId}`, {
            language: "es-MX",
            append_to_response: "external_ids,credits"
          });
          const imdbId = ((_a = data.external_ids) == null ? void 0 : _a.imdb_id) || null;
          const name = data.title || data.name || data.original_title || data.original_name;
          const originalTitle = data.original_title || data.original_name;
          const year = (data.release_date || data.first_air_date || "").substring(0, 4);
          const meta = {
            id: `tmdb:${type}:${tmdbId}`,
            type,
            name,
            originalTitle,
            description: data.overview || "",
            poster: data.poster_path ? `https://image.tmdb.org/t/p/w500${data.poster_path}` : null,
            background: data.backdrop_path ? `https://image.tmdb.org/t/p/original${data.backdrop_path}` : null,
            logo: null,
            imdb_id: imdbId,
            releaseInfo: year,
            genres: (data.genres || []).map((g) => g.name),
            director: (((_b = data.credits) == null ? void 0 : _b.crew) || []).filter((c) => c.job === "Director").map((d) => d.name),
            cast: (((_c = data.credits) == null ? void 0 : _c.cast) || []).slice(0, 5).map((c) => c.name),
            runtime: data.runtime ? `${data.runtime} min` : null
          };
          if (includeEpisodes && type === "series" && data.seasons) {
            meta.videos = [];
            for (const season of data.seasons) {
              if (season.season_number === 0) continue;
              try {
                const seasonData = yield fetchFromTMDB(`/${tmdbType}/${tmdbId}/season/${season.season_number}`, {
                  language: "es-MX"
                });
                for (const ep of seasonData.episodes || []) {
                  meta.videos.push({
                    id: `tmdb:${type}:${tmdbId}:${season.season_number}:${ep.episode_number}`,
                    season: season.season_number,
                    episode: ep.episode_number,
                    title: ep.name || `Episodio ${ep.episode_number}`,
                    released: ep.air_date ? new Date(ep.air_date).toISOString() : null,
                    overview: ep.overview,
                    thumbnail: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : null
                  });
                }
              } catch (e) {
                console.error(`Error fetching season ${season.season_number} details:`, e.message);
              }
            }
          }
          return meta;
        } catch (error) {
          console.error(`Error fetching meta for ${type} ${tmdbId}:`, error.message);
          return null;
        }
      });
    }
    function getAlternativeTitles(type, tmdbId) {
      return __async(this, null, function* () {
        var _a, _b;
        if (!tmdbId) return [];
        const tmdbType = type === "series" ? "tv" : "movie";
        try {
          const data = yield fetchFromTMDB(`/${tmdbType}/${tmdbId}/translations`);
          const entries = data.translations || [];
          const titles = /* @__PURE__ */ new Set();
          for (const entry of entries) {
            if (entry.iso_639_1 !== "es") continue;
            const value = (((_a = entry.data) == null ? void 0 : _a.name) || ((_b = entry.data) == null ? void 0 : _b.title) || "").trim();
            if (value) titles.add(value);
          }
          return [...titles];
        } catch (error) {
          console.warn(`Error fetching alternative titles for ${tmdbType}/${tmdbId}:`, error.message);
          return [];
        }
      });
    }
    module2.exports = {
      fetchFromTMDB,
      findByImdbId,
      getMetaDetails,
      getAlternativeTitles,
      __test: { responseCache }
    };
  }
});

// src/okru.js
var require_okru = __commonJS({
  "src/okru.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var cheerio = require("cheerio");
    var { fetchTextWithTimeout } = require_http();
    var { createTtlCache } = require_ttl_cache();
    var tmdb = require_tmdb();
    var MAIN_URL = "https://ok.ru";
    var RUNTIME_TOLERANCE = 0.15;
    var FETCH_TIMEOUT_MS = 8e3;
    var MAX_QUERIES = 4;
    var MAX_RESOLVE = 3;
    var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0";
    var GWT_REQUESTED = "9579ea2eT1774883610506";
    var MANIFEST = {
      id: "com.flax.okru",
      version: "1.1.0",
      name: "OK.ru \u{1F39E}\uFE0F",
      description: "[Serverless] Streams from OK.ru for any IMDb/TMDB title, filtered to uploads within 15% of the real runtime. No catalogs. Portado de la extensi\xF3n CloudStream OKRU.",
      logo: "https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://ok.ru&size=128",
      types: ["movie", "series"],
      resources: [
        { name: "stream", types: ["movie", "series"], idPrefixes: ["tt", "tmdb"] }
      ],
      catalogs: [],
      behaviorHints: { configurable: false }
    };
    var searchCache = createTtlCache({ maxEntries: 100 });
    var embedCache = createTtlCache({ maxEntries: 200 });
    var BASE_HEADERS = { "User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.8", Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
    function getHtml(url) {
      return __async(this, null, function* () {
        const { res, text } = yield fetchTextWithTimeout(url, { headers: BASE_HEADERS }, FETCH_TIMEOUT_MS);
        if (!res.ok) throw new Error(`OK.ru ${url} failed: HTTP ${res.status}`);
        return text;
      });
    }
    function searchVideos(query) {
      return __async(this, null, function* () {
        const key = query.toLowerCase();
        const cached = searchCache.get(key);
        if (cached) return cached;
        const url = `${MAIN_URL}/video/search?st.cmd=video&st.psft=showcase&st.m=SEARCH&st.ft=search&st.fuvh=on&st.furl=%2Fvideo%2Fshowcase&cmd=VideoContentBlock`;
        const { res, text } = yield fetchTextWithTimeout(url, {
          method: "POST",
          headers: __spreadProps(__spreadValues({}, BASE_HEADERS), { "Content-Type": "application/x-www-form-urlencoded" }),
          body: new URLSearchParams({ "st.v.sq": query, "gwt.requested": GWT_REQUESTED }).toString()
        }, FETCH_TIMEOUT_MS);
        if (!res.ok) throw new Error(`OK.ru search failed: HTTP ${res.status}`);
        const props = cheerio.load(text)("video-search-result").attr("data-props");
        const list = props ? (JSON.parse(props).videos || {}).list || [] : [];
        const items = list.map((it) => {
          const m = it.movie || {};
          if (!m.id) return null;
          return { id: String(m.id), title: String(m.title || it.name || "").trim(), durationMs: Number(m.duration) || 0 };
        }).filter((x) => x && x.title);
        if (items.length) searchCache.set(key, items, 10 * 60 * 1e3);
        return items;
      });
    }
    var minutes = (ms) => Math.round(ms / 6e4);
    var durationLabel = (ms) => ms >= 36e5 ? `${Math.floor(ms / 36e5)}h ${String(minutes(ms % 36e5)).padStart(2, "0")}m` : `${minutes(ms)} min`;
    var QUALITY = { mobile: [144, "144p"], lowest: [240, "240p"], low: [360, "360p"], sd: [480, "480p"], hd: [720, "720p"], full: [1080, "1080p"], quad: [1440, "1440p"], ultra: [2160, "2160p"] };
    function findVideos(node) {
      if (Array.isArray(node)) {
        if (node.length && node.every((v) => v && typeof v === "object" && typeof v.url === "string" && typeof v.name === "string")) return node;
        for (const item of node) {
          const found = findVideos(item);
          if (found) return found;
        }
      } else if (node && typeof node === "object") {
        for (const v of Object.values(node)) {
          const found = findVideos(v);
          if (found) return found;
        }
      }
      return null;
    }
    function resolveEmbed(_0) {
      return __async(this, arguments, function* (videoId, { fresh = false } = {}) {
        const cached = fresh ? null : embedCache.get(videoId);
        if (cached) return cached;
        const html = yield getHtml(`${MAIN_URL}/videoembed/${videoId}`);
        const $ = cheerio.load(html);
        const raw = $("[data-module=OKVideo]").attr("data-options");
        let result;
        if (!raw) {
          result = { error: /недоступно для региона|unavailable for the region/i.test(html) ? "region" : "no-player" };
        } else {
          let options = null;
          try {
            options = JSON.parse(raw);
          } catch (e) {
            options = null;
          }
          let metadata = options && options.flashvars && options.flashvars.metadata;
          if (typeof metadata === "string") {
            try {
              metadata = JSON.parse(metadata);
            } catch (e) {
              metadata = null;
            }
          }
          const tree = metadata || options || {};
          const original = JSON.stringify(tree).match(/"originalUrl":"([^"]+)"/);
          const yt = original && original[1].replace(/\\\//g, "/").match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/);
          const videos = (findVideos(tree) || []).filter((v) => !/youtube\.com|youtu\.be/.test(v.url)).map((v) => ({ quality: (QUALITY[v.name.toLowerCase()] || [0])[0], label: (QUALITY[v.name.toLowerCase()] || [0, v.name])[1], url: v.url.replace(/\\u0026/g, "&").replace(/\\\//g, "/") })).sort((a, b) => b.quality - a.quality);
          result = yt ? { ytId: yt[1], videos: [] } : videos.length ? { videos } : { error: "no-links" };
        }
        if (!result.error && !fresh) embedCache.set(videoId, result, 20 * 60 * 1e3);
        return result;
      });
    }
    function playUrl(origin, videoId, quality) {
      return `${origin}/okru/play/${videoId}.mp4?q=${encodeURIComponent(quality)}`;
    }
    function videoStreams(videoId, origin, label = "", direct = false) {
      return __async(this, null, function* () {
        let resolved;
        try {
          resolved = yield resolveEmbed(videoId);
        } catch (e) {
          resolved = { error: e.message };
        }
        const prefix = label ? `${label} \xB7 ` : "";
        if (direct) {
          if (resolved.error || !resolved.videos) return [];
          return resolved.videos.map((v) => ({
            name: `OK.ru ${v.label}`,
            title: `${prefix}${v.label}`,
            url: v.url,
            quality: v.label,
            headers: { "User-Agent": USER_AGENT, Referer: `${MAIN_URL}/`, Origin: MAIN_URL }
          }));
        }
        if (resolved.ytId) return [{ name: "OK.ru \u2192 YouTube", title: `${prefix}YouTube`, ytId: resolved.ytId }];
        if (resolved.error) {
          return [{ name: "OK.ru", title: `${prefix}Open on ok.ru (${resolved.error})`, externalUrl: `${MAIN_URL}/video/${videoId}` }];
        }
        return resolved.videos.map((v) => ({
          name: `OK.ru ${v.label}`,
          title: `${prefix}${v.label}`,
          url: playUrl(origin || "", videoId, v.label),
          behaviorHints: { notWebReady: true }
        }));
      });
    }
    var CDN_HOST = /(^|\.)(okcdn\.ru|mycdn\.me|ok\.ru|odnoklassniki\.ru|vkuser\.net)$/i;
    function play(request, videoId, quality) {
      return __async(this, null, function* () {
        if (!/^\d{5,20}$/.test(videoId)) return new Response("Bad video id", { status: 400 });
        const resolved = yield resolveEmbed(videoId, { fresh: true });
        if (resolved.error || !resolved.videos.length) return new Response(`OK.ru video unavailable (${resolved.error || "no links"})`, { status: 502 });
        const pick = resolved.videos.find((v) => v.label === quality) || resolved.videos[0];
        let target;
        try {
          target = new URL(pick.url);
        } catch (e) {
          return new Response("Bad upstream url", { status: 502 });
        }
        if (target.protocol !== "https:" && target.protocol !== "http:") return new Response("Bad upstream url", { status: 502 });
        if (!CDN_HOST.test(target.hostname)) return new Response("Unexpected upstream host", { status: 502 });
        const headers = new Headers({ "User-Agent": USER_AGENT, Referer: `${MAIN_URL}/`, Origin: MAIN_URL, "Accept-Encoding": "identity" });
        const range = request.headers.get("range");
        if (range) headers.set("Range", range);
        const upstream = yield fetch(target.toString(), { method: request.method === "HEAD" ? "HEAD" : "GET", headers, redirect: "follow" });
        const out = new Headers({ "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
        for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified", "etag"]) {
          const v = upstream.headers.get(h);
          if (v) out.set(h, v);
        }
        if (!out.has("content-type")) out.set("content-type", "video/mp4");
        return new Response(upstream.body, { status: upstream.status, headers: out });
      });
    }
    var normalize = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    var JUNK = /\b(trailer|teaser|clip|review|reaction|promo|sneak peek|recap|behind the scenes)\b/;
    var PART = /\b(part|pt|cd|disc)\s*[1-9]\b|\bчасть\s*[1-9]\b|\b[1-9]\s*(of|из)\s*[1-9]\b|\b[1-9]\s*\/\s*[1-9]\b/;
    function episodeMarker(title) {
      const n = normalize(title);
      let m = n.match(/\bs\s?(\d{1,2})\s?e\s?(\d{1,3})\b/) || n.match(/\b(\d{1,2})x(\d{2,3})\b/);
      return m ? { season: parseInt(m[1], 10), episode: parseInt(m[2], 10) } : null;
    }
    function titleMatches(candidate, titles) {
      const hay = ` ${normalize(candidate)} `;
      return titles.some((t) => {
        const words = normalize(t).split(" ").filter(Boolean);
        return words.length && words.every((w) => hay.includes(` ${w} `) || w.length > 3 && hay.includes(w));
      });
    }
    function rankByRuntime(candidates, runtimeMin, tolerance = RUNTIME_TOLERANCE) {
      if (!runtimeMin) return { matched: [], rest: candidates.slice().sort((a, b) => b.durationMs - a.durationMs) };
      const scored = candidates.map((c) => __spreadProps(__spreadValues({}, c), { diff: Math.abs(c.durationMs / 6e4 - runtimeMin) / runtimeMin }));
      scored.sort((a, b) => a.diff - b.diff);
      return { matched: scored.filter((c) => c.diff <= tolerance && !PART.test(normalize(c.title))), rest: scored.filter((c) => c.diff > tolerance || PART.test(normalize(c.title))) };
    }
    function shortTitles(titles) {
      const out = [];
      for (const t of titles) {
        const head = t.split(/\s+(?:with|-|–|—)\s+|:\s+/i)[0].trim();
        if (head && head !== t && normalize(head).split(" ").length >= 2) out.push(head);
      }
      return out;
    }
    function lookupTitle(type, rawId) {
      return __async(this, null, function* () {
        let m = rawId.match(/^(tt\d+)(?::(\d+):(\d+))?$/);
        let tmdbId = null;
        let kind = type === "movie" ? "movie" : "tv";
        let season = null;
        let episode = null;
        if (m) {
          const found = yield tmdb.findByImdbId(m[1]);
          if (!found) return null;
          tmdbId = found.id;
          kind = found.type === "movie" ? "movie" : "tv";
          season = m[2] ? parseInt(m[2], 10) : null;
          episode = m[3] ? parseInt(m[3], 10) : null;
        } else if (m = rawId.match(/^tmdb:(\d+)(?::(\d+):(\d+))?$/)) {
          tmdbId = m[1];
          season = m[2] ? parseInt(m[2], 10) : null;
          episode = m[3] ? parseInt(m[3], 10) : null;
        } else {
          return null;
        }
        const details = yield tmdb.fetchFromTMDB(`/${kind}/${tmdbId}`, { language: "en-US" });
        if (!details) return null;
        const titles = [details.title || details.name, details.original_title || details.original_name].filter(Boolean);
        const year = parseInt((details.release_date || details.first_air_date || "").slice(0, 4), 10) || null;
        let runtime = kind === "movie" ? details.runtime : (details.episode_run_time || [])[0];
        if (kind === "tv" && season != null && episode != null) {
          try {
            const ep = yield tmdb.fetchFromTMDB(`/tv/${tmdbId}/season/${season}/episode/${episode}`, { language: "en-US" });
            if (ep && ep.runtime) runtime = ep.runtime;
          } catch (e) {
          }
        }
        const all = [...new Set(titles)];
        const matchTitles = kind === "tv" ? [.../* @__PURE__ */ new Set([...all, ...shortTitles(all)])] : all;
        return { kind, titles: all, matchTitles, year, runtime: runtime || null, season, episode };
      });
    }
    function handleExternalStream(type, rawId, origin, direct = false) {
      return __async(this, null, function* () {
        const info = yield lookupTitle(type, rawId);
        if (!info) return { streams: [] };
        const pad = (n) => String(n).padStart(2, "0");
        const queries = [];
        for (const title of info.matchTitles) {
          if (info.kind === "tv" && info.season != null) queries.push(`${title} S${pad(info.season)}E${pad(info.episode)}`);
          else queries.push(info.year ? `${title} ${info.year}` : title);
        }
        if (info.kind === "movie") queries.push(info.titles[0]);
        const results = yield Promise.all([...new Set(queries)].slice(0, MAX_QUERIES).map((q) => searchVideos(q).catch(() => [])));
        const seen = /* @__PURE__ */ new Set();
        const candidates = [];
        for (const item of results.flat()) {
          if (seen.has(item.id) || !item.durationMs) continue;
          seen.add(item.id);
          if (JUNK.test(normalize(item.title)) || !titleMatches(item.title, info.matchTitles)) continue;
          if (info.kind === "tv" && info.season != null) {
            const marker = episodeMarker(item.title);
            if (marker && (marker.season !== info.season || marker.episode !== info.episode)) continue;
          }
          candidates.push(item);
        }
        const { matched, rest } = rankByRuntime(candidates, info.runtime);
        const warn = matched.length === 0;
        const chosen = (warn ? rest : matched).slice(0, MAX_RESOLVE);
        console.log(`OKRU ${rawId}: runtime ${info.runtime || "?"} min, ${candidates.length} title matches, ${matched.length} within \xB1${RUNTIME_TOLERANCE * 100}%`);
        const lists = yield Promise.all(chosen.map((c) => {
          const label = `${warn ? "\u26A0\uFE0F " : ""}${durationLabel(c.durationMs)}${warn && info.runtime ? ` (expected ~${info.runtime} min)` : ""}`;
          return videoStreams(c.id, origin, label, direct);
        }));
        return { streams: lists.flat() };
      });
    }
    function handleStream(type, id, origin, direct = false) {
      return __async(this, null, function* () {
        if (/^(tt\d|tmdb:)/.test(id)) return handleExternalStream(type, id, origin, direct);
        return { streams: [] };
      });
    }
    function route(pathname, origin) {
      return __async(this, null, function* () {
        const path = pathname.replace(/^\/okru/, "") || "/";
        if (path === "/manifest.json") return { status: 200, body: MANIFEST };
        const stream = path.match(/^\/stream\/(movie|series)\/(.+)\.json$/);
        if (stream) return { status: 200, body: yield handleStream(stream[1], decodeURIComponent(stream[2]), origin) };
        return null;
      });
    }
    module2.exports = {
      MANIFEST,
      handleStream,
      route,
      play,
      __test: { shortTitles, rankByRuntime, titleMatches, episodeMarker, normalize, resolveEmbed, searchVideos, handleExternalStream, searchCache, embedCache }
    };
  }
});

// src/scrapers/common.js
var require_common = __commonJS({
  "src/scrapers/common.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    function cleanText(value) {
      return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    }
    function extractYear(value) {
      const match = String(value || "").match(/\b(?:19|20)\d{2}\b/);
      return match ? parseInt(match[0], 10) : null;
    }
    function extractCandidateYears(...values) {
      const years = /* @__PURE__ */ new Set();
      for (const value of values) {
        const matches = String(value || "").match(/\b(?:19|20)\d{2}\b/g) || [];
        for (const match of matches) {
          years.add(match);
        }
      }
      return years;
    }
    function raceTitleSearches(titles, search) {
      return __async(this, null, function* () {
        const attempts = titles.map((title) => Promise.resolve().then(() => search(title)).then((match) => ({ match }), (error) => ({ error })));
        for (const attempt of attempts) {
          const { match, error } = yield attempt;
          if (error) throw error;
          if (match) return match;
        }
        return null;
      });
    }
    var resultSink = null;
    function setResultSink(fn) {
      resultSink = fn;
    }
    function reportResult(result) {
      if (!resultSink || !result) return;
      for (const item of Array.isArray(result) ? result : [result]) {
        if (item && typeof item.url === "string") {
          try {
            resultSink(item);
          } catch (e) {
          }
        }
      }
    }
    function mapWithConcurrency(items, concurrency, worker) {
      return __async(this, null, function* () {
        const results = [];
        let index = 0;
        function runNext() {
          return __async(this, null, function* () {
            while (index < items.length) {
              const currentIndex = index++;
              const result = yield worker(items[currentIndex], currentIndex);
              if (result) {
                results.push(result);
                reportResult(result);
              }
            }
          });
        }
        yield Promise.all(
          Array.from({ length: Math.min(concurrency, items.length) }, () => runNext())
        );
        return results;
      });
    }
    module2.exports = {
      cleanText,
      extractCandidateYears,
      extractYear,
      mapWithConcurrency,
      raceTitleSearches,
      setResultSink
    };
  }
});

// src/quality.js
var require_quality = __commonJS({
  "src/quality.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var KNOWN_HEIGHTS = [2160, 1440, 1080, 900, 720, 576, 540, 480, 360, 240];
    var MAX_KNOWN_HEIGHT = 2160;
    var BANDWIDTH_LADDER = [
      [12e6, 2160],
      [7e6, 1440],
      [35e5, 1080],
      [18e5, 720],
      [8e5, 480],
      [35e4, 360],
      [15e4, 240]
    ];
    var CONFIDENCE = {
      manifest: 3,
      bandwidth: 2,
      url: 1,
      label: 0
    };
    var URL_BOUNDARY = "[/_.=&?,:-]";
    var LABEL_BOUNDARY = "[^a-z0-9]";
    var TIER_PATTERNS = [
      [/\b(?:hdcam|camrip|hdts|cam)\b/i, { tier: "cam", label: "CAM" }],
      [/\b(?:full\s*hd|fhd)\b/i, { height: 1080, label: "FHD" }],
      [/\b(?:uhd|4k)\b/i, { height: 2160 }],
      [/\bhd\b/i, { height: 720, label: "HD" }],
      [/\bsd\b/i, { height: 480, label: "SD" }]
    ];
    var TITLE_QUALITY_SOURCE = "\\s*[\u2022\xB7|]?\\s*(?:[\u2265~]?\\d{3,4}p|\\b(?:full\\s*hd|fhd|uhd|4k|hdcam|camrip|hdts|hd|sd|cam)\\b)";
    var TITLE_QUALITY_TOKEN = new RegExp(TITLE_QUALITY_SOURCE, "gi");
    var HAS_TITLE_QUALITY_TOKEN = new RegExp(TITLE_QUALITY_SOURCE, "i");
    function escapeRegExp(value) {
      return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    function completePlaylistLines(body) {
      const text = String(body || "");
      const lines = text.split(/\r?\n/);
      if (!/\r?\n$/.test(text)) lines.pop();
      return lines;
    }
    function heightFromBandwidth(bandwidth) {
      if (!Number.isFinite(bandwidth)) return null;
      for (const [floor, height] of BANDWIDTH_LADDER) {
        if (bandwidth >= floor) return height;
      }
      return null;
    }
    function makeQuality(height, source, flags = {}) {
      return {
        height: height || null,
        tier: flags.tier || null,
        label: flags.label || null,
        source,
        estimated: source === "bandwidth",
        atLeast: Boolean(flags.atLeast)
      };
    }
    function parseMasterVariants(body) {
      const variants = [];
      for (const line of completePlaylistLines(body)) {
        if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
        const resolution = line.match(/[:,]\s*RESOLUTION\s*=\s*(\d+)x(\d+)/i);
        const bandwidth = line.match(/[:,]\s*BANDWIDTH\s*=\s*(\d+)/i);
        variants.push({
          height: resolution ? rungFromResolution(parseInt(resolution[1], 10), parseInt(resolution[2], 10)) : null,
          bandwidth: bandwidth ? parseInt(bandwidth[1], 10) : null
        });
      }
      return variants;
    }
    function rungFromResolution(width, height) {
      if (!Number.isFinite(height) || height <= 0) return null;
      if (KNOWN_HEIGHTS.includes(height)) return height;
      if (!Number.isFinite(width) || width <= 0) return height;
      const fromWidth = width * 9 / 16;
      const fromArea = Math.sqrt(width * height * 9 / 16);
      const equivalentHeight = Math.max(fromWidth, fromArea);
      let rung = height;
      let bestDistance = Infinity;
      for (const candidate of KNOWN_HEIGHTS) {
        const distance = Math.abs(Math.log(equivalentHeight / candidate));
        if (distance < bestDistance) {
          bestDistance = distance;
          rung = candidate;
        }
      }
      return rung;
    }
    function qualityFromManifest(body, { complete = true } = {}) {
      const variants = parseMasterVariants(body);
      if (variants.length === 0) return null;
      const declared = variants.map((variant) => variant.height).filter(Boolean);
      const source = declared.length > 0 ? "manifest" : "bandwidth";
      const heights = declared.length > 0 ? declared : variants.map((variant) => heightFromBandwidth(variant.bandwidth)).filter(Boolean);
      if (heights.length === 0) return null;
      const height = Math.max(...heights);
      return makeQuality(height, source, {
        atLeast: !complete && height < MAX_KNOWN_HEIGHT
      });
    }
    function claimedHeights(text, boundary) {
      const heights = [];
      const opening = `(?:^|${boundary})`;
      const closing = `(?=$|${boundary})`;
      const push = (value) => {
        const height = parseInt(value, 10);
        if (KNOWN_HEIGHTS.includes(height)) heights.push(height);
      };
      for (const match of text.matchAll(new RegExp(`${opening}\\d{3,4}x(\\d{3,4})${closing}`, "gi"))) {
        push(match[1]);
      }
      for (const match of text.matchAll(new RegExp(`${opening}(\\d{3,4})p${closing}`, "gi"))) {
        push(match[1]);
      }
      for (const match of text.matchAll(new RegExp(`${opening}(\\d{3,4})${closing}`, "gi"))) {
        push(match[1]);
      }
      return heights;
    }
    function qualityFromUrl(url) {
      const text = String(url || "");
      const heights = claimedHeights(text, URL_BOUNDARY);
      if (new RegExp(`(?:^|${URL_BOUNDARY})(?:4k|uhd)(?=$|${URL_BOUNDARY})`, "i").test(text)) {
        heights.push(2160);
      }
      return heights.length > 0 ? makeQuality(Math.max(...heights), "url") : null;
    }
    function qualityFromLabel(...texts) {
      const text = texts.filter(Boolean).join(" ");
      if (!text) return null;
      const heights = claimedHeights(text, LABEL_BOUNDARY);
      if (heights.length > 0) {
        return makeQuality(Math.max(...heights), "label");
      }
      for (const [pattern, flags] of TIER_PATTERNS) {
        if (pattern.test(text)) {
          return makeQuality(flags.height, "label", flags);
        }
      }
      return null;
    }
    function bestQuality(a, b) {
      if (!a) return b || null;
      if (!b) return a;
      const byConfidence = CONFIDENCE[b.source] - CONFIDENCE[a.source];
      if (byConfidence !== 0) return byConfidence > 0 ? b : a;
      return (b.height || 0) > (a.height || 0) ? b : a;
    }
    function claimedQuality(stream) {
      return bestQuality(
        qualityFromUrl(stream == null ? void 0 : stream.url),
        qualityFromLabel(stream == null ? void 0 : stream.title, stream == null ? void 0 : stream.name)
      );
    }
    function qualityRank(quality) {
      if (!quality) return 0;
      if (quality.tier === "cam") return -10;
      if (!quality.height) return 0;
      return quality.height * 10 + (CONFIDENCE[quality.source] || 0);
    }
    function formatQuality(quality) {
      if (!quality) return "";
      if (quality.label) return quality.label;
      if (!quality.height) return "";
      const base = `${quality.height}p`;
      if (quality.atLeast) return `\u2265${base}`;
      if (quality.estimated) return `~${base}`;
      return base;
    }
    function isMeasured(quality) {
      return (quality == null ? void 0 : quality.source) === "manifest" || (quality == null ? void 0 : quality.source) === "bandwidth";
    }
    function withQualityLabel(stream) {
      const label = formatQuality(stream == null ? void 0 : stream.quality);
      if (!label) return stream;
      const title = String(stream.title || "");
      const measured = isMeasured(stream.quality);
      if (!measured && HAS_TITLE_QUALITY_TOKEN.test(title)) {
        return stream;
      }
      const base = measured ? title.replace(TITLE_QUALITY_TOKEN, "").trim() : title;
      if (new RegExp(`(?:^|\\s)${escapeRegExp(label)}(?:$|\\s)`, "i").test(base)) {
        return stream;
      }
      return __spreadProps(__spreadValues({}, stream), {
        title: base ? `${base} \u2022 ${label}` : label
      });
    }
    module2.exports = {
      bestQuality,
      claimedQuality,
      completePlaylistLines,
      formatQuality,
      qualityFromLabel,
      qualityFromManifest,
      qualityFromUrl,
      qualityRank,
      withQualityLabel,
      __test: {
        BANDWIDTH_LADDER,
        KNOWN_HEIGHTS,
        heightFromBandwidth,
        parseMasterVariants,
        rungFromResolution
      }
    };
  }
});

// src/stream-template.js
var require_stream_template = __commonJS({
  "src/stream-template.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var { formatQuality } = require_quality();
    var CONTAINER_PATTERN = /\.(mp4|mkv|m3u8|avi|mov|webm)(?:$|[?#])/i;
    function extractContainer(url) {
      const match = String(url || "").match(CONTAINER_PATTERN);
      return match ? match[1].toLowerCase() : null;
    }
    function formatStreamName(indexer, cached) {
      return cached ? `\u26A1\uFE0F ${indexer}` : indexer;
    }
    function formatStreamDescription({ language, container, resolution }) {
      return [language, container, resolution].filter(Boolean).join(" \u2022 ") || " ";
    }
    function applyStreamTemplate(stream, addonName) {
      const indexer = stream.name || addonName;
      const container = extractContainer(stream.url);
      const resolution = formatQuality(stream.quality) || null;
      const cached = stream.__cached === true;
      return __spreadProps(__spreadValues({}, stream), {
        name: formatStreamName(indexer, cached),
        title: formatStreamDescription({ language: "Latino", container, resolution })
      });
    }
    module2.exports = { applyStreamTemplate, formatStreamName, formatStreamDescription, extractContainer };
  }
});

// build/lib/runtime.js
var require_runtime = __commonJS({
  "build/lib/runtime.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var tmdb = require_tmdb();
    var { setResultSink } = require_common();
    var { claimedQuality, formatQuality } = require_quality();
    var { applyStreamTemplate } = require_stream_template();
    var BUDGET_MS = 12e3;
    var GRACE_MS = 2500;
    var ENOUGH_STREAMS = 8;
    var SOURCE_MS = 6e3;
    var ALTERNATIVE_TITLES_MAX_WAIT_MS = 1e3;
    function parseId(raw) {
      const value = String(raw == null ? "" : raw).trim();
      const imdb = value.match(/^(tt\d+)/);
      if (imdb) return { imdbId: imdb[1], tmdbId: null };
      const numeric = value.match(/(\d+)(?::\d+:\d+)?$/);
      return { imdbId: null, tmdbId: numeric ? numeric[1] : null };
    }
    var normalizeType = (mediaType) => mediaType === "movie" ? "movie" : "series";
    function toInt(value) {
      const n = parseInt(value, 10);
      return Number.isFinite(n) ? n : null;
    }
    function cleanTitle(value) {
      return String(value || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
    }
    function toNuvioStream(stream, label, { template = true } = {}) {
      var _a, _b;
      if (!stream || typeof stream.url !== "string" || !/^https?:\/\//i.test(stream.url)) return null;
      const shown = template ? applyStreamTemplate(stream, label) : stream;
      const quality = formatQuality(claimedQuality(stream)) || stream.quality || "";
      const headers = stream.headers || ((_b = (_a = stream.behaviorHints) == null ? void 0 : _a.proxyHeaders) == null ? void 0 : _b.request);
      const out = {
        name: shown.name,
        title: shown.title,
        url: stream.url,
        quality: typeof quality === "string" ? quality : "",
        provider: String(label).toLowerCase()
      };
      if (headers && Object.keys(headers).length > 0) out.headers = __spreadValues({}, headers);
      return out;
    }
    function numberSetting(name, fallback, min, max) {
      const configured = Number(globalThis.SCRAPER_SETTINGS && globalThis.SCRAPER_SETTINGS[name]);
      return Number.isFinite(configured) && configured >= min ? Math.min(configured, max) : fallback;
    }
    function runWithBudget(_0, _1) {
      return __async(this, arguments, function* (label, work, options = {}) {
        const budgetMs = options.budgetMs || numberSetting("timeoutMs", BUDGET_MS, 200, 5e4);
        const graceMs = options.graceMs != null ? options.graceMs : numberSetting("graceMs", GRACE_MS, 0, 3e4);
        const enough = options.enough || ENOUGH_STREAMS;
        const controller = new AbortController();
        const flax = globalThis.__flax;
        const found = [];
        const seen = /* @__PURE__ */ new Set();
        const timers = [];
        let openGate = () => {
        };
        const gate = new Promise((resolve) => {
          openGate = resolve;
        });
        let reason = "done";
        const wait = (ms, why) => new Promise((resolve) => {
          timers.push(setTimeout(() => {
            reason = why;
            resolve();
          }, ms));
        });
        const add = (raw, opts) => {
          const stream = toNuvioStream(raw, raw && raw.name || label, opts);
          if (!stream || seen.has(stream.url)) return;
          seen.add(stream.url);
          found.push(stream);
          if (found.length === 1) timers.push(setTimeout(() => {
            reason = "grace";
            openGate();
          }, graceMs));
          if (found.length >= enough) {
            reason = "enough";
            openGate();
          }
        };
        if (flax) flax.deadline = Date.now() + budgetMs;
        setResultSink((raw) => add(raw));
        try {
          const finished = Promise.resolve().then(() => work(controller.signal, add)).then(() => {
          }, (error) => {
            console.error(`[${label}] failed:`, error && error.message);
          });
          yield Promise.race([finished, gate, wait(budgetMs, "budget")]);
        } finally {
          setResultSink(null);
          timers.forEach(clearTimeout);
          controller.abort();
          if (flax) {
            flax.deadline = 1;
            flax.stopTimers();
          }
        }
        console.log(`[${label}] ${found.length} stream(s) (${reason})`);
        return found;
      });
    }
    function withDeadline(promise, ms) {
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    }
    function resolveTitle(type, ids) {
      return __async(this, null, function* () {
        let tmdbId = ids.tmdbId;
        let imdbId = ids.imdbId;
        let title = "";
        let originalTitle = "";
        let year = null;
        if (!tmdbId && imdbId) {
          const found = yield tmdb.findByImdbId(imdbId);
          if (found) {
            tmdbId = String(found.id);
            title = found.title;
            originalTitle = found.originalTitle;
            year = found.year;
          }
        }
        if (!tmdbId) return null;
        if (!title) {
          const meta = yield tmdb.getMetaDetails(type, tmdbId, { includeEpisodes: false });
          if (!meta) return null;
          title = meta.name;
          originalTitle = meta.originalTitle;
          year = meta.releaseInfo ? parseInt(meta.releaseInfo, 10) : null;
          imdbId = imdbId || meta.imdb_id || null;
        }
        return title ? { tmdbId, imdbId, title, originalTitle, year } : null;
      });
    }
    function resolveExtraTitles(type, info, pending) {
      return __async(this, null, function* () {
        try {
          const alternatives = yield withDeadline(pending || tmdb.getAlternativeTitles(type, info.tmdbId), ALTERNATIVE_TITLES_MAX_WAIT_MS);
          const known = /* @__PURE__ */ new Set([cleanTitle(info.title), cleanTitle(info.originalTitle)]);
          return (alternatives || []).filter((candidate) => {
            const clean = cleanTitle(candidate);
            if (!clean || known.has(clean)) return false;
            known.add(clean);
            return true;
          });
        } catch (e) {
          return [];
        }
      });
    }
    function createProvider2(label, sources) {
      return function getStreams(rawTmdbId, mediaType, season, episode) {
        const type = normalizeType(mediaType);
        const seasonNum = type === "series" ? toInt(season) : null;
        const episodeNum = type === "series" ? toInt(episode) : null;
        return runWithBudget(label, (signal, add) => __async(null, null, function* () {
          const ids = parseId(rawTmdbId);
          const pendingAlternatives = ids.tmdbId ? tmdb.getAlternativeTitles(type, ids.tmdbId).catch(() => []) : null;
          const info = yield resolveTitle(type, ids);
          if (!info) {
            console.log(`[${label}] could not resolve ${rawTmdbId} on TMDB`);
            return;
          }
          const extraTitles = yield resolveExtraTitles(type, info, pendingAlternatives);
          console.log(`[${label}] "${info.title}" (${info.year}) ${type} S${seasonNum} E${episodeNum}, ${sources.length} sources`);
          yield Promise.all(sources.map((source) => __async(null, null, function* () {
            const own = new AbortController();
            const stop = () => own.abort();
            if (signal) {
              if (signal.aborted) stop();
              else signal.addEventListener("abort", stop);
            }
            try {
              const job = source.run ? source.run({ info, type, season: seasonNum, episode: episodeNum, signal: own.signal }) : source.scrape(info.title, info.originalTitle, info.year, type, seasonNum, episodeNum, {
                signal: own.signal,
                extraTitles,
                tmdbId: info.tmdbId,
                imdbId: info.imdbId
              });
              job.catch(() => {
              });
              const sourceMs = numberSetting("sourceTimeoutMs", SOURCE_MS, 100, 5e4);
              const raw = yield withDeadline(job, sourceMs);
              if (raw === null) console.log(`[${source.label}] gave up after ${sourceMs}ms`);
              for (const stream of raw || []) add(stream, { template: source.template !== false });
            } catch (error) {
              console.warn(`[${source.label}] failed:`, error && error.message);
            } finally {
              own.abort();
            }
          })));
        }));
      };
    }
    module2.exports = { createProvider: createProvider2, runWithBudget, toNuvioStream, parseId, BUDGET_MS, GRACE_MS, ENOUGH_STREAMS };
  }
});

// build/shims/crypto.js
var require_crypto = __commonJS({
  "build/shims/crypto.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var CryptoJS = require("crypto-js");
    var { Buffer: Buffer3 } = require_buffer();
    var HASHERS = {
      md5: CryptoJS.MD5,
      sha1: CryptoJS.SHA1,
      sha256: CryptoJS.SHA256,
      sha512: CryptoJS.SHA512
    };
    var HASHER_ALGOS = {
      sha1: CryptoJS.algo.SHA1,
      sha256: CryptoJS.algo.SHA256,
      sha512: CryptoJS.algo.SHA512
    };
    function toWordArray(buf) {
      const b = Buffer3.isBuffer(buf) ? buf : Buffer3.from(buf);
      const words = [];
      for (let i = 0; i < b.length; i += 1) words[i >>> 2] |= b[i] << 24 - i % 4 * 8;
      return CryptoJS.lib.WordArray.create(words, b.length);
    }
    function fromWordArray(wa) {
      const out = Buffer3.alloc(wa.sigBytes);
      for (let i = 0; i < wa.sigBytes; i += 1) out[i] = wa.words[i >>> 2] >>> 24 - i % 4 * 8 & 255;
      return out;
    }
    function toBuffer(data, enc) {
      if (typeof data === "string") return Buffer3.from(data, enc);
      return Buffer3.isBuffer(data) ? data : Buffer3.from(data);
    }
    function createHash(algorithm) {
      const name = String(algorithm).toLowerCase().replace("-", "");
      const hasher = HASHERS[name];
      if (!hasher) throw new Error(`Digest method not supported: ${algorithm}`);
      let text = "";
      let chunks = null;
      return {
        update(data, enc) {
          if (typeof data === "string" && (!enc || enc === "utf8") && !chunks) {
            text += data;
          } else {
            if (!chunks) chunks = text ? [Buffer3.from(text, "utf8")] : [];
            chunks.push(toBuffer(data, enc));
          }
          return this;
        },
        digest(encoding) {
          const wa = chunks ? hasher(toWordArray(Buffer3.concat(chunks))) : hasher(text);
          if (encoding === "hex") return wa.toString(CryptoJS.enc.Hex);
          if (encoding === "base64") return wa.toString(CryptoJS.enc.Base64);
          const out = fromWordArray(wa);
          return encoding ? out.toString(encoding) : out;
        }
      };
    }
    function stripPkcs7(buf) {
      const pad = buf[buf.length - 1];
      if (!buf.length || pad < 1 || pad > 16 || pad > buf.length) throw new Error("bad decrypt");
      for (let i = buf.length - pad; i < buf.length; i += 1) if (buf[i] !== pad) throw new Error("bad decrypt");
      return buf.subarray(0, buf.length - pad);
    }
    function decryptCbc(key, iv, data, autoPadding) {
      if (data.length % 16 !== 0) throw new Error("wrong final block length");
      const out = CryptoJS.AES.decrypt(
        { ciphertext: toWordArray(data) },
        toWordArray(key),
        { iv: toWordArray(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.NoPadding }
      );
      const plain = fromWordArray(out);
      return autoPadding ? stripPkcs7(plain) : plain;
    }
    function decryptGcm(key, iv, data) {
      if (iv.length !== 12) throw new Error("Only 12-byte AES-GCM IVs are supported");
      const blocks = Math.ceil(data.length / 16);
      const counters = Buffer3.alloc(blocks * 16);
      for (let i = 0; i < blocks; i += 1) {
        iv.copy(counters, i * 16);
        counters.writeUInt32BE(i + 2, i * 16 + 12);
      }
      const stream = fromWordArray(CryptoJS.AES.encrypt(
        toWordArray(counters),
        toWordArray(key),
        { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding }
      ).ciphertext);
      const out = Buffer3.alloc(data.length);
      for (let i = 0; i < data.length; i += 1) out[i] = data[i] ^ stream[i];
      return out;
    }
    function createDecipheriv(algorithm, key, iv) {
      const match = /^aes-(128|192|256)-(cbc|gcm)$/i.exec(String(algorithm));
      if (!match) throw new Error(`Unsupported cipher: ${algorithm}`);
      const mode = match[2].toLowerCase();
      const keyBuf = toBuffer(key);
      const ivBuf = toBuffer(iv);
      if (keyBuf.length * 8 !== Number(match[1])) throw new Error("Invalid key length");
      const chunks = [];
      let autoPadding = true;
      return {
        setAutoPadding(value) {
          autoPadding = value !== false;
          return this;
        },
        setAuthTag() {
          return this;
        },
        setAAD() {
          return this;
        },
        // Everything is decrypted in final(): block ciphers need the whole input to know
        // where the padding is, and these payloads are small.
        update(data, inEnc, outEnc) {
          chunks.push(toBuffer(data, inEnc));
          return outEnc ? "" : Buffer3.alloc(0);
        },
        final(outEnc) {
          const input = Buffer3.concat(chunks);
          const out = mode === "gcm" ? decryptGcm(keyBuf, ivBuf, input) : decryptCbc(keyBuf, ivBuf, input, autoPadding);
          return outEnc ? out.toString(outEnc) : out;
        }
      };
    }
    function pbkdf2Sync(password, salt, iterations, keylen, digest = "sha1") {
      const Hasher = HASHER_ALGOS[String(digest).toLowerCase().replace("-", "")];
      if (!Hasher) throw new Error(`Invalid digest: ${digest}`);
      const wa = CryptoJS.PBKDF2(toWordArray(toBuffer(password)), toWordArray(toBuffer(salt)), {
        keySize: Math.ceil(keylen / 4),
        iterations,
        hasher: Hasher
      });
      return fromWordArray(wa).subarray(0, keylen);
    }
    function randomBytes(size) {
      const out = Buffer3.alloc(size);
      for (let i = 0; i < size; i += 1) out[i] = Math.floor(Math.random() * 256);
      return out;
    }
    function randomUUID() {
      const b = randomBytes(16);
      b[6] = b[6] & 15 | 64;
      b[8] = b[8] & 63 | 128;
      const h = b.toString("hex");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    }
    module2.exports = { createHash, createDecipheriv, pbkdf2Sync, randomBytes, randomUUID };
  }
});

// src/concurrency.js
var require_concurrency = __commonJS({
  "src/concurrency.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    function firstResultInOrder(items, concurrency, worker) {
      const pending = items.map(() => {
        let settle;
        const promise = new Promise((resolve) => {
          settle = resolve;
        });
        return { promise, settle };
      });
      let cursor = 0;
      let stopped = false;
      function runNext() {
        return __async(this, null, function* () {
          while (!stopped) {
            const index = cursor++;
            if (index >= items.length) return;
            let outcome = null;
            try {
              outcome = yield worker(items[index], index);
            } catch (e) {
              outcome = null;
            }
            pending[index].settle(outcome);
          }
        });
      }
      const runners = items.length === 0 ? 0 : Math.max(1, Math.min(concurrency, items.length));
      Array.from({ length: runners }, () => runNext());
      return (() => __async(null, null, function* () {
        for (const entry of pending) {
          const outcome = yield entry.promise;
          if (outcome) {
            stopped = true;
            return outcome;
          }
        }
        return null;
      }))();
    }
    module2.exports = { firstResultInOrder };
  }
});

// src/unpacker.js
var require_unpacker = __commonJS({
  "src/unpacker.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var cheerio = require("cheerio");
    var crypto = require_crypto();
    var { decodeHtmlEntities, fetchTextWithTimeout, normalizeUrl } = require_http();
    var { firstResultInOrder } = require_concurrency();
    function yieldEventLoop() {
      if (typeof setImmediate !== "undefined") {
        return new Promise((resolve) => setImmediate(resolve));
      }
      return new Promise((resolve) => setTimeout(resolve, 0));
    }
    function decryptAesCbc(key, iv, ciphertext, autoPadding = true) {
      return __async(this, null, function* () {
        var _a, _b, _c, _d;
        try {
          if (typeof crypto !== "undefined" && typeof crypto.createDecipheriv === "function") {
            const algorithm = `aes-${key.length * 8}-cbc`;
            const decipher = crypto.createDecipheriv(algorithm, key, iv);
            if (!autoPadding) {
              decipher.setAutoPadding(false);
              return stripPkcs7Padding(decipher.update(ciphertext, void 0, "utf8") + decipher.final("utf8"));
            }
            return decipher.update(ciphertext, void 0, "utf8") + decipher.final("utf8");
          }
        } catch (e) {
          if (!((_a = e.message) == null ? void 0 : _a.includes("not implemented")) && !((_b = e.message) == null ? void 0 : _b.includes("unenv"))) {
            throw e;
          }
        }
        const subtle = typeof globalThis !== "undefined" && ((_c = globalThis.crypto) == null ? void 0 : _c.subtle) || typeof crypto !== "undefined" && ((_d = crypto.webcrypto) == null ? void 0 : _d.subtle);
        if (subtle) {
          const importedKey = yield subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["decrypt"]);
          const decryptedBuf = yield subtle.decrypt({ name: "AES-CBC", iv }, importedKey, ciphertext);
          return new TextDecoder().decode(decryptedBuf);
        }
        throw new Error("No AES-CBC decryptor available in runtime");
      });
    }
    var PLAYER_FETCH_TIMEOUT_MS = 5e3;
    var PELISPLUS_FETCH_TIMEOUT_MS = 4500;
    var MAX_RESOLVE_DEPTH = 5;
    var DOOD_DIRECT_TIMEOUT_MS = 1800;
    var FILEMOON_API_TIMEOUT_MS = 3500;
    var EMBED_RESOLVE_CONCURRENCY = 3;
    var MAX_POW_DIFFICULTY = 6;
    var MAX_POW_MS = 3e3;
    var MAX_ALTCHA_KEY_PREFIX_HEX_LENGTH = 2;
    var MAX_ALTCHA_POW_MS = 4e3;
    var MAX_EMBED69_ATTEMPTS = 5;
    var MAX_VOE_PAYLOADS = 6;
    function unpack(p, a, c, k, e, d) {
      const e_func = function(c2) {
        return (c2 < a ? "" : e_func(Math.floor(c2 / a))) + ((c2 = c2 % a) > 35 ? String.fromCharCode(c2 + 29) : c2.toString(36));
      };
      c = Math.min(Number(c) || 0, k.length);
      while (c--) {
        if (k[c]) {
          p = p.replace(new RegExp("\\b" + e_func(c) + "\\b", "g"), k[c]);
        }
      }
      return p;
    }
    function* iterUnpackedScripts(html) {
      const packerRegex = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*d\s*\)[\s\S]*?\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(['"]\|['"]\)/gi;
      let match;
      while ((match = packerRegex.exec(html || "")) !== null) {
        try {
          const p = match[2].trim();
          const a = parseInt(match[3]);
          const c = parseInt(match[4]);
          const k = match[6].trim().split("|");
          yield unpack(p, a, c, k, {}, {});
        } catch (err) {
          console.error("Unpacker: Failed to decode script block:", err.message);
        }
      }
    }
    var NON_STREAM_MARKERS = [
      "google-analytics",
      "analytics.js",
      "tagmanager",
      "test-videos.co.uk",
      "big_buck_bunny"
    ];
    var AD_SEGMENT_PATTERN = /(?:^|[/.])(?:ads?|advert(?:s|ising)?|adserver|doubleclick)(?:[/.]|$)/;
    function cleanEscapedStreamUrl(link) {
      return String(link || "").replace(/\\+u0026/gi, "&").replace(/\\+u003[dD]/g, "=").replace(/\\+u002[fF]/g, "/").replace(/\\+u003[fF]/g, "?").replace(/\\+$/, "");
    }
    function isPlausibleStreamUrl(link) {
      const lower = String(link || "").toLowerCase();
      if (NON_STREAM_MARKERS.some((marker) => lower.includes(marker))) return false;
      if (isDefunctHost(lower)) return false;
      try {
        const parsed = new URL(lower);
        return !AD_SEGMENT_PATTERN.test(`${parsed.hostname}${parsed.pathname}`);
      } catch (e) {
        return !AD_SEGMENT_PATTERN.test(lower);
      }
    }
    function extractDirectStream(html, baseUrl) {
      if (!html) return null;
      const normalizedHtml = decodeHtmlEntities(html).replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\\//g, "/");
      const directRegex = /(https?:[^\s'"`<>}]+?\.(?:m3u8|mp4|mkv)[^\s'"`<>}]*)/gi;
      const protocolRelativeRegex = /(\/\/[^\s'"`<>}]+?\.(?:m3u8|mp4|mkv)[^\s'"`<>}]*)/gi;
      const relativeRegex = /((?:\/|\.\/|\.\.\/)[^\s'"`<>}]+?\.(?:m3u8|mp4|mkv)[^\s'"`<>}]*)/gi;
      for (const unpacked of iterUnpackedScripts(normalizedHtml)) {
        const hls3Match = unpacked.match(/["']hls3["']\s*:\s*["']([^"']+\.txt[^"']*)["']/);
        if (hls3Match) {
          const normalizedHls3 = normalizeUrl(cleanEscapedStreamUrl(hls3Match[1]), baseUrl);
          if (normalizedHls3 && isPlausibleStreamUrl(normalizedHls3)) {
            return normalizedHls3;
          }
        }
        const hlsPrimaryMatch = unpacked.match(/["'](?:1h)["']\s*:\s*["']([^"'+\s\\]+\.m3u8[^"'\s\\]*)["']/);
        if (hlsPrimaryMatch) {
          const normalizedPrimary = normalizeUrl(cleanEscapedStreamUrl(hlsPrimaryMatch[1]), baseUrl);
          if (normalizedPrimary && isPlausibleStreamUrl(normalizedPrimary)) {
            return normalizedPrimary;
          }
        }
        const hls4Match = unpacked.match(/["'](?:hls4)["']\s*:\s*["']([^"'+\s\\]+\.m3u8[^"'\s\\]*)["']/);
        if (hls4Match) {
          const normalizedHls4 = normalizeUrl(cleanEscapedStreamUrl(hls4Match[1]), baseUrl);
          if (normalizedHls4 && isPlausibleStreamUrl(normalizedHls4)) {
            return normalizedHls4;
          }
        }
        const hls2Match = unpacked.match(/["']hls2["']\s*:\s*["']([^"']+\.m3u8[^"']*)["']/);
        if (hls2Match) {
          const normalizedHls2 = normalizeUrl(cleanEscapedStreamUrl(hls2Match[1]), baseUrl);
          if (normalizedHls2 && isPlausibleStreamUrl(normalizedHls2)) {
            return normalizedHls2;
          }
        }
        const streamMatches = unpacked.match(directRegex) || [];
        const validStreams = streamMatches.map(cleanEscapedStreamUrl).map((link) => normalizeUrl(link, baseUrl)).filter(Boolean).filter(isPlausibleStreamUrl);
        if (validStreams.length > 0) {
          return [...new Set(validStreams)][0];
        }
      }
      const directMatches = normalizedHtml.match(directRegex) || [];
      const protocolRelativeMatches = normalizedHtml.match(protocolRelativeRegex) || [];
      const relativeMatches = normalizedHtml.match(relativeRegex) || [];
      const configuredMatches = [];
      const configPatterns = [
        /(?:file|source|src|url)\s*[:=]\s*['"]([^'"]+\.(?:m3u8|mp4|mkv)[^'"]*)['"]/gi,
        /["'](?:file|source|src|url)["']\s*:\s*["']([^"']+\.(?:m3u8|mp4|mkv)[^"']*)["']/gi,
        /playerjs\.file\s*=\s*['"]([^'"]+)['"]/gi
      ];
      for (const pattern of configPatterns) {
        let configMatch;
        while ((configMatch = pattern.exec(normalizedHtml)) !== null) {
          configuredMatches.push(configMatch[1]);
        }
      }
      const base64Regex = /['"]([A-Za-z0-9+/=]{40,})['"]/g;
      let encodedMatch;
      while ((encodedMatch = base64Regex.exec(normalizedHtml)) !== null) {
        try {
          const decoded = import_buffer.Buffer.from(encodedMatch[1], "base64").toString("utf8").replace(/\\\//g, "/");
          if (!decoded.includes(".m3u8") && !decoded.includes(".mp4") && !decoded.includes(".mkv")) continue;
          configuredMatches.push(...decoded.match(directRegex) || []);
          configuredMatches.push(...decoded.match(protocolRelativeRegex) || []);
          configuredMatches.push(...decoded.match(relativeRegex) || []);
        } catch (e) {
        }
      }
      const validDirect = [
        ...directMatches,
        ...protocolRelativeMatches,
        ...relativeMatches,
        ...configuredMatches
      ].map(cleanEscapedStreamUrl).map((link) => normalizeUrl(link, baseUrl)).filter(Boolean).filter(isPlausibleStreamUrl);
      if (validDirect.length > 0) {
        return [...new Set(validDirect)][0];
      }
      return null;
    }
    function isHttpUrl(value) {
      return /^https?:\/\//i.test(value || "");
    }
    function getHostname(value) {
      try {
        return new URL(value).hostname.toLowerCase();
      } catch (e) {
        return "";
      }
    }
    function isDoodHost(value) {
      const host = getHostname(value);
      return /(^|\.)dood\.(?:li|to|stream|watch|so|pm|ws|re|yt|video)$/i.test(host) || /(^|\.)(?:d0{2,4}d|d0o0d|dooood|all3do|doply|vide0)\.(?:com|net|to)$/i.test(host) || /(^|\.)(?:doodstream|ds2play|ds2video)\.(?:com|co|net)$/i.test(host) || /(^|\.)playmogo\.com$/i.test(host);
    }
    function isFilemoonHost(value) {
      return /(^|\.)filemoon\.(?:sx|to|in|nl|wt|eu|art)$/i.test(getHostname(value)) || /(^|\.)bysejikuar\.com$/i.test(getHostname(value)) || /(^|\.)q8y5z\.com$/i.test(getHostname(value));
    }
    function isVoeHost(value) {
      const host = getHostname(value);
      return /(^|\.)voe(?:-?un-?bl?o?ck)?\.[a-z]{2,}$/i.test(host) || host.includes("pamelachangemission.com");
    }
    function isNetuFamilyHost(value) {
      const host = getHostname(value);
      return /(^|\.)(?:waaw\d?|netu|netuplayer|hqq\d?)\.(?:to|tv|ac|watch|com|net)$/i.test(host) || /(^|\.)novelas360\.cyou$/i.test(host);
    }
    var DEFUNCT_HOST_PATTERN = /^(?:www\.)?(?:fembed\.com|gounlimited\.to|.*creativeatelier\.[a-z]+|.*innovationlab\.[a-z]+)$/i;
    function isDefunctHost(value) {
      return DEFUNCT_HOST_PATTERN.test(getHostname(value));
    }
    function isNuploadHost(value) {
      const host = getHostname(value);
      return /(^|\.)n(?:u)?upload\.(?:top|me)$/i.test(host);
    }
    function isXupalaceHost(value) {
      return /(^|\.)xupalace\.org$/i.test(getHostname(value));
    }
    function isStreamtapeHost(value) {
      return /(^|\.)(?:streamtape|streamadblockplus|stape|tapewithadblock|streamta)\.(?:com|net|to|xyz|cc|site)$/i.test(getHostname(value));
    }
    function extractStreamtapeStream(html, baseUrl) {
      if (!html) return null;
      const assignment = html.match(
        /getElementById\(\s*['"]robotlink['"]\s*\)\s*\.innerHTML\s*=\s*['"]([^'"]*)['"]\s*\+\s*\(\s*['"]([^'"]*)['"]\s*\)\s*\.substring\(\s*(\d+)\s*\)/i
      );
      if (!assignment) return null;
      const [, head, tail, offset] = assignment;
      const combined = `${head}${tail.substring(Number(offset))}`;
      if (!combined.includes("get_video")) return null;
      const absolute = combined.startsWith("//") ? `https:${combined}` : normalizeUrl(combined, baseUrl);
      return absolute && isHttpUrl(absolute) ? absolute : null;
    }
    var VIDGUARD_HOST_PATTERN = /(^|\.)(?:vidguard\.to|vid-guard\.com|listeamed\.net|bembed\.net|v6embed\.xyz|vgembed\.com|vgfplay\.com|embedv\.net|fslinks\.org|818ing\.com|moviesm4u\.com)$/i;
    function isVidguardHost(value) {
      return VIDGUARD_HOST_PATTERN.test(getHostname(value));
    }
    function isMediafireHost(value) {
      return /(^|\.)mediafire\.com$/i.test(getHostname(value));
    }
    var PELISPLUS_HOST_PATTERN = /(^|\.)(?:pelisplus[a-z0-9-]*\.[a-z0-9.-]+|4meplayer\.pro|upns\.pro|strp2p\.com|rpmstream\.live)$/i;
    function isPelisplusHost(value) {
      if (!PELISPLUS_HOST_PATTERN.test(getHostname(value))) return false;
      try {
        return new URL(value).hash.length > 1;
      } catch (e) {
        return false;
      }
    }
    function extractAssignedRedirect(html, baseUrl) {
      const linkMatch = html.match(/\b(?:var|let|const)\s+redirect_link\s*=\s*['"]([^'"]+)['"]/i);
      if (!linkMatch) return null;
      const fallbackMatch = html.match(/redirect\(\s*['"]([^'"]+)['"]\s*\)/);
      return normalizeUrl(`${linkMatch[1]}${(fallbackMatch == null ? void 0 : fallbackMatch[1]) || "fp=-7"}`, baseUrl);
    }
    var EMBED_PATH_HOST_PATTERNS = [
      /(^|\.)(?:ahvsh|streamhide|guccihide|movhide)\.(?:com|to|net|pro)$/i,
      /(^|\.)(?:luluvdo|lulustream|lulu)\.(?:com|st|to|net)$/i,
      /(^|\.)vudeo\.(?:io|net|co)$/i,
      VIDGUARD_HOST_PATTERN
    ];
    function isEmbedPathHost(value) {
      const host = getHostname(value);
      return EMBED_PATH_HOST_PATTERNS.some((pattern) => pattern.test(host));
    }
    function toEmbedPathUrl(url) {
      try {
        const parsed = new URL(url);
        const match = parsed.pathname.match(/^\/(?:v|f|d|file|download|embed)\/([^/?#]+)/i);
        if (!match) return url;
        parsed.pathname = `/e/${match[1]}`;
        return parsed.toString();
      } catch (e) {
        return url;
      }
    }
    var FILE_LOCKER_SERVERS = [
      "1fichier",
      "fichier",
      "mega",
      "uptobox",
      "drive",
      "gofile",
      "wetransfer",
      "terabox",
      "pixeldrain",
      "zippyshare"
    ];
    function isFileLockerServer(server) {
      const name = (server || "").toLowerCase().trim();
      if (!name) return false;
      return FILE_LOCKER_SERVERS.some((locker) => name.includes(locker));
    }
    function scoreXupalaceServer(server) {
      const s = (server || "").toLowerCase();
      if (s.includes("streamwish") || s.includes("hlswish") || s.includes("vidhide")) return 0;
      if (s.includes("vidguard") || s.includes("listeamed")) return 4;
      if (s.includes("waaw") || s.includes("netu") || s.includes("hqq")) return 5;
      if (s.includes("lulu") || s.includes("vudeo") || s.includes("ahvsh") || s.includes("streamhide")) return 5;
      if (s.includes("filemoon") || s.includes("voe") || s.includes("dood") || s.includes("playmogo")) return 6;
      return 3;
    }
    function extractXupalaceServers(html, baseUrl) {
      const $ = cheerio.load(html || "");
      const results = [];
      const seen = /* @__PURE__ */ new Set();
      $('[onclick*="go_to_playerVast"]').each((_, el) => {
        const onclick = $(el).attr("onclick") || "";
        const match = onclick.match(/go_to_playerVast\(\s*['"]([^'"]+)['"]/);
        if (!match) return;
        const url = normalizeUrl(decodeHtmlEntities(match[1]), baseUrl);
        if (!url || seen.has(url)) return;
        seen.add(url);
        const imgName = ($(el).find("img").attr("src") || "").split("/").pop().replace(/\.[a-z0-9]+$/i, "").toLowerCase();
        const label = ($(el).find("span").first().text() || imgName || "").trim().toLowerCase();
        results.push({ url, server: label });
      });
      return results;
    }
    function resolveXupalaceServers(html, baseUrl, userAgent, options) {
      return __async(this, null, function* () {
        const { depth, visited, signal } = options;
        const servers = extractXupalaceServers(html, baseUrl).filter((entry) => !isFileLockerServer(entry.server)).sort((a, b) => scoreXupalaceServer(a.server) - scoreXupalaceServer(b.server));
        return firstResultInOrder(servers, EMBED_RESOLVE_CONCURRENCY, (entry) => __async(null, null, function* () {
          try {
            return yield resolvePlayerStream(entry.url, userAgent, baseUrl, { depth: depth + 1, visited, signal });
          } catch (e) {
            console.warn(`Unpacker: Xupalace server ${entry.server || entry.url} failed: ${e.message}`);
            return null;
          }
        }));
      });
    }
    function normalizeNetuEmbedUrl(url, referer) {
      try {
        const parsed = new URL(url);
        const match = parsed.pathname.match(/^\/f\/([^/?#]+)/i);
        if (!match) return url;
        const embedUrl = new URL(`/e/${match[1]}`, parsed.origin);
        embedUrl.searchParams.set("http_referer", referer || "https://tioplus.app/");
        return embedUrl.toString();
      } catch (e) {
        return url;
      }
    }
    var WISH_FRONT_DOOR_HOSTS = { "hglink.to": "vibuxer.com" };
    function normalizeWishFrontDoorUrl(url) {
      const host = getHostname(url).replace(/^www\./, "");
      const mirror = WISH_FRONT_DOOR_HOSTS[host];
      if (!mirror) return url;
      try {
        const parsed = new URL(url);
        parsed.hostname = mirror;
        return parsed.toString();
      } catch (e) {
        return url;
      }
    }
    function normalizeEmbedUrl(url, referer) {
      if (isNetuFamilyHost(url)) return normalizeNetuEmbedUrl(url, referer);
      if (isEmbedPathHost(url)) return toEmbedPathUrl(url);
      const wishMirrorUrl = normalizeWishFrontDoorUrl(url);
      if (wishMirrorUrl !== url) return wishMirrorUrl;
      return url;
    }
    function extractNetuDirectStream(html, baseUrl) {
      const directUrl = extractDirectStream(html, baseUrl);
      if (!directUrl) return null;
      const lower = directUrl.toLowerCase();
      if (lower.startsWith("data:") || lower.includes("/hls-vod-s03/flv/api/files/videos/2018/08/01/")) {
        return null;
      }
      return directUrl;
    }
    function rot13(value) {
      return String(value || "").replace(/[a-zA-Z]/g, (char) => {
        const base = char <= "Z" ? 65 : 97;
        return String.fromCharCode((char.charCodeAt(0) - base + 13) % 26 + base);
      });
    }
    function decodeVoePayload(encoded, options = {}) {
      try {
        let value = rot13(encoded);
        for (const marker of ["@$", "^^", "~@", "%?", "*~", "!!", "#&"]) {
          value = value.split(marker).join("_");
        }
        value = value.split("_").join("");
        const firstDecoded = import_buffer.Buffer.from(value, "base64").toString("binary");
        let shifted = "";
        for (let index = 0; index < firstDecoded.length; index += 1) {
          shifted += String.fromCharCode(firstDecoded.charCodeAt(index) - 3);
        }
        const reversed = shifted.split("").reverse().join("");
        const json = import_buffer.Buffer.from(reversed, "base64").toString("utf8");
        return JSON.parse(json);
      } catch (error) {
        if (!options.quiet) {
          console.warn(`Unpacker: VOE payload decode failed: ${error.message}`);
        }
        return null;
      }
    }
    function collectVoeEncodedPayloads(html) {
      const payloads = [];
      let match;
      const scriptRegex = /<script[^>]+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
      while (payloads.length < MAX_VOE_PAYLOADS && (match = scriptRegex.exec(html)) !== null) {
        try {
          const parsed = JSON.parse(match[1].trim());
          const encoded = Array.isArray(parsed) ? parsed.find((item) => typeof item === "string" && item.length > 0) : null;
          if (encoded) payloads.push(encoded);
        } catch (e) {
        }
      }
      const varRegex = /(?:var|let|const)\s+[A-Za-z_$][\w$]*\s*=\s*["']([A-Za-z0-9+/=_@$^~%*!#&-]{120,})["']/g;
      while (payloads.length < MAX_VOE_PAYLOADS && (match = varRegex.exec(html)) !== null) {
        payloads.push(match[1]);
      }
      return payloads;
    }
    function normalizeVoeCandidate(value) {
      if (typeof value !== "string" || !value) return null;
      if (/^https?:\/\//i.test(value)) return value;
      try {
        const decoded = import_buffer.Buffer.from(value, "base64").toString("utf8");
        if (/^https?:\/\//i.test(decoded)) return decoded;
      } catch (e) {
      }
      return null;
    }
    function extractAltchaGate(html) {
      if (!html || !html.includes("altcha-widget")) return null;
      const tokenMatch = html.match(/name=["']_token["']\s+value=["']([^"']+)["']/);
      const challengeMatch = html.match(/<altcha-widget[^>]+challenge=["']([^"']+)["']/);
      if (!tokenMatch || !challengeMatch) return null;
      return { csrfToken: tokenMatch[1], challengeUrl: challengeMatch[1] };
    }
    function solveAltchaChallenge(parameters) {
      return __async(this, null, function* () {
        const { nonce, salt, cost, keyLength = 32, keyPrefix, algorithm } = parameters || {};
        if (!nonce || !salt || !cost || !keyPrefix) return null;
        if (keyPrefix.length > MAX_ALTCHA_KEY_PREFIX_HEX_LENGTH) {
          console.warn(`Unpacker: Refusing Altcha challenge with ${keyPrefix.length}-hex-char prefix (max ${MAX_ALTCHA_KEY_PREFIX_HEX_LENGTH}).`);
          return null;
        }
        const digest = algorithm === "PBKDF2/SHA-512" ? "sha512" : algorithm === "PBKDF2/SHA-384" ? "sha384" : "sha256";
        const nonceBuf = import_buffer.Buffer.from(nonce, "hex");
        const saltBuf = import_buffer.Buffer.from(salt, "hex");
        const keyPrefixBuf = import_buffer.Buffer.from(keyPrefix, "hex");
        const password = import_buffer.Buffer.alloc(nonceBuf.length + 4);
        nonceBuf.copy(password, 0);
        const deadline = Date.now() + MAX_ALTCHA_POW_MS;
        const start = Date.now();
        for (let counter = 0; ; counter += 1) {
          if (Date.now() > deadline) {
            console.warn(`Unpacker: Altcha proof-of-work exceeded ${MAX_ALTCHA_POW_MS}ms after ${counter} guesses; giving up.`);
            return null;
          }
          password.writeUInt32BE(counter >>> 0, nonceBuf.length);
          const derived = crypto.pbkdf2Sync(password, saltBuf, cost, keyLength, digest);
          if (derived.subarray(0, keyPrefixBuf.length).equals(keyPrefixBuf)) {
            return { counter, derivedKey: derived.toString("hex"), time: Date.now() - start };
          }
          if ((counter & 15) === 15) {
            yield yieldEventLoop();
          }
        }
      });
    }
    function mergeSetCookies(existingCookieHeader, res) {
      const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
      if (setCookies.length === 0) return existingCookieHeader;
      const jar = /* @__PURE__ */ new Map();
      for (const pair of (existingCookieHeader || "").split(";")) {
        const [name, ...rest] = pair.trim().split("=");
        if (name) jar.set(name, rest.join("="));
      }
      for (const setCookie of setCookies) {
        const [name, ...rest] = setCookie.split(";")[0].trim().split("=");
        if (name) jar.set(name, rest.join("="));
      }
      return Array.from(jar.entries()).map(([name, value]) => `${name}=${value}`).join("; ");
    }
    function resolveAltchaGate(url, gateRes, gate, userAgent, referer, signal) {
      return __async(this, null, function* () {
        let cookies = mergeSetCookies("", gateRes);
        const challengeRes = yield fetchTextWithTimeout(gate.challengeUrl, {
          headers: { "User-Agent": userAgent, "Cookie": cookies, "Referer": url },
          signal
        }, PLAYER_FETCH_TIMEOUT_MS);
        cookies = mergeSetCookies(cookies, challengeRes.res);
        if (!challengeRes.res.ok) return null;
        let challenge;
        try {
          challenge = JSON.parse(challengeRes.text);
        } catch (e) {
          return null;
        }
        const solution = yield solveAltchaChallenge(challenge.parameters);
        if (!solution) return null;
        const payload = import_buffer.Buffer.from(JSON.stringify({
          challenge: { parameters: challenge.parameters, signature: challenge.signature },
          solution
        })).toString("base64");
        const body = new URLSearchParams({ _token: gate.csrfToken, access: "0", altcha: payload });
        const solvedRes = yield fetchTextWithTimeout(url, {
          method: "POST",
          headers: {
            "User-Agent": userAgent,
            "Cookie": cookies,
            "Content-Type": "application/x-www-form-urlencoded",
            "Referer": url
          },
          body: body.toString(),
          signal
        }, PLAYER_FETCH_TIMEOUT_MS);
        if (!solvedRes.res.ok) return null;
        return solvedRes;
      });
    }
    function extractVoeDirectStream(html, baseUrl, options = {}) {
      if (!html) return null;
      for (const encoded of collectVoeEncodedPayloads(html)) {
        const data = decodeVoePayload(encoded, options);
        if (!data) continue;
        const fallback = Array.isArray(data.fallback) ? data.fallback.map((item) => item == null ? void 0 : item.file) : [];
        const candidates = [
          data.source,
          data.file,
          data.hls,
          ...fallback,
          data.direct_access_allowed ? data.direct_access_url : null
        ].map(normalizeVoeCandidate).filter(Boolean);
        const direct = candidates.find((candidate) => /\.(?:m3u8|mp4|mkv)(?:$|[?#])/i.test(candidate));
        if (direct) return normalizeUrl(direct, baseUrl);
      }
      return null;
    }
    function decodeVidguardSignature(streamUrl) {
      try {
        const parsed = new URL(streamUrl);
        const sig = parsed.searchParams.get("sig");
        if (!sig || sig.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(sig)) return streamUrl;
        let deobfuscated = "";
        for (let index = 0; index < sig.length; index += 2) {
          deobfuscated += String.fromCharCode(parseInt(sig.slice(index, index + 2), 16) ^ 2);
        }
        const bytes = import_buffer.Buffer.from(deobfuscated, "base64");
        if (bytes.length <= 10) return streamUrl;
        const characters = Array.from(bytes.subarray(0, bytes.length - 5)).reverse().map((byte) => String.fromCharCode(byte));
        for (let index = 0; index + 1 < characters.length; index += 2) {
          const swap = characters[index];
          characters[index] = characters[index + 1];
          characters[index + 1] = swap;
        }
        parsed.searchParams.set("sig", characters.join("").slice(0, -5));
        return parsed.toString();
      } catch (error) {
        console.warn(`Unpacker: VidGuard signature decode failed: ${error.message}`);
        return streamUrl;
      }
    }
    function extractVidguardStream(html, baseUrl) {
      for (const source of [html, ...iterUnpackedScripts(html)]) {
        if (!source) continue;
        const normalized = source.replace(/\\\//g, "/");
        const configMatch = normalized.match(/["'](?:stream|hls|file)["']\s*:\s*["']([^"']+)["']/i) || normalized.match(/(https?:\/\/[^\s'"`<>]+[?&]sig=[^\s'"`<>]+)/i);
        const candidate = normalizeUrl(configMatch == null ? void 0 : configMatch[1], baseUrl);
        if (candidate) return decodeVidguardSignature(candidate);
      }
      return null;
    }
    function extractMediafireDirectUrl(html, baseUrl) {
      if (!html) return null;
      const $ = cheerio.load(html);
      const button = $("#downloadButton").first();
      const href = normalizeUrl(button.attr("href"), baseUrl);
      if (href && !/(^|\.)mediafire\.com\/file\//i.test(href) && isHttpUrl(href)) {
        return href;
      }
      const scrambled = button.attr("data-scrambled-url");
      if (scrambled) {
        try {
          const decoded = import_buffer.Buffer.from(scrambled, "base64").toString("utf8");
          if (isHttpUrl(decoded)) return decoded;
        } catch (e) {
        }
      }
      const match = html.match(/https?:\/\/download[^"'`\s<>\\]+\.mediafire\.com\/[^"'`\s<>\\]+/i);
      return match ? normalizeUrl(match[0], baseUrl) : null;
    }
    function extractNuploadDirectStream(html, baseUrl) {
      if (!html) return null;
      try {
        const fileVarMatch = html.match(/file\s*:\s*([A-Za-z_$][\w$]*)\s*\+/);
        const fileVarName = fileVarMatch == null ? void 0 : fileVarMatch[1];
        const loopRegex = fileVarName ? new RegExp(`var\\s+${fileVarName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*"";\\s*([A-Za-z_$][\\w$]*)\\.forEach[\\s\\S]{0,500}?-\\s*(\\d+)`) : null;
        const loopMatch = loopRegex ? html.match(loopRegex) : null;
        const loopMatches = loopMatch ? [loopMatch] : [];
        if (loopMatches.length === 0) {
          const fallbackRegex = /var\s+([A-Za-z_$][\w$]*)\s*=\s*"";\s*([A-Za-z_$][\w$]*)\.forEach[\s\S]{0,500}?-\s*(\d+)/g;
          let fallbackMatch;
          while ((fallbackMatch = fallbackRegex.exec(html)) !== null) {
            loopMatches.push(fallbackMatch);
          }
        }
        for (const candidateMatch of loopMatches) {
          const arrayName = fileVarName ? candidateMatch[1] : candidateMatch[2];
          const subtractValue = parseInt(fileVarName ? candidateMatch[2] : candidateMatch[3], 10);
          const arrayPattern = new RegExp(`var\\s+${arrayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=\\s*(\\[[\\s\\S]*?\\]);`);
          const arrayMatch = html.match(arrayPattern);
          if (!arrayMatch) continue;
          const encodedParts = JSON.parse(arrayMatch[1]);
          const streamUrl = encodedParts.map((part) => {
            const digits = import_buffer.Buffer.from(part, "base64").toString("utf8").replace(/\D/g, "");
            return String.fromCharCode(parseInt(digits, 10) - subtractValue);
          }).join("");
          if (!/\.(?:m3u8|mp4|mkv)(?:$|[?#])/i.test(streamUrl)) continue;
          const sessionMatch = html.match(/\bsesz\s*=\s*["']([^"']+)["']/);
          const directUrl = normalizeUrl(streamUrl, baseUrl);
          if (!directUrl || !sessionMatch) return directUrl;
          const parsed = new URL(directUrl);
          if (!parsed.searchParams.has("s")) {
            parsed.searchParams.set("s", sessionMatch[1]);
          }
          return parsed.toString();
        }
      } catch (error) {
        console.warn(`Unpacker: Nupload decode failed: ${error.message}`);
      }
      return null;
    }
    function isSupportedEmbedServer(server) {
      return !isFileLockerServer(server);
    }
    function _buildPelisplusKeyAndIV() {
      function m(...args) {
        return String.fromCharCode(...args);
      }
      function p(str, n) {
        return str.charCodeAt(n) || 0;
      }
      const v = "#t";
      const P = "10";
      const O = 110;
      const G = 1;
      let N = "";
      const B = "\u1D5F".charCodeAt(0).toString().split("");
      for (let ye = 0; ye < B.length; ye++) N += m(parseInt(P + B[ye]));
      N += m(p(v, 1));
      N += N.substring(1, 3);
      N += m(O, O - 1, O + 7);
      const oe = "3579".split("");
      N += m(oe[3] + oe[2], oe[1] + oe[2]);
      const val1 = oe[0] * G + G + oe[3];
      N += m(val1, val1);
      const val2 = oe[3] * P + oe[3] * G;
      oe.reverse();
      const val3 = parseInt(oe.join("").substring(0, 2));
      N += m(val2, val3);
      const key = import_buffer.Buffer.from(N, "utf8").slice(0, 16);
      let B2 = "";
      for (let Ie = 1; Ie < 10; Ie++) B2 += m(Ie + 48);
      B2 += m(48, 111, 0, 117, 121, 116, 114);
      const iv = import_buffer.Buffer.from(B2, "utf8").slice(0, 16);
      return { key, iv };
    }
    var { key: PELISPLUS_KEY, iv: PELISPLUS_IV } = _buildPelisplusKeyAndIV();
    function resolvePelisplus(embedUrl, userAgent, referer, signal) {
      return __async(this, null, function* () {
        try {
          const urlObj = new URL(embedUrl);
          const hash = urlObj.hash.replace("#", "");
          const host = urlObj.hostname;
          if (!hash) return null;
          const apiUrl = `https://${host}/api/v1/video?id=${hash}`;
          const { res, text: hexData } = yield fetchTextWithTimeout(apiUrl, {
            headers: { "User-Agent": userAgent, "Referer": referer || embedUrl, "Origin": `https://${host}` },
            signal
          }, PELISPLUS_FETCH_TIMEOUT_MS);
          if (!res.ok) return null;
          const buf = import_buffer.Buffer.from(hexData.trim(), "hex");
          const decrypted = yield decryptAesCbc(PELISPLUS_KEY, PELISPLUS_IV, buf, true);
          const cleaned = decrypted.replace(/[^\x20-\x7E\x0A\x0D]/g, "");
          let data = null;
          try {
            data = JSON.parse(cleaned);
          } catch (e) {
          }
          let src = data && data.source ? data.source : null;
          if (!src) {
            const sourceMatch = cleaned.match(/"source"\s*:\s*"([^"]+)"/);
            if (sourceMatch) src = sourceMatch[1];
          }
          if (src) {
            src = src.split("\\/").join("/");
            if (src.startsWith("ttps://")) src = "h" + src;
            if (!src.startsWith("http")) return null;
            console.log(`Unpacker: Pelisplus resolved ${host} => ${src.substring(0, 80)}...`);
            return src;
          }
          return null;
        } catch (e) {
          console.error("resolvePelisplus error:", e.message);
          return null;
        }
      });
    }
    function stripPkcs7Padding(decrypted) {
      const pad = decrypted.charCodeAt(decrypted.length - 1);
      if (!Number.isInteger(pad) || pad < 1 || pad > 16 || pad > decrypted.length) {
        return decrypted;
      }
      return decrypted.slice(0, -pad);
    }
    function decryptEmbed69(html) {
      return __async(this, null, function* () {
        const powChallengeMatch = html.match(/const POW_CHALLENGE = '([^']+)';/);
        const powDifficultyMatch = html.match(/const POW_DIFFICULTY = (\d+);/);
        const powSaltMatch = html.match(/const POW_SALT = '([^']+)';/);
        const dataLinkMatch = html.match(/let dataLink = (\[.*?\]);/);
        if (!powChallengeMatch || !powDifficultyMatch || !powSaltMatch || !dataLinkMatch) {
          return null;
        }
        const challenge = powChallengeMatch[1];
        const difficulty = parseInt(powDifficultyMatch[1]);
        const salt = powSaltMatch[1];
        let dataLink = [];
        try {
          dataLink = JSON.parse(dataLinkMatch[1]);
        } catch (e) {
          return null;
        }
        if (difficulty > MAX_POW_DIFFICULTY) {
          console.warn(`Unpacker: Refusing embed69 proof-of-work at difficulty ${difficulty} (max ${MAX_POW_DIFFICULTY}).`);
          return null;
        }
        const prefix = "0".repeat(difficulty);
        const powDeadline = Date.now() + MAX_POW_MS;
        let nonce = 0;
        let aesKey = null;
        while (true) {
          const hash = crypto.createHash("sha256").update(challenge + nonce).digest("hex");
          if (hash.startsWith(prefix)) {
            aesKey = crypto.createHash("sha256").update(challenge + nonce + salt).digest();
            break;
          }
          nonce++;
          if ((nonce & 1023) === 0) {
            if (Date.now() > powDeadline) {
              console.warn(`Unpacker: embed69 proof-of-work (difficulty ${difficulty}) exceeded ${MAX_POW_MS}ms after ${nonce} nonces; giving up.`);
              return null;
            }
            yield yieldEventLoop();
          }
        }
        const decryptedLinks = [];
        for (const file of dataLink) {
          if (file.sortedEmbeds) {
            for (const embed of file.sortedEmbeds) {
              if (embed.link && embed.type === "video") {
                try {
                  const raw = import_buffer.Buffer.from(embed.link, "base64");
                  const iv = raw.slice(0, 16);
                  const ciphertext = raw.slice(16);
                  const decrypted = yield decryptAesCbc(aesKey, iv, ciphertext, false);
                  decryptedLinks.push({ server: embed.servername, url: decrypted, kind: "video" });
                } catch (e) {
                }
              }
            }
          }
          if (file.downloadEmbeds) {
            for (const embed of file.downloadEmbeds) {
              if (embed.link) {
                try {
                  const raw = import_buffer.Buffer.from(embed.link, "base64");
                  const iv = raw.slice(0, 16);
                  const ciphertext = raw.slice(16);
                  const decrypted = yield decryptAesCbc(aesKey, iv, ciphertext, false);
                  decryptedLinks.push({ server: embed.servername, url: decrypted, kind: "download" });
                } catch (e) {
                }
              }
            }
          }
        }
        return decryptedLinks;
      });
    }
    function resolveDood(_0, _1, _2, _3) {
      return __async(this, arguments, function* (html, url, userAgent, signal, pageUrl = url) {
        if (!isDoodHost(url) && !isDoodHost(pageUrl)) return null;
        const passMatch = html.match(/(["'])(\/pass_md5\/[^"'<>]+)\1/i) || html.match(/(["'])(https?:\/\/[^"'<>]+\/pass_md5\/[^"'<>]+)\1/i);
        const passUrl = normalizeUrl(passMatch == null ? void 0 : passMatch[2], pageUrl);
        if (!passUrl) return null;
        try {
          const { res, text } = yield fetchTextWithTimeout(passUrl, {
            headers: {
              "User-Agent": userAgent,
              "Referer": pageUrl,
              "X-Requested-With": "XMLHttpRequest"
            },
            signal
          }, DOOD_DIRECT_TIMEOUT_MS);
          if (!res.ok) return null;
          const direct = text.trim().replace(/\\\//g, "/");
          if (/^https?:\/\/.+\.(?:m3u8|mp4|mkv)(?:$|[?#])/i.test(direct)) {
            return direct;
          }
          return null;
        } catch (e) {
          return null;
        }
      });
    }
    function base64UrlDecode(value) {
      const normalized = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
      return import_buffer.Buffer.from(padded, "base64");
    }
    function getFilemoonKeyParts(payload) {
      const keyParts = Array.isArray(payload == null ? void 0 : payload.key_parts) ? payload.key_parts : [];
      const version = String((payload == null ? void 0 : payload.version) || "").trim();
      const versionNumber = Number(version);
      if (Number.isInteger(versionNumber) && versionNumber >= 1 && versionNumber <= 20 && versionNumber <= keyParts.length && 31 - versionNumber <= keyParts.length) {
        return [keyParts[versionNumber - 1], keyParts[30 - versionNumber]].filter(Boolean);
      }
      return keyParts;
    }
    function decryptFilemoonPayload(payload) {
      return __async(this, null, function* () {
        var _a, _b, _c, _d;
        const keyParts = getFilemoonKeyParts(payload).filter((part) => typeof part === "string" && part.length > 0);
        if (!keyParts.length || !(payload == null ? void 0 : payload.iv) || !(payload == null ? void 0 : payload.payload)) return null;
        const key = import_buffer.Buffer.concat(keyParts.map(base64UrlDecode));
        const iv = base64UrlDecode(payload.iv);
        const encrypted = base64UrlDecode(payload.payload);
        const tagLength = 16;
        if (![16, 24, 32].includes(key.length) || encrypted.length <= tagLength) return null;
        try {
          if (typeof crypto !== "undefined" && typeof crypto.createDecipheriv === "function") {
            const ciphertext = encrypted.subarray(0, encrypted.length - tagLength);
            const authTag = encrypted.subarray(encrypted.length - tagLength);
            const decipher = crypto.createDecipheriv(`aes-${key.length * 8}-gcm`, key, iv);
            decipher.setAuthTag(authTag);
            const decrypted = import_buffer.Buffer.concat([decipher.update(ciphertext), decipher.final()]);
            return JSON.parse(decrypted.toString("utf8"));
          }
        } catch (e) {
          if (!((_a = e.message) == null ? void 0 : _a.includes("not implemented")) && !((_b = e.message) == null ? void 0 : _b.includes("unenv"))) {
            throw e;
          }
        }
        const subtle = typeof globalThis !== "undefined" && ((_c = globalThis.crypto) == null ? void 0 : _c.subtle) || typeof crypto !== "undefined" && ((_d = crypto.webcrypto) == null ? void 0 : _d.subtle);
        if (subtle) {
          try {
            const importedKey = yield subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["decrypt"]);
            const decryptedBuf = yield subtle.decrypt({ name: "AES-GCM", iv, tagLength: 128 }, importedKey, encrypted);
            return JSON.parse(new TextDecoder().decode(decryptedBuf));
          } catch (e) {
            return null;
          }
        }
        return null;
      });
    }
    function extractFilemoonCode(url) {
      try {
        const parsed = new URL(url);
        const match = parsed.pathname.match(/\/(?:e|d|file|download)\/([^/?#]+)/i);
        return (match == null ? void 0 : match[1]) || null;
      } catch (e) {
        return null;
      }
    }
    function buildFilemoonApiUrl(url, code, path) {
      return new URL(`/api/videos/${encodeURIComponent(code)}/${path}`, url).toString();
    }
    function buildFilemoonHeaders(url, userAgent, referer) {
      return {
        "User-Agent": userAgent,
        "Referer": url,
        "Origin": new URL(url).origin,
        "Accept": "application/json",
        "X-Embed-Origin": referer ? getHostname(referer) : "",
        "X-Embed-Referer": referer || url,
        "X-Embed-Parent": referer || url
      };
    }
    function buildFilemoonFingerprint() {
      return {
        token: crypto.randomBytes(16).toString("hex"),
        viewer_id: crypto.randomUUID(),
        device_id: crypto.randomUUID(),
        confidence: 0
      };
    }
    function resolveFilemoon(url, userAgent, referer, signal) {
      return __async(this, null, function* () {
        var _a;
        if (!isFilemoonHost(url)) return null;
        const code = extractFilemoonCode(url);
        if (!code) return null;
        const headers = buildFilemoonHeaders(url, userAgent, referer);
        try {
          const { res, text } = yield fetchTextWithTimeout(
            buildFilemoonApiUrl(url, code, "embed/settings"),
            { headers, signal },
            FILEMOON_API_TIMEOUT_MS
          );
          if (!res.ok) return null;
          if ((_a = JSON.parse(text)) == null ? void 0 : _a.captcha_required) {
            console.log(`Unpacker: Filemoon ${code} requires a captcha; skipping.`);
            return null;
          }
        } catch (error) {
          console.warn(`Unpacker: Filemoon settings probe failed for ${url}: ${error.message}`);
          return null;
        }
        try {
          const { res, text } = yield fetchTextWithTimeout(
            buildFilemoonApiUrl(url, code, "embed/playback"),
            {
              method: "POST",
              headers: __spreadProps(__spreadValues({}, headers), { "Content-Type": "application/json" }),
              body: JSON.stringify({ fingerprint: buildFilemoonFingerprint() }),
              signal
            },
            FILEMOON_API_TIMEOUT_MS
          );
          if (!res.ok) return null;
          const data = JSON.parse(text);
          const decrypted = yield decryptFilemoonPayload(data.playback || data);
          const sources = Array.isArray(decrypted == null ? void 0 : decrypted.sources) ? decrypted.sources : [];
          const direct = sources.map((source) => source == null ? void 0 : source.url).find((sourceUrl) => /\.(m3u8|mp4|mkv)(?:$|[?#])/i.test(sourceUrl || ""));
          if (direct) return normalizeUrl(direct, url);
        } catch (error) {
          console.warn(`Unpacker: Filemoon API resolve failed for ${url}: ${error.message}`);
        }
        return null;
      });
    }
    function addVoePermanentToken(url) {
      const token = typeof process !== "undefined" && process.env ? process.env.VOE_PERMANENT_TOKEN : void 0;
      if (!token || !isVoeHost(url)) return null;
      try {
        const parsed = new URL(url);
        if (!parsed.searchParams.has("permanentToken")) {
          parsed.searchParams.set("permanentToken", token);
        }
        return parsed.toString();
      } catch (e) {
        return null;
      }
    }
    function resolvePlayerStream(_0, _1, _2) {
      return __async(this, arguments, function* (url, userAgent, referer, options = {}) {
        const depth = options.depth || 0;
        const visited = options.visited || /* @__PURE__ */ new Set();
        const signal = options.signal;
        const normalizedInputUrl = normalizeUrl(url, referer);
        if (!normalizedInputUrl || depth > MAX_RESOLVE_DEPTH || visited.has(normalizedInputUrl)) {
          return null;
        }
        visited.add(normalizedInputUrl);
        url = normalizeEmbedUrl(normalizedInputUrl, referer);
        if (visited.has(url) && url !== normalizedInputUrl) {
          return null;
        }
        visited.add(url);
        if (isDefunctHost(url)) {
          console.log(`Unpacker: Skipping ${getHostname(url)}, which accepts no connections`);
          return null;
        }
        try {
          if (isPelisplusHost(url)) {
            const m3u8 = yield resolvePelisplus(url, userAgent, referer, signal);
            if (m3u8) return m3u8;
          }
          if (isFilemoonHost(url)) {
            const directUrl2 = yield resolveFilemoon(url, userAgent, referer, signal);
            return directUrl2;
          }
          const { res, text: rawHtml } = yield fetchTextWithTimeout(url, {
            headers: { "User-Agent": userAgent, "Referer": referer },
            signal
          }, PLAYER_FETCH_TIMEOUT_MS);
          if (!res.ok) {
            console.warn(`Unpacker [DIAG]: player page fetch ${url} status=${res.status}`);
            return null;
          }
          let html = rawHtml;
          const altchaGate = extractAltchaGate(html);
          if (altchaGate) {
            const solved = yield resolveAltchaGate(url, res, altchaGate, userAgent, referer, signal);
            if (!solved) return null;
            html = solved.text;
          }
          if (isXupalaceHost(url) || html.includes("go_to_playerVast")) {
            const xupalaceDirectUrl = yield resolveXupalaceServers(html, url, userAgent, { depth, visited, signal });
            if (xupalaceDirectUrl) return xupalaceDirectUrl;
          }
          if (isVoeHost(url) && html.includes("generate-token") && !url.includes("permanentToken=")) {
            const tokenUrl = addVoePermanentToken(url);
            if (tokenUrl && tokenUrl !== url) {
              const tokenDirectUrl = yield resolvePlayerStream(tokenUrl, userAgent, referer, { depth: depth + 1, visited, signal });
              if (tokenDirectUrl) return tokenDirectUrl;
            }
          }
          if (isVoeHost(url)) {
            const voeDirectUrl = extractVoeDirectStream(html, url);
            if (voeDirectUrl) return voeDirectUrl;
          }
          if (isNetuFamilyHost(url)) {
            const netuDirectUrl = extractNetuDirectStream(html, url);
            if (netuDirectUrl) return netuDirectUrl;
            const iframeMatch2 = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
            const iframeUrl2 = normalizeUrl(iframeMatch2 == null ? void 0 : iframeMatch2[1], url);
            if (iframeUrl2 && iframeUrl2 !== url && isNetuFamilyHost(iframeUrl2)) {
              return yield resolvePlayerStream(iframeUrl2, userAgent, url, { depth: depth + 1, visited, signal });
            }
            return null;
          }
          if (isVidguardHost(url)) {
            const vidguardDirectUrl = extractVidguardStream(html, url);
            if (vidguardDirectUrl) return vidguardDirectUrl;
          }
          if (isMediafireHost(url)) {
            const mediafireDirectUrl = extractMediafireDirectUrl(html, url);
            if (mediafireDirectUrl) return mediafireDirectUrl;
          }
          if (isNuploadHost(url)) {
            const nuploadDirectUrl = extractNuploadDirectStream(html, url);
            if (nuploadDirectUrl) return nuploadDirectUrl;
          }
          if (isStreamtapeHost(url)) {
            const streamtapeDirectUrl = extractStreamtapeStream(html, url);
            if (streamtapeDirectUrl) return streamtapeDirectUrl;
          }
          if (url.includes("emturbovid") || url.includes("turbovidhls") || url.includes("turboviplay")) {
            const dataHash = html.match(/data-hash=["']([^"']+\.m3u8[^"']*)/);
            if (dataHash) return normalizeUrl(dataHash[1], url);
            const urlPlay = html.match(/var\s+urlPlay\s*=\s*["']([^"']+\.m3u8[^"']*)/);
            if (urlPlay) return normalizeUrl(urlPlay[1], url);
          }
          const doodDirectUrl = yield resolveDood(html, url, userAgent, signal, res.url || url);
          if (doodDirectUrl) return doodDirectUrl;
          if (url.includes("embed69") || html.includes("POW_CHALLENGE") && html.includes("dataLink")) {
            const embed69Links = yield decryptEmbed69(html);
            if (!embed69Links || embed69Links.length === 0) {
              console.warn(`Unpacker [DIAG]: embed69 decrypt on ${url} yielded ${embed69Links ? "0 links" : "null (regex markers missing)"}; has POW_CHALLENGE=${html.includes("POW_CHALLENGE")} has dataLink=${html.includes("dataLink")}`);
            }
            if (embed69Links && embed69Links.length > 0) {
              const rankedEmbeds = embed69Links.sort((a, b) => {
                const kindScore = (value) => value.kind === "video" ? 0 : 1;
                const serverScore = (value) => {
                  const server = (value.server || "").toLowerCase();
                  if (server === "vidhide" || server === "streamwish" || server === "hlswish") return 0;
                  if (server === "rapidvideo") return 1;
                  if (server === "vidguard" || server === "listeamed") return 5;
                  if (server === "luluvdo" || server === "vudeo" || server === "streamhide") return 6;
                  if (server === "netu" || server === "waaw" || server === "hqq") return 7;
                  if (server === "filemoon" || server === "voe" || server === "dood" || server === "doodstream" || server === "doodstreaming" || server === "playmogo") return 8;
                  return 2;
                };
                return kindScore(a) - kindScore(b) || serverScore(a) - serverScore(b);
              });
              const attemptedEmbeds = rankedEmbeds.filter((embed) => isSupportedEmbedServer(embed.server)).slice(0, MAX_EMBED69_ATTEMPTS);
              const directUrl2 = yield firstResultInOrder(attemptedEmbeds, EMBED_RESOLVE_CONCURRENCY, (embed) => __async(null, null, function* () {
                return resolvePlayerStream(embed.url, userAgent, url, { depth: depth + 1, visited, signal });
              }));
              if (directUrl2) return directUrl2;
              console.warn(`Unpacker [DIAG]: embed69 attempted ${attemptedEmbeds.length} sub-embed(s) [${attemptedEmbeds.map((e) => e.server).join(", ")}] with no directUrl`);
            }
          }
          if (!isVoeHost(url)) {
            const voeMirrorUrl = extractVoeDirectStream(html, url, { quiet: true });
            if (voeMirrorUrl) {
              console.log(`Unpacker: Recognised ${getHostname(url)} as a VOE mirror by payload`);
              return voeMirrorUrl;
            }
          }
          const jsRedirectMatch = html.match(/(?:(?:window|self)\.)?location(?:\.href)?\s*=\s*['"]([^'"]+)['"]|(?:(?:window|self)\.)?location\.(?:replace|assign)\s*\(\s*['"]([^'"]+)['"]\s*\)/);
          const redirectUrl = normalizeUrl((jsRedirectMatch == null ? void 0 : jsRedirectMatch[1]) || (jsRedirectMatch == null ? void 0 : jsRedirectMatch[2]), url);
          if (redirectUrl && redirectUrl !== url && isHttpUrl(redirectUrl)) {
            console.log(`Unpacker: Following JS redirect to ${redirectUrl}`);
            const redirectDirectUrl = yield resolvePlayerStream(redirectUrl, userAgent, referer, { depth: depth + 1, visited, signal });
            if (redirectDirectUrl) return redirectDirectUrl;
          }
          const assignedRedirectUrl = extractAssignedRedirect(html, url);
          if (assignedRedirectUrl && assignedRedirectUrl !== url && isHttpUrl(assignedRedirectUrl)) {
            console.log(`Unpacker: Following assigned redirect to ${assignedRedirectUrl}`);
            const assignedDirectUrl = yield resolvePlayerStream(assignedRedirectUrl, userAgent, referer, { depth: depth + 1, visited, signal });
            if (assignedDirectUrl) return assignedDirectUrl;
          }
          const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
          const iframeUrl = normalizeUrl(iframeMatch == null ? void 0 : iframeMatch[1], url);
          if (iframeUrl && iframeUrl !== url && isHttpUrl(iframeUrl)) {
            const directUrl2 = yield resolvePlayerStream(iframeUrl, userAgent, url, { depth: depth + 1, visited, signal });
            if (directUrl2) return directUrl2;
          }
          const directUrl = extractDirectStream(html, url);
          if (directUrl) return normalizeUrl(directUrl, url);
          console.warn(`Unpacker [DIAG]: ${url} matched no known extraction path; body length=${html.length}`);
          return null;
        } catch (e) {
          console.warn(`Unpacker: Player wrapper skipped (${getHostname(url) || url}): ${e.message}`);
          return null;
        }
      });
    }
    function resolveDownloadUrl(_0, _1, _2) {
      return __async(this, arguments, function* (url, userAgent, referer, options = {}) {
        if (!isMediafireHost(url)) return url;
        try {
          const { res, text: html } = yield fetchTextWithTimeout(url, {
            headers: { "User-Agent": userAgent, "Referer": referer || url },
            signal: options.signal
          }, PLAYER_FETCH_TIMEOUT_MS);
          if (!res.ok) return url;
          const directUrl = extractMediafireDirectUrl(html, url);
          if (directUrl) {
            console.log(`Unpacker: MediaFire resolved ${url} => ${directUrl.substring(0, 80)}...`);
            return directUrl;
          }
        } catch (error) {
          console.warn(`Unpacker: MediaFire resolve failed for ${url}: ${error.message}`);
        }
        return url;
      });
    }
    module2.exports = {
      __test: {
        cleanEscapedStreamUrl,
        decodeVidguardSignature,
        isDefunctHost,
        isDoodHost,
        decryptFilemoonPayload,
        extractAssignedRedirect,
        extractMediafireDirectUrl,
        extractStreamtapeStream,
        extractVidguardStream,
        extractVoeDirectStream,
        extractAltchaGate,
        solveAltchaChallenge,
        mergeSetCookies,
        isPelisplusHost,
        isStreamtapeHost,
        isSupportedEmbedServer,
        scoreXupalaceServer,
        iterUnpackedScripts,
        normalizeEmbedUrl,
        stripPkcs7Padding
      },
      decryptEmbed69,
      extractDirectStream,
      extractXupalaceServers,
      resolveDownloadUrl,
      resolvePelisplus,
      resolvePlayerStream,
      unpack
    };
  }
});

// src/scrapers/sololatino.js
var require_sololatino = __commonJS({
  "src/scrapers/sololatino.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var cheerio = require("cheerio");
    var unpacker = require_unpacker();
    var { fetchJsonWithTimeout, fetchTextWithTimeout, fetchWithTimeout } = require_http();
    var { cleanText, extractCandidateYears, mapWithConcurrency, raceTitleSearches } = require_common();
    var { firstResultInOrder } = require_concurrency();
    var { createTtlCache } = require_ttl_cache();
    var TOKEN_CONCURRENCY = 3;
    var SEARCH_TIMEOUT_MS = 4500;
    var MAX_PARALLEL_TITLES = 5;
    var PAGE_TIMEOUT_MS = 5500;
    var API_TIMEOUT_MS = 5e3;
    var PROBE_TIMEOUT_MS = 2500;
    var REFUSAL_STATUSES = /* @__PURE__ */ new Set([401, 403, 405, 429, 503]);
    var REFUSAL_TTL_MS = 60 * 1e3;
    var refusalCache = createTtlCache({ maxEntries: 4 });
    var REFUSAL_KEY = "sololatino.net";
    function browserHeaders(userAgent, extra = {}) {
      return __spreadValues({
        "User-Agent": userAgent,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
        "sec-ch-ua": '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"macOS"',
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-User": "?1"
      }, extra);
    }
    function noteRefusal(status, where) {
      if (!REFUSAL_STATUSES.has(status)) return false;
      if (refusalCache.get(REFUSAL_KEY) === void 0) {
        console.warn(`SoloLatino: Host refused us with HTTP ${status} at ${where}; skipping this source for ${REFUSAL_TTL_MS / 1e3}s`);
      }
      refusalCache.set(REFUSAL_KEY, status, REFUSAL_TTL_MS);
      return true;
    }
    function slugifyTitle(str) {
      if (!str) return "";
      return str.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " y ").replace(/\band\b/g, "y").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    }
    function extractSlug(url) {
      const match = url.match(/\/(?:pelicula|serie)\/([^/?#]+)/);
      return (match == null ? void 0 : match[1]) || "";
    }
    function scoreCandidate(result, targetTitle, originalTargetTitle, year, extraTitles = []) {
      const cleanTargetTitle = cleanText(targetTitle);
      const cleanOriginalTitle = cleanText(originalTargetTitle);
      const cleanExtraTitles = extraTitles.map(cleanText).filter(Boolean);
      const cleanResultTitle = cleanText(result.title);
      const slug = extractSlug(result.url);
      const cleanSlug = cleanText(slug.replace(/-/g, " "));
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
      const basePath = type === "series" ? "serie" : "pelicula";
      const candidates = [];
      const seen = /* @__PURE__ */ new Set();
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
      const $ = cheerio.load(html || "");
      return [
        $("title").text(),
        $('meta[property="og:title"]').attr("content"),
        $('meta[name="description"]').attr("content"),
        $("h1").first().text(),
        $("h2").first().text()
      ].filter(Boolean).join(" ");
    }
    function pageHasRequestedYear(html, year) {
      if (!year) return true;
      const identityText = extractPageIdentityText(html);
      const years = extractCandidateYears(identityText);
      return years.has(year.toString());
    }
    function probeFallbackCandidate(candidate, year, userAgent, signal) {
      return __async(this, null, function* () {
        const { res: probeRes, text: html } = yield fetchTextWithTimeout(candidate.url, {
          headers: browserHeaders(userAgent),
          signal
        }, PROBE_TIMEOUT_MS);
        if (!probeRes.ok) {
          console.warn(`SoloLatino: Fallback probe ${candidate.url} returned HTTP ${probeRes.status}`);
          noteRefusal(probeRes.status, "fallback probe");
          return null;
        }
        if (year && !pageHasRequestedYear(html, year)) {
          console.log(`SoloLatino: Rejecting fallback ${candidate.url}; page does not contain requested year ${year}`);
          return null;
        }
        return candidate;
      });
    }
    function scorePlayerToken(playerInfo) {
      const label = (playerInfo.name || "").toLowerCase();
      if (label.includes("principal") || label.includes("pelisserieshoy")) return 0;
      if (label.includes("latino") || label.includes("slplayer") || label.includes("servidor 1")) return 1;
      if (label.includes("servidor 2") || label.includes("premium")) return 2;
      if (label.includes("vip") || label.includes("hydrax") || label.includes("fembed")) return 9;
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
      var _a;
      const qkMatch = (_a = html.match(/var\s+_qk\s*=\s*(\[[^\]]+\])/)) == null ? void 0 : _a[1];
      if (!qkMatch) return "";
      try {
        const qk = JSON.parse(qkMatch);
        const q9Match = html.match(/function\s+_q9\(\)\s*\{\s*return\s+([^;]+);\s*\}/);
        if (q9Match) {
          const indices = [...q9Match[1].matchAll(/_qk\[(\d+)\]/g)].map((m) => parseInt(m[1], 10));
          if (indices.length > 0) {
            return indices.map((idx) => qk[idx] || "").join("");
          }
        }
        return (qk[1] || "") + (qk[3] || "") + (qk[0] || "") + (qk[2] || "");
      } catch (_) {
        return "";
      }
    }
    function cleanServerLabel(label) {
      if (!label) return "Principal";
      const cleaned = label.replace(/[^\p{L}\p{N}\s+]/gu, "").trim();
      return cleaned || "Principal";
    }
    var PELISSERIESHOY_ORIGIN = "https://player.pelisserieshoy.com";
    var PELISSERIESHOY_MAX_SERVERS = 4;
    var PELISSERIESHOY_CONCURRENCY = 3;
    var PELISSERIESHOY_SERVER_TIMEOUT_MS = 2500;
    function pelisserieshoyHeaders(userAgent, streamUrl) {
      return {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": userAgent,
        "Referer": streamUrl,
        "Origin": PELISSERIESHOY_ORIGIN
      };
    }
    function resolvePelisserieshoyServer(serverValue, serverName, token, qv, qt, userAgent, streamUrl, signal) {
      return __async(this, null, function* () {
        const { res: playValRes, data: playValJson } = yield fetchJsonWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
          method: "POST",
          headers: pelisserieshoyHeaders(userAgent, streamUrl),
          signal,
          body: new URLSearchParams({
            a: "2",
            v: serverValue,
            tok: token,
            rt: qv,
            tk: qt,
            ao: "https://sololatino.net"
          })
        }, PELISSERIESHOY_SERVER_TIMEOUT_MS);
        if (!playValRes.ok || !playValJson) return null;
        if (playValJson.type === "mp4" && playValJson.u) {
          const pathUrl = `${PELISSERIESHOY_ORIGIN}${playValJson.u}`;
          const redirectCheck = yield fetchWithTimeout(pathUrl, {
            method: "GET",
            headers: { "User-Agent": userAgent, "Referer": streamUrl },
            redirect: "manual",
            signal
          }, PELISSERIESHOY_SERVER_TIMEOUT_MS);
          const directUrl = [301, 302].includes(redirectCheck.status) ? redirectCheck.headers.get("location") : null;
          if (!directUrl) return null;
          try {
            const probe = yield fetchWithTimeout(directUrl, {
              method: "HEAD",
              headers: { "User-Agent": userAgent, "Range": "bytes=0-100" },
              signal
            }, 1500);
            if ([404, 410, 403].includes(probe.status)) {
              console.warn(`SoloLatino: pelisserieshoy MP4 link is not reachable (HTTP ${probe.status})`);
              return null;
            }
          } catch (_) {
          }
          const formattedUrl = directUrl.includes(".bin") ? `${directUrl}#.mp4` : directUrl;
          return {
            name: "SoloLatino",
            title: `\u{1F1F2}\u{1F1FD} ${cleanServerLabel(serverName)} [MP4]`,
            url: formattedUrl,
            behaviorHints: {
              notWebReady: true,
              proxyHeaders: {
                request: {
                  "User-Agent": userAgent
                }
              }
            }
          };
        }
        if (playValJson.u) {
          if (playValJson.sig) {
            const hlsProxyUrl = `${PELISSERIESHOY_ORIGIN}/p.php?url=${encodeURIComponent(playValJson.u)}&sig=${encodeURIComponent(playValJson.sig)}`;
            try {
              const probe = yield fetchTextWithTimeout(hlsProxyUrl, {
                headers: { "User-Agent": userAgent, "Referer": `${PELISSERIESHOY_ORIGIN}/` },
                signal
              }, 1500);
              if (!probe.res.ok || !probe.text.includes("#EXTM3U")) {
                return null;
              }
            } catch (_) {
              return null;
            }
            return {
              name: "SoloLatino",
              title: `\u{1F1F2}\u{1F1FD} ${cleanServerLabel(serverName)} [HLS]`,
              url: hlsProxyUrl,
              behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                  request: {
                    "User-Agent": userAgent,
                    "Referer": `${PELISSERIESHOY_ORIGIN}/`
                  }
                }
              }
            };
          }
          if (playValJson.u.startsWith("/")) {
            return {
              name: "SoloLatino",
              title: `\u{1F1F2}\u{1F1FD} ${cleanServerLabel(serverName)}`,
              url: `${PELISSERIESHOY_ORIGIN}${playValJson.u}`,
              behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                  request: {
                    "User-Agent": userAgent,
                    "Referer": `${PELISSERIESHOY_ORIGIN}/`
                  }
                }
              }
            };
          }
          if (playValJson.u.startsWith("http")) {
            return {
              name: "SoloLatino",
              title: `\u{1F1F2}\u{1F1FD} ${cleanServerLabel(serverName)}`,
              url: playValJson.u,
              behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                  request: {
                    "User-Agent": userAgent
                  }
                }
              }
            };
          }
        }
        return null;
      });
    }
    function resolvePelisserieshoy(streamUrl, userAgent, signal) {
      return __async(this, null, function* () {
        var _a, _b;
        const { res: pageRes, text: html } = yield fetchTextWithTimeout(streamUrl, {
          headers: { "User-Agent": userAgent, "Referer": "https://sololatino.net/" },
          signal
        }, PAGE_TIMEOUT_MS);
        if (!pageRes.ok || !html) return [];
        const token = (_a = html.match(/const\s+_t\s*=\s*['"]([^'"]+)['"]/)) == null ? void 0 : _a[1];
        if (!token) return [];
        const qc = ((_b = html.match(/var\s+_qc\s*=\s*['"]([^'"]+)['"]/)) == null ? void 0 : _b[1]) || "";
        const qv = extractQv(html);
        const qt = qHash((qv || "") + "|clk|" + qc);
        yield fetchWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
          method: "POST",
          headers: pelisserieshoyHeaders(userAgent, streamUrl),
          signal,
          body: new URLSearchParams({
            a: "click",
            tok: token,
            ts: "1",
            rt: qv,
            tk: qt,
            ao: "https://sololatino.net"
          })
        }, API_TIMEOUT_MS);
        const { res: sListRes, data: sListJson } = yield fetchJsonWithTimeout(`${PELISSERIESHOY_ORIGIN}/s.php`, {
          method: "POST",
          headers: pelisserieshoyHeaders(userAgent, streamUrl),
          signal,
          body: new URLSearchParams({
            a: "1",
            tok: token,
            rt: qv,
            tk: qt,
            ao: "https://sololatino.net"
          })
        }, API_TIMEOUT_MS);
        if (!sListRes.ok || !sListJson) return [];
        const serverList = sListJson.langs_s && sListJson.langs_s.LAT || sListJson.s || [];
        if (!Array.isArray(serverList) || serverList.length === 0) return [];
        const candidates = serverList.slice(0, PELISSERIESHOY_MAX_SERVERS).map((entry) => ({
          name: Array.isArray(entry) ? entry[0] : "Servidor",
          value: Array.isArray(entry) ? entry[1] : entry
        })).filter((c) => Boolean(c.value));
        const results = yield mapWithConcurrency(candidates, PELISSERIESHOY_CONCURRENCY, (c) => __async(null, null, function* () {
          try {
            return yield resolvePelisserieshoyServer(c.value, c.name, token, qv, qt, userAgent, streamUrl, signal);
          } catch (error) {
            console.warn(`SoloLatino: pelisserieshoy server ${c.name} failed: ${error.message}`);
            return null;
          }
        }));
        return results.filter(Boolean);
      });
    }
    function scrape(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, season, episode, options = {}) {
        const { signal, extraTitles = [] } = options;
        const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        const activeRefusal = refusalCache.get(REFUSAL_KEY);
        if (activeRefusal !== void 0) {
          console.log(`SoloLatino: Skipping source; host last refused us with HTTP ${activeRefusal}`);
          return [];
        }
        let hostRefused = false;
        function performSearch(searchQuery) {
          return __async(this, null, function* () {
            const searchUrl = `https://sololatino.net/buscar?q=${encodeURIComponent(searchQuery)}`;
            const { res, text: html } = yield fetchTextWithTimeout(searchUrl, {
              headers: browserHeaders(userAgent),
              signal
            }, SEARCH_TIMEOUT_MS);
            console.log(`SoloLatino search HTTP status for ${searchQuery}: ${res.status}`);
            if (!res.ok) {
              if (REFUSAL_STATUSES.has(res.status)) hostRefused = true;
              return null;
            }
            const $ = cheerio.load(html);
            const results = [];
            $("a").each((i, el) => {
              const href = $(el).attr("href") || "";
              const text = $(el).text().trim().replace(/\s+/g, " ");
              const isMovieLink = href.includes("/pelicula/");
              const isSeriesLink = href.includes("/serie/");
              if (href && (isMovieLink || isSeriesLink)) {
                if (type === "movie" && isMovieLink || type === "series" && isSeriesLink) {
                  results.push({ url: href, title: text });
                }
              }
            });
            const uniqueResults = [];
            const seenUrls = /* @__PURE__ */ new Set();
            for (const r of results) {
              if (r.url.includes("/serie/") && !/\/serie\/[^/]+\/?$/.test(r.url)) {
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
            console.log(`SoloLatino performSearch("${searchQuery}") found ${uniqueResults.length} candidate(s), best score ${bestScore}`);
            return bestMatch;
          });
        }
        try {
          const triedClean = /* @__PURE__ */ new Set();
          const searchTitles = [];
          for (const candidateTitle of [title, originalTitle, ...extraTitles]) {
            const clean = cleanText(candidateTitle);
            if (!clean || triedClean.has(clean)) continue;
            triedClean.add(clean);
            searchTitles.push(candidateTitle);
          }
          let bestMatch = yield raceTitleSearches(searchTitles.slice(0, MAX_PARALLEL_TITLES), performSearch);
          if (!bestMatch && refusalCache.get(REFUSAL_KEY) === void 0) {
            const guesses = buildFallbackUrls(type, title, originalTitle, extraTitles);
            bestMatch = yield raceTitleSearches(guesses, (candidate) => __async(null, null, function* () {
              if (refusalCache.get(REFUSAL_KEY) !== void 0) return null;
              try {
                const probedCandidate = yield probeFallbackCandidate(candidate, year, userAgent, signal);
                if (probedCandidate) console.log(`SoloLatino: Using direct URL fallback ${probedCandidate.url}`);
                return probedCandidate || null;
              } catch (err) {
                console.warn(`SoloLatino: Fallback probe failed for ${candidate.url}:`, err.message);
                return null;
              }
            }));
          }
          if (!bestMatch) {
            console.log(`SoloLatino: No matching content found for "${title}"`);
            return [];
          }
          let targetPageUrl = bestMatch.url;
          if (type === "series") {
            const baseUrlClean = bestMatch.url.replace(/\/$/, "");
            targetPageUrl = `${baseUrlClean}/temporada-${season}/episodio-${episode}`;
          }
          console.log(`SoloLatino: Matched content URL: ${targetPageUrl}`);
          const csrfRequest = fetchWithTimeout("https://sololatino.net/sanctum/csrf-cookie", {
            headers: browserHeaders(userAgent, {
              "Accept": "application/json",
              "Sec-Fetch-Dest": "empty",
              "Sec-Fetch-Mode": "cors",
              "Sec-Fetch-Site": "same-origin"
            }),
            signal
          }, API_TIMEOUT_MS);
          const pageRequest = fetchTextWithTimeout(targetPageUrl, {
            headers: browserHeaders(userAgent),
            signal
          }, PAGE_TIMEOUT_MS);
          const [csrfOutcome, pageOutcome] = yield Promise.allSettled([csrfRequest, pageRequest]);
          if (csrfOutcome.status === "rejected") throw csrfOutcome.reason;
          if (pageOutcome.status === "rejected") throw pageOutcome.reason;
          const csrfRes = csrfOutcome.value;
          if (!csrfRes.ok) {
            console.warn(`SoloLatino: Sanctum handshake failed with status ${csrfRes.status}`);
            noteRefusal(csrfRes.status, "sanctum handshake");
            return [];
          }
          const setCookies = typeof csrfRes.headers.getSetCookie === "function" ? csrfRes.headers.getSetCookie() : [];
          let xsrfCookieVal = "";
          let sessionCookieVal = "";
          for (const cookie of setCookies) {
            if (cookie.startsWith("XSRF-TOKEN=")) {
              xsrfCookieVal = cookie.split(";")[0].substring("XSRF-TOKEN=".length);
            } else if (cookie.startsWith("sololatinonet-session=")) {
              sessionCookieVal = cookie.split(";")[0].substring("sololatinonet-session=".length);
            }
          }
          if (!xsrfCookieVal) {
            console.warn("SoloLatino: Sanctum response did not return XSRF-TOKEN cookie.");
            return [];
          }
          const decodedXSRF = decodeURIComponent(xsrfCookieVal);
          const cookieString = `XSRF-TOKEN=${xsrfCookieVal}; sololatinonet-session=${sessionCookieVal}`;
          const { res: pageRes, text: pageHtml } = pageOutcome.value;
          if (!pageRes.ok) {
            console.warn(`SoloLatino: Failed to fetch target page: ${targetPageUrl} (${pageRes.status})`);
            noteRefusal(pageRes.status, "content page");
            return [];
          }
          const pageDoc = cheerio.load(pageHtml);
          const csrfToken = pageDoc('meta[name="csrf-token"]').attr("content");
          if (!csrfToken) {
            console.warn("SoloLatino: CSRF token not found in meta tags.");
            return [];
          }
          const playerTokens = [];
          pageDoc(".server-btn").each((i, el) => {
            const token = pageDoc(el).attr("data-player-token");
            const serverName = pageDoc(el).text().trim() || `Servidor ${i + 1}`;
            if (token) {
              playerTokens.push({
                name: serverName,
                token
              });
            }
          });
          console.log(`SoloLatino: Found ${playerTokens.length} player tokens`);
          const sortedPlayerTokens = sortPlayerTokens(playerTokens);
          function resolveToken(pInfo) {
            return __async(this, null, function* () {
              try {
                const { res: apiRes, data: apiJson } = yield fetchJsonWithTimeout("https://sololatino.net/api/player-url", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "X-XSRF-TOKEN": decodedXSRF,
                    "User-Agent": userAgent,
                    "Cookie": cookieString,
                    "Referer": targetPageUrl,
                    "Origin": "https://sololatino.net"
                  },
                  signal,
                  body: JSON.stringify({ t: pInfo.token })
                }, API_TIMEOUT_MS);
                if (apiRes.status === 200 && apiJson && apiJson.url) {
                  const streamUrl = apiJson.url;
                  if (streamUrl.includes("player.pelisserieshoy.com")) {
                    const pelisStreams = yield resolvePelisserieshoy(streamUrl, userAgent, signal);
                    return pelisStreams || [];
                  }
                  const isIframe = apiJson.type === "iframe" || streamUrl.includes("embed") || streamUrl.includes("player") || streamUrl.includes("/f/");
                  let directUrl = null;
                  if (isIframe) {
                    try {
                      directUrl = yield unpacker.resolvePlayerStream(streamUrl, userAgent, "https://sololatino.net/", { signal });
                    } catch (e) {
                      console.error(`SoloLatino: Error unpacking iframe ${streamUrl}:`, e.message);
                    }
                  } else {
                    directUrl = streamUrl;
                  }
                  if (directUrl) {
                    return [{
                      name: "SoloLatino",
                      title: `\u{1F1F2}\u{1F1FD} ${pInfo.name}`,
                      url: directUrl,
                      behaviorHints: {
                        notWebReady: true,
                        proxyHeaders: {
                          request: {
                            "User-Agent": userAgent,
                            "Referer": streamUrl || "https://sololatino.net/"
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
            });
          }
          const principalTokens = sortedPlayerTokens.filter((t) => scorePlayerToken(t) === 0);
          const fallbackTokens = sortedPlayerTokens.filter((t) => scorePlayerToken(t) > 0 && scorePlayerToken(t) < 8);
          if (principalTokens.length > 0) {
            const principalResults = yield resolveToken(principalTokens[0]);
            if (principalResults && principalResults.length > 0) {
              return principalResults;
            }
          }
          const fallbackResults = yield mapWithConcurrency(fallbackTokens, TOKEN_CONCURRENCY, resolveToken);
          return fallbackResults.flat();
        } catch (error) {
          console.error(`SoloLatino scrape error for "${title}":`, error.message);
          return [];
        }
      });
    }
    module2.exports = {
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
  }
});

// src/scrapers/cinecalidad.js
var require_cinecalidad = __commonJS({
  "src/scrapers/cinecalidad.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var cheerio = require("cheerio");
    var unpacker = require_unpacker();
    var { fetchTextWithTimeout, fetchWithTimeout } = require_http();
    var { cleanText, extractCandidateYears, mapWithConcurrency, raceTitleSearches } = require_common();
    var SEARCH_TIMEOUT_MS = 4500;
    var MAX_PARALLEL_TITLES = 5;
    var PAGE_TIMEOUT_MS = 5500;
    var EXTERNAL_DOWNLOAD_CONCURRENCY = 3;
    var VALIDATION_TIMEOUT_MS = 2500;
    var PLAYER_FAST_MIN_WAIT_MS = 1e3;
    var PLAYER_FAST_MIN_STREAMS = 1;
    var PLAYER_COLLECTION_TIMEOUT_MS = 7500;
    function extractSeriesSlug(url) {
      const match = url.match(/\/(?:ver-serie|serie)\/([^/]+)/);
      return (match == null ? void 0 : match[1]) || null;
    }
    function cleanSeriesSlug(slug) {
      if (!slug) return "";
      return slug.replace(/-online(?:-gratis)?(?:-en-cinecalidad)?/gi, "").replace(/-en-cinecalidad/gi, "").replace(/-online/gi, "").replace(/-gratis/gi, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
    }
    function buildEpisodeUrlFromSeriesSlug(slug, season, episode) {
      const clean = cleanSeriesSlug(slug);
      return `https://www.cinecalidad.am/ver-el-episodio/${clean}-${season}x${episode}/`;
    }
    function normalizeServerName(label) {
      return (label || "").replace("Recomendado", "").replace(/Contraseña:.*/i, "").replace(/\s+/g, " ").trim();
    }
    function extractDownloadPageLinks(movieDoc) {
      const links = [];
      const seen = /* @__PURE__ */ new Set();
      movieDoc('a[href*="?download="]').each((i, el) => {
        const href = movieDoc(el).attr("href");
        const serverName = normalizeServerName(movieDoc(el).text()) || `Descarga ${i + 1}`;
        if (!href || seen.has(href)) return;
        seen.add(href);
        links.push({ downloadPageUrl: href, serverName });
      });
      return links;
    }
    function extractExternalDownloadLinks(movieDoc) {
      const links = [];
      const seen = /* @__PURE__ */ new Set();
      movieDoc("a").each((i, el) => {
        const href = movieDoc(el).attr("href");
        const serverName = normalizeServerName(movieDoc(el).text());
        if (!href || !serverName) return;
        if (href.includes("cinecalidad.am/ver-") && href.includes("?download=")) return;
        if (!/mediafire|1fichier|megaup|fireload/i.test(serverName + " " + href)) return;
        if (seen.has(href)) return;
        seen.add(href);
        links.push({ downloadUrl: href, serverName });
      });
      return links;
    }
    function isPlayableDownloadTarget(url, userAgent, referer, signal) {
      return __async(this, null, function* () {
        try {
          const res = yield fetchWithTimeout(url, {
            method: "HEAD",
            redirect: "manual",
            headers: {
              "User-Agent": userAgent,
              "Referer": referer
            },
            signal
          }, VALIDATION_TIMEOUT_MS);
          const contentType = (res.headers.get("content-type") || "").toLowerCase();
          const contentDisposition = (res.headers.get("content-disposition") || "").toLowerCase();
          if (contentType.startsWith("video/") || contentType.includes("application/vnd.apple.mpegurl")) {
            return true;
          }
          if (contentDisposition.includes("attachment") && !contentType.startsWith("text/html")) {
            return true;
          }
          if (/\.(m3u8|mp4|mkv)(?:$|[?#])/i.test(url) && !contentType.startsWith("text/html")) {
            return true;
          }
        } catch (error) {
          console.error(`Cinecalidad: Error validating download target ${url}:`, error.message);
        }
        return false;
      });
    }
    function resolveDownloadPage(downloadPageUrl, userAgent, referer, signal) {
      return __async(this, null, function* () {
        try {
          const { res, text: html } = yield fetchTextWithTimeout(downloadPageUrl, {
            headers: {
              "User-Agent": userAgent,
              "Referer": referer
            },
            signal
          }, PAGE_TIMEOUT_MS);
          if (!res.ok) return null;
          const matches = [...new Set(html.match(/https?:[^"'`\s<>]+/g) || [])];
          return matches.find((url) => {
            if (url.includes("cinecalidad.am") || url.includes("t.me/")) return false;
            return /1fichier|megaup|mediafire|fireload/i.test(url);
          }) || null;
        } catch (error) {
          console.error(`Cinecalidad: Error resolving download page ${downloadPageUrl}:`, error.message);
          return null;
        }
      });
    }
    var CONTAINMENT_MIN_RATIO = 0.75;
    function isCloseContainment(a, b) {
      if (!a || !b) return false;
      if (a === b) return true;
      const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
      if (!longer.includes(shorter)) return false;
      return shorter.length / longer.length >= CONTAINMENT_MIN_RATIO;
    }
    function scorePlayerOption(option) {
      const text = `${option.serverName || ""} ${option.playerUrl || ""}`.toLowerCase();
      if (text.includes("vimeos")) return 0;
      if (text.includes("goodstream")) return 1;
      if (text.includes("hlswish") || text.includes("streamwish")) return 2;
      if (text.includes("waaw")) return 10;
      if (text.includes("filemoon") || text.includes("voe")) return 11;
      return 5;
    }
    function sortPlayerOptions(playerOptions) {
      return [...playerOptions].sort((a, b) => scorePlayerOption(a) - scorePlayerOption(b));
    }
    function waitForPlayerResolvers(playerPromises, streams) {
      return __async(this, null, function* () {
        let fastReturnEnabled = false;
        let resolveFastReturn;
        const fastReturnPromise = new Promise((resolve) => {
          resolveFastReturn = resolve;
          setTimeout(() => {
            fastReturnEnabled = true;
            if (streams.length >= PLAYER_FAST_MIN_STREAMS) {
              resolve("enough-streams");
            }
          }, PLAYER_FAST_MIN_WAIT_MS);
        });
        const trackedPromises = playerPromises.map((promise) => promise.finally(() => {
          if (fastReturnEnabled && streams.length >= PLAYER_FAST_MIN_STREAMS) {
            resolveFastReturn("enough-streams");
          }
        }));
        const completed = yield Promise.race([
          Promise.allSettled(trackedPromises).then(() => "complete"),
          new Promise((resolve) => setTimeout(() => resolve("timeout"), PLAYER_COLLECTION_TIMEOUT_MS)),
          fastReturnPromise
        ]);
        if (completed !== "complete") {
          const reason = completed === "enough-streams" ? "fast player target met" : "timeout";
          console.warn(`Cinecalidad: Returning ${streams.length} resolved player streams (${reason}); slow wrappers still pending.`);
        }
        return completed;
      });
    }
    function scrape(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, season, episode, options = {}) {
        const { signal, extraTitles = [] } = options;
        const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        function performSearch(searchQuery) {
          return __async(this, null, function* () {
            const searchUrl = `https://www.cinecalidad.am/?s=${encodeURIComponent(searchQuery)}`;
            const { res, text: html } = yield fetchTextWithTimeout(searchUrl, {
              headers: { "User-Agent": userAgent },
              signal
            }, SEARCH_TIMEOUT_MS);
            if (!res.ok) return null;
            const $ = cheerio.load(html);
            const results = [];
            $("a").each((i, el) => {
              const href = $(el).attr("href") || "";
              const titleAttr = $(el).attr("title") || "";
              const isMovieLink = href.includes("/ver-pelicula/") || href.includes("/pelicula/");
              const isSeriesLink = href.includes("/ver-serie/") || href.includes("/serie/");
              if (isMovieLink || isSeriesLink) {
                if (type === "movie" && isMovieLink || type === "series" && isSeriesLink) {
                  const inTitle = $(el).find(".in_title").first().text().trim();
                  let cardYear = "";
                  $(el).find("p").each((pi, p) => {
                    const t = $(p).text().trim();
                    if (!cardYear && /^\d{4}$/.test(t)) cardYear = t;
                  });
                  const fullTitle = titleAttr || inTitle || $(el).text().trim();
                  if (fullTitle) {
                    results.push({ url: href, title: fullTitle, year: cardYear || null });
                  }
                }
              }
            });
            const uniqueResults = [];
            const seenUrls = /* @__PURE__ */ new Set();
            for (const r of results) {
              if (type === "series" && !extractSeriesSlug(r.url)) {
                continue;
              }
              if (!seenUrls.has(r.url)) {
                seenUrls.add(r.url);
                uniqueResults.push(r);
              }
            }
            const cleanTargetTitle = cleanText(title);
            const cleanOriginalTitle = cleanText(originalTitle);
            const cleanExtraTitles = extraTitles.map(cleanText).filter(Boolean);
            let bestMatch = null;
            let bestScore = -1;
            for (const r of uniqueResults) {
              const cleanResultTitle = cleanText(r.title);
              const slug = extractSeriesSlug(r.url) || "";
              const cleanSlug = cleanText(slug.replace(/-/g, " "));
              const matchesTitle = cleanTargetTitle && isCloseContainment(cleanResultTitle, cleanTargetTitle);
              const matchesOriginal = cleanOriginalTitle && isCloseContainment(cleanResultTitle, cleanOriginalTitle);
              const matchesExtra = cleanExtraTitles.some((extra) => isCloseContainment(cleanResultTitle, extra));
              const cleanSlugMatchesExtra = cleanExtraTitles.includes(cleanSlug);
              if (year) {
                const candidateYears = extractCandidateYears(r.title, slug, r.year);
                if (candidateYears.size > 0 && !candidateYears.has(year.toString())) {
                  continue;
                }
              }
              if (matchesTitle || matchesOriginal || matchesExtra || cleanSlug === cleanTargetTitle || cleanSlug === cleanOriginalTitle || cleanSlugMatchesExtra) {
                let score = 0;
                if (matchesTitle) score += 3;
                if (matchesOriginal) score += 2;
                if (matchesExtra) score += 2;
                if (cleanSlug === cleanTargetTitle || cleanSlug === cleanOriginalTitle || cleanSlugMatchesExtra) score += 4;
                if (cleanResultTitle === cleanTargetTitle || cleanResultTitle === cleanOriginalTitle || cleanExtraTitles.includes(cleanResultTitle)) score += 3;
                if (year) {
                  const hasYear = r.year === year.toString() || cleanResultTitle.includes(year.toString()) || cleanSlug.includes(year.toString());
                  if (hasYear) score += 2;
                }
                if (score > bestScore) {
                  bestScore = score;
                  bestMatch = r;
                }
              }
            }
            return bestMatch;
          });
        }
        try {
          const triedClean = /* @__PURE__ */ new Set();
          const searchTitles = [];
          for (const candidateTitle of [title, originalTitle, ...extraTitles]) {
            const clean = cleanText(candidateTitle);
            if (!clean || triedClean.has(clean)) continue;
            triedClean.add(clean);
            searchTitles.push(candidateTitle);
          }
          const bestMatch = yield raceTitleSearches(searchTitles.slice(0, MAX_PARALLEL_TITLES), performSearch);
          if (!bestMatch) {
            console.log(`Cinecalidad: No matching content found for "${title}"`);
            return [];
          }
          let targetPageUrl = bestMatch.url;
          if (type === "series") {
            const slug = extractSeriesSlug(targetPageUrl);
            if (!slug) {
              console.log(`Cinecalidad: Could not extract a series slug for "${title}"`);
              return [];
            }
            targetPageUrl = buildEpisodeUrlFromSeriesSlug(slug, season, episode);
          }
          console.log(`Cinecalidad: Matched target page: ${bestMatch.title} (${targetPageUrl})`);
          let pageRes;
          let pageHtml;
          try {
            const fetched = yield fetchTextWithTimeout(targetPageUrl, {
              headers: { "User-Agent": userAgent },
              signal
            }, PAGE_TIMEOUT_MS);
            pageRes = fetched.res;
            pageHtml = fetched.text;
          } catch (e) {
          }
          if ((!pageRes || !pageRes.ok) && type === "series") {
            try {
              const { res: seriesRes, text: seriesHtml } = yield fetchTextWithTimeout(bestMatch.url, {
                headers: { "User-Agent": userAgent },
                signal
              }, PAGE_TIMEOUT_MS);
              if (seriesRes.ok) {
                const $s = cheerio.load(seriesHtml);
                let foundEpisodeUrl = null;
                const needleS = `${season}x${episode}`;
                const needleAlt = new RegExp(`episodio-${episode}-de-.*-temporada-${season}`, "i");
                $s('a[href*="/ver-el-episodio/"]').each((_, el) => {
                  if (foundEpisodeUrl) return;
                  const href = $s(el).attr("href");
                  if (href && (href.includes(needleS) || needleAlt.test(href))) {
                    foundEpisodeUrl = href;
                  }
                });
                if (foundEpisodeUrl) {
                  targetPageUrl = foundEpisodeUrl;
                  console.log(`Cinecalidad: Found episode URL on series page: ${targetPageUrl}`);
                  const fetched = yield fetchTextWithTimeout(targetPageUrl, {
                    headers: { "User-Agent": userAgent },
                    signal
                  }, PAGE_TIMEOUT_MS);
                  pageRes = fetched.res;
                  pageHtml = fetched.text;
                }
              }
            } catch (err) {
              console.error("Cinecalidad: Error fetching series page for episode lookup:", err.message);
            }
          }
          if (!pageRes || !pageRes.ok) return [];
          const movieDoc = cheerio.load(pageHtml);
          const playerOptions = [];
          movieDoc("#playeroptionsul li").each((i, el) => {
            const playerUrl = movieDoc(el).attr("data-option");
            let serverName = movieDoc(el).text().trim() || `Servidor ${i + 1}`;
            if (serverName.toLowerCase().includes("trailer") || playerUrl && playerUrl.includes("youtube.com")) {
              return;
            }
            if (playerUrl) {
              playerOptions.push({
                playerUrl,
                serverName: normalizeServerName(serverName)
              });
            }
          });
          console.log(`Cinecalidad: Found ${playerOptions.length} player options. Fetching stream sources...`);
          const sortedPlayerOptions = sortPlayerOptions(playerOptions);
          const streams = [];
          const downloadPageLinks = extractDownloadPageLinks(movieDoc);
          const externalDownloadLinks = extractExternalDownloadLinks(movieDoc);
          const playerController = new AbortController();
          const abortPlayerResolvers = () => playerController.abort();
          if (signal) {
            if (signal.aborted) {
              playerController.abort();
            } else {
              signal.addEventListener("abort", abortPlayerResolvers, { once: true });
            }
          }
          const playerPromises = sortedPlayerOptions.map((opt) => __async(null, null, function* () {
            try {
              const directUrl = yield unpacker.resolvePlayerStream(opt.playerUrl, userAgent, targetPageUrl, { signal: playerController.signal });
              if (directUrl) {
                const streamObj = {
                  name: `Cinecalidad`,
                  title: `\u{1F1F2}\u{1F1FD} ${opt.serverName}`,
                  url: directUrl,
                  behaviorHints: {
                    notWebReady: true,
                    proxyHeaders: {
                      request: {
                        "User-Agent": userAgent,
                        "Referer": opt.playerUrl
                      }
                    }
                  }
                };
                streams.push(streamObj);
              }
            } catch (err) {
              console.error(`Cinecalidad: Error resolving direct stream for ${opt.serverName}:`, err.message);
            }
          }));
          const playerCompletion = yield waitForPlayerResolvers(playerPromises, streams);
          if (playerCompletion !== "complete") {
            playerController.abort();
          }
          if (signal) {
            signal.removeEventListener("abort", abortPlayerResolvers);
          }
          const downloadTargets = yield Promise.all(
            downloadPageLinks.map((downloadLink) => __async(null, null, function* () {
              const pageUrl = yield resolveDownloadPage(downloadLink.downloadPageUrl, userAgent, targetPageUrl, signal);
              if (!pageUrl) return null;
              const resolvedUrl = yield unpacker.resolveDownloadUrl(pageUrl, userAgent, targetPageUrl, { signal });
              const isPlayable = yield isPlayableDownloadTarget(resolvedUrl, userAgent, targetPageUrl, signal);
              if (!isPlayable) return null;
              return {
                name: "Cinecalidad",
                title: `\u2B07 ${downloadLink.serverName}`,
                url: resolvedUrl,
                behaviorHints: {
                  notWebReady: true,
                  proxyHeaders: {
                    request: {
                      "User-Agent": userAgent,
                      "Referer": targetPageUrl
                    }
                  }
                }
              };
            }))
          );
          for (const stream of downloadTargets.filter(Boolean)) {
            streams.push(stream);
          }
          const externalTargets = yield mapWithConcurrency(
            externalDownloadLinks,
            EXTERNAL_DOWNLOAD_CONCURRENCY,
            (link) => __async(null, null, function* () {
              const downloadUrl = yield unpacker.resolveDownloadUrl(link.downloadUrl, userAgent, targetPageUrl, { signal });
              const isPlayable = yield isPlayableDownloadTarget(downloadUrl, userAgent, targetPageUrl, signal);
              if (!isPlayable) return null;
              return {
                name: "Cinecalidad",
                title: `\u2B07 ${link.serverName}`,
                url: downloadUrl,
                behaviorHints: {
                  notWebReady: true,
                  proxyHeaders: {
                    request: {
                      "User-Agent": userAgent,
                      "Referer": targetPageUrl
                    }
                  }
                }
              };
            })
          );
          for (const stream of externalTargets) {
            if (!streams.some((existing) => existing.url === stream.url)) {
              streams.push(stream);
            }
          }
          const resolvedStreams = [...streams];
          console.log(`Cinecalidad: Resolved ${resolvedStreams.length} stream options`);
          return resolvedStreams;
        } catch (error) {
          console.error(`Cinecalidad scrape error for "${title}":`, error.message);
          return [];
        }
      });
    }
    module2.exports = { scrape };
  }
});

// src/scrapers/lamovie.js
var require_lamovie = __commonJS({
  "src/scrapers/lamovie.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var unpacker = require_unpacker();
    var { fetchJsonWithTimeout } = require_http();
    var { cleanText, extractYear, mapWithConcurrency, raceTitleSearches } = require_common();
    var BASE_URL = "https://lamovie.org";
    var API_URL = `${BASE_URL}/wp-api/v1`;
    var SEARCH_TIMEOUT_MS = 6e3;
    var MAX_PARALLEL_QUERIES = 5;
    var PLAYER_TIMEOUT_MS = 5500;
    var EPISODES_TIMEOUT_MS = 5e3;
    var PLAYER_CONCURRENCY = 4;
    function scoreCandidate(result, title, originalTitle, year, type, extraTitles = []) {
      if (type === "movie" && result.type !== "movies") return 0;
      if (type === "series" && result.type !== "tvshows") return 0;
      const cleanTitle = cleanText(title);
      const cleanOriginal = cleanText(originalTitle);
      const cleanExtras = extraTitles.map(cleanText).filter(Boolean);
      const titleWithoutYear = String(result.title || "").replace(/\s*\(\d{4}\)\s*$/, "");
      const cleanResult = cleanText(result.title);
      const cleanResultNoYear = cleanText(titleWithoutYear);
      const cleanOriginalResult = cleanText(result.original_title);
      const cleanSlug = cleanText(String(result.slug || "").replace(/-/g, " "));
      let score = 0;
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
      const seen = /* @__PURE__ */ new Set();
      const queries = [];
      function add(q) {
        if (!q) return;
        const clean = String(q).trim();
        const key = clean.toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        queries.push(clean);
      }
      add(title);
      add(originalTitle);
      for (const t of [title, originalTitle]) {
        if (!t) continue;
        const colonIdx = t.indexOf(":");
        if (colonIdx > 2) add(t.substring(0, colonIdx));
        const dashIdx = t.indexOf(" - ");
        if (dashIdx > 2) add(t.substring(0, dashIdx));
        if (/\bII\b/i.test(t)) add(t.replace(/\bII\b/gi, "2"));
        if (/\b2\b/.test(t)) add(t.replace(/\b2\b/g, "II"));
      }
      for (const extra of extraTitles) {
        add(extra);
        const colonIdx = String(extra || "").indexOf(":");
        if (colonIdx > 2) add(String(extra).substring(0, colonIdx));
      }
      return queries;
    }
    function search(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, userAgent, signal, extraTitles = []) {
        const queries = buildSearchQueries(title, originalTitle, extraTitles);
        function runQuery(query) {
          return __async(this, null, function* () {
            var _a;
            const url = new URL(`${API_URL}/search`);
            url.searchParams.set("postType", "any");
            url.searchParams.set("q", query);
            url.searchParams.set("postsPerPage", "10");
            try {
              const { res, data } = yield fetchJsonWithTimeout(url.toString(), {
                headers: { "User-Agent": userAgent, "Accept": "application/json" },
                signal
              }, SEARCH_TIMEOUT_MS);
              if (!res.ok) return null;
              const posts = Array.isArray((_a = data == null ? void 0 : data.data) == null ? void 0 : _a.posts) ? data.data.posts : [];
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
          });
        }
        return raceTitleSearches(queries.slice(0, MAX_PARALLEL_QUERIES), runQuery);
      });
    }
    function getEpisodePostId(seriesId, season, episode, userAgent, signal) {
      return __async(this, null, function* () {
        var _a;
        if (!seriesId || !season || !episode) return null;
        const url = new URL(`${API_URL}/single/episodes/list`);
        url.searchParams.set("_id", seriesId);
        url.searchParams.set("season", season);
        url.searchParams.set("page", "1");
        url.searchParams.set("postsPerPage", "80");
        try {
          const { res, data } = yield fetchJsonWithTimeout(url.toString(), {
            headers: { "User-Agent": userAgent, "Accept": "application/json" },
            signal
          }, EPISODES_TIMEOUT_MS);
          if (!res.ok) return null;
          const posts = Array.isArray((_a = data == null ? void 0 : data.data) == null ? void 0 : _a.posts) ? data.data.posts : [];
          const match = posts.find((post) => String(post.episode_number || post.episode) === String(episode));
          return (match == null ? void 0 : match._id) || null;
        } catch (error) {
          console.warn(`LaMovie: Episode lookup failed for ${seriesId} S${season}E${episode}: ${error.message}`);
          return null;
        }
      });
    }
    function isVoeUrl(url) {
      try {
        const host = new URL(url).hostname.toLowerCase();
        return /(^|\.)voe(?:-?un-?bl?o?ck)?\.[a-z]{2,}$/i.test(host);
      } catch (e) {
        return false;
      }
    }
    function isDoodUrl(url) {
      try {
        const host = new URL(url).hostname.toLowerCase();
        return host.includes("dsvplay.com") || host.includes("dood");
      } catch (e) {
        return false;
      }
    }
    function isDummyEmbed(url) {
      if (!url || typeof url !== "string") return true;
      if (/^magnet:/i.test(url)) return true;
      if (url.includes("lamovie.org/embed.html")) return true;
      if (!url.startsWith("http://") && !url.startsWith("https://")) return true;
      return false;
    }
    function extractCandidates(playerData) {
      var _a, _b;
      const rawEmbeds = Array.isArray((_a = playerData == null ? void 0 : playerData.data) == null ? void 0 : _a.embeds) ? playerData.data.embeds : [];
      const rawDownloads = Array.isArray((_b = playerData == null ? void 0 : playerData.data) == null ? void 0 : _b.downloads) ? playerData.data.downloads : [];
      const candidates = [];
      const seenUrls = /* @__PURE__ */ new Set();
      function addCandidate(url, server, lang, quality) {
        if (!url || seenUrls.has(url)) return;
        seenUrls.add(url);
        candidates.push({ url, server, lang, quality });
      }
      for (const embed of rawEmbeds) {
        if ((embed == null ? void 0 : embed.url) && !isDummyEmbed(embed.url)) {
          addCandidate(
            embed.url,
            embed.server || "Online",
            embed.lang || "Latino",
            embed.quality || "Full HD"
          );
        }
      }
      for (const dl of rawDownloads) {
        const dlUrl = dl == null ? void 0 : dl.url;
        if (!dlUrl) continue;
        if (isVoeUrl(dlUrl)) {
          const cleaned = dlUrl.replace(/\/download\/?$/, "");
          addCandidate(cleaned, "VOE", dl.lang || "Latino", dl.quality || "1080p");
        } else if (isDoodUrl(dlUrl)) {
          const cleaned = dlUrl.replace(/\/d\//, "/e/");
          addCandidate(cleaned, "Doodstream", dl.lang || "Latino", dl.quality || "HD");
        }
      }
      return candidates;
    }
    function scrape(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, season, episode, options = {}) {
        const { signal, extraTitles = [] } = options;
        const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        try {
          const match = yield search(title, originalTitle, year, type, userAgent, signal, extraTitles);
          if (!match) {
            console.log(`LaMovie: No matching content found for "${title}"`);
            return [];
          }
          let postId = match._id;
          if (type === "series") {
            postId = yield getEpisodePostId(match._id, season, episode, userAgent, signal);
            if (!postId) {
              console.log(`LaMovie: No episode found for "${title}" S${season}E${episode}`);
              return [];
            }
          }
          const playerUrl = new URL(`${API_URL}/player`);
          playerUrl.searchParams.set("postId", postId);
          playerUrl.searchParams.set("demo", "0");
          const { res: playerRes, data: playerData } = yield fetchJsonWithTimeout(playerUrl.toString(), {
            headers: { "User-Agent": userAgent, "Accept": "application/json", "Referer": BASE_URL },
            signal
          }, PLAYER_TIMEOUT_MS);
          if (!playerRes.ok) return [];
          const candidates = extractCandidates(playerData);
          console.log(`LaMovie: Found ${candidates.length} candidate(s) for ${match.title}`);
          if (candidates.length === 0) return [];
          return yield mapWithConcurrency(candidates, PLAYER_CONCURRENCY, (candidate, index) => __async(null, null, function* () {
            const resolvedUrl = yield unpacker.resolvePlayerStream(candidate.url, userAgent, BASE_URL, { signal });
            if (!resolvedUrl) return null;
            const titleParts = [
              "\u{1F1F2}\u{1F1FD}",
              candidate.lang || "Latino",
              candidate.quality || candidate.server || `Opcion ${index + 1}`
            ].filter(Boolean);
            return {
              name: "LaMovie",
              title: titleParts.join(" ").trim(),
              url: resolvedUrl,
              behaviorHints: {
                notWebReady: true,
                proxyHeaders: {
                  request: {
                    "User-Agent": userAgent,
                    "Referer": candidate.url
                  }
                }
              }
            };
          }));
        } catch (error) {
          console.error(`LaMovie scrape error for "${title}":`, error.message);
          return [];
        }
      });
    }
    module2.exports = { scrape };
  }
});

// src/scrapers/embed69.js
var require_embed69 = __commonJS({
  "src/scrapers/embed69.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var crypto = require_crypto();
    var { fetchTextWithTimeout, fetchJsonWithTimeout } = require_http();
    var unpacker = require_unpacker();
    var { mapWithConcurrency } = require_common();
    var _a;
    var TMDB_API_KEY = typeof process !== "undefined" && ((_a = process.env) == null ? void 0 : _a.TMDB_API_KEY) || "af3fa2d2239e9d0e6c04a1076d3df76f";
    var BASE_URL = "https://embed69.org";
    var DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    var EMBED_RESOLVE_CONCURRENCY = 2;
    var MAX_POW_ATTEMPTS = 5e5;
    var MAX_POW_MS = 3e3;
    function yieldEventLoop() {
      return new Promise((resolve) => setTimeout(resolve, 0));
    }
    function cleanQualityLabel(quality) {
      const value = String(quality || "").trim();
      return /^\d{3,4}p$/i.test(value) || /^(4k|2160p|1080p|720p|480p|360p)$/i.test(value) ? value : "";
    }
    function toInternalStream(raw) {
      if (!raw || !raw.url) return null;
      const headers = raw.headers && Object.keys(raw.headers).length > 0 ? raw.headers : null;
      const quality = cleanQualityLabel(raw.quality);
      const label = ["\u{1F1F2}\u{1F1FD} Latino", quality, raw.servername].filter(Boolean).join(" ").trim();
      return {
        name: "Embed69",
        title: label || raw.title || "Embed69",
        url: raw.url,
        behaviorHints: __spreadValues({
          notWebReady: true
        }, headers ? { proxyHeaders: { request: headers } } : {})
      };
    }
    function resolveImdbId(tmdbId, type, signal) {
      return __async(this, null, function* () {
        if (!tmdbId) return null;
        const tmdbType = type === "series" ? "tv" : "movie";
        const url = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`;
        try {
          const { res, data } = yield fetchJsonWithTimeout(url, { signal }, 3500);
          return res.ok && (data == null ? void 0 : data.imdb_id) ? data.imdb_id : null;
        } catch (e) {
          return null;
        }
      });
    }
    function solvePow(challenge, difficulty, salt) {
      return __async(this, null, function* () {
        const prefix = "0".repeat(difficulty);
        const deadline = Date.now() + MAX_POW_MS;
        let nonce = 0;
        while (nonce < MAX_POW_ATTEMPTS) {
          const hash = crypto.createHash("sha256").update(challenge + nonce).digest("hex");
          if (hash.startsWith(prefix)) {
            const key = crypto.createHash("sha256").update(challenge + nonce + salt).digest();
            return { nonce, key };
          }
          nonce++;
          if ((nonce & 1023) === 0) {
            if (Date.now() > deadline) {
              console.warn(`Embed69: PoW (difficulty ${difficulty}) timed out after ${nonce} nonces.`);
              return null;
            }
            yield yieldEventLoop();
          }
        }
        return null;
      });
    }
    function deriveLinkKey(html) {
      return __async(this, null, function* () {
        var _a2, _b, _c, _d, _e;
        const linkChallenge = (_a2 = html.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)) == null ? void 0 : _a2[1];
        const linkSalt = (_b = html.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/)) == null ? void 0 : _b[1];
        if (linkChallenge && linkSalt) {
          return crypto.createHash("sha256").update(linkChallenge + linkSalt).digest();
        }
        const powChallenge = (_c = html.match(/POW_CHALLENGE\s*=\s*'([^']+)'/)) == null ? void 0 : _c[1];
        const powDifficulty = parseInt((_d = html.match(/POW_DIFFICULTY\s*=\s*(\d+)/)) == null ? void 0 : _d[1], 10);
        const powSalt = (_e = html.match(/POW_SALT\s*=\s*'([^']+)'/)) == null ? void 0 : _e[1];
        if (!powChallenge || !powSalt || isNaN(powDifficulty)) return null;
        const solved = yield solvePow(powChallenge, powDifficulty, powSalt);
        return solved ? solved.key : null;
      });
    }
    function decryptAesLink(encryptedBase64, keyBuffer) {
      return __async(this, null, function* () {
        var _a2, _b;
        try {
          const raw = import_buffer.Buffer.from(encryptedBase64, "base64");
          const iv = raw.subarray(0, 16);
          const ciphertext = raw.subarray(16);
          const subtle = ((_a2 = globalThis.crypto) == null ? void 0 : _a2.subtle) || typeof crypto !== "undefined" && ((_b = crypto.webcrypto) == null ? void 0 : _b.subtle);
          if (subtle) {
            const cryptoKey = yield subtle.importKey(
              "raw",
              keyBuffer,
              { name: "AES-CBC" },
              false,
              ["decrypt"]
            );
            const decryptedBuf = yield subtle.decrypt(
              { name: "AES-CBC", iv },
              cryptoKey,
              ciphertext
            );
            return import_buffer.Buffer.from(decryptedBuf).toString("utf8").replace(/`/g, "").trim();
          }
          const decipher = crypto.createDecipheriv("aes-256-cbc", keyBuffer, iv);
          return import_buffer.Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8").replace(/`/g, "").trim();
        } catch (err) {
          console.error("Embed69 decryptAesLink error:", err.message);
          return null;
        }
      });
    }
    function scoreServer(serverName) {
      const s = String(serverName || "").toLowerCase();
      if (s.includes("voe")) return 1;
      if (s.includes("vidhide") || s.includes("morencius") || s.includes("dintezuvio")) return 2;
      if (s.includes("streamwish") || s.includes("hlswish") || s.includes("hglink")) return 5;
      if (s.includes("filemoon") || s.includes("dood")) return 9;
      return 4;
    }
    function scrape(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, season, episode, options = {}) {
        var _a2;
        const { tmdbId, imdbId: initialImdb, signal } = options;
        if (!tmdbId && !initialImdb) {
          console.warn("Embed69: No TMDB ID or IMDb ID available; skipping.");
          return [];
        }
        const userAgent = DEFAULT_USER_AGENT;
        try {
          const imdbId = initialImdb || (yield resolveImdbId(tmdbId, type, signal));
          if (!imdbId) {
            console.warn(`Embed69: No IMDb ID resolved for TMDB ${tmdbId}`);
            return [];
          }
          const epSuffix = type === "series" ? `-${parseInt(season, 10)}x${String(episode).padStart(2, "0")}` : "";
          const pageUrl = `${BASE_URL}/f/${imdbId}${epSuffix}`;
          const { res, text: html } = yield fetchTextWithTimeout(pageUrl, {
            headers: {
              "User-Agent": userAgent,
              "Referer": "https://sololatino.net/",
              "Accept": "text/html,application/xhtml+xml"
            },
            signal
          }, 5e3);
          console.log(`Embed69 page status for ${imdbId}:`, res.status, "HTML length:", html == null ? void 0 : html.length);
          if (!res.ok || !html) return [];
          const dataLinkMatch = (_a2 = html.match(new RegExp("let\\s+dataLink\\s*=\\s*(\\[.+?\\]);", "s"))) == null ? void 0 : _a2[1];
          const key = yield deriveLinkKey(html);
          if (!key || !dataLinkMatch) {
            console.log("Embed69: could not derive the link key or find dataLink in HTML");
            return [];
          }
          const powResult = { key };
          let dataLink;
          try {
            dataLink = JSON.parse(dataLinkMatch);
          } catch (e) {
            return [];
          }
          const tracks = {};
          for (const t of dataLink) {
            if (t.video_language) tracks[t.video_language] = t;
          }
          const chosenTrack = tracks["LAT"] || tracks["SUB"] || tracks["ESP"] || dataLink[0];
          if (!chosenTrack || !Array.isArray(chosenTrack.sortedEmbeds)) {
            return [];
          }
          const langLabel = chosenTrack.video_language === "ESP" ? "Castellano" : chosenTrack.video_language === "SUB" ? "Subtitulado" : "Latino";
          const candidates = [];
          const seenUrls = /* @__PURE__ */ new Set();
          for (const embed of chosenTrack.sortedEmbeds) {
            if (!embed.link || embed.servername === "download") continue;
            const decryptedUrl = yield decryptAesLink(embed.link, powResult.key);
            if (decryptedUrl && /^https?:\/\//i.test(decryptedUrl) && !seenUrls.has(decryptedUrl)) {
              seenUrls.add(decryptedUrl);
              candidates.push({
                url: decryptedUrl,
                server: embed.servername,
                score: scoreServer(embed.servername)
              });
            }
          }
          candidates.sort((a, b) => a.score - b.score);
          const toResolve = candidates.slice(0, 2);
          console.log(`Embed69: Found ${candidates.length} candidates. Resolving top ${toResolve.length}:`, toResolve.map((c) => c.server));
          const streams = yield mapWithConcurrency(toResolve, EMBED_RESOLVE_CONCURRENCY, (candidate) => __async(null, null, function* () {
            try {
              const resolvedUrl = yield unpacker.resolvePlayerStream(candidate.url, userAgent, BASE_URL, { signal });
              console.log(`Embed69 resolved ${candidate.server}:`, resolvedUrl ? resolvedUrl.slice(0, 80) : "null");
              if (!resolvedUrl) return null;
              const serverDisplay = candidate.server ? candidate.server.toUpperCase() : "Online";
              return {
                name: "Embed69",
                title: `\u{1F1F2}\u{1F1FD} ${langLabel} ${serverDisplay}`,
                url: resolvedUrl,
                __score: candidate.score,
                behaviorHints: {
                  notWebReady: true,
                  proxyHeaders: {
                    request: {
                      "User-Agent": userAgent,
                      "Referer": candidate.url
                    }
                  }
                }
              };
            } catch (err) {
              return null;
            }
          }));
          return streams.filter(Boolean).sort((a, b) => (a.__score || 5) - (b.__score || 5)).map((_b) => {
            var _c = _b, { __score } = _c, s = __objRest(_c, ["__score"]);
            return s;
          });
        } catch (error) {
          console.error(`Embed69 scrape error for tmdbId ${tmdbId}:`, error.message);
          return [];
        }
      });
    }
    module2.exports = {
      scrape,
      deriveLinkKey,
      __test: { cleanQualityLabel, toInternalStream, solvePow, decryptAesLink, scoreServer, deriveLinkKey }
    };
  }
});

// src/scrapers/pelispedia.js
var require_pelispedia = __commonJS({
  "src/scrapers/pelispedia.js"(exports2, module2) {
    init_process();
    init_buffer_global();
    var crypto = require_crypto();
    var { fetchTextWithTimeout, fetchJsonWithTimeout } = require_http();
    var unpacker = require_unpacker();
    var { mapWithConcurrency } = require_common();
    var { deriveLinkKey } = require_embed69();
    var _a;
    var TMDB_API_KEY = typeof process !== "undefined" && ((_a = process.env) == null ? void 0 : _a.TMDB_API_KEY) || "af3fa2d2239e9d0e6c04a1076d3df76f";
    var BASE_URL = "https://pelispedia.mov";
    var DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    var EMBED_RESOLVE_CONCURRENCY = 2;
    var MAX_POW_ATTEMPTS = 5e5;
    var MAX_POW_MS = 3e3;
    function yieldEventLoop() {
      return new Promise((resolve) => setTimeout(resolve, 0));
    }
    function cleanQualityLabel(quality) {
      const value = String(quality || "").trim();
      return /^\d{3,4}p$/i.test(value) || /^(4k|2160p|1080p|720p|480p|360p)$/i.test(value) ? value : "";
    }
    function toInternalStream(raw) {
      if (!raw || !raw.url) return null;
      const headers = raw.headers && Object.keys(raw.headers).length > 0 ? raw.headers : null;
      const quality = cleanQualityLabel(raw.quality);
      const label = ["\u{1F1F2}\u{1F1FD} Latino", quality, raw.servername].filter(Boolean).join(" ").trim();
      return {
        name: "PelisPedia",
        title: label || raw.title || "PelisPedia",
        url: raw.url,
        behaviorHints: __spreadValues({
          notWebReady: true
        }, headers ? { proxyHeaders: { request: headers } } : {})
      };
    }
    function resolveImdbId(tmdbId, type, signal) {
      return __async(this, null, function* () {
        if (!tmdbId) return null;
        const tmdbType = type === "series" ? "tv" : "movie";
        const url = `https://api.themoviedb.org/3/${tmdbType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`;
        try {
          const { res, data } = yield fetchJsonWithTimeout(url, { signal }, 3500);
          return res.ok && (data == null ? void 0 : data.imdb_id) ? data.imdb_id : null;
        } catch (e) {
          return null;
        }
      });
    }
    function solvePow(challenge, difficulty, salt) {
      return __async(this, null, function* () {
        const prefix = "0".repeat(difficulty);
        const deadline = Date.now() + MAX_POW_MS;
        let nonce = 0;
        while (nonce < MAX_POW_ATTEMPTS) {
          const hash = crypto.createHash("sha256").update(challenge + nonce).digest("hex");
          if (hash.startsWith(prefix)) {
            const key = crypto.createHash("sha256").update(challenge + nonce + salt).digest();
            return { nonce, key };
          }
          nonce++;
          if ((nonce & 1023) === 0) {
            if (Date.now() > deadline) {
              console.warn(`PelisPedia: PoW (difficulty ${difficulty}) timed out after ${nonce} nonces.`);
              return null;
            }
            yield yieldEventLoop();
          }
        }
        return null;
      });
    }
    function decryptAesLink(encryptedBase64, keyBuffer) {
      return __async(this, null, function* () {
        var _a2, _b;
        try {
          const raw = import_buffer.Buffer.from(encryptedBase64, "base64");
          const iv = raw.subarray(0, 16);
          const ciphertext = raw.subarray(16);
          const subtle = ((_a2 = globalThis.crypto) == null ? void 0 : _a2.subtle) || typeof crypto !== "undefined" && ((_b = crypto.webcrypto) == null ? void 0 : _b.subtle);
          if (subtle) {
            const cryptoKey = yield subtle.importKey(
              "raw",
              keyBuffer,
              { name: "AES-CBC" },
              false,
              ["decrypt"]
            );
            const decryptedBuf = yield subtle.decrypt(
              { name: "AES-CBC", iv },
              cryptoKey,
              ciphertext
            );
            return import_buffer.Buffer.from(decryptedBuf).toString("utf8").replace(/`/g, "").trim();
          }
          const decipher = crypto.createDecipheriv("aes-256-cbc", keyBuffer, iv);
          return import_buffer.Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        } catch (err) {
          console.error("PelisPedia decryptAesLink error:", err.message);
          return null;
        }
      });
    }
    function scoreServer(serverName) {
      const s = String(serverName || "").toLowerCase();
      if (s.includes("voe")) return 1;
      if (s.includes("vidhide") || s.includes("morencius") || s.includes("dintezuvio")) return 2;
      if (s.includes("streamwish") || s.includes("hlswish") || s.includes("hglink")) return 5;
      if (s.includes("filemoon") || s.includes("dood")) return 9;
      return 4;
    }
    function scrape(_0, _1, _2, _3, _4, _5) {
      return __async(this, arguments, function* (title, originalTitle, year, type, season, episode, options = {}) {
        var _a2;
        const { tmdbId, imdbId: initialImdb, signal } = options;
        if (!tmdbId && !initialImdb) {
          console.warn("PelisPedia: No TMDB ID or IMDb ID available; skipping.");
          return [];
        }
        const userAgent = DEFAULT_USER_AGENT;
        try {
          const imdbId = initialImdb || (yield resolveImdbId(tmdbId, type, signal));
          if (!imdbId) {
            console.warn(`PelisPedia: No IMDb ID resolved for TMDB ${tmdbId}`);
            return [];
          }
          const epSuffix = type === "series" ? `-${parseInt(season, 10)}x${String(episode).padStart(2, "0")}` : "";
          const pageUrl = `${BASE_URL}/vidurl/${imdbId}${epSuffix}/`;
          const { res, text: html } = yield fetchTextWithTimeout(pageUrl, {
            headers: {
              "User-Agent": userAgent,
              "Referer": `${BASE_URL}/`,
              "Accept": "text/html,application/xhtml+xml"
            },
            signal
          }, 5e3);
          console.log(`PelisPedia page status for ${imdbId}:`, res.status, "HTML length:", html == null ? void 0 : html.length);
          if (!res.ok || !html) return [];
          const dataLinkMatch = (_a2 = html.match(new RegExp("let\\s+dataLink\\s*=\\s*(\\[.+?\\]);", "s"))) == null ? void 0 : _a2[1];
          const key = yield deriveLinkKey(html);
          if (!key || !dataLinkMatch) {
            console.log("PelisPedia: could not derive the link key or find dataLink in HTML");
            return [];
          }
          const powResult = { key };
          let dataLink;
          try {
            dataLink = JSON.parse(dataLinkMatch);
          } catch (e) {
            return [];
          }
          const tracks = {};
          for (const t of dataLink) {
            if (t.video_language) tracks[t.video_language] = t;
          }
          const chosenTrack = tracks["LAT"] || tracks["SUB"] || tracks["ESP"] || dataLink[0];
          if (!chosenTrack || !Array.isArray(chosenTrack.sortedEmbeds)) {
            return [];
          }
          const langLabel = chosenTrack.video_language === "ESP" ? "Castellano" : chosenTrack.video_language === "SUB" ? "Subtitulado" : "Latino";
          const candidates = [];
          const seenUrls = /* @__PURE__ */ new Set();
          for (const embed of chosenTrack.sortedEmbeds) {
            if (!embed.link || embed.servername === "download") continue;
            const decryptedUrl = yield decryptAesLink(embed.link, powResult.key);
            if (decryptedUrl && /^https?:\/\//i.test(decryptedUrl) && !seenUrls.has(decryptedUrl)) {
              seenUrls.add(decryptedUrl);
              candidates.push({
                url: decryptedUrl,
                servername: embed.servername || "",
                quality: cleanQualityLabel(embed.quality)
              });
            }
          }
          if (candidates.length === 0) return [];
          candidates.sort((a, b) => scoreServer(a.servername) - scoreServer(b.servername));
          const topCandidates = candidates.slice(0, 3);
          console.log(`PelisPedia: Found ${candidates.length} candidates. Resolving top ${topCandidates.length}:`, topCandidates.map((c) => c.servername));
          const resolved = yield mapWithConcurrency(topCandidates, EMBED_RESOLVE_CONCURRENCY, (candidate) => __async(null, null, function* () {
            try {
              const streamUrl = yield unpacker.resolvePlayerStream(
                candidate.url,
                userAgent,
                pageUrl,
                { signal }
              );
              if (!streamUrl) return null;
              const serverTag = candidate.servername ? ` ${candidate.servername.toUpperCase()}` : "";
              const qualityTag = candidate.quality ? ` \u2022 ${candidate.quality}` : "";
              const title2 = `\u{1F1F2}\u{1F1FD} ${langLabel}${serverTag}${qualityTag}`.trim();
              let proxyHeaders = {
                "User-Agent": userAgent
              };
              try {
                const streamHost = new URL(streamUrl).hostname.toLowerCase();
                if (streamHost.includes("cloudwindow-route") || streamHost.includes("voe")) {
                  proxyHeaders.Referer = candidate.url;
                }
              } catch (e) {
              }
              return {
                name: "PelisPedia",
                title: title2,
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
          }));
          return resolved.filter(Boolean);
        } catch (error) {
          console.error(`PelisPedia scrape error for "${title}":`, error.message);
          return [];
        }
      });
    }
    module2.exports = {
      scrape,
      __test: {
        solvePow,
        decryptAesLink,
        toInternalStream,
        scoreServer
      }
    };
  }
});

// build/entries/flax.js
init_process();
init_buffer_global();
var okru = require_okru();
var { createProvider } = require_runtime();
function runOkru(_0) {
  return __async(this, arguments, function* ({ type, season, episode, info }) {
    const base = info.imdbId || `tmdb:${info.tmdbId}`;
    const id = type === "series" && season != null && episode != null ? `${base}:${season}:${episode}` : base;
    const { streams } = yield okru.handleStream(type, id, "", true);
    return streams;
  });
}
module.exports = {
  getStreams: createProvider("FLAX Latino", [
    { label: "SoloLatino", scrape: require_sololatino().scrape },
    { label: "Cinecalidad", scrape: require_cinecalidad().scrape },
    { label: "LaMovie", scrape: require_lamovie().scrape },
    { label: "Embed69", scrape: require_embed69().scrape },
    { label: "PelisPedia", scrape: require_pelispedia().scrape },
    { label: "OK.ru", run: runOkru, template: false }
  ])
};
