'use strict';
// ============================================================================
//  pupilGeometry.js — R273: the THREE pupil quantities, never conflated.
//
//  1. EQUIVALENT ENTRANCE PUPIL AT THE CORNEAL PLANE
//     What the model actually uses (buildPupilGrid). It is the apparent
//     aperture seen from outside, i.e. the virtual image of the iris aperture
//     through the cornea. This is what conventional image-based pupillometers
//     report. Device exports must carry an explicit semantic before conversion.
//
//  2. ANATOMICAL IRIS APERTURE
//     The physical opening of the iris, in the iris plane. Smaller than (1).
//     Paraxial relation, with d measured from the corneal FRONT vertex:
//         mu(d) = 1 - d[m] * K[D] / n_aq
//         D_anatomical = D_entrance * mu(d_iris)
//         D_entrance   = D_anatomical / mu(d_iris)
//     d_iris is the IRIS depth — NOT the ELP. Using the ELP here would answer
//     a different question (the beam at the implant plane, see 3).
//
//  3. RAY-BUNDLE FOOTPRINT AT THE IOL PLANE
//     The real cross-section of the refracted beam where the implant sits.
//     Computed from the true double-surface ray landings when available
//     (authoritative); a paraxial per-meridian estimate is provided as a
//     cross-check only. Reported as equivalent diameter + principal diameters
//     + axis + centre + decentration relative to the IOL.
//
//  SOURCE SEMANTICS ARE MANDATORY. A measured diameter is only demagnified
//  when it is declared an entrance pupil. A value already declared anatomical
//  is never demagnified again (no double correction).
//
//  Pure computation, no DOM, no kernel dependency. Shared verbatim between
//  AIOLsci and AItoric.
// ============================================================================
(function () {

  var N_AQ_DEFAULT = 1.336;

  function _f(v) {
    if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return NaN;
    return Number.isFinite(+v) ? +v : NaN;
  }
  function _axis180(v) {
    var a = _f(v);
    return Number.isFinite(a) ? ((a % 180) + 180) % 180 : null;
  }

  // paraxial pupil magnification factor between the corneal plane and a plane
  // at depth d (mm) behind the corneal front vertex.  mu < 1 (beam converges).
  function magnificationFactor(d_mm, K_D, nAq) {
    var d = _f(d_mm), K = _f(K_D), n = Number.isFinite(+nAq) ? +nAq : N_AQ_DEFAULT;
    if (!Number.isFinite(d) || !Number.isFinite(K) || n <= 0) return NaN;
    return 1 - (d / 1000) * K / n;      // d mm -> m
  }

  // ---- iris plane depth from the corneal FRONT vertex ----------------------
  // Pentacam "Chamber Height" (ACD) is measured from the corneal ENDOTHELIUM
  // to the anterior lens surface. The pupil grid lives at the corneal front
  // vertex, so the iris depth used here is CCT + ACD_endothelium. The pupil
  // margin rests on the anterior lens, which makes that plane a good proxy for
  // the iris aperture plane. Every assumption is reported in `provenance`.
  function resolveIrisDepth(depths) {
    depths = depths || {};
    var override = _f(depths.irisPlaneDepth_mm);
    if (Number.isFinite(override) && override > 0)
      return { ok: true, d_mm: override, source: 'explicit_irisPlaneDepth_mm', assumption: 'caller-provided' };
    var acd = _f(depths.ACD_mm);
    var cct = Number.isFinite(_f(depths.CCT_um)) ? _f(depths.CCT_um) / 1000 : NaN;
    var sem = depths.ACDSemantic || 'unknown';
    if (Number.isFinite(acd) && acd > 0) {
      if (sem === 'epithelium_to_anterior_lens' || sem === 'front_vertex_to_anterior_lens')
        return { ok: true, d_mm: acd, source: 'ACD(' + sem + ')',
                 assumption: 'iris plane approximated by the anterior lens surface' };
      if (sem === 'endothelium_to_anterior_lens') {
        var d = Number.isFinite(cct) ? acd + cct : acd + 0.545;
        return { ok: true, d_mm: d,
                 source: 'ACD(endothelium)+CCT' + (Number.isFinite(cct) ? '' : ' [CCT default 0.545 mm]'),
                 assumption: 'iris plane approximated by the anterior lens surface; depth referred to the corneal front vertex' };
      }
      return { ok: false, reason: 'unknown_ACD_semantic', ACD_mm: acd };
    }
    return { ok: false, reason: 'no_ACD_or_iris_depth' };
  }

  // ---- (2) anatomical iris aperture ---------------------------------------
  function anatomicalFromEntrance(D_entrance_mm, d_iris_mm, K_D, nAq) {
    var mu = magnificationFactor(d_iris_mm, K_D, nAq);
    if (!Number.isFinite(mu) || mu <= 0) return NaN;
    return _f(D_entrance_mm) * mu;
  }
  function entranceFromAnatomical(D_anat_mm, d_iris_mm, K_D, nAq) {
    var mu = magnificationFactor(d_iris_mm, K_D, nAq);
    if (!Number.isFinite(mu) || mu <= 0) return NaN;
    return _f(D_anat_mm) / mu;
  }

  // ---- (3a) beam footprint from the TRUE ray landings ---------------------
  // Second-moment (covariance) ellipse: rotation-invariant and far more robust
  // than max(X)-min(X), which depends on the sampling orientation and on
  // outliers. For a uniformly filled ellipse, variance = semiAxis²/4.
  function footprintFromLandings(Xt, Yt, valid, opts) {
    opts = opts || {};
    if (!Xt || !Yt || Xt.length !== Yt.length) return { ok: false, reason: 'bad_landing_arrays' };
    var n = 0, sx = 0, sy = 0, i;
    for (i = 0; i < Xt.length; i++) {
      if (valid && !valid[i]) continue;
      if (!Number.isFinite(Xt[i]) || !Number.isFinite(Yt[i])) continue;
      sx += Xt[i]; sy += Yt[i]; n++;
    }
    if (n < 24) return { ok: false, reason: 'insufficient_valid_rays' };
    var cx = sx / n, cy = sy / n;
    var Sxx = 0, Syy = 0, Sxy = 0;
    for (i = 0; i < Xt.length; i++) {
      if (valid && !valid[i]) continue;
      if (!Number.isFinite(Xt[i]) || !Number.isFinite(Yt[i])) continue;
      var dx = Xt[i] - cx, dy = Yt[i] - cy;
      Sxx += dx * dx; Syy += dy * dy; Sxy += dx * dy;
    }
    Sxx /= n; Syy /= n; Sxy /= n;
    var tr = Sxx + Syy, det = Sxx * Syy - Sxy * Sxy;
    var disc = Math.max(0, tr * tr / 4 - det);
    var l1 = tr / 2 + Math.sqrt(disc), l2 = tr / 2 - Math.sqrt(disc);
    if (!(l1 > 0) || !(l2 > 0)) return { ok: false, reason: 'degenerate_footprint' };
    var aSemi = 2 * Math.sqrt(l1), bSemi = 2 * Math.sqrt(l2);   // uniform-ellipse D4sigma convention
    var major = 2 * aSemi, minor = 2 * bSemi;
    var ratio = major / minor;
    var axis = 0.5 * Math.atan2(2 * Sxy, Sxx - Syy) * 180 / Math.PI;
    axis = ratio > (Number.isFinite(_f(opts.axisMinEllipticityRatio)) ? _f(opts.axisMinEllipticityRatio) : 1.005)
      ? _axis180(axis) : null;
    var dEqEllipse = 2 * Math.sqrt(aSemi * bSemi);
    return {
      ok: true,
      diameterEq_mm: dEqEllipse,
      major_mm: major, minor_mm: minor, axis_deg: axis,
      axisFrame: opts.axisFrame || 'landing_coordinate_frame',
      ellipticityRatio: ratio,
      centerWorld_mm: { x: cx, y: cy },
      nRays: n,
      diameterDefinition: 'D4sigma_second_moment_uniform_ellipse_equivalent',
      nonEllipticity: null,
      nonEllipticityReason: 'boundary_or_cell_area_not_supplied',
      method: 'second_moment_ellipse_on_true_ray_landings'
    };
  }

  // ---- (3b) paraxial per-meridian cross-check -----------------------------
  // D_i(d) = D_cornea · |1 − d·K_i/n|, smaller in the steeper meridian.
  function footprintParaxial(D_cornea_mm, d_mm, powerAlongAxis_D, powerPerpendicular_D, axisDeg, nAq) {
    var D = _f(D_cornea_mm);
    var m1 = magnificationFactor(d_mm, powerAlongAxis_D, nAq);
    var m2 = magnificationFactor(d_mm, powerPerpendicular_D, nAq);
    if (!Number.isFinite(D) || D <= 0 || !Number.isFinite(m1) || !Number.isFinite(m2)) return { ok: false };
    var d1 = D * Math.abs(m1), d2 = D * Math.abs(m2);
    var major = Math.max(d1, d2), minor = Math.min(d1, d2);
    var a1 = _axis180(axisDeg);
    var majorAxis = a1 == null ? null : (d1 >= d2 ? a1 : _axis180(a1 + 90));
    return {
      ok: true, major_mm: major, minor_mm: minor,
      diameterEq_mm: Math.sqrt(major * minor),
      axis_deg: major / Math.max(minor, 1e-12) > 1.005 ? majorAxis : null,
      axisFrame: 'same_as_input_power_axis',
      powerAlongAxis_D: _f(powerAlongAxis_D),
      powerPerpendicular_D: _f(powerPerpendicular_D),
      method: 'paraxial_per_meridian_cross_check'
    };
  }

  function landingCompatibility(landing, D_cornea_mm, ELP_mm, tolerances) {
    tolerances = tolerances || {};
    if (!landing) return { ok: false, reason: 'no_landing' };
    var pTol = Number.isFinite(_f(tolerances.pupil_mm)) ? _f(tolerances.pupil_mm) : 0.03;
    var eTol = Number.isFinite(_f(tolerances.ELP_mm)) ? _f(tolerances.ELP_mm) : 0.03;
    var p = _f(landing.sourcePupilDiameter_mm);
    if (!Number.isFinite(p)) p = _f(landing.pupilDiameterCorneal_mm);
    if (Number.isFinite(p) && Number.isFinite(_f(D_cornea_mm)) && Math.abs(p - _f(D_cornea_mm)) > pTol)
      return { ok: false, reason: 'landing_pupil_mismatch', landingPupil_mm: p, requestedPupil_mm: _f(D_cornea_mm) };
    var e = _f(landing.planeDepth_mm);
    if (!Number.isFinite(e)) e = _f(landing.ELP_mm);
    if (Number.isFinite(e) && Number.isFinite(_f(ELP_mm)) && Math.abs(e - _f(ELP_mm)) > eTol)
      return { ok: false, reason: 'landing_ELP_mismatch', landingELP_mm: e, requestedELP_mm: _f(ELP_mm) };
    return { ok: true };
  }

  // ---- main entry ----------------------------------------------------------
  // input   : { diameter_mm, source, semantic:'entrance_pupil'|'anatomical_iris'|'unknown', illumination }
  // cornea  : { K_mean_D, K1_D, K2_D, axis_deg }
  // depths  : { ACD_mm, ACDSemantic, CCT_um, irisPlaneDepth_mm, ELP_mm }
  // landing : { Xt, Yt, valid }  (true ray bundle at the IOL plane, optional)
  // iol     : { centerWorld_mm:{x,y} } (optional, for decentration)
  function computePupilGeometry(args) {
    args = args || {};
    var input = args.input || {}, cornea = args.cornea || {}, depths = args.depths || {};
    var nAq = Number.isFinite(_f(args.nAq)) ? _f(args.nAq) : N_AQ_DEFAULT;
    var K = _f(cornea.K_mean_D);
    if (!Number.isFinite(K) && Number.isFinite(_f(cornea.K1_D)) && Number.isFinite(_f(cornea.K2_D)))
      K = 0.5 * (_f(cornea.K1_D) + _f(cornea.K2_D));

    var semantic = input.semantic || 'unknown';
    var Din = _f(input.diameter_mm);
    var iris = resolveIrisDepth(depths);
    var out = {
      contract: 'R273_pupil_geometry_v1',
      input: {
        diameter_mm: Number.isFinite(Din) ? Din : null,
        source: input.source || null,
        semantic: semantic,
        illumination: input.illumination || null
      },
      cornealEquivalent: null,
      anatomicalIris: null,
      iolPlaneBeam: null,
      warnings: []
    };
    if (!Number.isFinite(Din) || Din <= 0) {
      out.warnings.push('no_valid_input_diameter');
      return out;
    }
    if (!Number.isFinite(K)) out.warnings.push('no_corneal_power_K: anatomical estimate unavailable');

    // ---- (1) corneal-plane equivalent entrance pupil (what the model uses)
    if (semantic === 'anatomical_iris') {
      // measured value is already anatomical -> magnify ONCE to get the
      // corneal-plane equivalent that buildPupilGrid must consume.
      var Dent = (iris.ok && Number.isFinite(K))
        ? entranceFromAnatomical(Din, iris.d_mm, K, nAq) : NaN;
      out.cornealEquivalent = {
        diameterEq_mm: Number.isFinite(Dent) ? Dent : null,
        method: Number.isFinite(Dent) ? 'magnified_from_anatomical' : 'unavailable',
        note: 'measured value declared anatomical: magnified once, never demagnified'
      };
      out.anatomicalIris = {
        diameterEq_mm: Din, planeDepth_mm: iris.ok ? iris.d_mm : null,
        method: 'measured', confidence: 'measured',
        depthSource: iris.ok ? iris.source : null, assumption: iris.ok ? iris.assumption : null
      };
      if (!Number.isFinite(Dent)) out.warnings.push('cannot_magnify_to_corneal_plane');
    } else {
      // The model input is kept unchanged at the corneal plane.  Anatomical
      // conversion is performed only when the source semantic is explicit.
      out.cornealEquivalent = {
        diameterEq_mm: Din,
        method: 'direct_input',
        note: 'value used by the model at the corneal plane'
      };
      if (semantic === 'entrance_pupil') {
        var Danat = (iris.ok && Number.isFinite(K))
          ? anatomicalFromEntrance(Din, iris.d_mm, K, nAq) : NaN;
        out.anatomicalIris = {
          diameterEq_mm: Number.isFinite(Danat) ? Danat : null,
          planeDepth_mm: iris.ok ? iris.d_mm : null,
          magnification: iris.ok && Number.isFinite(K) ? magnificationFactor(iris.d_mm, K, nAq) : null,
          method: Number.isFinite(Danat) ? 'paraxial_estimate' : 'unavailable',
          confidence: 'estimated',
          depthSource: iris.ok ? iris.source : null,
          assumption: iris.ok ? iris.assumption : null,
          K_used_D: Number.isFinite(K) ? K : null
        };
        if (!iris.ok) out.warnings.push('iris depth unresolved (' + iris.reason + '): anatomical estimate unavailable');
      } else {
        out.anatomicalIris = null;
        out.warnings.push('input semantic unknown: anatomical conversion not applied');
      }
    }

    // ---- (3) beam footprint at the IOL plane
    var ELP = _f(depths.ELP_mm);
    var land = args.landing;
    var lc = landingCompatibility(land, out.cornealEquivalent && out.cornealEquivalent.diameterEq_mm, ELP,
      args.landingTolerances);
    var fp = (lc.ok && land && land.Xt && land.Yt)
      ? footprintFromLandings(land.Xt, land.Yt, land.valid, { axisFrame: land.axisFrame || 'landing_coordinate_frame' })
      : null;
    if (land && !lc.ok) out.warnings.push('ray-bundle footprint rejected: ' + lc.reason);
    var para = Number.isFinite(ELP) && out.cornealEquivalent && Number.isFinite(out.cornealEquivalent.diameterEq_mm)
      ? footprintParaxial(out.cornealEquivalent.diameterEq_mm, ELP,
          Number.isFinite(_f(cornea.K1_D)) ? _f(cornea.K1_D) : K,
          Number.isFinite(_f(cornea.K2_D)) ? _f(cornea.K2_D) : K,
          cornea.axis_deg, nAq)
      : null;
    if (fp && fp.ok) {
      out.iolPlaneBeam = {
        diameterEq_mm: fp.diameterEq_mm, major_mm: fp.major_mm, minor_mm: fp.minor_mm,
        axis_deg: fp.axis_deg, axisFrame: fp.axisFrame, ellipticityRatio: fp.ellipticityRatio,
        centerWorld_mm: fp.centerWorld_mm, nRays: fp.nRays,
        planeDepth_mm: Number.isFinite(_f(land && (land.planeDepth_mm != null ? land.planeDepth_mm : land.ELP_mm)))
          ? _f(land.planeDepth_mm != null ? land.planeDepth_mm : land.ELP_mm)
          : (Number.isFinite(ELP) ? ELP : null),
        method: fp.method, authoritative: true,
        paraxialCrossCheck: (para && para.ok) ? {
          diameterEq_mm: para.diameterEq_mm, major_mm: para.major_mm, minor_mm: para.minor_mm,
          deltaEq_mm: para.diameterEq_mm - fp.diameterEq_mm
        } : null
      };
      if (args.iol && args.iol.centerWorld_mm) {
        var dx = fp.centerWorld_mm.x - _f(args.iol.centerWorld_mm.x);
        var dy = fp.centerWorld_mm.y - _f(args.iol.centerWorld_mm.y);
        if (Number.isFinite(dx) && Number.isFinite(dy)) {
          out.iolPlaneBeam.centerRelativeToIOL_mm = { x: dx, y: dy, resultant: Math.hypot(dx, dy) };
        }
      }
    } else if (para && para.ok) {
      out.iolPlaneBeam = {
        diameterEq_mm: para.diameterEq_mm, major_mm: para.major_mm, minor_mm: para.minor_mm,
        axis_deg: para.axis_deg, ellipticityRatio: para.major_mm / para.minor_mm,
        planeDepth_mm: ELP, method: para.method, authoritative: false
      };
      out.warnings.push('IOL-plane beam is a paraxial estimate (no true ray bundle available)');
    }
    return out;
  }

  // ---- compact UI annotation ----------------------------------------------
  // e.g. "iris ~4,50 mm · faisceau IOL 4,43 mm (4,48 × 4,38 @ 91°)"
  function formatAnnotation(geom, opts) {
    opts = opts || {};
    var lang = opts.lang || 'fr';
    var dec = Number.isFinite(+opts.decimals) ? +opts.decimals : 2;
    if (!geom) return '';
    var parts = [];
    var A = geom.anatomicalIris, B = geom.iolPlaneBeam;
    function num(v) { return Number.isFinite(+v) ? (+v).toFixed(dec) : null; }
    if (A && Number.isFinite(A.diameterEq_mm)) {
      var approx = (A.method === 'paraxial_estimate') ? '~' : '';
      parts.push((lang === 'fr' ? 'iris ' : 'iris ') + approx + num(A.diameterEq_mm) + ' mm');
    }
    if (B && Number.isFinite(B.diameterEq_mm)) {
      var s = (lang === 'fr' ? 'faisceau IOL ' : 'IOL beam ') + num(B.diameterEq_mm) + ' mm';
      if (opts.withPrincipal !== false && Number.isFinite(B.major_mm) && Number.isFinite(B.minor_mm)
          && B.ellipticityRatio > 1.005) {
        s += ' (' + num(B.major_mm) + '×' + num(B.minor_mm)
           + (Number.isFinite(B.axis_deg) ? ' @' + Math.round(B.axis_deg) + '°' : '') + ')';
      }
      if (B.authoritative === false) {
        if (opts.includeEstimatedBeam !== true) s = '';
        else s += (lang === 'fr' ? ' est.' : ' est.');
      }
      if (s) parts.push(s);
    }
    return parts.join(' · ');
  }

  var API = {
    CONTRACT: 'R274_pupil_geometry_v2',
    N_AQ_DEFAULT: N_AQ_DEFAULT,
    magnificationFactor: magnificationFactor,
    resolveIrisDepth: resolveIrisDepth,
    anatomicalFromEntrance: anatomicalFromEntrance,
    entranceFromAnatomical: entranceFromAnatomical,
    footprintFromLandings: footprintFromLandings,
    footprintParaxial: footprintParaxial,
    landingCompatibility: landingCompatibility,
    computePupilGeometry: computePupilGeometry,
    formatAnnotation: formatAnnotation
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.AIOLsciPupilGeometry = API;
  if (typeof globalThis !== 'undefined') globalThis.AIOLsciPupilGeometry = API;
})();
