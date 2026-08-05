// src/render/optotypeRender.js
//
// Rendu de stimuli/optotypes — extrait de src/app-monolith.js sans modification.
// 1 fonctions (APP=0, DOM=1).

// ============================================================
//  OPTOTYPE RENDERING
// ============================================================
function renderOptotypeStrip(text, dxRetMm, fEyeMm, logmar) {
  const letterArcmin = 5 * Math.pow(10, logmar);
  const letterHmm = fEyeMm * Math.tan(letterArcmin / 60 * Math.PI / 180);
  const letterHpx = Math.max(20, Math.round(letterHmm / dxRetMm));
  const fontSize = Math.max(12, Math.round(letterHpx * 0.9));
  const padding = 24;
  const canvas = /** @type {HTMLCanvasElement} */ (document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  ctx.font = `bold ${fontSize}px DejaVu Sans, Arial, sans-serif`;
  const metrics = ctx.measureText(text);
  const w = Math.ceil(metrics.width) + 2 * padding;
  const h = letterHpx + 2 * padding;
  canvas.width = w; canvas.height = h;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000';
  ctx.font = `bold ${fontSize}px DejaVu Sans, Arial, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.fillText(text, padding, padding);
  const imageData = ctx.getImageData(0, 0, w, h);
  const arr = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) arr[i] = imageData.data[i * 4] / 255.0;
  // v9 — Expose acuity / sampling info so downstream metrics can adapt.
  const arcminPerPx = (dxRetMm / fEyeMm) * (180 / Math.PI) * 60;
  const ppd = 60 / arcminPerPx;
  return {
    data: arr, w, h,
    text: text,
    logmar: logmar,
    dxRetMm: dxRetMm,
    fEyeMm: fEyeMm,
    arcminPerPx: arcminPerPx,
    ppd: ppd,
    letterHeightArcmin: letterArcmin,
    letterHpx: letterHpx
  };
}

