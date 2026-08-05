'use strict';

// Behavioural contract for the display-only half-disc radius. This explicitly
// guards against coupling the 20-D global search limit back into the viewport.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');
const ui = fs.readFileSync(path.join(root, 'src', 'ui', 'toricOptimizerTab.js'), 'utf8');
const match = ui.match(/function _hemiResolveDisplayRadiusD\([\s\S]*?\n  \}/);
if (!match) throw new Error('R470 hemi-disc contract: radius resolver is missing');
const context = { Number, Math };
vm.createContext(context);
vm.runInContext(match[0] + '\nthis.resolveRadius = _hemiResolveDisplayRadiusD;', context);
const radius = context.resolveRadius;

function assertEqual(actual, expected, label) {
  if (Math.abs(actual - expected) > 1e-9) {
    throw new Error('R470 hemi-disc contract: ' + label + ': ' + actual + ' !== ' + expected);
  }
}

assertEqual(radius(NaN, 0.25), 7.0, 'missing optimum uses 7 D');
assertEqual(radius(3.81, 0.25), 7.0, 'ordinary optimum uses 7 D');
assertEqual(radius(7.00, 0.25), 7.0, '7-D boundary');
assertEqual(radius(7.01, 0.25), 8.0, 'transition opens to 8 D');
assertEqual(radius(8.00, 0.25), 8.0, '8-D boundary');
assertEqual(radius(8.50, 0.25), 10.50, '8.50-D example includes +2 D');
assertEqual(radius(8.51, 0.25), 10.75, 'adaptive margin rounds up to evaluated grid');

if (!ui.includes('Math.min(surfaceMaxD, requestedDisplayMaxD)')) {
  throw new Error('R470 hemi-disc contract: viewport is not bounded by evaluated surface');
}
if (!ui.includes('_hemiState.R_GHOST_MAX_D = Math.max(10.0, R_MAX + 2.0)')) {
  throw new Error('R470 hemi-disc contract: interactive ghost does not follow adaptive radius');
}

console.log('PASS R470 adaptive 7/8/(optimum+2) D hemi-disc contract');
