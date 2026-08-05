// src/ui/internalTools.js
//
// UI Launchers pour outils internes + IOL Bench config readers + handlers.
// Extrait de src/app-monolith.js sans modification.
// 66 fonctions.
// Doit etre charge APRES app-monolith.js (utilise APP, PlotlyLib, etc.).

// ============================================================
// ── IOL Bench: config readers (UI → data, no side-effects) ──

function getSelectedImplantEntryForBench() {
  var store = APP.appState.pentacam;
  if (!store || !store.implants || store.implants.length === 0) {
    throw new Error('Please load at least one implant file first.');
  }
  var implantSelector = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgSingleImplantSelect'));
  if (implantSelector && implantSelector.value) {
    var match = store.implants.find(function(imp) { return imp.id === implantSelector.value; });
    if (match) return match;
  }
  return store.implants[0];
}

function readIOLBenchConfig() {
  return {
    pupilDiamMm:     parseFloatSafe(inputEl('iolBenchPupil').value, 4.5),
    imageDistanceMm: parseFloatSafe(inputEl('iolBenchFEye').value, 24.0),
    imageMediumN:    parseFloatSafe((document.getElementById('iolBenchNAq') || {}).value, 1.336),
    vergMin:         parseFloatSafe(inputEl('iolBenchVergMin').value, 1.0),
    vergMax:         parseFloatSafe(inputEl('iolBenchVergMax').value, -4.0),
    vergStep:        0.10,
    useSCE:          false,
    previewKind:     ((document.getElementById('cfgPreviewStimulus') || {}).value || 'letters')
  };
}

// ── IOL Bench: thin controller (read → compute → render) ──

/**
 * Round 5.2 — Build a long-format CSV of the MTF curves shown in the
 * IOL bench panel and trigger a browser download. Three blocks are
 * concatenated (one row per measurement):
 *
 *   focus_kind ∈ {best_focus, peak_focus, through_focus}
 *
 * For best_focus / peak_focus rows we emit the radial MTF curve
 * (frequencies = result.mtfFreqs, values = bestFocusImage.radialMTF /
 * peakImage.radialMTF). vergence_D is fixed to the focus vergence.
 *
 * For through_focus rows we emit one row per (vergence, freq) pair
 * over the canonical 20/50/100 cy/mm summary so the user has the
 * usual through-focus MTF chart in tabular form.
 *
 * Header lines (prefixed with '#') carry context: implant name,
 * pupil, image distance + medium, far-focus reference, peak vergence.
 * The download filename embeds the implant id + a UTC timestamp.
 */
function downloadIOLBenchMtfCSV(result) {
  if (!result) throw new Error('No bench result to export');

  function pushRow(out, kind, vergence, freq, mtf) {
    if (!Number.isFinite(freq) || !Number.isFinite(mtf)) return;
    out.push([
      kind,
      Number.isFinite(vergence) ? vergence.toFixed(4) : '',
      freq.toFixed(2),
      mtf.toFixed(6)
    ].join(','));
  }

  var rows = [];
  // Header / metadata
  var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  rows.push('# AIOLsci — IOL bench MTF export (Round 5.2)');
  rows.push('# implant_id=' + (result.implantId || '') + '  implant_name=' + (result.implantName || ''));
  rows.push('# pupil_mm=' + (Number.isFinite(result.pupilDiamMm) ? result.pupilDiamMm.toFixed(2) : ''));
  rows.push('# image_distance_mm=' + (Number.isFinite(result.imageDistanceMm) ? result.imageDistanceMm.toFixed(3) : ''));
  rows.push('# image_medium_n=' + (Number.isFinite(result.imageMediumN) ? result.imageMediumN.toFixed(4) : ''));
  rows.push('# far_focus_vergence_D=' + (Number.isFinite(result.farPeakVergence) ? result.farPeakVergence.toFixed(3) : ''));
  rows.push('# peak_vergence_D=' + (result.throughFocusPeak && Number.isFinite(result.throughFocusPeak.vergence)
              ? result.throughFocusPeak.vergence.toFixed(3) : ''));
  rows.push('# generated_at=' + stamp);
  rows.push('# columns: focus_kind ∈ {best_focus, peak_focus, through_focus} ; vergence_D ; freq_cymm ; mtf');
  rows.push('focus_kind,vergence_D,freq_cymm,mtf');

  // Block 1 — radial MTF at best focus (vergence = far peak ≈ L_center)
  var bfImg = result.bestFocusImage || {};
  var bfV = Number.isFinite(result.farPeakVergence) ? result.farPeakVergence
          : Number.isFinite(result.L_center)         ? result.L_center : NaN;
  if (Array.isArray(bfImg.radialMTF)) {
    bfImg.radialMTF.forEach(function(p) {
      pushRow(rows, 'best_focus', bfV, p.freq, p.mtf);
    });
  }

  // Block 2 — radial MTF at the global MTF50 peak vergence
  var pkImg = result.peakImage || {};
  var pkV = result.throughFocusPeak && Number.isFinite(result.throughFocusPeak.vergence)
          ? result.throughFocusPeak.vergence : NaN;
  if (Array.isArray(pkImg.radialMTF)) {
    pkImg.radialMTF.forEach(function(p) {
      pushRow(rows, 'peak_focus', pkV, p.freq, p.mtf);
    });
  }

  // Block 3 — through-focus rows (vergence × {20, 50, 100} cy/mm)
  var tfRows = (result.throughFocus && result.throughFocus.tfRows) || [];
  // Honour cfg.mtfFreqs if available, else fall back to the canonical [20,50,100].
  var tfFreqs = (result.cfg && Array.isArray(result.cfg.mtfFreqs) && result.cfg.mtfFreqs.length)
              ? result.cfg.mtfFreqs.slice() : [20, 50, 100];
  // Also include MTFa as a special freq=NaN row? — keep CSV homogeneous, emit
  // a separate kind 'through_focus_mtfa' with freq=0 sentinel for users who
  // want the area-under-MTF as a function of vergence.
  tfRows.forEach(function(r) {
    if (!r || !Number.isFinite(r.vergence)) return;
    if (Number.isFinite(r.mtf20))  pushRow(rows, 'through_focus', r.vergence, tfFreqs[0] || 20,  r.mtf20);
    if (Number.isFinite(r.mtf50))  pushRow(rows, 'through_focus', r.vergence, tfFreqs[1] || 50,  r.mtf50);
    if (Number.isFinite(r.mtf100)) pushRow(rows, 'through_focus', r.vergence, tfFreqs[2] || 100, r.mtf100);
    if (Number.isFinite(r.mtfa))   pushRow(rows, 'through_focus_mtfa', r.vergence, 0, r.mtfa);
  });

  // Build blob + trigger download
  var csv = rows.join('\n') + '\n';
  var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  var url  = URL.createObjectURL(blob);
  var a    = document.createElement('a');
  var safeId   = (result.implantId || result.implantName || 'implant').replace(/[^A-Za-z0-9._-]/g, '_');
  var pupilTag = Number.isFinite(result.pupilDiamMm) ? '_p' + result.pupilDiamMm.toFixed(1).replace('.', 'p') : '';
  a.href = url;
  a.download = 'iol_bench_mtf_' + safeId + pupilTag + '_' + stamp + '.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
}

/**
 * Fine-grained MTF curve export for Zemax cross-validation.
 * Samples the radial MTF at every 1 cy/mm from 1 cy/mm up to ~98% of
 * Nyquist, at both best focus (defocus removed) and the through-focus
 * MTF50 peak vergence. Output is the same long-format CSV
 * (focus_kind,vergence_D,freq_cymm,mtf) as downloadIOLBenchMtfCSV but
 * with a much denser frequency grid — directly comparable to Zemax's
 * "FFT MTF" output.
 *
 * Through-focus rows are NOT included (they remain in the standard
 * export to avoid bloating this file). Typical size: 250 rows × 2 foci
 * = ~500 rows / 10–20 KB.
 */
function downloadIOLBenchMtfFineCSV(result) {
  if (!result) throw new Error('No bench result to export');
  if (typeof sampleMTFradial !== 'function') {
    throw new Error('sampleMTFradial helper not available — load src/core/psfMtf.js first');
  }
  if (!result.support || !Number.isFinite(result.support.m)) {
    throw new Error('Result missing FFT support — re-run the bench analysis');
  }

  function pushRow(out, kind, vergence, freq, mtf) {
    if (!Number.isFinite(freq) || !Number.isFinite(mtf)) return;
    out.push([
      kind,
      Number.isFinite(vergence) ? vergence.toFixed(4) : '',
      freq.toFixed(2),
      mtf.toFixed(6)
    ].join(','));
  }

  function buildFineFreqs(dxRetMm, stepCymm) {
    if (!Number.isFinite(dxRetMm) || dxRetMm <= 0) return [];
    var nyquist = 0.5 / dxRetMm;
    var fmax = nyquist * 0.98;
    var step = stepCymm > 0 ? stepCymm : 1;
    var freqs = [];
    for (var f = step; f <= fmax; f += step) freqs.push(Number(f.toFixed(4)));
    return freqs;
  }

  var rows = [];
  var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  rows.push('# AIOLsci — IOL bench fine MTF export (1 cy/mm step, Zemax-comparable)');
  rows.push('# implant_id=' + (result.implantId || '') + '  implant_name=' + (result.implantName || ''));
  rows.push('# pupil_mm=' + (Number.isFinite(result.pupilDiamMm) ? result.pupilDiamMm.toFixed(2) : ''));
  rows.push('# image_distance_mm=' + (Number.isFinite(result.imageDistanceMm) ? result.imageDistanceMm.toFixed(3) : ''));
  rows.push('# image_medium_n=' + (Number.isFinite(result.imageMediumN) ? result.imageMediumN.toFixed(4) : ''));
  rows.push('# wavelength_nm=' + ((result.cfg && Number.isFinite(result.cfg.wavelength)) ? result.cfg.wavelength.toFixed(0) : ''));
  rows.push('# polychromatic=' + ((result.cfg && result.cfg.polyEnabled) ? 'true' : 'false'));
  rows.push('# far_focus_vergence_D=' + (Number.isFinite(result.farPeakVergence) ? result.farPeakVergence.toFixed(3) : ''));
  rows.push('# peak_vergence_D=' + (result.throughFocusPeak && Number.isFinite(result.throughFocusPeak.vergence)
              ? result.throughFocusPeak.vergence.toFixed(3) : ''));
  rows.push('# step_cymm=1.0  (radial average over 64 angles)');
  rows.push('# generated_at=' + stamp);
  rows.push('# columns: focus_kind ∈ {best_focus, peak_focus} ; vergence_D ; freq_cymm ; mtf');
  rows.push('focus_kind,vergence_D,freq_cymm,mtf');

  // ── Block 1 — best focus (defocus removed) ──
  var bf = result.bestFocusMetrics;
  if (bf && bf.mtf) {
    var bfDx = Number.isFinite(bf.dxRetMm) ? bf.dxRetMm : result.support.dxRetMm;
    var bfFreqs = buildFineFreqs(bfDx, 1);
    var bfV = Number.isFinite(result.farPeakVergence) ? result.farPeakVergence
            : Number.isFinite(result.L_center)         ? result.L_center : NaN;
    if (bfFreqs.length) {
      var bfMap = sampleMTFradial(bf.mtf, result.support.m, bfDx, bfFreqs, 64);
      bfFreqs.forEach(function(f) {
        pushRow(rows, 'best_focus', bfV, f, bfMap && bfMap[f]);
      });
    }
  }

  // ── Block 2 — through-focus MTF50 peak ──
  var pk = result.peakMetrics;
  if (pk && pk.mtf) {
    var pkDx = Number.isFinite(pk.dxRetMm) ? pk.dxRetMm : result.support.dxRetMm;
    var pkFreqs = buildFineFreqs(pkDx, 1);
    var pkV = result.throughFocusPeak && Number.isFinite(result.throughFocusPeak.vergence)
            ? result.throughFocusPeak.vergence : NaN;
    if (pkFreqs.length) {
      var pkMap = sampleMTFradial(pk.mtf, result.support.m, pkDx, pkFreqs, 64);
      pkFreqs.forEach(function(f) {
        pushRow(rows, 'peak_focus', pkV, f, pkMap && pkMap[f]);
      });
    }
  }

  // Build blob + trigger download
  var csvFine = rows.join('\n') + '\n';
  var blobFine = new Blob([csvFine], { type: 'text/csv;charset=utf-8' });
  var urlFine  = URL.createObjectURL(blobFine);
  var aFine    = document.createElement('a');
  var safeIdFine   = (result.implantId || result.implantName || 'implant').replace(/[^A-Za-z0-9._-]/g, '_');
  var pupilTagFine = Number.isFinite(result.pupilDiamMm) ? '_p' + result.pupilDiamMm.toFixed(1).replace('.', 'p') : '';
  aFine.href = urlFine;
  aFine.download = 'iol_bench_mtf_fine_' + safeIdFine + pupilTagFine + '_' + stamp + '.csv';
  document.body.appendChild(aFine);
  aFine.click();
  document.body.removeChild(aFine);
  setTimeout(function() { URL.revokeObjectURL(urlFine); }, 1000);
}

function closeIOLBench() {
  var out = document.getElementById('iolBenchResults');
  if (out) out.innerHTML = '';
  var closeBtn = document.getElementById('btnIOLBenchClose');
  if (closeBtn) closeBtn.style.display = 'none';
}

function launchIOLBenchAnalysis() {
  if (!featureEnabled('INTERNAL_IOL_BENCH')) return;
  var implantEntry, benchCfg;
  try {
    implantEntry = getSelectedImplantEntryForBench();
    benchCfg = readIOLBenchConfig();
  } catch (e) {
    notifyError(e.message || String(e));
    return;
  }
  var statusEl = document.getElementById('btnIOLBenchLabel');
  var btn      = document.getElementById('btnIOLBenchRun');
  if (statusEl) statusEl.textContent = 'Computing ' + (implantEntry.name || 'implant') + '…';
  if (btn) btn.disabled = true;
  analyzeImplantOnly(implantEntry, benchCfg).then(function(result) {
    if (statusEl) statusEl.textContent = '';
    if (btn) btn.disabled = false;
    renderIOLBenchResults(result);
  }).catch(function(err) {
    if (statusEl) statusEl.textContent = '';
    if (btn) btn.disabled = false;
    console.error('IOL bench error:', err);
    var out = document.getElementById('iolBenchResults');
    if (out) out.innerHTML = '<p style="color:#c00;font-size:0.85em;">' + err.message + '</p>';
  });
}

