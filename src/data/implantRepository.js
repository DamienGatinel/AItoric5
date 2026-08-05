// src/data/implantRepository.js
//
// Facade d'acces aux cartes de front d'onde d'implants.
//
// Ce registre est DATA-DRIVEN : pour ajouter un implant, il suffit d'ajouter
// une entree dans l'objet REGISTRY ci-dessous (et d'ajouter la constante
// DEMO_IMPLANT_*_B64 correspondante dans demoData.js). loadDemo() dans
// app-monolith.js itere automatiquement sur le registre.
//
// OBJECTIF
//   - Point d'entree unique pour charger une carte d'implant, quelle que soit
//     sa provenance (base64 inline, fichier chiffre, base SQLite, paquet signe).
//   - Hook naturel pour le chiffrement futur : il suffira de modifier
//     loadBase64() pour ajouter une etape de dechiffrement.
//
// STRUCTURE D'UNE ENTREE
//   {
//     varName:     "DEMO_IMPLANT_MONO_B64",   // global contenant le base64
//     displayName: "Tecnis ZCB00 - Monofocal",// libelle affiche
//     color:       "#2563eb",                 // couleur des graphiques
//     category:    "monofocal"                // "monofocal" | "edof" | "trifocal"
//   }
//
// API EXPOSEE (APP.data.implantRepository)
//   - list()                 : [ids]    — implants effectivement disponibles
//   - listByCategory(cat)    : [ids]    — filtrage par categorie
//   - has(id)                : boolean
//   - loadBase64(id)         : string   — base64 de la carte (hook chiffrement)
//   - getMetadata(id)        : {varName, displayName, color, category, size}
//   - describe(id)           : alias historique de getMetadata
//
// Doit etre charge APRES src/data/demoData.js.

