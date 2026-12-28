/* search_core.js — pure client-side search, filter and URL-param logic.
 *
 * No DOM APIs and no dependencies. Loaded as a plain browser <script> it attaches
 * `window.GyattSearchCore`; in Node it sets `module.exports`. See docs/sitegen.md
 * for the index schema and URL vocabulary.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) {
    root.GyattSearchCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var VERSION = '1.0.0';
  var SEARCH_SCHEMA = 'gyatt-search-index-1';
  var PARAM_KEYS = ['q', 'type', 'source', 'trust', 'system'];
  var FILTER_KEYS = ['type', 'source', 'trust', 'system'];
  var TRUST_FILTERS = ['verified', 'unverified', 'partial', 'complete', 'clipped', 'not-clipped'];
  var SELECT_KINDS = {
    wire: true,
    component: true,
    internal: true,
    connector: true,
    ground: true,
    splice: true,
    offpage: true,
    label: true
  };
  var TYPE_ORDER = {
    circuit: 0,
    supplement: 1,
    component: 2,
    internal: 3,
    connector: 4,
    'wire-colour': 5,
    'reference-table': 6,
    'tap-point': 7,
    'guidance-symptom': 8,
    'guidance-procedure': 9,
    'guidance-recipe': 10
  };

  function asString(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  /** Lowercase, strip diacritics and collapse punctuation/whitespace for matching. */
  function normalizeText(value) {
    var s = asString(value);
    try {
      if (typeof s.normalize === 'function') s = s.normalize('NFKD');
    } catch (e) { /* ignore */ }
    s = s.replace(/[\u0300-\u036f]/g, '');
    s = s.toLowerCase();
    s = s.replace(/[\u2010-\u2015\u2212]/g, ' ');
    s = s.replace(/[^a-z0-9]+/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  /**
   * Split a query into normalised terms; all terms must match (AND).
   * Each whitespace-delimited chunk is normalised as a phrase so punctuation
   * queries such as "B/R" or "X-11" stay together ("b r", "x 11") while
   * "cooling fan" remains two independent AND terms.
   */
  function tokenizeQuery(query) {
    var raw = asString(query).trim();
    if (!raw) return [];
    var chunks = raw.split(/\s+/);
    var out = [];
    for (var i = 0; i < chunks.length; i++) {
      var term = normalizeText(chunks[i]);
      if (term && out.indexOf(term) === -1) out.push(term);
    }
    return out;
  }

  function termMatchesFull(full, term) {
    if (term.length <= 1) {
      return (' ' + full + ' ').indexOf(' ' + term + ' ') !== -1;
    }
    return full.indexOf(term) !== -1;
  }

  function decodeComponent(value) {
    var s = asString(value).replace(/\+/g, ' ');
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  function queryText(input) {
    if (input && typeof input === 'object' && typeof input.toString === 'function' &&
        typeof input.get === 'function') {
      input = input.toString();
    }
    var s = asString(input);
    var qpos = s.indexOf('?');
    if (qpos !== -1) s = s.slice(qpos + 1);
    var hash = s.indexOf('#');
    if (hash !== -1) s = s.slice(0, hash);
    return s;
  }

  function parsePairs(input) {
    var text = queryText(input);
    var pairs = Object.create(null);
    if (!text) return pairs;
    var chunks = text.split('&');
    for (var i = 0; i < chunks.length; i++) {
      var chunk = chunks[i];
      if (!chunk) continue;
      var eq = chunk.indexOf('=');
      var rawKey = eq === -1 ? chunk : chunk.slice(0, eq);
      var rawVal = eq === -1 ? '' : chunk.slice(eq + 1);
      var key = decodeComponent(rawKey);
      if (key && !Object.prototype.hasOwnProperty.call(pairs, key)) {
        pairs[key] = decodeComponent(rawVal);
      }
    }
    return pairs;
  }

  /** Parse ?q=&type=&source=&trust=&system= from a query string or URL. */
  function parseParams(input) {
    var pairs = parsePairs(input);
    var state = {
      q: asString(pairs.q).trim(),
      type: asString(pairs.type).trim().toLowerCase(),
      source: asString(pairs.source).trim().toLowerCase(),
      trust: asString(pairs.trust).trim().toLowerCase(),
      system: asString(pairs.system).trim().toLowerCase()
    };
    return state;
  }

  /** Serialise search state to a query string (without leading '?'). */
  function serializeParams(state) {
    state = state || {};
    var parts = [];
    for (var i = 0; i < PARAM_KEYS.length; i++) {
      var key = PARAM_KEYS[i];
      var value = asString(state[key]).trim();
      if (!value) continue;
      if (key !== 'q') value = value.toLowerCase();
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    }
    return parts.join('&');
  }

  function buildSearchUrl(base, state) {
    var path = asString(base) || '';
    var qs = serializeParams(state);
    if (!qs) return path;
    var separator = path.indexOf('?') === -1 ? '?' : '&';
    return path + separator + qs;
  }

  function normalizeState(state) {
    state = state || {};
    return {
      q: asString(state.q).trim(),
      type: asString(state.type).trim().toLowerCase(),
      source: asString(state.source).trim().toLowerCase(),
      trust: asString(state.trust).trim().toLowerCase(),
      system: asString(state.system).trim().toLowerCase()
    };
  }

  function hasActiveFilters(state) {
    state = normalizeState(state);
    for (var i = 0; i < FILTER_KEYS.length; i++) {
      if (state[FILTER_KEYS[i]]) return true;
    }
    return false;
  }

  function entrySources(entry) {
    if (!entry) return [];
    if (Object.prototype.toString.call(entry.sources) === '[object Array]' && entry.sources.length) {
      return entry.sources;
    }
    var source = asString(entry.source);
    return source && source !== 'all' ? [source] : [];
  }

  function entrySystems(entry) {
    if (!entry) return [];
    if (Object.prototype.toString.call(entry.systems) === '[object Array]' && entry.systems.length) {
      return entry.systems;
    }
    var system = asString(entry.system);
    return system && system !== 'all' ? [system] : [];
  }

  function matchesTrust(entry, trust) {
    switch (trust) {
      case 'verified': return entry.verified === true;
      case 'unverified': return entry.verified === false;
      case 'partial': return entry.partial === true;
      case 'complete': return entry.partial === false;
      case 'clipped': return entry.clipped === true;
      case 'not-clipped': return entry.clipped === false;
      default: return false;
    }
  }

  /** Combine content type, source, trust and system filters with AND. */
  function matchesFilters(entry, state) {
    if (!entry) return false;
    state = normalizeState(state);
    if (state.type && asString(entry.type) !== state.type) return false;
    if (state.source && entrySources(entry).indexOf(state.source) === -1) return false;
    if (state.system && entrySystems(entry).indexOf(state.system) === -1) return false;
    if (state.trust && !matchesTrust(entry, state.trust)) return false;
    return true;
  }

  function prepareEntry(entry) {
    var identifiers = [
      entry.element_id,
      entry.code,
      entry.page_id,
      entry.id,
      entry.label,
      entry.subtype,
      entry.name,
      entry.rating,
      entry.part_of,
      entry.tap_id,
      entry.table_id,
      entry.kind,
      entry.symptom_id,
      entry.procedure_id,
      entry.recipe_id
    ];
    var identifierText = '';
    for (var i = 0; i < identifiers.length; i++) {
      if (identifiers[i] !== undefined && identifiers[i] !== null && identifiers[i] !== '') {
        identifierText += (identifierText ? ' ' : '') + identifiers[i];
      }
    }
    var fullText = [
      entry.text || '',
      entry.title || '',
      identifierText,
      entry.page_title || '',
      entry.page || ''
    ].join(' ');
    return {
      entry: entry,
      full: normalizeText(fullText),
      title: normalizeText(entry.title || ''),
      identifiers: normalizeText(identifierText),
      pageTitle: normalizeText(entry.page_title || ''),
      code: normalizeText(entry.code || ''),
      elementId: normalizeText(entry.element_id || ''),
      pageId: normalizeText(entry.page_id || ''),
      docId: normalizeText(entry.id || '')
    };
  }

  function scorePrepared(prepared, terms, normQuery) {
    if (!terms.length) return 0;
    var score = 0;
    var title = prepared.title;
    var identifiers = prepared.identifiers;
    if (normQuery) {
      if (prepared.code && prepared.code === normQuery) score += 1600;
      if (prepared.elementId && prepared.elementId === normQuery) score += 1400;
      if (prepared.pageId && prepared.pageId === normQuery) score += 1300;
      if (title && title === normQuery) score += 1200;
      else if (title && title.indexOf(normQuery) === 0) score += 600;
      else if (title && title.indexOf(normQuery) !== -1) score += 400;
      if (prepared.docId && prepared.docId === normQuery) score += 1000;
      else if (prepared.docId && prepared.docId.indexOf(normQuery) !== -1) score += 150;
    }
    var allInTitle = true;
    for (var i = 0; i < terms.length; i++) {
      var term = terms[i];
      var inTitle = title.indexOf(term) !== -1;
      if (inTitle) {
        score += 90;
        if (title.indexOf(term) === 0) score += 35;
      } else {
        allInTitle = false;
      }
      if (identifiers.indexOf(term) !== -1) score += 70;
      if (prepared.pageTitle && prepared.pageTitle.indexOf(term) !== -1) score += 30;
      if (prepared.full.indexOf(term) !== -1) score += 10;
    }
    if (allInTitle) score += 140;
    return score;
  }

  function compareMatches(a, b) {
    if (b.score !== a.score) return b.score - a.score;
    var ta = TYPE_ORDER[a.entry.type];
    var tb = TYPE_ORDER[b.entry.type];
    if (ta === undefined) ta = 99;
    if (tb === undefined) tb = 99;
    if (ta !== tb) return ta - tb;
    if (a.prepared.title !== b.prepared.title) {
      return a.prepared.title < b.prepared.title ? -1 : 1;
    }
    var ia = asString(a.entry.id);
    var ib = asString(b.entry.id);
    return ia < ib ? -1 : (ia > ib ? 1 : 0);
  }

  function createEngine(indexData) {
    indexData = indexData || {};
    var entries = Object.prototype.toString.call(indexData.entries) === '[object Array]'
      ? indexData.entries
      : [];
    var prepared = [];
    for (var i = 0; i < entries.length; i++) {
      if (entries[i] && typeof entries[i] === 'object') prepared.push(prepareEntry(entries[i]));
    }

    function search(state, options) {
      options = options || {};
      var normState = normalizeState(state);
      var terms = tokenizeQuery(normState.q);
      var normQuery = normalizeText(normState.q);
      var filters = {
        type: normState.type,
        source: normState.source,
        trust: normState.trust,
        system: normState.system
      };
      var matched = [];
      for (var i = 0; i < prepared.length; i++) {
        var item = prepared[i];
        if (!matchesFilters(item.entry, normState)) continue;
        if (terms.length) {
          var ok = true;
          for (var j = 0; j < terms.length; j++) {
            if (!termMatchesFull(item.full, terms[j])) { ok = false; break; }
          }
          if (!ok) continue;
        }
        var score = scorePrepared(item, terms, normQuery);
        matched.push({ entry: item.entry, score: score, prepared: item });
      }
      matched.sort(compareMatches);
      var total = matched.length;
      var limit = typeof options.limit === 'number' && options.limit > 0
        ? Math.floor(options.limit)
        : null;
      var sliced = limit !== null ? matched.slice(0, limit) : matched;
      var results = [];
      for (var k = 0; k < sliced.length; k++) {
        results.push({ entry: sliced[k].entry, score: sliced[k].score });
      }
      return {
        query: normState.q,
        filters: filters,
        tokens: terms,
        total: total,
        returned: results.length,
        results: results,
        browse: terms.length === 0,
        hasFilters: hasActiveFilters(normState)
      };
    }

    return {
      index: indexData,
      entries: entries,
      countEntries: function () { return entries.length; },
      search: search
    };
  }

  function searchIndex(indexData, state, options) {
    return createEngine(indexData).search(state, options);
  }

  function validateIndex(indexData) {
    var problems = [];
    if (!indexData || typeof indexData !== 'object') {
      return ['index is not an object'];
    }
    if (indexData.schema !== SEARCH_SCHEMA) {
      problems.push('unexpected schema: ' + asString(indexData.schema));
    }
    if (Object.prototype.toString.call(indexData.entries) !== '[object Array]') {
      problems.push('entries is not an array');
    }
    return problems;
  }

  function formatSelectParam(kind, id) {
    return encodeURIComponent(asString(kind)) + ':' + encodeURIComponent(asString(id));
  }

  function parseSelectParam(input) {
    var pairs = parsePairs(input);
    var raw = asString(pairs.select).trim();
    if (!raw) return null;
    var idx = raw.indexOf(':');
    if (idx <= 0) return null;
    var kind = raw.slice(0, idx).trim().toLowerCase();
    var id = raw.slice(idx + 1).trim();
    if (!SELECT_KINDS[kind] || !id) return null;
    return { kind: kind, id: id };
  }

  function buildDeepLink(pageUrl, kind, id) {
    var path = asString(pageUrl);
    var separator = path.indexOf('?') === -1 ? '?' : '&';
    return path + separator + 'select=' + formatSelectParam(kind, id);
  }

  return {
    VERSION: VERSION,
    SEARCH_SCHEMA: SEARCH_SCHEMA,
    PARAM_KEYS: PARAM_KEYS,
    FILTER_KEYS: FILTER_KEYS,
    TRUST_FILTERS: TRUST_FILTERS,
    SELECT_KINDS: SELECT_KINDS,
    normalizeText: normalizeText,
    tokenizeQuery: tokenizeQuery,
    parseParams: parseParams,
    serializeParams: serializeParams,
    buildSearchUrl: buildSearchUrl,
    normalizeState: normalizeState,
    hasActiveFilters: hasActiveFilters,
    entrySources: entrySources,
    entrySystems: entrySystems,
    matchesFilters: matchesFilters,
    validateIndex: validateIndex,
    createEngine: createEngine,
    searchIndex: searchIndex,
    formatSelectParam: formatSelectParam,
    parseSelectParam: parseSelectParam,
    buildDeepLink: buildDeepLink
  };
});
