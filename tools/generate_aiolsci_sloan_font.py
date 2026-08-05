#!/usr/bin/env python3
"""
generate_aiolsci_sloan_font.py
==============================

Clean-room generator of a Sloan-LIKE optotype font, INSPIRED BY (but
not strictly conforming to) the Louise Sloan 1959 geometric
specification. Produces an OpenType font (.otf) that AIOLsci's build
pipeline embeds for publication-grade calibration.

Why "Sloan-like" rather than "Sloan" ?
--------------------------------------
The original Sloan 1959 design is a public-domain geometric specification
(letters fit a 5×5 grid, stroke = 1/5 of letter height, sans-serif).
Our implementation follows the GENERAL philosophy of that specification
(uniform 1u stroke width on a 5u×5u grid for the 10 canonical
glyphs C D H K N O R S V Z) but DEPARTS from the literal Sloan 1959
letterforms in several places — notably :
  - S is rendered as a block-S (5 stacked rectangles) rather than
    using two stacked C-arcs, for visual reliability.
  - K, N, V, Z diagonals are constructed as parallelograms with flat
    horizontal caps to keep all glyph extents within the 5u×5u box.
  - V uses a single mitered polygon (sharp outer apex, mitered inner).
Therefore these glyphs are NOT a faithful reproduction of Sloan 1959
and should NOT be presented as canonical Sloan. The font is named
"AIOLSci-SloanLike" to disclose this honestly in any publication or
patent submission.

Output
------
    assets/fonts/AIOLSci-SloanLike.otf

Metadata :
    Family         : AIOLSci-SloanLike
    SubFamily      : Regular
    Designer       : Damien Gatinel (Fondation A. de Rothschild, Paris)
    Designer URL   : https://gatinel.com
    License        : Public Domain (clean-room original Sloan-like geometry,
                     inspired by Sloan 1959 — NOT a faithful reproduction)
    Manufacturer   : AIOLSci
    Version        : 1.000
    Identifier     : aiolsci_sloan_like_v1

Requirements
------------
FontForge with Python bindings :

    macOS :   brew install fontforge
    Linux :   sudo apt-get install fontforge python3-fontforge
    Windows : install FontForge from https://fontforge.org/

Run
---
    fontforge -lang=py -script tools/generate_aiolsci_sloan_font.py

Or specify a custom output path :

    fontforge -lang=py -script tools/generate_aiolsci_sloan_font.py path/to/output.otf
"""

from __future__ import annotations
import os
import sys

try:
    import fontforge
except ImportError:
    print("ERROR: fontforge Python module not available.")
    print("Install via :")
    print("  macOS : brew install fontforge")
    print("  Linux : sudo apt-get install fontforge python3-fontforge")
    print("Then run with :")
    print("  fontforge -lang=py -script tools/generate_aiolsci_sloan_font.py")
    sys.exit(2)


# ─────────────────────────────────────────────────────────────────────────
#   Geometry constants — canonical Sloan 1959
# ─────────────────────────────────────────────────────────────────────────
EM      = 1000          # OTF em-square
UNIT    = EM // 5       # 1 grid unit = 200 em-units (5u total)
STROKE  = UNIT          # stroke width = 1u = 200 em-units
HALF    = STROKE / 2    # 100 em-units
LH      = EM            # letter height = 5u = 1000 em-units
LW      = EM            # letter width  = 5u = 1000 em-units (square box)


def _add_rect(glyph, x, y, w, h):
    """Add an axis-aligned rectangle (CCW outer contour).
    IMPORTANT : glyphPen(replace=False) so we APPEND a contour rather
    than replacing all existing splines (default replace=True wipes
    previously-drawn contours, which was the original bug)."""
    pen = glyph.glyphPen(replace=False)
    pen.moveTo((x, y))
    pen.lineTo((x + w, y))
    pen.lineTo((x + w, y + h))
    pen.lineTo((x, y + h))
    pen.closePath()
    pen = None