function renderIOLBenchResults(result) {
  var out = document.getElementById('iolBenchResults');
  if (!out) return;
  var closeBtn = document.getElementById('btnIOLBenchClose');
  if (closeBtn) closeBtn.style.display = 'inline-block';

  var bf = result.bestFocusMetrics;
  var pk = result.peakMetrics;
  var bfImg = result.bestFocusImage || {};
  var pkImg = result.peakImage || {};
  var focus = result.focusSummary || {};
  var tfPeak = result.throughFocusPeak;

  // Reference vergence for "addition" axis: far peak or L_center fallback
  var farRef = Number.isFinite(result.farPeakVergence) ? result.farPeakVergence
             : Number.isFinite(result.L_center)         ? result.L_center : 0;

  function fmt(v, digits) {
    digits = (digits === undefined) ? 3 : digits;
    return Number.isFinite(v) ? v.toFixed(digits) : '\u2014';
  }
  function addTxt(verg) {
    if (!Number.isFinite(verg)) return '\u2014';
    var add = verg - farRef;
    return (add >= 0 ? '+' : '') + add.toFixed(2) + ' D';
  }
  function peakTxt(p) {
    if (!p) return '\u2014';
    return addTxt(p.vergence) + ' / ' + fmt(p.value, 3);
  }
  function maxConv(conv) {
    if (!conv || !conv.data) return 0;
    var maxVal = 0;
    for (var i = 0; i < conv.data.length; i++) if (conv.data[i] > maxVal) maxVal = conv.data[i];
    return maxVal;
  }

  // ── Shared style tokens (matching main app panels) ──
  var S = {
    card: 'background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:10px;',
    hdr:  'font-weight:700;color:#0f3460;margin-bottom:6px;font-size:0.88em;',
    lbl:  'color:#64748b;',
    val:  'font-weight:600;color:#1e293b;',
    th:   'padding:5px 8px;border:1px solid #e2e8f0;font-size:0.82em;',
    td:   'padding:5px 8px;border:1px solid #e2e8f0;text-align:center;font-size:0.82em;'
  };

  var html = '';
  // Module wrapper — subtle background matching main simulation output
  html += '<div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:14px;font-size:0.82em;line-height:1.55;">';

  // Header bar
  html += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;padding-bottom:6px;border-bottom:2px solid #0f3460;">';
  html += '<div style="font-weight:700;font-size:1.05em;color:#0f3460;">IOL Bench \u2014 ' + (result.implantName || 'Implant') + '</div>';
  html += '<div style="display:flex;align-items:center;gap:10px;">';
  html += '<button id="btnIOLBenchCsv" type="button" title="Download CSV of MTF curves (radial @ best/peak focus + through-focus rows) for external comparison" style="padding:4px 10px;background:#16a085;color:#fff;border:none;border-radius:4px;font-size:0.78em;font-weight:600;cursor:pointer;">\u2b07 MTF CSV</button>';
  html += '<button id="btnIOLBenchCsvFine" type="button" title="Download fine-grained MTF curves (1 cy/mm step, up to ~98% Nyquist) at best focus + peak focus \u2014 directly comparable to Zemax FFT MTF output." style="padding:4px 10px;background:#2563eb;color:#fff;border:none;border-radius:4px;font-size:0.78em;font-weight:600;cursor:pointer;">\u2b07 MTF fine CSV</button>';
  html += '<div style="font-size:0.76em;color:#64748b;">Implant-only metrology \u00b7 image plane \u00b7 cy/mm</div>';
  html += '</div>';
  html += '</div>';

  // ── 3 info cards ──
  html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">';

  html += '<div style="' + S.card + '">';
  html += '<div style="' + S.hdr + '">Bench setup</div>';
  html += '<div><span style="' + S.lbl + '">Pupil:</span> <span style="' + S.val + '">' + result.pupilDiamMm.toFixed(1) + ' mm</span></div>';
  html += '<div><span style="' + S.lbl + '">Coverage:</span> <span style="' + S.val + '">' + result.coverage.pct.toFixed(1) + '%</span></div>';
  html += '<div><span style="' + S.lbl + '">Image distance:</span> <span style="' + S.val + '">' + fmt(result.imageDistanceMm, 2) + ' mm</span></div>';
  html += '<div><span style="' + S.lbl + '">Image medium n:</span> <span style="' + S.val + '">' + fmt(result.imageMediumN, 3) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">Mode:</span> <span style="' + S.val + '">' + (result.cfg && result.cfg.polyEnabled ? 'Polychromatic' : 'Monochromatic') + '</span></div>';
  html += '<div><span style="' + S.lbl + '">Far-focus peak:</span> <span style="' + S.val + '">' + farRef.toFixed(2) + ' D</span></div>';
  html += '</div>';

  // ── IOL power estimates card ──
  var pw = result.iolPower || {};
  // Show signed power — negative values indicate diverging lens (unusual for IOL)
  var pParab   = pw.parabolic ? pw.parabolic.power : NaN;
  var pCentral = pw.central   ? pw.central.power   : NaN;
  var pwAll = [pParab, pCentral].filter(Number.isFinite);
  var signWarn = pwAll.some(function(v) { return v < 0; });
  var pwSpread = pwAll.length === 2 ? Math.abs(pCentral - pParab) : 0;
  var spreadWarn = pwSpread > 0.25;  // >0.25 D discrepancy = significant asphericity or multifocal structure
  html += '<div style="' + S.card + (spreadWarn ? 'border-left:3px solid #e94560;' : '') + '">';
  html += '<div style="' + S.hdr + '">IOL power estimates</div>';
  html += '<table style="width:100%;border-collapse:collapse;font-size:0.88em;">';
  html += '<tr><td style="padding:3px 6px;' + S.lbl + '">Central (r\u2009&lt;\u2009' + (pw.central ? pw.central.rMaxMm : 1.5) + ' mm)</td>';
  html += '<td style="padding:3px 6px;' + S.val + 'text-align:right;">' + fmt(pCentral, 2) + ' D</td></tr>';
  html += '<tr><td style="padding:3px 6px;' + S.lbl + '">Full pupil (parabolic LS)</td>';
  html += '<td style="padding:3px 6px;' + S.val + 'text-align:right;">' + fmt(pParab, 2) + ' D</td></tr>';
  html += '<tr style="border-top:1px solid #e2e8f0;"><td style="padding:4px 6px;' + S.lbl + 'font-weight:600;">\u0394 (central \u2212 full)</td>';
  html += '<td style="padding:4px 6px;text-align:right;font-weight:700;color:' + (spreadWarn ? '#e94560' : '#16a085') + ';">' + fmt(pwSpread, 3) + ' D</td></tr>';
  html += '</table>';
  if (spreadWarn) {
    html += '<div style="margin-top:4px;font-size:0.78em;color:#e94560;line-height:1.3;">';
    html += '\u26a0 Significant discrepancy between central and full-pupil power. ';
    html += 'Expected for multifocal, EDOF, or strongly aspheric IOLs.';
    html += '</div>';
  }
  if (signWarn) {
    html += '<div style="margin-top:4px;font-size:0.78em;color:#e94560;line-height:1.3;">';
    html += '\u26a0 Negative power detected (diverging lens). Check bench geometry or wavefront sign convention.';
    html += '</div>';
  }
  html += '</div>';

  html += '<div style="' + S.card + '">';
  html += '<div style="' + S.hdr + '">Intrinsic quality @ best focus</div>';
  html += '<div><span style="' + S.lbl + '">Strehl:</span> <span style="' + S.val + '">' + fmt(bf.strehl, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">MTFa:</span> <span style="' + S.val + '">' + fmt(bf.mtfa, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">EE20 \u00b5m:</span> <span style="' + S.val + '">' + fmt(bf.ee20, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">Halo 25\u2013150 / core:</span> <span style="' + S.val + '">' + fmt(bf.haloRatio_25_150, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">MTF50:</span> <span style="' + S.val + '">' + fmt(bf.mtf50, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">VSOTF:</span> <span style="' + S.val + '">' + fmt(bf.vsotf, 4) + '</span></div>';
  html += '</div>';

  html += '<div style="' + S.card + '">';
  html += '<div style="' + S.hdr + '">Through-focus peak (global MTF50)</div>';
  html += '<div><span style="' + S.lbl + '">Addition:</span> <span style="' + S.val + '">' + (tfPeak ? addTxt(tfPeak.vergence) : '\u2014') + '</span></div>';
  html += '<div><span style="' + S.lbl + '">Strehl:</span> <span style="' + S.val + '">' + fmt(pk.strehl, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">MTFa:</span> <span style="' + S.val + '">' + fmt(pk.mtfa, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">EE20 \u00b5m:</span> <span style="' + S.val + '">' + fmt(pk.ee20, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">Halo 25\u2013150 / core:</span> <span style="' + S.val + '">' + fmt(pk.haloRatio_25_150, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">MTF50:</span> <span style="' + S.val + '">' + fmt(pk.mtf50, 4) + '</span></div>';
  html += '<div><span style="' + S.lbl + '">VSOTF:</span> <span style="' + S.val + '">' + fmt(pk.vsotf, 4) + '</span></div>';
  html += '</div>';
  html += '</div>';

  // ── Through-focus summary table ──
  html += '<div style="margin-top:10px;' + S.card + 'overflow:auto;">';
  html += '<div style="' + S.hdr + '">Through-focus summary</div>';
  html += '<table style="width:100%;border-collapse:collapse;min-width:760px;">';
  html += '<thead><tr style="background:#eef2f7;">';
  html += '<th style="' + S.th + 'text-align:left;">Metric</th>';
  html += '<th style="' + S.th + '">Far peak</th>';
  html += '<th style="' + S.th + '">Intermediate</th>';
  html += '<th style="' + S.th + '">Near</th>';
  html += '<th style="' + S.th + '">Global peak</th>';
  html += '<th style="' + S.th + '">DOF50</th>';
  html += '<th style="' + S.th + '">DOF80</th>';
  html += '<th style="' + S.th + '">AUC</th>';
  html += '</tr></thead><tbody>';
  ['mtf50','mtfa','strehl'].forEach(function(field) {
    var s = focus[field] || {};
    html += '<tr>';
    html += '<td style="' + S.td + 'text-align:left;font-weight:600;color:#1e293b;">' + field.toUpperCase() + '</td>';
    html += '<td style="' + S.td + '">' + peakTxt(s.farPeak) + '</td>';
    html += '<td style="' + S.td + '">' + peakTxt(s.intPeak) + '</td>';
    html += '<td style="' + S.td + '">' + peakTxt(s.nearPeak) + '</td>';
    html += '<td style="' + S.td + '">' + peakTxt(s.bestPeak) + '</td>';
    html += '<td style="' + S.td + '">' + fmt(s.dof50, 2) + ' D</td>';
    html += '<td style="' + S.td + '">' + fmt(s.dof80, 2) + ' D</td>';
    html += '<td style="' + S.td + '">' + fmt(s.auc, 3) + '</td>';
    html += '</tr>';
  });
  html += '</tbody></table>';
  html += '</div>';

  // ── Image-plane metrics table ──
  html += '<div style="margin-top:10px;' + S.card + 'overflow:auto;">';
  html += '<div style="' + S.hdr + '">Image-plane metrics</div>';
  html += '<table style="width:100%;border-collapse:collapse;min-width:500px;">';
  html += '<thead><tr style="background:#eef2f7;">';
  html += '<th style="' + S.th + 'text-align:left;">Metric</th>';
  html += '<th style="' + S.th + '">Best focus</th>';
  html += '<th style="' + S.th + '">Global MTF50 peak</th>';
  html += '</tr></thead><tbody>';
  [
    ['Strehl','strehl',4],
    ['VSOTF','vsotf',4],
    ['EE10 \u00b5m','ee10',4],
    ['EE20 \u00b5m','ee20',4],
    ['EE50 \u00b5m','ee50',4],
    ['Halo 25\u2013150 / core','halo',4],
    ['MTF20','mtf20',4],
    ['MTF50','mtf50',4],
    ['MTF100','mtf100',4],
    ['MTFa','mtfa',4],
    ['Anisotropy @50 cy/mm','aniso50',3]
  ].forEach(function(row) {
    var key = row[1], digits = row[2];
    var v1 = key === 'aniso50' ? (bfImg.anisotropy && bfImg.anisotropy[50] ? bfImg.anisotropy[50].ratio : NaN) : bfImg[key];
    var v2 = key === 'aniso50' ? (pkImg.anisotropy && pkImg.anisotropy[50] ? pkImg.anisotropy[50].ratio : NaN) : pkImg[key];
    html += '<tr>';
    html += '<td style="' + S.td + 'text-align:left;">' + row[0] + '</td>';
    html += '<td style="' + S.td + '">' + fmt(v1, digits) + '</td>';
    html += '<td style="' + S.td + '">' + fmt(v2, digits) + '</td>';
    html += '</tr>';
  });
  html += '</tbody></table>';
  html += '</div>';

  // ── PSF panels ──
  html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-top:10px;">';
  html += '<div style="' + S.card + '"><div style="' + S.hdr + '">PSF \u2014 intrinsic best focus</div><div id="iolBenchPsfBest" style="display:flex;justify-content:center;align-items:center;min-height:220px;background:#0a0a14;border-radius:4px;"></div></div>';
  html += '<div style="' + S.card + '"><div style="' + S.hdr + '">PSF \u2014 global MTF50 peak</div><div id="iolBenchPsfPeak" style="display:flex;justify-content:center;align-items:center;min-height:220px;background:#0a0a14;border-radius:4px;"></div></div>';
  html += '</div>';

  // ── Preview panels ──
  html += '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;margin-top:10px;">';
  html += '<div style="' + S.card + '"><div style="' + S.hdr + '">Preview \u2014 best focus</div><div id="iolBenchPrevBest" style="display:flex;justify-content:center;align-items:center;min-height:110px;"></div></div>';
  html += '<div style="' + S.card + '"><div style="' + S.hdr + '">Preview \u2014 global MTF50 peak</div><div id="iolBenchPrevPeak" style="display:flex;justify-content:center;align-items:center;min-height:110px;"></div></div>';
  html += '</div>';

  // ── Plotly containers ──
  html += '<div id="iolBenchTFPlot" style="width:100%;height:320px;margin-top:10px;"></div>';
  html += '<div id="iolBenchSlicesPlot" style="width:100%;height:320px;margin-top:8px;"></div>';
  html += '<div id="iolBenchMTFPlot" style="width:100%;height:300px;margin-top:8px;"></div>';
  html += '</div>';

  out.innerHTML = html;

  // ── Round 5.2 — Download MTF curves as CSV (long format) ──
  var csvBtn = document.getElementById('btnIOLBenchCsv');
  if (csvBtn) {
    csvBtn.addEventListener('click', function() {
      try { downloadIOLBenchMtfCSV(result); }
      catch (e) {
        console.error('IOL bench CSV export failed:', e);
        notifyError('CSV export failed: ' + (e && e.message ? e.message : e));
      }
    });
  }
  // ── Fine MTF CSV (1 cy/mm step, Zemax-comparable) ──
  var csvFineBtn = document.getElementById('btnIOLBenchCsvFine');
  if (csvFineBtn) {
    csvFineBtn.addEventListener('click', function() {
      try { downloadIOLBenchMtfFineCSV(result); }
      catch (e) {
        console.error('IOL bench fine CSV export failed:', e);
        notifyError('Fine CSV export failed: ' + (e && e.message ? e.message : e));
      }
    });
  }

  // ── PSF visualisation (jet colormap) ──
  if (bf && bf.psf && result.support) drawPSFCanvas('iolBenchPsfBest', bf.psf, result.support.m, bf.dxRetMm, 220, 220);
  if (pk && pk.psf && result.support) drawPSFCanvas('iolBenchPsfPeak', pk.psf, result.support.m, pk.dxRetMm, 220, 220);

  // ── Preview visualisation ──
  if (result.bestPreview && result.peakPreview) {
    var sharedMax = Math.max(maxConv(result.bestPreview), maxConv(result.peakPreview), 1e-10);
    var darkBg = (result.previewKind === 'night');
    drawPreviewCanvas('iolBenchPrevBest', result.bestPreview, result.previewKind, 220, 95, sharedMax, darkBg);
    drawPreviewCanvas('iolBenchPrevPeak', result.peakPreview, result.previewKind, 220, 95, sharedMax, darkBg);
  } else {
    var offMsg = '<span style="color:#94a3b8;font-size:0.82em;">Preview off</span>';
    var prevA = /** @type {HTMLElement|null} */ (document.getElementById('iolBenchPrevBest'));
    var prevB = /** @type {HTMLElement|null} */ (document.getElementById('iolBenchPrevPeak'));
    if (prevA) prevA.innerHTML = offMsg;
    if (prevB) prevB.innerHTML = offMsg;
  }

  // ── Plot 1: through-focus quality summary (addition axis: far=0, near=+) ──
  if (result.throughFocus && result.throughFocus.tfRows && result.throughFocus.tfRows.length > 1) {
    var tfRows = result.throughFocus.tfRows;
    var addAxis = [], mtf50TF = [], mtfaTF = [], strehlTF = [];
    for (var ti = 0; ti < tfRows.length; ti++) {
      addAxis.push(tfRows[ti].vergence - farRef);
      mtf50TF.push(Number.isFinite(tfRows[ti].mtf50) ? tfRows[ti].mtf50 : null);
      mtfaTF.push(Number.isFinite(tfRows[ti].mtfa) ? tfRows[ti].mtfa : null);
      strehlTF.push(Number.isFinite(tfRows[ti].strehl) ? tfRows[ti].strehl : null);
    }
    var traces = [
      { x: addAxis, y: mtf50TF, name: 'MTF50', mode: 'lines+markers', line: { color: '#0f3460', width: 2.5 }, marker: { size: 5, symbol: 'circle' } },
      { x: addAxis, y: mtfaTF,   name: 'MTFa',  mode: 'lines+markers', line: { color: '#e94560', width: 2.0, dash: 'dash' }, marker: { size: 5, symbol: 'square' } },
      { x: addAxis, y: strehlTF, name: 'Strehl', mode: 'lines+markers', line: { color: '#16a085', width: 2.0, dash: 'dot' }, marker: { size: 5, symbol: 'diamond' } }
    ];
    var peaks = focus.mtf50 || {};
    [
      ['Far', peaks.farPeak, '#0f3460'],
      ['Intermediate', peaks.intPeak, '#b45309'],
      ['Near', peaks.nearPeak, '#7c3aed'],
      ['Global peak', peaks.bestPeak, '#111827']
    ].forEach(function(item) {
      if (!item[1]) return;
      var addVal = item[1].vergence - farRef;
      traces.push({
        x: [addVal], y: [item[1].value], name: item[0], type: 'scatter', mode: 'markers',
        marker: { size: item[0] === 'Global peak' ? 10 : 8, symbol: item[0] === 'Global peak' ? 'diamond' : 'circle', color: item[2], line: { color: '#fff', width: 1 } },
        hovertemplate: item[0] + ': +%{x:.2f} D / %{y:.3f}<extra></extra>'
      });
    });
    _safePlot('iolBenchTFPlot', traces, {
      title: { text: 'Through-focus summary \u2014 implant only', font: { size: 13, color: '#0f3460' } },
      xaxis: { title: 'Addition from far focus (D)', zeroline: true, zerolinecolor: '#cbd5e1', zerolinewidth: 1.5, autorange: 'reversed' },
      yaxis: { title: 'Normalised quality metric', rangemode: 'tozero' },
      legend: { orientation: 'h', y: 1.12, x: 0.0 },
      margin: { t: 56, b: 48, l: 52, r: 24 },
      height: 320,
      hovermode: 'closest',
      plot_bgcolor: '#fafbfd'
    }, { responsive: true, displayModeBar: false });

    // ── Plot 2: TF MTF slices ──
    var sliceTraces = [
      { x: addAxis, y: tfRows.map(function(r) { return Number.isFinite(r.mtf20) ? r.mtf20 : null; }), name: 'MTF @ 20 cy/mm', mode: 'lines+markers', line: { color: '#94a3b8', width: 2 }, marker: { size: 4, symbol: 'circle' } },
      { x: addAxis, y: tfRows.map(function(r) { return Number.isFinite(r.mtf50) ? r.mtf50 : null; }), name: 'MTF @ 50 cy/mm', mode: 'lines+markers', line: { color: '#0f3460', width: 2.5 }, marker: { size: 4, symbol: 'square' } },
      { x: addAxis, y: tfRows.map(function(r) { return Number.isFinite(r.mtf100) ? r.mtf100 : null; }), name: 'MTF @ 100 cy/mm', mode: 'lines+markers', line: { color: '#ef4444', width: 2 }, marker: { size: 4, symbol: 'diamond' } }
    ];
    _safePlot('iolBenchSlicesPlot', sliceTraces, {
      title: { text: 'Through-focus MTF slices (20 / 50 / 100 cy/mm)', font: { size: 13, color: '#0f3460' } },
      xaxis: { title: 'Addition from far focus (D)', zeroline: true, zerolinecolor: '#cbd5e1', zerolinewidth: 1.5, autorange: 'reversed' },
      yaxis: { title: 'MTF', range: [0, 1] },
      legend: { orientation: 'h', y: 1.12, x: 0.0 },
      margin: { t: 56, b: 48, l: 52, r: 24 },
      height: 320,
      hovermode: 'closest',
      plot_bgcolor: '#fafbfd'
    }, { responsive: true, displayModeBar: false });
  }

  // ── Plot 3: radial MTF comparison ──
  var bfRad = bfImg.radialMTF || [];
  var pkRad = pkImg.radialMTF || [];
  if (bfRad.length || pkRad.length) {
    _safePlot('iolBenchMTFPlot', [
      {
        x: bfRad.map(function(p) { return p.freq; }),
        y: bfRad.map(function(p) { return p.mtf; }),
        name: 'Best focus',
        mode: 'lines+markers',
        line: { color: '#0f3460', width: 2.5 },
        marker: { size: 5 }
      },
      {
        x: pkRad.map(function(p) { return p.freq; }),
        y: pkRad.map(function(p) { return p.mtf; }),
        name: 'Global MTF50 peak',
        mode: 'lines+markers',
        line: { color: '#e94560', width: 2.5, dash: 'dash' },
        marker: { size: 5 }
      }
    ], {
      title: { text: 'Radial MTF comparison', font: { size: 13, color: '#0f3460' } },
      xaxis: { title: 'Spatial frequency (cy/mm)' },
      yaxis: { title: 'MTF', range: [0, 1] },
      legend: { orientation: 'h', y: 1.12, x: 0.0 },
      margin: { t: 56, b: 48, l: 52, r: 24 },
      height: 300,
      hovermode: 'closest',
      plot_bgcolor: '#fafbfd'
    }, { responsive: true, displayModeBar: false });
  }
}

async function launchLoadSyntheticCornea() {
  if (!featureEnabled('INTERNAL_SYNTHETIC_CORNEA')) return;
  var confirmed = await confirmCorneaChange();
  if (!confirmed) return;
  var status = /** @type {HTMLElement|null} */ (document.getElementById('synCorneaStatus'));
  try {
    // --- Helper: read numeric input value with fallback ---
    function readInput(id, fb) {
      var el = document.getElementById(id);
      return el && el.value ? parseFloatSafe(el.value, fb) : fb;
    }
    // --- Read all biconic parameters (Rx, Ry, Qx, Qy for each surface) ---
    var antRx  = readInput('synCorneaAntRx',  7.80);
    var antRy  = readInput('synCorneaAntRy',  antRx);
    var antQx  = readInput('synCorneaAntQx', -0.26);
    var antQy  = readInput('synCorneaAntQy',  antQx);
    var postRx = readInput('synCorneaPostRx', 6.40);
    var postRy = readInput('synCorneaPostRy', postRx);
    var postQx = readInput('synCorneaPostQx',-0.24);
    var postQy = readInput('synCorneaPostQy', postQx);
    var thick  = readInput('synCorneaThickness', 0.55);

    // --- Parameter validation ---
    function clampWarn(name, val, lo, hi) {
      if (val < lo || val > hi) {
        console.warn('[Synthetic cornea] ' + name + '=' + val + ' clamped to [' + lo + ',' + hi + ']');
        return Math.max(lo, Math.min(hi, val));
      }
      return val;
    }
    antRx  = clampWarn('antRx',  antRx,  4.0, 12.0);
    antRy  = clampWarn('antRy',  antRy,  4.0, 12.0);
    postRx = clampWarn('postRx', postRx, 3.0, 10.0);
    postRy = clampWarn('postRy', postRy, 3.0, 10.0);
    antQx  = clampWarn('antQx',  antQx, -1.0, 1.0);
    antQy  = clampWarn('antQy',  antQy, -1.0, 1.0);
    postQx = clampWarn('postQx', postQx,-1.0, 1.0);
    postQy = clampWarn('postQy', postQy,-1.0, 1.0);
    thick  = clampWarn('thickness', thick, 0.30, 1.00);

    // --- Eye side ---
    var eyeSel = /** @type {HTMLSelectElement|null} */ (document.getElementById('synCorneaEyeSide'));
    var eyeSide = (eyeSel && eyeSel.value) || 'OD';

    var params = {
      antRx: antRx, antRy: antRy, antQx: antQx, antQy: antQy,
      postRx: postRx, postRy: postRy, postQx: postQx, postQy: postQy,
      thicknessMm: thick,
      eyeSide: eyeSide
    };
    loadReferenceBiconicCornea(params);
    if (status) { status.style.color = '#16a085'; status.textContent = 'Loaded ✓ (' + eyeSide + ')'; }
  } catch (err) {
    console.error('Synthetic cornea error:', err);
    if (status) { status.style.color = '#c00'; status.textContent = err.message; }
  }
}

function removeImplantFromStore(id) {
  const store = APP.appState.pentacam;
  store.implants = store.implants.filter(imp => imp.id !== id);
  // Re-sync legacy pointer
  store.implant = store.implants.length > 0 ? store.implants[0].data : null;
  syncLegacyGlobals();
  updateImplantInventory();
  checkReady();
}

// GPT15-P1.1 (round-17 GPT-5.5 audit, 2026-05-08) — generalised
// cornea import lifecycle. Round 16 added importStatus/importError
// only to _processPentacamFile/_processMS39File. Round 17 flagged
// that Anterion/Scansys/OPDScan handlers don't mark importStatus
// = 'ok', so a stale 'failed' state from a previous Pentacam blocks
// a valid new Anterion/Scansys/OPDScan import. Also, the global
// processUploadedFile catch marks cornea as failed for ANY error
// including implant-only parse failures.
//
// We expose three helpers used by every cornea-side handler :
//   beginCorneaImport(file, route)   — pending  + preserve previous
//   commitCorneaImport(file, route)  — ok       + clear errors
//   failCorneaImport(file, err, rt)  — failed   + record error
// "route" is one of 'pentacam' | 'ms39' | 'anterion' | 'scansys'
// | 'opdscan'. Implant-only routes do NOT touch cornea importStatus.
// 2026-05-11 (Phase RQ-M — audit Round 15 P0-03) — TRANSACTIONAL IMPORT.
//
// The previous lifecycle (beginCorneaImport / commit / fail) tracked
// status PER INSTRUMENT but not PER SESSION. The audit reproduced this
// scenario : (1) a valid elevation is already loaded, (2) a new elevation
// import fails (status=failed), (3) a partial auxiliary file (curvature /
// pachymetry) loads successfully and calls commit(), (4) importStatus is
// reset to 'ok' even though the new primary surface is still the OLD one.
// `checkReady()` then returns true on a mix of old/new data.
//
// New : every `beginCorneaImport()` allocates a fresh `corneaSessionId`
// and TAGS every surface produced in that session with it (`_sessionId`
// on elevation/curvature/pachymetry/wavefront/opdscanEntries). The commit
// is conditional : auxiliary surfaces can only commit if a primary
// (elevation OR wavefront) of the SAME session exists and is valid.
// `checkReady()` (see below in this file) verifies session consistency
// rather than just `importStatus` + presence of "some" surface.
function _genCorneaSessionId() {
  return 'cs_' + Date.now().toString(36) + '_'
       + Math.floor(Math.random() * 0xFFFFFF).toString(36);
}

function beginCorneaImport(file, route) {
  if (!APP || !APP.appState || !APP.appState.pentacam) return;
  var s = APP.appState.pentacam;
  s.importStatus = 'pending';
  s.importError  = null;
  s.importRoute  = route || null;
  s.importFile   = file && file.name ? file.name : null;
  // RQ-M : new session ID for this import attempt
  s.corneaSessionId        = _genCorneaSessionId();
  s.sessionPrimaryLoaded   = false;       // becomes true when elevation/wavefront from THIS session lands
  s.sessionPrimaryRoute    = null;
  // 2026-05-11 (Phase RQ-P0-02 — audit Round 16 P0-02) — explicit transaction
  // flag set ONLY by the elevation/wavefront parser during the current session.
  // commitCorneaImport will refuse to flip importStatus to 'ok' when route is
  // a primary route AND _primaryAssignedThisBegin is false (i.e. the handler
  // didn't actually produce an elevation/wavefront under the current session).
  // This closes the audit P0-02 hole : auxiliary fields (curvature / pachy /
  // elevation_bfs) loaded under the legacy `route='pentacam'` no longer count
  // as a primary commit.
  s._primaryAssignedThisBegin = false;
  if (typeof console !== 'undefined' && console.info) {
    console.info('[cornea/import] BEGIN session ' + s.corneaSessionId
                 + ' · route=' + route + ' · file=' + (s.importFile || '?'));
  }
}

// 2026-05-11 (Phase RQ-P0-02) — explicit helper called by elevation/wavefront
// parsers AFTER they have successfully assigned a primary surface. This is
// the ONLY way to flip the transaction flag — generic `commitCorneaImport`
// cannot bypass it.
function markCorneaPrimaryAssigned(routeTag) {
  if (!APP || !APP.appState || !APP.appState.pentacam) return;
  var s = APP.appState.pentacam;
  s._primaryAssignedThisBegin = true;
  // Also tag the freshly-assigned surface at this exact moment, rather than
  // at commit (which could re-tag an old surface — audit P0-02 finding).
  if (s.corneaSessionId) {
    if (s.elevation && typeof s.elevation === 'object'
        && !s.elevation._sessionId) {
      s.elevation._sessionId = s.corneaSessionId;
      s.sessionPrimaryLoaded = true;
      s.sessionPrimaryRoute  = routeTag || s.importRoute;
    }
    if (s.wavefront && typeof s.wavefront === 'object'
        && !s.wavefront._sessionId) {
      s.wavefront._sessionId = s.corneaSessionId;
      s.sessionPrimaryLoaded = true;
      s.sessionPrimaryRoute  = routeTag || s.importRoute;
    }
  }
}

// RQ-M : helpers used by handlers to tag a freshly-imported surface
// with the current corneaSessionId. Routes call this right after parsing.
function _tagWithSession(surface, primary) {
  if (!surface || typeof surface !== 'object') return surface;
  if (!APP || !APP.appState || !APP.appState.pentacam) return surface;
  var s = APP.appState.pentacam;
  if (s.corneaSessionId) {
    surface._sessionId = s.corneaSessionId;
    if (primary === true) {
      s.sessionPrimaryLoaded = true;
      s.sessionPrimaryRoute  = s.importRoute || null;
    }
  }
  return surface;
}

function commitCorneaImport(file, route) {
  if (!APP || !APP.appState || !APP.appState.pentacam) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[cornea/import] commitCorneaImport ABORT — pentacamStore not initialised');
    }
    return;
  }
  var s = APP.appState.pentacam;
  if (typeof console !== 'undefined' && console.info) {
    console.info('[cornea/import] commitCorneaImport ENTRY route=' + route
                 + ' file=' + (file && file.name)
                 + ' elev=' + !!s.elevation + ' wf=' + !!s.wavefront
                 + ' primaryAssigned=' + !!s._primaryAssignedThisBegin
                 + ' importStatus=' + s.importStatus);
  }
  // RQ-M : auxiliary files (curvature, pachymetry, etc.) can only flip the
  // status to 'ok' if a PRIMARY surface (elevation/wavefront) from the same
  // session was successfully loaded. Otherwise the commit is "pending until
  // primary" — `importStatus` stays at its previous value (typically 'failed'
  // or 'pending').
  var isPrimaryRoute = (route === 'pentacam' || route === 'ms39'
                     || route === 'anterion' || route === 'scansys'
                     || route === 'opdscan');
  // Heuristic for "auxiliary route" : same instrument family but called for
  // a non-elevation file (curvature, pachymetry alone). Detected by the
  // caller setting `route` to e.g. 'pentacam_aux'. For backwards compat we
  // also treat plain route + already-failed status as suspicious.
  var isAuxiliary = /^.+_aux$/.test(String(route || ''));
  if (isAuxiliary && !s.sessionPrimaryLoaded) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[cornea/import] commit REFUSED — auxiliary file "'
                   + (file && file.name) + '" tried to validate session '
                   + s.corneaSessionId + ' but no primary surface was loaded.');
    }
    return;       // do NOT flip status to 'ok'
  }

  // 2026-05-11 (Phase RQ-P0-02 — audit Round 16 P0-02) — STRICT TRANSACTIONAL.
  //
  // Audit Round 16 reproduced live the gap : real Pentacam/MS39 handlers
  // call `commitCorneaImport(file, 'pentacam')` even when the file only
  // contains aux data (curvature, pachymetry, elevation_bfs). The previous
  // RQ-M check only blocked the synthetic `pentacam_aux` route, so the
  // real path re-tagged an old untagged elevation and flipped status to ok.
  //
  // New gate : a PRIMARY-route commit requires `_primaryAssignedThisBegin`
  // to be true, which is set ONLY by `markCorneaPrimaryAssigned()` — and
  // that function is called by the elevation/wavefront parser immediately
  // after it successfully writes to `s.elevation` or `s.wavefront`.
  //
  // Auxiliary-only loads (curvature alone after a failed elevation, etc.)
  // therefore CANNOT promote the session to ok. The run remains blocked
  // until a real primary surface is loaded under this session.
  if (isPrimaryRoute && !s._primaryAssignedThisBegin) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[cornea/import] commit REFUSED — primary route "'
                   + route + '" but no primary surface (elevation/wavefront) '
                   + 'was assigned in this session (' + s.corneaSessionId
                   + '). The file probably contained only auxiliary data '
                   + '(curvature, pachymetry, elevation_bfs). importStatus '
                   + 'stays "' + s.importStatus + '" until a real elevation '
                   + 'or wavefront is loaded.');
    }
    return;       // do NOT flip to 'ok'
  }

  s.importStatus = 'ok';
  s.importError  = null;
  s.importRoute  = route || s.importRoute || null;
  s.importFile   = file && file.name ? file.name : s.importFile;

  // RQ-P0-02 — DO NOT re-tag surfaces here. Tagging happens at the
  // moment of primary-surface assignment via markCorneaPrimaryAssigned().
  // Re-tagging at commit was the audit P0-02 vulnerability : an old
  // un-tagged elevation would get the new sessionId, then importStatus
  // flipped to ok → run proceeded on stale topography.
  //
  // Optional : tag freshly-loaded *auxiliary* surfaces (curvature/pachy)
  // — they don't represent the "primary cornea" so a stale tag is harmless.
  if (s.corneaSessionId) {
    ['curvature', 'pachymetry'].forEach(function (k) {
      if (s[k] && typeof s[k] === 'object' && !s[k]._sessionId) {
        s[k]._sessionId = s.corneaSessionId;
      }
    });
  }
  if (typeof console !== 'undefined' && console.info) {
    console.info('[cornea/import] COMMIT session ' + (s.corneaSessionId || '(none)')
                 + ' · route=' + route + ' · primaryAssignedThisBegin='
                 + s._primaryAssignedThisBegin);
  }
  // 2026-05-11 — broadcast a "cornea-changed" event so every dependent
  // analysis (Toric Optimizer, Toric Benefit, HOA Impact, Optical Metrics)
  // can clear its stale UI state before the user re-runs on the new cornea.
  // Pure broadcast — listeners decide what to clear; this function stays
  // ignorant of UI module names.
  try {
    if (typeof document !== 'undefined' && typeof CustomEvent !== 'undefined') {
      document.dispatchEvent(new CustomEvent('aiolsci:cornea-changed', {
        detail: {
          source: 'commitCorneaImport',
          route: route || null,
          corneaSessionId: s.corneaSessionId || null,
          fileName: (file && file.name) || s.importFile || null,
          eyeSide: s.eyeSide || null,
          at: Date.now()
        }
      }));
    }
  } catch (e) { /* event dispatch must never break the import path */ }
}
function failCorneaImport(file, err, route) {
  if (!APP || !APP.appState || !APP.appState.pentacam) return;
  var s = APP.appState.pentacam;
  s.importStatus = 'failed';
  s.importError  = {
    fileName: file && file.name ? file.name : null,
    route:    route || s.importRoute || null,
    code:     (err && err.code)    ? err.code    : null,
    message:  (err && err.message) ? err.message : String(err),
    at:       Date.now(),
    corneaSessionId: s.corneaSessionId || null
  };
}

