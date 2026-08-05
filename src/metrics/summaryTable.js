// src/metrics/summaryTable.js
//
// IMAGE-QUALITY SUMMARY TABLE — extrait de src/app-monolith.js sans modification.
// 3 fonctions (APP=0, DOM=1).

// ============================================================
//  IMAGE-QUALITY SUMMARY TABLE
// ------------------------------------------------------------
//  Renders a visible, tabular comparison of image-quality
//  metrics between the two previews (A vs B), shown under the
//  preview pair in each analysis section. Complements the
//  colour-coded badges displayed directly on the canvases.
// ============================================================

function _fmtIQ(v, digits, scale) {
  if (!Number.isFinite(v)) return '\u2014';
  var s = scale || 1;
  return (v * s).toFixed(digits == null ? 3 : digits);
}

function _deltaText(vA, vB, higherIsBetter, digits, scale) {
  if (!Number.isFinite(vA) || !Number.isFinite(vB)) return { text: '\u2014', color: '#94a3b8' };
  var s = scale || 1;
  var d = (vB - vA) * s;
  var color = '#64748b';
  if (Math.abs(d) > 1e-9) {
    var positive = (d > 0);
    var good = higherIsBetter ? positive : !positive;
    color = good ? '#15803d' : '#b91c1c';
  }
  var sign = d > 0 ? '+' : '';
  return { text: sign + d.toFixed(digits == null ? 3 : digits), color: color };
}

/**
 * Build a comparison table for a list of stimulus results.
 *
 * @param {string} containerId
 * @param {string} labelA  - header for column A (e.g. 'Uncorrected')
 * @param {string} labelB  - header for column B (e.g. 'Toric')
 * @param {Array<{kind:string, qA:object, qB:object, recognitionA?:object, recognitionB?:object}>} rows
 */
function renderIQSummaryTable(containerId, labelA, labelB, rows) {
  var cont = document.getElementById(containerId);
  if (!cont) return;
  if (!rows || !rows.length) {
    cont.innerHTML = '<div style="font-size:0.78em;color:#94a3b8;padding:6px;text-align:center;">' +
      'No image-quality data computed (preview disabled).</div>';
    return;
  }

  var html = '<div style="font-size:0.84em;font-weight:600;color:#0f3460;margin-bottom:4px;">' +
    'Image quality metrics (A = ' + labelA + ', B = ' + labelB + ')</div>';

  html += '<table style="width:100%;border-collapse:collapse;font-size:0.78em;background:#fff;' +
          'border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;">';
  html += '<thead style="background:#f1f5f9;color:#334155;">' +
    '<tr>' +
    '<th style="padding:5px 8px;text-align:left;">Stimulus</th>' +
    '<th style="padding:5px 8px;text-align:left;">Metric</th>' +
    '<th style="padding:5px 8px;text-align:right;">' + labelA + ' (A)</th>' +
    '<th style="padding:5px 8px;text-align:right;">' + labelB + ' (B)</th>' +
    '<th style="padding:5px 8px;text-align:right;">\u0394 (B\u2212A)</th>' +
    '</tr></thead><tbody>';

  rows.forEach(function(row) {
    var kind = row.kind;
    var qA = row.qA || {}, qB = row.qB || {};
    var isNight = (row.metricMode === 'night') || (qA.mode === 'night') || (qB.mode === 'night');
    var label = _stimulusLabel(kind || (isNight ? 'night' : 'letters'));

    var cellStyle = 'padding:4px 8px;border-top:1px solid #f1f5f9;';
    function line(metricLabel, key, digits, scale, higherIsBetter, firstRow) {
      var rowspanStr = firstRow
        ? '<td rowspan="' + firstRow.span + '" style="padding:5px 8px;border-top:1px solid #e5e7eb;background:#fafbfc;font-weight:600;color:#0f3460;vertical-align:top;">' + firstRow.text + '</td>'
        : '';
      var dx = _deltaText(qA[key], qB[key], higherIsBetter, digits, scale);
      return '<tr>' + rowspanStr +
        '<td style="' + cellStyle + 'color:#475569;">' + metricLabel + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(qA[key], digits, scale) + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(qB[key], digits, scale) + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;color:' + dx.color + ';font-weight:600;">' + dx.text + '</td>' +
      '</tr>';
    }

    var metricsList;
    if (isNight) {
      metricsList = [
        ['Night IQ /100',      'score',          1, 1, true],
        ['SSIM',               'ssim',           3, 1, true],
        ['Shape corr. (NCC)',  'corr',           3, 1, true],
        ['Peak retention',     'peakRetention',  3, 1, true],
        ['Halo penalty',       'haloPenalty',    3, 1, false]
      ];
    } else {
      metricsList = [
        ['Readability /100',   'score',                   1, 1, true],
        ['SSIM',               'ssim',                    3, 1, true],
        ['Shape corr. (NCC)',  'corr',                    3, 1, true],
        ['Stroke contrast',    'strokeContrastRetention', 3, 1, true],
        ['Edge retention',     'edgeRetention',           3, 1, true],
        ['Ink leakage (smear)','inkLeakage',              3, 1, false]
      ];
    }

    metricsList.forEach(function(spec, i) {
      var firstRow = (i === 0) ? { span: metricsList.length, text: label } : null;
      html += line(spec[0], spec[1], spec[2], spec[3], spec[4], firstRow);
    });

    // Recognition / orientation margin row if available.
    // Sloan letters return a letter-recognition margin; Landolt C and Tumbling E
    // return an orientation-discrimination margin (bestOrientation is set).
    // Label and companion probability row adapt accordingly.
    if (row.recognitionA || row.recognitionB) {
      var rA = row.recognitionA, rB = row.recognitionB;
      var rAm = rA ? rA.margin : NaN;
      var rBm = rB ? rB.margin : NaN;
      var dxRec = _deltaText(rAm, rBm, true, 3);

      var isOrientationMargin =
        !!((rA && rA.bestOrientation) || (rB && rB.bestOrientation));
      var recLabel = isOrientationMargin
        ? 'Orientation margin'
        : 'Recognition margin (Sloan)';

      html += '<tr>' +
        '<td style="' + cellStyle + 'color:#475569;">' + recLabel + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(rAm, 3) + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(rBm, 3) + '</td>' +
        '<td style="' + cellStyle + 'text-align:right;color:' + dxRec.color + ';font-weight:600;">' + dxRec.text + '</td>' +
        '</tr>';

      // Companion probability row (Sloan probability / Orientation probability)
      var pA = rA ? rA.probabilityTrue : NaN;
      var pB = rB ? rB.probabilityTrue : NaN;
      if (Number.isFinite(pA) || Number.isFinite(pB)) {
        var dxP = _deltaText(pA, pB, true, 3);
        var probLabel = isOrientationMargin ? 'Orientation probability' : 'Sloan probability';
        html += '<tr>' +
          '<td style="' + cellStyle + 'color:#475569;">' + probLabel + '</td>' +
          '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(pA, 3) + '</td>' +
          '<td style="' + cellStyle + 'text-align:right;">' + _fmtIQ(pB, 3) + '</td>' +
          '<td style="' + cellStyle + 'text-align:right;color:' + dxP.color + ';font-weight:600;">' + dxP.text + '</td>' +
          '</tr>';
      }
    }
  });

  html += '</tbody></table>';
  html += '<div style="font-size:0.72em;color:#64748b;margin-top:3px;line-height:1.4;">' +
    'Higher = better, except \u201cHalo penalty\u201d and \u201cInk leakage\u201d (lower = better). ' +
    '\u0394 in green means B improves on A; red means B degrades.</div>';

  cont.innerHTML = html;
}

