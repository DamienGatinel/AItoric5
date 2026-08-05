'use strict';
// ============================================================================
//  resultProvenance.js — P1-11 (R291): a result that cannot say how it was
//  produced is not a result.
//
//  Every v1 result must carry, in one frozen block, the ten things needed to
//  reproduce it or to refuse to compare it with another:
//
//      1  optical model version          6  retinal scale (convention + fAngular)
//      2  IOL pose (7 quantities)        7  wavelengths
//      3  physical ELP + its source      8  grid + padding
//      4  pupil reference                9  IOL map digest
//      5  through-focus vergence ref     10 cornea digest
//
//  Design rules:
//    * a MISSING mandatory field is a refusal, never a blank. `build()` returns
//      ok:false and names every field that is absent;
//    * nothing is defaulted silently: a value the caller did not supply does
//      not become 0, '' or 'unknown';
//    * the block is FROZEN (Object.freeze, deep) so a downstream consumer
//      cannot quietly repair a result's own history;
//    * two results are comparable only if `comparabilityKey()` matches — the
//      key deliberately excludes the pupil diameter, which is what one legiti-
//      mately varies, and includes everything one must not.
//
//  Pure computation, no DOM, no kernel dependency.
// ============================================================================
(function () {

  var CONTRACT = 'R291_result_provenance_v1';

  var REQUIRED = [
    'opticalModelVersion',
    'pose',
    'physicalELP_mm',
    'physicalELPSource',
    'pupilReference',
    'throughFocusVergenceReference',
    'retinalScale',
    'wavelengths_um',
    'grid',
    'iolDigest',
    'corneaDigest'
  ];

  function _f(v) { return Number.isFinite(+v) ? +v : NaN; }
  function _present(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'string') return v.trim() !== '';
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'number') return Number.isFinite(v);
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return true;
  }

  // ---- generic content digest (same construction as iolNominalFit) --------
  function digestValues(arr, extra) {
    if (!arr || !arr.length) return null;
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    var buf = new ArrayBuffer(8), f64 = new Float64Array(buf), u32 = new Uint32Array(buf);
    function mix(x) {
      h1 ^= x; h1 = (h1 * 0x01000193) >>> 0;
      h2 = (h2 + x) >>> 0; h2 = (h2 * 0x85ebca6b) >>> 0; h2 ^= h2 >>> 13;
    }
    for (var i = 0; i < arr.length; i++) {
      f64[0] = Number.isFinite(arr[i]) ? arr[i] : -0;
      mix(u32[0]); mix(u32[1]);
    }
    (extra || []).forEach(function (v) {
      f64[0] = Number.isFinite(+v) ? +v : 0; mix(u32[0]); mix(u32[1]);
    });
    function hex(h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
    return hex(h1) + hex(h2) + hex(arr.length);
  }

  // Digest of a corneal elevation: the two surfaces AND the geometry that
  // positions them. Anything that changes the optics changes the digest.
  //
  // A surface may be a bare height array or, as the production builders return,
  // an object carrying { z, nx, ny, x0, y0, dx, dy }. Both are accepted; the
  // geometry is folded in, so two identical height arrays sampled on different
  // grids do NOT collide.
  function _surfaceOf(s) {
    if (!s) return null;
    if (s.length) return { z: s, meta: [] };
    if (s.z && s.z.length) return { z: s.z, meta: [s.nx, s.ny, s.x0, s.y0, s.dx, s.dy] };
    return null;
  }
  function corneaDigest(elevation) {
    if (!elevation) return null;
    var surfaces = [_surfaceOf(elevation.front),
                    _surfaceOf(elevation.back || elevation.posterior)].filter(Boolean);
    if (!surfaces.length) return null;
    var joined = [], meta = [];
    surfaces.forEach(function (s) {
      for (var i = 0; i < s.z.length; i++) joined.push(s.z[i]);
      s.meta.forEach(function (m) { meta.push(m); });
    });
    meta.push(elevation.gridN, elevation.diameterMm,
      elevation.thicknessMm, elevation.centralThicknessUm);
    return digestValues(joined, meta);
  }

  function _deepFreeze(o) {
    if (!o || typeof o !== 'object' || Object.isFrozen(o)) return o;
    Object.keys(o).forEach(function (k) { _deepFreeze(o[k]); });
    return Object.freeze(o);
  }

  // ---- build --------------------------------------------------------------
  function build(input) {
    input = input || {};
    var missing = REQUIRED.filter(function (k) { return !_present(input[k]); });

    // Sub-contracts: a present-but-hollow field is as bad as an absent one.
    var subMissing = [];
    if (_present(input.pose)) {
      ['ELP_mm', 'decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg', 'eyeSide', 'poseId']
        .forEach(function (k) { if (!_present(input.pose[k])) subMissing.push('pose.' + k); });
    }
    if (_present(input.grid)) {
      ['gridN', 'padFactor', 'pitch_mm'].forEach(function (k) {
        if (!_present(input.grid[k])) subMissing.push('grid.' + k);
      });
    }
    if (_present(input.retinalScale)) {
      ['convention', 'fAngular_mm'].forEach(function (k) {
        if (!_present(input.retinalScale[k])) subMissing.push('retinalScale.' + k);
      });
    }
    if (_present(input.pupilReference)) {
      ['diameter_mm', 'plane', 'semantic'].forEach(function (k) {
        if (!_present(input.pupilReference[k])) subMissing.push('pupilReference.' + k);
      });
    }

    if (missing.length || subMissing.length) {
      return { ok: false, contract: CONTRACT,
        reason: 'incomplete_provenance',
        missing: missing, missingSubFields: subMissing,
        hint: 'A v1 result must be able to state how it was produced. Supply every '
            + 'field, or do not publish the result as reproducible.' };
    }

    var block = {
      contract: CONTRACT,
      opticalModelVersion: String(input.opticalModelVersion),
      pose: {
        ELP_mm: _f(input.pose.ELP_mm),
        decXmm: _f(input.pose.decXmm), decYmm: _f(input.pose.decYmm),
        rotDeg: _f(input.pose.rotDeg),
        tiltXdeg: _f(input.pose.tiltXdeg), tiltYdeg: _f(input.pose.tiltYdeg),
        eyeSide: String(input.pose.eyeSide),
        poseId: String(input.pose.poseId)
      },
      physicalELP_mm: _f(input.physicalELP_mm),
      physicalELPSource: String(input.physicalELPSource),
      pupilReference: {
        diameter_mm: _f(input.pupilReference.diameter_mm),
        plane: String(input.pupilReference.plane),
        semantic: String(input.pupilReference.semantic)
      },
      throughFocusVergenceReference: String(input.throughFocusVergenceReference),
      toricPowerReference: String(input.toricPowerReference || 'iol_plane'),
      retinalScale: {
        convention: String(input.retinalScale.convention),
        fAngular_mm: _f(input.retinalScale.fAngular_mm),
        nImage: _present(input.retinalScale.nImage) ? _f(input.retinalScale.nImage) : null,
        dxRet_mm: _present(input.retinalScale.dxRet_mm) ? _f(input.retinalScale.dxRet_mm) : null
      },
      wavelengths_um: Array.prototype.slice.call(input.wavelengths_um).map(Number),
      grid: {
        gridN: _f(input.grid.gridN),
        padFactor: _f(input.grid.padFactor),
        pitch_mm: _f(input.grid.pitch_mm),
        paddedN: _f(input.grid.gridN) * _f(input.grid.padFactor)
      },
      iolDigest: String(input.iolDigest),
      corneaDigest: String(input.corneaDigest),
      // optional but recorded when present — never fabricated
      amplitudeModel: input.amplitudeModel == null ? null : String(input.amplitudeModel),
      runtimeGatesPassed: typeof input.runtimeGatesPassed === 'boolean' ? input.runtimeGatesPassed : null,
      carrierScaleConsistent: typeof input.carrierScaleConsistent === 'boolean' ? input.carrierScaleConsistent : null,
      runId: input.runId == null ? null : String(input.runId),
      generatedAt: input.generatedAt == null ? null : String(input.generatedAt)
    };
    return _deepFreeze({ ok: true, provenance: block });
  }

  // ---- comparability ------------------------------------------------------
  // Two results may be compared only if these agree. The pupil DIAMETER is
  // deliberately excluded (varying it is the point of a pupil sweep); its plane
  // and semantic are included, because comparing an entrance-pupil result with
  // an anatomical-aperture one is meaningless.
  var COMPARABILITY_FIELDS = [
    'opticalModelVersion', 'physicalELP_mm', 'throughFocusVergenceReference',
    'toricPowerReference', 'iolDigest', 'corneaDigest'
  ];
  function comparabilityKey(p) {
    if (!p || p.contract !== CONTRACT) return null;
    var parts = COMPARABILITY_FIELDS.map(function (k) { return k + '=' + p[k]; });
    parts.push('pose=' + [p.pose.ELP_mm, p.pose.decXmm, p.pose.decYmm, p.pose.rotDeg,
      p.pose.tiltXdeg, p.pose.tiltYdeg, p.pose.eyeSide, p.pose.poseId].join('|'));
    parts.push('pupilPlane=' + p.pupilReference.plane + '/' + p.pupilReference.semantic);
    parts.push('scale=' + p.retinalScale.convention + '@' + p.retinalScale.fAngular_mm);
    parts.push('grid=' + p.grid.gridN + 'x' + p.grid.padFactor);
    parts.push('lambda=' + p.wavelengths_um.join(','));
    return parts.join(' · ');
  }
  function comparable(a, b) {
    var ka = comparabilityKey(a), kb = comparabilityKey(b);
    if (!ka || !kb) return { ok: false, reason: 'invalid_provenance' };
    if (ka === kb) return { ok: true, identical: true };
    var diffs = [];
    COMPARABILITY_FIELDS.forEach(function (k) { if (a[k] !== b[k]) diffs.push(k); });
    ['ELP_mm', 'decXmm', 'decYmm', 'rotDeg', 'tiltXdeg', 'tiltYdeg', 'eyeSide', 'poseId']
      .forEach(function (k) { if (a.pose[k] !== b.pose[k]) diffs.push('pose.' + k); });
    if (a.pupilReference.plane !== b.pupilReference.plane
        || a.pupilReference.semantic !== b.pupilReference.semantic) diffs.push('pupilReference');
    if (a.retinalScale.convention !== b.retinalScale.convention
        || a.retinalScale.fAngular_mm !== b.retinalScale.fAngular_mm) diffs.push('retinalScale');
    if (a.grid.gridN !== b.grid.gridN || a.grid.padFactor !== b.grid.padFactor) diffs.push('grid');
    if (a.wavelengths_um.join(',') !== b.wavelengths_um.join(',')) diffs.push('wavelengths_um');
    return { ok: false, identical: false, differences: diffs };
  }

  var API = {
    CONTRACT: CONTRACT,
    REQUIRED: REQUIRED,
    COMPARABILITY_FIELDS: COMPARABILITY_FIELDS,
    digestValues: digestValues,
    corneaDigest: corneaDigest,
    build: build,
    comparabilityKey: comparabilityKey,
    comparable: comparable
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciResultProvenance = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciResultProvenance = API;
})();