def _add_ring(glyph, cx, cy, r_out, r_in, gap_start_deg=None, gap_end_deg=None):
    """
    Add an annular ring (outer circle - inner circle).
    If gap_start_deg / gap_end_deg are given, the ring is broken so the
    arc from gap_start_deg to gap_end_deg (CCW, in math convention with
    0°=east, 90°=north) is REMOVED, leaving a "C"-shaped opening.

    The C-shape is built as : outer arc (from gap_end to gap_start CCW)
    + radial line down to inner arc + inner arc (from gap_start to
    gap_end CW) + radial line back up to outer arc.
    """
    import math
    # APPEND mode (replace=False) so we don't wipe previously-drawn contours
    pen = glyph.glyphPen(replace=False)
    if gap_start_deg is None or gap_end_deg is None:
        # Full ring : two contours, outer CCW + inner CW.
        # Outer (CCW)
        pen.moveTo((cx + r_out, cy))
        pen.curveTo((cx + r_out, cy + r_out * 0.55228),
                    (cx + r_out * 0.55228, cy + r_out),
                    (cx, cy + r_out))
        pen.curveTo((cx - r_out * 0.55228, cy + r_out),
                    (cx - r_out, cy + r_out * 0.55228),
                    (cx - r_out, cy))
        pen.curveTo((cx - r_out, cy - r_out * 0.55228),
                    (cx - r_out * 0.55228, cy - r_out),
                    (cx, cy - r_out))
        pen.curveTo((cx + r_out * 0.55228, cy - r_out),
                    (cx + r_out, cy - r_out * 0.55228),
                    (cx + r_out, cy))
        pen.closePath()
        # Inner (CW, to make a hole)
        pen.moveTo((cx + r_in, cy))
        pen.curveTo((cx + r_in, cy - r_in * 0.55228),
                    (cx + r_in * 0.55228, cy - r_in),
                    (cx, cy - r_in))
        pen.curveTo((cx - r_in * 0.55228, cy - r_in),
                    (cx - r_in, cy - r_in * 0.55228),
                    (cx - r_in, cy))
        pen.curveTo((cx - r_in, cy + r_in * 0.55228),
                    (cx - r_in * 0.55228, cy + r_in),
                    (cx, cy + r_in))
        pen.curveTo((cx + r_in * 0.55228, cy + r_in),
                    (cx + r_in, cy + r_in * 0.55228),
                    (cx + r_in, cy))
        pen.closePath()
    else:
        # C-shape via polyline + arcs (approximated with quadratic segments
        # at 5° intervals — acceptable for optotype rendering).
        steps = 60
        a0 = math.radians(gap_end_deg)
        a1 = math.radians(gap_start_deg)
        # Make a1 > a0 going CCW.
        if a1 <= a0:
            a1 += 2 * math.pi
        # Outer arc CCW from a0 to a1
        x0_out = cx + r_out * math.cos(a0)
        y0_out = cy + r_out * math.sin(a0)
        pen.moveTo((x0_out, y0_out))
        for k in range(1, steps + 1):
            t = a0 + (a1 - a0) * (k / steps)
            pen.lineTo((cx + r_out * math.cos(t), cy + r_out * math.sin(t)))
        # Radial line to inner arc
        pen.lineTo((cx + r_in * math.cos(a1), cy + r_in * math.sin(a1)))
        # Inner arc CW from a1 back to a0
        for k in range(1, steps + 1):
            t = a1 - (a1 - a0) * (k / steps)
            pen.lineTo((cx + r_in * math.cos(t), cy + r_in * math.sin(t)))
        # Close the path
        pen.closePath()
    pen = None


def _add_thick_line(glyph, x1, y1, x2, y2, thickness):
    """Add a filled rectangle along the segment (x1,y1)→(x2,y2) with
    the given perpendicular thickness. Useful for diagonals.
    Note : the perpendicular caps at the endpoints can poke OUTSIDE the
    intended bounding box for steep diagonals — prefer
    `_add_diagonal_parallelogram` when the endpoints lie on the bbox
    edges and you need flat axis-aligned caps."""
    import math
    dx = x2 - x1
    dy = y2 - y1
    L = math.hypot(dx, dy)
    if L < 1e-6:
        return
    # Perpendicular unit vector
    nx = -dy / L
    ny = dx / L
    h = thickness / 2
    # APPEND mode (replace=False) so we don't wipe previously-drawn contours
    pen = glyph.glyphPen(replace=False)
    pen.moveTo((x1 - nx * h, y1 - ny * h))
    pen.lineTo((x2 - nx * h, y2 - ny * h))
    pen.lineTo((x2 + nx * h, y2 + ny * h))
    pen.lineTo((x1 + nx * h, y1 + ny * h))
    pen.closePath()
    pen = None