function clearCorneaDataFields() {
  const s = APP.appState.pentacam;
  s.instrument = null;
  s.metadata = null;
  s.elevation = null;
  s.elevationBFS = null;
  s.curvature = null;
  s.pachymetry = null;
  s.wavefront = null;
  s.opdscanEntries = [];
  s.selectedWavefrontId = null;
  s.anterionMaps = null;
  s.elevationSource = null;
  s.importDiagnostics = null;
  s.eyeSide = null;
  s.currentCorneaId = null;
  // GPT15-P1.1 — clearing the cornea also resets the import lifecycle
  // so an old 'failed' status from a previous import doesn't bleed
  // into the next attempt.
  s.importStatus = null;
  s.importError  = null;
  s.importRoute  = null;
  s.importFile   = null;
  // RQ-M — also reset the session tracker so a fresh `beginCorneaImport`
  // allocates a brand-new session ID with no leaked primary-loaded flag.
  s.corneaSessionId      = null;
  s.sessionPrimaryLoaded = false;
  s.sessionPrimaryRoute  = null;
  // keep implant files, remove only cornea-side history
  s.files = s.files.filter(f => f.type === 'implant');
  // NOTE 2026-05-11 — we INTENTIONALLY do NOT dispatch a 'cornea-cleared'
  // event here. Every parser (Pentacam, MS39, Anterion, Scansys, OPDScan,
  // demo eyes) calls clearCorneaDataFields() as a "begin clear" before
  // loading a new cornea — so firing an event at this point would
  // pre-clear the dependent UI BEFORE the new cornea lands, then no
  // 'cornea-changed' event arrives if the parser silently fails.
  // The dependent UI now reacts only to 'cornea-changed' (success path)
  // and to its own explicit user actions.
  // Remove OPDScan selection UI if present
  const opdscanUI = document.getElementById('opdscanSelectionUI');
  if (opdscanUI) opdscanUI.style.display = 'none';
  refreshCorneaInputModeUI();
}

// ── Clear all simulation results (called on cornea change confirmation) ──
function clearAllSimulationResults() {
  // Clear stored results
  APP.appState.tf = null;
  APP.appState.toricBenefit = null;
  APP.appState.hoaImpact = null;
  APP.appState.iolPoseAnalysis = null;
  APP.appState.optotype = null;
  APP.appState.psfMatrix = null;
  APP.appState.opticalMetrics = null;
  // Drop the incremental simulation cache too — a cornea change invalidates
  // every per-(implant×pupil) entry.
  if (APP.appState.simCache) {
    APP.appState.simCache.signature = null;
    APP.appState.simCache.entries = {};
  }
  // GPT13-P2.2 (round-15 GPT-5.5 audit, 2026-05-08) — also invalidate
  // the global matrix-cell caches and clear matrixCellMap. Round 15
  // flagged that after a "clear" or a cornea change, charts and CSV
  // exports could still consume an old `APP.uiState.matrixCellMap`
  // because the reset only happened during a fresh full render.
  // We now fail-closed : no stale matrix data remains consumable.
  if (typeof clearMatrixCellCache === 'function') clearMatrixCellCache();
  if (typeof bumpMatrixRunId === 'function') bumpMatrixRunId();
  if (APP.uiState) APP.uiState.matrixCellMap = [];
  // Clear result containers
  ['plotTF', 'metricsSummary', 'metricsChart',
   'reportContent', 'toricTFPlot', 'toricOptotypeBase', 'toricOptotypeToric',
   'toricPSFBase', 'toricPSFToric', 'toricMetricsTable', 'toricReport',
   'wfContainer', 'corneaContainer'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });
  // Clear canvases
  ['canvasMatrix', 'canvasPSFMatrix'].forEach(function(id) {
    var el = /** @type {HTMLCanvasElement|null} */ (document.getElementById(id));
    if (el) { var ctx = el.getContext('2d'); if (ctx) ctx.clearRect(0, 0, el.width, el.height); }
  });
  // Hide result sub-areas
  ['toricResultsArea', 'hoaResultsArea'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  // Hide results panel
  var rp = document.getElementById('resultsPanel');
  if (rp) rp.style.display = 'none';
  // Hide toolbars
  ['tfToolbar', 'matrixToolbar', 'psfToolbar', 'metricsToolbar'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  // Hide export PDF button
  var btnPdf = document.getElementById('btnExportPDF');
  if (btnPdf) btnPdf.style.display = 'none';
  // Reset workflow step states
  if (typeof updateWorkflowSteps === 'function') updateWorkflowSteps();
  notifyInfo('Previous simulation results have been cleared.');
}

// ── Check if simulation results exist ──
function hasSimulationResults() {
  return !!(APP.appState.tf || APP.appState.toricBenefit || APP.appState.hoaImpact || APP.appState.iolPoseAnalysis || APP.appState.optotype || APP.appState.psfMatrix || APP.appState.opticalMetrics);
}

// ── Confirm cornea change dialog ──
// Returns a Promise that resolves to :
//   'same'  => the cornea asked is already loaded (caller should short-circuit, no reload)
//   true    => user confirmed (or no results to erase)
//   false   => user cancelled
// If newCorneaId is provided and matches APP.appState.pentacam.currentCorneaId,
// no modal is shown and no results are cleared.
function confirmCorneaChange(newCorneaId) {
  return new Promise(function(resolve) {
    var currentId = APP.appState.pentacam && APP.appState.pentacam.currentCorneaId;
    if (newCorneaId != null && currentId != null && newCorneaId === currentId) {
      resolve('same');
      return;
    }
    if (!hasSimulationResults()) { resolve(true); return; }
    // Create modal overlay
    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:99999;display:flex;align-items:center;justify-content:center;';
    var box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:14px;padding:28px 32px;max-width:440px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,0.25);text-align:center;font-family:inherit;';
    box.innerHTML =
      '<div style="font-size:1.5em;margin-bottom:10px;">⚠️</div>' +
      '<div style="font-size:1.05em;font-weight:700;color:#0f3460;margin-bottom:10px;">Change cornea data?</div>' +
      '<div style="font-size:0.9em;color:#555;line-height:1.5;margin-bottom:20px;">' +
        'Simulation results already exist (through-focus, toric benefit, HOA impact, etc.).<br>' +
        'Loading new cornea data will <strong>erase all previous results</strong>.' +
      '</div>' +
      '<div style="display:flex;gap:12px;justify-content:center;">' +
        '<button id="_corneaConfirmNo" style="padding:8px 22px;border:1px solid #bbb;border-radius:8px;background:#f5f5f5;color:#555;font-size:0.9em;cursor:pointer;font-weight:600;">Cancel</button>' +
        '<button id="_corneaConfirmYes" style="padding:8px 22px;border:none;border-radius:8px;background:#c0392b;color:#fff;font-size:0.9em;cursor:pointer;font-weight:600;">Erase &amp; continue</button>' +
      '</div>';
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    document.getElementById('_corneaConfirmNo').onclick = function() { overlay.remove(); resolve(false); };
    document.getElementById('_corneaConfirmYes').onclick = function() { overlay.remove(); clearAllSimulationResults(); resolve(true); };
    overlay.addEventListener('click', function(e) { if (e.target === overlay) { overlay.remove(); resolve(false); } });
  });
}


// ════════════════════════════════════════════════════════════
// OPDScan Wavefront Support
// ════════════════════════════════════════════════════════════

function formatEyeLabel(eye) {
  if (!eye) return '?';
  const e = String(eye).trim().toUpperCase();
  if (e === 'R' || e === 'OD' || e === 'RIGHT') return 'OD';
  if (e === 'L' || e === 'OS' || e === 'LEFT') return 'OS';
  return e;
}

function normalizePatientName(raw) {
  if (!raw) return '';
  return raw.replace(/\s+/g, ' ').trim();
}

function makeOPDScanEntryLabel(entry) {
  const name = normalizePatientName(entry.patientName || '');
  const eye = formatEyeLabel(entry.eye);
  const usable = entry.usable ? '' : ' [no data]';
  return (name ? name + ' — ' : '') + eye + usable;
}

// Parse a CSV line respecting quoted fields
// ── [PHASE 4e] parseDelimitedCSVLine -> src/io/opdscanParser.js ──


// ── [PHASE 4e] parseMaybeNumber -> src/io/opdscanParser.js ──


// Find column index by header name (case-insensitive, trimmed)
function pickField(headers, name) {
  const low = name.toLowerCase().trim();
  for (let i = 0; i < headers.length; i++) {
    if (headers[i].toLowerCase().trim() === low) return i;
  }
  return -1;
}

// Infer max Zernike order from term count
function inferZernikeOrderFromTermCount(count) {
  for (let n = 0; n <= 20; n++) {
    if ((n + 1) * (n + 2) / 2 === count) return n;
  }
  // If exact match fails, find the order that contains this many terms
  for (let n = 0; n <= 20; n++) {
    if ((n + 1) * (n + 2) / 2 >= count) return n;
  }
  return 6; // default
}

/**
 * Parse OPDScan CSV text (from XLSX conversion or native CSV).
 * Returns { entries: [...] } where each entry has:
 *   id, patientName, eye, maxOrder, refPupilMm,
 *   ctCoeffs: { j: value_um }, opdCoeffs: { j: value_um },
 *   usable: boolean
 */
function hasContiguousZernikePrefix(coeffs, maxOrder, requiredOrder) {
  const need = (requiredOrder + 1) * (requiredOrder + 2) / 2;
  for (let i = 0; i < need; i++) {
    if (!Number.isFinite(coeffs[i])) return false;
  }
  return true;
}

// ── [PHASE 4e] parseOPDScanCSV -> src/io/opdscanParser.js ──


/**
 * Select an OPDScan entry as the active corneal wavefront.
 */
function selectOPDScanEntry(entryId, rerunSim) {
  const store = APP.appState.pentacam;
  const entry = store.opdscanEntries.find(e => e.id === entryId);
  if (!entry) {
    console.warn('[selectOPDScanEntry] entry not found:', entryId);
    return;
  }

  store.selectedWavefrontId = entryId;

  if (!entry.usable) {
    store.wavefront = null;
    refreshCorneaInputModeUI();
    checkReady();
    return;
  }

  store.wavefront = {
    patientName: entry.patientName,
    eye: entry.eye,
    maxOrder: entry.maxOrder,
    refPupilMm: entry.refPupilMm,
    validZoneMm: entry.validZoneMm,
    requiredOrder: entry.requiredOrder,
    ctCount: entry.ctCount,
    opdCount: entry.opdCount,
    ctCoeffs: entry.ctCoeffs,
    opdCoeffs: entry.opdCoeffs,
    coeffSource: 'ct',
    usableReason: entry.usableReason || '',
    sourceInstrument: entry.sourceInstrument || 'opdscan',
    sourceFile: entry.sourceFile || '',
    coeffType: entry.coeffType,
    refWavelengthNm: entry.refWavelengthNm || WF_REF_LAMBDA_NM_DEFAULT
  };

  store.instrument = (entry.sourceInstrument === 'scansys') ? 'scansys_wf' : (entry.sourceInstrument === 'tracey') ? 'tracey' : (entry.sourceInstrument === 'ms39') ? 'ms39' : 'opdscan';
  store.eyeSide = entry.eye || null;
  refreshCorneaInputModeUI();
  checkReady();
  renderOPDScanSelectionUI();

  try {
    plotCorneaMaps(APP.appState.pentacam.elevation || null);
  } catch (e) {
    console.warn('[selectOPDScanEntry] plotCorneaMaps error:', e);
  }
}

/**
 * Render OPDScan entry selection UI (dropdown) in the cornea panel.
 */
