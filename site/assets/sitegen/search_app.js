/* search_app.js — browser UI for the static library search page.
 *
 * Requires search_core.js (window.GyattSearchCore) loaded first. Fetches the
 * build-time JSON index, reads/writes the URL query string for bookmarkable
 * searches and renders accessible result cards with deep links to elements.
 */
(function () {
  'use strict';

  var PAGE_SIZE = 50;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  function el(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function labelMap(list) {
    var map = Object.create(null);
    (Array.isArray(list) ? list : []).forEach(function (item) {
      if (item && item.id !== undefined) map[String(item.id)] = String(item.label || item.id);
    });
    return map;
  }

  function badge(doc, text, kind, attrs) {
    var b = el(doc, 'span', 'badge badge-' + (kind || 'neutral'), text);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        b.setAttribute(key, String(attrs[key]));
      });
    }
    return b;
  }

  function trustBadges(doc, entry) {
    var wrap = el(doc, 'span', 'search-badges');
    if (!entry) return wrap;
    if (entry.type === 'circuit' || entry.type === 'supplement') {
      if (entry.source_label) {
        wrap.appendChild(badge(doc, entry.source_label, entry.canonical ? 'source' : 'neutral', {
          'data-source-set': entry.source || ''
        }));
      }
      if (entry.status) {
        wrap.appendChild(badge(doc, entry.status, entry.status === 'partial' ? 'partial' : 'complete', {
          'data-page-status': entry.status
        }));
      }
      wrap.appendChild(badge(
        doc,
        entry.verified ? 'verified: true' : 'verified: false',
        entry.verified ? 'verified' : 'unverified',
        { 'data-verified': entry.verified ? 'true' : 'false' }
      ));
      if (entry.clipped) wrap.appendChild(badge(doc, 'clipped', 'clipped', { 'data-clipped': 'true' }));
      if (entry.review) {
        var pass = String(entry.review).indexOf('PASS') === 0;
        wrap.appendChild(badge(doc, entry.review, pass ? 'review-pass' : 'review-fail'));
      }
      return wrap;
    }
    if (entry.type === 'wire-colour') {
      var sources = Array.isArray(entry.sources) ? entry.sources : [];
      sources.forEach(function (source) {
        wrap.appendChild(badge(
          doc,
          source === 'mitchell' ? 'Mitchell primary' : (source === 'lemon' ? 'LEMON supplement' : source),
          source === 'mitchell' ? 'source' : 'neutral',
          { 'data-source-set': source }
        ));
      });
      return wrap;
    }
    if (entry.type === 'reference-table') {
      if (entry.kind) {
        wrap.appendChild(badge(doc, 'kind: ' + entry.kind, 'neutral', { 'data-table-kind': entry.kind }));
      }
      return wrap;
    }
    if (entry.type === 'tap-point') {
      if (entry.source_label) {
        wrap.appendChild(badge(doc, entry.source_label, 'source', { 'data-source-set': entry.source || '' }));
      }
      var tapStatus = entry.tap_status || '';
      wrap.appendChild(badge(
        doc,
        'tap: ' + tapStatus,
        tapStatus === 'mapped' ? 'mapped' : 'unresolved',
        { 'data-tap-status': tapStatus }
      ));
      return wrap;
    }
    if (entry.type === 'guidance-symptom' || entry.type === 'guidance-procedure' || entry.type === 'guidance-recipe') {
      if (entry.source_label) {
        wrap.appendChild(badge(doc, entry.source_label, 'source', { 'data-source-set': entry.source || '' }));
      }
      if (entry.verified === true) {
        wrap.appendChild(badge(doc, 'published guidance', 'verified', { 'data-verified': 'true' }));
      }
      if (entry.safety_level) {
        wrap.appendChild(badge(
          doc,
          'safety: ' + entry.safety_level,
          'safety-' + entry.safety_level,
          { 'data-safety-level': entry.safety_level }
        ));
      }
      return wrap;
    }
    if (entry.source_label) {
      wrap.appendChild(badge(doc, entry.source_label, entry.canonical ? 'source' : 'neutral', {
        'data-source-set': entry.source || ''
      }));
    }
    if (entry.verified === true) wrap.appendChild(badge(doc, 'verified: true', 'verified'));
    else if (entry.verified === false) wrap.appendChild(badge(doc, 'verified: false', 'unverified'));
    if (entry.status) {
      wrap.appendChild(badge(doc, entry.status, entry.status === 'partial' ? 'partial' : 'complete'));
    }
    if (entry.clipped) wrap.appendChild(badge(doc, 'clipped', 'clipped'));
    return wrap;
  }

  function pageInfoFromEntries(entries) {
    var info = Object.create(null);
    (entries || []).forEach(function (entry) {
      if (entry && (entry.type === 'circuit' || entry.type === 'supplement') && entry.page_id) {
        info[String(entry.page_id)] = {
          title: String(entry.title || entry.page_id),
          url: String(entry.url || '')
        };
      }
    });
    return info;
  }

  function addContextLine(doc, card, entry, pageInfo) {
    if (!entry.page) return;
    var p = doc.createElement('p');
    p.className = 'search-result-context';
    var info = pageInfo[entry.page];
    if (info && info.url) {
      var a = el(doc, 'a', null, info.title);
      a.setAttribute('href', info.url);
      p.appendChild(a);
    } else {
      p.appendChild(doc.createTextNode(entry.page_title || entry.page));
    }
    p.appendChild(doc.createTextNode(' · '));
    p.appendChild(el(doc, 'code', null, entry.page));
    card.appendChild(p);
  }

  function renderWireColourCard(doc, entry, pageInfo, meta) {
    var card = doc.createElement('li');
    card.className = 'search-result search-result-wire-colour';
    card.setAttribute('data-entry-type', 'wire-colour');
    card.setAttribute('data-entry-id', String(entry.id || ''));
    card.setAttribute('data-code', String(entry.code || ''));

    var head = el(doc, 'div', 'search-result-head');
    var titleWrap = doc.createElement('h2');
    var swatch = el(doc, 'span', 'colour-swatch');
    swatch.style.background = entry.hex || '#cccccc';
    swatch.setAttribute('aria-hidden', 'true');
    titleWrap.appendChild(swatch);
    if (entry.url) {
      var link = el(doc, 'a', null, entry.title || entry.code);
      link.setAttribute('href', entry.url);
      titleWrap.appendChild(link);
    } else {
      titleWrap.appendChild(doc.createTextNode(String(entry.title || entry.code || '')));
    }
    head.appendChild(titleWrap);
    card.appendChild(head);

    var metaP = el(doc, 'p', 'search-result-meta');
    metaP.appendChild(el(doc, 'span', null, meta.typeLabel[entry.type] || entry.type));
    metaP.appendChild(doc.createTextNode(' · code '));
    metaP.appendChild(el(doc, 'code', null, entry.code || ''));
    if (entry.name) metaP.appendChild(doc.createTextNode(' · ' + entry.name));
    if (entry.hex) metaP.appendChild(doc.createTextNode(' · ' + entry.hex));
    card.appendChild(metaP);
    card.appendChild(trustBadges(doc, entry));

    var counts = el(
      doc,
      'p',
      'search-result-counts',
      (entry.occurrence_count || 0) + ' wire occurrence(s) across ' +
        (entry.page_count || 0) + ' page(s) · base ' + (entry.base_count || 0) +
        ', stripe ' + (entry.stripe_count || 0) + ' · ' + (entry.wire_count || 0) + ' wire(s)'
    );
    card.appendChild(counts);

    var occurrences = Array.isArray(entry.occurrences) ? entry.occurrences : [];
    if (!occurrences.length) {
      card.appendChild(el(doc, 'p', 'empty', 'No wires in this library use this legend colour.'));
      return card;
    }
    var details = doc.createElement('details');
    details.className = 'search-occurrences';
    var summary = doc.createElement('summary');
    summary.textContent = 'Pages and wires using ' + (entry.code || entry.name || '') +
      ' (' + occurrences.length + ')';
    details.appendChild(summary);
    var list = doc.createElement('ul');
    occurrences.forEach(function (occ) {
      var li = doc.createElement('li');
      var a = doc.createElement('a');
      a.setAttribute('href', String(occ.url || ''));
      var pinfo = pageInfo[occ.page];
      var pageTitle = pinfo ? pinfo.title : occ.page;
      a.textContent = pageTitle + ' · wire ' + occ.wire + (occ.role ? ' (' + occ.role + ')' : '');
      li.appendChild(a);
      list.appendChild(li);
    });
    details.appendChild(list);
    card.appendChild(details);
    return card;
  }

  function renderCard(doc, entry, pageInfo, meta) {
    if (entry.type === 'wire-colour') {
      return renderWireColourCard(doc, entry, pageInfo, meta);
    }
    var card = doc.createElement('li');
    card.className = 'search-result search-result-' + String(entry.type || 'entry');
    card.setAttribute('data-entry-type', String(entry.type || ''));
    card.setAttribute('data-entry-id', String(entry.id || ''));
    if (entry.page) card.setAttribute('data-page-id', String(entry.page));

    var head = el(doc, 'div', 'search-result-head');
    var h = doc.createElement('h2');
    if (entry.url) {
      var link = doc.createElement('a');
      link.setAttribute('href', String(entry.url));
      link.textContent = String(entry.title || entry.element_id || entry.page_id || entry.id || '');
      h.appendChild(link);
    } else {
      h.textContent = String(entry.title || entry.id || '');
    }
    head.appendChild(h);
    card.appendChild(head);

    var metaP = el(doc, 'p', 'search-result-meta');
    metaP.appendChild(el(doc, 'span', 'search-type', meta.typeLabel[entry.type] || entry.type || ''));
    if (entry.subtype) metaP.appendChild(doc.createTextNode(' · ' + entry.subtype));
    if (entry.element_id) {
      metaP.appendChild(doc.createTextNode(' · '));
      metaP.appendChild(el(doc, 'code', null, entry.element_id));
    }
    if (entry.page_id && entry.type !== 'component' && entry.type !== 'internal' && entry.type !== 'connector') {
      metaP.appendChild(doc.createTextNode(' · '));
      metaP.appendChild(el(doc, 'code', null, entry.page_id));
    }
    if (entry.label) metaP.appendChild(doc.createTextNode(' · label ' + entry.label));
    if (entry.rating) metaP.appendChild(doc.createTextNode(' · rating ' + entry.rating));
    if (entry.part_of) metaP.appendChild(doc.createTextNode(' · part of ' + entry.part_of));
    if (entry.axis) metaP.appendChild(doc.createTextNode(' · axis ' + entry.axis));
    if (entry.kind && entry.type === 'reference-table') metaP.appendChild(doc.createTextNode(' · ' + entry.kind));
    if (entry.tap_status) metaP.appendChild(doc.createTextNode(' · ' + entry.tap_status));
    if (entry.safety_level) metaP.appendChild(doc.createTextNode(' · safety ' + entry.safety_level));
    card.appendChild(metaP);

    if (entry.type === 'component' || entry.type === 'internal' || entry.type === 'connector') {
      addContextLine(doc, card, entry, pageInfo);
    }
    card.appendChild(trustBadges(doc, entry));
    return card;
  }

  ready(function () {
    var root = document.querySelector('[data-search-page]');
    if (!root) return;
    var core = window.GyattSearchCore;
    var form = document.querySelector('[data-search-form]');
    var input = document.querySelector('[data-search-input]');
    var statusEl = document.querySelector('[data-search-status]');
    var resultsEl = document.querySelector('[data-search-results]');
    var promptEl = document.querySelector('[data-search-prompt]');
    var moreBtn = document.querySelector('[data-search-more]');
    var clearLink = document.querySelector('[data-search-clear]');
    var filters = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-filter]'), function (node) {
      filters[node.getAttribute('data-filter')] = node;
    });
    var actionPath = root.getAttribute('data-search-action') || window.location.pathname;
    var indexUrl = root.getAttribute('data-index-url');
    if (!core || !form || !input || !statusEl || !resultsEl) return;
    if (!window.fetch) {
      statusEl.textContent = 'Search needs a browser with fetch(); serve this site over HTTP.';
      statusEl.classList.add('is-error');
      return;
    }

    var engine = null;
    var pageInfo = Object.create(null);
    var meta = { typeLabel: Object.create(null), sourceLabel: Object.create(null) };
    var limit = PAGE_SIZE;
    var currentState = core.parseParams(window.location.search);

    function readForm() {
      return core.normalizeState({
        q: input.value,
        type: filters.type ? filters.type.value : '',
        source: filters.source ? filters.source.value : '',
        trust: filters.trust ? filters.trust.value : '',
        system: filters.system ? filters.system.value : ''
      });
    }

    function writeForm(state) {
      state = core.normalizeState(state);
      input.value = state.q || '';
      ['type', 'source', 'trust', 'system'].forEach(function (key) {
        var node = filters[key];
        if (node) node.value = state[key] || '';
      });
    }

    function updateUrl(state, push) {
      if (!window.history || !window.history.replaceState) return;
      var url = core.buildSearchUrl(actionPath, state);
      if (push && window.history.pushState) window.history.pushState(null, '', url);
      else window.history.replaceState(null, '', url);
    }

    function setStatus(message, isError) {
      statusEl.textContent = String(message);
      statusEl.classList.toggle('is-error', !!isError);
    }

    function render(state, options) {
      options = options || {};
      if (!engine) return;
      currentState = core.normalizeState(state);
      if (options.syncForm !== false) writeForm(currentState);
      var result = engine.search(currentState, { limit: limit });
      clearNode(resultsEl);
      if (!result.query && !result.hasFilters) {
        if (promptEl) promptEl.hidden = false;
        setStatus('Type one or more words, or choose a filter to browse the library.');
        if (moreBtn) moreBtn.hidden = true;
        return;
      }
      if (promptEl) promptEl.hidden = true;

      var bits = [];
      if (result.query) bits.push('for "' + result.query + '"');
      if (result.hasFilters) {
        var active = [];
        ['type', 'source', 'trust', 'system'].forEach(function (key) {
          if (result.filters[key]) active.push(result.filters[key]);
        });
        if (active.length) bits.push('with filters: ' + active.join(', '));
      }
      var suffix = bits.length ? ' ' + bits.join(' ') : '';
      if (result.total === 0) {
        setStatus('No results' + suffix + '. Try fewer terms or clear a filter.', false);
      } else if (result.returned < result.total) {
        setStatus('Showing ' + result.returned + ' of ' + result.total + ' result(s)' + suffix + '.', false);
      } else {
        setStatus(result.total + (result.total === 1 ? ' result' : ' results') + suffix + '.', false);
      }

      var frag = document.createDocumentFragment();
      result.results.forEach(function (item) {
        frag.appendChild(renderCard(document, item.entry, pageInfo, meta));
      });
      resultsEl.appendChild(frag);
      if (moreBtn) {
        if (result.returned < result.total) {
          moreBtn.hidden = false;
          moreBtn.textContent = 'Show more results (' + Math.min(PAGE_SIZE, result.total - result.returned) + ' more)';
        } else {
          moreBtn.hidden = true;
        }
      }
    }

    function applyFromForm(push) {
      limit = PAGE_SIZE;
      var state = readForm();
      updateUrl(state, !!push);
      render(state, { syncForm: false });
    }

    form.addEventListener('submit', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      applyFromForm(true);
    });
    input.addEventListener('input', function () {
      limit = PAGE_SIZE;
      var state = readForm();
      updateUrl(state, false);
      render(state, { syncForm: false });
    });
    Object.keys(filters).forEach(function (key) {
      filters[key].addEventListener('change', function () { applyFromForm(false); });
    });
    if (moreBtn) {
      moreBtn.addEventListener('click', function () {
        limit += PAGE_SIZE;
        render(currentState, { syncForm: false });
      });
    }
    if (clearLink) {
      clearLink.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        var empty = { q: '', type: '', source: '', trust: '', system: '' };
        limit = PAGE_SIZE;
        writeForm(empty);
        updateUrl(empty, true);
        render(empty, { syncForm: false });
        input.focus();
      });
    }
    window.addEventListener('popstate', function () {
      limit = PAGE_SIZE;
      var state = core.parseParams(window.location.search);
      render(state);
    });

    writeForm(currentState);
    setStatus('Loading search index…');
    fetch(indexUrl)
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + indexUrl);
        return res.json();
      })
      .then(function (indexData) {
        var problems = core.validateIndex(indexData);
        if (problems.length) throw new Error(problems.join('; '));
        engine = core.createEngine(indexData);
        pageInfo = pageInfoFromEntries(indexData.entries);
        meta.typeLabel = labelMap(indexData.content_types);
        meta.sourceLabel = labelMap(indexData.sources);
        render(currentState);
      })
      .catch(function (err) {
        setStatus(
          'Could not load search index: ' + (err && err.message ? err.message : err) +
          ' (serve this site over HTTP).',
          true
        );
      });
  });
})();
