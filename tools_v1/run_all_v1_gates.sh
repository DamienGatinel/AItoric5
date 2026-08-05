#!/usr/bin/env bash
# AItoric4 — IOL-plane transport v1 gate suite. Non-zero exit if any gate fails.
cd "$(dirname "$0")/.." || exit 2
fail=0
run() { echo "### $1"; node "$2" >"/tmp/aitoric4_gate.$$" 2>&1; rc=$?; tail -1 "/tmp/aitoric4_gate.$$"; [ $rc -ne 0 ] && { echo "  ^ FAILED (exit $rc)"; fail=1; }; }
run "R266 v1 freeze + pose-frame (19)"      tools_v1/r266_v1_freeze_gates.js
run "R267 post-integration contract"        tools_v1/r267_post_integration_contract.js
run "R268 toric optimizer shadow (25)"      tools_v1/r268_toric_shadow_integration.js
run "R269 toric shadow matrix (28 cases)"   tools_v1/r269_toric_shadow_matrix.js
run "R273 pupil geometry (28)"              tools_v1/r273_pupil_geometry_gates.js
run "R275 result-snapshot pupil geometry (14)" tools_v1/r275_result_snapshot_gates.js
run "R276b run identity (11)"                  tools_v1/r276b_run_identity_gates.js
run "R283 runtime physical gates (23)"           tools_v1/r283_runtime_gates.js
run "R285 vergence reference (28)"               tools_v1/r285_vergence_reference_gates.js
run "R286 pose identity (45)"                    tools_v1/r286_pose_identity_gates.js
run "R287 shadow base IOL (17)"                  tools_v1/r287_shadow_base_iol_gates.js
run "R288 atomic run context (34)"               tools_v1/r288_run_context_gates.js
run "R289 IOL nominal fit (42)"                  tools_v1/r289_iol_nominal_fit_gates.js
run "R290 physical amplitude (40)"               tools_v1/r290_physical_amplitude_gates.js
run "R291 result provenance (54)"                tools_v1/r291_provenance_gates.js
run "R292 convolution energy (38)"               tools_v1/r292_convolution_energy_gates.js
run "R293 browser load contract (21)"           tools_v1/r293_browser_load_contract.js
run "R294 ELP resolution (30)"                  tools_v1/r294_elp_resolution_gates.js
run "R295 v1 END-TO-END app path (19)"          tools_v1/r295_v1_end_to_end_app_path.js
run "R296 isolated hole repair (23)"            tools_v1/r296_isolated_hole_repair_gates.js r297_source_frame_hole_repair_gates.js r299_implant_map_isolated_node_gates.js
run "R276a snapshot identity contract (10)"    src/tests/test_r276_pupil_snapshot_identity_contract.js
rm -f /tmp/aitoric4_gate.$$
if [ $fail -eq 0 ]; then echo "ALL AITORIC4 V1 GATES PASSED"; else echo "SOME GATES FAILED"; fi
exit $fail