function renderOPDScanSelectionUI() {
  const store = APP.appState.pentacam;
  let container = document.getElementById('opdscanSelectionUI');
  if (!container) {
    const inv = document.getElementById('corneaInventory');
    if (!inv) return;
    container = document.createElement('div');
    container.id = 'opdscanSelectionUI';
    (/** @type {HTMLElement} */ (container)).style.cssText = 'margin-top:8px;padding:8px;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:6px;font-size:0.88em;';
    (/** @type {HTMLElement} */ (inv)).parentNode.insertBefore(container, (/** @type {HTMLElement} */ (inv)).nextSibling);
  }

  if (!store.opdscanEntries || store.opdscanEntries.length === 0) {
    container.style.display = 'none';
    return;
  }

  const selected = store.opdscanEntries.find(e => e.id === store.selectedWavefrontId) || store.opdscanEntries[0];
  const isScansys = selected && selected.sourceInstrument === 'scansys';
  const isMS39 = selected && selected.sourceInstrument === 'ms39';
  const headLabel = isScansys ? 'Scansys Corneal WF' : isMS39 ? 'MS39 Corneal WF' : 'OPDScan Wavefront';
  const coeffLabel = (isScansys || isMS39) ? 'Zernike' : 'CT';

  container.style.display = 'block';
  container.innerHTML = '<strong style="color:#065f46;">' + headLabel + '</strong><br>';

  if (store.opdscanEntries.length === 1) {
    const e = store.opdscanEntries[0];
    container.innerHTML += '<span>' + makeOPDScanEntryLabel(e) + '</span>';
    return;
  }

  const sel = document.createElement('select');
  sel.style.cssText = 'margin-top:4px;font-size:0.95em;padding:2px 6px;';
  for (const e of store.opdscanEntries) {
    const opt = document.createElement('option');
    opt.value = e.id;
    let txt = makeOPDScanEntryLabel(e)
      + (e.usable ? '' : ' — unusable')
      + ' — ' + coeffLabel + ' ' + e.ctCount + ' coeffs';
    if (Number.isFinite(e.validZoneMm)) txt += ' — valid ' + e.validZoneMm.toFixed(1) + ' mm';
    opt.textContent = txt;
    opt.disabled = !e.usable;
    if (e.id === store.selectedWavefrontId) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', function() {
    selectOPDScanEntry(this.value, false);
  });
  container.appendChild(sel);

  if (selected) {
    const note = document.createElement('div');
    note.style.cssText = 'margin-top:6px;color:#065f46;font-size:0.82em;';
    note.textContent = 'Order ' + selected.maxOrder
      + ' · ref pupil ' + selected.refPupilMm.toFixed(1) + ' mm'
      + (Number.isFinite(selected.validZoneMm) ? (' · valid zone ' + selected.validZoneMm.toFixed(1) + ' mm') : '')
      + ' · required order ' + selected.requiredOrder
      + (selected.usable ? '' : (' · ' + selected.usableReason));
    container.appendChild(note);
  }
}

/**
 * Update UI when OPDScan wavefront is loaded (disable cornea model select, etc.)
 */
function refreshCorneaInputModeUI() {
  const store = APP.appState.pentacam;
  const modelSel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgCorneaModel'));
  if (!modelSel) return;

  if (store && store.wavefront) {
    modelSel.disabled = true;
    modelSel.title = 'Corneal model is bypassed when using corneal wavefront data';
    return;
  }
}

/**
 * Reconstruct corneal OPD from Zernike coefficients on the simulation grid.
 * Returns { opl_um: Float64Array } compatible with corneaRaytraceOPL output.
 */
function countFiniteSparseCoeffs(coeffs) {
  if (!coeffs) return 0;
  var n = 0;
  for (var k of Object.keys(coeffs)) {
    if (Number.isFinite(coeffs[k])) n++;
  }
  return n;
}

// ── Corneal wavefront transform: single source of truth ──
// ── Instrument-aware corneal wavefront convention ──
// Each source instrument has known sign/mirror defaults.
// UI controls (cfgWFSign, cfgWFMirrorX/Y) act as manual overrides when not "auto".
function getCornealWavefrontConvention(wf) {
  var src = String((wf && wf.sourceInstrument) || '').toLowerCase();
  var defaults = {
    scansys:    { sign: -1, mirrorX: false, mirrorY: false },
    scansys_wf: { sign: -1, mirrorX: false, mirrorY: false },
    opdscan:    { sign: -1, mirrorX: false, mirrorY: false },
    tracey:     { sign: -1, mirrorX: false, mirrorY: false },
    ms39:       { sign: -1, mirrorX: false, mirrorY: false }
  };
  var d = defaults[src] || { sign: 1, mirrorX: false, mirrorY: false };

  // UI overrides: "auto" (value=0) → use instrument default
  var uiSign = parseFloat((document.getElementById('cfgWFSign') || {}).value || '0');
  var uiMirrorX = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgWFMirrorX'));
  var uiMirrorY = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgWFMirrorY'));

  return {
    sign:    uiSign !== 0 ? uiSign : d.sign,
    mirrorX: (uiMirrorX && uiMirrorX.checked) ? !d.mirrorX : d.mirrorX,
    mirrorY: (uiMirrorY && uiMirrorY.checked) ? !d.mirrorY : d.mirrorY
  };
}

function getCornealWavefrontCoeffArray(wf) {
  if (!wf) return null;
  if (wf.coeffSource === 'opd' && wf.opdCoeffs) return wf.opdCoeffs;
  return wf.ctCoeffs || null;
}

function evalCornealWavefrontAtXY(wf, x, y, modeList, convention) {
  var coeffs = getCornealWavefrontCoeffArray(wf);
  if (!coeffs) return NaN;
  var conv = convention || getCornealWavefrontConvention(wf);
  var xx = conv.mirrorX ? -x : x;
  var yy = conv.mirrorY ? -y : y;
  var refR = wf.refPupilMm / 2;
  var rho = Math.hypot(xx, yy) / refR;
  if (rho > 1.0) return NaN;
  var theta = Math.atan2(yy, xx);
  var val = 0;
  for (var j = 0; j < modeList.length; j++) {
    var c = coeffs[j];
    if (!Number.isFinite(c)) continue;
    val += c * zernikeOSA(modeList[j].n, modeList[j].m, rho, theta);
  }
  return conv.sign * val;
}

// Multi-diameter: pick smallest wavefront entry that covers requested pupil
function pickBestWavefrontEntryForPupil(entries, pupilMm) {
  var usable = (entries || []).filter(function(e) {
    return e && e.usable && Number.isFinite(e.refPupilMm);
  });
  var covering = usable.filter(function(e) {
    return e.refPupilMm + 1e-6 >= pupilMm;
  }).sort(function(a, b) { return a.refPupilMm - b.refPupilMm; });
  if (covering.length) return covering[0];
  // Fallback: largest available
  usable.sort(function(a, b) { return b.refPupilMm - a.refPupilMm; });
  return usable[0] || null;
}

// Legacy compatibility wrappers

function corneaWavefrontOPD(grid, cfg) {
  const store = APP.appState.pentacam;
  const wf = store.wavefront;
  if (!wf) throw new Error('No corneal wavefront loaded');

  const N = grid.X.length;
  const opl_um = new Float64Array(N);
  opl_um.fill(NaN);

  // Check requested pupil vs reference diameter
  const requestedDiam = Math.abs(grid.x[grid.x.length - 1] - grid.x[0]);
  if (requestedDiam > wf.refPupilMm + 0.01) {
    throw new Error(
      'Requested pupil ' + requestedDiam.toFixed(1) + ' mm exceeds wavefront reference diameter ' + wf.refPupilMm.toFixed(1) + ' mm'
    );
  }

  const modeList = buildZernikeModeList(wf.maxOrder, 0);
  const coeffs = getCornealWavefrontCoeffArray(wf);
  const expectedTerms = modeList.length;
  const availableTerms = countFiniteSparseCoeffs(coeffs || {});

  let warning = null;
  if (Number.isFinite(wf.validZoneMm) && requestedDiam > wf.validZoneMm + 0.01) {
    warning = 'Requested pupil ' + requestedDiam.toFixed(1) + ' mm exceeds valid zone ' + wf.validZoneMm.toFixed(1) + ' mm';
  }
  if (availableTerms < expectedTerms) {
    warning = (warning ? warning + ' \u00b7 ' : '') +
      'Coefficients incomplete: ' + availableTerms + '/' + expectedTerms +
      ' terms available for order ' + wf.maxOrder;
  }

  const convention = getCornealWavefrontConvention(wf);
  for (let i = 0; i < N; i++) {
    if (!grid.mask[i]) continue;
    opl_um[i] = evalCornealWavefrontAtXY(wf, grid.X[i], grid.Y[i], modeList, convention);
  }

  return { opl_um: opl_um, meanThick: NaN, maxShift_um: NaN, warning: warning };
}

/**
 * Route to the appropriate cornea OPD computation.
 */
function hasFiniteCornealOPD(opd, mask) {
  for (let i = 0; i < opd.length; i++) {
    if (mask[i] && !Number.isFinite(opd[i])) return false;
  }
  return true;
}

/**
 * Plot OPDScan cornea summary: reconstructed OPD heatmap + coefficient table.
 */
function plotOPDScanCorneaSummary(container) {
  const store = APP.appState.pentacam;
  const wf = store.wavefront;
  if (!wf) {
    container.innerHTML = '<p style="color:#888;">No corneal wavefront selected.</p>';
    return;
  }

  const sourceLabel = (wf.sourceInstrument === 'scansys') ? 'Scansys Corneal Wavefront' : (wf.sourceInstrument === 'ms39') ? 'MS39 Corneal Wavefront' : 'OPDScan Corneal Wavefront';

  container.innerHTML = '';

  const title = document.createElement('h3');
  title.style.cssText = 'margin:0 0 12px 0;color:#065f46;font-size:1.1em;';
  title.textContent = sourceLabel + ' — ' + (wf.patientName || '') + ' — ' + formatEyeLabel(wf.eye);
  container.appendChild(title);

  const info = document.createElement('div');
  info.style.cssText = 'display:grid;grid-template-columns:auto auto auto auto;gap:6px 16px;margin-bottom:16px;font-size:0.9em;';
  info.innerHTML =
    '<span style="color:#666;">Max order:</span><span><strong>' + wf.maxOrder + '</strong></span>' +
    '<span style="color:#666;">Ref. pupil:</span><span><strong>' + wf.refPupilMm.toFixed(1) + ' mm</strong></span>' +
    '<span style="color:#666;">Coefficients:</span><span><strong>' + Object.keys(getCornealWavefrontCoeffArray(wf) || {}).length + '</strong></span>' +
    '<span style="color:#666;">Source:</span><span><strong>' + ((wf.sourceInstrument === 'scansys') ? 'Scansys export' : (wf.sourceInstrument === 'ms39') ? 'MS39 export' : 'Corneal topography') + '</strong></span>' +
    (function() { var _c = getCornealWavefrontConvention(wf); return '<span style="color:#666;">Convention:</span><span><strong>sign=' + (_c.sign > 0 ? '+1' : '-1') + (_c.mirrorX ? ', mirrorX' : '') + (_c.mirrorY ? ', mirrorY' : '') + '</strong></span>'; })() +
    (Number.isFinite(wf.validZoneMm)
      ? '<span style="color:#666;">Valid zone:</span><span><strong>' + wf.validZoneMm.toFixed(1) + ' mm</strong></span>'
      : '') +
    (Number.isFinite(wf.requiredOrder)
      ? '<span style="color:#666;">Required order:</span><span><strong>' + wf.requiredOrder + '</strong></span>'
      : '') +
    (wf.usableReason
      ? '<span style="color:#666;">Status:</span><span style="color:#b45309;"><strong>' + wf.usableReason + '</strong></span>'
      : '<span style="color:#666;">Status:</span><span style="color:#059669;"><strong>OK</strong></span>');
  container.appendChild(info);

  const dispN = 128;
  const refR = wf.refPupilMm / 2;
  const modeList = buildZernikeModeList(wf.maxOrder);
  const opdGrid = [];
  const xCoords = [];
  const yCoords = [];
  const _wfConv = getCornealWavefrontConvention(wf);

  for (let iy = 0; iy < dispN; iy++) {
    const y = refR * (1 - 2 * iy / (dispN - 1));
    yCoords.push(y);
    const row = [];
    for (let ix = 0; ix < dispN; ix++) {
      const x = refR * (-1 + 2 * ix / (dispN - 1));
      if (iy === 0) xCoords.push(x);

      const v = evalCornealWavefrontAtXY(wf, x, y, modeList, _wfConv);
      row.push(Number.isFinite(v) ? v : null);
    }
    opdGrid.push(row);
  }

  const heatDiv = document.createElement('div');
  heatDiv.style.cssText = 'width:100%;max-width:500px;margin-bottom:16px;';
  container.appendChild(heatDiv);

  // GPT12-P1.4 (round-14 GPT-5.5 audit, 2026-05-08) — typeof guard.
  if (typeof PlotlyLib !== 'undefined' && PlotlyLib) {
    _safePlot(heatDiv, [{
      z: opdGrid,
      x: xCoords,
      y: yCoords,
      type: 'heatmap',
      colorscale: 'Jet',
      colorbar: { title: 'µm', titleside: 'right' },
      hovertemplate: 'x=%{x:.2f} mm<br>y=%{y:.2f} mm<br>OPD=%{z:.3f} µm<extra></extra>'
    }], {
      title: 'Corneal OPD (Zernike)',
      xaxis: { title: 'mm', scaleanchor: 'y' },
      yaxis: { title: 'mm' },
      width: 480,
      height: 420,
      margin: { l: 60, r: 20, t: 40, b: 50 }
    }, { responsive: true });
  }

  const tableTitle = document.createElement('h4');
  tableTitle.style.cssText = 'margin:16px 0 8px 0;font-size:0.95em;color:#333;';
  tableTitle.textContent = 'Zernike Coefficients';
  container.appendChild(tableTitle);

  const table = document.createElement('table');
  table.style.cssText = 'border-collapse:collapse;font-size:0.82em;';
  table.innerHTML = '<thead><tr><th style="padding:3px 8px;border-bottom:2px solid #ccc;">j</th>' +
    '<th style="padding:3px 8px;border-bottom:2px solid #ccc;">n</th>' +
    '<th style="padding:3px 8px;border-bottom:2px solid #ccc;">m</th>' +
    '<th style="padding:3px 8px;border-bottom:2px solid #ccc;">Coeff (µm)</th></tr></thead><tbody>';

  const tbody = document.createElement('tbody');
  const modeList2 = buildZernikeModeList(wf.maxOrder);
  for (let j = 0; j < modeList2.length; j++) {
    const val = wf.ctCoeffs[j];
    if (val === undefined || val === null) continue;
    const mode = modeList2[j];
    const tr = document.createElement('tr');
    const bg = Math.abs(val) > 0.3 ? '#fff3cd' : '';
    tr.style.background = bg;
    tr.innerHTML = '<td style="padding:2px 8px;text-align:center;border-bottom:1px solid #eee;">' + j + '</td>' +
      '<td style="padding:2px 8px;text-align:center;border-bottom:1px solid #eee;">' + mode.n + '</td>' +
      '<td style="padding:2px 8px;text-align:center;border-bottom:1px solid #eee;">' + (mode.m >= 0 ? '+' : '') + mode.m + '</td>' +
      '<td style="padding:2px 8px;text-align:right;border-bottom:1px solid #eee;font-family:monospace;">' + val.toFixed(4) + '</td>';
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  container.appendChild(table);
}

// Legacy globals (for backwards compatibility)
let pentacamData = null, implantData = null;

// Helper to update legacy globals from store
function syncLegacyGlobals() {
  pentacamData = APP.appState.pentacam.elevation;
  implantData = APP.appState.pentacam.implant;
}

// Detect file type by parsing the first line
function looksLikeAnterionCSV(text, filename) {
  const lower = (filename || '').toLowerCase();
  const sample = (text || '').slice(0, 4000);
  return lower.includes('anterion') ||
    (
      sample.includes('[Examination details]') &&
      sample.includes('[Map],') &&
      sample.includes('Matrix size,') &&
      sample.includes('Pixel spacing,')
    );
}

// Detect OPDScan CSV/XLSX content (must be checked before implant fallback)
function looksLikeOPDScanCSV(text, filename) {
  if (!text) return false;
  const lower = (filename || '').toLowerCase();
  const sample = text.replace(/^\uFEFF/, '').slice(0, 8000);
  // Filename hint
  if (lower.includes('opd') && (lower.includes('scan') || lower.includes('wf'))) return true;
  // Header-based detection: must have PatID + Eye + Zernike columns
  const hasPatID = /PatID/i.test(sample);
  const hasEye   = /[,\n]Eye[,\n]/i.test(sample) || /^Eye,/im.test(sample);
  const hasZernike = /Zernike_order/i.test(sample);
  const hasCT    = /CTc\d{2}/i.test(sample) || /CTzone/i.test(sample);
  return hasPatID && hasEye && hasZernike && hasCT;
}

// ═══════════════════════════════════════════════════════════════
//  MS39 SUPPORT — wavefront (CWF/AWF) & topography (Topo) CSV
// ═══════════════════════════════════════════════════════════════

/**
 * Detect whether a CSV file looks like an MS39 wavefront (CWF or AWF).
 * Format: first line "Radius;value;", subsequent lines "c(n,m);value;".
 */
function looksLikeMS39WavefrontCSV(text) {
  if (!text) return false;
  var lines = text.split(/\r?\n/);
  if (lines.length < 5) return false;
  var first = lines[0].trim();
  if (!/^Radius\s*;/i.test(first)) return false;
  var cCount = 0;
  for (var i = 1; i < Math.min(lines.length, 10); i++) {
    if (/^c\(\d+,\s*[+-]?\d+\)\s*;/.test(lines[i].trim())) cCount++;
  }
  return cCount >= 3;
}

/**
 * Detect whether a CSV file looks like an MS39 Topo export.
 */
function looksLikeMS39TopoCSV(text) {
  if (!text) return false;
  return /Patient_Last_Name\s*;/i.test(text) &&
         /Radii \[mm\]/i.test(text) &&
         /ElevationAnterior \[mm\]/i.test(text);
}

/**
 * Parse MS39 CWF/AWF Zernike coefficient file.
 * Returns an entry compatible with the OPDScan/Scansys wavefront pathway.
 */
// ── [PHASE 4e] parseMS39WavefrontCSV -> src/io/ms39Parser.js ──


/**
 * Parse MS39 Topo CSV (polar elevation data) → Pentacam-compatible Cartesian elevation grids.
 */
// ── [PHASE 4e] parseMS39TopoCSV -> src/io/ms39Parser.js ──


// ═══════════════════════════════════════════════════════════════

function detectCorneaOrImplantFileType(text, filename) {
  const lower = (filename || '').toLowerCase();

  // XLSX: check if OPDScan before defaulting to implant
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    // OPDScan XLSX is handled earlier in processUploadedFile via xlsxToCSVText
    // If we reach here, it means OPDScan detection failed → treat as implant
    return { instrument: 'implant', type: 'implant_xlsx' };
  }

  if (!text || text.trim().length === 0) {
    return { instrument: null, type: 'unknown' };
  }

  // MS39 wavefront (CWF / AWF Zernike coefficients)
  if (looksLikeMS39WavefrontCSV(text)) {
    return { instrument: 'ms39', type: 'ms39_wavefront' };
  }

  // MS39 topography (polar elevation)
  if (looksLikeMS39TopoCSV(text)) {
    return { instrument: 'ms39', type: 'ms39_topo' };
  }

  // OPDScan CSV
  if (looksLikeOPDScanCSV(text, filename)) {
    return { instrument: 'opdscan', type: 'opdscan_wavefront' };
  }

  // JSON implant
  if (lower.endsWith('.json')) {
    return { instrument: 'implant', type: 'implant' };
  }

  // Anterion bundle CSV
  if (looksLikeAnterionCSV(text, filename)) {
    return { instrument: 'anterion', type: 'anterion_bundle' };
  }

  // Existing Pentacam logic
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { instrument: null, type: 'unknown' };

  const firstLine = lines[0];
  const hasComma = firstLine.includes(',');
  const hasSemicolon = firstLine.includes(';');

  if (hasComma && !hasSemicolon) {
    return { instrument: 'implant', type: 'implant' };
  }

  if (!hasSemicolon) {
    return { instrument: null, type: 'unknown' };
  }

  const firstCell = firstLine.split(';')[0].trim();

  if (firstCell === '') {
    return { instrument: 'pentacam', type: 'pachymetry' };
  }

  if (firstCell.startsWith('ELEVATION RELATIVE BFS')) {
    return { instrument: 'pentacam', type: 'elevation_bfs' };
  }

  if (firstCell === 'FRONT') {
    if (text.includes('TANGENTIAL FRONT') || text.includes('TANGENTIAL BACK')) {
      return { instrument: 'pentacam', type: 'curvature' };
    }
    return { instrument: 'pentacam', type: 'elevation' };
  }

  return { instrument: null, type: 'unknown' };
}

