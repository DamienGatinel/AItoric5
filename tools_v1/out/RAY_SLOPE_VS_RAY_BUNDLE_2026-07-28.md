# Ray-slope full versus IOL-plane ray bundle

Date: 2026-07-28

## Scope

- 31 usable real Pentacam corneas embedded in AItoric4.
- Pupil diameters: 3.0, 3.5 and 4.5 mm.
- 93 paired comparisons in total.
- Same production toric optimizer on both sides.
- Cornea-only comparison: no measured/base IOL phase on either side.
- The comparison evaluator minimizes residual regular cylinder for speed.
- The residual is measured on the physically transported ray-bundle field.

This is an internal-concordance comparison, not an external Zemax validation
and not a complete PSF/MTF clinical validation with a measured base IOL.

## Predefined equivalence criteria

- Median cylinder difference no greater than 0.25 D.
- Median axis difference no greater than 5 degrees.
- No extreme cylinder difference greater than 0.50 D.
- No extreme axis difference greater than 10 degrees on regular cases.

## Results

### All 93 comparisons

- Median cylinder difference (ray bundle minus ray-slope full): +0.064 D.
- 90th percentile cylinder difference: +0.422 D.
- Range: -0.250 to +2.095 D.
- Median axis difference: 0.30 degrees.
- Maximum axis difference: 4.24 degrees.
- Commercial toric step changed in 17/93 comparisons.
- Ray bundle left the smaller residual cylinder in 92/93 comparisons.
- Median residual cylinder:
  - Ray-slope full: 0.093 D.
  - Ray bundle: 0.008 D.

### Regular-labelled subgroup

- 42 comparisons.
- Median cylinder difference: +0.079 D.
- Range: -0.019 to +0.493 D.
- Median axis difference: 0.23 degrees.
- Maximum axis difference: 1.30 degrees.
- Commercial toric step changed in 4/42 comparisons.

### Largest discrepancy

Advanced KC OS:

- 3.0 mm: 3.80 D versus 5.85 D (difference +2.05 D).
- 3.5 mm: 3.31 D versus 5.40 D (difference +2.10 D).
- 4.5 mm: 2.84 D versus 4.82 D (difference +1.99 D).

The axis remained close, but the magnitude differed by two to three commercial
IOL steps.

## Synthetic gates

- R268 spherical/toric/ELP integration: 25/25 checks passed.
- R269 multi-axis and multi-pupil matrix: 130/130 checks passed.

These gates confirm internal consistency, zero cylinder on a spherical control,
axis stability, ELP monotonicity and near-zero residual after the ray-bundle
candidate. They do not replace an external optical reference.

## Initial engineering decision

The median differences are small, especially on regular corneas, but the
predefined global equivalence criterion fails because differences become large
on advanced irregular corneas. Ray-slope full therefore remains the AItoric4
default. IOL-plane ray bundle remains a visible diagnostic until the complete
base-IOL plus PSF/MTF optimizer coupling and an external reference have been
validated.

## Subsequent product decision

After reviewing these results, the product owner selected IOL-plane ray bundle
as the fresh-install propagation default for alignment with the intended
AIOLsci workflow. The safety boundary is unchanged: in the AItoric4 Toric
Optimizer, the ray-bundle toric coupling remains explicitly diagnostic and does
not silently replace the saved historical recommendation.

An existing browser profile may retain a previously selected method through
`localStorage`; the new default applies when no saved preference exists.