def _add_diagonal_parallelogram(glyph, x_top, y_top, x_bot, y_bot, thickness):
    """Add a diagonal band as a parallelogram with FLAT axis-aligned
    horizontal caps at y=y_top and y=y_bot. The band's horizontal
    cross-section width is `thickness * L / |dy|` where L is the line
    length and dy = y_bot-y_top. This guarantees the polygon corners
    fall on y=y_top and y=y_bot exactly, so the band joins horizontal
    rectangles at those y-coordinates without overshoot."""
    import math
    dx = x_bot - x_top
    dy = y_bot - y_top
    if abs(dy) < 1e-6:
        return  # near-horizontal — caller should use _add_rect instead
    L = math.hypot(dx, dy)
    # Horizontal half-width
    hw = thickness * L / (2 * abs(dy))
    # CCW polygon (y-up) : BL → BR → TR → TL (bot-left, bot-right,
    # top-right, top-left). Whether the band tilts left-to-right or
    # right-to-left, this winding is correct because BL.x < BR.x and
    # TL.x < TR.x always (we add ±hw symmetrically).
    pen = glyph.glyphPen(replace=False)
    pen.moveTo((x_bot - hw, y_bot))
    pen.lineTo((x_bot + hw, y_bot))
    pen.lineTo((x_top + hw, y_top))
    pen.lineTo((x_top - hw, y_top))
    pen.closePath()
    pen = None


# ─────────────────────────────────────────────────────────────────────────
#   Per-letter geometries (canonical Sloan 1959, in em-units, y-up)
#
#   Letter box : (0, 0) to (1000, 1000), 5×5 grid (1u = 200 em).
# ─────────────────────────────────────────────────────────────────────────

def draw_C(g):
    """Sloan C : ring with ~108° gap on the right (per Sloan 1959)."""
    cx, cy = LW / 2, LH / 2
    r_out = LW / 2          # 500
    r_in = r_out - STROKE   # 300
    # Gap centered on east (0°), 108° wide → from -54° to +54°.
    _add_ring(g, cx, cy, r_out, r_in, gap_start_deg=-54, gap_end_deg=54)


def draw_O(g):
    """Sloan O : full ring."""
    cx, cy = LW / 2, LH / 2
    r_out = LW / 2
    r_in = r_out - STROKE
    _add_ring(g, cx, cy, r_out, r_in)


def draw_D(g):
    """Sloan D : left vertical stem + right semicircle.
    Vertical stem covers x=[0, 200] (1u wide), full height 1000.
    Right bowl is a half-ring of outer radius 500, centered at (500, 500),
    with the right half of the ring visible (gap on the LEFT).
    """
    # Left vertical stem
    _add_rect(g, 0, 0, STROKE, LH)
    # Right semicircle — a "C" with gap on the LEFT (180° centered, 180° wide)
    cx, cy = LW / 2, LH / 2
    r_out = LW / 2
    r_in = r_out - STROKE
    _add_ring(g, cx, cy, r_out, r_in, gap_start_deg=90, gap_end_deg=270)
    # Connect stem to bowl at top and bottom (1u-tall horizontal strips)
    _add_rect(g, STROKE, LH - STROKE, LW / 2 - STROKE, STROKE)
    _add_rect(g, STROKE, 0,           LW / 2 - STROKE, STROKE)


def draw_H(g):
    """Sloan H : 2 verticals + middle bar."""
    _add_rect(g, 0,             0, STROKE, LH)        # left vertical
    _add_rect(g, LW - STROKE,   0, STROKE, LH)        # right vertical
    _add_rect(g, 0, (LH - STROKE) / 2, LW, STROKE)    # middle bar (full width)


def draw_K(g):
    """Sloan K : vertical + 2 diagonals (parallelograms with flat caps).
    Top endpoints are pulled inward by hw_x so the parallelogram's
    OUTER corner lands exactly at (LW, LH) and (LW, 0)."""
    import math
    _add_rect(g, 0, 0, STROKE, LH)
    # Upper diagonal : centerline from (STROKE, LH/2) to (LW - hw_x, LH)
    dx = LW - STROKE
    dy = LH / 2
    L  = math.hypot(dx, dy)
    hw = STROKE * L / (2 * dy)
    _add_diagonal_parallelogram(g,
                                x_top=LW - hw, y_top=LH,
                                x_bot=STROKE,  y_bot=LH / 2,
                                thickness=STROKE)
    # Lower diagonal : centerline from (STROKE, LH/2) to (LW - hw_x, 0)
    _add_diagonal_parallelogram(g,
                                x_top=STROKE,  y_top=LH / 2,
                                x_bot=LW - hw, y_bot=0,
                                thickness=STROKE)


