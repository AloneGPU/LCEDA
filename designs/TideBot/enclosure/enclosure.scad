// ============================================================================
// LCEDA Copilot — AI Purpose-Driven PCB Enclosure (Parametric OpenSCAD)
// Project : TideBot-S3-v2-Bat-CH340-RA (54 x 60 mm, R=3.0 mm, R/A headers)
// Window  : Centered 28.20 x 28.20 mm ST7789 1.54" IPS viewing window
// Prism   : Concentric 30.50 x 30.50 mm inner retainer (2mm wall, 3.5mm tall)
//           with 1.15 mm resting ledge for 30x30x30 mm prism
// ============================================================================

$fn = 36;
render_part = "assembly"; // "assembly" | "base" | "lid"

pcb_w = 54;
pcb_h = 59.99;
pcb_t = 1.6;

wall = 2;
bottom_t = 2;
top_t = 1.8;
clearance = 0.8;
bottom_headroom = 10.5;
top_headroom = 8;
lip_depth = 2.4;

outer_x = 59.6;
outer_y = 65.59;
base_z = 22.1;
pcb_ox = 2.8;
pcb_oy = 2.8;

// Centered 1.54" ST7789 IPS LCD AA (27.72x27.72mm + 0.48mm print clearance)
lcd_win_x0 = 15.7;
lcd_win_y0 = 19.84;
lcd_win_w  = 28.2;
lcd_win_h  = 28.2;

// Concentric 30x30x30 mm prism retainer frame on top lid
prism_in_w = 30.5;
prism_wall = 2;
prism_h    = 3.5;
prism_ox0  = 12.55;
prism_oy0  = 16.69;
prism_ix0  = 14.55;
prism_iy0  = 18.69;

// 4x mainboard corner M3 holes (NO drilled holes in LCD corners!)
mounting_holes = [
  [4, 4, 3.2, 6.4],
  [50, 4, 3.2, 6.4],
  [4, 56, 3.2, 6.4],
  [50, 56, 3.2, 6.4]
];

module base_shell() {
  difference() {
    cube([outer_x, outer_y, base_z]);
    translate([wall, wall, bottom_t])
      cube([outer_x - 2 * wall, outer_y - 2 * wall, base_z]);
    // Low-profile right-angle edge connector cutouts (matched to live PCB1)
    // J1 (Type-C)
    translate([24.30, -1.00, 6.75]) cube([11, 4, 6.1]);
    // J6 (GH1.25 BAT R/A)
    translate([40.10, -1.00, 6.65]) cube([8.2, 4, 6.2]);
    // J4 (UART 4P R/A)
    translate([33.05, 62.59, 7.35]) cube([11.5, 4, 5.5]);
    // J3 (I2C 4P R/A)
    translate([15.05, 62.59, 7.35]) cube([11.5, 4, 5.5]);
    // J5 (MIC 2P R/A)
    translate([56.60, 13.40, 7.35]) cube([4, 6.8, 5.5]);
    // J7 (CH340N 4P R/A)
    translate([-1.00, 10.55, 7.35]) cube([4, 11.5, 5.5]);
    // SW2 (BOOT)
    translate([-1.00, 22.70, 6.65]) cube([4, 7, 6.2]);
    // SW1 (RST)
    translate([-1.00, 31.10, 6.65]) cube([4, 7, 6.2]);
  }
  for (h = mounting_holes) {
    translate([pcb_ox + h[0], pcb_oy + h[1], bottom_t])
      difference() {
        cylinder(h = bottom_headroom, d = h[3]);
        translate([0, 0, -0.5]) cylinder(h = bottom_headroom + 1, d = max(2.6, h[2] - 0.3));
      }
  }
}

module top_lid() {
  union() {
    difference() {
      union() {
        translate([0, 0, lip_depth]) cube([outer_x, outer_y, top_t]);
        if (lip_depth > 0) {
          difference() {
            translate([wall + 0.25, wall + 0.25, 0])
              cube([outer_x - 2 * wall - 0.5, outer_y - 2 * wall - 0.5, lip_depth]);
            translate([wall + 1.85, wall + 1.85, -0.5])
              cube([outer_x - 2 * wall - 3.7, outer_y - 2 * wall - 3.7, lip_depth + 1]);
          }
        }
      }
      translate([lcd_win_x0, lcd_win_y0, lip_depth - 0.5])
        cube([lcd_win_w, lcd_win_h, top_t + 1.0]);
    }
    // Concentric 30x30x30 mm prism retainer frame (1.15 mm resting ledge)
    difference() {
      translate([prism_ox0, prism_oy0, lip_depth + top_t])
        cube([prism_in_w + 2 * prism_wall, prism_in_w + 2 * prism_wall, prism_h]);
      translate([prism_ix0, prism_iy0, lip_depth + top_t - 0.5])
        cube([prism_in_w, prism_in_w, prism_h + 1.0]);
    }
  }
}

if (render_part == "base") {
  base_shell();
} else if (render_part == "lid") {
  top_lid();
} else {
  base_shell();
  translate([0, 0, base_z - lip_depth + 6]) color([0.35, 0.75, 0.75, 0.85]) top_lid();
}