// Parse a generic matrix (semicolon-separated)
// ── [PHASE 4f] parsers cartes corneennes -> src/io/corneaMapsParser.js ──


// ── Anterion CSV parser ──────────────────────────────────────────

// ── [PHASE 4e] parseAnterionNumber -> src/io/anterionParser.js ──


// ── [PHASE 4e] parseAnterionAxisCell -> src/io/anterionParser.js ──


function convertGridUmToMm(gridUm) {
  const z = new Float64Array(gridUm.z.length);
  for (let i = 0; i < z.length; i++) {
    z[i] = Number.isFinite(gridUm.z[i]) ? gridUm.z[i] / 1000 : NaN;
  }
  return attachUniformGridMeta({
    x: gridUm.x,
    y: gridUm.y,
    z,
    nx: gridUm.nx,
    ny: gridUm.ny
  });
}

function subtractGridUmToMm(backUm, frontUm) {
  if (!backUm || !frontUm) throw new Error('Missing Anterion front/back raw elevation');
  if (backUm.nx !== frontUm.nx || backUm.ny !== frontUm.ny) {
    throw new Error('Anterion front/back raw elevation grids are not compatible');
  }

  const z = new Float64Array(backUm.z.length);
  for (let i = 0; i < z.length; i++) {
    const b = backUm.z[i];
    const f = frontUm.z[i];
    z[i] = (Number.isFinite(b) && Number.isFinite(f)) ? (b - f) / 1000 : NaN;
  }

  return attachUniformGridMeta({
    x: backUm.x,
    y: backUm.y,
    z,
    nx: backUm.nx,
    ny: backUm.ny
  });
}

// ── Vendor-neutral raw-surface QC helpers ─────────────────────────────────
function sameGridGeometry(a, b, tol) {
  tol = tol || 1e-9;
  if (!a || !b) return false;
  if (a.nx !== b.nx || a.ny !== b.ny) return false;
  if (a.x.length !== b.x.length || a.y.length !== b.y.length) return false;
  for (let i = 0; i < a.x.length; i++) {
    if (Math.abs(a.x[i] - b.x[i]) > tol) return false;
  }
  for (let i = 0; i < a.y.length; i++) {
    if (Math.abs(a.y[i] - b.y[i]) > tol) return false;
  }
  return true;
}

function nearestGridCenterIndex(grid) {
  let bestIdx = -1;
  let bestR2 = Infinity;
  for (let iy = 0; iy < grid.ny; iy++) {
    for (let ix = 0; ix < grid.nx; ix++) {
      const idx = iy * grid.nx + ix;
      const zv = grid.z[idx];
      if (!Number.isFinite(zv)) continue;
      const r2 = grid.x[ix] * grid.x[ix] + grid.y[iy] * grid.y[iy];
      if (r2 < bestR2) {
        bestR2 = r2;
        bestIdx = idx;
      }
    }
  }
  return bestIdx;
}

function percentileFinite(arr, q) {
  const vals = [];
  for (let i = 0; i < arr.length; i++) {
    if (Number.isFinite(arr[i])) vals.push(arr[i]);
  }
  if (!vals.length) return NaN;
  vals.sort((a, b) => a - b);
  const pos = (vals.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return vals[lo];
  const t = pos - lo;
  return vals[lo] * (1 - t) + vals[hi] * t;
}

function computeRawGapVsPachyQC(frontMm, backMm, pachyUm, radiusMaxMm) {
  radiusMaxMm = Number.isFinite(radiusMaxMm) ? radiusMaxMm : 3.0;
  if (!frontMm || !backMm || !pachyUm) return null;
  if (!sameGridGeometry(frontMm, backMm) || !sameGridGeometry(frontMm, pachyUm)) return null;

  const absDelta = [];
  let n = 0;
  let sumGap = 0;
  let sumPachy = 0;
  let sumDelta = 0;

  for (let iy = 0; iy < frontMm.ny; iy++) {
    const y = frontMm.y[iy];
    for (let ix = 0; ix < frontMm.nx; ix++) {
      const x = frontMm.x[ix];
      if (Math.hypot(x, y) > radiusMaxMm) continue;

      const idx = iy * frontMm.nx + ix;
      const fv = frontMm.z[idx];
      const bv = backMm.z[idx];
      const pv = pachyUm.z[idx];

      if (!Number.isFinite(fv) || !Number.isFinite(bv) || !Number.isFinite(pv)) continue;

      const gapUm = (bv - fv) * 1000.0;
      const deltaUm = gapUm - pv;

      absDelta.push(Math.abs(deltaUm));
      sumGap += gapUm;
      sumPachy += pv;
      sumDelta += deltaUm;
      n++;
    }
  }

  const cIdx = nearestGridCenterIndex(frontMm);
  let centerGapUm = NaN;
  let centerPachyUm = NaN;

  if (
    cIdx >= 0 &&
    Number.isFinite(frontMm.z[cIdx]) &&
    Number.isFinite(backMm.z[cIdx])
  ) {
    centerGapUm = (backMm.z[cIdx] - frontMm.z[cIdx]) * 1000.0;
    if (Number.isFinite(pachyUm.z[cIdx])) centerPachyUm = pachyUm.z[cIdx];
  }

  return {
    n,
    zoneMm: radiusMaxMm,
    centerGapUm,
    centerPachyUm,
    centerDeltaUm:
      (Number.isFinite(centerGapUm) && Number.isFinite(centerPachyUm))
        ? (centerGapUm - centerPachyUm)
        : NaN,
    meanGapUm: n ? (sumGap / n) : NaN,
    meanPachyUm: n ? (sumPachy / n) : NaN,
    meanDeltaUm: n ? (sumDelta / n) : NaN,
    medianAbsDeltaUm: percentileFinite(absDelta, 0.50),
    p95AbsDeltaUm: percentileFinite(absDelta, 0.95)
  };
}

function buildAbsoluteSurfaceBundleFromRawUm(frontUm, backUm, pachyUm, instrumentName) {
  if (!frontUm || !backUm) {
    throw new Error((instrumentName || 'Vendor') + ': missing raw front/back elevation');
  }
  if (!sameGridGeometry(frontUm, backUm)) {
    throw new Error((instrumentName || 'Vendor') + ': raw front/back grids are not compatible');
  }

  const front = convertGridUmToMm(frontUm);
  const back = convertGridUmToMm(backUm);
  const backRelFront = subtractGridUmToMm(backUm, frontUm);
  const qc = computeRawGapVsPachyQC(front, back, pachyUm, 3.0);

  return {
    front,
    back,
    backRelFront,
    qc,
    source: 'raw'
  };
}

// ── [PHASE 4e] parseAnterionMapSection -> src/io/anterionParser.js ──


// ── [PHASE 4e] parseAnterionCSV -> src/io/anterionParser.js ──


// Update file inventory display
function updateFileInventory() {
  // Cornea inventory
  const corneaInv = /** @type {HTMLElement|null} */ (document.getElementById('corneaInventory'));
  const corneaFiles = APP.appState.pentacam.files.filter(f => f.type !== 'implant');
  if (corneaInv) {
    if (corneaFiles.length === 0) {
      corneaInv.style.display = 'none';
    } else {
      corneaInv.style.display = 'block';
      corneaInv.innerHTML = '<strong style="font-size:0.9em;color:#444;">Loaded cornea files:</strong>';
      for (const file of corneaFiles) {
        const badge = `<span class="file-badge ${file.type}">${file.type.replace(/_/g, ' ')}</span>`;
        const item = document.createElement('div');
        item.className = `file-item ${file.type}`;
        // GPT17-P1.1 (round-19 GPT-5.5 audit, 2026-05-08) — escape
        // file.name. A malicious filename like
        // `'><img src=x onerror=alert(1)>.csv` would execute JS via
        // innerHTML.
        var _escName = (typeof escapeHtml === 'function') ? escapeHtml(file.name) : String(file.name);
        item.innerHTML = `${badge} <span>${_escName}</span>`;
        corneaInv.appendChild(item);
      }
    }
  }

  // Implant inventory: delegate to updateImplantInventory() which preserves checkboxes
  if (typeof updateImplantInventory === 'function') {
    updateImplantInventory();
  }
}

// Helper: finalize file import with common tail (push to array, sync, inventory, check ready)
function _finalizeFileImport(fileRecord) {
  APP.appState.pentacam.files.push(fileRecord);
  syncLegacyGlobals();
  updateFileInventory();
  checkReady();
}

// Sub-handler: Scansys elevation XLSX
function _processScansysElevation(file, arrayBuffer) {
  // GPT16-P0.1 (round-18 GPT-5.5 audit, 2026-05-08) — order matters :
  // clearCorneaDataFields() resets importStatus to null, so it MUST
  // run BEFORE beginCorneaImport() opens the new transaction.
  // Round 18 reproduced live a wrong-answer hazard with the old
  // begin→clear→assign→throw order : clearCorneaDataFields() wiped
  // the 'pending' status, so a downstream throw (e.g. in
  // addGradientsToSurf) was not caught by the failCorneaImport gate
  // (which checks importStatus === 'pending'). The result :
  // partially-assigned APP.appState.pentacam.elevation, no
  // failed/pending status, Run clickable.
  clearCorneaDataFields();
  beginCorneaImport(file, 'scansys');
  const sc = parseScansysElevationXLSX(arrayBuffer, file.name);
  APP.appState.pentacam.instrument = 'scansys';
  APP.appState.pentacam.metadata = sc.metadata;
  APP.appState.pentacam.elevation = sc.elevation;
  APP.appState.pentacam.elevationBFS = sc.elevationBFS;
  APP.appState.pentacam.curvature = sc.curvature;
  APP.appState.pentacam.pachymetry = sc.pachymetry;
  markCorneaPrimaryAssigned('scansys');   // RQ-P0-02 audit Round 16
  addGradientsToSurf(APP.appState.pentacam.elevation.front);
  addGradientsToSurf(APP.appState.pentacam.elevation.back);
  // GPT15-P1.1 (round-17) — commit Scansys elevation import lifecycle.
  commitCorneaImport(file, 'scansys');
  _finalizeFileImport({ name: file.name, type: 'scansys_elevation', instrument: 'scansys', status: 'ok' });
  try { plotCorneaMaps(APP.appState.pentacam.elevation); } catch (e) {
    // B5 (audit 2026-05-06) — log but don't fail the whole Scansys import
    // when the cornea-map plot crashes ; the data is still loaded.
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[Scansys] plotCorneaMaps error:', e && e.message);
    }
  }
}

// Sub-handler: Scansys wavefront XLSX
function _processScansysWavefront(file, arrayBuffer) {
  // GPT16-P0.1 (round-18) — clear before begin (see _processScansysElevation).
  clearCorneaDataFields();
  beginCorneaImport(file, 'scansys');
  const parsed = parseScansysWavefrontXLSX(arrayBuffer, file.name);
  APP.appState.pentacam.instrument = 'scansys_wf';
  APP.appState.pentacam.metadata = { sourceFile: file.name };
  APP.appState.pentacam.opdscanEntries = parsed.entries;
  const firstUsable = parsed.entries.find(function(e) { return e.usable; }) || null;
  if (firstUsable) {
    selectOPDScanEntry(firstUsable.id, false);
  } else {
    APP.appState.pentacam.wavefront = null;
    APP.appState.pentacam.selectedWavefrontId = null;
    refreshCorneaInputModeUI();
  }
  // GPT15-P1.1 (round-17) — commit Scansys wavefront import lifecycle.
  commitCorneaImport(file, 'scansys');
  _finalizeFileImport({ name: file.name, type: 'scansys_wavefront', instrument: 'scansys_wf', status: firstUsable ? 'ok' : 'warning' });
  if (!firstUsable) {
    notifyWarning('Scansys wavefront workbook loaded, but no usable Zernike rows were found.');
  }
}

// Sub-handler: OPDScan from XLSX (converted to CSV text)
function _processOPDScanFromXLSX(file, arrayBuffer, xlsxCsvText) {
  // GPT16-P0.1 (round-18) — clear before begin (see _processScansysElevation).
  clearCorneaDataFields();
  beginCorneaImport(file, 'opdscan');
  const parsed = parseOPDScanCSV(xlsxCsvText, file.name);
  APP.appState.pentacam.instrument = 'opdscan';
  APP.appState.pentacam.metadata = { sourceFile: file.name };
  APP.appState.pentacam.opdscanEntries = parsed.entries;
  const firstUsable = parsed.entries.find(function(e) { return e.usable; }) || null;
  if (firstUsable) {
    selectOPDScanEntry(firstUsable.id, false);
  } else {
    APP.appState.pentacam.wavefront = null;
    APP.appState.pentacam.selectedWavefrontId = null;
    refreshCorneaInputModeUI();
  }
  // GPT15-P1.1 (round-17) — commit OPDScan-from-XLSX import lifecycle.
  commitCorneaImport(file, 'opdscan');
  _finalizeFileImport({
    name: file.name,
    type: 'opdscan_wavefront',
    instrument: 'opdscan',
    status: firstUsable ? 'ok' : 'warning'
  });
  if (!firstUsable) {
    notifyWarning('OPDScan XLSX loaded, but no usable CT coefficients were found in this file.');
  }
}

// Sub-handler: Implant file (XLSX or CSV/JSON)
function _processImplantFile(file, text, arrayBuffer, det) {
  let parsed;

  if (det.type === 'implant_xlsx') {
    try {
      parsed = parseImplantXLSX(arrayBuffer);
    } catch (xlsxErr) {
      console.error('[processUploadedFile] parseImplantXLSX failed for', file.name, ':', xlsxErr.message);
      // Try fallback: convert to CSV and parse as CSV implant
      const csvFallback = xlsxToCSVText(arrayBuffer);
      if (csvFallback) {
        // dbg('[processUploadedFile] Trying CSV fallback for XLSX implant...');
        parsed = parseImplantCSV(csvFallback);
      } else {
        throw xlsxErr;
      }
    }
  } else {
    // CSV or JSON
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.json')) {
      parsed = parseImplantJSON(text);
    } else {
      parsed = parseImplantCSV(text);
    }
  }

  const entry = addImplantToStore(parsed, file.name);
  if (!entry) return; // max reached
  entry.sizeBytes = file.size;

  _finalizeFileImport({
    name: file.name,
    type: 'implant',
    instrument: 'implant',
    implantId: entry.id,
    status: 'ok'
  });
  updateImplantInventory();
}

// Sub-handler: OPDScan CSV text format
function _processOPDScanCSVFile(file, text) {
  // GPT16-P0.1 (round-18) — clear before begin (see _processScansysElevation).
  clearCorneaDataFields();
  beginCorneaImport(file, 'opdscan');
  const parsed = parseOPDScanCSV(text, file.name);
  APP.appState.pentacam.instrument = 'opdscan';
  APP.appState.pentacam.metadata = { sourceFile: file.name };
  APP.appState.pentacam.opdscanEntries = parsed.entries;
  const firstUsable = parsed.entries.find(function(e) { return e.usable; }) || null;
  if (firstUsable) {
    selectOPDScanEntry(firstUsable.id, false);
    markCorneaPrimaryAssigned('opdscan');   // RQ-P0-02
  } else {
    APP.appState.pentacam.wavefront = null;
    APP.appState.pentacam.selectedWavefrontId = null;
    refreshCorneaInputModeUI();
  }
  // GPT15-P1.1 (round-17) — commit OPDScan-CSV import lifecycle.
  commitCorneaImport(file, 'opdscan');
  _finalizeFileImport({
    name: file.name,
    type: 'opdscan_wavefront',
    instrument: 'opdscan',
    status: firstUsable ? 'ok' : 'warning'
  });
  if (!firstUsable) {
    notifyWarning('OPDScan file loaded, but no usable CT coefficients were found.');
  }
}

// Sub-handler: MS39 wavefront or topo (incremental mode)
function _processMS39File(file, text, det) {
  // Only clear if switching FROM another instrument
  if (APP.appState.pentacam.instrument && APP.appState.pentacam.instrument !== 'ms39') {
    clearCorneaDataFields();
  }
  APP.appState.pentacam.instrument = 'ms39';

  // GPT14-P0.1 + GPT15-P1.1 (rounds 16/17 GPT-5.5 audit) —
  // transactional import via the shared lifecycle helpers.
  beginCorneaImport(file, 'ms39');

  if (det.type === 'ms39_wavefront') {
    const ms39wf = parseMS39WavefrontCSV(text, file.name);

    if (!APP.appState.pentacam.metadata) APP.appState.pentacam.metadata = {};
    APP.appState.pentacam.metadata.sourceFile = file.name;
    APP.appState.pentacam.metadata.eye = ms39wf.eye;
    APP.appState.pentacam.metadata.patient = ms39wf.patientName;
    APP.appState.pentacam.opdscanEntries = [ms39wf];

    if (ms39wf.usable) {
      APP.appState.pentacam.wavefront = {
        patientName: ms39wf.patientName,
        eye: ms39wf.eye,
        maxOrder: ms39wf.maxOrder,
        refPupilMm: ms39wf.refPupilMm,
        validZoneMm: ms39wf.validZoneMm,
        ctCoeffs: ms39wf.ctCoeffs,
        opdCoeffs: ms39wf.opdCoeffs,
        coeffSource: 'ct',
        ctCount: ms39wf.ctCount,
        opdCount: ms39wf.opdCount,
        usableReason: '',
        sourceInstrument: 'ms39',
        coeffType: ms39wf.coeffType,
        refWavelengthNm: WF_REF_LAMBDA_NM_DEFAULT
      };
      APP.appState.pentacam.selectedWavefrontId = ms39wf.id;
      markCorneaPrimaryAssigned('ms39_wavefront');   // RQ-P0-02
    }

    _finalizeFileImport({
      name: file.name,
      type: 'ms39_wavefront',
      instrument: 'ms39',
      status: ms39wf.usable ? 'ok' : 'warning'
    });
  } else if (det.type === 'ms39_topo') {
    const ms39t = parseMS39TopoCSV(text, file.name);

    if (!APP.appState.pentacam.metadata) APP.appState.pentacam.metadata = {};
    Object.assign(APP.appState.pentacam.metadata, ms39t.metadata);
    APP.appState.pentacam.elevation = ms39t.elevation;
    markCorneaPrimaryAssigned('ms39_topo');   // RQ-P0-02

    if (ms39t.elevation && ms39t.elevation.front) {
      addGradientsToSurf(ms39t.elevation.front);
    }
    if (ms39t.elevation && ms39t.elevation.backRelFront) {
      addGradientsToSurf(ms39t.elevation.backRelFront);
    }
    if (ms39t.elevation && ms39t.elevation.back) {
      addGradientsToSurf(ms39t.elevation.back);
    }

    // Use native curvature maps from MS39 (sagittal, tangential, TCRP)
    if (ms39t.curvature && (ms39t.curvature.sagFront || ms39t.curvature.tanFront || ms39t.curvature.tcrp)) {
      APP.appState.pentacam.curvature = ms39t.curvature;
      /* [log removed] */
    }

    // Use native pachymetry from ElevationStromal
    if (ms39t.pachymetry) {
      APP.appState.pentacam.pachymetry = ms39t.pachymetry;
      /* [log removed] */
    }

    _finalizeFileImport({
      name: file.name,
      type: 'ms39_topo',
      instrument: 'ms39',
      status: 'ok'
    });
  }

  // GPT14-P0.1 + GPT15-P1.1 (rounds 16/17) — commit the import.
  commitCorneaImport(file, 'ms39');

  syncLegacyGlobals();
  updateFileInventory();
  refreshCorneaInputModeUI();
  checkReady();

  // Render maps: prefer elevation maps when available, wavefront summary otherwise
  try {
    if (APP.appState.pentacam.elevation) {
      plotCorneaMaps(APP.appState.pentacam.elevation);
    } else {
      plotCorneaMaps(null);
    }
  } catch (e) { console.warn('[MS39] plotCorneaMaps error:', e); }
}

// Sub-handler: Anterion single-bundle mode
function _processAnterionFile(file, text) {
  // GPT15-P1.1 + GPT16-P0.1 (rounds 17/18) — clear before begin so
  // the lifecycle reset in clearCorneaDataFields doesn't wipe the
  // 'pending' status set by beginCorneaImport.
  clearCorneaDataFields();
  beginCorneaImport(file, 'anterion');
  const ant = parseAnterionCSV(text);
  APP.appState.pentacam.instrument = 'anterion';
  APP.appState.pentacam.metadata = ant.metadata;
  APP.appState.pentacam.elevation = ant.elevation;
  markCorneaPrimaryAssigned('anterion');   // RQ-P0-02
  APP.appState.pentacam.elevationBFS = ant.elevationBFS;
  APP.appState.pentacam.curvature = ant.curvature;
  APP.appState.pentacam.pachymetry = ant.pachymetry;
  APP.appState.pentacam.anterionMaps = ant.maps;

  APP.appState.pentacam.importDiagnostics = APP.appState.pentacam.importDiagnostics || {};
  APP.appState.pentacam.importDiagnostics.anterion = ant.diagnostics || null;
  APP.appState.pentacam.elevationSource = ant.elevationSource || 'none';

  if (ant.diagnostics && ant.diagnostics.warning) {
    console.warn('[Anterion]', ant.diagnostics.warning);
  }

  if (APP.appState.pentacam.elevation) {
    addGradientsToSurf(APP.appState.pentacam.elevation.front);
    addGradientsToSurf(APP.appState.pentacam.elevation.backRelFront);
  }

  // GPT15-P1.1 (round-17) — commit Anterion import lifecycle.
  commitCorneaImport(file, 'anterion');
  _finalizeFileImport({
    name: file.name,
    type: 'anterion_bundle',
    instrument: 'anterion',
    status: 'ok'
  });
}

