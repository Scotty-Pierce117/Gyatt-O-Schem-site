/* walkthrough_app.js — browser UI runtime for guided walkthroughs (published procedure
 * pages) and browser-local project recipe checklists.
 *
 * Plain browser script, no modules, no dependencies. Requires walkthrough_core.js to be
 * loaded first (window.GyattWalkthroughCore). Procedure pages also embed the standard
 * interactive diagram stage and load interactive_core.js / interactive_app.js / circuit.js.
 *
 * Procedure page markup:
 *   <section data-gyatt-walkthrough data-manual-id data-circuit-id data-procedure-id
 *            data-walkthrough-url data-safety-level>
 *     <div data-walkthrough-status></div>
 *     <div data-sg-stage ...> (standard [data-sg-diagram] stage) </div>
 *     <div data-walkthrough-root></div>
 *   </section>
 *
 * Recipe page markup:
 *   <section data-gyatt-recipe-checklist data-manual-id data-circuit-id data-recipe-id
 *            data-recipe-title data-recipe-url data-safety-level>
 *     <div data-recipe-status></div>
 *     <div data-recipe-checklist-root></div>
 *   </section>
 *
 * Exposes window.__gyattWalkthrough (procedure controller) and
 * window.__gyattRecipeChecklist (recipe controller) for debugging / tests.
 */