def draw_N(g):
    """Sloan N : 2 verticals + diagonal (parallelogram with flat caps
    at y=0 and y=LH)."""
    _add_rect(g, 0,           0, STROKE, LH)
    _add_rect(g, LW - STROKE, 0, STROKE, LH)
    # Diagonal as parallelogram from (STROKE, LH) at top to (LW-STROKE, 0)
    # at bottom, with FLAT horizontal caps at y=LH and y=0. This avoids
    # any cap perpendicular extents above LH or below 0.
    _add_diagonal_parallelogram(g,
                                x_top=STROKE,        y_top=LH,
                                x_bot=LW - STROKE,   y_bot=0,
                                thickness=STROKE)


def draw_R(g):
    """Sloan R : vertical stem + bowl in upper half + diagonal leg.
    Bowl is a half-ring (gap on LEFT) that fits within the upper half of
    the letter, joined to the stem by top and bottom connectors.
    """
    # Left vertical stem
    _add_rect(g, 0, 0, STROKE, LH)
    # Bowl in upper half : center (500, 700), r_out=300, r_in=100
    # Spans y=400..1000, max-x=800. STROKE = r_out - r_in = 200 ✓
    bowl_cx    = LW / 2          # 500
    bowl_cy    = 700             # vertically centered in upper half
    bowl_r_out = 300
    bowl_r_in  = bowl_r_out - STROKE   # 100
    _add_ring(g, bowl_cx, bowl_cy, bowl_r_out, bowl_r_in,
              gap_start_deg=90, gap_end_deg=270)
    # Top connector : x=200..500, y=800..1000 (joins stem top to bowl top)
    _add_rect(g, STROKE, LH - STROKE, bowl_cx - STROKE, STROKE)
    # Bottom-of-bowl connector : x=200..500, y=400..600
    _add_rect(g, STROKE, 400, bowl_cx - STROKE, STROKE)
    # Diagonal leg as a parallelogram with flat horizontal caps. We
    # pull x_bot inward by STROKE so the parallelogram's bottom-right
    # corner lands AT (LW, 0) — the actual letter corner — rather than
    # poking past it.
    _add_diagonal_parallelogram(g,
                                x_top=STROKE,        y_top=500,
                                x_bot=LW - STROKE,   y_bot=0,
                                thickness=STROKE)


def draw_S(g):
    """Sloan-like S : block-S construction with 5 overlapping rectangles
    forming a continuous S after removeOverlap. This avoids the geometric
    ambiguities of curved C-arc unions and produces a visually clean,
    publication-ready optotype.

    Layout in the 5×5 grid (1u = 200 em-units) :
      - Top stripe          : full-width, y=4u..5u
      - Top-left vertical   : x=0..1u, y=2u..5u  (extends through middle)
      - Middle stripe       : full-width, y=2u..3u
      - Bottom-right vert.  : x=4u..5u, y=0..3u  (extends through middle)
      - Bottom stripe       : full-width, y=0..1u
    """
    # Top stripe
    _add_rect(g, 0, LH - STROKE, LW, STROKE)
    # Top-left descending stem (from middle-stripe band up to top of letter)
    _add_rect(g, 0, 2 * LH / 5, STROKE, 3 * LH / 5)
    # Middle stripe
    _add_rect(g, 0, 2 * LH / 5, LW, STROKE)
    # Bottom-right ascending stem (from bottom of letter up through middle)
    _add_rect(g, LW - STROKE, 0, STROKE, 3 * LH / 5)
    # Bottom stripe
    _add_rect(g, 0, 0, LW, STROKE)


