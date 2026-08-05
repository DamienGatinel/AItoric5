// R60 contract test is superseded by R61 (test_toricOptimizerTab_r61_pupil_sweep_audit_contract.js).
// This stub remains only because the host file system refused the unlink ; the
// real assertions live in the R61 test. Delegate so a sweep "node tests/*.js"
// still produces a single OK line, without false-failing on the now-stale R60
// expectations.
require('./test_toricOptimizerTab_r61_pupil_sweep_audit_contract.js');
console.log('test_toricOptimizerTab_r60_pupil_sweep_contract OK (superseded by R61, delegated)');