(function () {
  "use strict";

  // ═══════════════════════════════════════════════════════════════════════
  //  REGISTRE DES IMPLANTS
  // ═══════════════════════════════════════════════════════════════════════
  // Ordre d'affichage = ordre de declaration dans chaque categorie.
  // L'ordre final est : toute la categorie monofocal, puis edof, puis trifocal.

  var REGISTRY = {

    // ===== Update 06.10.26 - wavefronts (81 implants) =====
    // -- MONOFOCAL (Update 06.10.26) --
    avansee_cp_t4_22_0d_cyl2_25d_a_excellent: { varName: "DEMO_IMPLANT_AVANSEE_CP_T4_22_0D_CYL2_25D_A_EXCELLENT_B64", displayName: "Avansee CP T4 +22.0D CYL2.25D - A - excellent - Monofocal Toric", color: "#7c3aed", category: "monofocal" },
    avansee_cp_t4_22_0d_cyl2_25d_a_second_excellent: { varName: "DEMO_IMPLANT_AVANSEE_CP_T4_22_0D_CYL2_25D_A_SECOND_EXCELLENT_B64", displayName: "Avansee CP T4 +22.0D CYL2.25D - A - second - excellent - Monofocal Toric", color: "#7c3aed", category: "monofocal" },
    avansee_cp_t4_22_0d_cyl2_25d_b_excellent: { varName: "DEMO_IMPLANT_AVANSEE_CP_T4_22_0D_CYL2_25D_B_EXCELLENT_B64", displayName: "Avansee CP T4 +22.0D CYL2.25D - B - excellent - Monofocal Toric", color: "#7c3aed", category: "monofocal" },
    avansee_cp_t4_22_0d_cyl2_25d_b_second_excellent: { varName: "DEMO_IMPLANT_AVANSEE_CP_T4_22_0D_CYL2_25D_B_SECOND_EXCELLENT_B64", displayName: "Avansee CP T4 +22.0D CYL2.25D - B - second - excellent - Monofocal Toric", color: "#7c3aed", category: "monofocal" },
    avansee_cp2_2v_monofocal_22_0d_a_first_some_tilt: { varName: "DEMO_IMPLANT_AVANSEE_CP2_2V_MONOFOCAL_22_0D_A_FIRST_SOME_TILT_B64", displayName: "Avansee CP2.2V monofocal 22.0D - A - first - some tilt - Monofocal", color: "#2563eb", category: "monofocal" },
    avansee_cp2_2v_monofocal_22_0d_a_second_some_tilt: { varName: "DEMO_IMPLANT_AVANSEE_CP2_2V_MONOFOCAL_22_0D_A_SECOND_SOME_TILT_B64", displayName: "Avansee CP2.2V monofocal 22.0D - A - second - some tilt - Monofocal", color: "#2563eb", category: "monofocal" },
    avansee_cp2_2v_monofocal_22_0d_b_first_some_tilt: { varName: "DEMO_IMPLANT_AVANSEE_CP2_2V_MONOFOCAL_22_0D_B_FIRST_SOME_TILT_B64", displayName: "Avansee CP2.2V monofocal 22.0D -B - first - some tilt - Monofocal", color: "#2563eb", category: "monofocal" },
    avansee_cp2_2v_monofocal_22_0d_b_second_some_tilt: { varName: "DEMO_IMPLANT_AVANSEE_CP2_2V_MONOFOCAL_22_0D_B_SECOND_SOME_TILT_B64", displayName: "Avansee CP2.2V monofocal 22.0D -B - second - some tilt - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_a_first_good_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_A_FIRST_GOOD_QUALITY_B64", displayName: "B&L Envista Aspire +22.0D - A - first - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "B&L Envista Aspire +22.0D - A - second - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_a_third_best_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_A_THIRD_BEST_QUALITY_B64", displayName: "B&L Envista Aspire +22.0D - A - third - best quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_b_first_good_quality_some_coma: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_B_FIRST_GOOD_QUALITY_SOME_COMA_B64", displayName: "B&L Envista Aspire +22.0D - B - first - good quality - some coma - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_b_second_good_quality_some_coma: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_B_SECOND_GOOD_QUALITY_SOME_COMA_B64", displayName: "B&L Envista Aspire +22.0D - B - second - good quality - some coma - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_aspire_22_0d_b_third_good_quality_some_coma: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ASPIRE_22_0D_B_THIRD_GOOD_QUALITY_SOME_COMA_B64", displayName: "B&L Envista Aspire +22.0D - B - third - good quality - some coma - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_monofocal_mx60pl_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_MONOFOCAL_MX60PL_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "B&L Envista monofocal MX60PL +22.0D - A - First -excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_monofocal_mx60pl_22_0d_a_second_best_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_MONOFOCAL_MX60PL_22_0D_A_SECOND_BEST_QUALITY_B64", displayName: "B&L Envista monofocal MX60PL +22.0D - A - second -best quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_monofocal_mx60pl_22_0d_b_first_medium_quality_coma: { varName: "DEMO_IMPLANT_B_L_ENVISTA_MONOFOCAL_MX60PL_22_0D_B_FIRST_MEDIUM_QUALITY_COMA_B64", displayName: "B&L Envista monofocal MX60PL +22.0D - B - First -medium quality - coma - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_envista_monofocal_mx60pl_22_0d_b_second_medium_quality_coma: { varName: "DEMO_IMPLANT_B_L_ENVISTA_MONOFOCAL_MX60PL_22_0D_B_SECOND_MEDIUM_QUALITY_COMA_B64", displayName: "B&L Envista monofocal MX60PL +22.0D - B - second -medium quality - coma - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_nidek_eyecee_monofocal_22_0d_b_first_excellent_quality_but_some_dust: { varName: "DEMO_IMPLANT_B_L_NIDEK_EYECEE_MONOFOCAL_22_0D_B_FIRST_EXCELLENT_QUALITY_BUT_SOME_DUST_B64", displayName: "B&L Nidek Eyecee monofocal +22.0D B - first - excellent quality but some dust - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_nidek_eyecee_monofocal_22_0d_b_second_excellent_quality_but_some_dust: { varName: "DEMO_IMPLANT_B_L_NIDEK_EYECEE_MONOFOCAL_22_0D_B_SECOND_EXCELLENT_QUALITY_BUT_SOME_DUST_B64", displayName: "B&L Nidek Eyecee monofocal +22.0D B - second - excellent quality but some dust - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_nidek_eyecee_monofocal_22_0d_a_first_good_quality: { varName: "DEMO_IMPLANT_B_L_NIDEK_EYECEE_MONOFOCAL_22_0D_A_FIRST_GOOD_QUALITY_B64", displayName: "B&L Nidek Eyecee monofocal +22.0D -A - first - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_nidek_eyecee_monofocal_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_NIDEK_EYECEE_MONOFOCAL_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "B&L Nidek Eyecee monofocal +22.0D -A - first -excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    cristalens_artis_prime_22_0d_a_first_excellent_quality_small_dust: { varName: "DEMO_IMPLANT_CRISTALENS_ARTIS_PRIME_22_0D_A_FIRST_EXCELLENT_QUALITY_SMALL_DUST_B64", displayName: "Cristalens Artis Prime +22.0D - A - first - excellent quality small dust - Monofocal", color: "#2563eb", category: "monofocal" },
    cristalens_artis_prime_22_0d_a_second_best_quality: { varName: "DEMO_IMPLANT_CRISTALENS_ARTIS_PRIME_22_0D_A_SECOND_BEST_QUALITY_B64", displayName: "Cristalens Artis Prime +22.0D - A - second - best quality - Monofocal", color: "#2563eb", category: "monofocal" },
    cristalens_artis_prime_22_0d_a_second_excellent_quality_small_dust: { varName: "DEMO_IMPLANT_CRISTALENS_ARTIS_PRIME_22_0D_A_SECOND_EXCELLENT_QUALITY_SMALL_DUST_B64", displayName: "Cristalens Artis Prime +22.0D - A - second - excellent quality small dust - Monofocal", color: "#2563eb", category: "monofocal" },
    cristalens_artis_prime_22_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_CRISTALENS_ARTIS_PRIME_22_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "Cristalens Artis Prime +22.0D - A - second - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_aa_22_0d_a_excellent_quality_first: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AA_22_0D_A_EXCELLENT_QUALITY_FIRST_B64", displayName: "Humanoptics ASPIRA-aA +22.0D - A - excellent quality - first - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_aa_22_0d_a_excellent_quality_second: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AA_22_0D_A_EXCELLENT_QUALITY_SECOND_B64", displayName: "Humanoptics ASPIRA-aA +22.0D - A - excellent quality - second - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_aa_22_0d_b_good_quality_first: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AA_22_0D_B_GOOD_QUALITY_FIRST_B64", displayName: "Humanoptics ASPIRA-aA +22.0D - B - good quality - first - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_aa_22_0d_b_good_quality_second: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AA_22_0D_B_GOOD_QUALITY_SECOND_B64", displayName: "Humanoptics ASPIRA-aA +22.0D - B - good quality - second - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_axa_xl_optic_22_0d_a_excellent_quality_first: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AXA_XL_OPTIC_22_0D_A_EXCELLENT_QUALITY_FIRST_B64", displayName: "Humanoptics ASPIRA-aXA XL Optic +22.0D - A - excellent quality - First - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_axa_xl_optic_22_0d_a_excellent_quality_second: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AXA_XL_OPTIC_22_0D_A_EXCELLENT_QUALITY_SECOND_B64", displayName: "Humanoptics ASPIRA-aXA XL Optic +22.0D - A - excellent quality - second - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_axa_xl_optic_22_0d_b_excellent_quality_first: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AXA_XL_OPTIC_22_0D_B_EXCELLENT_QUALITY_FIRST_B64", displayName: "Humanoptics ASPIRA-aXA XL Optic +22.0D - B - excellent quality - First - Monofocal", color: "#2563eb", category: "monofocal" },
    humanoptics_aspira_axa_xl_optic_22_0d_b_excellent_quality_second: { varName: "DEMO_IMPLANT_HUMANOPTICS_ASPIRA_AXA_XL_OPTIC_22_0D_B_EXCELLENT_QUALITY_SECOND_B64", displayName: "Humanoptics ASPIRA-aXA XL Optic +22.0D - B - excellent quality - Second - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_20_0d_a_first_goodquality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_20_0D_A_FIRST_GOODQUALITY_B64", displayName: "Nidek NSP-3 20.0D -A - first - goodquality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_20_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_20_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 20.0D -A - second - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_20_0d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_20_0D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Nidek NSP-3 20.0D -B - first - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_20_0d_b_second_medium_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_20_0D_B_SECOND_MEDIUM_QUALITY_B64", displayName: "Nidek NSP-3 20.0D -B - second - medium quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_30_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_30_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Nidek NSP-3 30.0D -A - first - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_30_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_30_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 30.0D -A - second - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_30_0d_b_first_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_30_0D_B_FIRST_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 30.0D -B - first - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_30_0d_b_second_very_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_30_0D_B_SECOND_VERY_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 30.0D -B - second - very good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_9d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_9D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Nidek NSP-3 9D -A - first - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_9d_a_second_excellent_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_9D_A_SECOND_EXCELLENT_QUALITY_B64", displayName: "Nidek NSP-3 9D -A - second - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_9d_a_second_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_9D_A_SECOND_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 9D -A - second - good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_9d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_9D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Nidek NSP-3 9D -B - first - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    nidek_nsp_3_9d_b_second_very_good_quality: { varName: "DEMO_IMPLANT_NIDEK_NSP_3_9D_B_SECOND_VERY_GOOD_QUALITY_B64", displayName: "Nidek NSP-3 9D -B - second - very good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    ophtec_precizon_go_22d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_GO_22D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Ophtec Precizon Go 22D- A- First - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    ophtec_precizon_go_22d_a_second_excellent_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_GO_22D_A_SECOND_EXCELLENT_QUALITY_B64", displayName: "Ophtec Precizon Go 22D- A- second - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    ophtec_precizon_go_22d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_GO_22D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Ophtec Precizon Go 22D- B- First - excellent quality - Monofocal", color: "#2563eb", category: "monofocal" },
    ophtec_precizon_go_22d_b_second_very_good_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_GO_22D_B_SECOND_VERY_GOOD_QUALITY_B64", displayName: "Ophtec Precizon Go 22D- B- second- very good quality - Monofocal", color: "#2563eb", category: "monofocal" },
    // -- EDOF (Update 06.10.26) --
    b_l_luxlife_20_0d_2_2_3_4d_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_20_0D_2_2_3_4D_FIRST_EXCELLENT_QUALITY_B64", displayName: "B&L Luxlife 20.0D +2.2 +3.4D - first - excellent quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxlife_20_0d_2_2_3_4d_second_best_quality: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_20_0D_2_2_3_4D_SECOND_BEST_QUALITY_B64", displayName: "B&L Luxlife 20.0D +2.2 +3.4D - second - best quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxlife_22_0d_2_2_3_4d_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_22_0D_2_2_3_4D_FIRST_EXCELLENT_QUALITY_B64", displayName: "B&L Luxlife 22.0D +2.2 +3.4D - first - excellent quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxlife_22_0d_2_2_3_4d_second_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_22_0D_2_2_3_4D_SECOND_EXCELLENT_QUALITY_B64", displayName: "B&L Luxlife 22.0D +2.2 +3.4D - second - excellent quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxlife_30_0d_2_2_3_4d_first_excellent_quality_with_bubble: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_30_0D_2_2_3_4D_FIRST_EXCELLENT_QUALITY_WITH_BUBBLE_B64", displayName: "B&L Luxlife 30.0D +2.2 +3.4D - first - excellent quality with bubble - EDOF", color: "#059669", category: "edof" },
    b_l_luxlife_30_0d_2_2_3_4d_second_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXLIFE_30_0D_2_2_3_4D_SECOND_EXCELLENT_QUALITY_B64", displayName: "B&L Luxlife 30.0D +2.2 +3.4D -second - excellent quality - EDOF", color: "#059669", category: "edof" },
    j_j_eyhance_22_0d_a_first_best_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_A_FIRST_BEST_QUALITY_B64", displayName: "J&J Eyhance 22.0D - A - first -best quality - EDOF", color: "#059669", category: "edof" },
    j_j_eyhance_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "J&J Eyhance 22.0D - A - first -excellent quality - EDOF", color: "#059669", category: "edof" },
    j_j_eyhance_22_0d_a_second_excellent_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_A_SECOND_EXCELLENT_QUALITY_B64", displayName: "J&J Eyhance 22.0D - A - second -excellent quality - EDOF", color: "#059669", category: "edof" },
    j_j_eyhance_22_0d_a_second_excellent_quality_slightly_decentered: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_A_SECOND_EXCELLENT_QUALITY_SLIGHTLY_DECENTERED_B64", displayName: "J&J Eyhance 22.0D - A - second -excellent quality slightly decentered - EDOF", color: "#059669", category: "edof" },
    j_j_eyhance_22_0d_toric_2_25_a_first_best_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_TORIC_2_25_A_FIRST_BEST_QUALITY_B64", displayName: "J&J Eyhance 22.0D Toric 2.25 - A - first -best quality - EDOF Toric", color: "#7c3aed", category: "edof" },
    j_j_eyhance_22_0d_toric_2_25_a_first_good_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_TORIC_2_25_A_FIRST_GOOD_QUALITY_B64", displayName: "J&J Eyhance 22.0D Toric 2.25 - A - first good quality - EDOF Toric", color: "#7c3aed", category: "edof" },
    j_j_eyhance_22_0d_toric_2_25_b_first_best_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_TORIC_2_25_B_FIRST_BEST_QUALITY_B64", displayName: "J&J Eyhance 22.0D Toric 2.25 - B - first -best quality - EDOF Toric", color: "#7c3aed", category: "edof" },
    j_j_eyhance_22_0d_toric_2_25_b_second_excellent_quality: { varName: "DEMO_IMPLANT_J_J_EYHANCE_22_0D_TORIC_2_25_B_SECOND_EXCELLENT_QUALITY_B64", displayName: "J&J Eyhance 22.0D Toric 2.25 - B - second -excellent quality - EDOF Toric", color: "#7c3aed", category: "edof" },
    // -- TRIFOCAL (Update 06.10.26) --
    b_l_envista_envy_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ENVY_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "B&L Envista Envy +22.0D - A - first - excellent quality - Trifocal", color: "#dc2626", category: "trifocal" },
    b_l_envista_envy_22_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ENVY_22_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "B&L Envista Envy +22.0D - A - second- good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    b_l_envista_envy_22_0d_b_first_very_good_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ENVY_22_0D_B_FIRST_VERY_GOOD_QUALITY_B64", displayName: "B&L Envista Envy +22.0D -B - first - very good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    b_l_envista_envy_22_0d_b_second_medium_quality: { varName: "DEMO_IMPLANT_B_L_ENVISTA_ENVY_22_0D_B_SECOND_MEDIUM_QUALITY_B64", displayName: "B&L Envista Envy +22.0D -B - second - medium quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aa_22_0d_a_first_good_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AA_22_0D_A_FIRST_GOOD_QUALITY_B64", displayName: "Humanoptics Triva-aA +22.0D - A - First - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aa_22_0d_a_second_good_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AA_22_0D_A_SECOND_GOOD_QUALITY_B64", displayName: "Humanoptics Triva-aA +22.0D - A - second - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aa_22_0d_b_first_medium_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AA_22_0D_B_FIRST_MEDIUM_QUALITY_B64", displayName: "Humanoptics Triva-aA +22.0D - B - first - medium quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aa_22_0d_b_second_medium_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AA_22_0D_B_SECOND_MEDIUM_QUALITY_B64", displayName: "Humanoptics Triva-aA +22.0D - B - second - medium quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aay_22_5d_first_excellent_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AAY_22_5D_FIRST_EXCELLENT_QUALITY_B64", displayName: "Humanoptics Triva-aAY +22.5D - First - excellent quality - Trifocal", color: "#dc2626", category: "trifocal" },
    humanoptics_triva_aay_22_5d_second_best_quality: { varName: "DEMO_IMPLANT_HUMANOPTICS_TRIVA_AAY_22_5D_SECOND_BEST_QUALITY_B64", displayName: "Humanoptics Triva-aAY +22.5D - second - best quality - Trifocal", color: "#dc2626", category: "trifocal" },
    ophtec_precizon_prebyopic_22d_add_2_75_a_first_good_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_PREBYOPIC_22D_ADD_2_75_A_FIRST_GOOD_QUALITY_B64", displayName: "Ophtec Precizon Prebyopic 22D Add +2.75- A- First - good quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    ophtec_precizon_prebyopic_22d_add_2_75_a_second_excellent_quality: { varName: "DEMO_IMPLANT_OPHTEC_PRECIZON_PREBYOPIC_22D_ADD_2_75_A_SECOND_EXCELLENT_QUALITY_B64", displayName: "Ophtec Precizon Prebyopic 22D Add +2.75- A- second - excellent quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    ophthalmo_pro_maxvision_am3uxl22_a_first_good_quality: { varName: "DEMO_IMPLANT_OPHTHALMO_PRO_MAXVISION_AM3UXL22_A_FIRST_GOOD_QUALITY_B64", displayName: "Ophthalmo Pro Maxvision AM3UXL22 - A - First - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    ophthalmo_pro_maxvision_am3uxl22_a_second_good_quality: { varName: "DEMO_IMPLANT_OPHTHALMO_PRO_MAXVISION_AM3UXL22_A_SECOND_GOOD_QUALITY_B64", displayName: "Ophthalmo Pro Maxvision AM3UXL22 - A - Second - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    ophthalmo_pro_maxvision_am3uxl22_b_first_best_quality: { varName: "DEMO_IMPLANT_OPHTHALMO_PRO_MAXVISION_AM3UXL22_B_FIRST_BEST_QUALITY_B64", displayName: "Ophthalmo Pro Maxvision AM3UXL22 - B - First - best quality - Trifocal", color: "#dc2626", category: "trifocal" },
    ophthalmo_pro_maxvision_am3uxl22_b_first_good_quality: { varName: "DEMO_IMPLANT_OPHTHALMO_PRO_MAXVISION_AM3UXL22_B_FIRST_GOOD_QUALITY_B64", displayName: "Ophthalmo Pro Maxvision AM3UXL22 - B - First - good quality - Trifocal", color: "#dc2626", category: "trifocal" },

// REGISTRY auto-generated by generate_aiolsci_library.py
// Paste between 'var REGISTRY = {' and the closing '};'

    // ╔══════════════════════════════════════════════════════════════════════
    // ║  MONOFOCAL
    // ╚══════════════════════════════════════════════════════════════════════
    alcon_acrysof_ma60ac_10_0d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_10_0D_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_10.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ac_14_0d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_14_0D_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_14.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ac_22_0_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_22_0_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_22.0 - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ac_30_0d_b_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_30_0D_B_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_30.0D_B - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ac_30_0d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_30_0D_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_30.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ac_b_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60AC_B_FIRST_B64", displayName: "Alcon_Acrysof_MA60AC_B - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_ma60ma_5_0d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_MA60MA_5_0D_FIRST_B64", displayName: "Alcon_Acrysof_MA60MA_5.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_acrysof_sn60at_35_0d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_SN60AT_35_0D_FIRST_B64", displayName: "Alcon_Acrysof_SN60AT_35.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_clareon_cna0t0_20_0_b_first: { varName: "DEMO_IMPLANT_ALCON_CLAREON_CNA0T0_20_0_B_FIRST_B64", displayName: "Alcon_Clareon_CNA0T0_20.0_B - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_clareon_cna0t0_20_0_first: { varName: "DEMO_IMPLANT_ALCON_CLAREON_CNA0T0_20_0_FIRST_B64", displayName: "Alcon_Clareon_CNA0T0_20.0 - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_clareon_cna0t0_22_0_first: { varName: "DEMO_IMPLANT_ALCON_CLAREON_CNA0T0_22_0_FIRST_B64", displayName: "Alcon_Clareon_CNA0T0_22.0 - Monofocal", color: "#2563eb", category: "monofocal" },
    alcon_mta4u0_20_0d_first: { varName: "DEMO_IMPLANT_ALCON_MTA4U0_20_0D_FIRST_B64", displayName: "Alcon_MTA4U0_20.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_0d_first_good_quality: { varName: "DEMO_IMPLANT_BVI_MICROPURE_0D_FIRST_GOOD_QUALITY_B64", displayName: "BVI_micropure_0D good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_14_0d_first_best_quality: { varName: "DEMO_IMPLANT_BVI_MICROPURE_14_0D_FIRST_BEST_QUALITY_B64", displayName: "BVI_micropure_14.0D best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_15_0d_some_coma_first: { varName: "DEMO_IMPLANT_BVI_MICROPURE_15_0D_SOME_COMA_FIRST_B64", displayName: "BVI_micropure_15.0D_some_coma - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_18_0d_first_best_quality_some_asymmetry: { varName: "DEMO_IMPLANT_BVI_MICROPURE_18_0D_FIRST_BEST_QUALITY_SOME_ASYMMETRY_B64", displayName: "BVI_micropure_18.0D best_quality_some_asymmetry - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_19_5d_first_some_asymmetry: { varName: "DEMO_IMPLANT_BVI_MICROPURE_19_5D_FIRST_SOME_ASYMMETRY_B64", displayName: "BVI_micropure_19.5D some_asymmetry - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_1d_first_mires_not_on_axis: { varName: "DEMO_IMPLANT_BVI_MICROPURE_1D_FIRST_MIRES_NOT_ON_AXIS_B64", displayName: "BVI_micropure_1D mires_not_on_axis - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_24d_some_coma_first: { varName: "DEMO_IMPLANT_BVI_MICROPURE_24D_SOME_COMA_FIRST_B64", displayName: "BVI_micropure_24D_some_coma - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_30d_first_best_quality: { varName: "DEMO_IMPLANT_BVI_MICROPURE_30D_FIRST_BEST_QUALITY_B64", displayName: "BVI_micropure_30D best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    bvi_micropure_8d_first: { varName: "DEMO_IMPLANT_BVI_MICROPURE_8D_FIRST_B64", displayName: "BVI_micropure_8D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_akreos_10_0d_first: { varName: "DEMO_IMPLANT_B_L_AKREOS_10_0D_FIRST_B64", displayName: "B_L_Akreos_10.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_akreos_20_0d_first: { varName: "DEMO_IMPLANT_B_L_AKREOS_20_0D_FIRST_B64", displayName: "B_L_Akreos_20.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_akreos_30_0d_first: { varName: "DEMO_IMPLANT_B_L_AKREOS_30_0D_FIRST_B64", displayName: "B_L_Akreos_30.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_crystal_10d_a_first_best_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_CRYSTAL_10D_A_FIRST_BEST_QUALITY_B64", displayName: "B_L_Luxgood_crystal_10D_A best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_crystal_10d_b_first_best_best_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_CRYSTAL_10D_B_FIRST_BEST_BEST_QUALITY_B64", displayName: "B_L_Luxgood_crystal_10D_B best_best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_crystal_10d_first_best_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_CRYSTAL_10D_FIRST_BEST_QUALITY_B64", displayName: "B_L_Luxgood_crystal_10D best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_crystal_10d_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_CRYSTAL_10D_FIRST_EXCELLENT_QUALITY_B64", displayName: "B_L_Luxgood_crystal_10D excellent_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_yellow_20d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_YELLOW_20D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "B_L_Luxgood_yellow_20D_A excellent_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_yellow_20d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_YELLOW_20D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "B_L_Luxgood_yellow_20D_B excellent_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_yellow_27d_a_first_good_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_YELLOW_27D_A_FIRST_GOOD_QUALITY_B64", displayName: "B_L_Luxgood_yellow_27D_A good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_luxgood_yellow_27d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXGOOD_YELLOW_27D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "B_L_Luxgood_yellow_27D_B excellent_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_mx60_10_0d_first: { varName: "DEMO_IMPLANT_B_L_MX60_10_0D_FIRST_B64", displayName: "B_L_MX60_10.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_mx60_20_0d_first: { varName: "DEMO_IMPLANT_B_L_MX60_20_0D_FIRST_B64", displayName: "B_L_MX60_20.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_mx60_30_0d_first: { varName: "DEMO_IMPLANT_B_L_MX60_30_0D_FIRST_B64", displayName: "B_L_MX60_30.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_smartgood_crystal_20_0d_a_first_good_quality: { varName: "DEMO_IMPLANT_B_L_SMARTGOOD_CRYSTAL_20_0D_A_FIRST_GOOD_QUALITY_B64", displayName: "B_L_Smartgood_crystal_20.0D_A good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    b_l_smartgood_crystal_20_0d_b_first: { varName: "DEMO_IMPLANT_B_L_SMARTGOOD_CRYSTAL_20_0D_B_FIRST_B64", displayName: "B_L_Smartgood_crystal_20.0D_B - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_vivinex_clear_20_0d_first: { varName: "DEMO_IMPLANT_HOYA_VIVINEX_CLEAR_20_0D_FIRST_B64", displayName: "Hoya_Vivinex_Clear_20.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_vivinex_clear_21_5d_first: { varName: "DEMO_IMPLANT_HOYA_VIVINEX_CLEAR_21_5D_FIRST_B64", displayName: "Hoya_Vivinex_Clear_21.5D - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_10_0_monofocal_b_first: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_10_0_MONOFOCAL_B_FIRST_B64", displayName: "Hoya_yellow_vivinex_10.0_monofocal_B - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_10_0_monofocal_first: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_10_0_MONOFOCAL_FIRST_B64", displayName: "Hoya_yellow_vivinex_10.0_monofocal - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_20_0_monofocal_1: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_20_0_MONOFOCAL_1_B64", displayName: "Hoya_yellow_vivinex_20.0_monofocal_1 - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_20_0_monofocal_2: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_20_0_MONOFOCAL_2_B64", displayName: "Hoya_yellow_vivinex_20.0_monofocal_2 - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_30_0_monofocal_b_first: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_30_0_MONOFOCAL_B_FIRST_B64", displayName: "Hoya_yellow_vivinex_30.0_monofocal_B - Monofocal", color: "#2563eb", category: "monofocal" },
    hoya_yellow_vivinex_30_0_monofocal_first: { varName: "DEMO_IMPLANT_HOYA_YELLOW_VIVINEX_30_0_MONOFOCAL_FIRST_B64", displayName: "Hoya_yellow_vivinex_30.0_monofocal - Monofocal", color: "#2563eb", category: "monofocal" },
    j_j_tecnis_monofocal_20_0d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_MONOFOCAL_20_0D_FIRST_B64", displayName: "J_J_Tecnis_monofocal_20.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    j_j_tecnis_monofocal_33_5d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_MONOFOCAL_33_5D_FIRST_B64", displayName: "J_J_Tecnis_monofocal_33.5D - Monofocal", color: "#2563eb", category: "monofocal" },
    j_j_tecnis_monofocal_34_0d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_MONOFOCAL_34_0D_FIRST_B64", displayName: "J_J_Tecnis_monofocal_34.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    j_j_tecnis_monofocal_8_0d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_MONOFOCAL_8_0D_FIRST_B64", displayName: "J_J_Tecnis_monofocal_8.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_10_0d_first_measure: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_10_0D_FIRST_MEASURE_B64", displayName: "RayOne_Aspheric_RAO600C_10.0D measure - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_20_0d_first_measure: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_20_0D_FIRST_MEASURE_B64", displayName: "RayOne_Aspheric_RAO600C_20.0D measure - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0d_first: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0D_FIRST_B64", displayName: "RayOne_Aspheric_RAO600C_30.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0dfifth: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0DFIFTH_B64", displayName: "RayOne_Aspheric_RAO600C_30.0Dfifth - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0dfourth: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0DFOURTH_B64", displayName: "RayOne_Aspheric_RAO600C_30.0Dfourth - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0dsecond: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0DSECOND_B64", displayName: "RayOne_Aspheric_RAO600C_30.0Dsecond - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0dsixth: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0DSIXTH_B64", displayName: "RayOne_Aspheric_RAO600C_30.0Dsixth - Monofocal", color: "#2563eb", category: "monofocal" },
    rayone_aspheric_rao600c_30_0dthird: { varName: "DEMO_IMPLANT_RAYONE_ASPHERIC_RAO600C_30_0DTHIRD_B64", displayName: "RayOne_Aspheric_RAO600C_30.0Dthird - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_10d_first: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_10D_FIRST_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_10D - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_10dthird: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_10DTHIRD_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_10Dthird - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_20d_first: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_20D_FIRST_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_20D - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_20d_seventh: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_20D_SEVENTH_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_20D_seventh - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_20d_sixth: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_20D_SIXTH_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_20D_sixth - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_20dthird: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_20DTHIRD_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_20Dthird - Monofocal", color: "#2563eb", category: "monofocal" },
    rayner_rayone_spheric_rao100c_30d_first_dust: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_SPHERIC_RAO100C_30D_FIRST_DUST_B64", displayName: "Rayner_RayOne_Spheric_RAO100C_30D dust - Monofocal", color: "#2563eb", category: "monofocal" },
    rxsight_light_adjustable_lens_generation1_3piece_22_0d_first_not_clean_after_some_measurements_tilted_and_anterior_first: { varName: "DEMO_IMPLANT_RXSIGHT_LIGHT_ADJUSTABLE_LENS_GENERATION1_3PIECE_22_0D_FIRST_NOT_CLEAN_AFTER_SOME_MEASUREMENTS_TILTED_AND_ANTERIOR_FIRST_B64", displayName: "Rxsight_Light_Adjustable_lens_Generation1_3piece_22.0D not_clean_after_some_measurements_tilted_and_anterior - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_409m_10d_a_first_best: { varName: "DEMO_IMPLANT_ZEISS_409M_10D_A_FIRST_BEST_B64", displayName: "Zeiss_409M_10D_A best - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_409m_10d_b_first: { varName: "DEMO_IMPLANT_ZEISS_409M_10D_B_FIRST_B64", displayName: "Zeiss_409M_10D_B - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_409m_20d_a_first_bad_quality: { varName: "DEMO_IMPLANT_ZEISS_409M_20D_A_FIRST_BAD_QUALITY_B64", displayName: "Zeiss_409M_20D_A bad_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_409m_30d_a_first: { varName: "DEMO_IMPLANT_ZEISS_409M_30D_A_FIRST_B64", displayName: "Zeiss_409M_30D_A - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_409m_30d_b_first_excellent: { varName: "DEMO_IMPLANT_ZEISS_409M_30D_B_FIRST_EXCELLENT_B64", displayName: "Zeiss_409M_30D_B excellent - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_409m_20d_b_bad_quality: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_409M_20D_B_BAD_QUALITY_B64", displayName: "Zeiss_Asphina_409M_20D_B_bad_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_409m_20d_b_first_best_quality_some_asymmetry: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_409M_20D_B_FIRST_BEST_QUALITY_SOME_ASYMMETRY_B64", displayName: "Zeiss_Asphina_409M_20D_B best_quality_some_asymmetry - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509p_0_0d_first: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509P_0_0D_FIRST_B64", displayName: "Zeiss_Asphina_509P_0.0D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509p_20d_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509P_20D_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_Asphina_509P_20D good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509p_28_5d_first: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509P_28_5D_FIRST_B64", displayName: "Zeiss_Asphina_509P_28.5D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509p_28d_first: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509P_28D_FIRST_B64", displayName: "Zeiss_Asphina_509P_28D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509_10d_a_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509_10D_A_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_Asphina_509_10D_A good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509_10d_b_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509_10D_B_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_Asphina_509_10D_B good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509_30d_a_first_some_deformations: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509_30D_A_FIRST_SOME_DEFORMATIONS_B64", displayName: "Zeiss_Asphina_509_30D_A some_deformations - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_asphina_509_30d_b_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_ASPHINA_509_30D_B_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_Asphina_509_30D_B good_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_10d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_10D_FIRST_B64", displayName: "Zeiss_CT_Lucia_221P_10D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_10d_sixth: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_10D_SIXTH_B64", displayName: "Zeiss_CT_Lucia_221P_10D_sixth - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_10dfourth: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_10DFOURTH_B64", displayName: "Zeiss_CT_Lucia_221P_10Dfourth - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_10dsecond: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_10DSECOND_B64", displayName: "Zeiss_CT_Lucia_221P_10Dsecond - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_10dthird: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_10DTHIRD_B64", displayName: "Zeiss_CT_Lucia_221P_10Dthird - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_a_10d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_A_10D_FIRST_B64", displayName: "Zeiss_CT_Lucia_221P_A_10D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_a_20d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_A_20D_FIRST_B64", displayName: "Zeiss_CT_Lucia_221P_A_20D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_221p_a_30d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_221P_A_30D_FIRST_B64", displayName: "Zeiss_CT_Lucia_221P_A_30D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_621p_a_10d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_621P_A_10D_FIRST_B64", displayName: "Zeiss_CT_Lucia_621P_A_10D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_621p_a_30d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_621P_A_30D_FIRST_B64", displayName: "Zeiss_CT_Lucia_621P_A_30D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_ct_lucia_621p_b_20d_first: { varName: "DEMO_IMPLANT_ZEISS_CT_LUCIA_621P_B_20D_FIRST_B64", displayName: "Zeiss_CT_Lucia_621P_B_20D - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_10d_a_first_good: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_10D_A_FIRST_GOOD_B64", displayName: "Zeiss_spheris_209M_10D_A good - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_10d_b_first: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_10D_B_FIRST_B64", displayName: "Zeiss_spheris_209M_10D_B - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_20d_a_first_some_asymmetry_best_quality: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_20D_A_FIRST_SOME_ASYMMETRY_BEST_QUALITY_B64", displayName: "Zeiss_spheris_209M_20D_A some_asymmetry_best_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_20d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_20D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Zeiss_spheris_209M_20D_B excellent_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_30d_a_first_perfect: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_30D_A_FIRST_PERFECT_B64", displayName: "Zeiss_spheris_209M_30D_A perfect - Monofocal", color: "#2563eb", category: "monofocal" },
    zeiss_spheris_209m_30d_b_first: { varName: "DEMO_IMPLANT_ZEISS_SPHERIS_209M_30D_B_FIRST_B64", displayName: "Zeiss_spheris_209M_30D_B - Monofocal", color: "#2563eb", category: "monofocal" },
    essai_dg_asphina_509_10_b_first_bad_quality: { varName: "DEMO_IMPLANT_ESSAI_DG_ASPHINA_509_10_B_FIRST_BAD_QUALITY_B64", displayName: "essai_dg_asphina_509_10_B bad_quality - Monofocal", color: "#2563eb", category: "monofocal" },
    asquelio_qlio_22d: { varName: "DEMO_IMPLANT_ASQUELIO_QLIO_22D_B64", displayName: "Asqelio monofocal QLIO130C 22.0D - B - Monofocal", color: "#2c48c2", category: "monofocal" },
// ╔══════════════════════════════════════════════════════════════════════
    // ║  MONOFOCAL TORIC
    // ╚══════════════════════════════════════════════════════════════════════
    alcon_acrysof_sn60t3_22_0d_cyl_1_50d_first: { varName: "DEMO_IMPLANT_ALCON_ACRYSOF_SN60T3_22_0D_CYL_1_50D_FIRST_B64", displayName: "Alcon Acrysof SN60T3 22.0D Cyl 1.50D - Monofocal Toric", color: "#7c3aed", category: "monofocal_toric" },
    crystalens_artis_t_pl_e_20_0_cyl_3_75_first: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_T_PL_E_20_0_CYL_3_75_FIRST_B64", displayName: "Crystalens Artis T PL E 20.0 Cyl 3.75 - Monofocal Toric", color: "#7c3aed", category: "monofocal_toric" },
    crystalens_artis_t_pl_e_22_5_cyl_0_75_first: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_T_PL_E_22_5_CYL_0_75_FIRST_B64", displayName: "Crystalens Artis T PL E 22.5 Cyl 0.75 - Monofocal Toric", color: "#7c3aed", category: "monofocal_toric" },
    finevision_podeye_toric_24d_cyl_6_first: { varName: "DEMO_IMPLANT_FINEVISION_PODEYE_TORIC_24D_CYL_6_FIRST_B64", displayName: "Finevision Podeye Toric 24D cyl 6 - Monofocal Toric", color: "#7c3aed", category: "monofocal_toric" },
    j_j_tecnis_toric_zct300_21_5_se_cyl_3_00_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_TORIC_ZCT300_21_5_SE_CYL_3_00_FIRST_B64", displayName: "J&J Tecnis toric ZCT300 +21.5 SE Cyl+3.00 - Monofocal Toric", color: "#7c3aed", category: "monofocal_toric" },

    // ╔══════════════════════════════════════════════════════════════════════
    // ║  EDOF
    // ╚══════════════════════════════════════════════════════════════════════
    acufocus_ic_8_10d: { varName: "DEMO_IMPLANT_ACUFOCUS_IC_8_10D_B64", displayName: "Acufocus_IC_8_10D - EDOF", color: "#059669", category: "edof" },
    alcon_vivity_iq_20_0d_non_sterile_first: { varName: "DEMO_IMPLANT_ALCON_VIVITY_IQ_20_0D_NON_STERILE_FIRST_B64", displayName: "Alcon_Vivity_IQ_20.0D_non_sterile - EDOF", color: "#059669", category: "edof" },
    alcon_vivity_iq_21_5d_first: { varName: "DEMO_IMPLANT_ALCON_VIVITY_IQ_21_5D_FIRST_B64", displayName: "Alcon_Vivity_IQ_21.5D - EDOF", color: "#059669", category: "edof" },
    bvi_physiol_isopure_123_19_0d_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_ISOPURE_123_19_0D_FIRST_B64", displayName: "BVI_Physiol_Isopure_123_19.0D - EDOF", color: "#059669", category: "edof" },
    bvi_physiol_isopure_123_23_0d_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_ISOPURE_123_23_0D_FIRST_B64", displayName: "BVI_Physiol_Isopure_123_23.0D - EDOF", color: "#059669", category: "edof" },
    b_l_luxmart_transparent_10d_a_first_excellent: { varName: "DEMO_IMPLANT_B_L_LUXMART_TRANSPARENT_10D_A_FIRST_EXCELLENT_B64", displayName: "B_L_Luxmart_transparent_10D_A excellent - EDOF", color: "#059669", category: "edof" },
    b_l_luxmart_transparent_10d_b_first_excellent: { varName: "DEMO_IMPLANT_B_L_LUXMART_TRANSPARENT_10D_B_FIRST_EXCELLENT_B64", displayName: "B_L_Luxmart_transparent_10D_B excellent - EDOF", color: "#059669", category: "edof" },
    b_l_luxmart_transparent_30d_a_first_some_dusts: { varName: "DEMO_IMPLANT_B_L_LUXMART_TRANSPARENT_30D_A_FIRST_SOME_DUSTS_B64", displayName: "B_L_Luxmart_transparent_30D_A some_dusts - EDOF", color: "#059669", category: "edof" },
    b_l_luxmart_transparent_30d_b_first: { varName: "DEMO_IMPLANT_B_L_LUXMART_TRANSPARENT_30D_B_FIRST_B64", displayName: "B_L_Luxmart_transparent_30D_B - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_transparent_20d_a_first_good_quality: { varName: "DEMO_IMPLANT_B_L_LUXSMART_TRANSPARENT_20D_A_FIRST_GOOD_QUALITY_B64", displayName: "B_L_Luxsmart_transparent_20D_A good_quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_transparent_20d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_B_L_LUXSMART_TRANSPARENT_20D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "B_L_Luxsmart_transparent_20D_B excellent_quality - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_19_5d_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_19_5D_FIRST_B64", displayName: "B_L_Luxsmart_yellow_19.5D - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_20_5d_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_20_5D_FIRST_B64", displayName: "B_L_Luxsmart_yellow_20.5D - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_20d_a_bad_stuck_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_20D_A_BAD_STUCK_FIRST_B64", displayName: "B_L_Luxsmart_yellow_20D_A_bad_stuck - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_20d_b_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_20D_B_FIRST_B64", displayName: "B_L_Luxsmart_yellow_20D_B - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_21_0first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_21_0FIRST_B64", displayName: "B_L_Luxsmart_yellow_21.0first - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_24_0d_first_coma: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_24_0D_FIRST_COMA_B64", displayName: "B_L_Luxsmart_yellow_24.0D coma - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_25_0d_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_25_0D_FIRST_B64", displayName: "B_L_Luxsmart_yellow_25.0D - EDOF", color: "#059669", category: "edof" },
    b_l_luxsmart_yellow_5d_first: { varName: "DEMO_IMPLANT_B_L_LUXSMART_YELLOW_5D_FIRST_B64", displayName: "B_L_Luxsmart_yellow_5D - EDOF", color: "#059669", category: "edof" },
    freedom_ace_quad602sq_21_0_first: { varName: "DEMO_IMPLANT_FREEDOM_ACE_QUAD602SQ_21_0_FIRST_B64", displayName: "Freedom_ACE_quad602SQ_21.0 - EDOF", color: "#059669", category: "edof" },
    freedom_edof_602sq_20_0d_first: { varName: "DEMO_IMPLANT_FREEDOM_EDOF_602SQ_20_0D_FIRST_B64", displayName: "Freedom_EDOF_602SQ_20.0D - EDOF", color: "#059669", category: "edof" },
    j_j_symfony_22_0d_a_first: { varName: "DEMO_IMPLANT_J_J_SYMFONY_22_0D_A_FIRST_B64", displayName: "J_J_Symfony_22.0D_A - EDOF", color: "#059669", category: "edof" },
    j_j_symfony_22_0d_b_first_not_centered: { varName: "DEMO_IMPLANT_J_J_SYMFONY_22_0D_B_FIRST_NOT_CENTERED_B64", displayName: "J_J_Symfony_22.0D_B not_centered - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_19_5d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_19_5D_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_19.5D - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_20d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_20D_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_20D - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_33_5d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_33_5D_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_33.5D - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_34_0d_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_34_0D_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_34.0D - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_8d_a_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_8D_A_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_8D_A - EDOF", color: "#059669", category: "edof" },
    j_j_tecnis_eyhance_8d_b_first: { varName: "DEMO_IMPLANT_J_J_TECNIS_EYHANCE_8D_B_FIRST_B64", displayName: "J_J_Tecnis_Eyhance_8D_B - EDOF", color: "#059669", category: "edof" },
    lux20: { varName: "DEMO_IMPLANT_LUX20_B64", displayName: "Lux20 - EDOF", color: "#059669", category: "edof" },
    medicontour_elon_10d_first_good_quality: { varName: "DEMO_IMPLANT_MEDICONTOUR_ELON_10D_FIRST_GOOD_QUALITY_B64", displayName: "Medicontour_Elon_10D good_quality - EDOF", color: "#059669", category: "edof" },
    medicontour_elon_20d_first_good_quality: { varName: "DEMO_IMPLANT_MEDICONTOUR_ELON_20D_FIRST_GOOD_QUALITY_B64", displayName: "Medicontour_Elon_20D good_quality - EDOF", color: "#059669", category: "edof" },
    medicontour_elon_30d_first: { varName: "DEMO_IMPLANT_MEDICONTOUR_ELON_30D_FIRST_B64", displayName: "Medicontour_Elon_30D - EDOF", color: "#059669", category: "edof" },
    ophtalmo_pro_zoe_10d_first_excellent_quality: { varName: "DEMO_IMPLANT_OPHTALMO_PRO_ZOE_10D_FIRST_EXCELLENT_QUALITY_B64", displayName: "Ophtalmo_Pro_Zoe_10D excellent_quality - EDOF", color: "#059669", category: "edof" },
    ophtalmo_pro_zoe_20d_first_excellent_quality: { varName: "DEMO_IMPLANT_OPHTALMO_PRO_ZOE_20D_FIRST_EXCELLENT_QUALITY_B64", displayName: "Ophtalmo_Pro_Zoe_20D excellent_quality - EDOF", color: "#059669", category: "edof" },
    ophtalmo_pro_zoe_30d_first_excellent_quality: { varName: "DEMO_IMPLANT_OPHTALMO_PRO_ZOE_30D_FIRST_EXCELLENT_QUALITY_B64", displayName: "Ophtalmo_Pro_Zoe_30D excellent_quality - EDOF", color: "#059669", category: "edof" },
    puresee_10d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_PURESEE_10D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Puresee_10D_A excellent_quality - EDOF", color: "#059669", category: "edof" },
    puresee_10d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_PURESEE_10D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Puresee_10D_B excellent_quality - EDOF", color: "#059669", category: "edof" },
    puresee_20d_a_good_quality: { varName: "DEMO_IMPLANT_PURESEE_20D_A_GOOD_QUALITY_B64", displayName: "Puresee_20D_A_good_quality - EDOF", color: "#059669", category: "edof" },
    puresee_20d_b_best_quality: { varName: "DEMO_IMPLANT_PURESEE_20D_B_BEST_QUALITY_B64", displayName: "Puresee_20D_B_best_quality - EDOF", color: "#059669", category: "edof" },
    puresee_22d_a_good_quality: { varName: "DEMO_IMPLANT_PURESEE_22D_A_GOOD_QUALITY_B64", displayName: "Puresee_22D_A_good_quality - EDOF", color: "#059669", category: "edof" },
    puresee_30d_a_first_measurement_good_quality: { varName: "DEMO_IMPLANT_PURESEE_30D_A_FIRST_MEASUREMENT_GOOD_QUALITY_B64", displayName: "Puresee_30D_A measurement_good_quality - EDOF", color: "#059669", category: "edof" },
    puresee_30d_b_first_measurement_good_quality: { varName: "DEMO_IMPLANT_PURESEE_30D_B_FIRST_MEASUREMENT_GOOD_QUALITY_B64", displayName: "Puresee_30D_B measurement_good_quality - EDOF", color: "#059669", category: "edof" },
    rayner_emv_10_0d_first: { varName: "DEMO_IMPLANT_RAYNER_EMV_10_0D_FIRST_B64", displayName: "Rayner_EMV_10.0D - EDOF", color: "#059669", category: "edof" },
    rayner_emv_21d_first: { varName: "DEMO_IMPLANT_RAYNER_EMV_21D_FIRST_B64", displayName: "Rayner_EMV_21D - EDOF", color: "#059669", category: "edof" },
    rayner_emv_30_0d_first: { varName: "DEMO_IMPLANT_RAYNER_EMV_30_0D_FIRST_B64", displayName: "Rayner_EMV_30.0D - EDOF", color: "#059669", category: "edof" },
    rayner_rayone_emv_20_5d_first: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_EMV_20_5D_FIRST_B64", displayName: "Rayner_Rayone_EMV_20.5D - EDOF", color: "#059669", category: "edof" },
    rayner_rayone_emv_20d_a_first: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_EMV_20D_A_FIRST_B64", displayName: "Rayner_Rayone_EMV_20D_A - EDOF", color: "#059669", category: "edof" },
    rayner_rayone_emv_20d_a_sixth: { varName: "DEMO_IMPLANT_RAYNER_RAYONE_EMV_20D_A_SIXTH_B64", displayName: "Rayner_Rayone_EMV_20D_A_sixth - EDOF", color: "#059669", category: "edof" },
    sav_eden_108m_21_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_SAV_EDEN_108M_21_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "SAV_Eden_108M_21.0D_A excellent_quality - EDOF", color: "#059669", category: "edof" },
    sav_eden_108m_21_0d_b_first_good_quality: { varName: "DEMO_IMPLANT_SAV_EDEN_108M_21_0D_B_FIRST_GOOD_QUALITY_B64", displayName: "SAV_Eden_108M_21.0D_B good_quality - EDOF", color: "#059669", category: "edof" },
    sav_lucidis_108m_20_0d_a_first_little_decentration_good_profile: { varName: "DEMO_IMPLANT_SAV_LUCIDIS_108M_20_0D_A_FIRST_LITTLE_DECENTRATION_GOOD_PROFILE_B64", displayName: "SAV_Lucidis_108M_20.0D_A little_decentration_good_profile - EDOF", color: "#059669", category: "edof" },
    sav_lucidis_108m_20_0d_a_medium_quality: { varName: "DEMO_IMPLANT_SAV_LUCIDIS_108M_20_0D_A_MEDIUM_QUALITY_B64", displayName: "SAV_Lucidis_108M_20.0D_A_medium_quality - EDOF", color: "#059669", category: "edof" },
    sav_lucidis_108m_20_0d_b_bad_quality: { varName: "DEMO_IMPLANT_SAV_LUCIDIS_108M_20_0D_B_BAD_QUALITY_B64", displayName: "SAV_Lucidis_108M_20.0D_B_bad_quality - EDOF", color: "#059669", category: "edof" },
    sav_lucidis_108m_20_0d_b_first_excellent: { varName: "DEMO_IMPLANT_SAV_LUCIDIS_108M_20_0D_B_FIRST_EXCELLENT_B64", displayName: "SAV_Lucidis_108M_20.0D_B excellent - EDOF", color: "#059669", category: "edof" },
    voptica_artiol25_24_0d_1_3345_first: { varName: "DEMO_IMPLANT_VOPTICA_ARTIOL25_24_0D_1_3345_FIRST_B64", displayName: "Voptica_ArtIOL25_24.0D_1.3345 - EDOF", color: "#059669", category: "edof" },
    voptica_artiol40_20_0d_1_3345_first: { varName: "DEMO_IMPLANT_VOPTICA_ARTIOL40_20_0D_1_3345_FIRST_B64", displayName: "Voptica_ArtIOL40_20.0D_1.3345 - EDOF", color: "#059669", category: "edof" },
    voptica_artiol70_20_0d_1_3345_first: { varName: "DEMO_IMPLANT_VOPTICA_ARTIOL70_20_0D_1_3345_FIRST_B64", displayName: "Voptica_ArtIOL70_20.0D_1.3345 - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_10d_a_perfect: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_10D_A_PERFECT_B64", displayName: "Zeiss_AT_LARA_829MP_10D_A_perfect - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_10d_b_first_good: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_10D_B_FIRST_GOOD_B64", displayName: "Zeiss_AT_LARA_829MP_10D_B good - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_19_5d_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_19_5D_FIRST_B64", displayName: "Zeiss_AT_LARA_829MP_19.5D - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_20_0d_b_first_excellent_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_20_0D_B_FIRST_EXCELLENT_QUALITY_B64", displayName: "Zeiss_AT_LARA_829MP_20.0D_B excellent_quality - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_20_0d_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_20_0D_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_AT_LARA_829MP_20.0D good_quality - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_21_5d_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_21_5D_FIRST_B64", displayName: "Zeiss_AT_LARA_829MP_21.5D - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_30d_a_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_30D_A_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss_AT_LARA_829MP_30D_A good_quality - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_30d_b_first_medium_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_30D_B_FIRST_MEDIUM_QUALITY_B64", displayName: "Zeiss_AT_LARA_829MP_30D_B medium_quality - EDOF", color: "#059669", category: "edof" },
    zeiss_at_lara_829mp_32_0d_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LARA_829MP_32_0D_FIRST_B64", displayName: "Zeiss_AT_LARA_829MP_32.0D - EDOF", color: "#059669", category: "edof" },
    asquelio_elio_22d: { varName: "DEMO_IMPLANT_ASQUELIO_ELIO_22D_B64", displayName: "Asqelio EDOF 22.0D ELIO130C - EDOF", color: "#3fd4aa", category: "edof" },
    miniwell_miniwell_10d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_10D_B64", displayName: "Miniwell 10D - A - EDOF", color: "#3dd2ab", category: "edof" },
    miniwell_miniwell_22d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_22D_B64", displayName: "Miniwell 22D - A - EDOF", color: "#38cbce", category: "edof" },
    miniwell_miniwell_30d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_30D_B64", displayName: "Miniwell 30D - A - EDOF", color: "#3cd289", category: "edof" },
    miniwell_miniwell_proxa_10d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_PROXA_10D_B64", displayName: "Miniwell proxa 10D- A - EDOF", color: "#31d19b", category: "edof" },
    miniwell_miniwell_proxa_22d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_PROXA_22D_B64", displayName: "Miniwell proxa 22D - A - EDOF", color: "#39b4d0", category: "edof" },
    miniwell_miniwell_proxa_30d: { varName: "DEMO_IMPLANT_MINIWELL_MINIWELL_PROXA_30D_B64", displayName: "Miniwell proxa 30D- A - EDOF", color: "#34d188", category: "edof" },
// ╔══════════════════════════════════════════════════════════════════════
    // ║  TRIFOCAL / MULTIFOCAL
    // ╚══════════════════════════════════════════════════════════════════════
    acrysof_iq_panoptix_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_ACRYSOF_IQ_PANOPTIX_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Acrysof IQ Panoptix 22.0D - A - - excellent quality - Trifocal", color: "#dc2626", category: "trifocal" },
    acrysof_iq_panoptix_22_0d_b_first: { varName: "DEMO_IMPLANT_ACRYSOF_IQ_PANOPTIX_22_0D_B_FIRST_B64", displayName: "Acrysof IQ Panoptix 22.0D - B - Trifocal", color: "#dc2626", category: "trifocal" },
    acrysof_restor_toric_snd1t2_28_0_non_sterile_with_dust_first: { varName: "DEMO_IMPLANT_ACRYSOF_RESTOR_TORIC_SND1T2_28_0_NON_STERILE_WITH_DUST_FIRST_B64", displayName: "Acrysof Restor toric SND1T2 28.0 non sterile with dust - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    bvi_physiol_microf_19_add_3_5_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_MICROF_19_ADD_3_5_FIRST_B64", displayName: "BVI Physiol MicroF 19 add 3.5 - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_microf_22_5_add_3_5_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_MICROF_22_5_ADD_3_5_FIRST_B64", displayName: "BVI Physiol MicroF 22.5 add 3.5 - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_podfgf_21_0_first_good_quality: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_PODFGF_21_0_FIRST_GOOD_QUALITY_B64", displayName: "BVI Physiol PodFGF +21.0 - - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_podfgf_22_0_first_excellent_profile_good_quality: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_PODFGF_22_0_FIRST_EXCELLENT_PROFILE_GOOD_QUALITY_B64", displayName: "BVI Physiol PodFGF +22.0 - - excellent profile - good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_podft49p_22_5_c2_25_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_PODFT49P_22_5_C2_25_FIRST_B64", displayName: "BVI Physiol PodFT49P +22.5 C2.25 - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_podfty26p_torric_20_0_c2_25_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_PODFTY26P_TORRIC_20_0_C2_25_FIRST_B64", displayName: "BVI Physiol PodFTy26P torric 20.0 C2.25 - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_physiol_podfy26p_20_5_first: { varName: "DEMO_IMPLANT_BVI_PHYSIOL_PODFY26P_20_5_FIRST_B64", displayName: "BVI Physiol PodFy26P +20.5 - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_triumf_podl_gf_22_0_a_first: { varName: "DEMO_IMPLANT_BVI_TRIUMF_PODL_GF_22_0_A_FIRST_B64", displayName: "BVI Triumf PodL GF 22.0- A - Trifocal", color: "#dc2626", category: "trifocal" },
    bvi_triumf_podl_gf_22_0_b_first: { varName: "DEMO_IMPLANT_BVI_TRIUMF_PODL_GF_22_0_B_FIRST_B64", displayName: "BVI Triumf PodL GF 22.0- B - Trifocal", color: "#dc2626", category: "trifocal" },
    clareon_iq_panoptix_22_0d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_CLAREON_IQ_PANOPTIX_22_0D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Clareon IQ Panoptix 22.0D -A - - excellent quality - Trifocal", color: "#dc2626", category: "trifocal" },
    crystalens_artis_pl_m_a_22_0_first_small_tilt: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_PL_M_A_22_0_FIRST_SMALL_TILT_B64", displayName: "Crystalens Artis PL M -A - 22.0 - -small tilt - Trifocal", color: "#dc2626", category: "trifocal" },
    crystalens_artis_pl_m_b_22_0_first_small_tilt: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_PL_M_B_22_0_FIRST_SMALL_TILT_B64", displayName: "Crystalens Artis PL M -B - 22.0 - -small tilt - Trifocal", color: "#dc2626", category: "trifocal" },
    crystalens_artis_symbiose_mid_22d_a_first_excellent_quality: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_SYMBIOSE_MID_22D_A_FIRST_EXCELLENT_QUALITY_B64", displayName: "Crystalens Artis symbiose Mid -22D - A - excellent quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    crystalens_artis_symbiose_mid_22d_b_first_good_quality: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_SYMBIOSE_MID_22D_B_FIRST_GOOD_QUALITY_B64", displayName: "Crystalens Artis symbiose Mid -22D - B- good quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    crystalens_artis_symbiose_plus_22_0d_a_first_good_quality_but_bubbles: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_SYMBIOSE_PLUS_22_0D_A_FIRST_GOOD_QUALITY_BUT_BUBBLES_B64", displayName: "Crystalens Artis symbiose Plus - 22.0D - A - -good quality but bubbles - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    crystalens_artis_symbiose_plus_22_0d_first_b_good_quality: { varName: "DEMO_IMPLANT_CRYSTALENS_ARTIS_SYMBIOSE_PLUS_22_0D_FIRST_B_GOOD_QUALITY_B64", displayName: "Crystalens Artis symbiose Plus - 22.0D - B - good quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    galaxy_22d_new_measurement: { varName: "DEMO_IMPLANT_GALAXY_22D_NEW_MEASUREMENT_B64", displayName: "Galaxy 22D new measurement - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    galaxy_5_8_mm_2e_mesure: { varName: "DEMO_IMPLANT_GALAXY_5_8_MM_2E_MESURE_B64", displayName: "Galaxy 5_8 mm 2e mesure - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    galaxy_5_8_mm_3e_mesure: { varName: "DEMO_IMPLANT_GALAXY_5_8_MM_3E_MESURE_B64", displayName: "Galaxy 5_8 mm 3e mesure - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    galaxy_6_mm: { varName: "DEMO_IMPLANT_GALAXY_6_MM_B64", displayName: "Galaxy 6 mm - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    hoya_gemetrix_18_0_first: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_18_0_FIRST_B64", displayName: "Hoya Gemetrix 18.0 - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_20_0_first: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_20_0_FIRST_B64", displayName: "Hoya Gemetrix 20.0 - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_22_0_first_small_tilt: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_22_0_FIRST_SMALL_TILT_B64", displayName: "Hoya Gemetrix 22.0 - - small tilt - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_plus_20_0_first_excellent: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_PLUS_20_0_FIRST_EXCELLENT_B64", displayName: "Hoya Gemetrix Plus 20.0 - - excellent - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_plus_21_0_first: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_PLUS_21_0_FIRST_B64", displayName: "Hoya Gemetrix Plus 21.0 - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_plus_21_0_good_profile_not_good_quality: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_PLUS_21_0_GOOD_PROFILE_NOT_GOOD_QUALITY_B64", displayName: "Hoya Gemetrix Plus 21.0 - good profile, not good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    hoya_gemetrix_plus_21_0_good_profile2_not_good_quality: { varName: "DEMO_IMPLANT_HOYA_GEMETRIX_PLUS_21_0_GOOD_PROFILE2_NOT_GOOD_QUALITY_B64", displayName: "Hoya Gemetrix Plus 21.0 - good profile2, not good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    medicontour_liberty2_677cmy_10d_first_good: { varName: "DEMO_IMPLANT_MEDICONTOUR_LIBERTY2_677CMY_10D_FIRST_GOOD_B64", displayName: "Medicontour Liberty2 677CMY - 10D good - Trifocal", color: "#dc2626", category: "trifocal" },
    medicontour_liberty2_677cmy_20d_first_good: { varName: "DEMO_IMPLANT_MEDICONTOUR_LIBERTY2_677CMY_20D_FIRST_GOOD_B64", displayName: "Medicontour Liberty2 677CMY - 20D good - Trifocal", color: "#dc2626", category: "trifocal" },
    medicontour_liberty2_677cmy_30d_first_good: { varName: "DEMO_IMPLANT_MEDICONTOUR_LIBERTY2_677CMY_30D_FIRST_GOOD_B64", displayName: "Medicontour Liberty2 677CMY - 30D good - Trifocal", color: "#dc2626", category: "trifocal" },
    nidek_nspm_20d_t0_lens_a_first: { varName: "DEMO_IMPLANT_NIDEK_NSPM_20D_T0_LENS_A_FIRST_B64", displayName: "NIDEK NSPM 20D T0 - Lens A - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    nidek_nspm_20d_t3_lens_a_first: { varName: "DEMO_IMPLANT_NIDEK_NSPM_20D_T3_LENS_A_FIRST_B64", displayName: "NIDEK NSPM 20D T3 - Lens A - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    nidek_nspm_20d_t6_lens_a_first: { varName: "DEMO_IMPLANT_NIDEK_NSPM_20D_T6_LENS_A_FIRST_B64", displayName: "NIDEK NSPM 20D T6 - Lens A - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    oculentis_mplus_toric_18_96_c_2_01_at_74_add3_0_first: { varName: "DEMO_IMPLANT_OCULENTIS_MPLUS_TORIC_18_96_C_2_01_AT_74_ADD3_0_FIRST_B64", displayName: "Oculentis Mplus toric 18.96 C+2.01 at 74 ADD3.0 - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    oculentis_mplus_toric_lu_313_mf30t_19_78_c_0_93_at_83_add3_0_first: { varName: "DEMO_IMPLANT_OCULENTIS_MPLUS_TORIC_LU_313_MF30T_19_78_C_0_93_AT_83_ADD3_0_FIRST_B64", displayName: "Oculentis Mplus toric LU-313 MF30T 19.78 C+0.93 at 83 ADD3.0 - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    rayner_trifocal_rao603f_10_0_1_75_3_50_first_good_quality: { varName: "DEMO_IMPLANT_RAYNER_TRIFOCAL_RAO603F_10_0_1_75_3_50_FIRST_GOOD_QUALITY_B64", displayName: "Rayner Trifocal RAO603F 10.0 +1.75 +3.50 good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    rayner_trifocal_rao603f_20_0_1_75_3_50_first_good_quality_but_bubbles: { varName: "DEMO_IMPLANT_RAYNER_TRIFOCAL_RAO603F_20_0_1_75_3_50_FIRST_GOOD_QUALITY_BUT_BUBBLES_B64", displayName: "Rayner Trifocal RAO603F 20.0 +1.75 +3.50 good quality but bubbles - Trifocal", color: "#dc2626", category: "trifocal" },
    rayner_trifocal_rao603f_21_0_1_75_3_50_first_good_quality: { varName: "DEMO_IMPLANT_RAYNER_TRIFOCAL_RAO603F_21_0_1_75_3_50_FIRST_GOOD_QUALITY_B64", displayName: "Rayner Trifocal RAO603F 21.0 +1.75 +3.50 good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    rayner_trifocal_rao603f_30_0_1_75_3_50_first_good_quality: { varName: "DEMO_IMPLANT_RAYNER_TRIFOCAL_RAO603F_30_0_1_75_3_50_FIRST_GOOD_QUALITY_B64", displayName: "Rayner Trifocal RAO603F 30.0 +1.75 +3.50 good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    synergy_22_0d_a_first_very_good_profile_excellent_quality: { varName: "DEMO_IMPLANT_SYNERGY_22_0D_A_FIRST_VERY_GOOD_PROFILE_EXCELLENT_QUALITY_B64", displayName: "Synergy 22.0D A - - very good profile excellent quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    synergy_22_0d_b_first_good_quality: { varName: "DEMO_IMPLANT_SYNERGY_22_0D_B_FIRST_GOOD_QUALITY_B64", displayName: "Synergy 22.0D B - - good quality - Trifocal", color: "#dc2626", category: "multifocal_non_trifocal" },
    zeiss_at_lisa_tri_839mp_10_0d_a_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_10_0D_A_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 10.0D A - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_10_0d_b_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_10_0D_B_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 10.0D B - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_19_5d_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_19_5D_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 19.5D - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_20_0d_a_first_best_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_20_0D_A_FIRST_BEST_QUALITY_B64", displayName: "Zeiss AT Lisa tri 839MP 20.0D A best quality - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_20_0d_b_first_good_quality: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_20_0D_B_FIRST_GOOD_QUALITY_B64", displayName: "Zeiss AT Lisa tri 839MP 20.0D B good quality - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_21_0_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_21_0_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 21.0 - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_30_0d_a_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_30_0D_A_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 30.0D A - Trifocal", color: "#dc2626", category: "trifocal" },
    zeiss_at_lisa_tri_839mp_30_0db_first: { varName: "DEMO_IMPLANT_ZEISS_AT_LISA_TRI_839MP_30_0DB_FIRST_B64", displayName: "Zeiss AT Lisa tri 839MP 30.0DB - Trifocal", color: "#dc2626", category: "trifocal" },
    combined_wavefront_pipeline_output_v2: { varName: "DEMO_IMPLANT_COMBINED_WAVEFRONT_PIPELINE_OUTPUT_V2_B64", displayName: "combined_wavefront_pipeline_output_v2 - Trifocal", color: "#dc2626", category: "trifocal" },
    output_batch: { varName: "DEMO_IMPLANT_OUTPUT_BATCH_B64", displayName: "output_batch - Trifocal", color: "#dc2626", category: "trifocal" },
    asquelio_tflio_22d: { varName: "DEMO_IMPLANT_ASQUELIO_TFLIO_22D_B64", displayName: "Asqelio Trifocal TFLIO130C 22.0D - Trifocal", color: "#ac492a", category: "trifocal" },
    hanita_intensity_22d: { varName: "DEMO_IMPLANT_HANITA_INTENSITY_22D_B64", displayName: "Hanita Intensity SL 22D - lens A - Trifocal", color: "#c97830", category: "multifocal_non_trifocal" },
    synthesis_synthesis_plus_22d: { varName: "DEMO_IMPLANT_SYNTHESIS_SYNTHESIS_PLUS_22D_B64", displayName: "Synthesis Plus +22.5D - Trifocal", color: "#c95a38", category: "multifocal_non_trifocal" },
    odissey:       { varName: "DEMO_IMPLANT_ODISSEY_B64", displayName: "Tecnis Odyssey 20D - Trifocal", color: "#a76031", category: "multifocal_non_trifocal" },
    panoptixpro:   { varName: "DEMO_IMPLANT_PANOPTIXPRO_B64", displayName: "Alcon PanOptix Pro 20D - Trifocal", color: "#d18f38", category: "trifocal" },
    envy:          { varName: "DEMO_IMPLANT_ENVY_B64", displayName: "Envy 20D - Trifocal", color: "#c56535", category: "trifocal" },
// ╔══════════════════════════════════════════════════════════════════════
    // ║  UNCLASSIFIED
    // ╚══════════════════════════════════════════════════════════════════════
  };

  var CATEGORY_ORDER = ["monofocal", "edof", "trifocal", "multifocal_non_trifocal"];

  // ═══════════════════════════════════════════════════════════════════════
  //  Lecture d'une variable globale declaree en `const` dans un autre script.
  //  Les const top-level ne vont PAS sur window, mais sont accessibles via
  //  un indirect eval qui s'execute dans le scope global.
  // ═══════════════════════════════════════════════════════════════════════

  function globalRef(name) {
    try {
      if (typeof window !== "undefined" && name in window) return window[name];
    } catch (_e) { /* ignore */ }
    try {
      // eslint-disable-next-line no-eval
      return (0, eval)(name);
    } catch (_e) {
      return undefined;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  //  API PUBLIQUE
  // ═══════════════════════════════════════════════════════════════════════

  /**
   * Retourne les ids des implants effectivement disponibles dans ce build
   * (la constante DEMO_IMPLANT_*_B64 existe et est non-vide).
   * L'ordre respecte CATEGORY_ORDER puis l'ordre de declaration.
   * @returns {string[]}
   */
  function list() {
    var out = [];
    for (var ci = 0; ci < CATEGORY_ORDER.length; ci++) {
      var cat = CATEGORY_ORDER[ci];
      for (var id in REGISTRY) {
        if (!Object.prototype.hasOwnProperty.call(REGISTRY, id)) continue;
        var entry = REGISTRY[id];
        if (entry.category !== cat) continue;
        var payload = globalRef(entry.varName);
        if (typeof payload === "string" && payload.length > 0) {
          out.push(id);
        }
      }
    }
    return out;
  }

  /**
   * Filtre par categorie. Conserve l'ordre de declaration.
   * @param {string} category - "monofocal" | "edof" | "trifocal" | string custom
   * @returns {string[]}
   */
  function listByCategory(category) {
    var out = [];
    for (var id in REGISTRY) {
      if (!Object.prototype.hasOwnProperty.call(REGISTRY, id)) continue;
      var entry = REGISTRY[id];
      if (entry.category !== category) continue;
      var payload = globalRef(entry.varName);
      if (typeof payload === "string" && payload.length > 0) {
        out.push(id);
      }
    }
    return out;
  }

  function has(id) {
    if (!Object.prototype.hasOwnProperty.call(REGISTRY, id)) return false;
    var payload = globalRef(REGISTRY[id].varName);
    return typeof payload === "string" && payload.length > 0;
  }

  /**
   * Charge la carte d'implant base64.
   *
   * >>> HOOK POUR LE CHIFFREMENT FUTUR <<<
   * Si un jour les cartes sont chiffrees, seule cette fonction change :
   *   1. Recupere le payload chiffre
   *   2. Dechiffre via Web Crypto (avec cle derivee licence + dongle)
   *   3. Renvoie le base64 dechiffre
   * Le reste du code appelant n'a AUCUN changement a subir.
   *
   * @param {string} id
   * @returns {string}
   * @throws {Error} si l'id est inconnu ou la charge utile absente
   */
  function loadBase64(id) {
    var entry = REGISTRY[id];
    if (!entry) {
      throw new Error("Implant inconnu : " + id +
        " (ids valides : " + Object.keys(REGISTRY).join(", ") + ")");
    }
    var payload = globalRef(entry.varName);
    if (typeof payload !== "string" || payload.length === 0) {
      throw new Error("Charge utile manquante pour '" + id +
        "' (attendu dans la variable globale " + entry.varName + ")");
    }
    // <<< FUTURE: payload = decryptIfNeeded(payload, entry); >>>
    return payload;
  }

  /**
   * Retourne les metadonnees d'un implant.
   * @param {string} id
   * @returns {{id, varName, displayName, color, category, size}}
   */
  function getMetadata(id) {
    if (!has(id)) {
      throw new Error("Implant inconnu ou indisponible : " + id);
    }
    var entry = REGISTRY[id];
    var payload = globalRef(entry.varName);
    return {
      id: id,
      varName: entry.varName,
      displayName: entry.displayName,
      color: entry.color,
      category: entry.category,
      tf_window: entry.tf_window || entry.tfWindow || null,
      add_D: entry.add_D || entry.addD || null,
      size: payload.length
    };
  }

  // Alias historique
  var describe = getMetadata;

  // ═══════════════════════════════════════════════════════════════════════
  //  EXPOSITION
  // ═══════════════════════════════════════════════════════════════════════

  var g = (typeof window !== "undefined") ? window : globalThis;
  g.data = g.data || {};
  g.data.implantRepository = {
    list: list,
    listByCategory: listByCategory,
    has: has,
    loadBase64: loadBase64,
    getMetadata: getMetadata,
    describe: describe
  };
})();