def draw_V(g):
    """Sloan V : single closed polygon with sharp outer apex at (LW/2, 0),
    flat top-edges at y=LH, and a mitered inner notch where the two
    inner edges of the strokes meet above the outer apex.
    Single-polygon construction guarantees clean geometry (no
    cap-overshoot, no apex blunting)."""
    import math
    # Outer edges go from outer-top corners to outer apex.
    # Outer top-left  : (0, LH)
    # Outer top-right : (LW, LH)
    # Outer apex      : (LW/2, 0)
    # Inner edges run parallel to outer edges, offset by STROKE
    # perpendicular to each stroke direction.
    outer_top_lx, outer_top_ly = 0,  LH
    outer_top_rx, outer_top_ry = LW, LH
    apex_x,       apex_y       = LW / 2, 0
    # Left stroke direction (outer): (apex - outer_top_l)
    dx_L = apex_x - outer_top_lx          # +500
    dy_L = apex_y - outer_top_ly          # -1000
    L_L  = math.hypot(dx_L, dy_L)
    # Inner perpendicular (toward V centre) : rotate (dx, dy) by +90°
    #   (-dy, dx)/L points "left-of-direction-of-travel", which for the
    #   left stroke (going down-right) is up-right — wrong side.
    #   We want right-of-direction = (dy, -dx)/L, which is down-right.
    # Actually for a stroke going from (0, LH) DOWN-right, the V's
    # interior is to the upper-right. Try (-dy, dx)/L : (1000, 500)/L
    # — points up-right ✓.
    inner_perp_Lx = -dy_L / L_L           # +0.894
    inner_perp_Ly =  dx_L / L_L           # +0.447
    # Inner edge of left stroke is parallel to outer edge, offset by
    # STROKE in the inner_perp direction.
    inner_top_lx = outer_top_lx + STROKE * inner_perp_Lx     # 179
    inner_top_ly = outer_top_ly + STROKE * inner_perp_Ly     # 1089
    # Where does inner-left edge intersect the line y=LH ?
    # Inner-left line passes through (inner_top_lx, inner_top_ly) with
    # the same direction (dx_L, dy_L). Parametrise t : x = inner_top_lx + t*dx_L,
    # y = inner_top_ly + t*dy_L. Set y = LH :
    t_L = (LH - inner_top_ly) / dy_L
    inner_top_l_at_LH_x = inner_top_lx + t_L * dx_L
    # By symmetry, inner-right top at LH :
    inner_top_r_at_LH_x = LW - inner_top_l_at_LH_x
    # Inner apex (where the two inner edges meet) by symmetry on x=LW/2.
    # Inner-left edge : x = inner_top_lx + t*dx_L, y = inner_top_ly + t*dy_L
    # At x = LW/2 : t = (LW/2 - inner_top_lx) / dx_L
    t_apex = (LW / 2 - inner_top_lx) / dx_L
    inner_apex_y = inner_top_ly + t_apex * dy_L
    # Polygon CCW (y-up) :
    pen = g.glyphPen(replace=False)
    pen.moveTo((outer_top_lx,        outer_top_ly))      # (0,    LH)
    pen.lineTo((apex_x,              apex_y))            # (500,  0)
    pen.lineTo((outer_top_rx,        outer_top_ry))      # (1000, LH)
    pen.lineTo((inner_top_r_at_LH_x, LH))                # (~776, LH)
    pen.lineTo((LW / 2,              inner_apex_y))      # (500,  ~447)
    pen.lineTo((inner_top_l_at_LH_x, LH))                # (~223, LH)
    pen.closePath()
    pen = None


def draw_Z(g):
    """Sloan-like Z : top horizontal + diagonal (parallelogram whose
    OUTER corners land EXACTLY at the letter corners (LW, LH-STROKE)
    and (0, STROKE)) + bottom horizontal. The horizontal half-width
    `hw` is solved by fixed-point iteration so that the perpendicular
    thickness equals STROKE while the corners coincide with the
    letter-corner anchors — producing a clean Z with the diagonal
    seamlessly tangent to the stripe corners."""
    import math
    _add_rect(g, 0, LH - STROKE, LW, STROKE)                     # top
    _add_rect(g, 0, 0,            LW, STROKE)                    # bottom
    # Solve for hw : fixed-point iteration of  hw = STROKE * L / (2|dy|)
    # where L = sqrt((LW - 2*hw)² + (LH - 2*STROKE)²).
    target_dy = LH - 2 * STROKE       # 600 for LW=LH=1000, STROKE=200
    hw = STROKE / 2
    for _ in range(30):
        L  = math.hypot(LW - 2 * hw, target_dy)
        hw = STROKE * L / (2 * target_dy)
    # Direct CCW polygon (y-up) with corners exactly at the letter
    # anchors : BL=(0, STROKE), BR=(2*hw, STROKE), TR=(LW, LH-STROKE),
    # TL=(LW - 2*hw, LH-STROKE).
    pen = g.glyphPen(replace=False)
    pen.moveTo((0,            STROKE))                  # BL
    pen.lineTo((2 * hw,       STROKE))                  # BR
    pen.lineTo((LW,           LH - STROKE))             # TR
    pen.lineTo((LW - 2 * hw,  LH - STROKE))             # TL
    pen.closePath()
    pen = None


