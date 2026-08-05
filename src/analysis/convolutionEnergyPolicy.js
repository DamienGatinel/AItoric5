'use strict';
// ============================================================================
//  convolutionEnergyPolicy.js — P1-10 (R292): say which PSF was used, and what
//  the crop threw away.
//
//  The situation this closes. The protected kernel `fftConvolve.js` crops the
//  PSF to a finite patch and, for a physical (unsigned) PSF, RENORMALISES it to
//  unit energy so the crop-induced halo loss does not darken the convolved
//  image. That is a legitimate choice for a *visual* rendering, and a wrong one
//  for a *photometric* statement — and nothing in the output said which had
//  been made, nor how much energy the crop had discarded.
//
//  Two explicit modes, never a default that hides the question:
//
//    'physical_energy'    the cropped kernel is used AS IS. The convolved image
//                         loses exactly the energy the crop discarded — which
//                         is physically what a finite detector does. Halo
//                         statements are meaningful.
//    'visual_normalized'  the cropped kernel is renormalised to unit energy, as
//                         the protected kernel already does. Contrast is
//                         preserved, absolute irradiance is not.
//
//  In BOTH modes the retained/discarded energy is measured and reported.
//
//  The protected kernel is CONSUMED, never modified: this module calls
//  cropPsfKernelForDisplay / cropPsfKernelForConvolution and adds the
//  bookkeeping around them.
//
//  Signed kernels (visual/neural PSFs with negative lobes) are refused for
//  'physical_energy': an algebraic sum is not an energy.
// ============================================================================
(function () {

  var CONTRACT = 'R292_convolution_energy_policy_v1';
  var MODES = ['physical_energy', 'visual_normalized'];

  function _f(v) { return Number.isFinite(+v) ? +v : NaN; }

  function _fn(name) {
    if (typeof globalThis !== 'undefined' && typeof globalThis[name] === 'function') return globalThis[name];
    if (typeof window !== 'undefined' && typeof window[name] === 'function') return window[name];
    return null;
  }

  // ---- identity of the PSF actually used ----------------------------------
  // The metrics path and the convolution path must demonstrably consume the
  // SAME PSF. A content digest is the only way to prove it after the fact.
  function psfDigest(psf) {
    if (!psf || !psf.length) return null;
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    var buf = new ArrayBuffer(8), f64 = new Float64Array(buf), u32 = new Uint32Array(buf);
    function mix(x) {
      h1 ^= x; h1 = (h1 * 0x01000193) >>> 0;
      h2 = (h2 + x) >>> 0; h2 = (h2 * 0x85ebca6b) >>> 0; h2 ^= h2 >>> 13;
    }
    for (var i = 0; i < psf.length; i++) {
      f64[0] = Number.isFinite(psf[i]) ? psf[i] : -0;
      mix(u32[0]); mix(u32[1]);
    }
    function hex(h) { return ('00000000' + (h >>> 0).toString(16)).slice(-8); }
    return hex(h1) + hex(h2) + hex(psf.length);
  }

  function totalEnergy(a) {
    var s = 0;
    for (var i = 0; i < a.length; i++) if (Number.isFinite(a[i])) s += a[i];
    return s;
  }
  function hasNegative(a) {
    for (var i = 0; i < a.length; i++) if (a[i] < -1e-14) return true;
    return false;
  }

  // ---- the one entry point both consumers must use ------------------------
  // psf : full m×m PSF from the production kernels.
  // opts: { mode, halfSize, requireMode }
  function prepareConvolutionKernel(psf, m, opts) {
    opts = opts || {};
    if (!psf || !psf.length) return { ok: false, reason: 'missing_psf' };
    if (!Number.isInteger(m) || m < 2 || psf.length !== m * m)
      return { ok: false, reason: 'psf_length_does_not_match_m' };

    var mode = opts.mode;
    if (mode == null) {
      // No silent default: a caller that has not decided must say so.
      return { ok: false, reason: 'convolution_energy_mode_required',
               modes: MODES.slice(),
               hint: "Choose 'physical_energy' (absolute irradiance, crop loss kept) "
                   + "or 'visual_normalized' (contrast preserved, energy renormalised). "
                   + 'The choice changes what the convolved image means.' };
    }
    if (MODES.indexOf(mode) < 0)
      return { ok: false, reason: 'unknown_convolution_energy_mode:' + mode, modes: MODES.slice() };

    var cropDisplay = _fn('cropPsfKernelForDisplay');
    if (!cropDisplay) return { ok: false, reason: 'protected_crop_kernel_unavailable' };
    var halfSize = Number.isFinite(_f(opts.halfSize)) ? _f(opts.halfSize) : 96;

    var fullEnergy = totalEnergy(psf);
    var k = cropDisplay(psf, m, halfSize);
    if (!k || !k.data) return { ok: false, reason: 'crop_failed' };

    var cropEnergy = totalEnergy(k.data);
    var signed = hasNegative(k.data);

    if (mode === 'physical_energy' && signed)
      return { ok: false, reason: 'signed_kernel_has_no_physical_energy',
               hint: 'A kernel with negative lobes is a visual/neural PSF; its algebraic '
                   + "sum is not an energy. Use 'visual_normalized' for it." };

    var data, appliedNormalisation = false, normalisationDivisor = null;
    if (mode === 'visual_normalized' && !signed && Math.abs(cropEnergy) > 1e-12) {
      data = new Float64Array(k.data.length);
      for (var i = 0; i < k.data.length; i++) data[i] = k.data[i] / cropEnergy;
      appliedNormalisation = true;
      normalisationDivisor = cropEnergy;
    } else {
      data = k.data;
    }

    var retained = (Number.isFinite(fullEnergy) && Math.abs(fullEnergy) > 1e-15)
      ? cropEnergy / fullEnergy : NaN;

    return {
      ok: true,
      contract: CONTRACT,
      mode: mode,
      kernel: { data: data, w: k.w, h: k.h, halfSize: halfSize },
      signedKernel: signed,
      energy: {
        fullPSF: fullEnergy,
        afterCrop: cropEnergy,
        retainedFraction: retained,
        discardedFraction: Number.isFinite(retained) ? 1 - retained : NaN,
        discardedAbsolute: Number.isFinite(fullEnergy) ? fullEnergy - cropEnergy : NaN,
        afterPolicy: totalEnergy(data),
        normalisationApplied: appliedNormalisation,
        normalisationDivisor: normalisationDivisor
      },
      psfDigest: psfDigest(psf),
      kernelDigest: psfDigest(data),
      note: mode === 'physical_energy'
        ? 'Absolute irradiance is preserved; the image loses exactly the energy the crop discarded.'
        : 'Contrast is preserved; absolute irradiance is NOT — the crop loss was renormalised away.'
    };
  }

  // ---- identity assertion between the two consumers -----------------------
  // Call with the digest the metrics path used and the digest the convolution
  // path used. Different digests mean the two are describing different optics.
  function assertSamePSF(metricsDigest, convolutionDigest, opts) {
    opts = opts || {};
    var same = !!metricsDigest && metricsDigest === convolutionDigest;
    var r = {
      ok: same, contract: CONTRACT,
      metricsPSFDigest: metricsDigest || null,
      convolutionPSFDigest: convolutionDigest || null,
      context: opts.context || null
    };
    if (!same) {
      r.reason = !metricsDigest || !convolutionDigest
        ? 'missing_psf_digest' : 'metrics_and_convolution_used_different_psf';
      r.message = 'The PSF used for the optical metrics and the PSF used for the '
        + 'convolution are not the same. Any statement relating the two is invalid.';
      if (opts.throwOnMismatch === true) throw new Error('[' + CONTRACT + '] ' + r.message);
    }
    return r;
  }

  var API = {
    CONTRACT: CONTRACT,
    MODES: MODES,
    psfDigest: psfDigest,
    totalEnergy: totalEnergy,
    prepareConvolutionKernel: prepareConvolutionKernel,
    assertSamePSF: assertSamePSF
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciConvolutionEnergyPolicy = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciConvolutionEnergyPolicy = API;
})();