// Sub-handler: Pentacam incremental mode
function _processPentacamFile(file, text, det) {
  if (APP.appState.pentacam.instrument && APP.appState.pentacam.instrument !== 'pentacam') {
    clearCorneaDataFields();
  }
  if (!APP.appState.pentacam.instrument) {
    APP.appState.pentacam.instrument = 'pentacam';
  }

  // GPT14-P0.1 + GPT15-P1.1 (rounds 16/17 GPT-5.5 audit) —
  // transactional import via the shared lifecycle helpers.
  //
  // R294 P0 fix (2026-06-09, GPT audit) — Pentacam multi-file workflow
  // was broken : auxiliary CUR/BFS/PAC files called beginCorneaImport()
  // which reset session to pending and cleared _primaryAssignedThisBegin,
  // then commitCorneaImport() refused because no primary was assigned —
  // importStatus stayed 'pending' forever after a valid ELE + any aux file.
  // Fix : only ELE (`elevation`) opens/closes the session.
  var isPrimaryPentacam = (det && det.type === 'elevation');
  if (isPrimaryPentacam) {
    beginCorneaImport(file, 'pentacam');
  }

  switch (det.type) {
    case 'elevation':
      APP.appState.pentacam.elevation = parsePentacamCSV(text);
      markCorneaPrimaryAssigned('pentacam_elevation');   // RQ-P0-02
      addGradientsToSurf(APP.appState.pentacam.elevation.front);
      addGradientsToSurf(APP.appState.pentacam.elevation.backRelFront);

      // Round 41 (2026-05-22) — Promote auto-detected eye side from the
      // parser (Eye;OD;/Eye;OS; row in the CSV header) onto the pentacam
      // store BEFORE the pupil-offset autofill gate below. Without this,
      // APP.appState.pentacam.eyeSide stays null and the autofill is
      // permanently blocked even though the file carries the laterality.
      // Filename fallback (_OD_/_OS_) covers anonymised exports that
      // stripped the patient header.
      (function _autoSetEyeSide() {
        try {
          var parsedSide = APP.appState.pentacam.elevation
            && APP.appState.pentacam.elevation.eyeSide;
          // Filename fallback if the inside label was absent.
          if (!parsedSide && file && file.name) {
            var fn = String(file.name).toUpperCase();
            if (/(^|[^A-Z])OD([^A-Z]|$)/.test(fn))      parsedSide = 'OD';
            else if (/(^|[^A-Z])OS([^A-Z]|$)/.test(fn)) parsedSide = 'OS';
          }
          if (parsedSide) {
            var currentSide = APP.appState.pentacam.eyeSide;
            if (!currentSide) {
              APP.appState.pentacam.eyeSide = parsedSide;
              if (console && console.info) {
                console.info('[Pentacam] eye side auto-detected from CSV : ' + parsedSide
                  + ' — apex→pupil offset autofill enabled.');
              }
            } else if (String(currentSide).toUpperCase() !== parsedSide) {
              if (console && console.warn) {
                console.warn('[Pentacam] eye side mismatch — store="'
                  + currentSide + '", file="' + parsedSide
                  + '". Keeping the store value; verify the file is for the right eye.');
              }
            }
          }
        } catch (eES) {
          if (console && console.warn) {
            console.warn('[Pentacam] eye-side auto-detect failed:', eES && eES.message);
          }
        }
      })();

      // Round 38 — push Pentacam biometry (ACD/WTW/AL/LT) into the Toric
      // Optimizer panel + onto the elevation record so the Gatinel ELP
      // predictor can use them. Mirrors AstigLab R33b.
      (function pushPentacamBiometryToToricOptimizer(text) {
        if (typeof extractPentacamBiometryFromText !== 'function') return;
        try {
          var bio = extractPentacamBiometryFromText(text);
          if (typeof APP !== 'undefined' && APP.appState && APP.appState.pentacam) {
            var elev = APP.appState.pentacam.elevation || APP.appState.pentacam;
            if (elev) {
              if (bio.ACD_mm != null) elev.ACD_mm = bio.ACD_mm;
              if (bio.WTW_mm != null) elev.WTW_mm = bio.WTW_mm;
              if (bio.AL_mm  != null) elev.AL_mm  = bio.AL_mm;
              if (bio.LT_mm  != null) elev.LT_mm  = bio.LT_mm;
            }
          }
          setTimeout(function () {
            function setVal(id, val, decimals) {
              var el = document.getElementById(id);
              if (el && val != null && Number.isFinite(+val)) {
                el.value = (+val).toFixed(decimals);
                try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
              }
            }
            setVal('toricACD', bio.ACD_mm, 2);
            setVal('toricWTW', bio.WTW_mm, 2);
            setVal('toricAL',  bio.AL_mm,  2);
            if (window.toricOptimizerTab && typeof window.toricOptimizerTab._pullBiometryFromLoadedCornea === 'function') {
              window.toricOptimizerTab._pullBiometryFromLoadedCornea(true);
            }
            try { document.dispatchEvent(new CustomEvent('aiolsci:cornea-changed', { detail: { source: 'pentacam-biometry-push' } })); } catch (_) {}
          }, 50);
        } catch (e) {
          if (console && console.warn) console.warn('[Pentacam] biometry push failed:', e && e.message);
        }
      })(text);
      // B9 (audit 2026-05-06) — auto-populate the apex→pupil offset
      // inputs when the Pentacam export carried them. We DO NOT clobber
      // values the user has typed in manually : only fill empty inputs.
      // This way clinical workflows keep override capability.
      if (APP.appState.pentacam.elevation.pupilOffset) {
        var _autofillBlocked = false;
        try {
          var po = APP.appState.pentacam.elevation.pupilOffset;
          // R75 correction of the legacy B9 block.  Pentacam exports the
          // offset in the native raw grid where +X = patient-right for both
          // eyes.  The UI fields cfgApexPupilOffset{X,Y} and
          // cfgPupilCenter{X,Y} feed corneal-grid sampling, so they must keep
          // this raw value unchanged.  OD/OS laterality is only used to derive
          // an eye-frame diagnostic copy (+X = temporal), not to write the
          // optical sampling inputs.
          var eyeSide = (APP.appState.pentacam && APP.appState.pentacam.eyeSide)
                      ? String(APP.appState.pentacam.eyeSide).toUpperCase()
                      : null;
          var dxFinal = po.dx;
          var dyFinal = po.dy;
          var sideTag = '';
          // R75: these UI fields are raw corneal-grid sampling offsets,
          // not eye-frame temporal coordinates.  Therefore there is no OS
          // sign flip and no need to block autofill when OD/OS is unknown.
          // Eye side is only used for diagnostics / physiologic pose.
          if (eyeSide === 'OS' || eyeSide === 'L' || eyeSide === 'LEFT') {
            sideTag = ' [OS raw-grid; eye-frame diagnostic would flip]';
          } else if (eyeSide === 'OD' || eyeSide === 'R' || eyeSide === 'RIGHT') {
            sideTag = ' [OD raw-grid]';
          } else {
            sideTag = ' [raw-grid; eye side unknown]';
          }
          try {
            APP.appState.pentacam.elevation.pupilOffset_grid_mm = { dx: dxFinal, dy: dyFinal, source: po.source || 'pentacam' };
            APP.appState.pentacam.elevation.pupilOffset_eye_mm = {
              dx: (eyeSide === 'OS' || eyeSide === 'L' || eyeSide === 'LEFT') ? -po.dx : po.dx,
              dy: po.dy,
              signFlippedForOS: (eyeSide === 'OS' || eyeSide === 'L' || eyeSide === 'LEFT'),
              eyeSideKnown: !!eyeSide
            };
            if (APP.appState.pentacam.elevation.pupilOffsetPending) delete APP.appState.pentacam.elevation.pupilOffsetPending;
          } catch (_) {}
          if (!_autofillBlocked) {
            function _legacyIsAutoOrZero(el) {
              if (!el) return false;
              var n = parseFloat(String(el.value || '').replace(',', '.'));
              var zeroish = (!el.value || Number.isFinite(n) && Math.abs(n) < 1e-6);
              var auto = !!(el.dataset && el.dataset.aiolsciPupilAuto === 'pentacam');
              return zeroish || auto;
            }
            function _legacyWriteAuto(id, val) {
              var el = document.getElementById(id);
              if (!el || !Number.isFinite(+val) || !_legacyIsAutoOrZero(el)) return false;
              el.value = (+val).toFixed(3);
              try {
                if (el.dataset) {
                  el.dataset.aiolsciPupilAuto = 'pentacam';
                  el.dataset.aiolsciPupilAutoValue = String(val);
                }
              } catch (_) {}
              try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
              try { el.dispatchEvent(new Event('input',  { bubbles: true })); } catch (_) {}
              return true;
            }
            _legacyWriteAuto('cfgApexPupilOffsetX', dxFinal);
            _legacyWriteAuto('cfgApexPupilOffsetY', dyFinal);
            _legacyWriteAuto('cfgPupilCenterX',     dxFinal);
            _legacyWriteAuto('cfgPupilCenterY',     dyFinal);
            if (typeof console !== 'undefined' && console.info) {
              console.info('[Pentacam R75] auto-filled RAW apex→pupil offset : '
                         + 'dx=' + dxFinal.toFixed(3) + ' mm, dy=' + dyFinal.toFixed(3)
                         + ' mm' + sideTag);
            }
          }
        } catch (e) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[Pentacam] auto-fill of pupil offset failed:', e && e.message);
          }
        }
      }
      break;
    case 'elevation_bfs':
      APP.appState.pentacam.elevationBFS = parseElevationBFS(text);
      break;
    case 'curvature':
      APP.appState.pentacam.curvature = parseCurvatureCSV(text);
      break;
    case 'pachymetry':
      APP.appState.pentacam.pachymetry = parsePachymetryCSV(text);
      break;
    default:
      throw new Error(`Unsupported Pentacam file: ${file.name}`);
  }

  // Round 42 (2026-05-22) — UNIVERSAL pupil-offset + eye-side autofill.
  //
  // The legacy B9 autofill block in case 'elevation' has known limitations:
  //   (a) Only runs for ELE.csv files (NOT for CUR.csv even though CUR also
  //       contains the [PUPIL] block).
  //   (b) Requires the canonical input to read exactly "0" / "0.0" — fails
  //       when the bridge has normalised it to "0.00".
  //   (c) Hard-fails silently if any of the wiring is off.
  //
  // This post-switch block runs for EVERY Pentacam file type, re-extracts the
  // pupil offset and eye side directly from the file text, and writes the
  // values into both the canonical inputs (cfgApexPupilOffsetX/Y) AND the
  // new prominent inputs (cfgPupilCenterX/Y) — bypassing any bridge race
  // condition. Idempotent: only overwrites when the inputs are still at
  // their default (zero-equivalent) value.
  (function _universalPupilAndEyeAutofill() {
    // R42b — unconditional entry log so we know the IIFE actually runs.
    if (typeof console !== 'undefined' && console.info) {
      console.info('[Pentacam R42] universal autofill IIFE START — file=' + (file && file.name)
        + ', det.type=' + (det && det.type));
    }
    try {
      // 1. Eye side (filename + parser).
      var sideParser = (APP.appState.pentacam.elevation && APP.appState.pentacam.elevation.eyeSide) || null;
      var sideFile = null;
      if (file && file.name) {
        var fn = String(file.name).toUpperCase();
        if (/(^|[^A-Z])OD([^A-Z]|$)/.test(fn))      sideFile = 'OD';
        else if (/(^|[^A-Z])OS([^A-Z]|$)/.test(fn)) sideFile = 'OS';
      }
      var eyeSide = sideParser || sideFile || APP.appState.pentacam.eyeSide || null;
      if (eyeSide && !APP.appState.pentacam.eyeSide) {
        APP.appState.pentacam.eyeSide = eyeSide;
      }

      // 2. Pupil offset (re-extract from raw text so it works for ELE / CUR /
      //    BFS / PAC alike — the [PUPIL] block is present in all of them).
      var po = (APP.appState.pentacam.elevation && APP.appState.pentacam.elevation.pupilOffset) || null;
      if (!po && typeof _extractPupilOffset === 'function') {
        try { po = _extractPupilOffset(text.split(/\r?\n/)); } catch (_) { po = null; }
      }

      // 3. R75 raw-grid autofill.  These fields are consumed by
      //    corneaPhaseScreenOPD() to sample the raw elevation grid, so OS must
      //    NOT be sign-flipped here.  Laterality only affects eye-frame
      //    diagnostics / physiologic pose.
      if (po) {
        var dxFinal = po.dx;
        var dyFinal = po.dy;
        var isOS = (eyeSide === 'OS' || eyeSide === 'L' || eyeSide === 'LEFT');

        try {
          var elevStore = (APP.appState.pentacam && APP.appState.pentacam.elevation) || APP.appState.pentacam;
          if (elevStore) {
            elevStore.pupilOffset_grid_mm = { dx: dxFinal, dy: dyFinal, source: po.source || 'pentacam' };
            elevStore.pupilOffset_eye_mm = { dx: isOS ? -po.dx : po.dx, dy: po.dy, signFlippedForOS: isOS, eyeSideKnown: !!eyeSide };
            if (elevStore.pupilOffsetPending) delete elevStore.pupilOffsetPending;
          }
        } catch (_) {}

        // 4. Auto-aware write into BOTH input pairs.  A new cornea should
        //    replace a previous Pentacam autofill, but not a trusted manual
        //    override typed by the user.
        function _isZeroish(v) {
          if (v == null || v === '') return true;
          var n = parseFloat(String(v).replace(',', '.'));
          return Number.isFinite(n) && Math.abs(n) < 1e-6;
        }
        function _writeIfAutoOrZero(id, val) {
          var el = document.getElementById(id);
          if (!el || !Number.isFinite(+val)) return false;
          var auto = !!(el.dataset && el.dataset.aiolsciPupilAuto === 'pentacam');
          if (!_isZeroish(el.value) && !auto) return false;
          el.value = (+val).toFixed(3);
          try {
            if (el.dataset) {
              el.dataset.aiolsciPupilAuto = 'pentacam';
              el.dataset.aiolsciPupilAutoValue = String(val);
            }
          } catch (_) {}
          try { el.dispatchEvent(new Event('change', { bubbles: true })); } catch (_) {}
          try { el.dispatchEvent(new Event('input',  { bubbles: true })); } catch (_) {}
          return true;
        }
        var wroteX = _writeIfAutoOrZero('cfgApexPupilOffsetX', dxFinal)
                  || _writeIfAutoOrZero('cfgPupilCenterX',     dxFinal);
        var wroteY = _writeIfAutoOrZero('cfgApexPupilOffsetY', dyFinal)
                  || _writeIfAutoOrZero('cfgPupilCenterY',     dyFinal);
        // Always ensure the OTHER pair is in sync (bridge may not have wired yet).
        _writeIfAutoOrZero('cfgPupilCenterX',     dxFinal);
        _writeIfAutoOrZero('cfgPupilCenterY',     dyFinal);
        _writeIfAutoOrZero('cfgApexPupilOffsetX', dxFinal);
        _writeIfAutoOrZero('cfgApexPupilOffsetY', dyFinal);

        try {
          if ((wroteX || wroteY) && typeof window !== 'undefined' && typeof window.invalidateOpticalCaches === 'function') {
            window.invalidateOpticalCaches('pentacam-raw-pupil-offset-autofill', { eyeSide: eyeSide || null, dxGrid: dxFinal, dyGrid: dyFinal });
          }
        } catch (_) {}
        if (typeof console !== 'undefined' && console.info && (wroteX || wroteY)) {
          console.info('[Pentacam R75] universal raw-grid autofill — eyeSide=' + (eyeSide || 'unknown')
            + ', dx=' + dxFinal.toFixed(3) + ' mm, dy=' + dyFinal.toFixed(3) + ' mm'
            + (isOS ? ' [OS raw-grid; eye-frame diagnostic flips]' : (eyeSide ? ' [OD raw-grid]' : ' [raw-grid; no OD/OS needed for corneal sampling]')));
        } else if (po && typeof console !== 'undefined' && console.info) {
          console.info('[Pentacam R75] raw-grid pupil offset present but no input was written — manual override or DOM missing. po=', po, 'eyeSide=' + (eyeSide || 'unknown'));
        }
      } else if (!po && typeof console !== 'undefined' && console.warn) {
        console.warn('[Pentacam R75] no pupil offset extracted from this file — autofill skipped.');
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[Pentacam R42] universal autofill failed:', e && e.message);
      }
    }
  })();

  // GPT14-P0.1 + GPT15-P1.1 (rounds 16/17) — commit the import.
  // R294 P0 fix — only commit lifecycle for the PRIMARY ELE file.
  if (isPrimaryPentacam) {
    commitCorneaImport(file, 'pentacam');
  }

  _finalizeFileImport({
    name: file.name,
    type: det.type,
    instrument: 'pentacam',
    status: 'ok'
  });
}

// Process a single uploaded file
async function processUploadedFile(file) {
  // GPT16-P2.2 (round-18) — hoist `det` so the catch can use it for
  // route-aware error labelling.
  var _detectedRoute = null;
  try {
    // For XLSX files, read as binary ArrayBuffer first
    const lowerName = file.name.toLowerCase();
    const isXlsx = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');

    let text = null;
    let arrayBuffer = null;
    if (isXlsx) {
      arrayBuffer = await file.arrayBuffer();
    } else {
      text = await file.text();
    }

    // Route 1: Scansys elevation XLSX
    if (isXlsx && arrayBuffer && looksLikeScansysElevationXLSX(arrayBuffer)) {
      _processScansysElevation(file, arrayBuffer);
      return;
    }

    // Route 2: Scansys wavefront XLSX
    if (isXlsx && arrayBuffer && looksLikeScansysWavefrontXLSX(arrayBuffer)) {
      _processScansysWavefront(file, arrayBuffer);
      return;
    }

    // Route 3: OPDScan from XLSX (converted to CSV text)
    if (isXlsx && arrayBuffer) {
      // dbg('[processUploadedFile] XLSX detected:', file.name, 'XLSX lib:', typeof XLSX !== 'undefined');
      const xlsxCsvText = xlsxToCSVText(arrayBuffer);
      // dbg('[processUploadedFile] xlsxToCSVText result:', xlsxCsvText ? xlsxCsvText.length + ' chars' : 'NULL');
      if (xlsxCsvText) {
        // dbg('[processUploadedFile] looksLikeOPDScan:', looksLikeOPDScanCSV(xlsxCsvText, file.name));
      }
      if (xlsxCsvText && looksLikeOPDScanCSV(xlsxCsvText, file.name)) {
        _processOPDScanFromXLSX(file, arrayBuffer, xlsxCsvText);
        return;
      }
    }

    const det = detectCorneaOrImplantFileType(text, file.name);
    _detectedRoute = det;  // GPT16-P2.2 — expose to catch for labelling
    // dbg('[processUploadedFile] detection result:', det.type, det.instrument, 'for', file.name);

    // Route 4: Implant file (XLSX, CSV, or JSON)
    if (det.type === 'implant_xlsx' || det.type === 'implant') {
      _processImplantFile(file, text, arrayBuffer, det);
      return;
    }

    // Route 5: OPDScan wavefront (CSV text format)
    if (det.type === 'opdscan_wavefront') {
      _processOPDScanCSVFile(file, text);
      return;
    }

    // Route 6: MS39 wavefront or topo (incremental mode)
    if (det.instrument === 'ms39') {
      _processMS39File(file, text, det);
      return;
    }

    // Route 7: Anterion single-bundle mode
    if (det.type === 'anterion_bundle') {
      _processAnterionFile(file, text);
      return;
    }

    // Route 8: Pentacam incremental mode
    if (det.instrument === 'pentacam') {
      _processPentacamFile(file, text, det);
      return;
    }

    throw new Error(`Unsupported file type: ${file.name} (detected: ${det.type})`);
  } catch (err) {
    // GPT14-P0.1 (round-16 GPT-5.5 audit, 2026-05-08) — transactional
    // catch. Round 16 reproduced live a wrong-answer hazard : when
    // a Pentacam parser threw ELEVATION_PARTIAL_NAN on a NEW file,
    // the OLD elevation/wavefront stayed in APP.appState.pentacam,
    // checkReady() returned true (because hasCornea was still true),
    // and Run remained clickable. The surgeon could then run a
    // simulation on the WRONG cornea without any warning.
    //
    // Fix : (1) mark the import as failed with the error message ;
    // (2) call notifyError so the surgeon sees a persistent UI
    // banner ; (3) re-evaluate readiness so checkReady() blocks Run
    // when the cornea state is no longer consistent ; (4) include
    // the error code/message in the file inventory entry so the
    // surgeon can see why the file was rejected.
    var _errCode = (err && err.code) ? err.code : null;
    var _errMsg  = (err && err.message) ? err.message : String(err);
    // GPT15-P1.1 (round-17 GPT-5.5 audit, 2026-05-08) — only mark
    // the cornea import as failed if a cornea route was actually
    // started (importStatus === 'pending'). An implant-only parse
    // failure must not invalidate the cornea state. Round 17
    // reproduced live that any uploaded-file error (including
    // unsupported-type errors) was poisoning APP.appState.pentacam.
    try {
      var _ps = APP.appState.pentacam;
      if (_ps && _ps.importStatus === 'pending') {
        // A cornea route opened beginCorneaImport() but did not
        // reach commitCorneaImport(). This is a true cornea-side
        // failure.
        if (typeof failCorneaImport === 'function') {
          failCorneaImport(file, err, _ps.importRoute || null);
        } else {
          _ps.importStatus = 'failed';
          _ps.importError  = {
            fileName: file.name,
            code:     _errCode,
            message:  _errMsg,
            at:       Date.now()
          };
        }
      }
      // If importStatus is 'ok' or null, the failure was on a
      // non-cornea route (implant, unsupported file type, etc.)
      // and we leave the cornea state alone.
    } catch (_e) {}
    APP.appState.pentacam.files.push({
      name: file.name,
      type: 'unknown',
      status: 'error',
      errorCode:    _errCode,
      errorMessage: _errMsg
    });
    if (typeof console !== 'undefined' && console.error) {
      console.error('[processUploadedFile] ERROR for ' + file.name + ':', _errMsg, err);
    }
    if (typeof notifyError === 'function') {
      try {
        // GPT16-P2.2 (round-18 GPT-5.5 audit, 2026-05-08) —
        // route-aware error message. Round 18 flagged that
        // notifyError always said "Cornea import failed" even for
        // implant or unsupported-file errors. Now the prefix
        // matches the actual route :
        //   * cornea route open (importStatus === 'pending') →
        //     "Cornea import failed"
        //   * detected implant route → "Implant import failed"
        //   * neither → "Unsupported file" (or generic upload error)
        var _ps = APP.appState.pentacam;
        var _msgPrefix;
        if (_ps && (_ps.importStatus === 'failed' || _ps.importStatus === 'pending')) {
          _msgPrefix = 'Cornea import failed';
        } else if (_detectedRoute
                   && (_detectedRoute.type === 'implant' || _detectedRoute.type === 'implant_xlsx')) {
          _msgPrefix = 'Implant import failed';
        } else {
          _msgPrefix = 'File import failed';
        }
        notifyError(_msgPrefix + ' (' + file.name + ') : '
                  + (_errCode ? _errCode + ' — ' : '') + _errMsg);
      } catch (_e) {}
    }
    updateFileInventory();
    if (typeof checkReady === 'function') {
      try { checkReady(); } catch (_e) {}
    }
  }
}

