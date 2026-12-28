/* circuit.js — mounts the interactive wiring-diagram runtime on a public diagram page.
 *
 * Reads the prebuilt diagram.svg + model.json referenced by the stage's data attributes,
 * then calls window.GyattInteractive.mount with the vendored runtime. Navigation targets
 * that are built in this site library are opened; unbuilt targets show a clear message.
 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  function readJsonScript(id) {
    var el = document.getElementById(id);
    if (!el) return {};
    try {
      var parsed = JSON.parse(el.textContent || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function fetchText(url) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
      return res.text();
    });
  }

  function fetchJson(url) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
      return res.json();
    });
  }

  // Deep-link convention: ?select=<kind>:<element-id>, for example
  // ?select=wire:w1 or ?select=component:relay_box.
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

  function parseSelectParam(search) {
    var raw = '';
    var text = String(search || '');
    if (typeof URLSearchParams !== 'undefined') {
      try {
        raw = new URLSearchParams(text).get('select') || '';
      } catch (e) {
        raw = '';
      }
    }
    if (!raw) {
      var match = /[?&]select=([^&#]*)/.exec(text);
      if (match) {
        try {
          raw = decodeURIComponent(match[1].replace(/\+/g, ' '));
        } catch (e2) {
          raw = '';
        }
      }
    }
    raw = String(raw || '').trim();
    var split = raw.indexOf(':');
    if (split <= 0) return null;
    var kind = raw.slice(0, split).trim().toLowerCase();
    var id = raw.slice(split + 1).trim();
    if (!SELECT_KINDS[kind] || !id) return null;
    return { kind: kind, id: id };
  }

  function elementExists(model, kind, id) {
    var yaml = (model && model.yaml) || {};
    if (kind === 'label') {
      var match = /^label[-_:]?(\d+)$/i.exec(id) || /^(\d+)$/.exec(id);
      if (!match) return false;
      var index = parseInt(match[1], 10);
      var labels = Array.isArray(yaml.labels) ? yaml.labels : [];
      return index >= 0 && index < labels.length;
    }
    var collection = {
      wire: 'wires',
      component: 'components',
      internal: 'internals',
      connector: 'connectors',
      ground: 'grounds',
      splice: 'splices',
      offpage: 'offpages'
    }[kind];
    if (!collection) return false;
    var items = Array.isArray(yaml[collection]) ? yaml[collection] : [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].id !== undefined && items[i].id !== null && String(items[i].id) === String(id)) {
        return true;
      }
    }
    return false;
  }

  function applyDeepLink(controller, model, setStatus) {
    var selected = parseSelectParam(window.location.search || '');
    if (!selected) return false;
    if (!elementExists(model, selected.kind, selected.id)) {
      setStatus('Deep link target not found on this page: ' + selected.kind + ':' + selected.id + '.', false);
      return true;
    }
    var result = controller && typeof controller.select === 'function'
      ? controller.select(selected.kind, selected.id)
      : null;
    if (!result) {
      setStatus('Deep link target could not be selected: ' + selected.kind + ':' + selected.id + '.', false);
      return true;
    }
    return false;
  }

  ready(function () {
    var stage = document.querySelector('[data-sg-diagram]');
    if (!stage) return;

    var host = stage.querySelector('.sg-svg-host');
    var overlay = stage.querySelector('.sg-ui');
    var statusEl = document.querySelector('[data-sg-status]');
    var pageId = stage.getAttribute('data-page-id') || '';
    var svgUrl = stage.getAttribute('data-svg') || 'diagram.svg';
    var modelUrl = stage.getAttribute('data-model') || 'model.json';
    var built = readJsonScript('sg-built-pages');
    var titles = readJsonScript('sg-page-titles');

    function setStatus(message, isError) {
      if (!statusEl) return;
      statusEl.textContent = String(message);
      statusEl.hidden = false;
      statusEl.classList.toggle('is-error', !!isError);
    }

    function titleFor(pid) {
      if (!pid) return '';
      if (titles[pid] && titles[pid].title) return String(titles[pid].title);
      if (window.__sgModel && window.__sgModel.links && window.__sgModel.links.pages) {
        var p = window.__sgModel.links.pages[pid];
        if (p && p.title) return String(p.title);
      }
      return String(pid);
    }

    if (!window.GyattInteractive || !window.GyattInteractiveCore) {
      setStatus('Interactive runtime failed to load (interactive_core.js / interactive_app.js).', true);
      return;
    }
    if (!host || !overlay) {
      setStatus('Interactive diagram host is missing from this page.', true);
      return;
    }

    Promise.all([fetchText(svgUrl), fetchJson(modelUrl)]).then(function (pair) {
      var svgText = pair[0];
      var model = pair[1] || {};
      window.__sgModel = model;
      if (model.links && model.links.pages) {
        Object.keys(model.links.pages).forEach(function (pid) {
          if (!titles[pid]) titles[pid] = model.links.pages[pid];
        });
      }

      var controller = window.GyattInteractive.mount({
        container: host,
        overlay: overlay,
        svgText: svgText,
        model: model,
        pageId: pageId,
        getPageTitle: titleFor,
        onNavigate: function (targetId) {
          if (!targetId) return;
          if (targetId === pageId) {
            setStatus('Already on ' + titleFor(targetId) + '.');
            return;
          }
          if (built[targetId]) {
            window.location.href = built[targetId];
            return;
          }
          setStatus('Not published in this build: ' + titleFor(targetId) + ' (' + targetId + ').');
        }
      });
      window.__sgController = controller;
      try {
        document.dispatchEvent(new CustomEvent('sg-diagram-ready', {
          detail: { controller: controller, model: model, pageId: pageId }
        }));
      } catch (e) { /* CustomEvent unavailable: walkthrough runtime polls window.__sgController */ }

      var deepLinkStatus = applyDeepLink(controller, model, setStatus);
      if (statusEl && !deepLinkStatus) statusEl.hidden = true;
    }).catch(function (err) {
      setStatus(
        'Could not load interactive diagram: ' + (err && err.message ? err.message : err) +
        ' (serve this site over HTTP).',
        true
      );
    });
  });
})();
