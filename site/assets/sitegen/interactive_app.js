/* interactive_app.js — browser UI runtime for the interactive wiring-diagram viewer.
 *
 * Plain browser script (no modules, no dependencies). Requires interactive_core.js to be
 * loaded first (window.GyattInteractiveCore). Exposes:
 *
 *   window.GyattInteractive.mount({
 *     container,    // element that receives the inline SVG (gets class "gi-svg-host");
 *                   // the parent owns any pan/zoom transform on it
 *     overlay,      // optional untransformed overlay positioned over the stage; if omitted
 *                   // a <div class="gi-ui gi-ui-auto"> is created inside container.parentNode
 *     svgText,      // raw exported SVG markup (root <svg viewBox=... width=... height=...>,
 *                   // visual .el[data-kind][data-id] groups, last child overlay
 *                   // <g class="hit-layer"><g class="hit" data-kind data-id>...)
 *     model,        // { yaml, links: {offpages, labels, shared}, legend }  (all optional except yaml)
 *     pageId,       // current page id (string)
 *     getPageTitle, // optional fn(pageId) -> string
 *     onNavigate,   // optional fn(pageId)
 *     onToast       // optional fn(message)
 *   }) -> controller {
 *     destroy(), select(kind, id), clearSelection(), getSelected(), refresh(), getSimulation()
 *   }
 *
 * The runtime never touches sibling nodes of container/overlay: everything it creates lives
 * in its own injected <svg class="gi-svg">, its own <div class="gi-ui"> (holding
 * .gi-inspector / .gi-sim / .gi-toast), or (when overlay is omitted) its own auto overlay.
 */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var DRAG_THRESHOLD = 5; // px movement before a press counts as a pan/drag, not a click
  var KEY_SEP = '\u0000';

  function getCore() {
    return global.GyattInteractiveCore || null;
  }

  function asArray(x) { return Array.isArray(x) ? x : []; }

  function keyOf(kind, id) { return String(kind) + KEY_SEP + String(id); }

  function indexBy(list) {
    var m = Object.create(null);
    asArray(list).forEach(function (o) {
      if (o && o.id !== undefined && o.id !== null) m[String(o.id)] = o;
    });
    return m;
  }

  function el(doc, tag, className, text) {
    var n = doc.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function nameOrId(obj) {
    if (!obj) return '';
    return obj.name !== undefined && obj.name !== null && obj.name !== '' ? String(obj.name) : String(obj.id);
  }

  function formatCoord(c) {
    if (c === undefined || c === null) return '—';
    if (Array.isArray(c)) return '[' + c.map(String).join(', ') + ']';
    return String(c);
  }

  function defaultParseSvg(doc, svgText) {
    if (typeof svgText !== 'string' || !svgText.trim()) return null;
    var parsed = null;
    try {
      if (typeof DOMParser !== 'undefined') {
        var p = new DOMParser().parseFromString(svgText, 'image/svg+xml');
        var root = p && p.documentElement;
        var hasErr = p && p.getElementsByTagName && p.getElementsByTagName('parsererror').length > 0;
        if (root && !hasErr && root.localName === 'svg' && root.namespaceURI === SVG_NS) parsed = root;
      }
    } catch (e) { parsed = null; }
    if (!parsed) {
      // fallback for markup without xmlns (HTML parser puts <svg> in the SVG namespace)
      var holder = doc.createElement('div');
      holder.innerHTML = svgText;
      var s = holder.querySelector('svg');
      if (s) parsed = s;
    }
    if (!parsed) return null;
    try {
      return doc.importNode(parsed, true);
    } catch (e2) {
      return parsed;
    }
  }

  // ---------------------------------------------------------------------------
  // mount
  // ---------------------------------------------------------------------------

  function mount(options) {
    options = options || {};
    var core = getCore();
    if (!core) {
      throw new Error('GyattInteractive.mount: window.GyattInteractiveCore is not loaded (include interactive_core.js first).');
    }
    var container = options.container;
    if (!container) throw new Error('GyattInteractive.mount: options.container is required.');
    var doc = container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('GyattInteractive.mount: no document available.');
    var win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    var model = options.model || {};
    var yaml = model.yaml || model.pageData || {};
    if (!yaml || typeof yaml !== 'object') yaml = {};
    var links = model.links && typeof model.links === 'object' ? model.links : {};
    var legend = model.legend || (model.manual && model.manual.legend) || {};
    var pageId = options.pageId !== undefined && options.pageId !== null && options.pageId !== ''
      ? String(options.pageId)
      : String((model.page && model.page.id) || (yaml.page && yaml.page.id) || '');
    var getPageTitle = typeof options.getPageTitle === 'function' ? options.getPageTitle : null;
    var onNavigate = typeof options.onNavigate === 'function' ? options.onNavigate : null;
    var onToast = typeof options.onToast === 'function' ? options.onToast : null;

    var destroyed = false;

    // --- YAML indexes -------------------------------------------------------
    var wires = asArray(yaml.wires);
    var wireById = indexBy(wires);
    var componentById = indexBy(yaml.components);
    var internalById = indexBy(yaml.internals);
    var connectorById = indexBy(yaml.connectors);
    var groundById = indexBy(yaml.grounds);
    var spliceById = indexBy(yaml.splices);
    var offpageById = indexBy(yaml.offpages);
    var labelsList = asArray(yaml.labels);

    var conn = core.createConnectivity(yaml);
    var sim = core.createSimulation(yaml);

    // --- DOM: inject SVG ----------------------------------------------------
    var hadHostClass = !!(container.classList && container.classList.contains('gi-svg-host'));
    if (container.classList) container.classList.add('gi-svg-host');

    var svg = defaultParseSvg(doc, options.svgText);
    if (svg) {
      svg.classList.add('gi-svg');
      svg.style.display = 'block';
      container.appendChild(svg);
    }

    // Visual index: key -> [elements with class "el" and data-kind/data-id]
    var visualMap = new Map();
    if (svg) {
      var visualNodes = svg.querySelectorAll('.el[data-kind][data-id]');
      for (var vi = 0; vi < visualNodes.length; vi++) {
        var vn = visualNodes[vi];
        var vk = keyOf(vn.getAttribute('data-kind'), vn.getAttribute('data-id'));
        var arr = visualMap.get(vk);
        if (!arr) { arr = []; visualMap.set(vk, arr); }
        arr.push(vn);
      }
    }

    // --- DOM: overlay + own UI wrapper --------------------------------------
    var providedOverlay = options.overlay || null;
    var overlay = providedOverlay;
    var createdOverlay = false;
    var ui;
    if (overlay && overlay.appendChild) {
      ui = el(doc, 'div', 'gi-ui');
      overlay.appendChild(ui);
    } else {
      overlay = el(doc, 'div', 'gi-ui gi-ui-auto');
      var host = container.parentNode || container;
      host.appendChild(overlay);
      createdOverlay = true;
      ui = overlay;
    }

    // Inspector (hidden until something is selected)
    var inspector = el(doc, 'div', 'gi-inspector gi-hidden');
    inspector.hidden = true;
    inspector.setAttribute('role', 'region');
    inspector.setAttribute('aria-label', 'Element inspector');
    ui.appendChild(inspector);

    // Toast (used only when onToast is not supplied)
    var toastEl = null;
    var toastTimer = null;

    // --- State --------------------------------------------------------------
    var selected = null; // {kind, id}
    var hoverKey = null;
    var selectedKeys = new Set();
    var netKeys = new Set();
    var liveKeys = new Set();
    var pressedInfo = null;
    var pressListening = false;
    var suppressClick = false;
    var lastSimResult = null;

    // =========================================================================
    // Small DOM / class helpers
    // =========================================================================

    function visualsFor(kind, id) { return visualMap.get(keyOf(kind, id)) || null; }

    function addKeyToSet(key, cls, set) {
      var nodes = visualMap.get(key);
      if (!nodes || !nodes.length) return;
      set.add(key);
      for (var i = 0; i < nodes.length; i++) nodes[i].classList.add(cls);
    }

    function clearKeySet(set, cls) {
      set.forEach(function (key) {
        var nodes = visualMap.get(key);
        if (!nodes) return;
        for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove(cls);
      });
      set.clear();
    }

    function toast(msg) {
      var text = String(msg);
      if (onToast) {
        try { onToast(text); } catch (e) { /* ignore listener errors */ }
        return;
      }
      if (!toastEl) {
        toastEl = el(doc, 'div', 'gi-toast');
        toastEl.setAttribute('role', 'status');
        ui.appendChild(toastEl);
      }
      toastEl.textContent = text;
      toastEl.classList.add('gi-show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        toastTimer = null;
        if (toastEl) toastEl.classList.remove('gi-show');
      }, 2400);
    }

    function makeButton(text, className, onClick, title) {
      var b = doc.createElement('button');
      b.type = 'button';
      if (className) b.className = className;
      b.textContent = text === undefined || text === null ? '' : String(text);
      if (title) b.title = String(title);
      b.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        if (ev && ev.stopPropagation) ev.stopPropagation();
        onClick(ev);
      });
      return b;
    }

    function appendValue(parent, val) {
      if (val === null || val === undefined) { parent.appendChild(doc.createTextNode('—')); return; }
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        parent.appendChild(doc.createTextNode(String(val)));
        return;
      }
      if (Array.isArray(val)) { val.forEach(function (v) { appendValue(parent, v); }); return; }
      if (val.nodeType) { parent.appendChild(val); return; }
      parent.appendChild(doc.createTextNode(String(val)));
    }

    // =========================================================================
    // Titles / navigation / links
    // =========================================================================

    function defaultPageTitle(pid) {
      var id = String(pid);
      if (model.pageTitles && model.pageTitles[id] !== undefined) return String(model.pageTitles[id]);
      if (model.titles && model.titles[id] !== undefined) return String(model.titles[id]);
      var maps = [model.pages, links.pages];
      for (var i = 0; i < maps.length; i++) {
        var p = maps[i] && maps[i][id];
        if (!p) continue;
        if (typeof p === 'string') return p;
        if (p.title !== undefined && p.title !== null) return String(p.title);
      }
      return id;
    }

    function titleFor(pid) {
      if (pid === undefined || pid === null) return '';
      var t = null;
      if (getPageTitle) {
        try { t = getPageTitle(pid); } catch (e) { t = null; }
      }
      if (t === undefined || t === null || t === '') t = defaultPageTitle(pid);
      return String(t);
    }

    function navigateTo(pid) {
      if (pid === undefined || pid === null) return;
      var target = String(pid);
      if (!onNavigate) {
        toast('No navigation handler for page "' + target + '"');
        return;
      }
      onNavigate(target);
    }

    function normalizeTargets(list) {
      var out = [];
      if (list === undefined || list === null) return out;
      if (!Array.isArray(list)) list = [list];
      list.forEach(function (t) {
        var pid = null;
        if (typeof t === 'string') pid = t;
        else if (typeof t === 'number') pid = String(t);
        else if (t && typeof t === 'object') {
          if (t.page !== undefined) pid = t.page;
          else if (t.id !== undefined) pid = t.id;
          else if (t.target !== undefined) pid = t.target;
        }
        if (pid === null || pid === undefined) return;
        pid = String(pid);
        if (pid && out.indexOf(pid) === -1) out.push(pid);
      });
      return out;
    }

    function getOffpageLink(opId) {
      var ops = links.offpages;
      if (!ops) return null;
      if (Array.isArray(ops)) {
        for (var i = 0; i < ops.length; i++) {
          var o = ops[i];
          if (o && (String(o.id) === opId || String(o.opId) === opId || String(o.ref) === opId)) return o;
        }
        return null;
      }
      if (typeof ops === 'object' && Object.prototype.hasOwnProperty.call(ops, opId)) return ops[opId];
      return null;
    }

    function offpageInfo(opId) {
      var link = getOffpageLink(opId);
      var dests = [];
      if (Array.isArray(link)) dests = link;
      else if (link && Array.isArray(link.destinations)) dests = link.destinations;
      else if (link && typeof link === 'object' && (link.targets !== undefined || link.target !== undefined || link.pages !== undefined)) dests = [link];
      var norm = [];
      dests.forEach(function (d) {
        if (!d || typeof d !== 'object') return;
        var targets = normalizeTargets(d.targets !== undefined ? d.targets : (d.target !== undefined ? d.target : d.pages));
        var dname = d.name !== undefined && d.name !== null ? d.name : (d.label !== undefined ? d.label : null);
        norm.push({
          name: dname !== undefined && dname !== null ? String(dname) : '',
          section: d.section !== undefined && d.section !== null ? String(d.section) : '',
          note: d.note !== undefined && d.note !== null ? String(d.note) : '',
          targets: targets
        });
      });
      var unique = [];
      norm.forEach(function (d) {
        d.targets.forEach(function (p) { if (unique.indexOf(p) === -1) unique.push(p); });
      });
      return {
        link: link,
        number: link && !Array.isArray(link) && link.number !== undefined && link.number !== null ? link.number : null,
        destinations: norm,
        targets: unique
      };
    }

    function labelIndexFromId(id) {
      var m = /label[-_:]?(\d+)$/i.exec(String(id));
      if (m) return parseInt(m[1], 10);
      if (/^\d+$/.test(String(id))) return parseInt(String(id), 10);
      return null;
    }

    function labelInfo(index) {
      var labels = links.labels;
      var entry = null;
      if (labels) {
        if (Array.isArray(labels)) {
          if (index >= 0 && index < labels.length) entry = labels[index];
        } else if (typeof labels === 'object' && Object.prototype.hasOwnProperty.call(labels, String(index))) {
          entry = labels[String(index)];
        }
      }
      var targets = [];
      if (Array.isArray(entry)) targets = normalizeTargets(entry);
      else if (typeof entry === 'string' || typeof entry === 'number') targets = normalizeTargets([entry]);
      else if (entry && typeof entry === 'object') {
        targets = normalizeTargets(entry.targets !== undefined ? entry.targets : (entry.pages !== undefined ? entry.pages : (entry.page !== undefined ? entry.page : entry.id)));
      }
      return { index: index, entry: entry, targets: targets };
    }

    function elementMatchNames(kind, id) {
      var names = [core.normalizeName(id)];
      var obj = lookupElement(kind, id);
      if (obj) {
        if (obj.name !== undefined && obj.name !== null) names.push(core.normalizeName(obj.name));
        if (kind === 'connector' && obj.label !== undefined && obj.label !== null) names.push(core.normalizeName(obj.label));
        if (kind === 'label' && obj.text !== undefined && obj.text !== null) names.push(core.normalizeName(obj.text));
        if (Array.isArray(obj.text)) names.push(core.normalizeName(obj.text.join(' ')));
      }
      return names.filter(function (n, i, a) { return !!n && a.indexOf(n) === i; });
    }

    function sharedPagesFor(kind, id) {
      var out = [];
      var seen = Object.create(null);
      function addPage(page, names) {
        if (page === undefined || page === null) return;
        var pid = String(page);
        if (!pid || pid === pageId || seen[pid]) return;
        seen[pid] = true;
        out.push({ page: pid, names: asArray(names).map(String) });
      }
      function addEntry(entry) {
        if (entry === null || entry === undefined) return;
        if (typeof entry === 'string' || typeof entry === 'number') { addPage(entry, []); return; }
        if (Array.isArray(entry)) { entry.forEach(addEntry); return; }
        if (typeof entry === 'object') {
          var p = entry.page !== undefined ? entry.page : (entry.id !== undefined ? entry.id : entry.target);
          if (p === undefined && Array.isArray(entry.pages)) { addEntry(entry.pages); return; }
          if (p === undefined && Array.isArray(entry.targets)) { addEntry(entry.targets); return; }
          if (p === undefined) {
            // plain map { pageId: names[] }; ignore metadata-only objects
            var meta = { names: 1, name: 1, note: 1, section: 1, number: 1 };
            Object.keys(entry).filter(function (k) { return !meta[k]; }).forEach(function (k) {
              addPage(k, entry[k]);
            });
            return;
          }
          var nms = entry.names !== undefined ? entry.names : entry.name;
          if (typeof nms === 'string') nms = [nms];
          addPage(p, asArray(nms));
        }
      }
      var shared = links.shared;
      if (!shared) return out;
      if (typeof shared === 'object' && !Array.isArray(shared)) {
        var sid = String(id);
        if (Object.prototype.hasOwnProperty.call(shared, sid)) addEntry(shared[sid]);
        else if (Object.prototype.hasOwnProperty.call(shared, kind + ':' + id)) addEntry(shared[kind + ':' + id]);
        else if (Object.prototype.hasOwnProperty.call(shared, kind + '/' + id)) addEntry(shared[kind + '/' + id]);
      }
      // list shape: [{page, names}] (build_links.py "shared" entries) matched by name / id
      var entries = Array.isArray(shared) ? shared : (shared && Array.isArray(shared.entries) ? shared.entries : null);
      if (entries) {
        var names = elementMatchNames(kind, id);
        entries.forEach(function (entry) {
          if (!entry || typeof entry !== 'object') return;
          var page = entry.page !== undefined ? entry.page : entry.id;
          if (page === undefined || page === null) return;
          if (String(page) === pageId) return;
          var rawNames = entry.names !== undefined ? entry.names : entry.name;
          var ens = asArray(rawNames).map(core.normalizeName).filter(Boolean);
          var match = ens.length
            ? ens.some(function (n) { return names.indexOf(n) !== -1; })
            : String(page) === String(id);
          if (match) addPage(page, asArray(rawNames));
        });
      }
      return out;
    }

    // =========================================================================
    // Element lookups used by the inspector
    // =========================================================================

    function lookupElement(kind, id) {
      id = String(id);
      switch (kind) {
        case 'wire': return wireById[id] || null;
        case 'component': return componentById[id] || null;
        case 'internal': return internalById[id] || null;
        case 'connector': return connectorById[id] || null;
        case 'ground': return groundById[id] || null;
        case 'splice': return spliceById[id] || null;
        case 'offpage': return offpageById[id] || null;
        case 'label': {
          var idx = labelIndexFromId(id);
          return idx !== null && idx >= 0 && idx < labelsList.length ? labelsList[idx] : null;
        }
      }
      return null;
    }

    function wiresForConnector(cid) {
      return wires.filter(function (w) {
        if (!w) return false;
        var cs = asArray(w.connectors);
        for (var i = 0; i < cs.length; i++) if (String(cs[i]) === cid) return true;
        return false;
      }).map(function (w) { return String(w.id); });
    }

    function wiresForGround(gid) {
      var base = 'ground:' + gid;
      function hit(e) {
        if (typeof e !== 'string') return false;
        return e === base || e.indexOf(base + '.') === 0;
      }
      return wires.filter(function (w) { return w && (hit(w.from) || hit(w.to)); }).map(function (w) { return String(w.id); });
    }

    function wiresForSplice(sid) {
      var ref = 'splice:' + sid;
      return wires.filter(function (w) { return w && (w.from === ref || w.to === ref); }).map(function (w) { return String(w.id); });
    }

    function wireChipSection(title, wireIds, currentWireId) {
      var sec = el(doc, 'div', 'gi-section gi-net');
      sec.appendChild(el(doc, 'div', 'gi-section-title', title));
      if (!wireIds.length) {
        sec.appendChild(el(doc, 'div', 'gi-empty', 'No wires.'));
        return sec;
      }
      var wrap = el(doc, 'div', 'gi-btn-wrap');
      wireIds.forEach(function (wid) {
        var b = makeButton(wid, 'gi-wire-chip' + (wid === currentWireId ? ' is-current' : ''), function () { select('wire', wid); });
        b.setAttribute('data-wire-id', wid);
        wrap.appendChild(b);
      });
      sec.appendChild(wrap);
      return sec;
    }

    function colorValueNode(color) {
      var rc = core.resolveColor(color, legend);
      if (!rc) return doc.createTextNode('none (drawn plain)');
      var wrap = el(doc, 'span', 'gi-color');
      function part(info) {
        var frag = doc.createDocumentFragment();
        var sw = el(doc, 'span', 'gi-swatch' + (info.hex ? '' : ' gi-swatch-unknown'));
        if (info.hex) sw.style.background = info.hex;
        frag.appendChild(sw);
        var label = info.code;
        if (info.name) label += ' — ' + info.name;
        if (info.hex) label += ' (' + info.hex + ')';
        if (!info.known) label += ' (not in legend)';
        frag.appendChild(doc.createTextNode(label));
        return frag;
      }
      wrap.appendChild(part(rc.base));
      if (rc.stripe) {
        wrap.appendChild(el(doc, 'span', 'gi-color-sep', ' / stripe '));
        wrap.appendChild(part(rc.stripe));
      }
      return wrap;
    }

    function formatEndpoint(ref) {
      if (Array.isArray(ref)) return '(' + ref.map(String).join(', ') + ') — open lead';
      if (ref === undefined || ref === null || ref === '') return '—';
      return String(ref);
    }

    function pinsText(pins) {
      var names = pins && typeof pins === 'object' ? Object.keys(pins) : [];
      if (!names.length) return 'No pins declared';
      return names.length + (names.length === 1 ? ' pin: ' : ' pins: ') + names.join(', ');
    }

    // =========================================================================
    // Inspector content
    // =========================================================================

    function netWiresSection(sel) {
      var list = [];
      try { list = conn.wiresInNet({ kind: sel.kind, id: sel.id }); } catch (e) { list = []; }
      var sec = el(doc, 'div', 'gi-section gi-net');
      sec.appendChild(el(doc, 'div', 'gi-section-title', 'Net wires (' + list.length + ')'));
      if (!list.length) {
        sec.appendChild(el(doc, 'div', 'gi-empty', 'No wires in this net (open lead).'));
        return { count: 0, node: sec };
      }
      var wrap = el(doc, 'div', 'gi-btn-wrap');
      list.forEach(function (wid) {
        var isSelf = sel.kind === 'wire' && wid === sel.id;
        var b = makeButton(wid, 'gi-wire-chip' + (isSelf ? ' is-current' : ''), function () { select('wire', wid); });
        b.setAttribute('data-wire-id', wid);
        wrap.appendChild(b);
      });
      sec.appendChild(wrap);
      return { count: list.length, node: sec };
    }

    function buildOffpageDestinations(oi) {
      var sec = el(doc, 'div', 'gi-section gi-dest');
      sec.appendChild(el(doc, 'div', 'gi-section-title', 'Destinations'));
      if (!oi.destinations.length) {
        sec.appendChild(el(doc, 'div', 'gi-empty', 'No destination link data for this off-page reference.'));
        return sec;
      }
      oi.destinations.forEach(function (d) {
        var block = el(doc, 'div', 'gi-dest-item');
        var heading = d.name || d.section || 'Destination';
        block.appendChild(el(doc, 'div', 'gi-dest-name', heading + (d.section && d.name ? ' — Section ' + d.section : (d.section ? 'Section ' + d.section : ''))));
        if (d.targets.length) {
          var wrap = el(doc, 'div', 'gi-btn-wrap');
          d.targets.forEach(function (pid) {
            var b = makeButton(titleFor(pid), 'gi-dest-btn', function () { navigateTo(pid); }, 'Open ' + pid);
            b.setAttribute('data-page', pid);
            wrap.appendChild(b);
          });
          block.appendChild(wrap);
        } else {
          block.appendChild(el(doc, 'div', 'gi-dest-none', 'no linked page'));
        }
        if (d.note) block.appendChild(el(doc, 'div', 'gi-dest-note', d.note));
        sec.appendChild(block);
      });
      return sec;
    }

    function describe(kind, id) {
      // --- wire -------------------------------------------------------------
      if (kind === 'wire') {
        var w = wireById[id];
        var title = 'Wire ' + id;
        if (!w) return { kindLabel: null, title: title, rows: [['Status', 'Not found in page YAML']] };
        var zonesText = asArray(w.zones).map(function (z) {
          if (!z) return '';
          var bits = [];
          if (z.after) bits.push('after ' + z.after);
          if (z.until) bits.push('until ' + z.until);
          if (z.along) bits.push('along ' + z.along);
          return String(z.zone) + (bits.length ? ' (' + bits.join(', ') + ')' : '');
        }).filter(Boolean);
        var netInfo = netWiresSection({ kind: 'wire', id: id });
        var wrows = [
          ['Color', colorValueNode(w.color)],
          ['Zones', zonesText.length ? zonesText.join('; ') : '—'],
          ['Connectors', asArray(w.connectors).length ? asArray(w.connectors).map(String).join(', ') : '—'],
          ['From', formatEndpoint(w.from)],
          ['To', formatEndpoint(w.to)],
          ['Verified', w.verified ? 'verified' : 'not verified', 'gi-flag ' + (w.verified ? 'gi-flag-ok' : 'gi-flag-warn')],
          ['Net', netInfo.count + (netInfo.count === 1 ? ' wire in net' : ' wires in net')]
        ];
        return { kindLabel: null, title: title, rows: wrows, sections: [netInfo.node] };
      }

      // --- component --------------------------------------------------------
      if (kind === 'component') {
        var c = componentById[id];
        var crows = [];
        if (c) {
          crows.push(['ID', id]);
          crows.push(['Type', c.type !== undefined ? String(c.type) : '—']);
          crows.push(['Pins', pinsText(c.pins)]);
        } else {
          crows.push(['Status', 'Not found in page YAML']);
        }
        return {
          kindLabel: 'Component' + (c && c.type ? ' · ' + c.type : ''),
          title: c ? nameOrId(c) : id,
          rows: crows
        };
      }

      // --- internal ---------------------------------------------------------
      if (kind === 'internal') {
        var it = internalById[id];
        var irows = [];
        if (it) {
          irows.push(['ID', id]);
          irows.push(['Type', it.type !== undefined ? String(it.type) : '—']);
          if (it.rating !== undefined && it.rating !== null && it.rating !== '') irows.push(['Rating', String(it.rating)]);
          if (it.type === 'contact') {
            var yamlState = it.state === 'closed' ? 'closed' : 'open';
            var stText = yamlState;
            if (sim) {
              try {
                var states = sim.getStates();
                if (states && (states[id] === 'open' || states[id] === 'closed')) {
                  stText = states[id] === yamlState ? yamlState : yamlState + ' (sim: ' + states[id] + ')';
                }
              } catch (e3) { /* ignore */ }
            }
            irows.push(['State', stText]);
          }
          if (it.part_of !== undefined && it.part_of !== null) irows.push(['Part of', String(it.part_of)]);
          if (it.closes_when && typeof it.closes_when === 'object') {
            irows.push(['Closes when', 'coil ' + (it.closes_when.coil !== undefined ? it.closes_when.coil : '—') + ' → ' + (it.closes_when.state !== undefined ? it.closes_when.state : '—')]);
          }
          irows.push(['Pins', pinsText(it.pins)]);
        } else {
          irows.push(['Status', 'Not found in page YAML']);
        }
        return {
          kindLabel: 'Internal' + (it && it.type ? ' · ' + it.type : ''),
          title: it ? nameOrId(it) : id,
          rows: irows
        };
      }

      // --- connector --------------------------------------------------------
      if (kind === 'connector') {
        var cn = connectorById[id];
        var passing = wiresForConnector(id);
        var cnrows = [];
        if (cn) {
          cnrows.push(['ID', id]);
          cnrows.push(['Label', cn.label !== undefined && cn.label !== null ? String(cn.label) : '—']);
          cnrows.push(['Axis', cn.axis === 'h' ? 'horizontal (h)' : (cn.axis === 'v' ? 'vertical (v)' : (cn.axis !== undefined ? String(cn.axis) : '—'))]);
          cnrows.push(['At', formatCoord(cn.at)]);
          cnrows.push(['Boxed', cn.boxed ? 'yes' : 'no']);
        } else {
          cnrows.push(['Status', 'Not found in page YAML']);
        }
        cnrows.push(['Wires passing', passing.length ? passing.length + (passing.length === 1 ? ' wire' : ' wires') : 'none']);
        var cnsections = [];
        if (passing.length) cnsections.push(wireChipSection('Wires passing through connector', passing, null));
        return {
          kindLabel: 'Connector',
          title: cn ? (cn.label !== undefined && cn.label !== null && cn.label !== '' ? String(cn.label) : id) : id,
          rows: cnrows,
          sections: cnsections
        };
      }

      // --- ground -----------------------------------------------------------
      if (kind === 'ground') {
        var g = groundById[id];
        var grows = [];
        if (g) {
          grows.push(['ID', id]);
          if (g.kind !== undefined) grows.push(['Kind', String(g.kind)]);
          if (g.number !== undefined && g.number !== null) grows.push(['Number', String(g.number)]);
          if (g.at !== undefined) grows.push(['At', formatCoord(g.at)]);
          if (g.pins !== undefined) grows.push(['Pins', pinsText(g.pins)]);
          if (g.radius !== undefined && g.radius !== null) grows.push(['Radius', String(g.radius)]);
        } else {
          grows.push(['Status', 'Not found in page YAML']);
        }
        var attached = wiresForGround(id);
        grows.push(['Wires attached', attached.length ? attached.length + (attached.length === 1 ? ' wire' : ' wires') : 'none']);
        return {
          kindLabel: 'Ground',
          title: 'Ground ' + id,
          rows: grows,
          sections: attached.length ? [wireChipSection('Wires attached', attached, null)] : []
        };
      }

      // --- splice -----------------------------------------------------------
      if (kind === 'splice') {
        var sp = spliceById[id];
        var spouses = [];
        if (sp) {
          spouses.push(['ID', id]);
          if (sp.at !== undefined) spouses.push(['At', formatCoord(sp.at)]);
          if (sp.radius !== undefined && sp.radius !== null) spouses.push(['Radius', String(sp.radius)]);
        } else {
          spouses.push(['Status', 'Not found in page YAML']);
        }
        var sAttached = wiresForSplice(id);
        spouses.push(['Wires attached', sAttached.length ? sAttached.length + (sAttached.length === 1 ? ' wire' : ' wires') : 'none']);
        return {
          kindLabel: 'Splice',
          title: 'Splice ' + id,
          rows: spouses,
          sections: sAttached.length ? [wireChipSection('Wires attached', sAttached, null)] : []
        };
      }

      // --- offpage ----------------------------------------------------------
      if (kind === 'offpage') {
        var op = offpageById[id];
        var oi = offpageInfo(id);
        var orows = [];
        var number = op && op.number !== undefined && op.number !== null ? op.number : oi.number;
        if (number !== undefined && number !== null) orows.push(['Number', String(number)]);
        orows.push(['ID', id]);
        if (op) {
          if (Array.isArray(op.text) && op.text.length) orows.push(['Text', op.text.map(String).join(' ')]);
          if (op.direction !== undefined) orows.push(['Direction', String(op.direction)]);
          if (op.at !== undefined) orows.push(['At', formatCoord(op.at)]);
          if (op.bracket !== undefined) orows.push(['Bracket', op.bracket ? 'yes' : 'no']);
        } else {
          orows.push(['Status', 'Not found in page YAML']);
        }
        return {
          kindLabel: 'Off-page reference',
          title: number !== undefined && number !== null ? 'Off-page ' + number : 'Off-page ' + id,
          rows: orows,
          sections: [buildOffpageDestinations(oi)]
        };
      }

      // --- label ------------------------------------------------------------
      if (kind === 'label') {
        var idx = labelIndexFromId(id);
        var lab = idx !== null && idx >= 0 && idx < labelsList.length ? labelsList[idx] : null;
        var lrows = [];
        if (idx !== null) lrows.push(['Index', String(idx)]);
        if (lab) {
          lrows.push(['Text', lab.text !== undefined && lab.text !== null ? String(lab.text) : '']);
          if (lab.at !== undefined) lrows.push(['At', formatCoord(lab.at)]);
          if (lab.size !== undefined && lab.size !== null) lrows.push(['Size', String(lab.size)]);
          if (lab.halign) lrows.push(['Align', String(lab.halign)]);
        } else {
          lrows.push(['Status', 'Label not found in page YAML']);
        }
        var li = idx !== null ? labelInfo(idx) : { targets: [] };
        var lsec = el(doc, 'div', 'gi-section gi-dest');
        lsec.appendChild(el(doc, 'div', 'gi-section-title', 'Linked pages'));
        if (li.targets.length) {
          var lwrap = el(doc, 'div', 'gi-btn-wrap');
          li.targets.forEach(function (pid) {
            var b = makeButton(titleFor(pid), 'gi-dest-btn', function () { navigateTo(pid); }, 'Open ' + pid);
            b.setAttribute('data-page', pid);
            lwrap.appendChild(b);
          });
          lsec.appendChild(lwrap);
        } else {
          lsec.appendChild(el(doc, 'div', 'gi-dest-none', 'no linked page'));
        }
        return { kindLabel: 'Label', title: lab && lab.text !== undefined && lab.text !== null ? String(lab.text) : id, rows: lrows, sections: [lsec] };
      }

      return { kindLabel: String(kind || 'Element'), title: String(id === undefined || id === null ? '' : id), rows: [] };
    }

    function renderInspector() {
      clearNode(inspector);
      if (!selected) {
        inspector.classList.add('gi-hidden');
        inspector.hidden = true;
        inspector.removeAttribute('data-kind');
        inspector.removeAttribute('data-id');
        return;
      }
      inspector.classList.remove('gi-hidden');
      inspector.hidden = false;
      inspector.setAttribute('data-kind', selected.kind);
      inspector.setAttribute('data-id', selected.id);

      var info = describe(selected.kind, selected.id);

      var head = el(doc, 'div', 'gi-insp-head');
      var titles = el(doc, 'div', 'gi-insp-titles');
      if (info.kindLabel) titles.appendChild(el(doc, 'div', 'gi-insp-kind', info.kindLabel));
      titles.appendChild(el(doc, 'div', 'gi-insp-title', info.title));
      head.appendChild(titles);
      var closeBtn = makeButton('×', 'gi-inspector-close', function () { clearSelection(); }, 'Close inspector');
      closeBtn.setAttribute('aria-label', 'Close inspector');
      head.appendChild(closeBtn);
      inspector.appendChild(head);

      var body = el(doc, 'div', 'gi-insp-body');
      inspector.appendChild(body);

      if (info.rows && info.rows.length) {
        var dl = el(doc, 'dl', 'gi-kv');
        info.rows.forEach(function (row) {
          if (!row) return;
          var dt = el(doc, 'dt', null, row[0]);
          var dd = el(doc, 'dd', row[2] ? row[2] : null);
          appendValue(dd, row[1]);
          dl.appendChild(dt);
          dl.appendChild(dd);
        });
        body.appendChild(dl);
      }

      if (info.sections) {
        info.sections.forEach(function (sec) { if (sec) body.appendChild(sec); });
      }

      // "Also on:" shared-component links (model.links.shared)
      var sharedPages = sharedPagesFor(selected.kind, selected.id);
      if (sharedPages.length) {
        var sec = el(doc, 'div', 'gi-section gi-shared');
        sec.appendChild(el(doc, 'div', 'gi-section-title', 'Also on'));
        var wrap = el(doc, 'div', 'gi-btn-wrap');
        sharedPages.forEach(function (sp) {
          var b = makeButton(titleFor(sp.page), 'gi-also-btn', function () { navigateTo(sp.page); });
          b.setAttribute('data-page', sp.page);
          b.title = sp.page + (sp.names.length ? ' — ' + sp.names.join(', ') : '');
          wrap.appendChild(b);
        });
        sec.appendChild(wrap);
        body.appendChild(sec);
      }
    }

    // =========================================================================
    // Selection / net highlighting
    // =========================================================================

    function applySelection() {
      clearKeySet(selectedKeys, 'is-selected');
      clearKeySet(netKeys, 'is-net');
      if (!selected) return;

      var selKey = keyOf(selected.kind, selected.id);
      addKeyToSet(selKey, 'is-selected', selectedKeys);

      var members = null;
      try { members = conn.membersInNet({ kind: selected.kind, id: selected.id }); } catch (e) { members = null; }
      if (members) {
        // includes the selected element's own key when it belongs to the net:
        // it carries both is-selected and is-net (CSS keeps the selected glow on top)
        members.wires.forEach(function (wid) {
          addKeyToSet(keyOf('wire', wid), 'is-net', netKeys);
        });
        members.elements.forEach(function (m) {
          addKeyToSet(keyOf(m.kind, m.id), 'is-net', netKeys);
        });
      }
      // selecting a connector highlights the wires that pass through it
      if (selected.kind === 'connector') {
        wiresForConnector(selected.id).forEach(function (wid) {
          var k = keyOf('wire', wid);
          if (k !== selKey) addKeyToSet(k, 'is-net', netKeys);
        });
      }
    }

    function select(kind, id) {
      if (destroyed) return null;
      if (kind === undefined || kind === null || id === undefined || id === null) return null;
      selected = { kind: String(kind), id: String(id) };
      applySelection();
      renderInspector();
      return { kind: selected.kind, id: selected.id };
    }

    function clearSelection() {
      if (destroyed) return;
      selected = null;
      applySelection();
      renderInspector();
    }

    function getSelected() {
      return selected ? { kind: selected.kind, id: selected.id } : null;
    }

    // =========================================================================
    // Hover
    // =========================================================================

    function setHover(key) {
      if (key === hoverKey) return;
      if (hoverKey !== null) {
        var old = visualMap.get(hoverKey);
        if (old) for (var i = 0; i < old.length; i++) old[i].classList.remove('is-hover');
      }
      hoverKey = key;
      if (key !== null) {
        var cur = visualMap.get(key);
        if (cur) for (var j = 0; j < cur.length; j++) cur[j].classList.add('is-hover');
      }
      if (svg) svg.classList.toggle('has-hit', key !== null);
    }

    function findHit(target) {
      if (!target || !target.closest) return null;
      var hit = target.closest('.hit[data-kind]');
      if (!hit) return null;
      if (svg && !svg.contains(hit)) return null;
      return hit;
    }

    // =========================================================================
    // Pointer handling (click vs drag, hover)
    // =========================================================================

    function cleanupPress() {
      if (pressListening && win) {
        win.removeEventListener('pointermove', onWindowPointerMove, true);
        win.removeEventListener('pointerup', onWindowPointerUp, true);
        win.removeEventListener('pointercancel', onWindowPointerCancel, true);
        pressListening = false;
      }
      pressedInfo = null;
    }

    function onWindowPointerMove(ev) {
      if (!pressedInfo) return;
      if (pressedInfo.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== pressedInfo.pointerId) return;
      var dx = ev.clientX - pressedInfo.x;
      var dy = ev.clientY - pressedInfo.y;
      if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD) {
        pressedInfo.moved = true;
        setHover(null);
      }
    }

    // A press is resolved on pointerup (not on the synthetic "click" event): the parent
    // stage may call setPointerCapture() on pointerdown for panning, which retargets
    // pointerup/click to the stage so the click event never reaches the SVG. Resolving on
    // the window pointerup works with or without capture; the browser's click event (if it
    // still arrives on the SVG) is then swallowed so an element is never activated twice.
    function onWindowPointerUp(ev) {
      if (!pressedInfo) return;
      if (pressedInfo.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== pressedInfo.pointerId) return;
      var info = pressedInfo;
      var dx = ev.clientX - info.x;
      var dy = ev.clientY - info.y;
      if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD) info.moved = true;
      suppressClick = true;
      cleanupPress();
      if (info.moved) return;
      if (info.hitKind === null || info.hitKind === undefined || info.hitId === null || info.hitId === undefined) {
        clearSelection();
      } else {
        handleHitClick(info.hitKind, info.hitId, ev);
      }
    }

    function onWindowPointerCancel(ev) {
      if (!pressedInfo) return;
      if (pressedInfo.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== pressedInfo.pointerId) return;
      suppressClick = true;
      cleanupPress();
    }

    function onSvgPointerDown(ev) {
      if (ev.pointerType === 'mouse' && ev.button !== undefined && ev.button !== 0) return;
      cleanupPress();
      var hit = findHit(ev.target);
      pressedInfo = {
        pointerId: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        moved: false,
        hitKind: hit ? hit.getAttribute('data-kind') : null,
        hitId: hit ? hit.getAttribute('data-id') : null
      };
      suppressClick = false;
      setHover(null);
      if (win) {
        win.addEventListener('pointermove', onWindowPointerMove, true);
        win.addEventListener('pointerup', onWindowPointerUp, true);
        win.addEventListener('pointercancel', onWindowPointerCancel, true);
        pressListening = true;
      }
    }

    function onSvgPointerMove(ev) {
      if (pressedInfo) {
        if (pressedInfo.pointerId !== undefined && ev.pointerId !== undefined && ev.pointerId !== pressedInfo.pointerId) return;
        var dx = ev.clientX - pressedInfo.x;
        var dy = ev.clientY - pressedInfo.y;
        if (dx * dx + dy * dy > DRAG_THRESHOLD * DRAG_THRESHOLD) pressedInfo.moved = true;
        if (pressedInfo.moved) { setHover(null); return; }
      }
      var hit = findHit(ev.target);
      setHover(hit ? keyOf(hit.getAttribute('data-kind'), hit.getAttribute('data-id')) : null);
    }

    function onSvgPointerLeave() {
      if (pressedInfo && pressedInfo.moved) return;
      setHover(null);
    }

    function handleHitClick(kind, id, ev) {
      if (kind === undefined || kind === null || id === undefined || id === null) return;
      kind = String(kind);
      id = String(id);
      var modifier = !!(ev && (ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey));

      // Hyperlinks: off-page references — single unique target navigates immediately,
      // otherwise select + show the destination chooser in the inspector.
      if (!modifier && kind === 'offpage' && onNavigate) {
        var oi = offpageInfo(id);
        if (oi.targets.length === 1) { navigateTo(oi.targets[0]); return; }
      }
      // Hyperlinks: labels (label-<index> → yaml.labels[index] via model.links.labels)
      if (!modifier && kind === 'label' && onNavigate) {
        var idx = labelIndexFromId(id);
        if (idx !== null) {
          var li = labelInfo(idx);
          if (li.targets.length === 1) { navigateTo(li.targets[0]); return; }
        }
      }
      select(kind, id);
    }

    function onSvgClick(ev) {
      // pointer-driven activations were already handled in onWindowPointerUp
      if (suppressClick) { suppressClick = false; return; }
      if (pressedInfo && pressedInfo.moved) return;
      var hit = findHit(ev.target);
      if (!hit) { clearSelection(); return; }
      handleHitClick(hit.getAttribute('data-kind'), hit.getAttribute('data-id'), ev);
    }

    if (svg) {
      svg.addEventListener('pointerdown', onSvgPointerDown);
      svg.addEventListener('pointermove', onSvgPointerMove);
      svg.addEventListener('pointerleave', onSvgPointerLeave);
      svg.addEventListener('click', onSvgClick);
    }

    // Keep overlay-panel interaction (pointerdown/click/dblclick/wheel) from reaching the
    // parent stage's pan/zoom/pin handlers.
    function stopUiEvent(ev) { ev.stopPropagation(); }
    var UI_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'wheel', 'contextmenu'];
    UI_EVENTS.forEach(function (t) { ui.addEventListener(t, stopUiEvent); });

    // =========================================================================
    // Simulation panel
    // =========================================================================

    var simPanel = null;
    var simToggle = null;
    var simChip = null;
    var simBody = null;
    var simStatus = null;
    var simCollapsed = true;
    var simContactButtons = Object.create(null);

    function renderSimStatus(res) {
      if (!simStatus) return;
      clearNode(simStatus);
      if (!res.batteryFound) {
        simStatus.appendChild(el(doc, 'div', 'gi-sim-note', 'No battery positive on this page — no live circuit to simulate.'));
        if (sim.getAllContacts().length) {
          simStatus.appendChild(el(doc, 'div', 'gi-sim-note', 'Contacts can still be toggled; their state is used when a battery page links here.'));
        }
        return;
      }
      var line = el(doc, 'div', 'gi-sim-line');
      line.appendChild(el(doc, 'span', 'gi-sim-badge ' + (res.short ? 'gi-short' : 'gi-ok'), res.short ? 'SHORT' : 'No short'));
      if (res.short) line.appendChild(el(doc, 'span', 'gi-sim-note', ' battery positive reaches ground with no load'));
      simStatus.appendChild(line);

      var onLine = el(doc, 'div', 'gi-sim-line gi-sim-loads');
      onLine.appendChild(el(doc, 'span', 'gi-sim-label', 'Loads on: '));
      if (res.loadsOn.length) onLine.appendChild(el(doc, 'span', 'gi-sim-on', res.loadsOn.map(function (l) { return l.name; }).join(', ')));
      else onLine.appendChild(el(doc, 'span', 'gi-sim-none', 'none'));
      simStatus.appendChild(onLine);

      if (res.offPage.length) {
        var offLine = el(doc, 'div', 'gi-sim-line gi-sim-offpage');
        offLine.appendChild(el(doc, 'span', 'gi-sim-label', 'Off-page dependent: '));
        offLine.appendChild(el(doc, 'span', 'gi-sim-off', res.offPage.map(function (l) { return l.name; }).join(', ')));
        simStatus.appendChild(offLine);
      }
    }

    function updateSimChip(res) {
      if (!simChip) return;
      simChip.classList.remove('gi-ok', 'gi-short', 'gi-idle');
      if (!res.batteryFound) { simChip.textContent = 'no battery'; simChip.classList.add('gi-idle'); }
      else if (res.short) { simChip.textContent = 'SHORT'; simChip.classList.add('gi-short'); }
      else if (res.loadsOn.length) { simChip.textContent = res.loadsOn.length + ' on'; simChip.classList.add('gi-ok'); }
      else { simChip.textContent = 'idle'; simChip.classList.add('gi-idle'); }
    }

    function refreshSim() {
      if (destroyed || !sim) return null;
      var res = sim.evaluate();
      lastSimResult = res;

      // live classes: wireLive wires + elementLive loads
      clearKeySet(liveKeys, 'is-live');
      Object.keys(res.wireLive || {}).forEach(function (wid) {
        if (res.wireLive[wid]) addKeyToSet(keyOf('wire', wid), 'is-live', liveKeys);
      });
      Object.keys(res.elementLive || {}).forEach(function (eid) {
        if (res.elementLive[eid]) {
          addKeyToSet(keyOf('internal', eid), 'is-live', liveKeys);
          addKeyToSet(keyOf('component', eid), 'is-live', liveKeys);
        }
      });

      Object.keys(simContactButtons).forEach(function (cid) {
        var btn = simContactButtons[cid];
        var st = res.contactStates && (res.contactStates[cid] === 'open' || res.contactStates[cid] === 'closed')
          ? res.contactStates[cid]
          : (sim.getStates()[cid] || 'open');
        btn.classList.toggle('is-closed', st === 'closed');
        btn.classList.toggle('is-open', st === 'open');
        btn.setAttribute('data-state', st);
        btn.setAttribute('aria-pressed', st === 'closed' ? 'true' : 'false');
        var stEl = btn.querySelector('.gi-sim-cstate');
        if (stEl) stEl.textContent = st;
        var def = internalById[cid];
        var tip = 'Click to toggle ' + cid + ': currently ' + st;
        if (def && def.closes_when && def.closes_when.coil) {
          tip += ' (closes when coil ' + def.closes_when.coil + ' is ' + (def.closes_when.state || 'energized') + ')';
        }
        btn.title = tip;
      });

      renderSimStatus(res);
      updateSimChip(res);
      return res;
    }

    function buildSimPanel() {
      simPanel = el(doc, 'div', 'gi-sim' + (simCollapsed ? ' gi-collapsed' : ''));
      simToggle = el(doc, 'button', 'gi-sim-toggle');
      simToggle.type = 'button';
      simToggle.setAttribute('aria-expanded', simCollapsed ? 'false' : 'true');
      simToggle.appendChild(el(doc, 'span', 'gi-sim-title', 'Simulate'));
      simChip = el(doc, 'span', 'gi-sim-chip gi-idle', '');
      simToggle.appendChild(simChip);

      simBody = el(doc, 'div', 'gi-sim-body' + (simCollapsed ? ' gi-hidden' : ''));
      simStatus = el(doc, 'div', 'gi-sim-status');
      simStatus.setAttribute('aria-live', 'polite');
      simBody.appendChild(simStatus);

      var contactIds = sim.getAllContacts();
      if (contactIds.length) {
        var cwrap = el(doc, 'div', 'gi-sim-contacts');
        contactIds.forEach(function (cid) {
          var def = internalById[cid] || null;
          var cname = def && def.name !== undefined && def.name !== null && def.name !== '' ? String(def.name) : cid;
          var btn = el(doc, 'button', 'gi-sim-contact');
          btn.type = 'button';
          btn.setAttribute('data-contact-id', cid);
          btn.appendChild(el(doc, 'span', 'gi-sim-dot'));
          btn.appendChild(el(doc, 'span', 'gi-sim-cname', cname));
          btn.appendChild(el(doc, 'span', 'gi-sim-cstate', 'open'));
          btn.addEventListener('click', function (ev) {
            if (ev && ev.preventDefault) ev.preventDefault();
            var cur = lastSimResult && lastSimResult.contactStates ? lastSimResult.contactStates[cid] : 'open';
            if (cur !== 'open' && cur !== 'closed') cur = 'open';
            sim.setContact(cid, cur === 'closed' ? 'open' : 'closed');
            refreshSim();
            if (selected && selected.kind === 'internal' && selected.id === cid) renderInspector();
          });
          simContactButtons[cid] = btn;
          cwrap.appendChild(btn);
        });
        simBody.appendChild(cwrap);
      }

      var actions = el(doc, 'div', 'gi-sim-actions');
      var resetBtn = el(doc, 'button', 'gi-sim-reset', 'Reset');
      resetBtn.type = 'button';
      resetBtn.title = 'Reset contacts to the as-drawn states in the page YAML';
      resetBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        sim.reset();
        refreshSim();
        if (selected && selected.kind === 'internal') renderInspector();
      });
      actions.appendChild(resetBtn);
      simBody.appendChild(actions);

      simPanel.appendChild(simToggle);
      simPanel.appendChild(simBody);
      ui.appendChild(simPanel);

      simToggle.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        simCollapsed = !simCollapsed;
        simPanel.classList.toggle('gi-collapsed', simCollapsed);
        simBody.classList.toggle('gi-hidden', simCollapsed);
        simToggle.setAttribute('aria-expanded', simCollapsed ? 'false' : 'true');
      });

      refreshSim();
    }

    var hasContacts = sim.getAllContacts().length > 0;
    var hasBatteryComponent = asArray(yaml.components).some(function (c) { return c && c.type === 'battery'; });
    if (hasContacts || hasBatteryComponent) buildSimPanel();

    // =========================================================================
    // destroy
    // =========================================================================

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cleanupPress();
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (svg) {
        svg.removeEventListener('pointerdown', onSvgPointerDown);
        svg.removeEventListener('pointermove', onSvgPointerMove);
        svg.removeEventListener('pointerleave', onSvgPointerLeave);
        svg.removeEventListener('click', onSvgClick);
        if (svg.parentNode) svg.parentNode.removeChild(svg);
      }
      UI_EVENTS.forEach(function (t) { ui.removeEventListener(t, stopUiEvent); });
      if (ui && ui !== overlay && ui.parentNode) ui.parentNode.removeChild(ui);
      if (createdOverlay && overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (!hadHostClass && container.classList) container.classList.remove('gi-svg-host');
      clearKeySet(selectedKeys, 'is-selected');
      clearKeySet(netKeys, 'is-net');
      clearKeySet(liveKeys, 'is-live');
      visualMap.clear();
      selected = null;
      hoverKey = null;
      simContactButtons = Object.create(null);
      simPanel = simToggle = simChip = simBody = simStatus = null;
      inspector = toastEl = null;
    }

    return {
      destroy: destroy,
      select: select,
      clearSelection: clearSelection,
      getSelected: getSelected,
      refresh: function () { return refreshSim(); },
      getSimulation: function () { return sim; }
    };
  }

  global.GyattInteractive = {
    VERSION: '1.0.0',
    mount: mount
  };
})(typeof window !== 'undefined' ? window : globalThis);
