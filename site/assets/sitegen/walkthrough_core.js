/* walkthrough_core.js — pure guided-walkthrough state machine, measurement checking,
 * session-log serialization and browser-local persistence helpers.
 *
 * No DOM APIs, no dependencies. Loaded as a plain <script> it attaches
 * window.GyattWalkthroughCore; in Node it sets module.exports.
 *
 * Works over the static `gyatt-walkthrough-1` payload emitted next to each
 * published procedure page. Session records are browser-local only and use
 * schema `gyatt-session-1` (version 1) for both procedures and recipe checklists.
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && (typeof root === 'object' || typeof root === 'function')) {
    root.GyattWalkthroughCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  var WALKTHROUGH_SCHEMA = 'gyatt-walkthrough-1';
  var SESSION_SCHEMA = 'gyatt-session-1';
  var SESSION_VERSION = 1;
  var STORAGE_PREFIX = 'gyatt-walkthrough:v1:';
  var EPSILON = 1e-9;

  var SUPPORTED_UNITS = ['V', 'mV', 'A', 'mA', 'ohm', 'kohm', 'MOhm', 'Hz'];

  var UNIT_INFO = {
    V: { family: 'voltage', factor: 1 },
    mV: { family: 'voltage', factor: 0.001 },
    A: { family: 'current', factor: 1 },
    mA: { family: 'current', factor: 0.001 },
    ohm: { family: 'resistance', factor: 1 },
    kohm: { family: 'resistance', factor: 1000 },
    MOhm: { family: 'resistance', factor: 1000000 },
    Hz: { family: 'frequency', factor: 1 }
  };

  var UNIT_ALIASES = {
    v: 'V',
    volt: 'V',
    volts: 'V',
    mv: 'mV',
    millivolt: 'mV',
    millivolts: 'mV',
    a: 'A',
    amp: 'A',
    amps: 'A',
    ma: 'mA',
    milliamp: 'mA',
    milliamps: 'mA',
    ohm: 'ohm',
    ohms: 'ohm',
    '\u03a9': 'ohm',
    '\u03c9': 'ohm',
    kohm: 'kohm',
    kohms: 'kohm',
    kilohm: 'kohm',
    kilohms: 'kohm',
    'k\u03a9': 'kohm',
    'k\u03c9': 'kohm',
    mohm: 'MOhm',
    mohms: 'MOhm',
    megohm: 'MOhm',
    megohms: 'MOhm',
    'm\u03a9': 'MOhm',
    'm\u03c9': 'MOhm',
    hz: 'Hz',
    hertz: 'Hz'
  };

  var SAFETY_LABELS = {
    safe: 'Safe',
    caution: 'Caution',
    professional_only: 'Professional only'
  };

  function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function cloneJSON(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (e) {
      return value;
    }
  }

  function roundNumber(value) {
    if (typeof value !== 'number' || !isFinite(value)) return value;
    return Number(value.toPrecision(12));
  }

  function formatNumber(value) {
    if (value === null || value === undefined) return '';
    var n = typeof value === 'number' ? roundNumber(value) : value;
    return String(n);
  }

  function defaultNow() {
    return new Date().toISOString();
  }

  function normalizeTimestamp(value, fallback) {
    if (typeof fallback !== 'function') fallback = defaultNow;
    if (value === null || value === undefined || value === '') {
      var generated = fallback();
      if (generated instanceof Date) return generated.toISOString();
      if (typeof generated === 'number') return new Date(generated).toISOString();
      return String(generated);
    }
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'number') return new Date(value).toISOString();
    return String(value);
  }

  // ---------------------------------------------------------------------------
  // Units + measurement checking
  // ---------------------------------------------------------------------------

  function normalizeUnit(unit) {
    if (unit === null || unit === undefined) return null;
    var raw = String(unit).trim();
    if (!raw) return null;
    if (Object.prototype.hasOwnProperty.call(UNIT_INFO, raw)) return raw;
    var compact = raw.replace(/\s+/g, '');
    if (Object.prototype.hasOwnProperty.call(UNIT_INFO, compact)) return compact;
    var lower = compact.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(UNIT_ALIASES, lower)) return UNIT_ALIASES[lower];
    return null;
  }

  function unitFamily(unit) {
    var normalized = normalizeUnit(unit);
    return normalized ? UNIT_INFO[normalized].family : null;
  }

  function convertUnit(value, fromUnit, toUnit) {
    var from = normalizeUnit(fromUnit);
    var to = normalizeUnit(toUnit);
    if (!from || !to) return null;
    if (UNIT_INFO[from].family !== UNIT_INFO[to].family) return null;
    return roundNumber(Number(value) * UNIT_INFO[from].factor / UNIT_INFO[to].factor);
  }

  function parseMeasurement(input, unit) {
    var text = input === null || input === undefined ? '' : String(input).trim();
    if (!text) {
      return { ok: false, code: 'missing_value', error: 'Enter a numeric measurement.' };
    }
    var explicitUnitRaw = unit === null || unit === undefined ? '' : String(unit).trim();
    var match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*([A-Za-z\u0398\u03a6\u03a9\u03c9\u00b5\u03bc]+))?$/.exec(text);
    if (!match) {
      return {
        ok: false,
        code: 'invalid_number',
        error: 'Enter a number with an optional unit, for example 12.2 or 12.2 V.'
      };
    }
    var value = Number(match[1]);
    if (!isFinite(value)) {
      return { ok: false, code: 'invalid_number', error: 'Measurement is not a finite number.' };
    }
    var textUnitRaw = match[2] ? match[2].trim() : '';
    var chosenRaw = textUnitRaw || explicitUnitRaw;
    if (!chosenRaw) {
      return { ok: true, value: value, unit: null, rawUnit: null, input: text };
    }
    var norm = normalizeUnit(chosenRaw);
    if (!norm) {
      return {
        ok: false,
        code: 'unsupported_unit',
        error: 'Unsupported unit "' + chosenRaw + '". Supported units: ' + SUPPORTED_UNITS.join(', ') + '.',
        rawUnit: chosenRaw
      };
    }
    if (textUnitRaw && explicitUnitRaw) {
      var explicitNorm = normalizeUnit(explicitUnitRaw);
      if (!explicitNorm) {
        return {
          ok: false,
          code: 'unsupported_unit',
          error: 'Unsupported unit "' + explicitUnitRaw + '". Supported units: ' + SUPPORTED_UNITS.join(', ') + '.',
          rawUnit: explicitUnitRaw
        };
      }
      if (explicitNorm !== norm) {
        return {
          ok: false,
          code: 'unit_mismatch',
          error: 'Measurement unit "' + textUnitRaw + '" does not match the selected unit "' + explicitUnitRaw + '".',
          rawUnit: textUnitRaw,
          unit: norm
        };
      }
    }
    return { ok: true, value: value, unit: norm, rawUnit: chosenRaw, input: text };
  }

  function expectedRangeInfo(expected) {
    if (!isObject(expected) || expected.kind !== 'range') return null;
    var min = expected.min;
    var max = expected.max;
    if (typeof min !== 'number' || !isFinite(min) || typeof max !== 'number' || !isFinite(max)) {
      return null;
    }
    if (min > max) return null;
    var unit = normalizeUnit(expected.unit);
    if (!unit) return null;
    return { min: min, max: max, unit: unit, description: expected.description ? String(expected.description) : '' };
  }

  function checkRange(expected, input, unit) {
    var info = expectedRangeInfo(expected);
    if (!info) {
      return {
        status: 'invalid',
        kind: 'range',
        code: 'invalid_expected',
        message: 'Expected range is not defined correctly.',
        input: input === null || input === undefined ? '' : String(input)
      };
    }
    var parsed = parseMeasurement(input, unit);
    if (!parsed.ok) {
      return {
        status: 'invalid',
        kind: 'range',
        code: parsed.code,
        message: parsed.error,
        input: input === null || input === undefined ? '' : String(input),
        entered_unit: parsed.unit || null,
        expected_unit: info.unit,
        min: info.min,
        max: info.max
      };
    }
    if (!parsed.unit) {
      return {
        status: 'invalid',
        kind: 'range',
        code: 'missing_unit',
        message: 'Enter a unit for the measurement (expected ' + info.unit + ').',
        input: parsed.input,
        expected_unit: info.unit,
        min: info.min,
        max: info.max
      };
    }
    var parsedFamily = UNIT_INFO[parsed.unit].family;
    var expectedFamily = UNIT_INFO[info.unit].family;
    if (parsedFamily !== expectedFamily) {
      return {
        status: 'invalid',
        kind: 'range',
        code: 'unit_mismatch',
        message: 'Unit mismatch: expected ' + info.unit + ' (' + expectedFamily + ') but entered ' + parsed.unit + ' (' + parsedFamily + '). Enter the reading in ' + info.unit + '.',
        input: parsed.input,
        value: parsed.value,
        entered_unit: parsed.unit,
        expected_unit: info.unit,
        min: info.min,
        max: info.max
      };
    }
    var normalized = Number(parsed.value) * UNIT_INFO[parsed.unit].factor / UNIT_INFO[info.unit].factor;
    normalized = roundNumber(normalized);
    var rangeText = formatNumber(info.min) + '\u2013' + formatNumber(info.max) + ' ' + info.unit + ' (inclusive)';
    var status;
    var message;
    if (normalized >= info.min - EPSILON && normalized <= info.max + EPSILON) {
      status = 'pass';
      message = formatNumber(normalized) + ' ' + info.unit + ' is within the expected range ' + rangeText + '.';
    } else if (normalized < info.min) {
      status = 'fail';
      message = formatNumber(normalized) + ' ' + info.unit + ' is below the expected range ' + rangeText + '.';
    } else {
      status = 'fail';
      message = formatNumber(normalized) + ' ' + info.unit + ' is above the expected range ' + rangeText + '.';
    }
    var result = {
      status: status,
      kind: 'range',
      input: parsed.input,
      value: parsed.value,
      entered_unit: parsed.unit,
      normalized_value: normalized,
      expected_unit: info.unit,
      unit: info.unit,
      min: info.min,
      max: info.max,
      tolerance: 'inclusive',
      message: message
    };
    if (info.description) result.description = info.description;
    return result;
  }

  function checkMeasurement(expected, input, unit) {
    if (isObject(expected) && expected.kind === 'range') {
      return checkRange(expected, input, unit);
    }
    var description = isObject(expected) && expected.description ? String(expected.description) : '';
    var state = isObject(expected) && expected.state ? String(expected.state) : '';
    return {
      status: 'manual',
      kind: 'qualitative',
      auto_check: false,
      description: description,
      state: state,
      message: 'No automatic check for this step. Compare the reading with the expected result, then choose Matches or Doesn\u2019t match.'
    };
  }

  // ---------------------------------------------------------------------------
  // Walkthrough grammar helpers
  // ---------------------------------------------------------------------------

  function indexWalkthrough(walkthrough) {
    var steps = asArray(walkthrough && walkthrough.steps);
    var outcomes = asArray(walkthrough && walkthrough.outcomes);
    var stepsById = Object.create(null);
    var outcomesById = Object.create(null);
    steps.forEach(function (step) {
      if (isObject(step) && step.id !== undefined && step.id !== null && step.id !== '') {
        stepsById[String(step.id)] = step;
      }
    });
    outcomes.forEach(function (outcome) {
      if (isObject(outcome) && outcome.id !== undefined && outcome.id !== null && outcome.id !== '') {
        outcomesById[String(outcome.id)] = outcome;
      }
    });
    return { steps: steps, outcomes: outcomes, stepsById: stepsById, outcomesById: outcomesById };
  }

  function validateWalkthrough(walkthrough) {
    var errors = [];
    if (!isObject(walkthrough)) return ['Walkthrough payload must be an object.'];
    if (walkthrough.schema !== WALKTHROUGH_SCHEMA) {
      errors.push('Walkthrough schema must be "' + WALKTHROUGH_SCHEMA + '".');
    }
    if (!Array.isArray(walkthrough.steps)) errors.push('Walkthrough steps must be an array.');
    if (!Array.isArray(walkthrough.outcomes)) errors.push('Walkthrough outcomes must be an array.');
    var idx = indexWalkthrough(walkthrough);
    var seen = Object.create(null);
    idx.steps.forEach(function (step, i) {
      if (!isObject(step) || !step.id) {
        errors.push('Step ' + i + ' is missing an id.');
        return;
      }
      var sid = String(step.id);
      if (seen[sid]) errors.push('Duplicate walkthrough id: ' + sid);
      seen[sid] = true;
    });
    idx.outcomes.forEach(function (outcome, i) {
      if (!isObject(outcome) || !outcome.id) {
        errors.push('Outcome ' + i + ' is missing an id.');
        return;
      }
      var oid = String(outcome.id);
      if (seen[oid]) errors.push('Duplicate walkthrough id: ' + oid);
      seen[oid] = true;
    });
    var omitted = !!walkthrough.professional_only || !!walkthrough.steps_omitted;
    if (omitted) {
      if (walkthrough.steps && walkthrough.steps.length) {
        errors.push('Steps must be omitted when professional_only/steps_omitted is true.');
      }
    } else {
      if (!walkthrough.start) {
        errors.push('Walkthrough start step is required.');
      } else if (!idx.stepsById[String(walkthrough.start)]) {
        errors.push('Walkthrough start step "' + walkthrough.start + '" does not exist.');
      }
      idx.steps.forEach(function (step) {
        if (!isObject(step) || !step.id) return;
        var sid = String(step.id);
        var branches = isObject(step.branches) ? step.branches : {};
        var expected = isObject(step.expected) ? step.expected : null;
        if (!expected || (expected.kind !== 'range' && expected.kind !== 'qualitative')) {
          errors.push('Step "' + sid + '" has an invalid expected definition.');
        } else if (expected.kind === 'range' && !expectedRangeInfo(expected)) {
          errors.push('Step "' + sid + '" has an invalid expected range.');
        }
        ['pass', 'fail'].forEach(function (branch) {
          var target = branches[branch];
          if (!target) {
            errors.push('Step "' + sid + '" is missing a ' + branch + ' branch target.');
          } else if (!idx.stepsById[String(target)] && !idx.outcomesById[String(target)]) {
            errors.push('Step "' + sid + '" branch ' + branch + ' targets missing id "' + target + '".');
          }
        });
      });
    }
    return errors;
  }

  function targetInfo(idx, targetId) {
    var key = String(targetId);
    if (idx.stepsById[key]) return { kind: 'step', id: key, step: idx.stepsById[key] };
    if (idx.outcomesById[key]) return { kind: 'outcome', id: key, outcome: idx.outcomesById[key] };
    return { kind: 'missing', id: key };
  }

  // ---------------------------------------------------------------------------
  // Safe storage helpers
  // ---------------------------------------------------------------------------

  function resolveStorage(storage) {
    if (storage) return storage;
    try {
      if (root && root.localStorage) return root.localStorage;
    } catch (e) {
      return null;
    }
    return null;
  }

  function storageGet(storage, key) {
    var store = resolveStorage(storage);
    if (!store || typeof store.getItem !== 'function') return null;
    try {
      return store.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function storageSet(storage, key, value) {
    var store = resolveStorage(storage);
    if (!store || typeof store.setItem !== 'function') return false;
    try {
      store.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function storageRemove(storage, key) {
    var store = resolveStorage(storage);
    if (!store || typeof store.removeItem !== 'function') return false;
    try {
      store.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  function encodeKeyPart(value) {
    return encodeURIComponent(value === null || value === undefined ? '' : String(value));
  }

  function procedureStorageKey(manualId, circuitId, procedureId) {
    return STORAGE_PREFIX + 'procedure:' + encodeKeyPart(manualId) + ':' +
      encodeKeyPart(circuitId) + ':' + encodeKeyPart(procedureId);
  }

  function recipeStorageKey(manualId, circuitId, recipeId) {
    return STORAGE_PREFIX + 'recipe:' + encodeKeyPart(manualId) + ':' +
      encodeKeyPart(circuitId) + ':' + encodeKeyPart(recipeId);
  }

  // ---------------------------------------------------------------------------
  // Session record validation + serialization
  // ---------------------------------------------------------------------------

  function validateSession(record) {
    var errors = [];
    if (!isObject(record)) return ['Session must be an object.'];
    if (record.schema !== SESSION_SCHEMA) errors.push('Session schema must be "' + SESSION_SCHEMA + '".');
    if (record.version !== SESSION_VERSION) errors.push('Session version must be ' + SESSION_VERSION + '.');
    if (record.kind !== 'procedure' && record.kind !== 'recipe') {
      errors.push('Session kind must be procedure or recipe.');
      return errors;
    }
    ['manual_id', 'circuit_id'].forEach(function (key) {
      if (typeof record[key] !== 'string' || !record[key]) {
        errors.push('Session is missing ' + key + '.');
      }
    });
    if (record.kind === 'procedure') {
      if (typeof record.procedure_id !== 'string' || !record.procedure_id) {
        errors.push('Procedure session is missing procedure_id.');
      }
      if (!Array.isArray(record.history)) errors.push('Procedure session history must be an array.');
      if (record.status !== 'completed' && !record.current_step_id && !record.outcome) {
        errors.push('Procedure session has no current step or outcome.');
      }
    } else {
      if (typeof record.recipe_id !== 'string' || !record.recipe_id) {
        errors.push('Recipe session is missing recipe_id.');
      }
      if (!Array.isArray(record.steps)) errors.push('Recipe session steps must be an array.');
    }
    return errors;
  }

  function sessionToJson(record, pretty) {
    if (pretty === false) return JSON.stringify(record);
    return JSON.stringify(record, null, 2);
  }

  function sessionFromJson(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return null;
    }
    if (validateSession(parsed).length) return null;
    return parsed;
  }

  function copyHistoryEntry(entry) {
    if (!isObject(entry)) return null;
    return {
      seq: entry.seq === undefined ? null : entry.seq,
      step_id: entry.step_id === undefined ? null : entry.step_id,
      step_title: entry.step_title === undefined ? null : entry.step_title,
      value: entry.value === undefined ? null : entry.value,
      unit: entry.unit === undefined ? null : entry.unit,
      input: entry.input === undefined ? null : entry.input,
      normalized_value: entry.normalized_value === undefined ? null : entry.normalized_value,
      expected_unit: entry.expected_unit === undefined ? null : entry.expected_unit,
      auto_result: entry.auto_result === undefined ? null : entry.auto_result,
      chosen_result: entry.chosen_result === undefined ? null : entry.chosen_result,
      manual: !!entry.manual,
      override: !!entry.override,
      timestamp: entry.timestamp === undefined ? null : entry.timestamp,
      target_id: entry.target_id === undefined ? null : entry.target_id,
      target_kind: entry.target_kind === undefined ? null : entry.target_kind,
      outcome: entry.outcome === undefined ? null : entry.outcome,
      message: entry.message === undefined ? null : entry.message
    };
  }

  function copySession(record) {
    if (!isObject(record)) return null;
    var copy = {};
    Object.keys(record).forEach(function (key) {
      var value = record[key];
      if (key === 'history' && Array.isArray(value)) {
        copy[key] = value.map(function (entry) { return copyHistoryEntry(entry) || entry; });
      } else if (key === 'steps' && Array.isArray(value)) {
        copy[key] = value.map(function (step) {
          return isObject(step) ? cloneJSON(step) : step;
        });
      } else {
        copy[key] = cloneJSON(value);
      }
    });
    return copy;
  }

  function sessionTitle(record) {
    if (!record) return '';
    if (record.title) return String(record.title);
    if (record.kind === 'recipe') return String(record.recipe_id || 'Project recipe');
    return String(record.procedure_id || 'Diagnostic procedure');
  }

  function formatEntryValue(entry) {
    if (!entry) return '';
    if (entry.value !== null && entry.value !== undefined && entry.value !== '') {
      var text = formatNumber(entry.value) + (entry.unit ? ' ' + entry.unit : '');
      if (entry.normalized_value !== null && entry.normalized_value !== undefined &&
          entry.expected_unit && (entry.unit !== entry.expected_unit || entry.normalized_value !== entry.value)) {
        text += ' (= ' + formatNumber(entry.normalized_value) + ' ' + entry.expected_unit + ')';
      }
      return text;
    }
    if (entry.input !== null && entry.input !== undefined && entry.input !== '') {
      return String(entry.input);
    }
    return '';
  }

  function resultLabel(value) {
    if (value === 'pass') return 'pass';
    if (value === 'fail') return 'fail';
    return 'none';
  }

  function sessionToMarkdown(record) {
    if (!isObject(record)) return '';
    var lines = [];
    if (record.kind === 'recipe') {
      lines.push('# Recipe checklist \u2014 ' + sessionTitle(record));
      lines.push('');
      lines.push('- Manual: ' + (record.manual_id || ''));
      lines.push('- Circuit: ' + (record.circuit_id || ''));
      lines.push('- Recipe: `' + (record.recipe_id || '') + '`' + (record.title ? ' (' + record.title + ')' : ''));
      if (record.recipe_url) lines.push('- Recipe URL: ' + record.recipe_url);
      if (record.safety_level) lines.push('- Safety level: ' + record.safety_level + (SAFETY_LABELS[record.safety_level] ? ' (' + SAFETY_LABELS[record.safety_level] + ')' : ''));
      lines.push('- Status: ' + (record.status || ''));
      lines.push('- Started: ' + (record.started_at || ''));
      lines.push('- Updated: ' + (record.updated_at || ''));
      var progress = isObject(record.progress) ? record.progress : recipeProgressFromSteps(record.steps);
      lines.push('- Progress: ' + progress.done + ' of ' + progress.total + ' step(s) complete (' + progress.percent + '%)');
      lines.push('- Local browser data only \u2014 no account or backend.');
      lines.push('');
      lines.push('## Steps');
      lines.push('');
      asArray(record.steps).forEach(function (step, i) {
        var num = step && step.index !== undefined ? step.index : (i + 1);
        var mark = step && step.done ? 'x' : ' ';
        var text = step && step.text !== undefined ? String(step.text) : '';
        lines.push('- [' + mark + '] ' + num + '. ' + text);
        if (step && step.done && step.completed_at) {
          lines.push('  - Completed: ' + step.completed_at);
        }
      });
      var checked = asArray(record.steps).filter(function (step) { return step && step.done; });
      lines.push('');
      lines.push('## Checked steps (' + checked.length + ')');
      lines.push('');
      if (checked.length) {
        checked.forEach(function (step) {
          var num = step.index !== undefined ? step.index : '';
          lines.push('- [x] ' + num + '. ' + String(step.text || ''));
        });
      } else {
        lines.push('- None checked yet.');
      }
      lines.push('');
      return lines.join('\n');
    }

    var title = sessionTitle(record);
    var completed = record.status === 'completed' || !!record.outcome;
    lines.push('# Walkthrough session \u2014 ' + title);
    lines.push('');
    lines.push('- Manual: ' + (record.manual_id || ''));
    lines.push('- Circuit: ' + (record.circuit_id || ''));
    lines.push('- Procedure: `' + (record.procedure_id || '') + '`' + (record.title ? ' (' + record.title + ')' : ''));
    if (record.procedure_url) lines.push('- Procedure URL: ' + record.procedure_url);
    if (record.safety_level) lines.push('- Safety level: ' + record.safety_level + (SAFETY_LABELS[record.safety_level] ? ' (' + SAFETY_LABELS[record.safety_level] + ')' : ''));
    lines.push('- Status: ' + (completed ? 'completed' : (record.status || 'in_progress')));
    lines.push('- Started: ' + (record.started_at || ''));
    lines.push('- Updated: ' + (record.updated_at || ''));
    if (completed && record.outcome) {
      lines.push('- Outcome: ' + (record.outcome_title || '') + ' (`' + record.outcome + '`)');
    } else {
      lines.push('- Current step: `' + (record.current_step_id || '') + '`');
    }
    lines.push('- Checks recorded: ' + asArray(record.history).length);
    lines.push('- Local browser data only \u2014 no account or backend.');
    lines.push('');
    lines.push('## Checks');
    lines.push('');
    var history = asArray(record.history);
    if (!history.length) {
      lines.push('- No checks recorded yet.');
    } else {
      history.forEach(function (entry, i) {
        var seq = entry && entry.seq !== undefined && entry.seq !== null ? entry.seq : (i + 1);
        lines.push('### ' + seq + '. ' + (entry && entry.step_title ? entry.step_title : '') + ' (`' + (entry && entry.step_id ? entry.step_id : '') + '`)');
        lines.push('');
        var val = formatEntryValue(entry);
        if (val) lines.push('- Measurement: ' + val);
        lines.push('- Auto-check: ' + resultLabel(entry && entry.auto_result));
        lines.push('- Chosen result: ' + resultLabel(entry && entry.chosen_result));
        lines.push('- Manual override: ' + (entry && entry.override ? 'yes' : 'no'));
        if (entry && entry.manual) lines.push('- Manual choice: yes');
        if (entry && entry.target_id) {
          lines.push('- ' + (entry.target_kind === 'outcome' ? 'Outcome' : 'Next step') + ': `' + entry.target_id + '`');
        }
        if (entry && entry.message) lines.push('- Message: ' + entry.message);
        if (entry && entry.timestamp) lines.push('- Time: ' + entry.timestamp);
        lines.push('');
      });
    }
    lines.push('## Outcome');
    lines.push('');
    if (record.outcome) {
      lines.push('**' + (record.outcome_title || record.outcome) + '** (`' + record.outcome + '`)');
      lines.push('');
      if (record.outcome_explanation) {
        lines.push(String(record.outcome_explanation));
        lines.push('');
      }
    } else {
      lines.push('Procedure not completed yet.');
      lines.push('');
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // Procedure state machine / session runner
  // ---------------------------------------------------------------------------

  function createProcedureRunner(walkthrough, options) {
    options = isObject(options) ? options : {};
    var wt = isObject(walkthrough) ? walkthrough : {};
    var nowFn = typeof options.now === 'function' ? options.now : defaultNow;
    var idx = indexWalkthrough(wt);
    var manualId = String(wt.manual_id || '');
    var circuitId = String(wt.circuit_id || wt.page_id || '');
    var procedureId = String(wt.procedure_id || (wt.procedure && wt.procedure.id) || wt.id || '');
    var title = String(wt.title || (wt.procedure && wt.procedure.title) || procedureId);
    var omitted = !!wt.professional_only || !!wt.steps_omitted;
    var startId = wt.start !== null && wt.start !== undefined && wt.start !== '' ? String(wt.start) : null;
    var runnable = !omitted && idx.steps.length > 0 && !!startId && !!idx.stepsById[startId];

    var started = false;
    var finished = false;
    var startedAt = null;
    var updatedAt = null;
    var currentStepId = null;
    var outcomeId = null;
    var history = [];
    var lastCheck = null;

    function tick() {
      return normalizeTimestamp(null, nowFn);
    }

    function currentStep() {
      return currentStepId ? (idx.stepsById[currentStepId] || null) : null;
    }

    function currentOutcome() {
      return outcomeId ? (idx.outcomesById[outcomeId] || null) : null;
    }

    function getSession() {
      var outcome = currentOutcome();
      return {
        schema: SESSION_SCHEMA,
        version: SESSION_VERSION,
        kind: 'procedure',
        manual_id: manualId,
        circuit_id: circuitId,
        procedure_id: procedureId,
        title: title,
        procedure_title: String((wt.procedure && wt.procedure.title) || wt.title || ''),
        procedure_url: String(wt.procedure_url || ''),
        page_url: String(wt.page_url || ''),
        guidance_url: String(wt.guidance_url || ''),
        safety_level: String(wt.safety_level || ''),
        professional_only: !!wt.professional_only,
        started_at: startedAt,
        updated_at: updatedAt,
        status: finished ? 'completed' : (started ? 'in_progress' : 'not_started'),
        current_step_id: finished ? null : currentStepId,
        outcome: outcomeId,
        outcome_title: outcome ? String(outcome.title || outcome.id || '') : '',
        outcome_explanation: outcome ? String(outcome.explanation || '') : '',
        history: history.map(function (entry) { return copyHistoryEntry(entry); }),
        steps_total: idx.steps.length
      };
    }

    function getSnapshot() {
      return {
        runnable: runnable,
        started: started,
        finished: finished,
        currentStepId: finished ? null : currentStepId,
        currentStep: finished ? null : currentStep(),
        outcomeId: outcomeId,
        outcome: currentOutcome(),
        history: history.map(function (entry) { return copyHistoryEntry(entry); }),
        lastCheck: lastCheck ? cloneJSON(lastCheck) : null,
        progress: { checks: history.length },
        session: getSession()
      };
    }

    function start() {
      if (!runnable) {
        throw new Error('This walkthrough has no runnable steps (steps omitted or invalid start).');
      }
      var ts = tick();
      started = true;
      finished = false;
      startedAt = ts;
      updatedAt = ts;
      currentStepId = startId;
      outcomeId = null;
      history = [];
      lastCheck = null;
      return getSnapshot();
    }

    function restart() {
      return start();
    }

    function reset() {
      started = false;
      finished = false;
      startedAt = null;
      updatedAt = null;
      currentStepId = null;
      outcomeId = null;
      history = [];
      lastCheck = null;
      return getSnapshot();
    }

    function transition(branch, details) {
      details = details || {};
      if (!started) {
        return { ok: false, error: 'not_started', message: 'Start the walkthrough first.' };
      }
      if (finished) {
        return { ok: false, error: 'finished', message: 'The walkthrough is already complete. Restart to run it again.' };
      }
      var step = currentStep();
      if (!step) {
        return { ok: false, error: 'no_step', message: 'No active step.' };
      }
      if (branch !== 'pass' && branch !== 'fail') {
        return { ok: false, error: 'invalid_branch', message: 'Branch must be pass or fail.' };
      }
      var branches = isObject(step.branches) ? step.branches : {};
      var targetId = branches[branch];
      if (!targetId) {
        return { ok: false, error: 'missing_branch', message: 'Step has no ' + branch + ' branch target.' };
      }
      var target = targetInfo(idx, targetId);
      if (target.kind === 'missing') {
        return { ok: false, error: 'missing_target', message: 'Branch target "' + targetId + '" does not exist.' };
      }
      var ts = tick();
      var entry = {
        seq: history.length + 1,
        step_id: String(step.id || ''),
        step_title: String(step.title || step.id || ''),
        value: details.value === undefined ? null : details.value,
        unit: details.unit === undefined ? null : details.unit,
        input: details.input === undefined ? null : details.input,
        normalized_value: details.normalized_value === undefined ? null : details.normalized_value,
        expected_unit: details.expected_unit === undefined ? null : details.expected_unit,
        auto_result: details.auto_result === 'pass' || details.auto_result === 'fail' ? details.auto_result : null,
        chosen_result: branch,
        manual: !!details.manual,
        override: !!details.override,
        timestamp: ts,
        target_id: target.id,
        target_kind: target.kind,
        outcome: target.kind === 'outcome' ? target.id : null,
        message: details.message === undefined ? null : details.message
      };
      history.push(entry);
      updatedAt = ts;
      if (target.kind === 'outcome') {
        currentStepId = null;
        outcomeId = target.id;
        finished = true;
      } else {
        currentStepId = target.step ? String(target.step.id) : target.id;
        outcomeId = null;
        finished = false;
      }
      lastCheck = null;
      return {
        ok: true,
        branch: branch,
        entry: copyHistoryEntry(entry),
        target: target,
        done: target.kind === 'outcome',
        nextStepId: target.kind === 'step' ? target.id : null,
        outcome: target.kind === 'outcome' ? target.outcome : null,
        session: getSession()
      };
    }

    function check(input, unit) {
      var step = currentStep();
      if (!started || !step) {
        return {
          status: 'invalid',
          code: 'not_started',
          message: started ? 'No active step.' : 'Start the walkthrough first.'
        };
      }
      lastCheck = checkMeasurement(step.expected, input, unit);
      return cloneJSON(lastCheck);
    }

    function submitMeasurement(input, unit) {
      if (!started) {
        return { ok: false, status: 'invalid', code: 'not_started', message: 'Start the walkthrough first.' };
      }
      if (finished) {
        return { ok: false, status: 'finished', message: 'The walkthrough is already complete.' };
      }
      var step = currentStep();
      if (!step) {
        return { ok: false, status: 'invalid', code: 'no_step', message: 'No active step.' };
      }
      var result = checkMeasurement(step.expected, input, unit);
      lastCheck = result;
      if (result.status !== 'pass' && result.status !== 'fail') {
        return {
          ok: false,
          status: result.status,
          check: cloneJSON(result),
          message: result.message
        };
      }
      var tr = transition(result.status, {
        value: result.value === undefined ? null : result.value,
        unit: result.entered_unit || result.expected_unit || null,
        input: result.input === undefined ? null : result.input,
        normalized_value: result.normalized_value === undefined ? null : result.normalized_value,
        expected_unit: result.expected_unit || result.unit || null,
        auto_result: result.status,
        manual: false,
        override: false,
        message: result.message
      });
      if (!tr.ok) {
        return { ok: false, status: 'invalid', check: cloneJSON(result), message: tr.message };
      }
      return {
        ok: true,
        status: result.status,
        check: cloneJSON(result),
        entry: tr.entry,
        target: tr.target,
        done: tr.done,
        nextStepId: tr.nextStepId,
        outcome: tr.outcome,
        session: tr.session,
        message: tr.entry.message
      };
    }

    function choose(branch, opts) {
      opts = isObject(opts) ? opts : {};
      var step = currentStep();
      if (!started) {
        return { ok: false, error: 'not_started', message: 'Start the walkthrough first.' };
      }
      if (finished) {
        return { ok: false, error: 'finished', message: 'The walkthrough is already complete.' };
      }
      if (!step) {
        return { ok: false, error: 'no_step', message: 'No active step.' };
      }
      var autoResult = null;
      var value = opts.value !== undefined ? opts.value : null;
      var unit = opts.unit !== undefined ? normalizeUnit(opts.unit) : null;
      var input = opts.input !== undefined && opts.input !== null ? String(opts.input) : null;
      var normalized = null;
      var expectedUnit = null;
      var message = null;
      if (isObject(step.expected) && step.expected.kind === 'range' && input !== null && input.trim() !== '') {
        var result = checkMeasurement(step.expected, input, opts.unit);
        if (result.status === 'pass' || result.status === 'fail') {
          autoResult = result.status;
          value = result.value;
          unit = result.entered_unit;
          normalized = result.normalized_value;
          expectedUnit = result.expected_unit;
          message = result.message;
        } else {
          message = result.message;
        }
      }
      if (opts.auto_result === 'pass' || opts.auto_result === 'fail') autoResult = opts.auto_result;
      var override = opts.override === true || (autoResult !== null && autoResult !== branch);
      var tr = transition(branch, {
        value: value,
        unit: unit,
        input: input,
        normalized_value: normalized,
        expected_unit: expectedUnit,
        auto_result: autoResult,
        manual: opts.manual === undefined ? true : !!opts.manual,
        override: override,
        message: opts.message !== undefined ? opts.message : message
      });
      if (!tr.ok) return { ok: false, status: 'invalid', message: tr.message, error: tr.error };
      return {
        ok: true,
        status: branch,
        check: null,
        entry: tr.entry,
        target: tr.target,
        done: tr.done,
        nextStepId: tr.nextStepId,
        outcome: tr.outcome,
        session: tr.session,
        message: tr.entry.message
      };
    }

    function override(branch, opts) {
      opts = isObject(opts) ? opts : {};
      if (!started) {
        return { ok: false, error: 'not_started', message: 'Start the walkthrough first.' };
      }
      if (finished) {
        return { ok: false, error: 'finished', message: 'The walkthrough is already complete.' };
      }
      var step = currentStep();
      if (!step) {
        return { ok: false, error: 'no_step', message: 'No active step.' };
      }
      var autoResult = null;
      var value = null;
      var unit = null;
      var input = opts.input !== undefined && opts.input !== null ? String(opts.input) : null;
      var normalized = null;
      var expectedUnit = null;
      var message = 'Manual override selected.';
      if (isObject(step.expected) && step.expected.kind === 'range' && input !== null && input.trim() !== '') {
        var result = checkMeasurement(step.expected, input, opts.unit);
        if (result.status === 'pass' || result.status === 'fail') {
          autoResult = result.status;
          value = result.value;
          unit = result.entered_unit;
          normalized = result.normalized_value;
          expectedUnit = result.expected_unit;
          message = result.message;
        } else {
          message = result.message;
        }
      }
      if (opts.auto_result === 'pass' || opts.auto_result === 'fail') autoResult = opts.auto_result;
      var tr = transition(branch, {
        value: opts.value !== undefined ? opts.value : value,
        unit: opts.unit !== undefined && value === null ? normalizeUnit(opts.unit) : unit,
        input: input,
        normalized_value: normalized,
        expected_unit: expectedUnit,
        auto_result: autoResult,
        manual: true,
        override: true,
        message: opts.message !== undefined ? opts.message : message
      });
      if (!tr.ok) return { ok: false, status: 'invalid', message: tr.message, error: tr.error };
      return {
        ok: true,
        status: branch,
        check: autoResult ? { status: autoResult } : null,
        entry: tr.entry,
        target: tr.target,
        done: tr.done,
        nextStepId: tr.nextStepId,
        outcome: tr.outcome,
        session: tr.session,
        message: tr.entry.message
      };
    }

    function validateResume(record) {
      var session = record;
      if (typeof session === 'string') session = sessionFromJson(session);
      if (!isObject(session)) return { ok: false, error: 'Session data is not valid JSON.' };
      var errors = validateSession(session);
      if (errors.length) return { ok: false, error: errors.join(' ') };
      if (session.kind !== 'procedure') return { ok: false, error: 'Session is not a procedure session.' };
      if (manualId && session.manual_id !== manualId) {
        return { ok: false, error: 'Session manual id does not match this walkthrough.' };
      }
      if (circuitId && session.circuit_id !== circuitId) {
        return { ok: false, error: 'Session circuit id does not match this walkthrough.' };
      }
      if (procedureId && session.procedure_id !== procedureId) {
        return { ok: false, error: 'Session procedure id does not match this walkthrough.' };
      }
      if (!runnable) return { ok: false, error: 'This walkthrough has no runnable steps.' };
      var out = session.outcome ? String(session.outcome) : null;
      if (out && !idx.outcomesById[out]) {
        return { ok: false, error: 'Saved outcome "' + out + '" is not in this walkthrough.' };
      }
      var stepId = session.current_step_id ? String(session.current_step_id) : null;
      if (!out && !stepId) return { ok: false, error: 'Saved session has no current step or outcome.' };
      if (stepId && !idx.stepsById[stepId]) {
        return { ok: false, error: 'Saved step "' + stepId + '" is not in this walkthrough.' };
      }
      var hist = Array.isArray(session.history) ? session.history : [];
      for (var i = 0; i < hist.length; i++) {
        var entry = hist[i];
        if (!isObject(entry) || !entry.step_id || !idx.stepsById[String(entry.step_id)]) {
          return { ok: false, error: 'Saved history entry ' + (i + 1) + ' is invalid.' };
        }
      }
      return { ok: true, session: session };
    }

    function resume(record) {
      var checked = validateResume(record);
      if (!checked.ok) return { ok: false, error: checked.error };
      var session = checked.session;
      var ts = tick();
      started = true;
      outcomeId = session.outcome ? String(session.outcome) : null;
      finished = !!outcomeId;
      currentStepId = finished ? null : String(session.current_step_id);
      startedAt = session.started_at ? String(session.started_at) : ts;
      updatedAt = session.updated_at ? String(session.updated_at) : startedAt;
      history = asArray(session.history).map(function (entry, i) {
        var copy = copyHistoryEntry(entry);
        if (copy && (copy.seq === null || copy.seq === undefined)) copy.seq = i + 1;
        return copy;
      }).filter(Boolean);
      lastCheck = null;
      return { ok: true, session: getSession() };
    }

    function checkKeyForStorage(storage, manual, circuit, procedure) {
      return procedureStorageKey(manual || manualId, circuit || circuitId, procedure || procedureId);
    }

    function save(storage) {
      return saveProcedureSession(storage, getSession());
    }

    function loadSaved(storage) {
      var saved = loadProcedureSession(storage, {
        manual_id: manualId,
        circuit_id: circuitId,
        procedure_id: procedureId
      });
      if (!saved) return { ok: false, error: 'No valid saved session found.' };
      return resume(saved);
    }

    function clearSaved(storage) {
      return clearProcedureSession(storage, {
        manual_id: manualId,
        circuit_id: circuitId,
        procedure_id: procedureId
      });
    }

    return {
      kind: 'procedure',
      runnable: runnable,
      isRunnable: function () { return runnable; },
      getWalkthrough: function () { return wt; },
      getSession: getSession,
      getState: getSnapshot,
      getSnapshot: getSnapshot,
      getCurrentStep: currentStep,
      getCurrentStepId: function () { return finished ? null : currentStepId; },
      getOutcome: currentOutcome,
      getHistory: function () { return history.map(function (entry) { return copyHistoryEntry(entry); }); },
      isStarted: function () { return started; },
      isFinished: function () { return finished; },
      start: start,
      restart: restart,
      reset: reset,
      check: check,
      submitMeasurement: submitMeasurement,
      choose: choose,
      override: override,
      transition: transition,
      validateResume: validateResume,
      canResume: function (record) { return validateResume(record).ok; },
      resume: resume,
      loadSession: resume,
      toJson: function () { return sessionToJson(getSession()); },
      toMarkdown: function () { return sessionToMarkdown(getSession()); },
      storageKey: function () { return procedureStorageKey(manualId, circuitId, procedureId); },
      save: save,
      loadSaved: loadSaved,
      clearSaved: clearSaved
    };
  }

  // ---------------------------------------------------------------------------
  // Recipe checklist session
  // ---------------------------------------------------------------------------

  function recipeProgressFromSteps(steps) {
    var list = asArray(steps);
    var done = list.filter(function (step) { return step && step.done; }).length;
    var total = list.length;
    var percent = total ? Math.round((done / total) * 100) : 0;
    return { done: done, total: total, percent: percent, complete: total > 0 && done === total };
  }

  function normalizeRecipeInput(recipe, options) {
    recipe = isObject(recipe) ? recipe : {};
    options = isObject(options) ? options : {};
    var manualId = recipe.manual_id || recipe.manualId || options.manualId || options.manual_id || '';
    var circuitId = recipe.circuit_id || recipe.circuitId || options.circuitId || options.circuit_id || '';
    var recipeId = recipe.recipe_id || recipe.recipeId || recipe.id || options.recipeId || options.recipe_id || '';
    var title = recipe.title || options.title || recipeId || 'Project recipe';
    var steps = recipe.steps;
    if (!Array.isArray(steps)) steps = [];
    var stepTexts = steps.map(function (step) {
      if (isObject(step)) return String(step.text !== undefined ? step.text : (step.title || ''));
      return String(step === null || step === undefined ? '' : step);
    });
    return {
      manual_id: String(manualId),
      circuit_id: String(circuitId),
      recipe_id: String(recipeId),
      title: String(title),
      recipe_url: String(recipe.recipe_url || recipe.url || options.recipe_url || ''),
      safety_level: String(recipe.safety_level || options.safety_level || ''),
      steps: stepTexts
    };
  }

  function createRecipeChecklist(recipe, options) {
    options = isObject(options) ? options : {};
    var meta = normalizeRecipeInput(recipe, options);
    var nowFn = typeof options.now === 'function' ? options.now : defaultNow;
    var initialTs = normalizeTimestamp(options.startedAt || null, nowFn);
    var startedAt = initialTs;
    var updatedAt = initialTs;
    var steps = meta.steps.map(function (text, i) {
      return {
        id: 'step-' + (i + 1),
        index: i + 1,
        text: text,
        done: false,
        completed_at: null
      };
    });

    function tick() {
      return normalizeTimestamp(null, nowFn);
    }

    function getSteps() {
      return steps.map(function (step) { return cloneJSON(step); });
    }

    function getProgress() {
      return recipeProgressFromSteps(steps);
    }

    function resolveIndex(indexOrId) {
      if (typeof indexOrId === 'number') {
        return indexOrId >= 0 && indexOrId < steps.length ? indexOrId : -1;
      }
      var text = String(indexOrId);
      for (var i = 0; i < steps.length; i++) {
        if (steps[i].id === text || String(steps[i].index) === text) return i;
      }
      var numeric = Number(text);
      if (Number.isInteger(numeric) && numeric >= 0 && numeric < steps.length) return numeric;
      return -1;
    }

    function getSession() {
      var progress = getProgress();
      var status = progress.done === 0 ? 'not_started' : (progress.complete ? 'completed' : 'in_progress');
      return {
        schema: SESSION_SCHEMA,
        version: SESSION_VERSION,
        kind: 'recipe',
        manual_id: meta.manual_id,
        circuit_id: meta.circuit_id,
        recipe_id: meta.recipe_id,
        title: meta.title,
        recipe_url: meta.recipe_url,
        safety_level: meta.safety_level,
        started_at: startedAt,
        updated_at: updatedAt,
        status: status,
        steps: getSteps(),
        progress: progress
      };
    }

    function touch() {
      updatedAt = tick();
      return getSession();
    }

    function setDone(indexOrId, done) {
      var i = resolveIndex(indexOrId);
      if (i < 0) return getSession();
      var flag = !!done;
      if (steps[i].done !== flag) {
        steps[i].done = flag;
        steps[i].completed_at = flag ? tick() : null;
        updatedAt = steps[i].completed_at || tick();
      } else if (!flag) {
        steps[i].completed_at = null;
      }
      return getSession();
    }

    function toggle(indexOrId) {
      var i = resolveIndex(indexOrId);
      if (i < 0) return getSession();
      return setDone(i, !steps[i].done);
    }

    function clear() {
      steps.forEach(function (step) {
        step.done = false;
        step.completed_at = null;
      });
      startedAt = tick();
      updatedAt = startedAt;
      return getSession();
    }

    function validateResume(record) {
      var session = record;
      if (typeof session === 'string') session = sessionFromJson(session);
      if (!isObject(session)) return { ok: false, error: 'Session data is not valid JSON.' };
      var errors = validateSession(session);
      if (errors.length) return { ok: false, error: errors.join(' ') };
      if (session.kind !== 'recipe') return { ok: false, error: 'Session is not a recipe checklist session.' };
      if (meta.manual_id && session.manual_id !== meta.manual_id) {
        return { ok: false, error: 'Session manual id does not match this recipe.' };
      }
      if (meta.circuit_id && session.circuit_id !== meta.circuit_id) {
        return { ok: false, error: 'Session circuit id does not match this recipe.' };
      }
      if (meta.recipe_id && session.recipe_id !== meta.recipe_id) {
        return { ok: false, error: 'Session recipe id does not match this recipe.' };
      }
      return { ok: true, session: session };
    }

    function resume(record) {
      var checked = validateResume(record);
      if (!checked.ok) return { ok: false, error: checked.error };
      var session = checked.session;
      var savedSteps = asArray(session.steps);
      var byId = Object.create(null);
      savedSteps.forEach(function (step, i) {
        if (!isObject(step)) return;
        if (step.id) byId[String(step.id)] = step;
        if (step.index !== undefined && step.index !== null) byId['index:' + step.index] = step;
      });
      steps.forEach(function (step, i) {
        var found = byId[step.id] || byId['index:' + step.index] || savedSteps[i] || null;
        step.done = !!(found && found.done);
        step.completed_at = step.done && found && found.completed_at ? String(found.completed_at) : (step.done ? tick() : null);
      });
      startedAt = session.started_at ? String(session.started_at) : startedAt;
      updatedAt = session.updated_at ? String(session.updated_at) : (startedAt || tick());
      return { ok: true, session: getSession() };
    }

    function save(storage) {
      return saveRecipeSession(storage, getSession());
    }

    function loadSaved(storage) {
      var saved = loadRecipeSession(storage, {
        manual_id: meta.manual_id,
        circuit_id: meta.circuit_id,
        recipe_id: meta.recipe_id
      });
      if (!saved) return { ok: false, error: 'No valid saved checklist found.' };
      return resume(saved);
    }

    function clearSaved(storage) {
      return clearRecipeSession(storage, {
        manual_id: meta.manual_id,
        circuit_id: meta.circuit_id,
        recipe_id: meta.recipe_id
      });
    }

    return {
      kind: 'recipe',
      getRecipe: function () { return cloneJSON(meta); },
      getSteps: getSteps,
      getProgress: getProgress,
      getSession: getSession,
      getState: function () {
        return {
          steps: getSteps(),
          progress: getProgress(),
          session: getSession()
        };
      },
      isDone: function (indexOrId) {
        var i = resolveIndex(indexOrId);
        return i >= 0 ? steps[i].done : false;
      },
      setDone: setDone,
      toggle: toggle,
      clear: clear,
      validateResume: validateResume,
      canResume: function (record) { return validateResume(record).ok; },
      resume: resume,
      loadSession: resume,
      toJson: function () { return sessionToJson(getSession()); },
      toMarkdown: function () { return sessionToMarkdown(getSession()); },
      storageKey: function () { return recipeStorageKey(meta.manual_id, meta.circuit_id, meta.recipe_id); },
      save: save,
      loadSaved: loadSaved,
      clearSaved: clearSaved
    };
  }

  // ---------------------------------------------------------------------------
  // Persistence helpers (injectable storage for Node tests)
  // ---------------------------------------------------------------------------

  function parseMaybeJsonRecord(recordOrJson) {
    if (typeof recordOrJson === 'string') return sessionFromJson(recordOrJson);
    if (!isObject(recordOrJson)) return null;
    if (validateSession(recordOrJson).length) return null;
    return recordOrJson;
  }

  function saveProcedureSession(storage, session) {
    var record = parseMaybeJsonRecord(session);
    if (!record || record.kind !== 'procedure') return false;
    var key = procedureStorageKey(record.manual_id, record.circuit_id, record.procedure_id);
    return storageSet(storage, key, sessionToJson(record, false));
  }

  function normalizeSessionKeyArgs(keys, idA, idB, extra) {
    if (isObject(keys)) {
      if (keys.kind === 'procedure' && keys.procedure_id) {
        return {
          manual_id: keys.manual_id || keyLegacyManualId(keys),
          circuit_id: keys.circuit_id,
          procedure_id: keys.procedure_id
        };
      }
      if (keys.kind === 'recipe' && keys.recipe_id) {
        return {
          manual_id: keys.manual_id,
          circuit_id: keys.circuit_id,
          recipe_id: keys.recipe_id
        };
      }
      return keys;
    }
    return { manual_id: keys, circuit_id: idA, id: idB, extra: extra };
  }

  function keyLegacyManualId(obj) {
    return obj.manual_id || '';
  }

  function loadProcedureSession(storage, keys, circuitId, procedureId) {
    var ids = normalizeSessionKeyArgs(keys, circuitId, procedureId);
    var manualId = ids.manual_id;
    var circuit = ids.circuit_id;
    var proc = ids.procedure_id !== undefined ? ids.procedure_id : ids.id;
    if (!proc && ids.extra !== undefined) proc = ids.extra;
    var key = procedureStorageKey(manualId, circuit, proc);
    var raw = storageGet(storage, key);
    if (!raw) return null;
    var record = sessionFromJson(raw);
    if (!record || record.kind !== 'procedure') return null;
    if (manualId && record.manual_id !== String(manualId)) return null;
    if (circuit && record.circuit_id !== String(circuit)) return null;
    if (proc && record.procedure_id !== String(proc)) return null;
    return record;
  }

  function hasProcedureSession(storage, keys, circuitId, procedureId) {
    return !!loadProcedureSession(storage, keys, circuitId, procedureId);
  }

  function clearProcedureSession(storage, keys, circuitId, procedureId) {
    var ids = normalizeSessionKeyArgs(keys, circuitId, procedureId);
    var manualId = ids.manual_id;
    var circuit = ids.circuit_id;
    var proc = ids.procedure_id !== undefined ? ids.procedure_id : ids.id;
    if (!proc && ids.extra !== undefined) proc = ids.extra;
    return storageRemove(storage, procedureStorageKey(manualId, circuit, proc));
  }

  function saveRecipeSession(storage, session) {
    var record = parseMaybeJsonRecord(session);
    if (!record || record.kind !== 'recipe') return false;
    var key = recipeStorageKey(record.manual_id, record.circuit_id, record.recipe_id);
    return storageSet(storage, key, sessionToJson(record, false));
  }

  function loadRecipeSession(storage, keys, circuitId, recipeId) {
    var ids = normalizeSessionKeyArgs(keys, circuitId, recipeId);
    var manualId = ids.manual_id;
    var circuit = ids.circuit_id;
    var recipe = ids.recipe_id !== undefined ? ids.recipe_id : ids.id;
    if (!recipe && ids.extra !== undefined) recipe = ids.extra;
    var key = recipeStorageKey(manualId, circuit, recipe);
    var raw = storageGet(storage, key);
    if (!raw) return null;
    var record = sessionFromJson(raw);
    if (!record || record.kind !== 'recipe') return null;
    if (manualId && record.manual_id !== String(manualId)) return null;
    if (circuit && record.circuit_id !== String(circuit)) return null;
    if (recipe && record.recipe_id !== String(recipe)) return null;
    return record;
  }

  function hasRecipeSession(storage, keys, circuitId, recipeId) {
    return !!loadRecipeSession(storage, keys, circuitId, recipeId);
  }

  function clearRecipeSession(storage, keys, circuitId, recipeId) {
    var ids = normalizeSessionKeyArgs(keys, circuitId, recipeId);
    var manualId = ids.manual_id;
    var circuit = ids.circuit_id;
    var recipe = ids.recipe_id !== undefined ? ids.recipe_id : ids.id;
    if (!recipe && ids.extra !== undefined) recipe = ids.extra;
    return storageRemove(storage, recipeStorageKey(manualId, circuit, recipe));
  }

  // Convenience wrapper exposing save/load/clear/has for both record kinds.
  function createPersistence(storage) {
    return {
      saveProcedure: function (session) { return saveProcedureSession(storage, session); },
      loadProcedure: function (keys) { return loadProcedureSession(storage, keys); },
      hasProcedure: function (keys) { return hasProcedureSession(storage, keys); },
      clearProcedure: function (keys) { return clearProcedureSession(storage, keys); },
      saveRecipe: function (session) { return saveRecipeSession(storage, session); },
      loadRecipe: function (keys) { return loadRecipeSession(storage, keys); },
      hasRecipe: function (keys) { return hasRecipeSession(storage, keys); },
      clearRecipe: function (keys) { return clearRecipeSession(storage, keys); }
    };
  }

  // ---------------------------------------------------------------------------
  // Minimal in-memory storage useful for tests and fallback environments
  // ---------------------------------------------------------------------------

  function createMemoryStorage() {
    var data = Object.create(null);
    return {
      getItem: function (key) {
        return Object.prototype.hasOwnProperty.call(data, String(key)) ? data[String(key)] : null;
      },
      setItem: function (key, value) {
        data[String(key)] = String(value);
      },
      removeItem: function (key) {
        delete data[String(key)];
      },
      clear: function () {
        data = Object.create(null);
      },
      key: function (i) {
        var keys = Object.keys(data);
        return i >= 0 && i < keys.length ? keys[i] : null;
      },
      get length() {
        return Object.keys(data).length;
      }
    };
  }

  return {
    VERSION: '1.0.0',
    WALKTHROUGH_SCHEMA: WALKTHROUGH_SCHEMA,
    SESSION_SCHEMA: SESSION_SCHEMA,
    SESSION_VERSION: SESSION_VERSION,
    STORAGE_PREFIX: STORAGE_PREFIX,
    SUPPORTED_UNITS: SUPPORTED_UNITS.slice(),
    UNIT_INFO: UNIT_INFO,
    SAFETY_LABELS: SAFETY_LABELS,
    normalizeUnit: normalizeUnit,
    unitFamily: unitFamily,
    convertUnit: convertUnit,
    parseMeasurement: parseMeasurement,
    checkRange: checkRange,
    checkMeasurement: checkMeasurement,
    validateWalkthrough: validateWalkthrough,
    createProcedureRunner: createProcedureRunner,
    createRecipeChecklist: createRecipeChecklist,
    validateSession: validateSession,
    sessionToJson: sessionToJson,
    sessionFromJson: sessionFromJson,
    sessionToMarkdown: sessionToMarkdown,
    procedureStorageKey: procedureStorageKey,
    recipeStorageKey: recipeStorageKey,
    saveProcedureSession: saveProcedureSession,
    loadProcedureSession: loadProcedureSession,
    clearProcedureSession: clearProcedureSession,
    hasProcedureSession: hasProcedureSession,
    saveRecipeSession: saveRecipeSession,
    loadRecipeSession: loadRecipeSession,
    clearRecipeSession: clearRecipeSession,
    hasRecipeSession: hasRecipeSession,
    createPersistence: createPersistence,
    createMemoryStorage: createMemoryStorage
  };
});
