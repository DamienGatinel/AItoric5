'use strict';
// ============================================================================
//  implantMapRepair.js — R299
//
//  REPAIR AN ISOLATED MISSING SAMPLE IN AN IMPLANT MAP, ON THE MAP'S OWN GRID.
//
//  Measured, not assumed. The vendored Clareon map contains exactly ONE node
//  that is invalid while its four neighbours are valid — 1 out of 19 881. The
//  R266 gate loader has always repaired it inline; the application's import
//  path (parseImplantCSV / XLSX / JSON) never did.
//
//  That single node is not a small problem. bilinearInterp() returns NaN as
//  soon as any of the four corners of its cell is NaN, so ONE bad map node
//  invalidates a square of side 2 x (map pitch) in the sampled pupil OPD. With
//  a map pitch of ~0.045 mm and a 512-node pupil grid over 4 mm, that is an
//  axis-aligned block of 11 x 11 to 12 x 12 pupil nodes — an INTERIOR hole,
//  which the v1 topology guard refuses, correctly and totally.
//
//  This is the frame in which the artefact is still one node, so this is where
//  it must be repaired. Downstream repairs (R296 in the combined field, R297 in
//  the posed source frame) cannot help: by then the defect is a large block,
//  and bridging a block would be inventing physics.
//
//  The rule is deliberately narrow and always declared:
//    * only a node whose FOUR neighbours all carry data — never a cluster,
//      never a node on the map border, never the exterior of the optic;
//    * value = mean of those four neighbours, nothing else;
//    * capped: beyond the cap nothing is repaired at all, because a map with
//      many such nodes is a map with a real problem, not an artefact;
//    * the result is recorded on the grid as `isolatedNodeRepair`.
//
//  It never removes an exterior NaN: the 7 081 NaN outside the Clareon optic
//  are the aperture, and they stay.
// ============================================================================
(function (root) {

  function repairImplantMapIsolatedNodes(grid, opts) {
    opts = opts || {};
    var cap = Number.isFinite(+opts.maxIsolatedNodeRepair) ? +opts.maxIsolatedNodeRepair : 64;
    var out = { repaired: 0, aborted: false, cap: cap, scanned: 0, nodes: [] };
    if (!grid || !grid.w || !(grid.nx > 2) || !(grid.ny > 2)) {
      out.reason = 'not_a_2d_map';
      return out;
    }
    var w = grid.w, nx = grid.nx, ny = grid.ny;
    out.scanned = nx * ny;

    var cand = [];
    for (var j = 1; j < ny - 1 && !out.aborted; j++) {
      for (var i = 1; i < nx - 1; i++) {
        var k = j * nx + i;
        if (Number.isFinite(w[k])) continue;
        var a = w[k - 1], b = w[k + 1], c = w[k - nx], d = w[k + nx];
        if (!(Number.isFinite(a) && Number.isFinite(b)
              && Number.isFinite(c) && Number.isFinite(d))) continue;
        cand.push([k, 0.25 * (a + b + c + d), i, j]);
        if (cand.length > cap) { out.aborted = true; break; }
      }
    }
    if (out.aborted) {
      out.note = 'More than ' + cap + ' isolated nodes: nothing repaired. A map with '
        + 'that many holes has a real problem and must not be patched silently.';
      return out;
    }
    for (var m = 0; m < cand.length; m++) {
      w[cand[m][0]] = cand[m][1];
      out.nodes.push({ ix: cand[m][2], iy: cand[m][3] });
    }
    out.repaired = cand.length;
    return out;
  }

  // Applied at every import exit point. Returns the SAME grid object so it can
  // be dropped into a `return` chain without changing any call site's contract.
  function withIsolatedNodesRepaired(grid, label, opts) {
    try {
      if (!grid || !grid.w) return grid;
      var r = repairImplantMapIsolatedNodes(grid, opts);
      grid.isolatedNodeRepair = r;
      // R299a — the map is decoded and revalidated on every access, so an
      // unconditional log printed the same line ~150 times in one session and
      // buried everything else. The repair itself is unchanged and still runs
      // on every decode (each decode is a fresh array); only the REPORTING is
      // deduplicated, keyed on what actually distinguishes one case from
      // another. Repeated identical repairs of the same map are not new
      // information; a different map, count or refusal still speaks up.
      var key = (label || '') + '|' + r.repaired + '|' + r.aborted + '|' + r.scanned
        + '|' + (r.nodes.length ? r.nodes[0].ix + ',' + r.nodes[0].iy : '');
      withIsolatedNodesRepaired._seen = withIsolatedNodesRepaired._seen || {};
      if (withIsolatedNodesRepaired._seen[key]) return grid;
      withIsolatedNodesRepaired._seen[key] = 1;
      if (r.repaired > 0 && typeof console !== 'undefined' && console.info) {
        console.info('[R299 AIOLsci] ' + (label || 'carte implant') + ' : '
          + r.repaired + ' nœud(s) isolé(s) réparé(s) sur ' + r.scanned
          + ' (moyenne des 4 voisins). Sans cette réparation, chacun creuse un bloc '
          + 'de ~2 pas de carte dans l\'OPD échantillonné et bloque le modèle v1.'
          + (r.nodes.length ? ' Nœud(s) : '
              + r.nodes.slice(0, 8).map(function (nd) { return '(' + nd.ix + ',' + nd.iy + ')'; }).join(' ')
              : '')
          + ' — message affiché une seule fois par cas.');
      } else if (r.aborted && typeof console !== 'undefined' && console.warn) {
        console.warn('[R299 AIOLsci] ' + (label || 'carte implant')
          + ' : plus de ' + r.cap + ' nœuds isolés — aucune réparation. ' + r.note);
      }
    } catch (_e) {}
    return grid;
  }

  var api = {
    repairImplantMapIsolatedNodes: repairImplantMapIsolatedNodes,
    withIsolatedNodesRepaired: withIsolatedNodesRepaired
  };
  root.AIOLsciImplantMapRepair = api;
  root.repairImplantMapIsolatedNodes = repairImplantMapIsolatedNodes;
  root.withIsolatedNodesRepaired = withIsolatedNodesRepaired;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

})(typeof globalThis !== 'undefined' ? globalThis : this);