// Process ZIP file
async function processZipFile(file) {
  try {
    const zip = await JSZipLib.loadAsync(file);
    const supportedFiles = [];
    zip.forEach((path, entry) => {
      if (!entry.dir) {
        const lname = path.toLowerCase();
        if (lname.endsWith('.csv') || lname.endsWith('.xlsx') || lname.endsWith('.xls') || lname.endsWith('.json')) {
          supportedFiles.push(entry);
        }
      }
    });

    for (const entry of supportedFiles) {
      const lname = entry.name.toLowerCase();
      let mockFile;

      if (lname.endsWith('.csv')) {
        const text = await entry.async('text');
        mockFile = new File([text], entry.name, { type: 'text/csv' });
      } else if (lname.endsWith('.xlsx') || lname.endsWith('.xls')) {
        const buffer = await entry.async('arraybuffer');
        mockFile = new File([buffer], entry.name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      } else if (lname.endsWith('.json')) {
        const text = await entry.async('text');
        mockFile = new File([text], entry.name, { type: 'application/json' });
      }

      if (mockFile) {
        await processUploadedFile(mockFile);
      }
    }
  } catch (err) {
    console.error('Error processing ZIP:', err);
    notifyError('Error reading ZIP file: ' + err.message);
  }
}

// ---- Drag-and-drop helpers ----
function setupDropZone(zoneId, acceptTypes, confirmFn) {
  const zone = document.getElementById(zoneId);
  if (!zone) return;
  zone.addEventListener('dragover', e => {
    e.preventDefault();
    zone.classList.add('drag-over');
  });
  zone.addEventListener('dragleave', () => {
    zone.classList.remove('drag-over');
  });
  zone.addEventListener('drop', async e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    if (confirmFn) { var ok = await confirmFn(); if (!ok) return; }
    const files = Array.from(e.dataTransfer?.files || []);
    for (const file of files) {
      const lname = file.name.toLowerCase();
      if (lname.endsWith('.zip')) {
        await processZipFile(file);
      } else if (acceptTypes === null || acceptTypes.some(ext => lname.endsWith(ext))) {
        await processUploadedFile(file);
      }
    }
  });
}

// Cornea drop zone — accepts all file types (detection in processUploadedFile)
setupDropZone('dropZoneCornea', null, confirmCorneaChange);
// Implant drop zone — accepts all file types (detection done in processUploadedFile)
setupDropZone('dropZoneImplant', null);

// ---- Cornea file input handlers (with confirmation dialog) ----
on('corneaFileInput', 'change', async function(e) {
  const input = /** @type {HTMLInputElement} */ (e.currentTarget);
  const files = Array.from(input.files || []);
  if (files.length === 0) return;
  const confirmed = await confirmCorneaChange();
  if (!confirmed) { input.value = ''; return; }
  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) await processZipFile(file);
    else await processUploadedFile(file);
  }
  input.value = '';
});

on('corneaFolderInput', 'change', async function(e) {
  const input = /** @type {HTMLInputElement} */ (e.currentTarget);
  const files = Array.from(input.files || []);
  if (files.length === 0) return;
  const confirmed = await confirmCorneaChange();
  if (!confirmed) { input.value = ''; return; }
  for (const file of files) {
    const lname = file.name.toLowerCase();
    if (lname.endsWith('.csv') || lname.endsWith('.xlsx') || lname.endsWith('.xls')) {
      await processUploadedFile(file);
    }
  }
  input.value = '';
});

on('corneaZipInput', 'change', async function(e) {
  const input = /** @type {HTMLInputElement} */ (e.currentTarget);
  const first = input.files && input.files[0];
  if (!first) return;
  const confirmed = await confirmCorneaChange();
  if (!confirmed) { input.value = ''; return; }
  await processZipFile(first);
  input.value = '';
});

// ---- Implant file input handler ----
on('implantFileInput', 'change', async function(e) {
  const input = /** @type {HTMLInputElement} */ (e.currentTarget);
  for (const file of Array.from(input.files || [])) {
    await processUploadedFile(file);
  }
  input.value = '';
});

// Implant mode: single vs multi-compare
function switchImplantMode(mode) {
  var isMulti = (mode === 'multi');
  APP.appState.pentacam.implantCompareMode = isMulti;
  // Sync hidden legacy checkbox
  var cb = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgImplantCompare'));
  if (cb) cb.checked = isMulti;
  // Toggle UI panels
  var compareOpts = /** @type {HTMLElement|null} */ (document.getElementById('implantCompareOptions'));
  if (compareOpts) compareOpts.style.display = isMulti ? 'block' : 'none';
  // In single mode, if multiple are checked, keep only first checked
  if (!isMulti) {
    var allCbs = document.querySelectorAll('.implantCompareCheck');
    var foundFirst = false;
    allCbs.forEach(function(cb) {
      var input = /** @type {HTMLInputElement} */ (cb);
      if (input.checked && !foundFirst) { foundFirst = true; }
      else if (input.checked) { input.checked = false; }
    });
    // Don't force any selection — user picks via checkbox
  }
  // Update checkbox enabled/disabled states
  updateImplantCheckboxState();
  // Show/hide multi min warning
  var mw = /** @type {HTMLElement|null} */ (document.getElementById('multiMinWarning'));
  if (mw) mw.style.display = (isMulti && countMultiChecked() < 2) ? '' : 'none';
  // Highlight active label
  var lblS = /** @type {HTMLElement|null} */ (document.getElementById('labelSingleImplant'));
  var lblM = /** @type {HTMLElement|null} */ (document.getElementById('labelMultiImplant'));
  if (lblS) lblS.style.background = isMulti ? '#fff' : '#e8f0fe';
  if (lblS) lblS.style.borderColor = isMulti ? '#bbb' : '#2563eb';
  if (lblM) lblM.style.background = isMulti ? '#e8f0fe' : '#fff';
  if (lblM) lblM.style.borderColor = isMulti ? '#2563eb' : '#bbb';
  updateCompareTimeWarning();
  // Disable/enable Toric Benefit and HOA Impact buttons in multi mode
  ['btnToricBenefitWrap', 'btnHOAImpactWrap'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) {
      if (isMulti) { (/** @type {HTMLElement} */ (el)).classList.add('disabled'); (/** @type {HTMLElement} */ (el)).title = 'Switch to single implant mode first'; }
      else { (/** @type {HTMLElement} */ (el)).title = ''; }
    }
  });
  checkReady();
}
on('cfgImplantModeSingle', 'change', function() { if ((/** @type {HTMLInputElement} */ (this)).checked) switchImplantMode('single'); });
on('cfgImplantModeMulti', 'change', function() { if ((/** @type {HTMLInputElement} */ (this)).checked) switchImplantMode('multi'); });
on('cfgComparePupilMode', 'change', updateCompareTimeWarning);
on('cfgCompareOutputs', 'change', updateCompareTimeWarning);
function updateCompareTimeWarning() {
  var w = /** @type {HTMLElement|null} */ (document.getElementById('compareTimeWarning'));
  if (!w) return;
  var pup = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgComparePupilMode'));
  var out = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgCompareOutputs'));
  if (!pup || !out) return;
  // R69 — show the warning also for tf_freq_curves (~+60-240 MB RAM for the PSF cache)
  var heavy = (pup.value === 'all' || out.value === 'all' || out.value === 'tf_freq_curves');
  w.style.display = heavy ? 'block' : 'none';
  // R69 — extra hint for tf_freq_curves : indicates the RAM footprint and the
  // dependency of the MTF vs freq tab on the PSF cache.
  try {
    var existing = w.querySelector('[data-r69-extra]');
    if (out.value === 'tf_freq_curves') {
      if (!existing) {
        var span = document.createElement('div');
        span.setAttribute('data-r69-extra', '1');
        span.style.cssText = 'margin-top:4px; font-size:0.78em; color:#9d3a00;';
        span.innerHTML = '<b>MTF vs freq curves</b> active : through-focus PSFs cached (~60–240 MB RAM, depends on m and number of vergences). Required for the <b>MTF vs freq</b> tab.';
        w.appendChild(span);
      }
    } else if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  } catch (_) {}
}

// Single implant selector: sync legacy pointer when user picks one
on('cfgSingleImplantSelect', 'change', function() {
  var store = APP.appState.pentacam;
  var sel = store.implants.find(function(imp) { return imp.id === (/** @type {HTMLSelectElement} */ (this)).value; }.bind(this));
  if (sel) store.implant = sel.data;
});

// Brand prefix → display name (used for grouping the implant dropdown)
var IMPLANT_BRAND_PREFIXES = [
  ['alcon',       'Alcon'],
  ['panoptixpro', 'Alcon'],
  ['acufocus',    'Acufocus'],
  ['akunex',      'Akunex'],
  ['asphina',     'Zeiss'],
  ['asquelio',    'Asquelio'],
  ['bl_',         'Bausch & Lomb'],
  ['bvi',         'BVI Physiol'],
  ['crystalens',  'Crystalens'],
  ['envy',        'BVI Envy'],
  ['freedom',     'Freedom'],
  ['hanita',      'Hanita'],
  ['hoya',        'Hoya'],
  ['jj_',         'Johnson & Johnson'],
  ['medicontour', 'Medicontour'],
  ['miniwell',    'Miniwell'],
  ['nidek',       'Nidek'],
  ['oculentis',   'Oculentis'],
  ['odissey',     'Odyssey'],
  ['rayner',      'Rayner'],
  ['rxsight',     'RxSight'],
  ['sav',         'SAV'],
  ['synthesis',   'Synthesis'],
  ['voptica',     'Voptica'],
  ['zeiss',       'Zeiss']
];

function brandOfImplantId(id) {
  var iid = (id || '').toLowerCase();
  for (var i = 0; i < IMPLANT_BRAND_PREFIXES.length; i++) {
    if (iid.indexOf(IMPLANT_BRAND_PREFIXES[i][0]) === 0) {
      return IMPLANT_BRAND_PREFIXES[i][1];
    }
  }
  return 'Other';
}

function categoryDisplayLabel(cat) {
  if (cat === 'monofocal') return 'Monofocal';
  if (cat === 'edof')      return 'EDOF';
  if (cat === 'trifocal')  return 'Trifocal';
  if (cat === 'multifocal_non_trifocal') return 'MULTIFOCAL non trifocal';
  return cat || 'Other';
}

function populateSingleImplantSelector() {
  var sel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgSingleImplantSelect'));
  if (!sel) return;
  var store = APP.appState.pentacam;
  var currentVal = sel.value;
  sel.innerHTML = '';

  // Groupe les implants par (catégorie, marque)
  var groups = {};
  for (var i = 0; i < store.implants.length; i++) {
    var imp = store.implants[i];
    var cat = imp.category || 'Other';
    var brand = brandOfImplantId(imp.id);
    var key = cat + '||' + brand;
    if (!groups[key]) groups[key] = { cat: cat, brand: brand, items: [] };
    groups[key].items.push(imp);
  }

  // Trie : catégorie (mono → edof → trifocal → multifocal_non_trifocal), puis marque
  // alphabétique. R383 — 'multifocal_non_trifocal' pour bifocaux + EDOF+MF hybrides
  // + segmentés (Synergy, Odyssey, ReSTOR, Symbiose, Galaxy, NSPM, Mplus, etc.).
  var CAT_ORDER = ['monofocal', 'edof', 'trifocal', 'multifocal_non_trifocal'];
  var sortedKeys = Object.keys(groups).sort(function(a, b) {
    var ga = groups[a], gb = groups[b];
    var oa = CAT_ORDER.indexOf(ga.cat); if (oa < 0) oa = 99;
    var ob = CAT_ORDER.indexOf(gb.cat); if (ob < 0) ob = 99;
    if (oa !== ob) return oa - ob;
    return ga.brand.localeCompare(gb.brand);
  });

  // Construit les optgroups
  if (sortedKeys.length === 0) {
    // Aucun implant ; rien à afficher
  } else if (sortedKeys.length === 1 && groups[sortedKeys[0]].cat === 'Other') {
    // Si pas de catégorie, fallback à plat (rétro-compat)
    var items = groups[sortedKeys[0]].items;
    for (var j = 0; j < items.length; j++) {
      var imp2 = items[j];
      var opt = document.createElement('option');
      opt.value = imp2.id;
      opt.textContent = imp2.name;
      opt.style.color = imp2.color;
      sel.appendChild(opt);
    }
  } else {
    for (var k = 0; k < sortedKeys.length; k++) {
      var g = groups[sortedKeys[k]];
      var og = document.createElement('optgroup');
      og.label = categoryDisplayLabel(g.cat) + ' — ' + g.brand
                 + ' (' + g.items.length + ')';
      for (var jj = 0; jj < g.items.length; jj++) {
        var implant = g.items[jj];
        var optEl = document.createElement('option');
        optEl.value = implant.id;
        optEl.textContent = implant.name;
        optEl.style.color = implant.color;
        og.appendChild(optEl);
      }
      sel.appendChild(og);
    }
  }

  // Restore previous selection if still valid, else select first
  if (currentVal && store.implants.some(function(imp) { return imp.id === currentVal; })) {
    sel.value = currentVal;
  } else if (store.implants.length > 0) {
    sel.value = store.implants[0].id;
  }
  // Auto-rotation: sync rotation UI after selector rebuild
  if (typeof syncAutoRotationForCurrentImplant === 'function') syncAutoRotationForCurrentImplant();
}

function countMultiChecked() {
  return document.querySelectorAll('.implantCompareCheck:checked').length;
}
function updateImplantCheckboxState() {
  var isMulti = APP.appState.pentacam.implantCompareMode;
  var allCbs = document.querySelectorAll('.implantCompareCheck');

  if (isMulti) {
    // Multi mode: all checkboxes enabled, require min 2
    allCbs.forEach(function(cb) {
      var input = /** @type {HTMLInputElement} */ (cb);
      input.disabled = false;
      (/** @type {HTMLElement} */ (input.parentElement)).style.opacity = '1';
    });
    var n = countMultiChecked();
    var warn = /** @type {HTMLElement|null} */ (document.getElementById('multiMinWarning'));
    if (warn) warn.style.display = n < 2 ? '' : 'none';
  } else {
    // Single mode: at most 1 checked; if one is checked, disable the rest
    var checkedCb = null;
    allCbs.forEach(function(cb) {
      var input = /** @type {HTMLInputElement} */ (cb);
      if (input.checked) checkedCb = input;
    });
    allCbs.forEach(function(cb) {
      var input = /** @type {HTMLInputElement} */ (cb);
      if (checkedCb && cb !== checkedCb) {
        input.disabled = true;
        (/** @type {HTMLElement} */ (input.parentElement)).style.opacity = '0.45';
      } else {
        input.disabled = false;
        (/** @type {HTMLElement} */ (input.parentElement)).style.opacity = '1';
      }
    });
    // Sync single selector dropdown with checked implant
    if (checkedCb) {
      var sel = /** @type {HTMLSelectElement|null} */ (document.getElementById('cfgSingleImplantSelect'));
      if (sel && sel.value !== checkedCb.value) {
        sel.value = checkedCb.value;
        sel.dispatchEvent(new Event('change'));
      }
    }
  }
  checkReady();
}
function handleSingleCheckboxChange(clickedCb) {
  var clickedInput = /** @type {HTMLInputElement} */ (clickedCb);
  if (!APP.appState.pentacam.implantCompareMode) {
    // Single mode: if user checks a 2nd implant, auto-switch to multi mode
    if (clickedInput.checked) {
      var alreadyChecked = document.querySelectorAll('.implantCompareCheck:checked');
      if (alreadyChecked.length >= 2) {
        // Auto-switch to multi-implant mode
        var radioM = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgImplantModeMulti'));
        if (radioM) { radioM.checked = true; switchImplantMode('multi'); }
        return; // switchImplantMode already calls updateImplantCheckboxState
      }
      // Still single mode: uncheck all others
      document.querySelectorAll('.implantCompareCheck').forEach(function(cb) {
        var input = /** @type {HTMLInputElement} */ (cb);
        if (cb !== clickedCb) input.checked = false;
      });
    }
  }
  updateImplantCheckboxState();
}

