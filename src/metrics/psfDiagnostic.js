// src/metrics/psfDiagnostic.js
//
// Extrait de src/app-monolith.js sans modification de code.
// 2 fonctions, refs APP=0, DOM=0.
//
// Liste : analyzePsfSecondaryStructure, analyzeConvolutionKernelSecondaryStructure

// ============================================================
//  PSF SECONDARY-STRUCTURE DIAGNOSTIC
// ------------------------------------------------------------
//  Inspects the PSF itself to tell whether visible "ghost replicas"
//  in a night-driving preview correspond to genuine secondary peaks
//  of the optical PSF, or whether they are just an artifact of the
//  halo-enhanced tone mapping amplifying very low intensities.
//
//  Returns, for the PSF (m × m):
//    maxOutsideRatio      = secondary max / central peak
//    outsideEnergyFraction = positive energy outside the central core
//    coreEnergyFraction    = positive energy inside the central core
//    strongestRadiusPx     = distance (in PSF pixels) of the strongest
//                            secondary peak
//
//  Interpretation (rough clinical thresholds, to be tuned):
//    < 0.001          → replicas are almost certainly tone-mapping
//    0.001 .. 0.01    → faint satellites, amplified by display
//    > 0.01           → real secondary structure, audit optics
//    > 0.03  @ 2 mm   → suspicious on a monofocal, inspect PSF in log
// ============================================================
function analyzePsfSecondaryStructure(psf, m, opts) {
  opts = opts || {};
  if (!psf || !m) return null;

  // Locate the central peak (brightest finite sample).
  var peak = -Infinity;
  var peakIdx = -1;
  for (var i = 0; i < psf.length; i++) {
    var vv = psf[i];
    if (Number.isFinite(vv) && vv > peak) {
      peak = vv;
      peakIdx = i;
    }
  }
  if (!(peak > 0) || peakIdx < 0) return null;

  var cx = peakIdx % m;
  var cy = Math.floor(peakIdx / m);

  var coreRadiusPx   = Number.isFinite(opts.coreRadiusPx)   ? opts.coreRadiusPx   : 8;
  var thresholdRatio = Number.isFinite(opts.thresholdRatio) ? opts.thresholdRatio : 0.003;

  var totalPos       = 0;
  var coreEnergy     = 0;
  var outsideEnergy  = 0;
  var maxOutside     = 0;
  var maxOutsideX    = NaN;
  var maxOutsideY    = NaN;

  for (var y = 0; y < m; y++) {
    for (var x = 0; x < m; x++) {
      var idx = y * m + x;
      var v = psf[idx];
      if (!Number.isFinite(v) || v <= 0) continue;

      totalPos += v;

      var dx = x - cx;
      var dy = y - cy;
      var r  = Math.sqrt(dx * dx + dy * dy);

      if (r <= coreRadiusPx) {
        coreEnergy += v;
      } else {
        outsideEnergy += v;
        if (v > maxOutside) {
          maxOutside  = v;
          maxOutsideX = x;
          maxOutsideY = y;
        }
      }
    }
  }

  var maxOutsideRatio       = maxOutside / peak;
  var outsideEnergyFraction = totalPos > 0 ? outsideEnergy / totalPos : NaN;
  var coreEnergyFraction    = totalPos > 0 ? coreEnergy / totalPos : NaN;

  var dxp = Number.isFinite(maxOutsideX) ? (maxOutsideX - cx) : NaN;
  var dyp = Number.isFinite(maxOutsideY) ? (maxOutsideY - cy) : NaN;

  return {
    peak:                 peak,
    peakX:                cx,
    peakY:                cy,
    maxOutside:           maxOutside,
    maxOutsideRatio:      maxOutsideRatio,
    outsideEnergyFraction: outsideEnergyFraction,
    coreEnergyFraction:   coreEnergyFraction,
    strongestDxPx:        dxp,
    strongestDyPx:        dyp,
    strongestRadiusPx:    (Number.isFinite(dxp) && Number.isFinite(dyp))
                            ? Math.sqrt(dxp * dxp + dyp * dyp)
                            : NaN,
    thresholdRatio:       thresholdRatio,
    coreRadiusPx:         coreRadiusPx
  };
}

/**
 * Secondary-structure diagnostic applied to the EXACT kernel that
 * convolvePreviewStimulus() feeds to the FFT convolution. This is the
 * only source that can explain visible "ghost replicas" in the preview,
 * because the full PSF may carry energy that the crop / renormalisation
 * step has removed or altered.
 *
 * Also converts PSF-pixel offsets to arcmin so the output can be
 * compared with clinically meaningful angular quantities (e.g. halo
 * radii in arcmin).
 */
function analyzeConvolutionKernelSecondaryStructure(psf, m, halfSize, dxRetMm, fEyeMm) {
  if (!psf || !m) return null;

  var k = cropPsfKernelForConvolution(psf, m, halfSize || 96);
  var sec = analyzePsfSecondaryStructure(k.data, k.size, {
    coreRadiusPx: 8,
    thresholdRatio: 0.003
  });
  if (!sec) return null;

  sec.kernelSize = k.size;
  sec.kernelCropEnergy = Number.isFinite(k.energyBeforeNorm) ? k.energyBeforeNorm : NaN;
  sec.signedKernel = !!k.signedKernel;

  function pxToArcmin(px) {
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(dxRetMm) || dxRetMm <= 0 ||
      !Number.isFinite(fEyeMm) || fEyeMm <= 0
    ) return NaN;
    // atan2 over the signed displacement mm keeps the sign of the offset.
    return Math.atan2(px * dxRetMm, fEyeMm) * 180 / Math.PI * 60;
  }

  sec.strongestDxArcmin     = pxToArcmin(sec.strongestDxPx);
  sec.strongestDyArcmin     = pxToArcmin(sec.strongestDyPx);
  sec.strongestRadiusArcmin = pxToArcmin(sec.strongestRadiusPx);

  return sec;
}

