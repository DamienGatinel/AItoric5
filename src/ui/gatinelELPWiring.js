// src/ui/gatinelELPWiring.js
// ============================================================================
//   Gatinel ELP → Toric Optimizer bridge (Round 38 sync)
// ============================================================================
// Idempotent dynamic bridge.  It registers window.gatinelELP.predict() as the
// toricSynth custom ELP predictor and keeps manual #toricELPOverride as a live
// bypass.  toricOptimizerTab._applyELPMode() decides whether this custom
// predictor or the legacy ACD+0.7 mm default is active for a run.

(function () {
  'use strict';

  function onReady(fn) {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn);
    } else { fn(); }
  }

  function _readUiNum(id) {
    var el = document.getElementById(id);
    if (!el) return NaN;
    var v = parseFloat(el.value);
    return Number.isFinite(v) ? v : NaN;
  }

  function _readOverrideMm() {
    var v = _readUiNum('toricELPOverride');
    return (Number.isFinite(v) && v >= 2 && v <= 8) ? v : NaN;
  }

  // Same-eye audit (n=20,870): the frozen Gatinel vergence equation consumes
  // BASIC E_mm directly.  E_mm_model is therefore authoritative and becomes
  // the application wavefront/effective-vergence plane.  A legacy caller may
  // still provide E_mm_physical=E_mm+0.889; that shifted value must not win.
  function toOpticalELPResult(result, bio, anatomicOpts) {
    if (!result || typeof result !== 'object') return result;
    var out = {};
    Object.keys(result).forEach(function (k) { out[k] = result[k]; });
    var modelMm = Number(result.E_mm);
    var opticalMm = Number.isFinite(modelMm)
      ? modelMm : Number(result.E_mm_effective);
    if (!Number.isFinite(opticalMm)) opticalMm = Number(result.E_mm_physical);
    out.E_mm_model = Number.isFinite(modelMm) ? modelMm : NaN;
    out.E_mm_optical = Number.isFinite(opticalMm) ? opticalMm : NaN;
    out.E_mm_effective = out.E_mm_optical;
    out.E_mm_physical = out.E_mm_optical;
    out.E_mm = out.E_mm_optical;
    out.ELP_convention = result.source === 'manual_ui'
      ? 'user_supplied_optical_principal_plane_from_anterior_corneal_vertex'
      : 'gatinel_effective_vergence_plane_from_anterior_corneal_vertex';
    out.ELP_is_optical = true;
    out.ELP_is_literal_thick_lens_principal_plane = result.source === 'manual_ui';
    // The wavefront remains at E_mm_optical.  Anatomy is a parallel estimate
    // with its own provenance and uncertainty; no IOL power is required.
    if ((!out.anatomic_iol || !out.anatomic_iol.ok)
        && typeof window !== 'undefined' && window.gatinelELP
        && typeof window.gatinelELP.estimateAnatomicIOLPosition === 'function') {
      var anatomyInput = {
        E_mm_optical: out.E_mm_optical,
        E_mm_model: out.E_mm_model,
        sigma_E_mm: out.sigma_E_mm,
        CCT_um: bio && bio.CCT_um,
        CCT_mm: bio && bio.CCT_mm
      };
      out.anatomic_iol = window.gatinelELP.estimateAnatomicIOLPosition(
        anatomyInput, anatomicOpts || { mappingMode: 'auto' }
      );
    }
    if (out.anatomic_iol && out.anatomic_iol.ok) {
      out.TILP_mm = out.anatomic_iol.TILP_mm;
      out.sigma_TILP_mm = out.anatomic_iol.sigma_TILP_mm;
      out.anterior_IOL_surface_mm =
        out.anatomic_iol.anterior_IOL_surface_from_vertex_mm;
      out.posterior_IOL_surface_mm =
        out.anatomic_iol.posterior_IOL_surface_from_vertex_mm;
    }
    return out;
  }

  function predictOpticalELP(bio, opts) {
    if (typeof window === 'undefined' || !window.gatinelELP
        || typeof window.gatinelELP.predict !== 'function') return null;
    return toOpticalELPResult(
      window.gatinelELP.predict(bio || {}, opts || { model: 'auto' }),
      bio || {},
      { mappingMode: 'gatinel_model_convention' }
    );
  }

  function wireGatinelELPPredictor(opts) {
    opts = opts || {};
    if (typeof window === 'undefined') return false;
    if (!window.gatinelELP || !window.toricSynth || typeof window.toricSynth.setELPPredictor !== 'function') {
      if (!opts.silent && typeof console !== 'undefined' && console.warn) {
        console.warn('[gatinelELPWiring] gatinelELP or toricSynth.setELPPredictor unavailable.');
      }
      return false;
    }

    window.toricSynth.setELPPredictor(function gatinelELPBridge(bio) {
      bio = bio || {};

      var override = _readOverrideMm();
      if (Number.isFinite(override)) {
        return toOpticalELPResult({
          E_mm:       override,
          E_mm_physical: override,
          sigma_E_mm: 0.25,
          model_id:   'manual_override_ui_toricELPOverride',
          confidence: 'user_input',
          source:     'manual_ui'
        }, bio, { mappingMode: 'generic_principal_plane' });
      }

      var Kmean = (Number.isFinite(+bio.K_flat_D) && Number.isFinite(+bio.K_steep_D))
        ? (+bio.K_flat_D + +bio.K_steep_D) / 2
        : (Number.isFinite(+bio.K_mean_D) ? +bio.K_mean_D : NaN);
      var Piol = (bio._iolInfo && Number.isFinite(+bio._iolInfo.P_iol_D)) ? +bio._iolInfo.P_iol_D
               : (Number.isFinite(+bio.P_iol_D) ? +bio.P_iol_D : NaN);
      var gatinelBio = {
        AL_mm:    Number.isFinite(+bio.AL_mm)    ? +bio.AL_mm    : _readUiNum('toricAL'),
        K_mean_D: Kmean,
        ACD_mm:   Number.isFinite(+bio.ACD_mm)   ? +bio.ACD_mm   : _readUiNum('toricACD'),
        LT_mm:    Number.isFinite(+bio.LT_mm)    ? +bio.LT_mm    : _readUiNum('toricLT'),
        WTW_mm:   Number.isFinite(+bio.WTW_mm)   ? +bio.WTW_mm   : _readUiNum('toricWTW'),
        CCT_um:   Number.isFinite(+bio.CCT_um)   ? +bio.CCT_um   : _readUiNum('toricCCT'),
        A_const:  Number.isFinite(+bio.A_const)  ? +bio.A_const  : _readUiNum('toricAconst'),
        P_iol_D:  Piol
      };

      try {
        return predictOpticalELP(gatinelBio, { model: 'auto' });
      } catch (e) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[gatinelELPWiring] predict failed:', e && e.message);
        }
        return null;
      }
    });

    if (!opts.silent && typeof console !== 'undefined' && console.info) {
      console.info('[gatinelELPWiring] Gatinel ELP predictor registered dynamically.');
    }
    return true;
  }

  function startWiringRetries() {
    if (wireGatinelELPPredictor({ silent: true })) return;
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (wireGatinelELPPredictor({ silent: true }) || tries > 100) clearInterval(iv);
    }, 200);
    if (typeof window !== 'undefined') {
      window.addEventListener('load', function () { wireGatinelELPPredictor({ silent: true }); }, { once: true });
    }
  }

  onReady(startWiringRetries);

  if (typeof window !== 'undefined') {
    window.wireGatinelELPPredictor = wireGatinelELPPredictor;
    window.toOpticalELPResult = toOpticalELPResult;
    window.predictOpticalELP = predictOpticalELP;
  }
})();
