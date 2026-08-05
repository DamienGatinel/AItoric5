// Shared Anterior segment / optical triptych.
// UI geometry and camera behaviour intentionally mirror AIOLcustom. In apps
// without a personalised IOL wavefront, the renderer can paint the pure
// corrective toric-cylinder OPD selected by the active AItoric optimization.
// Before an optimization exists it deliberately falls back to a neutral disc.
(function (global) {
  'use strict';

  if (!global) return;
  if (typeof global.plotCustomIOLAnteriorSegment === 'function') {
    global.plotAnteriorSegmentOpticalTriptych = function (container, spec) {
      return global.plotCustomIOLAnteriorSegment(container, spec || {});
    };
    return;
  }

  // In AIOLtoric5 `const APP = window` is declared by app-monolith.js.  A
  // top-level lexical binding is intentionally not exposed as window.APP, so
  // consumers must also accept the canonical stores directly on `window`.
  // AIOLcustom reaches the same object through the lexical APP binding; this
  // resolver makes the shared renderer behave identically in both hosts.
  function appRoot() {
    try {
      if (typeof APP !== 'undefined' && APP && APP.appState) return APP;
    } catch (_) {}
    if (global && global.appState) return global;
    if (global && global.APP && global.APP.appState) return global.APP;
    return null;
  }

  function wrapRad(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }

  function cameraFromOffsets(baseEye, yawDeg, pitchDeg, limitDeg) {
    baseEye = baseEye || { x: 0, y: 0, z: 1.8 };
    const limit = Number.isFinite(limitDeg) ? Math.abs(limitDeg) : 10;
    const yaw = Math.max(-limit, Math.min(limit, Number(yawDeg) || 0));
    const pitchLimit = Math.min(limit, 85);
    const pitch = Math.max(-pitchLimit, Math.min(pitchLimit, Number(pitchDeg) || 0));
    const r = Math.max(0.1, Math.hypot(baseEye.x || 0, baseEye.y || 0, baseEye.z || 0));
    const baseYaw = Math.atan2(baseEye.x || 0, baseEye.z || 0);
    const basePitch = Math.asin(Math.max(-1, Math.min(1, (baseEye.y || 0) / r)));
    const yRad = baseYaw + yaw * Math.PI / 180;
    const pRad = basePitch + pitch * Math.PI / 180;
    return {
      eye: {
        x: r * Math.cos(pRad) * Math.sin(yRad),
        y: r * Math.sin(pRad),
        z: r * Math.cos(pRad) * Math.cos(yRad)
      },
      up: { x: 0, y: 1, z: 0 },
      center: { x: 0, y: 0, z: -0.08 },
      yawDeg: yaw,
      pitchDeg: pitch
    };
  }

  function cameraOffsets(baseEye, currentEye) {
    baseEye = baseEye || { x: 0, y: 0, z: 1.8 };
    currentEye = currentEye || baseEye;
    const rb = Math.max(0.1, Math.hypot(baseEye.x || 0, baseEye.y || 0, baseEye.z || 0));
    const rc = Math.max(0.1, Math.hypot(currentEye.x || 0, currentEye.y || 0, currentEye.z || 0));
    const baseYaw = Math.atan2(baseEye.x || 0, baseEye.z || 0);
    const nowYaw = Math.atan2(currentEye.x || 0, currentEye.z || 0);
    const basePitch = Math.asin(Math.max(-1, Math.min(1, (baseEye.y || 0) / rb)));
    const nowPitch = Math.asin(Math.max(-1, Math.min(1, (currentEye.y || 0) / rc)));
    return {
      yawDeg: wrapRad(nowYaw - baseYaw) * 180 / Math.PI,
      pitchDeg: (nowPitch - basePitch) * 180 / Math.PI
    };
  }

  function installLimitedCamera(plotDiv, baseEye, controls) {
    const P = global.PlotlyLib || global.Plotly;
    if (!plotDiv || !P || typeof P.relayout !== 'function') return;
    const step = 5;
    const magnifyScale = 0.58;
    let yaw = 0, pitch = 0, relayoutBusy = false, magnified = false;
    function updateStatus() {
      controls.status.textContent = 'yaw ' + (yaw > 0 ? '+' : '') + yaw.toFixed(0)
        + '° · pitch ' + (pitch > 0 ? '+' : '') + pitch.toFixed(0) + '°';
    }
    function apply(yawNext, pitchNext) {
      // Arrow buttons remain precise 5° nudges, but are no longer a cage:
      // manual Plotly orbit and button rotation are both intentionally free.
      const cam = cameraFromOffsets(baseEye, yawNext, pitchNext, 180);
      if (magnified) {
        cam.eye.x *= magnifyScale;
        cam.eye.y *= magnifyScale;
        cam.eye.z *= magnifyScale;
      }
      yaw = cam.yawDeg; pitch = cam.pitchDeg; updateStatus(); relayoutBusy = true;
      const done = P.relayout(plotDiv, { 'scene.camera': { eye: cam.eye, up: cam.up, center: cam.center } });
      if (done && typeof done.then === 'function') {
        done.then(function () { relayoutBusy = false; }, function () { relayoutBusy = false; });
      } else { relayoutBusy = false; }
    }
    controls.left.addEventListener('click', function () { apply(yaw - step, pitch); });
    controls.right.addEventListener('click', function () { apply(yaw + step, pitch); });
    controls.up.addEventListener('click', function () { apply(yaw, pitch + step); });
    controls.down.addEventListener('click', function () { apply(yaw, pitch - step); });
    function updateMagnifier() {
      if (!controls.zoom) return;
      controls.zoom.setAttribute('aria-pressed', magnified ? 'true' : 'false');
      controls.zoom.title = magnified ? 'Return to full anatomical view' : 'Magnify landmark relationships';
      controls.zoom.style.background = magnified ? '#dbeafe' : '#fff';
      controls.zoom.style.borderColor = magnified ? '#2563eb' : '#cbd5e1';
    }
    if (controls.zoom) controls.zoom.addEventListener('click', function () {
      magnified = !magnified;
      updateMagnifier();
      apply(yaw, pitch);
    });
    controls.reset.addEventListener('click', function () {
      magnified = false;
      updateMagnifier();
      apply(0, 0);
    });
    updateMagnifier();
    updateStatus();
    if (typeof plotDiv.on === 'function') {
      plotDiv.on('plotly_relayout', function () {
        if (relayoutBusy) return;
        const eye = plotDiv.layout && plotDiv.layout.scene
          && plotDiv.layout.scene.camera && plotDiv.layout.scene.camera.eye;
        if (!eye) return;
        const raw = cameraOffsets(baseEye, eye);
        yaw = raw.yawDeg;
        pitch = raw.pitchDeg;
        updateStatus();
      });
    }
  }

  function clinicalGeometry(pose) {
    pose = pose || {};
    const pupil = typeof global._cvPupilPointEyeFromPose === 'function'
      ? global._cvPupilPointEyeFromPose(pose) : { x: 0, y: 0, source: 'unavailable' };
    let limbus = null;
    if (pose.limbusCenter_eye_mm && Number.isFinite(+pose.limbusCenter_eye_mm.x)
        && Number.isFinite(+pose.limbusCenter_eye_mm.y)) {
      limbus = { x: +pose.limbusCenter_eye_mm.x, y: +pose.limbusCenter_eye_mm.y,
        source: 'measured limbus centre' };
    } else if (Number.isFinite(+pose.temporalDecMm) && Number.isFinite(+pose.decYmm)) {
      limbus = { x: +pose.temporalDecMm, y: +pose.decYmm, source: 'modelled capsular/IOL centre' };
    }
    const tilt = typeof global._cvResolveTiltNormalEyeFromPose === 'function'
      ? global._cvResolveTiltNormalEyeFromPose(pose) : { hDeg: 0, vDeg: 0, source: 'unavailable' };
    const hRad = (+tilt.hDeg || 0) * Math.PI / 180;
    const vRad = (+tilt.vDeg || 0) * Math.PI / 180;
    let alphaAxis = Math.atan2(Math.tan(vRad), Math.tan(hRad)) * 180 / Math.PI;
    if (alphaAxis < 0) alphaAxis += 360;
    let kappaAxis = +pose.kappa_axis_deg;
    if (Number.isFinite(kappaAxis)) { kappaAxis %= 360; if (kappaAxis < 0) kappaAxis += 360; }
    return {
      angleAlphaDeg: Math.atan(Math.hypot(Math.tan(hRad), Math.tan(vRad))) * 180 / Math.PI,
      angleAlphaAxisDeg: alphaAxis,
      angleAlphaSource: tilt.source || 'effective IOL-plane normal',
      angleKappaDeg: +pose.kappa_deg,
      angleKappaAxisDeg: kappaAxis,
      chordMuMm: Math.hypot(+pupil.x || 0, +pupil.y || 0),
      chordAlphaMm: limbus ? Math.hypot(limbus.x, limbus.y) : NaN,
      chordAlphaSource: limbus ? limbus.source : 'unavailable'
    };
  }

  function buildCachedAnterior(store, pentacamData) {
    try {
      const app = appRoot();
      const c = app && app.appState && app.appState._lastAnteriorSegmentInputs;
      if (c && c.pentacamData && c.pentacamData.front === pentacamData.front) return c;
    } catch (_) {}
    const front = pentacamData.front;
    let frontResid = null, backResid = null, backAbsZ = null;
    if (pentacamData.backRelFront && pentacamData.backRelFront.z) {
      backAbsZ = new Float64Array(front.nx * front.ny);
      for (let i = 0; i < backAbsZ.length; i++) {
        const f = front.z[i], b = pentacamData.backRelFront.z[i];
        backAbsZ[i] = (Number.isFinite(f) && Number.isFinite(b)) ? f + b : NaN;
      }
    } else if (pentacamData.back && pentacamData.back.z) backAbsZ = pentacamData.back.z;
    if (typeof global.fitBFS === 'function' && typeof global.computeElevVsBFS === 'function') {
      try {
        const sf = global.fitBFS(front.x, front.y, front.z, front.nx, front.ny, 4.0);
        const sb = backAbsZ ? global.fitBFS(front.x, front.y, backAbsZ, front.nx, front.ny, 4.0) : null;
        frontResid = sf ? global.computeElevVsBFS(front.x, front.y, front.z, front.nx, front.ny, sf) : null;
        backResid = (sb && backAbsZ)
          ? global.computeElevVsBFS(front.x, front.y, backAbsZ, front.nx, front.ny, sb) : null;
      } catch (_) {}
    }
    if (!frontResid && store.elevationBFS && store.elevationBFS.frontBFS) frontResid = store.elevationBFS.frontBFS.z;
    if (!backResid && store.elevationBFS && store.elevationBFS.backBFS) backResid = store.elevationBFS.backBFS.z;
    return { pentacamData: pentacamData, frontResid: frontResid, backResid: backResid };
  }

  function plotAnteriorSegmentOpticalTriptych(container, spec) {
    if (!container || typeof global.plot3DCorneaIOL !== 'function') return false;
    spec = spec || {};
    const compactSingleView = !!spec.compactSingleView;
    const app = appRoot();
    const store = app && app.appState && app.appState.pentacam;
    const supplied = spec.cached && spec.cached.pentacamData ? spec.cached : null;
    const pentacamData = spec.pentacamData || (supplied && supplied.pentacamData)
      || (store && store.elevation);
    if (!pentacamData || !pentacamData.front || !pentacamData.front.z) return false;
    const cached = supplied || buildCachedAnterior(store || {}, pentacamData);
    let resolved = null;
    try { resolved = global._cvResolveRenderPose(); } catch (_) {}
    const pose = Object.assign({}, resolved || {}, spec.pose || {});
    const side = typeof global._cvEyeSideCanonical === 'function'
      ? global._cvEyeSideCanonical(pose.eyeSide || pentacamData.eyeSide
        || (pentacamData.metadata && pentacamData.metadata.eye) || '') : '';
    const temporalSign = typeof global._cvTemporalEnFaceDisplaySignForSide === 'function'
      ? global._cvTemporalEnFaceDisplaySignForSide(side) : 1;
    const cardinals = typeof global._cvCardinalXLabelsForSide === 'function'
      ? global._cvCardinalXLabelsForSide(side) : { neg: 'T', pos: 'N' };
    const cg = clinicalGeometry(pose);
    const opticalELP = typeof global._cvEstimateELPmmForRender === 'function'
      ? global._cvEstimateELPmmForRender(pose)
      : (Number.isFinite(+pose.ELP_mm) ? +pose.ELP_mm : 4.2);
    let anatomy = null;
    try {
      if (typeof global._cvResolveAnatomicIOLForRender === 'function') {
        anatomy = global._cvResolveAnatomicIOLForRender(pose, opticalELP);
      }
    } catch (_) {}
    // An interactive pose supplies a transformed wavefront map.  It must take
    // precedence over the static active prescription returned by the tab.
    const toricWavefrontMap = spec.wavefrontMap || ((global.AIOLToricCylinderWavefront
        && typeof global.AIOLToricCylinderWavefront.resolveActive === 'function')
      ? global.AIOLToricCylinderWavefront.resolveActive(spec)
      : null);

    try {
      if (typeof global._cvPurgePlotlyDescendants === 'function') {
        global._cvPurgePlotlyDescendants(container);
      } else {
        const P = global.PlotlyLib || global.Plotly;
        const oldPlots = container.querySelectorAll ? container.querySelectorAll('.js-plotly-plot') : [];
        if (P && typeof P.purge === 'function') {
          for (let pi = 0; pi < oldPlots.length; pi++) P.purge(oldPlots[pi]);
        }
      }
    } catch (_) {}
    container.innerHTML = '';
    const note = document.createElement('div');
    note.style.cssText = 'font-size:0.79em;color:#475569;margin:0 8px 5px 8px;';
    note.innerHTML = '<b style="color:#0f3460;">Anterior-segment registration:</b> '
      + 'measured cornea · optical phase plane at the predicted ELP · separate translucent anatomical-IOL estimate. '
      + 'Nasal / en-face / temporal. Drag freely to orbit or use 5&deg; controls. '
      + (toricWavefrontMap
        ? 'The coloured optical plane shows only the corrective toric cylinder: <b>'
          + toricWavefrontMap.cylinder_D.toFixed(2) + ' D @ '
          + toricWavefrontMap.axis_deg.toFixed(0) + '&deg;</b> (transmitted OPD in &micro;m; '
          + 'positive-cylinder / IOL-mark axis). The spherical base power and manufacturer-specific aspheric design are not painted.'
        : 'No toric result is available yet, so the optical phase plane remains neutral.')
      + (typeof global._cvBuildAnatomicIOLDetails === 'function'
        ? global._cvBuildAnatomicIOLDetails(anatomy, opticalELP)
        : (typeof global._cvBuildAnatomicIOLDisclosure === 'function'
          ? '<details data-anatomic-iol-disclosure="true" style="margin-top:6px;border:1px solid #bae6fd;border-radius:5px;background:#f0f9ff;">'
            + '<summary style="cursor:pointer;padding:6px 9px;color:#0f3460;font-weight:650;">Optical ELP and anatomical IOL estimate</summary>'
            + '<div style="padding:0 9px 8px 9px;line-height:1.45;">'
            + global._cvBuildAnatomicIOLDisclosure(anatomy, opticalELP) + '</div></details>' : ''));
    if (!compactSingleView) container.appendChild(note);

    function fmt(v, digits, unit) { return Number.isFinite(v) ? v.toFixed(digits) + (unit || '') : '—'; }
    function angle(v, axis) { return Number.isFinite(v) && Number.isFinite(axis)
      ? fmt(v, 2, '°') + ' @ ' + axis.toFixed(1) + '°' : fmt(v, 2, '°'); }
    const measures = document.createElement('div');
    measures.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:6px;margin:7px 8px 6px 8px;';
    function addMeasure(label, value, title) {
      const card = document.createElement('div');
      card.style.cssText = 'border:1px solid #dbe4ef;border-radius:5px;background:#f8fafc;padding:6px 9px;min-width:0;';
      if (title) card.title = title;
      card.innerHTML = '<div style="font-size:0.70em;color:#64748b;text-transform:uppercase;letter-spacing:.035em;">'
        + label + '</div><div style="font-size:0.88em;color:#0f3460;font-weight:700;white-space:nowrap;">'
        + value + '</div>';
      measures.appendChild(card);
    }
    addMeasure('Angle κ · PA–VA', angle(cg.angleKappaDeg, cg.angleKappaAxisDeg), 'Pupillary axis versus visual axis.');
    addMeasure('Angle α · OA–VA proxy', angle(cg.angleAlphaDeg, cg.angleAlphaAxisDeg), cg.angleAlphaSource);
    addMeasure('Chord μ · V–P', fmt(cg.chordMuMm, 3, ' mm'), 'Vertex to pupil centre.');
    addMeasure('Chord α · V–L', fmt(cg.chordAlphaMm, 3, ' mm'), cg.chordAlphaSource);
    if (!compactSingleView) container.appendChild(measures);

    const key = document.createElement('div');
    key.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:5px 13px;margin:0 8px 7px 8px;padding:6px 9px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;font-size:0.72em;color:#334155;';
    key.innerHTML = '<strong style="color:#0f3460;">Axis and landmark key</strong>'
      + '<span style="color:#dc2626;">━━</span> VA · visual axis '
      + '<span style="color:#ea580c;">┅┅</span> PA · pupillary axis '
      + '<span style="color:#0f766e;">┈┈</span> OA · optical/IOL axis proxy '
      + '<span style="color:#ea580c;">●</span> V · corneal vertex '
      + '<span style="color:#0f3460;">●</span> K · κ emergence '
      + '<span style="color:#fb923c;">●</span> P · pupil centre '
      + '<span style="color:#7c3aed;">◆</span> L · limbus centre '
      + '<span style="color:#7c3aed;">┅┅</span> optical ELP plane '
      + '<span style="color:#0891b2;">■</span> estimated anatomical IOL '
      + '<span style="color:#f59e0b;">⋯</span> approximate 95% bridge limits '
      + '<span style="color:#ec008c;">✚</span> optical phase centre'
      + (toricWavefrontMap
        ? ' <span style="color:#111827;">━━</span> toric IOL-mark axis '
          + toricWavefrontMap.axis_deg.toFixed(0) + '&deg;'
        : '');
    container.appendChild(key);

    // R432 — Shared optical-density controls. One compact pair of sliders
    // drives all three panels, preserving identical depth cues in every view.
    const initialCorneaOpacity = Number.isFinite(+spec.corneaOpacity)
      ? Math.max(0.20, Math.min(0.85, +spec.corneaOpacity)) : 0.48;
    const initialIolOpacity = Number.isFinite(+spec.iolOpacity)
      ? Math.max(0.15, Math.min(0.80, +spec.iolOpacity)) : 0.46;
    const opacityBar = document.createElement('div');
    opacityBar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px 18px;margin:0 8px 7px 8px;padding:5px 9px;border:1px solid #e2e8f0;border-radius:5px;background:#f8fafc;font-size:0.72em;color:#334155;';
    opacityBar.setAttribute('aria-label', 'Triptych opacity controls');
    function opacityControl(label, value, min, max) {
      const wrap = document.createElement('label');
      wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;white-space:nowrap;';
      const text = document.createElement('span'); text.textContent = label;
      const input = document.createElement('input'); input.type = 'range';
      input.min = String(min); input.max = String(max); input.step = '0.01'; input.value = String(value);
      input.style.cssText = 'width:120px;accent-color:#0f3460;';
      const output = document.createElement('output');
      output.style.cssText = 'min-width:34px;text-align:right;font-variant-numeric:tabular-nums;color:#0f3460;font-weight:700;';
      output.textContent = Math.round(value * 100) + '%';
      wrap.appendChild(text); wrap.appendChild(input); wrap.appendChild(output);
      opacityBar.appendChild(wrap);
      return { input: input, output: output };
    }
    const corneaOpacityControl = opacityControl('Cornea opacity', initialCorneaOpacity, 0.20, 0.85);
    const iolOpacityControl = opacityControl('IOL opacity', initialIolOpacity, 0.15, 0.80);
    if (!compactSingleView) container.appendChild(opacityBar);
    const renderedPlots = [];
    function applySharedOpacity() {
      const P = global.PlotlyLib || global.Plotly;
      const corneaOpacity = Math.max(0.20, Math.min(0.85, +corneaOpacityControl.input.value || initialCorneaOpacity));
      const iolOpacity = Math.max(0.15, Math.min(0.80, +iolOpacityControl.input.value || initialIolOpacity));
      corneaOpacityControl.output.textContent = Math.round(corneaOpacity * 100) + '%';
      iolOpacityControl.output.textContent = Math.round(iolOpacity * 100) + '%';
      if (!P || typeof P.restyle !== 'function') return;
      renderedPlots.forEach(function (plotDiv) {
        const data = plotDiv && plotDiv.data;
        if (!data) return;
        const ant = [], post = [], iol = [], anatomy = [], iolEdge = [];
        for (let ti = 0; ti < data.length; ti++) {
          const name = String(data[ti] && data[ti].name || '');
          if (name === 'Anterior') ant.push(ti);
          else if (name === 'Posterior') post.push(ti);
          else if (/^Estimated anatomical IOL (anterior|posterior) surface$/.test(name)) anatomy.push(ti);
          else if (name === 'Estimated anatomical IOL envelope edge') iolEdge.push(ti);
          else if (data[ti] && data[ti].type === 'surface' && /IOL|wavefront/.test(name)) iol.push(ti);
        }
        if (ant.length) P.restyle(plotDiv, { opacity: corneaOpacity }, ant);
        if (post.length) P.restyle(plotDiv, { opacity: Math.max(0.12, corneaOpacity * 0.66) }, post);
        if (iol.length) P.restyle(plotDiv, { opacity: iolOpacity }, iol);
        if (anatomy.length) P.restyle(plotDiv, { opacity: Math.max(0.06, iolOpacity * 0.24) }, anatomy);
        if (iolEdge.length) P.restyle(plotDiv, { opacity: Math.min(0.55, iolOpacity + 0.06) }, iolEdge);
      });
    }
    corneaOpacityControl.input.addEventListener('input', applySharedOpacity);
    iolOpacityControl.input.addEventListener('input', applySharedOpacity);

    const viewport = document.createElement('div'); viewport.style.cssText = 'width:100%;overflow-x:auto;overflow-y:hidden;';
    const triptych = document.createElement('div');
    triptych.style.cssText = compactSingleView
      ? 'display:grid;grid-template-columns:minmax(430px,1fr);gap:0;min-width:0;align-items:start;'
      : 'display:grid;grid-template-columns:repeat(3,minmax(330px,1fr));gap:8px;min-width:1030px;align-items:start;';
    triptych.setAttribute('role', 'group');
    triptych.setAttribute('aria-label', compactSingleView
      ? 'Anterior segment en-face view: fixed anatomy and movable IOL'
      : 'Anterior segment triptych: nasal, en-face, temporal');
    viewport.appendChild(triptych); container.appendChild(viewport);

    const annStyle = { showarrow: false, xanchor: 'center', yanchor: 'middle',
      font: { size: 14, color: '#0f3460' }, bgcolor: 'rgba(255,255,255,0.78)',
      bordercolor: 'rgba(15,52,96,0.25)', borderwidth: 1, borderpad: 2 };
    function labels(showScale) {
      const rX = showScale ? 3.15 : 5.20, rY = showScale ? 4.45 : 5.20, z = 340;
      return [
        Object.assign({}, annStyle, { x: 0, y: rY, z: z, text: '<b>S</b>' }),
        Object.assign({}, annStyle, { x: 0, y: -rY, z: z, text: '<b>I</b>' }),
        Object.assign({}, annStyle, { x: -rX, y: 0, z: z, text: '<b>' + cardinals.neg + '</b>' }),
        Object.assign({}, annStyle, { x: rX, y: 0, z: z, text: '<b>' + cardinals.pos + '</b>' })
      ];
    }
    let views = [
      { title: 'Nasal ¾ view', showScale: false, eye: { x: -1.05 * temporalSign, y: 0, z: 1.35 } },
      { title: 'En-face view', showScale: !!toricWavefrontMap, eye: { x: 0, y: 0, z: 1.85 } },
      { title: 'Temporal ¾ view', showScale: false, eye: { x: 1.05 * temporalSign, y: 0, z: 1.35 } }
    ];
    if (compactSingleView) {
      views = [Object.assign({}, views[1], {
        title: spec.viewTitle || 'En-face view — fixed anatomy, movable IOL'
      })];
    }
    const panelHeight = Number.isFinite(+spec.height)
      ? Math.max(380, Math.min(560, +spec.height)) : 470;
    const frontColor = Object.prototype.hasOwnProperty.call(spec, 'frontColorMap')
      ? spec.frontColorMap : cached.frontResid;
    const backColor = Object.prototype.hasOwnProperty.call(spec, 'backColorMap')
      ? spec.backColorMap : cached.backResid;
    for (let vi = 0; vi < views.length; vi++) {
      const view = views[vi];
      const panel = document.createElement('div');
      panel.style.cssText = 'min-width:0;border:1px solid rgba(148,163,184,0.35);border-radius:6px;background:#fff;overflow:hidden;';
      triptych.appendChild(panel);
      const bar = document.createElement('div');
      bar.style.cssText = 'height:30px;display:flex;align-items:center;justify-content:center;gap:3px;padding:3px 5px;border-bottom:1px solid #eef2f7;background:#f8fafc;font-size:0.68em;color:#475569;';
      function button(text, title) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title;
        b.style.cssText = 'min-width:24px;height:22px;padding:0 5px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;color:#0f3460;cursor:pointer;line-height:20px;';
        return b;
      }
      const controls = { left: button('←', 'Rotate 5° left'), right: button('→', 'Rotate 5° right'),
        up: button('↑', 'Rotate 5° upward'), down: button('↓', 'Rotate 5° downward'),
        zoom: button('🔍', 'Magnify landmark relationships'),
        reset: button('Reset', 'Reset clinical reference camera'), status: document.createElement('span') };
      controls.zoom.setAttribute('aria-label', 'Magnify landmark relationships');
      controls.reset.style.minWidth = '42px'; controls.status.style.cssText = 'min-width:92px;text-align:left;color:#64748b;font-variant-numeric:tabular-nums;';
      [controls.left, controls.right, controls.up, controls.down, controls.zoom, controls.reset, controls.status].forEach(function (el) { bar.appendChild(el); });
      panel.appendChild(bar);
      const shell = document.createElement('div');
      shell.style.cssText = 'width:100%;min-width:330px;min-height:' + panelHeight + 'px;';
      panel.appendChild(shell);
      global.plot3DCorneaIOL(shell, cached.pentacamData, frontColor, backColor,
        store && store.pachymetry, {
          skipToolbar: true, poseOverride: pose, iolPoseOverride: pose,
          surfaceColorMode: spec.surfaceColorMode || 'elevation',
          corneaColorscale: spec.corneaColorscale,
          iolWavefrontMap: toricWavefrontMap, iolNeutralDisk: !toricWavefrontMap,
          pupilDiameterMm: spec.pupilDiameterMm, fineCorneaMesh: true, frontWireframeOnly: true,
          corneaOpacity: initialCorneaOpacity, iolOpacity: initialIolOpacity,
          hideCorneaSurfaces: spec.hideCorneaSurfaces === true,
          compactClinicalAxes: true,
          hideCorneaColorbars: spec.hideCorneaColorbars !== false,
          hidePosteriorCorneaColorbar: true,
          hideIOLColorbar: !view.showScale,
          pupilOutlineOnly: true, lockCamera: false, hideModebar: true, hideLegend: true,
          onPlotReady: function (plotDiv) {
            renderedPlots.push(plotDiv);
            installLimitedCamera(plotDiv, view.eye, controls);
            applySharedOpacity();
            if (typeof spec.onPlotReady === 'function') spec.onPlotReady(plotDiv, view);
          },
          layoutOverrides: { title: view.title,
            camera: { eye: view.eye, up: { x: 0, y: 1, z: 0 }, center: { x: 0, y: 0, z: -0.08 } },
            annotations: labels(view.showScale), paperAnnotations: [], xyRange: [-6.2, 6.2], height: panelHeight, dragmode: 'orbit' }
        });
    }
    triptych.dataset.anteriorSegmentOpticalTriptych = 'ready';
    triptych.dataset.toricIolWavefront = toricWavefrontMap ? 'pure-cylinder' : 'neutral';
    return true;
  }

  global.__ANTERIOR_SEGMENT_TRIPTYCH_INTERNALS = {
    cameraFromOffsets: cameraFromOffsets,
    cameraOffsets: cameraOffsets,
    clinicalGeometry: clinicalGeometry
  };
  global.plotAnteriorSegmentOpticalTriptych = plotAnteriorSegmentOpticalTriptych;
  // Dedicated name used by the toric positioning replay.  The implementation
  // is the same compact-single-view path proven in AIOLcustom.
  global.plotToricIOLAnteriorSegment = plotAnteriorSegmentOpticalTriptych;
})(typeof window !== 'undefined' ? window : this);