(function () {
  'use strict';

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  function getCore() {
    return window.GyattWalkthroughCore || null;
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function appendAll(parent, children) {
    (children || []).forEach(function (child) {
      if (child) parent.appendChild(child);
    });
    return parent;
  }

  function setStatus(node, text, isError) {
    if (!node) return;
    node.textContent = String(text || '');
    node.hidden = false;
    if (node.classList) {
      node.classList.toggle('is-error', !!isError);
      node.classList.toggle('is-ready', !isError && !!text);
    }
  }

  function readAttr(node, name, fallback) {
    var value = node && node.getAttribute ? node.getAttribute(name) : null;
    return value === null || value === undefined || value === '' ? (fallback || '') : value;
  }

  function safeLocalStorage(core) {
    try {
      if (window.localStorage) return window.localStorage;
    } catch (e) { /* storage blocked */ }
    return core && typeof core.createMemoryStorage === 'function'
      ? core.createMemoryStorage()
      : null;
  }

  function sanitizeFilename(value) {
    return String(value || 'session').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'session';
  }

  function downloadText(filename, text, mime) {
    try {
      var blob = new Blob([String(text)], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(function () {
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        if (anchor.parentNode) anchor.parentNode.removeChild(anchor);
      }, 1500);
      return true;
    } catch (e) {
      return false;
    }
  }

  function safetyLabel(core, level) {
    var key = String(level || '');
    if (!key) return 'Safety level unspecified';
    var label = core.SAFETY_LABELS && core.SAFETY_LABELS[key] ? core.SAFETY_LABELS[key] : key;
    return key + ' \u00b7 ' + label;
  }

  function safetyKind(level) {
    if (level === 'safe') return 'safety-safe';
    if (level === 'caution') return 'safety-caution';
    if (level === 'professional_only') return 'safety-professional';
    return 'neutral';
  }

  function makeSafetyBadge(core, level) {
    var span = make('span', 'badge badge-' + safetyKind(level), safetyLabel(core, level));
    span.setAttribute('data-safety-level', String(level || ''));
    return span;
  }

  function fetchJson(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return res.json();
    });
  }

  function downloadFilename(prefix, parts, extension) {
    return prefix + '-' + (parts || []).map(sanitizeFilename).join('-') + '.' + extension;
  }

  function setupDiagramLink(getController, getPending, setPending) {
    var announced = false;
    function onReady(controller) {
      if (announced || !controller) return;
      announced = true;
      var pending = getPending();
      if (pending) {
        setPending(null);
        try { controller.select(pending.kind, pending.id); } catch (e) { /* ignore */ }
      }
    }
    document.addEventListener('sg-diagram-ready', function (ev) {
      var detail = ev && ev.detail;
      if (detail && detail.controller) onReady(detail.controller);
    });
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      var ctrl = window.__sgController;
      if (ctrl && typeof ctrl.select === 'function') {
        onReady(ctrl);
        clearInterval(timer);
      } else if (tries > 300) {
        clearInterval(timer);
      }
    }, 120);
    return {
      controller: function () {
        var ctrl = window.__sgController;
        if (ctrl && typeof ctrl.select === 'function') {
          if (!announced) onReady(ctrl);
          return ctrl;
        }
        return getController();
      }
    };
  }

  // ---------------------------------------------------------------------------
  // Procedure walkthrough
  // ---------------------------------------------------------------------------

  function setupProcedure(section) {
    var core = getCore();
    var root = section.querySelector('[data-walkthrough-root]') || section;
    var statusEl = section.querySelector('[data-walkthrough-status]') || section.querySelector('[data-walkthrough-feedback]');
    if (!core) {
      setStatus(statusEl, 'The guided walkthrough runtime failed to load (walkthrough_core.js).', true);
      return null;
    }
    var manualId = readAttr(section, 'data-manual-id');
    var circuitId = readAttr(section, 'data-circuit-id');
    var procedureId = readAttr(section, 'data-procedure-id');
    var walkthroughUrl = readAttr(section, 'data-walkthrough-url', 'walkthrough.json');
    var pageAttrSafety = readAttr(section, 'data-safety-level');

    var storage = safeLocalStorage(core);
    clearNode(root);
    setStatus(statusEl, 'Loading guided walkthrough\u2026');

    var diagramLink = setupDiagramLink(
      function () { return null; },
      function () { return pendingHighlight; },
      function (value) { pendingHighlight = value; }
    );
    var pendingHighlight = null;

    function currentDiagramController() {
      return diagramLink.controller();
    }

    function applyDiagramSelect(kind, id) {
      if (!kind || !id) return false;
      var ctrl = currentDiagramController();
      if (!ctrl) {
        pendingHighlight = { kind: String(kind), id: String(id) };
        return false;
      }
      try { ctrl.select(String(kind), String(id)); } catch (e) { /* ignore */ }
      return true;
    }

    return fetchJson(walkthroughUrl).then(function (walkthrough) {
      var runner = core.createProcedureRunner(walkthrough);
      var isRunnable = runner.isRunnable();
      var feedbackEl = null;
      var cardEl = null;
      var progressEl = null;
      var savedStatusEl = null;
      var sessionLogEl = null;
      var printSummaryEl = null;
      var startBtn = null;
      var resumeBtn = null;
      var restartBtn = null;
      var resumeBanner = null;
      var exportJsonBtn = null;
      var exportMarkdownBtn = null;
      var printBtn = null;
      var clearBtn = null;
      var lastFeedback = '';
      var lastFeedbackKind = '';
      var startedAtMsg = '';

      manualId = manualId || walkthrough.manual_id || '';
      circuitId = circuitId || walkthrough.circuit_id || walkthrough.page_id || '';
      procedureId = procedureId || walkthrough.procedure_id || (walkthrough.procedure && walkthrough.procedure.id) || '';
      var safetyLevel = walkthrough.safety_level || pageAttrSafety || '';
      var ids = { manual_id: manualId, circuit_id: circuitId, procedure_id: procedureId };

      var controller = {
        kind: 'procedure',
        section: section,
        root: root,
        storage: storage,
        runner: runner,
        walkthrough: walkthrough,
        core: core
      };

      if (!isRunnable || walkthrough.professional_only || walkthrough.steps_omitted) {
        var proCard = make('div', 'wt-card wt-professional');
        proCard.appendChild(make('h3', null, 'Professional only'));
        proCard.appendChild(make('p', null, walkthrough.notice ||
          'This procedure is classified professional_only. Do-it-yourself walkthrough steps are omitted; refer to a qualified technician.'));
        proCard.appendChild(make('p', 'section-note', 'No guided steps or session are available for this procedure.'));
        root.appendChild(proCard);
        setStatus(statusEl, 'Professional-only procedure: walkthrough steps omitted. Overview and outcomes remain above and below.');
        controller.start = function () { return { ok: false, error: 'not_runnable' }; };
        controller.getSession = function () { return null; };
        window.__gyattWalkthrough = controller;
        return controller;
      }

      // ----- build static UI shell ------------------------------------------
      var safetyBanner = make('div', 'wt-safety-banner');
      safetyBanner.setAttribute('data-walkthrough-safety', '');
      safetyBanner.appendChild(makeSafetyBadge(core, safetyLevel));
      if (walkthrough.notice) {
        safetyBanner.appendChild(make('span', 'wt-safety-notice', walkthrough.notice));
      }
      root.appendChild(safetyBanner);

      var controlsTop = make('div', 'wt-controls wt-start-controls');
      startBtn = make('button', 'wt-btn wt-btn-primary', 'Start walkthrough');
      startBtn.type = 'button';
      startBtn.setAttribute('data-walkthrough-start', '');
      resumeBtn = make('button', 'wt-btn', 'Resume saved session');
      resumeBtn.type = 'button';
      resumeBtn.setAttribute('data-walkthrough-resume', '');
      resumeBtn.hidden = true;
      restartBtn = make('button', 'wt-btn', 'Restart');
      restartBtn.type = 'button';
      restartBtn.setAttribute('data-walkthrough-restart', '');
      restartBtn.hidden = true;
      savedStatusEl = make('span', 'wt-saved-status', '');
      savedStatusEl.setAttribute('data-walkthrough-saved-status', '');
      savedStatusEl.setAttribute('aria-live', 'polite');
      appendAll(controlsTop, [startBtn, resumeBtn, restartBtn, savedStatusEl]);
      root.appendChild(controlsTop);

      resumeBanner = make('p', 'wt-resume-banner notice', '');
      resumeBanner.setAttribute('data-walkthrough-resume-banner', '');
      resumeBanner.hidden = true;
      root.appendChild(resumeBanner);

      var feedbackWrap = make('div', 'wt-feedback-wrap');
      feedbackEl = make('p', 'wt-feedback', '');
      feedbackEl.setAttribute('data-walkthrough-feedback', '');
      feedbackEl.setAttribute('role', 'status');
      feedbackEl.setAttribute('aria-live', 'polite');
      feedbackWrap.appendChild(feedbackEl);
      root.appendChild(feedbackWrap);

      progressEl = make('div', 'wt-progress', '');
      progressEl.setAttribute('data-walkthrough-progress', '');
      root.appendChild(progressEl);

      cardEl = make('div', 'wt-card', '');
      cardEl.setAttribute('data-walkthrough-card', '');
      root.appendChild(cardEl);

      sessionLogEl = make('div', 'wt-session-log');
      sessionLogEl.setAttribute('data-walkthrough-session-log', '');
      var logHeading = make('h3', null, 'Session log');
      var logStatus = make('p', 'wt-session-saved', '');
      logStatus.setAttribute('data-walkthrough-session-status', '');
      var summaryPre = make('pre', 'wt-summary-text', '');
      summaryPre.setAttribute('data-walkthrough-summary-text', '');
      appendAll(sessionLogEl, [logHeading, logStatus, summaryPre]);
      root.appendChild(sessionLogEl);

      var sessionControls = make('div', 'wt-controls wt-session-controls');
      sessionControls.setAttribute('data-walkthrough-session-controls', '');
      exportJsonBtn = make('button', 'wt-btn', 'Export JSON');
      exportJsonBtn.type = 'button';
      exportJsonBtn.setAttribute('data-walkthrough-export-json', '');
      exportMarkdownBtn = make('button', 'wt-btn', 'Export Markdown');
      exportMarkdownBtn.type = 'button';
      exportMarkdownBtn.setAttribute('data-walkthrough-export-markdown', '');
      printBtn = make('button', 'wt-btn', 'Print summary');
      printBtn.type = 'button';
      printBtn.setAttribute('data-walkthrough-print', '');
      clearBtn = make('button', 'wt-btn', 'Clear session');
      clearBtn.type = 'button';
      clearBtn.setAttribute('data-walkthrough-clear', '');
      appendAll(sessionControls, [exportJsonBtn, exportMarkdownBtn, printBtn, clearBtn]);
      root.appendChild(sessionControls);

      printSummaryEl = make('div', 'wt-print-summary');
      printSummaryEl.setAttribute('data-walkthrough-print-summary', '');
      var printPre = make('pre', 'wt-summary-text', '');
      printSummaryEl.appendChild(printPre);
      root.appendChild(printSummaryEl);

      // ----- rendering ------------------------------------------------------
      function savedRecord() {
        var rec = core.loadProcedureSession(storage, ids);
        if (!rec) return null;
        var check = runner.validateResume(rec);
        return check.ok ? rec : null;
      }

      function savedSummary(record) {
        if (!record) return '';
        var where = record.outcome
          ? ('outcome "' + (record.outcome_title || record.outcome) + '"')
          : ('step "' + (record.current_step_id || '') + '"');
        var updated = record.updated_at ? (' · updated ' + record.updated_at) : '';
        return 'Saved session found (' + where + ', ' + (record.history || []).length + ' check(s) recorded' + updated + ').';
      }

      function setupText(step) {
        var setup = step && step.setup && typeof step.setup === 'object' ? step.setup : {};
        var labels = {
          ignition: 'Ignition',
          engine: 'Engine',
          connector_state: 'Connector state',
          notes: 'Notes'
        };
        var itemCount = 0;
        var list = make('ul', 'wt-setup');
        list.setAttribute('data-walkthrough-setup', '');
        Object.keys(setup).forEach(function (key) {
          var value = setup[key];
          if (value === null || value === undefined || value === '') return;
          itemCount += 1;
          var li = make('li');
          li.setAttribute('data-setup-key', key);
          li.appendChild(make('span', 'record-label', (labels[key] || key) + ': '));
          if (key === 'notes') {
            li.appendChild(document.createTextNode(String(value)));
          } else {
            li.appendChild(make('code', null, String(value)));
          }
          list.appendChild(li);
        });
        return itemCount ? list : null;
      }

      function expectedNode(step, expected) {
        var box = make('div', 'wt-expected');
        box.setAttribute('data-walkthrough-expected', '');
        expected = expected && typeof expected === 'object' ? expected : {};
        if (expected.kind === 'range') {
          box.setAttribute('data-expected-kind', 'range');
          box.appendChild(make('span', 'record-label', 'Expected range: '));
          var range = make('strong', null,
            String(expected.min) + '\u2013' + String(expected.max) + ' ' + String(expected.unit || '') +
            ' (inclusive tolerance)');
          box.appendChild(range);
          if (expected.description) {
            box.appendChild(make('span', 'wt-expected-description', ' ' + String(expected.description)));
          }
          box.appendChild(make('p', 'wt-tolerance-note',
            'A reading is checked automatically against the inclusive min\u2013max range in ' +
            String(expected.unit || '') + '. Compatible units are converted; other units are rejected as a mismatch.'));
        } else {
          box.setAttribute('data-expected-kind', 'qualitative');
          box.appendChild(make('span', 'record-label', 'Expected result: '));
          box.appendChild(make('strong', null, String(expected.description || 'Qualitative check')));
          if (expected.state) {
            box.appendChild(document.createTextNode(' '));
            box.appendChild(make('code', null, String(expected.state)));
          }
          box.appendChild(make('p', 'wt-tolerance-note',
            'No automatic check for this step. Compare your reading with the expected result, then choose Matches or Doesn\u2019t match.'));
        }
        return box;
      }

      function tapPointNode(tap) {
        var item = make('div', 'wt-tap-point');
        item.setAttribute('data-tap-point-id', String(tap.id || ''));
        var head = make('div', 'wt-tap-head');
        head.appendChild(make('strong', null, String(tap.name || tap.id || 'Tap point')));
        var status = String(tap.status || '');
        head.appendChild(make('span', 'badge badge-' + (status === 'mapped' ? 'mapped' : 'unresolved'), status || 'tap point'));
        item.appendChild(head);
        if (tap.description) item.appendChild(make('p', 'wt-tap-description', String(tap.description)));

        var canonical = Array.isArray(tap.canonical) ? tap.canonical : [];
        if (canonical.length) {
          var canBox = make('div', 'wt-tap-canonical');
          canBox.appendChild(make('span', 'record-label', 'Canonical diagram:'));
          var canList = make('ul', 'wt-tap-refs');
          canonical.forEach(function (ref) {
            var li = make('li');
            var selectKind = ref.select_kind || ref.kind || '';
            var selectId = ref.select_id || ref.id || '';
            if (selectKind && selectId) {
              var btn = make('button', 'wt-btn wt-btn-small wt-tap-select',
                'Highlight ' + String(ref.kind || selectKind) + ' ' + String(ref.id || selectId));
              btn.type = 'button';
              btn.setAttribute('data-walkthrough-tap-select', '');
              btn.setAttribute('data-select-kind', String(selectKind));
              btn.setAttribute('data-select-id', String(selectId));
              btn.setAttribute('data-ref-kind', String(ref.kind || ''));
              btn.setAttribute('data-ref-id', String(ref.id || ''));
              btn.addEventListener('click', function (ev) {
                if (ev && ev.preventDefault) ev.preventDefault();
                markActiveTap(btn, selectKind, selectId);
                pendingHighlight = null;
                if (!applyDiagramSelect(selectKind, selectId)) {
                  pendingHighlight = { kind: String(selectKind), id: String(selectId) };
                }
                setStatus(statusEl, 'Highlighted ' + String(ref.kind || selectKind) + ' ' + String(ref.id || selectId) + ' on the diagram.');
              });
              li.appendChild(btn);
            }
            if (ref.url) {
              var link = make('a', 'wt-deep-link', 'Open on circuit page');
              link.href = String(ref.url);
              link.setAttribute('data-tap-deep-link', '');
              li.appendChild(document.createTextNode(' '));
              li.appendChild(link);
            }
            canList.appendChild(li);
          });
          canBox.appendChild(canList);
          item.appendChild(canBox);
        }

        var physical = tap.physical && typeof tap.physical === 'object' ? tap.physical : null;
        if (physical) {
          var physBox = make('div', 'wt-tap-physical');
          physBox.appendChild(make('span', 'record-label', 'Physical target:'));
          if (physical.page_url) {
            var pageLink = make('a', 'wt-physical-page', String(physical.page_title || physical.page || 'Supplement page'));
            pageLink.href = String(physical.page_url);
            publicLink(physBox, pageLink);
          } else {
            physBox.appendChild(make('span', null, String(physical.page_title || physical.page || '')));
          }
          if (physical.colour) physBox.appendChild(make('span', 'wt-physical-colour', ' \u00b7 colour ' + String(physical.colour)));
          var targets = Array.isArray(physical.targets) ? physical.targets : [];
          if (targets.length) {
            var targetList = make('ul', 'wt-tap-refs');
            targets.forEach(function (target) {
              var li = make('li');
              var label = String(target.id || target.select_id || 'target') +
                (target.kind ? ' (' + String(target.kind) + ')' : '');
              if (target.url) {
                var tlink = make('a', 'wt-physical-target', label);
                tlink.href = String(target.url);
                tlink.setAttribute('data-physical-target', String(target.id || ''));
                li.appendChild(tlink);
              } else {
                li.appendChild(make('span', null, label));
              }
              targetList.appendChild(li);
            });
            physBox.appendChild(targetList);
          }
          if (physical.note) physBox.appendChild(make('p', 'wt-tap-note', String(physical.note)));
          item.appendChild(physBox);
        }
        if (tap.unresolved_reason) {
          item.appendChild(make('p', 'wt-tap-unresolved', String(tap.unresolved_reason)));
        }
        if (tap.table_url) {
          var tableP = make('p', 'wt-tap-table');
          tableP.appendChild(make('span', 'record-label', 'Reference table: '));
          var tableLink = make('a', null, String(tap.table || 'Reference table'));
          tableLink.href = String(tap.table_url);
          tableP.appendChild(tableLink);
          item.appendChild(tableP);
        }
        return item;
      }

      function publicLink(parent, anchor) {
        anchor.setAttribute('rel', 'noopener');
        parent.appendChild(anchor);
      }

      function markActiveTap(activeButton, kind, id) {
        var all = root.querySelectorAll('[data-walkthrough-tap-select]');
        for (var i = 0; i < all.length; i++) {
          var b = all[i];
          var match = b === activeButton ||
            (kind && id && b.getAttribute('data-select-kind') === String(kind) &&
             b.getAttribute('data-select-id') === String(id));
          b.classList.toggle('is-active', !!match);
          b.setAttribute('aria-pressed', match ? 'true' : 'false');
        }
      }

      function clearActiveTap() {
        var all = root.querySelectorAll('[data-walkthrough-tap-select]');
        for (var i = 0; i < all.length; i++) {
          all[i].classList.remove('is-active');
          all[i].setAttribute('aria-pressed', 'false');
        }
      }

      function firstCanonicalRef(step) {
        var taps = step && Array.isArray(step.tap_points) ? step.tap_points : [];
        for (var i = 0; i < taps.length; i++) {
          var refs = taps[i] && Array.isArray(taps[i].canonical) ? taps[i].canonical : [];
          for (var j = 0; j < refs.length; j++) {
            var ref = refs[j];
            if (ref && (ref.select_kind || ref.kind) && (ref.select_id || ref.id)) {
              return {
                kind: String(ref.select_kind || ref.kind),
                id: String(ref.select_id || ref.id),
                tapId: taps[i].id
              };
            }
          }
        }
        return null;
      }

      function highlightStep(step) {
        if (!step) return;
        var target = firstCanonicalRef(step);
        if (!target) {
          clearActiveTap();
          return;
        }
        markActiveTap(null, target.kind, target.id);
        pendingHighlight = null;
        if (!applyDiagramSelect(target.kind, target.id)) {
          pendingHighlight = { kind: target.kind, id: target.id };
        }
      }

      function updateFeedback() {
        if (!feedbackEl) return;
        feedbackEl.textContent = lastFeedback || '';
        feedbackEl.className = 'wt-feedback' + (lastFeedbackKind ? ' is-' + lastFeedbackKind : '');
      }

      function renderProgress() {
        clearNode(progressEl);
        if (!runner.isStarted()) {
          progressEl.textContent = 'Not started \u00b7 ' + ((walkthrough.steps || []).length) + ' step(s) in this procedure.';
          return;
        }
        var state = runner.getState();
        if (state.finished) {
          progressEl.textContent = 'Completed \u00b7 ' + state.history.length + ' check(s) recorded.';
        } else {
          var step = state.currentStep;
          progressEl.textContent = 'Current step: ' + (step ? (step.title || step.id) : '') +
            ' \u00b7 ' + state.history.length + ' check(s) recorded.';
        }
      }

      function renderStepCard(step) {
        clearNode(cardEl);
        cardEl.className = 'wt-card wt-step-card';
        cardEl.setAttribute('data-current-step-id', String(step.id || ''));
        cardEl.removeAttribute('data-outcome-id');

        var head = make('div', 'wt-card-head');
        head.appendChild(make('h3', null, String(step.title || step.id || 'Step')));
        head.appendChild(make('code', 'wt-step-id', String(step.id || '')));
        cardEl.appendChild(head);

        if (step.instructions) {
          cardEl.appendChild(make('p', 'wt-instructions', String(step.instructions)));
        }
        var setupNode = setupText(step);
        if (setupNode) {
          var setupWrap = make('div', 'wt-setup-wrap');
          setupWrap.appendChild(make('span', 'record-label', 'Setup:'));
          setupWrap.appendChild(setupNode);
          cardEl.appendChild(setupWrap);
        }
        if (step.meter_mode) {
          var meter = make('p', 'wt-meter');
          meter.appendChild(make('span', 'record-label', 'Meter mode: '));
          meter.appendChild(make('code', null, String(step.meter_mode)));
          meter.setAttribute('data-meter-mode', String(step.meter_mode));
          cardEl.appendChild(meter);
        }
        if (Array.isArray(step.citations) && step.citations.length) {
          var cites = make('ul', 'wt-citations');
          step.citations.forEach(function (c) { cites.appendChild(make('li', null, String(c))); });
          cardEl.appendChild(cites);
        }

        var taps = Array.isArray(step.tap_points) ? step.tap_points : [];
        var tapWrap = make('div', 'wt-tap-points');
        tapWrap.setAttribute('data-walkthrough-tap-points', '');
        tapWrap.appendChild(make('span', 'record-label', 'Tap points:'));
        if (!taps.length) {
          tapWrap.appendChild(make('p', 'empty', 'No tap points listed for this step.'));
        } else {
          taps.forEach(function (tap) { tapWrap.appendChild(tapPointNode(tap)); });
        }
        cardEl.appendChild(tapWrap);

        var expected = step.expected && typeof step.expected === 'object' ? step.expected : {};
        cardEl.appendChild(expectedNode(step, expected));

        if (expected.kind === 'range') {
          var form = make('form', 'wt-range-form');
          form.setAttribute('data-walkthrough-form', '');
          form.setAttribute('novalidate', '');
          var fieldLabel = make('label', null, 'Measured value');
          fieldLabel.setAttribute('for', 'wt-measurement-value');
          form.appendChild(fieldLabel);
          var row = make('div', 'wt-measurement-row');
          var input = make('input', 'wt-measurement-input');
          input.type = 'text';
          input.id = 'wt-measurement-value';
          input.setAttribute('inputmode', 'decimal');
          input.setAttribute('autocomplete', 'off');
          input.setAttribute('placeholder', 'e.g. 12.2');
          input.setAttribute('aria-describedby', 'wt-measurement-help');
          input.setAttribute('data-walkthrough-value', '');
          row.appendChild(input);
          var unitLabel = make('label', 'wt-unit-label', 'Unit');
          unitLabel.setAttribute('for', 'wt-measurement-unit');
          row.appendChild(unitLabel);
          var select = make('select', 'wt-unit-select');
          select.id = 'wt-measurement-unit';
          select.setAttribute('data-walkthrough-unit', '');
          core.SUPPORTED_UNITS.forEach(function (unit) {
            var opt = make('option', null, unit);
            opt.value = unit;
            if (unit === expected.unit) opt.selected = true;
            select.appendChild(opt);
          });
          if (expected.unit && core.SUPPORTED_UNITS.indexOf(expected.unit) === -1) {
            select.value = core.SUPPORTED_UNITS[0];
          }
          row.appendChild(select);
          var checkBtn = make('button', 'wt-btn wt-btn-primary', 'Check measurement');
          checkBtn.type = 'submit';
          checkBtn.setAttribute('data-walkthrough-check', '');
          row.appendChild(checkBtn);
          form.appendChild(row);
          var help = make('p', 'wt-help', 'Enter the reading with the selected unit; matching ranges pass automatically.');
          help.id = 'wt-measurement-help';
          form.appendChild(help);
          form.addEventListener('submit', function (ev) {
            if (ev && ev.preventDefault) ev.preventDefault();
            submitCheck(input.value, select.value);
          });
          cardEl.appendChild(form);
        }

        var choiceBox = make('div', 'wt-choice-row');
        choiceBox.setAttribute('data-walkthrough-choices', '');
        var promptText = expected.kind === 'range'
          ? 'Manual override (choose the result yourself):'
          : 'Compare the reading with the expected result, then choose:';
        choiceBox.appendChild(make('span', 'wt-choice-prompt', promptText));
        var passBtn = make('button', 'wt-btn wt-btn-pass', 'Matches');
        passBtn.type = 'button';
        passBtn.setAttribute('data-walkthrough-pass', '');
        passBtn.setAttribute('data-walkthrough-override', expected.kind === 'range' ? '' : 'false');
        passBtn.addEventListener('click', function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (expected.kind === 'range') {
            var inp = cardEl.querySelector('[data-walkthrough-value]');
            var sel = cardEl.querySelector('[data-walkthrough-unit]');
            doOverride('pass', inp ? inp.value : '', sel ? sel.value : expected.unit);
          } else {
            doChoose('pass');
          }
        });
        var failBtn = make('button', 'wt-btn wt-btn-fail', 'Doesn\u2019t match');
        failBtn.type = 'button';
        failBtn.setAttribute('data-walkthrough-fail', '');
        failBtn.setAttribute('data-walkthrough-override', expected.kind === 'range' ? '' : 'false');
        failBtn.addEventListener('click', function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (expected.kind === 'range') {
            var inp2 = cardEl.querySelector('[data-walkthrough-value]');
            var sel2 = cardEl.querySelector('[data-walkthrough-unit]');
            doOverride('fail', inp2 ? inp2.value : '', sel2 ? sel2.value : expected.unit);
          } else {
            doChoose('fail');
          }
        });
        appendAll(choiceBox, [passBtn, failBtn]);
        cardEl.appendChild(choiceBox);

        if (Array.isArray(step.branches)) {
          // branches are an object in gyatt-walkthrough-1; retained for tolerance
        }
      }

      function renderOutcomeCard(outcome) {
        clearNode(cardEl);
        cardEl.className = 'wt-card wt-outcome-card';
        cardEl.setAttribute('data-outcome-id', String(outcome.id || ''));
        cardEl.removeAttribute('data-current-step-id');
        cardEl.appendChild(make('span', 'record-label', 'Outcome'));
        var head = make('div', 'wt-card-head');
        head.appendChild(make('h3', null, String(outcome.title || outcome.id || 'Outcome')));
        head.appendChild(make('code', 'wt-step-id', String(outcome.id || '')));
        cardEl.appendChild(head);
        if (outcome.explanation) cardEl.appendChild(make('p', 'wt-outcome-explanation', String(outcome.explanation)));
        if (Array.isArray(outcome.citations) && outcome.citations.length) {
          var cites = make('ul', 'wt-citations');
          outcome.citations.forEach(function (c) { cites.appendChild(make('li', null, String(c))); });
          cardEl.appendChild(cites);
        }
        var actions = make('div', 'wt-controls wt-outcome-actions');
        var again = make('button', 'wt-btn wt-btn-primary', 'Restart walkthrough');
        again.type = 'button';
        again.setAttribute('data-walkthrough-restart', '');
        again.addEventListener('click', function (ev) {
          if (ev && ev.preventDefault) ev.preventDefault();
          doRestart();
        });
        actions.appendChild(again);
        cardEl.appendChild(actions);
      }

      function renderIntroCard() {
        clearNode(cardEl);
        cardEl.className = 'wt-card wt-intro-card';
        cardEl.removeAttribute('data-current-step-id');
        cardEl.removeAttribute('data-outcome-id');
        cardEl.appendChild(make('h3', null, String(walkthrough.title || procedureId || 'Guided walkthrough')));
        if (walkthrough.summary) cardEl.appendChild(make('p', null, String(walkthrough.summary)));
        var steps = Array.isArray(walkthrough.steps) ? walkthrough.steps : [];
        cardEl.appendChild(make('p', 'section-note',
          'This walkthrough has ' + steps.length + ' step(s) with branching pass/fail routes and terminal outcomes. ' +
          'Measurements and progress stay in this browser unless you export or print the session log.'));
      }

      function render() {
        var saved = savedRecord();
        var started = runner.isStarted();
        var finished = runner.isFinished();

        startBtn.hidden = started || !!saved;
        startBtn.disabled = started;
        resumeBtn.hidden = !(!!saved && !started);
        restartBtn.hidden = !(started || !!saved);
        if (resumeBanner) {
          if (saved && !started) {
            resumeBanner.hidden = false;
            resumeBanner.textContent = savedSummary(saved);
          } else {
            resumeBanner.hidden = true;
            resumeBanner.textContent = '';
          }
        }

        renderProgress();
        if (!started) {
          renderIntroCard();
        } else if (finished) {
          renderOutcomeCard(runner.getOutcome() || { id: '', title: 'Outcome', explanation: '' });
        } else {
          renderStepCard(runner.getCurrentStep() || { id: '', title: 'Step', instructions: '' });
        }

        var session = runner.getSession();
        var hasSession = started || finished || !!saved;
        var markdown = started ? runner.toMarkdown() : (saved ? core.sessionToMarkdown(saved) : '');
        var summaryPre = sessionLogEl.querySelector('[data-walkthrough-summary-text]');
        if (summaryPre) summaryPre.textContent = markdown || 'No session activity yet. Start the walkthrough to record checks.';
        var printPre = printSummaryEl.querySelector('pre');
        if (printPre) printPre.textContent = markdown || 'No session activity yet.';
        var logStatus = sessionLogEl.querySelector('[data-walkthrough-session-status]');
        if (logStatus) {
          if (saved) {
            logStatus.textContent = 'Saved in this browser (localStorage) \u00b7 updated ' + String(saved.updated_at || '');
          } else {
            logStatus.textContent = 'Not saved yet \u00b7 saved automatically in this browser after each action.';
          }
        }

        var saveKey = runner.storageKey();
        if (savedStatusEl) {
          if (saved) {
            savedStatusEl.textContent = 'Saved locally \u00b7 ' + String(saved.updated_at || '');
            savedStatusEl.setAttribute('data-saved', 'true');
          } else if (started) {
            savedStatusEl.textContent = 'Saving locally\u2026';
            savedStatusEl.setAttribute('data-saved', 'false');
          } else {
            savedStatusEl.textContent = 'No saved session';
            savedStatusEl.setAttribute('data-saved', 'false');
          }
          savedStatusEl.setAttribute('data-storage-key', saveKey);
        }

        exportJsonBtn.disabled = !hasSession;
        exportMarkdownBtn.disabled = !hasSession;
        printBtn.disabled = !hasSession;
        clearBtn.disabled = !hasSession;
        updateFeedback();
      }

      // ----- actions --------------------------------------------------------

      function persist() {
        return core.saveProcedureSession(storage, runner.getSession());
      }

      function doStart() {
        try { runner.start(); } catch (e) {
          setStatus(statusEl, e && e.message ? e.message : String(e), true);
          return false;
        }
        lastFeedback = '';
        lastFeedbackKind = '';
        persist();
        render();
        var step = runner.getCurrentStep();
        highlightStep(step);
        setStatus(statusEl, 'Walkthrough started. Current step: ' + (step ? (step.title || step.id) : ''));
        return true;
      }

      function doResume() {
        var saved = savedRecord();
        if (!saved) {
          setStatus(statusEl, 'No saved session is available to resume.', true);
          render();
          return false;
        }
        var result = runner.resume(saved);
        if (!result.ok) {
          setStatus(statusEl, result.error || 'Could not resume the saved session.', true);
          return false;
        }
        lastFeedback = '';
        lastFeedbackKind = '';
        render();
        highlightStep(runner.getCurrentStep());
        setStatus(statusEl, runner.isFinished()
          ? 'Resumed saved session at the outcome.'
          : 'Resumed saved session at step ' + (runner.getCurrentStepId() || '') + '.');
        return true;
      }

      function doRestart() {
        try { runner.start(); } catch (e) {
          setStatus(statusEl, e && e.message ? e.message : String(e), true);
          return false;
        }
        lastFeedback = '';
        lastFeedbackKind = '';
        persist();
        render();
        highlightStep(runner.getCurrentStep());
        setStatus(statusEl, 'Walkthrough restarted.');
        return true;
      }

      function doClear() {
        core.clearProcedureSession(storage, ids);
        runner.reset();
        lastFeedback = '';
        lastFeedbackKind = '';
        var ctrl = currentDiagramController();
        if (ctrl && typeof ctrl.clearSelection === 'function') {
          try { ctrl.clearSelection(); } catch (e) { /* ignore */ }
        }
        render();
        setStatus(statusEl, 'Saved session cleared.');
        return true;
      }

      function afterTransition(message, result) {
        lastFeedback = message || '';
        lastFeedbackKind = result && result.ok ? (result.status === 'fail' ? 'fail' : 'pass') : 'invalid';
        if (result && result.ok) {
          persist();
          render();
          highlightStep(result.done ? null : runner.getCurrentStep());
          var nextLabel = result.done
            ? ('Outcome: ' + ((result.outcome && (result.outcome.title || result.outcome.id)) || ''))
            : ('Next step: ' + (runner.getCurrentStep() ? (runner.getCurrentStep().title || runner.getCurrentStep().id) : ''));
          setStatus(statusEl, (message || (result.status === 'pass' ? 'Passed.' : 'Failed.')) + ' ' + nextLabel);
        } else {
          updateFeedback();
          setStatus(statusEl, message || 'Could not record the result.', true);
        }
        return result;
      }

      function submitCheck(rawValue, unit) {
        var result = runner.submitMeasurement(rawValue, unit);
        if (!result.ok) {
          lastFeedback = result.message || 'Enter a valid measurement.';
          lastFeedbackKind = 'invalid';
          updateFeedback();
          var input = cardEl.querySelector('[data-walkthrough-value]');
          if (input) {
            input.setAttribute('aria-invalid', 'true');
            try { input.focus(); } catch (e) { /* ignore */ }
          }
          setStatus(statusEl, lastFeedback, true);
          return result;
        }
        lastFeedback = result.message || (result.status === 'pass' ? 'Measurement passed.' : 'Measurement failed.');
        lastFeedbackKind = result.status === 'pass' ? 'pass' : 'fail';
        return afterTransition(lastFeedback, result);
      }

      function doChoose(branch) {
        var result = runner.choose(branch, { manual: true });
        if (result.ok) {
          lastFeedback = branch === 'pass'
            ? 'Marked as matching the expected result.'
            : 'Marked as not matching the expected result.';
          lastFeedbackKind = branch === 'pass' ? 'pass' : 'fail';
        }
        return afterTransition(lastFeedback, result);
      }

      function doOverride(branch, rawValue, unit) {
        var result = runner.override(branch, { input: rawValue, unit: unit });
        if (result.ok) {
          lastFeedback = (branch === 'pass' ? 'Manual override: Matches.' : 'Manual override: Doesn\u2019t match.') +
            (result.message ? ' ' + result.message : '');
          lastFeedbackKind = branch === 'pass' ? 'pass' : 'fail';
        }
        return afterTransition(lastFeedback, result);
      }

      function doExport(kind) {
        if (!runner.isStarted()) {
          setStatus(statusEl, 'Start the walkthrough before exporting a session log.', true);
          return '';
        }
        var isJson = kind === 'json';
        var text = isJson ? runner.toJson() : runner.toMarkdown();
        var filename = downloadFilename(isJson ? 'walkthrough' : 'walkthrough',
          [manualId, circuitId, procedureId], isJson ? 'json' : 'md');
        var ok = downloadText(filename, text, isJson ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8');
        setStatus(statusEl, ok ? ('Exported ' + filename) : 'Export could not be triggered in this browser.', !ok);
        return text;
      }

      function doPrint() {
        render();
        try {
          if (typeof window.print === 'function') window.print();
          setStatus(statusEl, 'Print summary opened.');
          return true;
        } catch (e) {
          setStatus(statusEl, 'Print is not available in this browser.', true);
          return false;
        }
      }

      // ----- wire events ----------------------------------------------------
      startBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doStart();
      });
      resumeBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doResume();
      });
      restartBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doRestart();
      });
      exportJsonBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doExport('json');
      });
      exportMarkdownBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doExport('markdown');
      });
      printBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doPrint();
      });
      clearBtn.addEventListener('click', function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        doClear();
      });

      controller.start = doStart;
      controller.resume = doResume;
      controller.restart = doRestart;
      controller.clear = doClear;
      controller.check = function (value, unit) { return submitCheck(value, unit); };
      controller.submit = function (value, unit) { return submitCheck(value, unit); };
      controller.choose = function (branch) { return doChoose(branch); };
      controller.override = function (branch, value, unit) { return doOverride(branch, value, unit); };
      controller.getSession = function () { return runner.getSession(); };
      controller.getState = function () { return runner.getState(); };
      controller.exportJson = function () { return runner.isStarted() ? runner.toJson() : ''; };
      controller.exportMarkdown = function () { return runner.isStarted() ? runner.toMarkdown() : ''; };
      controller.downloadJson = function () { return doExport('json'); };
      controller.downloadMarkdown = function () { return doExport('markdown'); };
      controller.print = doPrint;
      controller.getSaved = function () { return savedRecord(); };
      controller.storageKey = runner.storageKey();
      controller.diagramController = currentDiagramController;
      controller.highlightStep = highlightStep;
      controller.render = render;

      window.__gyattWalkthrough = controller;
      render();
      var initialSaved = savedRecord();
      setStatus(statusEl, initialSaved
        ? 'Saved session found. Choose Resume saved session to continue, or Restart to start over.'
        : 'Walkthrough ready. Choose Start walkthrough to begin.');
      return controller;
    }).catch(function (err) {
      clearNode(root);
      var errorCard = make('div', 'wt-card wt-error');
      errorCard.appendChild(make('p', null,
        'Could not load walkthrough data: ' + (err && err.message ? err.message : String(err)) +
        '. Serve this site over HTTP to load walkthrough.json.'));
      root.appendChild(errorCard);
      setStatus(statusEl, 'Could not load walkthrough data.', true);
      return null;
    });
  }

  // ---------------------------------------------------------------------------
  // Recipe checklist
  // ---------------------------------------------------------------------------

  function setupRecipe(section) {
    var core = getCore();
    var root = section.querySelector('[data-recipe-checklist-root]') || section;
    var statusEl = section.querySelector('[data-recipe-status]') || section.querySelector('[data-recipe-feedback]');
    if (!core) {
      setStatus(statusEl, 'The checklist runtime failed to load (walkthrough_core.js).', true);
      return null;
    }
    var manualId = readAttr(section, 'data-manual-id');
    var circuitId = readAttr(section, 'data-circuit-id');
    var recipeId = readAttr(section, 'data-recipe-id');
    var title = readAttr(section, 'data-recipe-title');
    var recipeUrl = readAttr(section, 'data-recipe-url');
    var safetyLevel = readAttr(section, 'data-safety-level');
    var stepTexts = [];
    var staticSteps = document.querySelectorAll('.recipe-steps li');
    for (var i = 0; i < staticSteps.length; i++) {
      stepTexts.push(String(staticSteps[i].textContent || '').replace(/\s+/g, ' ').trim());
    }
    var storage = safeLocalStorage(core);
    var checklist = core.createRecipeChecklist({
      manual_id: manualId,
      circuit_id: circuitId,
      recipe_id: recipeId,
      title: title || recipeId,
      recipe_url: recipeUrl,
      safety_level: safetyLevel,
      steps: stepTexts
    });
    var ids = { manual_id: manualId, circuit_id: circuitId, recipe_id: recipeId };
    var saved = core.loadRecipeSession(storage, ids);
    if (saved) checklist.resume(saved);

    clearNode(root);
    var safetyLine = make('p', 'wt-safety-line');
    safetyLine.appendChild(makeSafetyBadge(core, safetyLevel));
    root.appendChild(safetyLine);

    var progressEl = make('div', 'wt-progress');
    progressEl.setAttribute('data-recipe-progress', '');
    progressEl.setAttribute('role', 'status');
    progressEl.setAttribute('aria-live', 'polite');
    root.appendChild(progressEl);

    var list = make('ul', 'wt-checklist');
    list.setAttribute('data-recipe-checklist-list', '');
    var checkboxes = [];
    checklist.getSteps().forEach(function (step, index) {
      var li = make('li', 'wt-checklist-item');
      var label = make('label', 'wt-checklist-label');
      var input = make('input', 'wt-checklist-checkbox');
      input.type = 'checkbox';
      input.setAttribute('data-recipe-step-check', '');
      input.setAttribute('data-step-index', String(index));
      input.addEventListener('change', function () {
        checklist.setDone(index, input.checked);
        persistRecipe();
        renderRecipe();
        setStatus(statusEl, input.checked
          ? ('Checked step ' + (index + 1) + ' of ' + stepTexts.length + '.')
          : ('Unchecked step ' + (index + 1) + ' of ' + stepTexts.length + '.'));
      });
      checkboxes.push(input);
      label.appendChild(input);
      label.appendChild(make('span', 'wt-checklist-num', (index + 1) + '.'));
      label.appendChild(make('span', 'wt-checklist-text', step.text));
      li.appendChild(label);
      list.appendChild(li);
    });
    root.appendChild(list);
    if (!stepTexts.length) {
      root.appendChild(make('p', 'empty', 'No recipe steps are recorded on this page.'));
    }

    var controls = make('div', 'wt-controls wt-session-controls');
    controls.setAttribute('data-recipe-controls', '');
    var clearBtn = make('button', 'wt-btn', 'Clear progress');
    clearBtn.type = 'button';
    clearBtn.setAttribute('data-recipe-clear', '');
    var exportJsonBtn = make('button', 'wt-btn', 'Export JSON');
    exportJsonBtn.type = 'button';
    exportJsonBtn.setAttribute('data-recipe-export-json', '');
    var exportMarkdownBtn = make('button', 'wt-btn', 'Export Markdown');
    exportMarkdownBtn.type = 'button';
    exportMarkdownBtn.setAttribute('data-recipe-export-markdown', '');
    var printBtn = make('button', 'wt-btn', 'Print summary');
    printBtn.type = 'button';
    printBtn.setAttribute('data-recipe-print', '');
    appendAll(controls, [clearBtn, exportJsonBtn, exportMarkdownBtn, printBtn]);
    root.appendChild(controls);

    var savedStatusEl = make('span', 'wt-saved-status', '');
    savedStatusEl.setAttribute('data-recipe-saved-status', '');
    savedStatusEl.setAttribute('aria-live', 'polite');
    root.appendChild(savedStatusEl);

    var logWrap = make('div', 'wt-session-log');
    logWrap.appendChild(make('h3', null, 'Session log'));
    var logStatus = make('p', 'wt-session-saved', '');
    logStatus.setAttribute('data-recipe-session-status', '');
    logWrap.appendChild(logStatus);
    var summaryPre = make('pre', 'wt-summary-text', '');
    summaryPre.setAttribute('data-recipe-summary-text', '');
    logWrap.appendChild(summaryPre);
    root.appendChild(logWrap);

    var printSummaryEl = make('div', 'wt-print-summary');
    printSummaryEl.setAttribute('data-recipe-print-summary', '');
    var printPre = make('pre', 'wt-summary-text', '');
    printSummaryEl.appendChild(printPre);
    root.appendChild(printSummaryEl);

    function persistRecipe() {
      return core.saveRecipeSession(storage, checklist.getSession());
    }

    function renderRecipe() {
      var progress = checklist.getProgress();
      progressEl.textContent = progress.done + ' of ' + progress.total + ' step(s) complete (' + progress.percent + '%)' +
        (progress.complete ? ' \u00b7 Complete' : '');
      checkboxes.forEach(function (checkbox, index) {
        checkbox.checked = checklist.isDone(index);
      });
      var markdown = checklist.toMarkdown();
      summaryPre.textContent = markdown;
      printPre.textContent = markdown;
      var currentSaved = core.loadRecipeSession(storage, ids);
      if (currentSaved) {
        logStatus.textContent = 'Saved in this browser (localStorage) \u00b7 updated ' + String(currentSaved.updated_at || '');
      } else {
        logStatus.textContent = 'Not saved yet \u00b7 progress saves automatically in this browser after each change.';
      }
      if (currentSaved) {
        savedStatusEl.textContent = 'Saved locally \u00b7 ' + String(currentSaved.updated_at || '');
        savedStatusEl.setAttribute('data-saved', 'true');
      } else {
        savedStatusEl.textContent = 'No saved progress';
        savedStatusEl.setAttribute('data-saved', 'false');
      }
      savedStatusEl.setAttribute('data-storage-key', checklist.storageKey());
      exportJsonBtn.disabled = !(progress.done > 0 || !!currentSaved);
      exportMarkdownBtn.disabled = !(progress.done > 0 || !!currentSaved);
      printBtn.disabled = !(progress.done > 0 || !!currentSaved);
      clearBtn.disabled = !(progress.done > 0 || !!currentSaved);
    }

    function doClear() {
      core.clearRecipeSession(storage, ids);
      checklist.clear();
      renderRecipe();
      setStatus(statusEl, 'Local checklist progress cleared.');
    }

    function doExport(kind) {
      var isJson = kind === 'json';
      var text = isJson ? checklist.toJson() : checklist.toMarkdown();
      var filename = downloadFilename(isJson ? 'recipe-checklist' : 'recipe-checklist',
        [manualId, circuitId, recipeId], isJson ? 'json' : 'md');
      var ok = downloadText(filename, text, isJson ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8');
      setStatus(statusEl, ok ? ('Exported ' + filename) : 'Export could not be triggered in this browser.', !ok);
      return text;
    }

    function doPrint() {
      renderRecipe();
      try {
        if (typeof window.print === 'function') window.print();
        setStatus(statusEl, 'Print summary opened.');
        return true;
      } catch (e) {
        setStatus(statusEl, 'Print is not available in this browser.', true);
        return false;
      }
    }

    clearBtn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      doClear();
    });
    exportJsonBtn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      doExport('json');
    });
    exportMarkdownBtn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      doExport('markdown');
    });
    printBtn.addEventListener('click', function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      doPrint();
    });

    var controller = {
      kind: 'recipe',
      section: section,
      root: root,
      storage: storage,
      checklist: checklist,
      core: core,
      getSession: function () { return checklist.getSession(); },
      getState: function () { return checklist.getState(); },
      exportJson: function () { return checklist.toJson(); },
      exportMarkdown: function () { return checklist.toMarkdown(); },
      downloadJson: function () { return doExport('json'); },
      downloadMarkdown: function () { return doExport('markdown'); },
      toggle: function (index) {
        checklist.toggle(index);
        persistRecipe();
        renderRecipe();
        return checklist.getSession();
      },
      setDone: function (index, done) {
        checklist.setDone(index, done);
        persistRecipe();
        renderRecipe();
        return checklist.getSession();
      },
      clear: doClear,
      print: doPrint,
      render: renderRecipe,
      storageKey: checklist.storageKey()
    };
    window.__gyattRecipeChecklist = controller;
    renderRecipe();
    setStatus(statusEl, saved
      ? 'Checklist progress restored from this browser.'
      : 'Checklist ready. Progress is saved locally in this browser only.');
    return controller;
  }

  ready(function () {
    var sections = document.querySelectorAll('[data-gyatt-walkthrough]');
    for (var i = 0; i < sections.length; i++) {
      setupProcedure(sections[i]);
    }
    var recipes = document.querySelectorAll('[data-gyatt-recipe-checklist]');
    for (var j = 0; j < recipes.length; j++) {
      setupRecipe(recipes[j]);
    }
  });
})();
