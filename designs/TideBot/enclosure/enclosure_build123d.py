"""
LCEDA Copilot — Parametric Build123d Enclosure Script (STEP / STL Export)
Project : TideBot-S3-v2-Bat-CH340-RA (54 x 60 mm, R/A headers + 30x30x30 prism frame)
Usage   : python enclosure_build123d.py
Requires: pip install build123d
"""
from build123d import *

PCB_W = 54
PCB_H = 59.99
PCB_T = 1.6
WALL = 2
BOTTOM_T = 2
TOP_T = 1.8
CLEARANCE = 0.8
BOTTOM_HEADROOM = 10.5
TOP_HEADROOM = 8.0
LIP_DEPTH = 2.4

OUTER_X = 59.6
OUTER_Y = 65.59
BASE_Z = 22.1
PCB_OX = 2.8
PCB_OY = 2.8

LCD_WIN_X0 = 15.7
LCD_WIN_Y0 = 19.84
LCD_WIN_W = 28.2
LCD_WIN_H = 28.2

PRISM_IN = 30.5
PRISM_OUT = 34.5
PRISM_H = 3.5
PRISM_OX0 = 12.55
PRISM_OY0 = 16.69
PRISM_IX0 = 14.55
PRISM_IY0 = 18.69

MOUNTING_HOLES = [[4,4,3.2,6.4],[50,4,3.2,6.4],[4,56,3.2,6.4],[50,56,3.2,6.4]]
CUTOUTS = [{"id": "cut-J1", "label": "J1 (Type-C)", "side": "front", "offsetMm": 27, "widthMm": 11, "heightMm": 6.1, "zBottomMm": -5.75}, {"id": "cut-J6", "label": "J6 (GH1.25 BAT R/A)", "side": "front", "offsetMm": 41.4, "widthMm": 8.2, "heightMm": 6.2, "zBottomMm": -5.85}, {"id": "cut-J4", "label": "J4 (UART 4P R/A)", "side": "back", "offsetMm": 36, "widthMm": 11.5, "heightMm": 5.5, "zBottomMm": -5.15}, {"id": "cut-J3", "label": "J3 (I2C 4P R/A)", "side": "back", "offsetMm": 18, "widthMm": 11.5, "heightMm": 5.5, "zBottomMm": -5.15}, {"id": "cut-J5", "label": "J5 (MIC 2P R/A)", "side": "right", "offsetMm": 14, "widthMm": 6.8, "heightMm": 5.5, "zBottomMm": -5.15}, {"id": "cut-J7", "label": "J7 (CH340N 4P R/A)", "side": "left", "offsetMm": 13.5, "widthMm": 11.5, "heightMm": 5.5, "zBottomMm": -5.15}, {"id": "cut-SW2", "label": "SW2 (BOOT)", "side": "left", "offsetMm": 23.4, "widthMm": 7, "heightMm": 6.2, "zBottomMm": -5.85}, {"id": "cut-SW1", "label": "SW1 (RST)", "side": "left", "offsetMm": 31.8, "widthMm": 7, "heightMm": 6.2, "zBottomMm": -5.85}]

with BuildPart() as base:
    Box(OUTER_X, OUTER_Y, BASE_Z, align=(Align.MIN, Align.MIN, Align.MIN))
    with Locations((WALL, WALL, BOTTOM_T)):
        Box(OUTER_X - 2 * WALL, OUTER_Y - 2 * WALL, BASE_Z, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    for hx, hy, hdia, bdia in MOUNTING_HOLES:
        with Locations((PCB_OX + hx, PCB_OY + hy, BOTTOM_T)):
            Cylinder(radius=bdia / 2, height=BOTTOM_HEADROOM, align=(Align.CENTER, Align.CENTER, Align.MIN))
            Cylinder(radius=max(1.3, hdia / 2 - 0.15), height=BOTTOM_HEADROOM + 1, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)
    for c in CUTOUTS:
        z0 = BOTTOM_T + BOTTOM_HEADROOM + c["zBottomMm"]
        if c["side"] in ("front", "back"):
            x0 = PCB_OX + c["offsetMm"] - c["widthMm"] / 2
            y0 = -1.0 if c["side"] == "front" else OUTER_Y - WALL - 1.0
            with Locations((x0, y0, z0)):
                Box(c["widthMm"], WALL + 2.0, c["heightMm"], align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
        else:
            y0 = PCB_OY + c["offsetMm"] - c["widthMm"] / 2
            x0 = -1.0 if c["side"] == "left" else OUTER_X - WALL - 1.0
            with Locations((x0, y0, z0)):
                Box(WALL + 2.0, c["widthMm"], c["heightMm"], align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)

with BuildPart() as lid:
    with Locations((0, 0, LIP_DEPTH)):
        Box(OUTER_X, OUTER_Y, TOP_T, align=(Align.MIN, Align.MIN, Align.MIN))
    if LIP_DEPTH > 0:
        with Locations((WALL + 0.25, WALL + 0.25, 0)):
            Box(OUTER_X - 2 * WALL - 0.5, OUTER_Y - 2 * WALL - 0.5, LIP_DEPTH, align=(Align.MIN, Align.MIN, Align.MIN))
        with Locations((WALL + 1.85, WALL + 1.85, -0.5)):
            Box(OUTER_X - 2 * WALL - 3.7, OUTER_Y - 2 * WALL - 3.7, LIP_DEPTH + 1, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    with Locations((LCD_WIN_X0, LCD_WIN_Y0, LIP_DEPTH - 0.5)):
        Box(LCD_WIN_W, LCD_WIN_H, TOP_T + 1.0, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)
    # Concentric 30x30x30 mm prism retainer frame (1.15 mm resting ledge)
    with Locations((PRISM_OX0, PRISM_OY0, LIP_DEPTH + TOP_T)):
        Box(PRISM_OUT, PRISM_OUT, PRISM_H, align=(Align.MIN, Align.MIN, Align.MIN))
    with Locations((PRISM_IX0, PRISM_IY0, LIP_DEPTH + TOP_T - 0.5)):
        Box(PRISM_IN, PRISM_IN, PRISM_H + 1.0, align=(Align.MIN, Align.MIN, Align.MIN), mode=Mode.SUBTRACT)

export_step(base.part, "base.step")
export_step(lid.part, "lid.step")
export_stl(base.part, "base.stl")
export_stl(lid.part, "lid.stl")
print("Exported base.step, lid.step, base.stl, lid.stl")
