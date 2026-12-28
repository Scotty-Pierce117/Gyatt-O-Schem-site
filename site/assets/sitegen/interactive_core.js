/* interactive_core.js — pure connectivity + contact-state simulation for the interactive
 * wiring-diagram viewer. No DOM APIs, no dependencies.
 *
 * Loaded as a plain <script> it attaches `window.GyattInteractiveCore`; in Node it sets
 * `module.exports`. See README-style header comments on each export below.
 *
 * Page YAML shape (schema v2):
 *   components: [{id, type, name, pins: {pinName: [x,y]}}]
 *   internals:  [{id, type: fuse|coil|contact|lamp|diode|resistor, name?, rating?, part_of?,
 *                 state?: 'open'|'closed', closes_when?: {coil, state}, pins: {pinName: [x,y]}}]
 *   wires:      [{id, from, to, color?, zones?, connectors?, waypoints?, verified}]
 *                 endpoints: "elem.pin" | "splice:<id>" | "ground:<gid>" | "ground:<gid>.<pin>"
 *                            | "offpage:<id>" | [x, y] (bare coordinate = open lead)
 *   splices, grounds, offpages, connectors, labels ...
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) root.GyattInteractiveCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var LOAD_TYPES = { coil: true, motor: true, lamp: true, resistor: true };
  var LOAD_TYPE_LIST = ['coil', 'motor', 'lamp', 'resistor'];
  var BATTERY_POS_PINS = { pos: true, '+': true, 'b+': true };
  var GROUND_NODE = '__ground__';

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function asArray(x) { return Array.isArray(x) ? x : []; }

  function nameOrId(obj) {
    if (!obj) return '';
    return obj.name !== undefined && obj.name !== null ? String(obj.name) : String(obj.id);
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Parse an endpoint ref string into a small descriptor (or null for coordinates). */
  function parseRef(ref) {
    if (typeof ref !== 'string' || !ref) return null;
    if (ref.indexOf('ground:') === 0) {
      var g = ref.slice(7);
      var gd = g.indexOf('.');
      return gd >= 0
        ? { type: 'ground', id: g.slice(0, gd), pin: g.slice(gd + 1), ref: ref }
        : { type: 'ground', id: g, pin: null, ref: ref };
    }
    if (ref.indexOf('offpage:') === 0) return { type: 'offpage', id: ref.slice(8), ref: ref };
    if (ref.indexOf('splice:') === 0) return { type: 'splice', id: ref.slice(7), ref: ref };
    var dot = ref.indexOf('.');
    if (dot > 0) return { type: 'pin', id: ref.slice(0, dot), pin: ref.slice(dot + 1), ref: ref };
    return { type: 'raw', id: ref, pin: null, ref: ref };
  }

  /** Resolve a wire colour code ("B", "B/L") against the manual legend. */
  function resolveColor(color, legend) {
    if (!color) return null;
    var code = String(color);
    var parts = code.split('/');
    function lookup(c) {
      var key = String(c).trim().toUpperCase();
      var entry = null;
      if (legend && typeof legend === 'object') {
        if (Object.prototype.hasOwnProperty.call(legend, key)) entry = legend[key];
        else if (Object.prototype.hasOwnProperty.call(legend, String(c).trim())) entry = legend[String(c).trim()];
        else {
          var keys = Object.keys(legend);
          for (var i = 0; i < keys.length; i++) {
            if (keys[i].toUpperCase() === key) { entry = legend[keys[i]]; break; }
          }
        }
      }
      var name = entry && entry.name !== undefined && entry.name !== null ? String(entry.name) : null;
      var hex = entry && entry.hex !== undefined && entry.hex !== null ? String(entry.hex) : null;
      return { code: key, name: name, hex: hex, known: !!(name || hex) };
    }
    return {
      code: code,
      base: lookup(parts[0]),
      stripe: parts.length > 1 && parts[1] ? lookup(parts[1]) : null
    };
  }

  /** Same normalisation as the manual project's link builder norm_name(). */
  function normalizeName(name) {
    var s = String(name === null || name === undefined ? '' : name).toUpperCase();
    s = s.replace(/&/g, ' AND ');
    s = s.replace(/\([^)]*\)/g, ' ');
    s = s.replace(/\[[^\]]*\]/g, ' ');
    s = s.replace(/[^A-Z0-9\/ ]+/g, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    var toks = s ? s.split(' ') : [];
    var out = [];
    for (var i = 0; i < toks.length; i++) {
      var w = toks[i];
      if (w.length > 3 && /IES$/.test(w)) w = w.slice(0, -3) + 'Y';
      else if (w.length > 3 && /(CHES|SHES|SES|XES)$/.test(w)) w = w.slice(0, -2);
      else if (w.length > 2 && /S$/.test(w) && !/SS$/.test(w)) w = w.slice(0, -1);
      out.push(w);
    }
    s = out.join(' ');
    s = s.replace(/AIR CONDITIONING/g, 'A/C').replace(/A\/C/g, 'AC');
    s = s.replace(/WINDSHIELD WIPER/g, 'WIPER');
    s = s.replace(/BACK UP/g, 'BACK-UP');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  // ---------------------------------------------------------------------------
  // Union-find (mirrors check_page.py UF; null-prototype parent map so arbitrary
  // endpoint refs such as "constructor" / "__proto__" are safe).
  // ---------------------------------------------------------------------------

  function UnionFind() {
    this.parent = Object.create(null);
  }
  UnionFind.prototype.find = function (x) {
    x = String(x);
    var p = this.parent;
    if (p[x] === undefined) { p[x] = x; return x; }
    var r = x;
    while (p[r] !== r) r = p[r];
    while (p[x] !== r) { var next = p[x]; p[x] = r; x = next; }
    return r;
  };
  UnionFind.prototype.union = function (a, b) {
    var ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  };

  // ---------------------------------------------------------------------------
  // Ref registry: every pin / ground point / splice / offpage node declared on the page.
  // Same rules as check_page.py section 2.
  // ---------------------------------------------------------------------------

  function collectRefs(yaml) {
    yaml = yaml || {};
    var reg = Object.create(null);
    var order = [];
    function add(ref) {
      if (!reg[ref]) { reg[ref] = true; order.push(ref); }
    }
    asArray(yaml.components).forEach(function (c) {
      if (!c || c.id === undefined || c.id === null) return;
      Object.keys(c.pins || {}).forEach(function (p) { add(c.id + '.' + p); });
    });
    asArray(yaml.internals).forEach(function (it) {
      if (!it || it.id === undefined || it.id === null) return;
      Object.keys(it.pins || {}).forEach(function (p) { add(it.id + '.' + p); });
    });
    var groundRefs = [];
    asArray(yaml.grounds).forEach(function (g) {
      if (!g || g.id === undefined || g.id === null) return;
      var gid = String(g.id);
      if (g.pins && typeof g.pins === 'object' && Object.keys(g.pins).length) {
        Object.keys(g.pins).forEach(function (name) {
          var ref = 'ground:' + gid + '.' + name;
          add(ref);
          groundRefs.push(ref);
        });
      }
      if (Object.prototype.hasOwnProperty.call(g, 'at') && g.at !== undefined && g.at !== null) {
        var ref2 = 'ground:' + gid;
        add(ref2);
        groundRefs.push(ref2);
      }
    });
    asArray(yaml.offpages).forEach(function (op) {
      if (op && op.id !== undefined && op.id !== null) add('offpage:' + op.id);
    });
    asArray(yaml.splices).forEach(function (sp) {
      if (sp && sp.id !== undefined && sp.id !== null) add('splice:' + sp.id);
    });
    return { reg: reg, order: order, groundRefs: groundRefs };
  }

  // ---------------------------------------------------------------------------
  // Static connectivity (as-drawn nets)
  // ---------------------------------------------------------------------------

  /**
   * buildStaticNets(yaml) → connectivity object (see createConnectivity).
   *
   * Unions:
   *   - wires whose from & to are both string endpoint refs
   *   - fuse internals (pins[0] — pins[1])  [a fuse is a continuous conductor]
   *   - contact internals whose as-drawn state === "closed" (pins[0] — pins[1])
   *   - every declared ground pin / point into the single node "__ground__"
   * Bare-coordinate wire endpoints never union with anything; they only leave the other
   * endpoint attached to its net. Splices and offpage refs connect wires because the wires
   * share the same "splice:<id>" / "offpage:<id>" node.
   */
  function buildStaticNets(yaml) {
    yaml = yaml || {};
    var refs = collectRefs(yaml);
    var groundRefs = refs.groundRefs;
    var uf = new UnionFind();

    var wires = asArray(yaml.wires);
    var components = asArray(yaml.components);
    var internals = asArray(yaml.internals);
    var grounds = asArray(yaml.grounds);
    var splices = asArray(yaml.splices);
    var offpages = asArray(yaml.offpages);
    var connectors = asArray(yaml.connectors);

    var wiresById = Object.create(null);
    var wireOrder = Object.create(null);
    wires.forEach(function (w, i) {
      if (!w || w.id === undefined || w.id === null) return;
      var wid = String(w.id);
      if (!wiresById[wid]) { wiresById[wid] = w; wireOrder[wid] = i; }
    });

    // Element catalogue (kind by id + display order).
    var elementKindById = Object.create(null);
    var elementOrder = Object.create(null);
    var elementSeen = Object.create(null);
    var elementCount = 0;
    function registerElement(kind, obj) {
      if (!obj || obj.id === undefined || obj.id === null) return;
      var id = String(obj.id);
      if (!elementSeen[id]) {
        elementSeen[id] = true;
        elementKindById[id] = kind;
        elementOrder[id] = elementCount++;
      }
    }
    components.forEach(function (c) { registerElement('component', c); });
    internals.forEach(function (it) { registerElement('internal', it); });
    connectors.forEach(function (c) { registerElement('connector', c); });
    grounds.forEach(function (g) { registerElement('ground', g); });
    splices.forEach(function (sp) { registerElement('splice', sp); });
    offpages.forEach(function (op) { registerElement('offpage', op); });

    // 1) wires (string-string only)
    wires.forEach(function (w) {
      if (!w) return;
      var a = w.from, b = w.to;
      if (typeof a === 'string' && a && typeof b === 'string' && b) uf.union(a, b);
    });
    // 2) fuses and closed contacts
    internals.forEach(function (it) {
      if (!it || it.id === undefined || it.id === null) return;
      var pins = Object.keys(it.pins || {});
      if (pins.length < 2) return;
      if (it.type === 'fuse') {
        uf.union(it.id + '.' + pins[0], it.id + '.' + pins[1]);
      } else if (it.type === 'contact' && it.state === 'closed') {
        uf.union(it.id + '.' + pins[0], it.id + '.' + pins[1]);
      }
    });
    // 3) grounds → single "__ground__" node
    groundRefs.forEach(function (ref) { uf.union(ref, GROUND_NODE); });
    var groundRoot = uf.find(GROUND_NODE);

    // Per-wire root (first string endpoint that exists; null when both ends are coordinates).
    var wireRoot = Object.create(null);
    wires.forEach(function (w) {
      if (!w || w.id === undefined || w.id === null) return;
      var wid = String(w.id);
      if (Object.prototype.hasOwnProperty.call(wireRoot, wid)) return;
      var r = null;
      if (typeof w.from === 'string' && w.from) r = uf.find(w.from);
      if (r === null && typeof w.to === 'string' && w.to) r = uf.find(w.to);
      wireRoot[wid] = r;
    });

    // Per-element pin roots: elementPins[id][pinName] = root
    var elementPins = Object.create(null);
    function fillPins(list) {
      list.forEach(function (it) {
        if (!it || it.id === undefined || it.id === null) return;
        var id = String(it.id);
        if (elementPins[id]) return;
        var map = Object.create(null);
        Object.keys(it.pins || {}).forEach(function (p) { map[p] = uf.find(id + '.' + p); });
        elementPins[id] = map;
      });
    }
    fillPins(components);
    fillPins(internals);

    // Grouped nets: root -> { root, wires, elements, pins, points, connectors }
    var nets = new Map();
    function getNet(root) {
      var n = nets.get(root);
      if (!n) {
        n = { root: root, wires: [], elements: [], pins: [], points: [], connectors: [] };
        nets.set(root, n);
      }
      return n;
    }
    var netElementSeen = new Map();
    function addNetElement(n, kind, id) {
      var seen = netElementSeen.get(n.root);
      if (!seen) { seen = Object.create(null); netElementSeen.set(n.root, seen); }
      var k = kind + '|' + id;
      if (seen[k]) return;
      seen[k] = true;
      n.elements.push({ kind: kind, id: id });
    }

    wires.forEach(function (w) {
      if (!w || w.id === undefined || w.id === null) return;
      var wid = String(w.id);
      if (wiresById[wid] !== w) return;
      var r = wireRoot[wid];
      if (r === null || r === undefined) return;
      getNet(r).wires.push(wid);
    });

    [['component', components], ['internal', internals]].forEach(function (pair) {
      var kind = pair[0];
      pair[1].forEach(function (it) {
        if (!it || it.id === undefined || it.id === null) return;
        var id = String(it.id);
        var map = elementPins[id];
        if (!map) return;
        Object.keys(map).forEach(function (p) {
          var n = getNet(map[p]);
          n.pins.push({ ref: id + '.' + p, kind: kind, id: id, pin: p });
          addNetElement(n, kind, id);
        });
      });
    });

    grounds.forEach(function (g) {
      if (!g || g.id === undefined || g.id === null) return;
      var gid = String(g.id);
      var hasPins = g.pins && typeof g.pins === 'object' && Object.keys(g.pins).length;
      if (hasPins) {
        Object.keys(g.pins).forEach(function (p) {
          var ref = 'ground:' + gid + '.' + p;
          var n = getNet(uf.find(ref));
          n.points.push({ kind: 'ground', id: gid, ref: ref, pin: p });
          addNetElement(n, 'ground', gid);
        });
      }
      if (Object.prototype.hasOwnProperty.call(g, 'at') && g.at !== undefined && g.at !== null) {
        var ref2 = 'ground:' + gid;
        var n2 = getNet(uf.find(ref2));
        n2.points.push({ kind: 'ground', id: gid, ref: ref2 });
        addNetElement(n2, 'ground', gid);
      }
    });
    splices.forEach(function (sp) {
      if (!sp || sp.id === undefined || sp.id === null) return;
      var id = String(sp.id);
      var ref = 'splice:' + id;
      var n = getNet(uf.find(ref));
      n.points.push({ kind: 'splice', id: id, ref: ref });
      addNetElement(n, 'splice', id);
    });
    offpages.forEach(function (op) {
      if (!op || op.id === undefined || op.id === null) return;
      var id = String(op.id);
      var ref = 'offpage:' + id;
      var n = getNet(uf.find(ref));
      n.points.push({ kind: 'offpage', id: id, ref: ref });
      addNetElement(n, 'offpage', id);
    });

    // Connectors passed by the wires of each net.
    nets.forEach(function (n) {
      var seen = Object.create(null);
      n.wires.forEach(function (wid) {
        asArray(wiresById[wid].connectors).forEach(function (cid) {
          cid = String(cid);
          if (!seen[cid]) { seen[cid] = true; n.connectors.push(cid); }
        });
      });
      n.connectors.sort(function (a, b) {
        var ia = elementOrder[a], ib = elementOrder[b];
        if (ia === undefined) ia = 1e9;
        if (ib === undefined) ib = 1e9;
        return ia - ib;
      });
    });

    function wireCmp(a, b) {
      var ia = wireOrder[a], ib = wireOrder[b];
      if (ia === undefined) ia = 1e9;
      if (ib === undefined) ib = 1e9;
      return ia - ib;
    }
    function elementCmp(a, b) {
      var ia = elementOrder[a.id], ib = elementOrder[b.id];
      if (ia === undefined) ia = 1e9;
      if (ib === undefined) ib = 1e9;
      if (ia !== ib) return ia - ib;
      return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
    }
    function copyMember(m) {
      var c = {};
      Object.keys(m).forEach(function (k) { c[k] = m[k]; });
      return c;
    }
    function emptyMembers(root) {
      return { root: root, wires: [], elements: [], pins: [], points: [], connectors: [] };
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /** Root node of an endpoint ref string ("battery.pos", "splice:sp1", ...); null if not a string. */
    function rootOf(ref) {
      if (typeof ref !== 'string' || !ref) return null;
      return uf.find(ref);
    }

    /** Unique net roots touched by an element's pins / point. */
    function netRootsOfElement(kind, id) {
      if (id === undefined || id === null) return [];
      id = String(id);
      if (kind === 'wire') {
        var wr = wireRoot[id];
        return wr === null || wr === undefined ? [] : [wr];
      }
      if (kind === 'ground') {
        // every declared ground pin / point (harness or point) is unified into "__ground__"
        return [groundRoot];
      }
      if (kind === 'splice' || kind === 'offpage') {
        return [uf.find(kind + ':' + id)];
      }
      if (kind === 'component' || kind === 'internal') {
        var pins = elementPins[id];
        if (!pins) return [];
        var out = [], seen = Object.create(null);
        Object.keys(pins).forEach(function (p) {
          var r = pins[p];
          if (!seen[r]) { seen[r] = true; out.push(r); }
        });
        return out;
      }
      return [];
    }

    /** Primary net root of an element (first pin in YAML order) or null. */
    function netOfElement(kind, id) {
      var roots = netRootsOfElement(kind, id);
      return roots.length ? roots[0] : null;
    }

    function netOfWire(id) {
      if (id === undefined || id === null) return null;
      var r = wireRoot[String(id)];
      return r === null || r === undefined ? null : r;
    }

    function resolveRoots(arg) {
      if (arg === null || arg === undefined) return [];
      if (typeof arg === 'object') {
        if (arg.kind !== undefined && arg.kind !== null && arg.id !== undefined && arg.id !== null) {
          return netRootsOfElement(String(arg.kind), String(arg.id));
        }
        if (arg.id !== undefined && arg.id !== null) return netRootsOfElement('wire', String(arg.id));
        return [];
      }
      var s = String(arg);
      if (!s) return [];
      if (wiresById[s]) return netRootsOfElement('wire', s);
      if (elementKindById[s]) return netRootsOfElement(elementKindById[s], s);
      return [uf.find(s)]; // raw endpoint ref
    }

    /** Grouped members of one net root (copies). */
    function membersOfRoot(root) {
      var n = nets.get(root);
      if (!n) return emptyMembers(root);
      return {
        root: root,
        wires: n.wires.slice().sort(wireCmp),
        elements: n.elements.map(copyMember).sort(elementCmp),
        pins: n.pins.map(copyMember),
        points: n.points.map(copyMember),
        connectors: n.connectors.slice()
      };
    }

    /**
     * Grouped members of every net touched by `arg`:
     *   arg = wire id | element id | endpoint ref | {kind, id}
     * Returns { roots, wires:[wireId...], elements:[{kind,id}...], pins, points, connectors }.
     */
    function membersInNet(arg) {
      var roots = resolveRoots(arg);
      var out = { roots: roots.slice(), wires: [], elements: [], pins: [], points: [], connectors: [] };
      var seenW = Object.create(null), seenE = Object.create(null), seenC = Object.create(null);
      roots.forEach(function (root) {
        var n = nets.get(root);
        if (!n) return;
        n.wires.forEach(function (w) { if (!seenW[w]) { seenW[w] = true; out.wires.push(w); } });
        n.elements.forEach(function (e) {
          var k = e.kind + '|' + e.id;
          if (!seenE[k]) { seenE[k] = true; out.elements.push({ kind: e.kind, id: e.id }); }
        });
        n.connectors.forEach(function (c) { if (!seenC[c]) { seenC[c] = true; out.connectors.push(c); } });
        n.pins.forEach(function (p) { out.pins.push(copyMember(p)); });
        n.points.forEach(function (p) { out.points.push(copyMember(p)); });
      });
      out.wires.sort(wireCmp);
      out.elements.sort(elementCmp);
      out.pins.sort(function (a, b) { return wireCmp(a.ref, b.ref) || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0); });
      out.connectors.sort(function (a, b) {
        var ia = elementOrder[a], ib = elementOrder[b];
        if (ia === undefined) ia = 1e9;
        if (ib === undefined) ib = 1e9;
        return ia - ib;
      });
      return out;
    }

    function wiresInNet(arg) { return membersInNet(arg).wires; }
    function elementsInNet(arg) { return membersInNet(arg).elements; }

    return {
      yaml: yaml,
      uf: uf,
      groundRoot: groundRoot,
      groundNode: GROUND_NODE,
      wireRoot: wireRoot,
      elementPins: elementPins,
      nets: nets,
      rootOf: rootOf,
      netOfWire: netOfWire,
      netRootsOfElement: netRootsOfElement,
      netOfElement: netOfElement,
      membersOfRoot: membersOfRoot,
      membersInNet: membersInNet,
      wiresInNet: wiresInNet,
      elementsInNet: elementsInNet
    };
  }

  /** createConnectivity(yaml) — public alias of buildStaticNets(yaml). */
  function createConnectivity(yaml) {
    return buildStaticNets(yaml || {});
  }

  // ---------------------------------------------------------------------------
  // Simulation — exact JS port of engine/check_page.py section 4 (lines ~222-269)
  // ---------------------------------------------------------------------------

  /**
   * createSimulation(yaml) → {
   *   getAllContacts(): [contactId...]                     (YAML order)
   *   setContact(id, "open"|"closed"): sim                 (throws on unknown id / bad state)
   *   setAll(stateMap): sim                                (missing contacts keep YAML as-drawn state)
   *   reset(): sim                                         (back to YAML as-drawn states)
   *   getStates(): {contactId: "open"|"closed"}            (effective states)
   *   evaluate(): {
   *     short, loadsOn:[{id,name}], offPage:[{id,name,side}], batteryFound,
   *     wireLive:{wireId:bool}, elementLive:{loadId:bool}, contactStates:{contactId:state}
   *   }
   *   getScenarios(limit=1024): [{contactId:state}...]     (all open/closed combos, like checker)
   *   getLoads(): [{id,name,pins}]
   *   batteryPositiveRefs: [ref...], groundRefs: [ref...]
   * }
   *
   * Port notes (kept identical to check_page.py):
   *   - battery positive pins: components with type "battery", pins named pos / + / b+
   *   - loads: internals then components with type coil | motor | lamp | resistor
   *   - wires are unioned only when both endpoints are strings in the declared pin registry
   *   - fuses are always unioned (pins[0]—pins[1]); grounds all union to "__ground__"
   *   - contacts are unioned when their effective state is "closed"
   *   - short: battery-positive root === ground root
   *   - load on: one pin supplied (== bp root) AND one pin grounded (== ground root)
   *   - offPage (checker's "other"): supplied XOR grounded (one side not on this page)
   *   - no battery positive pin → batteryFound false, short false, no loads, nothing live
   * Extra fields beyond the checker: wireLive, elementLive, contactStates, offPage[].side.
   */
  function createSimulation(yaml) {
    yaml = yaml || {};
    var refs = collectRefs(yaml);
    var reg = refs.reg;
    var groundRefs = refs.groundRefs;

    var wires = asArray(yaml.wires);
    var components = asArray(yaml.components);
    var internals = asArray(yaml.internals);

    var batteryPos = [];
    components.forEach(function (c) {
      if (!c || c.type !== 'battery' || c.id === undefined || c.id === null) return;
      Object.keys(c.pins || {}).forEach(function (p) {
        if (BATTERY_POS_PINS[p]) batteryPos.push(String(c.id) + '.' + p);
      });
    });

    var loads = [];
    internals.forEach(function (it) {
      if (!it || !LOAD_TYPES[it.type] || it.id === undefined || it.id === null) return;
      loads.push({ id: String(it.id), name: nameOrId(it), pins: Object.keys(it.pins || {}) });
    });
    components.forEach(function (c) {
      if (!c || !LOAD_TYPES[c.type] || c.id === undefined || c.id === null) return;
      loads.push({ id: String(c.id), name: nameOrId(c), pins: Object.keys(c.pins || {}) });
    });

    var contacts = [];
    var contactById = Object.create(null);
    internals.forEach(function (it) {
      if (!it || it.type !== 'contact' || it.id === undefined || it.id === null) return;
      var id = String(it.id);
      if (contactById[id]) return;
      var def = {
        id: id,
        pins: Object.keys(it.pins || {}),
        yamlState: it.state === 'closed' ? 'closed' : 'open'
      };
      contactById[id] = def;
      contacts.push(def);
    });

    var fuses = [];
    internals.forEach(function (it) {
      if (!it || it.type !== 'fuse' || it.id === undefined || it.id === null) return;
      fuses.push({ id: String(it.id), pins: Object.keys(it.pins || {}) });
    });

    var overrides = Object.create(null);

    function effectiveState(id) {
      var o = overrides[id];
      if (o === 'open' || o === 'closed') return o;
      var def = contactById[id];
      return def ? def.yamlState : 'open';
    }

    function getAllContacts() {
      return contacts.map(function (c) { return c.id; });
    }

    function currentStates() {
      var out = {};
      contacts.forEach(function (c) { out[c.id] = effectiveState(c.id); });
      return out;
    }

    function setContact(id, state) {
      id = String(id);
      if (!contactById[id]) throw new Error('Unknown contact: ' + id);
      if (state !== 'open' && state !== 'closed') {
        throw new Error('Invalid contact state for ' + id + ': ' + String(state) + ' (expected "open" or "closed")');
      }
      overrides[id] = state;
      return api;
    }

    function setAll(stateMap) {
      stateMap = stateMap || {};
      var next = Object.create(null);
      contacts.forEach(function (c) {
        var has = Object.prototype.hasOwnProperty.call(stateMap, c.id);
        if (!has) return; // fall back to YAML as-drawn state
        var s = stateMap[c.id];
        if (s !== 'open' && s !== 'closed') {
          throw new Error('Invalid contact state for ' + c.id + ': ' + String(s) + ' (expected "open" or "closed")');
        }
        next[c.id] = s;
      });
      overrides = next;
      return api;
    }

    function reset() {
      overrides = Object.create(null);
      return api;
    }

    function evaluate() {
      var uf = new UnionFind();

      // 1) wires (both endpoints strings and declared pins/points)
      wires.forEach(function (w) {
        if (!w) return;
        var a = w.from, b = w.to;
        if (typeof a === 'string' && typeof b === 'string' && reg[a] && reg[b]) uf.union(a, b);
      });
      // 2) fuses
      fuses.forEach(function (f) {
        if (f.pins.length >= 2) uf.union(f.id + '.' + f.pins[0], f.id + '.' + f.pins[1]);
      });
      // 3) grounds
      groundRefs.forEach(function (ref) { uf.union(ref, GROUND_NODE); });
      // 4) closed contacts
      contacts.forEach(function (c) {
        if (effectiveState(c.id) === 'closed' && c.pins.length >= 2) {
          uf.union(c.id + '.' + c.pins[0], c.id + '.' + c.pins[1]);
        }
      });

      var wireLive = {};
      var elementLive = {};
      wires.forEach(function (w) {
        if (w && w.id !== undefined && w.id !== null) wireLive[String(w.id)] = false;
      });
      loads.forEach(function (l) { elementLive[l.id] = false; });

      var result = {
        short: false,
        loadsOn: [],
        offPage: [],
        batteryFound: false,
        wireLive: wireLive,
        elementLive: elementLive,
        contactStates: {}
      };
      contacts.forEach(function (c) { result.contactStates[c.id] = effectiveState(c.id); });

      if (batteryPos.length) {
        result.batteryFound = true;
        var bp = uf.find(batteryPos[0]);
        var gp = uf.find(GROUND_NODE);
        result.short = bp === gp;

        loads.forEach(function (l) {
          var roots = l.pins.map(function (p) { return uf.find(l.id + '.' + p); });
          var grounded = false, supplied = false;
          for (var i = 0; i < roots.length; i++) {
            if (roots[i] === gp) grounded = true;
            if (roots[i] === bp) supplied = true;
          }
          if (supplied && grounded) {
            result.loadsOn.push({ id: l.id, name: l.name });
            elementLive[l.id] = true;
          } else if (supplied || grounded) {
            result.offPage.push({ id: l.id, name: l.name, side: supplied ? 'supplied' : 'grounded' });
          }
        });

        wires.forEach(function (w) {
          if (!w || w.id === undefined || w.id === null) return;
          var wid = String(w.id);
          var live = false;
          if (typeof w.from === 'string' && reg[w.from] && uf.find(w.from) === bp) live = true;
          else if (typeof w.to === 'string' && reg[w.to] && uf.find(w.to) === bp) live = true;
          wireLive[wid] = live;
        });
      }

      return result;
    }

    function getScenarios(limit) {
      limit = limit === undefined || limit === null ? 1024 : Number(limit);
      var n = contacts.length;
      if (n > 20) return [];
      var count = Math.pow(2, n);
      if (count > limit) return [];
      var out = [];
      for (var mask = 0; mask < count; mask++) {
        var state = {};
        for (var i = 0; i < n; i++) state[contacts[i].id] = (mask & (1 << i)) ? 'closed' : 'open';
        out.push(state);
      }
      return out;
    }

    var api = {
      yaml: yaml,
      getAllContacts: getAllContacts,
      setContact: setContact,
      setAll: setAll,
      reset: reset,
      evaluate: evaluate,
      getStates: currentStates,
      currentStates: currentStates,
      getScenarios: getScenarios,
      getLoads: function () { return loads.map(function (l) { return { id: l.id, name: l.name, pins: l.pins.slice() }; }); },
      batteryPositiveRefs: batteryPos.slice(),
      groundRefs: groundRefs.slice(),
      loadTypes: LOAD_TYPE_LIST.slice()
    };
    return api;
  }

  return {
    VERSION: '1.0.0',
    GROUND_NODE: GROUND_NODE,
    LOAD_TYPES: LOAD_TYPE_LIST,
    UnionFind: UnionFind,
    asArray: asArray,
    escapeHtml: escapeHtml,
    parseRef: parseRef,
    resolveColor: resolveColor,
    normalizeName: normalizeName,
    collectRefs: collectRefs,
    buildStaticNets: buildStaticNets,
    createConnectivity: createConnectivity,
    createSimulation: createSimulation
  };
});