function updateImplantInventory() {
  const store = APP.appState.pentacam;
  const inv = /** @type {HTMLElement|null} */ (document.getElementById('implantInventory'));
  if (!inv) return;
  const isMulti = store.implantCompareMode;
  if (store.implants.length === 0) {
    inv.style.display = 'none';
    const toggle = document.getElementById('implantCompareToggle');
    if (toggle) toggle.style.display = 'none';
    return;
  }
  inv.style.display = 'block';
  // Preserve current checkbox state before rebuilding (keyed by implant id)
  const prevState = {};
  var hadPrev = false;
  document.querySelectorAll('.implantCompareCheck').forEach(function(cb) {
    var input = /** @type {HTMLInputElement} */ (cb);
    prevState[input.value] = input.checked;
    hadPrev = true;
  });
  (/** @type {HTMLElement} */ (inv)).innerHTML = '<strong style="font-size:0.9em;color:#444;">Loaded implants:</strong>';
  // Scrollable container if many implants
  var listWrap = document.createElement('div');
  listWrap.style.cssText = 'max-height:380px;overflow-y:auto;';

  // Group implants by (category, brand) for visual organization
  var invGroups = {};
  for (var iidx = 0; iidx < store.implants.length; iidx++) {
    var impG = store.implants[iidx];
    var catG = impG.category || 'Other';
    var brG = (typeof brandOfImplantId === 'function')
                ? brandOfImplantId(impG.id) : 'Other';
    var keyG = catG + '||' + brG;
    if (!invGroups[keyG]) invGroups[keyG] = { cat: catG, brand: brG, items: [] };
    invGroups[keyG].items.push(impG);
  }
  // R383 — 'multifocal_non_trifocal' inserted after 'trifocal'.
  var INV_CAT_ORDER = ['monofocal', 'edof', 'trifocal', 'multifocal_non_trifocal'];
  var sortedInvKeys = Object.keys(invGroups).sort(function(a, b) {
    var ga = invGroups[a], gb = invGroups[b];
    var oa = INV_CAT_ORDER.indexOf(ga.cat); if (oa < 0) oa = 99;
    var ob = INV_CAT_ORDER.indexOf(gb.cat); if (ob < 0) ob = 99;
    if (oa !== ob) return oa - ob;
    return ga.brand.localeCompare(gb.brand);
  });

  function _categoryDisplay(cat) {
    if (cat === 'monofocal') return 'Monofocal';
    if (cat === 'edof')      return 'EDOF';
    if (cat === 'trifocal')  return 'Trifocal';
    if (cat === 'multifocal_non_trifocal') return 'MULTIFOCAL non trifocal';
    return cat || 'Other';
  }

  // Single flat fallback if no category info at all
  var noCats = sortedInvKeys.length === 1 && invGroups[sortedInvKeys[0]].cat === 'Other';

  function _renderImplantRow(imp) {
    var d = document.createElement('div');
    d.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 6px;margin-top:3px;border-radius:4px;background:#f8f9fa;font-size:0.85em;';
    var isChecked = (hadPrev && prevState.hasOwnProperty(imp.id)) ? prevState[imp.id] : false;
    // GPT17-P1.1 (round-19 GPT-5.5 audit, 2026-05-08) — escape every
    // implant-controlled string (id, color, name, filename) before
    // it reaches innerHTML. A malicious implant name or filename
    // could otherwise inject JS in this innerHTML interpolation.
    var _esc = (typeof escapeAttr === 'function')
      ? escapeAttr
      : function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
          return ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[c];
        }); };
    var _impId   = _esc(imp.id);
    var _impColor= _esc(imp.color);
    var _impName = _esc(imp.name);
    var _impFile = _esc(imp.filename);
    var cbHtml = '<input type="checkbox" class="implantCompareCheck" value="' + _impId + '" '
      + (isChecked ? 'checked' : '') + ' '
      + 'style="margin:0 2px 0 0;accent-color:' + _impColor + ';cursor:pointer;" '
      + 'title="' + (isMulti ? 'Include in comparison' : 'Select this implant') + '">';
    d.innerHTML = cbHtml
      + '<span class="impColorSwatch" data-impid="' + _impId + '" style="display:inline-block;width:18px;height:14px;border-radius:3px;background:' + _impColor + ';flex-shrink:0;"></span>'
      + '<input type="text" class="implantNameInput" data-implant-id="' + _impId + '" value="' + _impName + '" style="border:none;background:transparent;font-size:0.85em;flex:1;min-width:80px;outline:none;">'
      + '<span style="color:#aaa;font-size:0.78em;white-space:nowrap;">' + _impFile + '</span>'
      + '<button class="implantRemoveBtn" data-implant-id="' + _impId + '" '
      + 'style="background:none;border:none;color:#c00;cursor:pointer;font-size:1.1em;padding:0 4px;flex-shrink:0;" title="Remove">\u00d7</button>';
    var swatchEl = d.querySelector('.impColorSwatch');
    if (swatchEl) attachColorPickerHover(swatchEl, imp.id, imp.color);
    return d;
  }

  if (noCats) {
    // Fallback flat list (no categories detected — old data)
    for (var fi = 0; fi < store.implants.length; fi++) {
      listWrap.appendChild(_renderImplantRow(store.implants[fi]));
    }
  } else {
    // Grouped view : collapsible category sections with chevron
    // Each category gets : header (clickable) + body (hidden by default)
    // Within body : brand sub-headers + implant rows
    var INV_OPEN_KEY = '__implantInvOpen';
    if (!APP[INV_OPEN_KEY]) APP[INV_OPEN_KEY] = {};
    var openState = APP[INV_OPEN_KEY];

    // Group items by category first (to know what categories exist)
    var byCat = {};
    for (var gk = 0; gk < sortedInvKeys.length; gk++) {
      var grp = invGroups[sortedInvKeys[gk]];
      if (!byCat[grp.cat]) byCat[grp.cat] = [];
      byCat[grp.cat].push(grp);
    }
    // Iterate in CAT_ORDER — R383 : 'multifocal_non_trifocal' inserted after 'trifocal'.
    var catList = ['monofocal', 'edof', 'trifocal', 'multifocal_non_trifocal'];
    for (var ci = 0; ci < catList.length; ci++) {
      var cat = catList[ci];
      if (!byCat[cat]) continue;
      var catBrands = byCat[cat];
      var totalCount = 0;
      for (var ti = 0; ti < catBrands.length; ti++) totalCount += catBrands[ti].items.length;

      // Default closed unless previously opened
      var isOpen = !!openState[cat];

      // Header
      var catHdr = document.createElement('div');
      catHdr.dataset.catKey = cat;
      catHdr.style.cssText = 'margin-top:10px;padding:7px 10px;background:#1e293b;color:#fff;font-weight:600;font-size:0.9em;border-radius:5px;letter-spacing:0.5px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;user-select:none;';
      catHdr.innerHTML =
        '<span>' + _categoryDisplay(cat).toUpperCase() +
        '  <span style="font-weight:400;opacity:0.7;font-size:0.85em;">(' + totalCount + ')</span></span>' +
        '<span class="catChevron" style="font-size:0.85em;transition:transform 0.15s;">' +
        (isOpen ? '\u25B2' : '\u25BC') + '</span>';
      listWrap.appendChild(catHdr);

      // Body container
      var catBody = document.createElement('div');
      catBody.dataset.catBody = cat;
      catBody.style.cssText = 'overflow:hidden;' + (isOpen ? '' : 'display:none;');

      for (var bi = 0; bi < catBrands.length; bi++) {
        var grp2 = catBrands[bi];
        var brHdr = document.createElement('div');
        brHdr.style.cssText = 'margin-top:5px;padding:4px 10px;background:#e5e7eb;color:#334155;font-weight:600;font-size:0.78em;border-radius:3px;';
        brHdr.textContent = grp2.brand + '  (' + grp2.items.length + ')';
        catBody.appendChild(brHdr);
        for (var ii = 0; ii < grp2.items.length; ii++) {
          catBody.appendChild(_renderImplantRow(grp2.items[ii]));
        }
      }
      listWrap.appendChild(catBody);

      // Toggle on click (closure on cat)
      (function(catKey, hdrEl, bodyEl) {
        hdrEl.addEventListener('click', function() {
          var willOpen = bodyEl.style.display === 'none';
          bodyEl.style.display = willOpen ? '' : 'none';
          openState[catKey] = willOpen;
          var chev = hdrEl.querySelector('.catChevron');
          if (chev) chev.textContent = willOpen ? '\u25B2' : '\u25BC';
        });
      })(cat, catHdr, catBody);
    }
  }
  // Delegated event binding for implant card controls
  listWrap.addEventListener('change', function(e) {
    var target = /** @type {HTMLElement} */ (e.target);
    if (target.classList.contains('implantCompareCheck')) {
      handleSingleCheckboxChange(target);
    } else if (target.classList.contains('implantNameInput')) {
      var impId = (/** @type {HTMLElement} */ (target)).dataset.implantId;
      var found = APP.appState.pentacam.implants.find(function(i) { return i.id === impId; });
      if (found) { found.name = (/** @type {HTMLInputElement} */ (target)).value; populateSingleImplantSelector(); }
    }
  });
  listWrap.addEventListener('click', function(e) {
    var btn = (/** @type {HTMLElement} */ (e.target)).closest('.implantRemoveBtn');
    if (btn && (/** @type {HTMLElement} */ (btn)).dataset.implantId) removeImplantFromStore((/** @type {HTMLElement} */ (btn)).dataset.implantId);
  });
  (/** @type {HTMLElement} */ (inv)).appendChild(listWrap);
  // Show mode toggle if 2+ implants, hide if only 1
  var toggle = /** @type {HTMLElement|null} */ (document.getElementById('implantCompareToggle'));
  if (store.implants.length >= 2) {
    if (toggle) toggle.style.display = '';
  } else {
    if (toggle) toggle.style.display = store.implants.length === 1 ? '' : 'none';
    if (store.implants.length <= 1) {
      var radioS = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgImplantModeSingle'));
      if (radioS) { radioS.checked = true; switchImplantMode('single'); }
    }
  }
  var lblM = /** @type {HTMLElement|null} */ (document.getElementById('labelMultiImplant'));
  if (lblM) lblM.style.display = store.implants.length >= 2 ? '' : 'none';
  populateSingleImplantSelector();
  updateImplantCheckboxState();
  // Auto-rotation: sync rotation UI after inventory refresh
  if (typeof syncAutoRotationForCurrentImplant === 'function') syncAutoRotationForCurrentImplant();
}

function checkReady() {
  const hasCornea = !!(APP.appState.pentacam.elevation || APP.appState.pentacam.wavefront);
  const hasImplant = APP.appState.pentacam.implants.length > 0 || !!APP.appState.pentacam.implant;
  var ready = !!(hasCornea && hasImplant);

  // 2026-05-11 — Reveal the analysis tabs (Toric Optimizer, Toric Benefit,
  // HOA Impact, etc.) as soon as the user has loaded a cornea AND at least
  // one implant — even BEFORE running the simulation. Analyses that don't
  // need the full PSF matrix (Toric Optimizer) can run independently from
  // their own tab. Each tab stays empty until its own Run button is pressed.
  var rp = document.getElementById('resultsPanel');
  if (rp && ready && rp.style.display !== 'block') {
    rp.style.display = 'block';
  }

  // 2026-05-11 (Phase RQ-M — audit Round 15 P0-03) — TRANSACTIONAL READINESS.
  //
  // Verify the PRIMARY surface (elevation or wavefront) belongs to the
  // CURRENT cornea session. The historical scenario was : (a) a previous
  // session loaded a valid elevation, (b) the user starts a new import
  // session that fails, (c) an auxiliary file (curvature/pachymetry) of
  // that new session does not refresh the elevation. `checkReady()` was
  // happy because "some" elevation existed — but it was the old one.
  //
  // We now require :
  //   1) corneaSessionId is defined (i.e. an import was attempted)
  //   2) AND the primary surface (elevation/wavefront) carries the SAME
  //      _sessionId tag.
  // If sessionId is null (no import yet), we keep the legacy check —
  // covers the first run after page load with a demo cornea.
  if (ready && APP.appState.pentacam && APP.appState.pentacam.corneaSessionId) {
    var _sid = APP.appState.pentacam.corneaSessionId;
    var _elev = APP.appState.pentacam.elevation;
    var _wf   = APP.appState.pentacam.wavefront;
    var _elevOK = !!(_elev && _elev._sessionId === _sid);
    var _wfOK   = !!(_wf   && _wf._sessionId   === _sid);
    if (!_elevOK && !_wfOK) {
      if (typeof console !== 'undefined' && console.warn
          && !checkReady._warnedStaleCornea) {
        console.warn('[cornea/import] checkReady refused : session '
                     + _sid + ' has no primary surface from this session '
                     + '(elev._sessionId=' + (_elev && _elev._sessionId)
                     + ', wf._sessionId=' + (_wf && _wf._sessionId)
                     + '). The displayed cornea is from a previous session.');
        checkReady._warnedStaleCornea = true;
      }
      ready = false;
    } else {
      checkReady._warnedStaleCornea = false;
    }
  }

  // GPT14-P0.1 (round-16 GPT-5.5 audit, 2026-05-08) — refuse readiness
  // when the most recent import failed. Round 16 reproduced live a
  // wrong-answer hazard where an old valid cornea would let
  // checkReady() return true even if the most recent Pentacam/MS39
  // import had thrown ELEVATION_PARTIAL_NAN. The transactional state
  // (importStatus / importError) is now the authoritative signal :
  // if it is 'failed' or 'pending', Run must be disabled until the
  // surgeon confirms (re-import or explicit re-validation).
  var imp = APP.appState.pentacam && APP.appState.pentacam.importStatus;
  if (ready && (imp === 'failed' || imp === 'pending')) {
    ready = false;
  }

  // R75 — pupilOffsetPending is obsolete for the optical sampling path.
  // The pupil/apex offset is now stored in the raw corneal-grid frame and can
  // be applied safely even if OD/OS laterality is not available.  Laterality is
  // still useful for eye-frame κ/pose diagnostics, but it must not block a run
  // that has a valid raw-grid offset.  Clear legacy pending flags left by old
  // imports once the raw-grid metadata exists.
  try {
    var _elevReady = APP.appState.pentacam && APP.appState.pentacam.elevation;
    if (_elevReady && _elevReady.pupilOffsetPending && _elevReady.pupilOffset_grid_mm) {
      delete _elevReady.pupilOffsetPending;
    }
  } catch (_) {}

  // In multi mode, require at least 2 checked; in single, require at least 1 checked
  var multiMode = isMultiImplantMode();
  if (ready && multiMode && countMultiChecked() < 2) ready = false;
  if (ready && !multiMode && countMultiChecked() < 1) ready = false;

  var btnRun = /** @type {HTMLInputElement|null} */ (document.getElementById('btnRun'));
  if (btnRun) btnRun.disabled = !ready;
  const wrap = /** @type {HTMLElement|null} */ (document.getElementById('btnRunWrap'));
  if (ready && wrap) wrap.classList.remove('disabled');
  else if (wrap) wrap.classList.add('disabled');

  // Enable/disable clinical analysis buttons (disabled in multi-implant mode)
  // Don't touch buttons that are currently running
  var multiMode = isMultiImplantMode();
  // GPT16-P1.2 (round-18 GPT-5.5 audit, 2026-05-08) — gate the Toric
  // Benefit and HOA Impact launchers on engine availability. Round
  // 18 reproduced live ReferenceError on these buttons in the audit
  // package because the engines live in modules not shipped here.
  // We disable the buttons explicitly when the engine isn't loaded
  // and surface a helpful tooltip.
  var _toricEngineAvail = (typeof runToricBenefitAnalysis === 'function');
  var _hoaEngineAvail   = (typeof runHOAImpactAnalysis    === 'function');
  [{ id: 'btnToricBenefitWrap', avail: _toricEngineAvail, label: 'Toric Benefit' },
   { id: 'btnHOAImpactWrap',    avail: _hoaEngineAvail,   label: 'HOA Impact' }
  ].forEach(function(btn) {
    var el = document.getElementById(btn.id);
    if (el && !el.classList.contains('running')) {
      if (!btn.avail) {
        el.classList.add('disabled');
        el.title = btn.label + ' engine is not available in this build.';
      } else if (ready && !multiMode) {
        el.classList.remove('disabled');
        el.title = '';
      } else {
        el.classList.add('disabled');
        el.title = multiMode ? 'Switch to single implant mode first' : '';
      }
    }
  });
  var btnPoseWrap = document.getElementById('btnIOLPoseWrap');
  if (btnPoseWrap && !btnPoseWrap.classList.contains('running')) {
    if (ready && !multiMode) { btnPoseWrap.classList.remove('disabled'); btnPoseWrap.title = ''; }
    else { btnPoseWrap.classList.add('disabled'); btnPoseWrap.title = multiMode ? 'Switch to single implant mode first' : 'Load cornea + implant first'; }
  }

  if (typeof updateWorkflowSteps === 'function') updateWorkflowSteps();
}

// ── Clinical analysis launchers ──
function isMultiImplantMode() {
  var radio = /** @type {HTMLInputElement|null} */ (document.getElementById('cfgImplantModeMulti'));
  return radio && radio.checked;
}

function warnMultiImplantMode(analysisName) {
  notifyError(analysisName + ' requires a single implant.\n\nPlease switch to "Single implant" mode and select the implant you want to analyze, then try again.');
}

var _toricRunning = false;
function launchToricBenefitAnalysis() {
  if (_toricRunning) return;
  if (isMultiImplantMode()) { warnMultiImplantMode('Toric Benefit Analysis'); return; }
  _toricRunning = true;
  clearAbort();
  enterComputingState('btnToricBenefitLabel', 'btnToricBenefitCancel', 'btnToricBenefitWrap', 'Computing\u2026');
  (/** @type {HTMLElement} */ (mustGetEl('resultsPanel'))).style.display = 'block';
  document.querySelectorAll('#tabBar .tab').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', (/** @type {HTMLElement} */ (elem)).dataset.tab === 'tabToricBenefit');
  });
  document.querySelectorAll('.tab-content').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', elem.id === 'tabToricBenefit');
  });
  runToricBenefitAnalysis().catch(function(err) {
    if (err && err.message === '__ABORT__') { setLocalProgress('toricProgressFill', 0); }
    else throw err;
  }).finally(function() {
    _toricRunning = false; clearAbort();
    exitComputingState('btnToricBenefitLabel', 'btnToricBenefitCancel', 'btnToricBenefitWrap');
  });
}
on('btnToricBenefitCancel', 'click', function(e) {
  e.stopPropagation(); if (_toricRunning) requestAbort();
});

var _hoaRunning = false;
function launchHOAImpactAnalysis() {
  if (_hoaRunning) return;
  if (isMultiImplantMode()) { warnMultiImplantMode('HOA Impact Analysis'); return; }
  _hoaRunning = true;
  clearAbort();
  enterComputingState('btnHOAImpactLabel', 'btnHOAImpactCancel', 'btnHOAImpactWrap', 'Computing\u2026');
  (/** @type {HTMLElement} */ (mustGetEl('resultsPanel'))).style.display = 'block';
  document.querySelectorAll('#tabBar .tab').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', (/** @type {HTMLElement} */ (elem)).dataset.tab === 'tabHOAImpact');
  });
  document.querySelectorAll('.tab-content').forEach(function(t) {
    var elem = /** @type {HTMLElement} */ (t);
    elem.classList.toggle('active', elem.id === 'tabHOAImpact');
  });
  runHOAImpactAnalysis().catch(function(err) {
    if (err && err.message === '__ABORT__') { setLocalProgress('hoaProgressFill', 0); }
    else throw err;
  }).finally(function() {
    _hoaRunning = false; clearAbort();
    exitComputingState('btnHOAImpactLabel', 'btnHOAImpactCancel', 'btnHOAImpactWrap');
  });
}
on('btnHOAImpactCancel', 'click', function(e) {
  e.stopPropagation(); if (_hoaRunning) requestAbort();
});

// ============================================================
//  2026-05-11 — Cornea-change ↔ dependent-UI reset bus
//
//  Every analysis that consumes the loaded cornea exposes a result panel
//  with stale state when the user swaps cornea. The Toric Optimizer is
//  wired in its own module (toricOptimizerTab.js) via the same events;
//  here we centrally clear the panels of the other dependent analyses
//  (Toric Benefit, HOA Impact, Optical Metrics, Through-Focus, …).
//
//  Source of truth :
//    • commitCorneaImport()  → dispatches  aiolsci:cornea-changed
//    • clearCorneaDataFields() → dispatches aiolsci:cornea-cleared
// ============================================================
(function _wireCorneaChangeUiReset() {
  if (typeof document === 'undefined') return;

  function _hide(id) {
    var el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  function _clearHTML(id) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = '';
  }
  function _purgePlotly(id) {
    var el = document.getElementById(id);
    if (el && typeof Plotly !== 'undefined' && el.children && el.children.length) {
      try { Plotly.purge(el); } catch (_) { /* noop */ }
    }
  }

  function _resetTodayDependentPanels(reason) {
    // Toric Benefit
    _clearHTML('toricInlineReport');
    ['toricInlineOptBase', 'toricInlineOptToric'].forEach(_clearHTML);
    _hide('toricInlineSummary');
    _clearHTML('toricResultsArea');
    _hide('toricResultsArea');
    _clearHTML('toricToleranceCompactResult');
    _clearHTML('toricToleranceComparePanel');
    _hide('toricToleranceComparePanel');
    // HOA Impact
    _clearHTML('hoaInlineReport');
    ['hoaInlineOptWith', 'hoaInlineOptRemoved'].forEach(_clearHTML);
    _hide('hoaInlineSummary');
    _clearHTML('hoaResultsArea');
    _hide('hoaResultsArea');
    // Through-focus and Optical Metrics areas (best-effort)
    _purgePlotly('tfPlot');
    _purgePlotly('opticalMetricsPlot');
    // Stored result objects (so a stale `.toricBenefit` doesn't leak into a
    // report export on the new cornea).
    try {
      if (APP && APP.appState) {
        if (APP.appState.toricBenefit) APP.appState.toricBenefit = null;
        if (APP.appState.hoaImpact)    APP.appState.hoaImpact    = null;
      }
    } catch (_) { /* noop */ }
    if (typeof console !== 'undefined' && console.info) {
      console.info('[internalTools] cornea-' + reason + ' → cleared Toric Benefit / HOA Impact panels and stored results.');
    }
  }

  document.addEventListener('aiolsci:cornea-changed', function () {
    _resetTodayDependentPanels('changed');
  });
  // We INTENTIONALLY no longer react to 'aiolsci:cornea-cleared' — that
  // event was firing at every parser begin-clear (BEFORE the new cornea
  // lands), which would wipe the dependent UI prematurely and leave the
  // Toric Optimizer / Toric Benefit panels stuck in "no cornea" state
  // even though the new cornea was about to arrive.
})();