GLYPH_DRAWERS = {
    'C': draw_C, 'D': draw_D, 'H': draw_H, 'K': draw_K, 'N': draw_N,
    'O': draw_O, 'R': draw_R, 'S': draw_S, 'V': draw_V, 'Z': draw_Z,
}


# ─────────────────────────────────────────────────────────────────────────
#   Main : create font, draw glyphs, save .otf
# ─────────────────────────────────────────────────────────────────────────
def main():
    out_path = (sys.argv[1] if len(sys.argv) > 1
                else os.path.join(os.path.dirname(__file__), '..',
                                  'assets', 'fonts', 'AIOLSci-SloanLike.otf'))
    out_path = os.path.abspath(out_path)
    out_dir = os.path.dirname(out_path)
    os.makedirs(out_dir, exist_ok=True)

    print(f"[generate_aiolsci_sloan_font] generating to {out_path}")

    # Create new font
    font = fontforge.font()
    font.familyname  = "AIOLSci-SloanLike"
    font.fontname    = "AIOLSci-SloanLike-Regular"
    font.fullname    = "AIOLSci SloanLike Regular"
    font.weight      = "Regular"
    font.copyright   = ("Public Domain — clean-room original optotype "
                        "geometry inspired by, but NOT a faithful "
                        "reproduction of, the Louise Sloan 1959 "
                        "specification. No third-party font outlines used.")
    font.version     = "1.000"
    font.encoding    = "UnicodeBmp"
    font.em          = EM
    font.ascent      = LH
    font.descent     = 0

    # Manually set the SFNT names table so designer + license appear in
    # opentype.js .names.* fields.
    font.appendSFNTName('English (US)', 'Designer',     'Damien Gatinel')
    font.appendSFNTName('English (US)', 'Designer URL', 'https://gatinel.com')
    font.appendSFNTName('English (US)', 'License',      'Public Domain — Sloan-like (NOT canonical Sloan 1959)')
    font.appendSFNTName('English (US)', 'License URL',  'https://creativecommons.org/publicdomain/zero/1.0/')
    font.appendSFNTName('English (US)', 'Manufacturer', 'AIOLSci')
    font.appendSFNTName('English (US)', 'UniqueID',     'aiolsci_sloan_like_v1')

    # Generate each Sloan letter
    for letter, drawer in GLYPH_DRAWERS.items():
        unicode_cp = ord(letter)
        glyph = font.createChar(unicode_cp, letter)
        drawer(glyph)
        # Set advance width = letter width + minor side-bearings
        # (for monospaced optotype rendering use exact 1000 = 5u).
        glyph.width = LW + 2 * (STROKE // 4)   # 100 em-units of side-bearing

        # ── Cleanup pipeline (order matters) ───────────────────────
        # IMPORTANT : do NOT call correctDirection() — every contour we
        # draw is already CCW outer (CFF convention). correctDirection's
        # heuristics can mis-flag overlapping CCW rectangles (e.g. the
        # H bar crossing the verticals) as "holes", which then SUBTRACT
        # from the verticals and produce the white notches you saw.
        # Trust the explicit CCW winding and just union via removeOverlap.

        # 1. Union all overlapping contours into a single boolean fill.
        try:
            glyph.removeOverlap()
        except Exception as e:
            print(f"  ! removeOverlap failed for {letter} : {e}")
        # 2. Simplify redundant collinear points.
        try:
            glyph.simplify()
        except Exception as e:
            print(f"  ! simplify failed for {letter} : {e}")
        # 3. Round all coordinates to integers (cleaner OTF).
        try:
            glyph.round()
        except Exception:
            pass

        # Diagnostic : how many contours survived ?
        try:
            n_contours = len(glyph.foreground)
            print(f"  · {letter} : {n_contours} contour(s)")
        except Exception:
            pass

    # Also generate space (for ETDRS row gaps)
    space = font.createChar(0x20, 'space')
    space.width = LW

    # Generate the OTF
    font.generate(out_path)
    print(f"[generate_aiolsci_sloan_font] OTF written to {out_path}")
    print(f"[generate_aiolsci_sloan_font] Place this file in assets/fonts/")
    print(f"[generate_aiolsci_sloan_font] then rebuild the monolith :")
    print(f"  bash tools/quick_rebuild.sh")
    print()
    print("Verify with :")
    print(f"  head -c 4 '{out_path}' | xxd")
    print("Should print : 'OTTO ...' (signature for CFF-based OpenType).")


if __name__ == '__main__':
    main()
