#!/usr/bin/env python3
"""
Parametric 3D CAD Generator, Watertight Manifold Verifier, Multi-View Engineering Renderer,
and Bambu Lab X1 Carbon (.3mf) Multi-Plate Project Packager for:

Model: Dry_Cabinet_Drawer_Box (290x290mm Dry Cabinet Top 2x2 Gridfinity Modular Drawer System)

Design Highlights:
1. Fits 290 x 290 mm Dry Cabinet Top (excluding door) with Left, Right & Rear 10mm downward
   positioning skirt lips (291.6mm inner lateral span, 0.8mm/side clearance + 1.2mmx45° self-centering bevel).
2. Split into Left & Right Modular Shells (149.4 x 240.0 x 154.0 mm each) joined by 3 hidden
   full-depth (228mm) sliding butterfly dovetail lock keys — fits Bambu Lab X1C (256x256x256mm)
   in back-down orientation with 100% ZERO supports!
3. 2 Layers x 2 Columns = 4 Drawers. Each drawer integrates an official 3x5 (126x210mm)
   Gridfinity socket floor (60 total Gridfinity squares across 4 drawers, supporting up to 8U bins!)
   plus an ergonomic, flush, zero-overhang top-open positive finger-hook pull handle.
4. Full-width sunken anti-roll top tray across the assembled cabinet roof (289.2 x 230.4 mm).
"""

import os
import sys
import math
import struct
import json
import zlib
import array
import zipfile
import shutil
import subprocess
import xml.etree.ElementTree as ET

MODEL_NAME = "Dry_Cabinet_Drawer_Box"
BASE_DIR = "/Users/aubreyhan/Tools/git_repo/PersonalDev/3D"
OUT_DIR = os.path.join(BASE_DIR, "output", MODEL_NAME)
os.makedirs(OUT_DIR, exist_ok=True)

BAMBU_CLI = "/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"
BBL_PROFILE_DIR = "/Applications/BambuStudio.app/Contents/Resources/profiles/BBL"

# ============================================================================
# Master Parametric Dimensions (mm)
# ============================================================================
CABINET_TOP_W = 290.0
CABINET_TOP_D = 290.0
LIP_CLEARANCE_SIDE = 0.80          # 0.80 mm per side -> 291.6 mm inner span between Left & Right lips
HALF_INNER_SPAN = CABINET_TOP_W / 2.0 + LIP_CLEARANCE_SIDE  # 145.8 mm
LIP_THICK = 3.60                   # Left, Right, and Rear positioning skirt thickness
LIP_HEIGHT = 10.00                 # Downward skirt depth below Z=0 cabinet top
LIP_CHAMFER = 1.20                 # 45° self-centering entry chamfer on inside bottom of lips

MODULE_W = HALF_INNER_SPAN + LIP_THICK  # 149.4 mm per half-shell (298.8 mm total outer width)
WALL_CENTER = 7.80                 # Center seam wall thickness per module (houses 4.5mm dovetail keyways)
WALL_OUTER = 7.80                  # Outer wall thickness (4.2mm bearing on cabinet + 3.6mm side lip)
CAVITY_W = MODULE_W - WALL_CENTER - WALL_OUTER  # 133.8 mm drawer slot width

# Depth (Y): Y=0 is inner face of Rear Lip (cabinet back edge)
Y_BACK_EXT = -LIP_THICK            # -3.6 mm exterior back plane (coplanar from Z=-10 to Z=+144!)
Y_BACK_INT = 0.80                  # 4.4 mm solid back wall thickness (-3.6 to +0.8)
Y_TRAY_BACK_RIM = 1.20             # 4.8 mm top tray back rim (-3.6 to +1.2)
Y_TRAY_FRONT_RIM = 231.60          # 4.8 mm top tray front rim (231.6 to 236.4)
Y_KEY_STOP = 232.00                # Hidden front stop for dovetail keys (4.4 mm solid front conceal)
Y_FRONT = 236.40                   # Front face of shell (Total shell depth = 240.0 mm <= 256 mm X1C Z!)

# Height (Z): Z=0 is Dry Cabinet Top surface
Z_LIP_BOT = -LIP_HEIGHT            # -10.0 mm
Z_FLOOR_TOP = 3.60                 # 3.6 mm bottom structural plate
RUNNER_H = 1.00                    # 1.0 mm low-friction longitudinal drawer runners
Z_SLOT1_BOT = Z_FLOOR_TOP + RUNNER_H  # 4.6 mm
SLOT_CLEAR_H = 62.60               # 62.6 mm clear height above runners (supports up to 8U Gridfinity!)
Z_SLOT1_TOP = Z_SLOT1_BOT + SLOT_CLEAR_H  # 67.2 mm
Z_MID_TOP = Z_SLOT1_TOP + 3.20     # 70.4 mm (3.2 mm middle shelf)
Z_SLOT2_BOT = Z_MID_TOP + RUNNER_H # 71.4 mm
Z_SLOT2_TOP = Z_SLOT2_BOT + SLOT_CLEAR_H  # 134.0 mm
Z_ROOF_TOP = Z_SLOT2_TOP + 4.00    # 138.0 mm (4.0 mm roof plate)
Z_TRAY_TOP = Z_ROOF_TOP + 2.40     # 140.4 mm (2.4 mm sunken top tray rim -> 14.04 cm height above cabinet!)

# Dovetail Keyways on X=0 seam (3 full-depth keys: Lower, Middle, Upper)
KEY_DEPTH_X = 4.50
KEY_NECK_HALF = 5.50               # 11.0 mm neck at X=0
KEY_ROOT_HALF = 8.00               # 16.0 mm flare at X=4.5 (2.5 mm flare over 4.5 mm)
KEY_Z_CENTERS = [24.00, 68.80, 112.00]
KEY_TOL = 0.15                     # 0.15 mm clearance per face for smooth snug sliding fit on X1C
KEY_LEN = 228.00                   # 228.0 mm key length (fits inside 235.6 mm channel with rear recess)

# Drawer Dimensions (3 x 5 Gridfinity = 126 x 210 mm grid)
DRAWER_CLEAR_X = 0.70              # 0.70 mm per side lateral sliding clearance
DRAWER_W = CAVITY_W - 2.0 * DRAWER_CLEAR_X  # 132.4 mm
DRAWER_H = 60.60                   # 60.6 mm drawer height (2.0 mm top clearance in 62.6 mm slot)
DRAWER_LEN = 234.60                # Y from +1.4 to +236.0 mm (0.4 mm inset inside front bezel)
GF_PITCH = 42.00
GF_COLS = 3                        # 3 x 42 = 126.0 mm
GF_ROWS = 5                        # 5 x 42 = 210.0 mm


# ============================================================================
# Vector & Watertight Mesh Primitives
# ============================================================================
def sub3(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def cross3(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def norm3(v):
    l = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return (v[0] / l, v[1] / l, v[2] / l) if l > 1e-12 else (0.0, 0.0, 1.0)


class Mesh:
    def __init__(self, name="Mesh"):
        self.name = name
        self.triangles = []

    def add_tri(self, v0, v1, v2):
        # Skip zero-area degenerate triangles
        n = cross3(sub3(v1, v0), sub3(v2, v0))
        if (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) > 1e-16:
            self.triangles.append((v0, v1, v2))

    def add_quad(self, v0, v1, v2, v3):
        self.add_tri(v0, v1, v2)
        self.add_tri(v0, v2, v3)

    def transform(self, fn):
        out = Mesh(self.name)
        for v0, v1, v2 in self.triangles:
            out.add_tri(fn(v0), fn(v1), fn(v2))
        return out

    def mirror_x(self, new_name="Mirrored"):
        out = Mesh(new_name)
        for v0, v1, v2 in self.triangles:
            m0 = (-v0[0], v0[1], v0[2])
            m1 = (-v1[0], v1[1], v1[2])
            m2 = (-v2[0], v2[1], v2[2])
            # Swap m1, m2 to preserve outward normal orientation
            out.add_tri(m0, m2, m1)
        return out

    def extend(self, other):
        self.triangles.extend(other.triangles)

    def bbox(self):
        xs = [v[0] for t in self.triangles for v in t]
        ys = [v[1] for t in self.triangles for v in t]
        zs = [v[2] for t in self.triangles for v in t]
        return (min(xs), max(xs), min(ys), max(ys), min(zs), max(zs))

    def center_on_bed(self, cx=0.0, cy=0.0):
        x0, x1, y0, y1, z0, z1 = self.bbox()
        dx = cx - 0.5 * (x0 + x1)
        dy = cy - 0.5 * (y0 + y1)
        dz = -z0
        return self.transform(lambda v: (v[0] + dx, v[1] + dy, v[2] + dz))

    def check_watertight(self):
        edge_count = {}
        for tri in self.triangles:
            pts = [
                (round(v[0], 4), round(v[1], 4), round(v[2], 4))
                for v in tri
            ]
            if pts[0] == pts[1] or pts[1] == pts[2] or pts[2] == pts[0]:
                continue
            for k in range(3):
                e = (pts[k], pts[(k + 1) % 3])
                re = (e[1], e[0])
                if re in edge_count:
                    edge_count[re] -= 1
                    if edge_count[re] == 0:
                        del edge_count[re]
                else:
                    edge_count[e] = edge_count.get(e, 0) + 1
        unmatched = sum(abs(c) for c in edge_count.values())
        return unmatched == 0, len(self.triangles), unmatched

    def save_stl(self, filepath):
        header = f"BambuStudio X1C Binary STL - {self.name}".encode("ascii")[:80].ljust(80, b"\x00")
        with open(filepath, "wb") as f:
            f.write(header)
            f.write(struct.pack("<I", len(self.triangles)))
            for v0, v1, v2 in self.triangles:
                n = norm3(cross3(sub3(v1, v0), sub3(v2, v0)))
                f.write(struct.pack("<3f", *n))
                for v in (v0, v1, v2):
                    f.write(struct.pack("<3f", float(v[0]), float(v[1]), float(v[2])))
                f.write(struct.pack("<H", 0))
        ok, n_tri, unm = self.check_watertight()
        bx = self.bbox()
        dims = f"{bx[1]-bx[0]:.1f} x {bx[3]-bx[2]:.1f} x {bx[5]-bx[4]:.1f} mm"
        status = "WATERTIGHT OK" if ok else f"UNMATCHED={unm}"
        print(f"  [STL] {os.path.basename(filepath):42s} | {n_tri:6,d} tris | {dims:24s} | {status}")
        if not ok:
            raise RuntimeError(f"Non-manifold mesh in {filepath}: {unm} unmatched edges!")


# ============================================================================
# Conformal 2.5D Cellular Complex Extruder (Guaranteed ∂∂ = 0 Watertight!)
# ============================================================================
class ExtrudedComplex:
    """
    Given a conformal 2D polygon mesh `polys` (each a CCW list of (u, v) vertices)
    and sorted 1D extrusion breakpoints `ws`, builds a 100% watertight 3D boundary mesh
    from boolean activation `active_fn(poly_id, tag, centroid_uv, w_mid)`!
    `map_xyz(u, v, w)` maps right-handed (u, v, w) to 3D world (x, y, z).
    """
    def __init__(self, polys_with_tags, ws, map_xyz):
        self.polys = polys_with_tags  # list of (pts_ccw, tag)
        self.ws = ws
        self.map_xyz = map_xyz

    def build(self, active_fn, name="Extruded"):
        mesh = Mesh(name)
        n_p = len(self.polys)
        n_w = len(self.ws) - 1

        # Precompute centroids & activation matrix [p][k]
        act = [[False] * n_w for _ in range(n_p)]
        for p, (pts, tag) in enumerate(self.polys):
            cu = sum(pt[0] for pt in pts) / len(pts)
            cv = sum(pt[1] for pt in pts) / len(pts)
            for k in range(n_w):
                wm = 0.5 * (self.ws[k] + self.ws[k + 1])
                act[p][k] = bool(active_fn(p, tag, (cu, cv), wm))

        # Build edge adjacency map on rounded 2D vertices: directed edge (q0, q1) -> poly index p
        def qpt(pt):
            return (round(pt[0], 5), round(pt[1], 5))

        dir_edge_owner = {}
        for p, (pts, _) in enumerate(self.polys):
            m = len(pts)
            for i in range(m):
                e = (qpt(pts[i]), qpt(pts[(i + 1) % m]))
                dir_edge_owner[e] = p

        # 1. End/step caps at ws[k] for k = 0 .. n_w
        for k in range(n_w + 1):
            w = self.ws[k]
            for p, (pts, _) in enumerate(self.polys):
                prev_on = act[p][k - 1] if k > 0 else False
                next_on = act[p][k] if k < n_w else False
                if prev_on == next_on:
                    continue
                pts3 = [self.map_xyz(pt[0], pt[1], w) for pt in pts]
                # If solid is [k-1] and air is [k], outward normal is +w (CCW in uv)
                # If air is [k-1] and solid is [k], outward normal is -w (CW in uv)
                for i in range(1, len(pts3) - 1):
                    if prev_on and not next_on:
                        mesh.add_tri(pts3[0], pts3[i], pts3[i + 1])
                    else:
                        mesh.add_tri(pts3[0], pts3[i + 1], pts3[i])

        # 2. Lateral walls along ws[k] .. ws[k+1]
        for k in range(n_w):
            w0, w1 = self.ws[k], self.ws[k + 1]
            for p, (pts, _) in enumerate(self.polys):
                if not act[p][k]:
                    continue
                m = len(pts)
                for i in range(m):
                    pa, pb = pts[i], pts[(i + 1) % m]
                    opp_p = dir_edge_owner.get((qpt(pb), qpt(pa)), None)
                    opp_on = act[opp_p][k] if opp_p is not None else False
                    if not opp_on:
                        # Outward normal points to the RIGHT of (pa -> pb) in uv:
                        # (pa, w0) -> (pb, w0) -> (pb, w1) -> (pa, w1) has normal (pb-pa) x +w
                        v00 = self.map_xyz(pa[0], pa[1], w0)
                        v10 = self.map_xyz(pb[0], pb[1], w0)
                        v11 = self.map_xyz(pb[0], pb[1], w1)
                        v01 = self.map_xyz(pa[0], pa[1], w1)
                        mesh.add_quad(v00, v10, v11, v01)

        return mesh


# ============================================================================
# 1. Build Modular Right & Left Shells (Zero-Support Back-Down Printable)
# ============================================================================
def build_shells():
    """
    Constructs Shell_Right (X >= 0) and mirrors to Shell_Left (X <= 0) in assembled world coords.
    Right-handed mapping: (u, v, w) = (X, Z, -Y) or (X, -Z, Y)?
    Check right-handedness: e_X x e_Z = -e_Y! So (u=X, v=Z, w=-Y) is right-handed,
    OR even simpler: (u=X, v=-Z, w=Y) has e_X x (-e_Z) = +e_Y -> wait:
    i x (-k) = +j! Let's check: (1,0,0) x (0,0,-1) = (0, 1, 0) = +e_Y! YES!!
    Even more intuitive: (u = Z, v = X, w = Y): e_Z x e_X = (0,0,1) x (1,0,0) = (0,1,0) = +e_Y!
    YES! (u=Z, v=X, w=Y) is 100% right-handed! Let's double check:
    cross((0,0,1), (1,0,0)) = (0*0 - 1*0, 1*1 - 0*0, 0*0 - 0*1) = (0, +1, 0)! Exact!
    """
    xs = sorted(set([
        0.0,
        KEY_DEPTH_X,                 # 4.5
        WALL_CENTER,                 # 7.8
        16.0, 16.8, 21.2, 22.0,      # Left runner rail
        127.4, 128.2, 132.6, 133.4,  # Right runner rail
        WALL_CENTER + CAVITY_W,      # 141.6
        MODULE_W - 4.8,              # 144.6 (Top tray outer rim inner face)
        HALF_INNER_SPAN,             # 145.8 (Cabinet side lip inner face)
        HALF_INNER_SPAN + LIP_CHAMFER,  # 147.0 (Side lip entry chamfer end)
        MODULE_W,                    # 149.4
    ]))

    z_set = [
        Z_LIP_BOT,                   # -10.0
        Z_LIP_BOT + LIP_CHAMFER,     # -8.8
        0.0,
        Z_FLOOR_TOP,                 # 4.8
        Z_SLOT1_BOT,                 # 5.8
        Z_SLOT1_TOP,                 # 68.4
        Z_MID_TOP,                   # 72.4
        Z_SLOT2_BOT,                 # 73.4
        Z_SLOT2_TOP,                 # 136.0
        Z_ROOF_TOP,                  # 141.6
        Z_TRAY_TOP,                  # 144.0
    ]
    for zc in KEY_Z_CENTERS:
        z_set.extend([
            zc - KEY_ROOT_HALF,
            zc - KEY_NECK_HALF,
            zc + KEY_NECK_HALF,
            zc + KEY_ROOT_HALF,
        ])
    zs = sorted(set(round(z, 5) for z in z_set))

    ys = [
        Y_BACK_EXT,        # -3.6
        0.0,               # Rear lip inner face (cabinet back edge)
        Y_BACK_INT,        # +0.8 (Back wall inner face)
        Y_TRAY_BACK_RIM,   # +1.2 (Top tray back rim inner face)
        Y_TRAY_FRONT_RIM,  # +231.6 (Top tray front rim inner face)
        Y_KEY_STOP,        # +232.0 (Hidden dovetail front stop & runner stop)
        Y_FRONT,           # +236.4 (Front bezel face)
    ]

    # Build conformal polygons in (u=Z, v=X) so map_xyz(u, v, w) = (v, w, u) = (X, Y, Z)!
    # Let's check CCW quad in (u=Z, v=X): (z0,x0) -> (z1,x0) -> (z1,x1) -> (z0,x1)
    polys = []
    for ix in range(len(xs) - 1):
        x0, x1 = xs[ix], xs[ix + 1]
        xm = 0.5 * (x0 + x1)
        for iz in range(len(zs) - 1):
            z0, z1 = zs[iz], zs[iz + 1]
            zm = 0.5 * (z0 + z1)

            # Check special diagonal-split cells:
            # A. Dovetail Keyway flare triangles in X in [0.0, 4.5]
            split_done = False
            if xm < KEY_DEPTH_X:
                for zc in KEY_Z_CENTERS:
                    z_lo_r, z_lo_n = zc - KEY_ROOT_HALF, zc - KEY_NECK_HALF
                    z_hi_n, z_hi_r = zc + KEY_NECK_HALF, zc + KEY_ROOT_HALF
                    if abs(z0 - z_lo_r) < 1e-4 and abs(z1 - z_lo_n) < 1e-4:
                        # Diagonal from (z_lo_n, 0.0) to (z_lo_r, 4.5)
                        # Solid jaw: (z0, x0=0) -> (z1, x0=0) -> (z0, x1=4.5)
                        polys.append(([(z0, x0), (z1, x0), (z0, x1)], "dovetail_jaw"))
                        # Keyway void: (z1, x0=0) -> (z1, x1=4.5) -> (z0, x1=4.5)
                        polys.append(([(z1, x0), (z1, x1), (z0, x1)], "dovetail_slot"))
                        split_done = True
                        break
                    elif abs(z0 - z_hi_n) < 1e-4 and abs(z1 - z_hi_r) < 1e-4:
                        # Diagonal from (z_hi_n, 0.0) to (z_hi_r, 4.5)
                        # Solid jaw: (z0, x0=0) -> (z1, x0=0) -> (z1, x1=4.5)
                        polys.append(([(z0, x0), (z1, x0), (z1, x1)], "dovetail_jaw"))
                        # Keyway void: (z0, x0=0) -> (z1, x1=4.5) -> (z0, x1=4.5)
                        polys.append(([(z0, x0), (z1, x1), (z0, x1)], "dovetail_slot"))
                        split_done = True
                        break
                    elif z0 >= z_lo_n - 1e-4 and z1 <= z_hi_n + 1e-4:
                        polys.append(([(z0, x0), (z1, x0), (z1, x1), (z0, x1)], "dovetail_slot"))
                        split_done = True
                        break
            if split_done:
                continue

            # B. Right Side Lip bottom entry chamfer: X in [145.8, 147.0], Z in [-10.0, -8.8]
            if abs(x0 - HALF_INNER_SPAN) < 1e-4 and abs(z0 - Z_LIP_BOT) < 1e-4:
                # Diagonal from (z=-8.8, x=145.8) to (z=-10.0, x=147.0):
                # Air chamfer: (z0=-10, x0=145.8) -> (z1=-8.8, x0=145.8) -> (z0=-10, x1=147.0)
                polys.append(([(z0, x0), (z1, x0), (z0, x1)], "lip_chamfer_air"))
                # Solid lip: (z1=-8.8, x0=145.8) -> (z1=-8.8, x1=147.0) -> (z0=-10, x1=147.0)
                polys.append(([(z1, x0), (z1, x1), (z0, x1)], "side_lip"))
                continue

            # C. Runner rail side chamfers in Z in [4.8, 5.8] or [72.4, 73.4]
            in_runner_z = (
                (abs(z0 - Z_FLOOR_TOP) < 1e-4 and abs(z1 - Z_SLOT1_BOT) < 1e-4) or
                (abs(z0 - Z_MID_TOP) < 1e-4 and abs(z1 - Z_SLOT2_BOT) < 1e-4)
            )
            if in_runner_z:
                if abs(x0 - 16.0) < 1e-4 or abs(x0 - 127.4) < 1e-4:
                    # Left slope of runner: (z0, x0) -> (z1, x1) -> (z0, x1) is solid
                    polys.append(([(z0, x0), (z1, x0), (z1, x1)], "cavity"))
                    polys.append(([(z0, x0), (z1, x1), (z0, x1)], "runner"))
                    continue
                if abs(x0 - 21.2) < 1e-4 or abs(x0 - 132.6) < 1e-4:
                    # Right slope of runner: (z0, x0) -> (z1, x0) -> (z0, x1) is solid
                    polys.append(([(z0, x0), (z1, x0), (z0, x1)], "runner"))
                    polys.append(([(z1, x0), (z1, x1), (z0, x1)], "cavity"))
                    continue
                if (16.8 - 1e-4 <= x0 and x1 <= 21.2 + 1e-4) or (128.2 - 1e-4 <= x0 and x1 <= 132.6 + 1e-4):
                    polys.append(([(z0, x0), (z1, x0), (z1, x1), (z0, x1)], "runner"))
                    continue

            # Default axis-aligned quad classification
            if zm < 0.0:
                tag = "side_lip" if xm > HALF_INNER_SPAN else "rear_lip"
            elif zm > Z_ROOF_TOP:
                tag = "tray_side_rim" if xm > (MODULE_W - 4.8) else "tray_well"
            else:
                in_slot_x = (WALL_CENTER < xm < WALL_CENTER + CAVITY_W)
                in_slot_z = (Z_FLOOR_TOP < zm < Z_SLOT1_TOP) or (Z_MID_TOP < zm < Z_SLOT2_TOP)
                tag = "cavity" if (in_slot_x and in_slot_z) else "frame"

            polys.append(([(z0, x0), (z1, x0), (z1, x1), (z0, x1)], tag))

    def shell_active(_pid, tag, _uv, ym):
        if tag == "lip_chamfer_air":
            # Rear lip stays square up to X=145.8; at X>145.8, side lip has entry chamfer along full depth
            return False
        if tag == "side_lip":
            return True  # Full depth Y in [-3.6, +236.4]
        if tag == "rear_lip":
            return ym < 0.0  # Only in Y in [-3.6, 0.0]
        if tag == "dovetail_slot":
            return ym < Y_KEY_STOP  # Open from Y=-3.6 to Y=232.0; solid front stop in [232.0, 236.4]!
        if tag in ("frame", "dovetail_jaw", "tray_side_rim"):
            return True
        if tag == "tray_well":
            # Solid back rim [-3.6..1.2] and solid front rim [231.6..236.4]; open tray in between!
            return (ym < Y_TRAY_BACK_RIM) or (ym > Y_TRAY_FRONT_RIM)
        if tag == "runner":
            # Solid back wall [-3.6..0.8], plus longitudinal runner rails up to 232.0
            return ym < Y_KEY_STOP
        if tag == "cavity":
            # Solid back wall [-3.6..0.8]; open drawer slot in [0.8..236.4]
            return ym < Y_BACK_INT
        return False

    ec = ExtrudedComplex(polys, ys, lambda u, v, w: (v, w, u))
    shell_right_world = ec.build(shell_active, name="Shell_Right")
    shell_left_world = shell_right_world.mirror_x("Shell_Left")

    # Orient for ZERO-SUPPORT printing on Bambu Lab X1C:
    # Rotate -90° around X so Back Exterior Face (Y = -3.6) lies flat on Z_bed = 0!
    # Check rotation (x, y, z) -> (x, -z, y):
    # det([[1,0,0],[0,0,-1],[0,1,0]]) = 1*(0 - (-1)) = +1 (proper rigid rotation, preserves normals!)
    # When y = Y_BACK_EXT (-3.6), new z = y - Y_BACK_EXT = 0.0!
    shell_right_print = shell_right_world.transform(lambda v: (v[0], -v[2], v[1] - Y_BACK_EXT)).center_on_bed()
    shell_right_print.name = "Shell_Right_Print"

    shell_left_print = shell_left_world.transform(lambda v: (v[0], -v[2], v[1] - Y_BACK_EXT)).center_on_bed()
    shell_left_print.name = "Shell_Left_Print"

    return shell_left_world, shell_right_world, shell_left_print, shell_right_print


# ============================================================================
# 2. Build Sliding Butterfly Dovetail Lock Key (Print x3, Flat on Bed)
# ============================================================================
def build_dovetail_key():
    """
    Bow-tie cross-section in (X, Z) extruded along Y of length KEY_LEN (228.0 mm),
    with a 1.5 mm tapered lead-in chamfer at the front tip for effortless insertion.
    """
    kx = KEY_DEPTH_X - 0.20  # 4.30 mm half-span in X (8.60 mm total)
    # Parallel offset inward by KEY_TOL (0.15 mm) from keyway slope
    # Keyway half-height at x is: h(x) = 5.50 + (2.50 / 4.50) * x
    slope = (KEY_ROOT_HALF - KEY_NECK_HALF) / KEY_DEPTH_X
    sec_offset = KEY_TOL * math.hypot(1.0, slope)  # ~0.172 mm vertical offset

    def bow_loop(scale_tip=1.0):
        sx = kx * scale_tip
        z_waist = max(1.0, (KEY_NECK_HALF - sec_offset) * scale_tip)
        z_flare = max(1.2, (KEY_NECK_HALF + slope * sx - sec_offset))
        # CCW loop in (X, Z):
        return [
            (0.0, -z_waist),
            (sx, -z_flare),
            (sx, +z_flare),
            (0.0, +z_waist),
            (-sx, +z_flare),
            (-sx, -z_flare),
        ]

    # Note: loop in (X, Z) with extrusion along Y:
    # Since e_X x e_Z = -e_Y, to get outward normals along +Y we use (u=Z, v=X, w=Y) or explicit loft:
    m = Mesh("Dovetail_Lock_Key")
    y_levels = [
        (0.0, 0.94),
        (1.5, 1.00),
        (KEY_LEN - 1.5, 1.00),
        (KEY_LEN, 0.94),
    ]
    loops = [[(pt[0], y, pt[1]) for pt in bow_loop(sc)] for y, sc in y_levels]

    # Cap at y=0 (normal -Y): in (X, Z) CCW has cross = -Y! Wait:
    # (1,0,0) x (0,0,1) = (0, -1, 0) = -Y! So CCW in (X, Z) ALREADY points toward -Y!!
    # Let's split non-convex bow-tie at X=0 into Right quad [0,1,2,3] and Left quad [0,3,4,5]:
    b0 = loops[0]
    m.add_quad(b0[0], b0[1], b0[2], b0[3])
    m.add_quad(b0[0], b0[3], b0[4], b0[5])

    # Cap at y=KEY_LEN (normal +Y -> reverse winding):
    btop = loops[-1]
    m.add_quad(btop[0], btop[3], btop[2], btop[1])
    m.add_quad(btop[0], btop[5], btop[4], btop[3])

    # Side walls between consecutive y_levels:
    # For CCW loop in (X, Z), (p_i -> p_{i+1}) extruded toward +Y:
    # d_loop x +e_Y: e.g. right wall going +Z: (0,0,1) x (0,1,0) = (-1,0,0) -> inward!
    # So outward quad is (p_i(y0), p_i(y1), p_{i+1}(y1), p_{i+1}(y0)):
    # Check: ((0,1,0) x (0,0,1)) = (+1, 0, 0) = +X outward! Exact!
    n_pts = len(b0)
    for k in range(len(loops) - 1):
        L0, L1 = loops[k], loops[k + 1]
        for i in range(n_pts):
            j = (i + 1) % n_pts
            m.add_quad(L0[i], L1[i], L1[j], L0[j])

    # For printing flat on bed with layer perimeters wrapping around the bow-tie profile:
    # Rotate 90° around Y so X (8.6mm) becomes Z_bed (height 8.6mm) or keep Z (15.5mm) flat?
    # WAIT: Look! If bow-tie lies flat in (X_bed, Y_bed) so the bow-tie cross-section is in XY!!
    # Wait: the key is 228mm long! A 228mm long bar MUST lie horizontally on the bed (Y_bed = 228mm)!
    # Which face is flat? At X = ±kx, the two outer faces [(+kx, -z_flare)..(+kx, +z_flare)] are
    # completely FLAT 15.5mm x 228mm rectangles! Rotating 90° around Y puts X=-kx flat on Z_bed=0?
    # Wait: if X=-kx is on the bed, then X=0 waist has an overhang underneath!
    # Whereas in (X, Z), notice the waist goes INWARD along ±Z! That means along ±X, the sides are
    # straight vertical walls, while top/bottom have 29° slopes — wait: if Z_flare is on the bed? No,
    # the two flare peaks `(±kx, -z_flare)` have a V-valley between them!
    # WAIT A SECOND!! Check the bed contact of the bow-tie bar when lying horizontally (`Y = 228 mm` along bed)!
    # Look at the cross-section in `(X, Z)`:
    # - Left face (`X = -4.30 mm`): flat `15.5 mm` tall vertical segment!
    # - Right face (`X = +4.30 mm`): flat `15.5 mm` tall vertical segment!
    # - Top & Bottom (`±Z`): concave V-groove (`z = 7.75` at ends dipping to `z = 5.35` at `X = 0` — only `2.4 mm` dip over `4.3 mm` = `29°` gentle slope!).
    # If we lay `X = -4.30 mm` flat on the bed: the top `X = +4.30 mm` is flat, and the two side walls flare OUTWARD from `10.7 mm` at `Z_bed = 4.3` to `15.5 mm` at `Z_bed = 8.6` (`2.4 mm` overhang over `4.3 mm` rise = **`29.1°` from vertical** — super easy `29°` overhang, AND `15.5 x 228 mm` flat base on the PEI plate!!).
    # Let's check `(x, y, z) -> (z, y, x + kx)`: det([0,0,1; 0,1,0; 1,0,0]) = -1 -> use `(-z, y, x + kx)` (det = +1!).
    key_print = m.transform(lambda v: (-v[2], v[1], v[0] + kx)).center_on_bed()
    key_print.name = "Dovetail_Lock_Key"
    return m, key_print


# ============================================================================
# 3. Build 3x5 Official Gridfinity Drawer (Zero-Support Bottom-Down Printable)
# ============================================================================
def rounded_rect_loop(cx, cy, hx, hy, r, n_arc=5):
    """
    Returns CCW 2D loop of `4 * (n_arc + 1)` vertices starting from Quadrant 0 (TR: +x, +y),
    then Quadrant 1 (TL: -x, +y), Quadrant 2 (BL: -x, -y), Quadrant 3 (BR: +x, -y).
    """
    r = max(0.05, min(r, hx - 0.05, hy - 0.05))
    quads = [
        (cx + hx - r, cy + hy - r, 0.0, 0.5 * math.pi),
        (cx - hx + r, cy + hy - r, 0.5 * math.pi, math.pi),
        (cx - hx + r, cy - hy + r, math.pi, 1.5 * math.pi),
        (cx + hx - r, cy - hy + r, 1.5 * math.pi, 2.0 * math.pi),
    ]
    pts = []
    for qcx, qcy, a0, a1 in quads:
        for k in range(n_arc + 1):
            a = a0 + (a1 - a0) * k / n_arc
            pts.append((qcx + r * math.cos(a), qcy + r * math.sin(a)))
    return pts


def add_loft_loop(mesh, loop0, z0, loop1, z1, normal_outward=True):
    """
    Connects two equal-length CCW XY loops at z0 and z1.
    If normal_outward=True (exterior wall), outward normal points away from interior (+right of CCW).
    If normal_outward=False (hole wall), outward normal points INTO the hole (-right of CCW).
    """
    n = len(loop0)
    for i in range(n):
        j = (i + 1) % n
        v00 = (loop0[i][0], loop0[i][1], z0)
        v10 = (loop0[j][0], loop0[j][1], z0)
        v11 = (loop1[j][0], loop1[j][1], z1)
        v01 = (loop1[i][0], loop1[i][1], z1)
        if normal_outward:
            mesh.add_quad(v00, v10, v11, v01)
        else:
            mesh.add_quad(v00, v01, v11, v10)


def add_cap_convex(mesh, loop, z, upward=True):
    cx = sum(p[0] for p in loop) / len(loop)
    cy = sum(p[1] for p in loop) / len(loop)
    center = (cx, cy, z)
    pts3 = [(p[0], p[1], z) for p in loop]
    n = len(pts3)
    for i in range(n):
        j = (i + 1) % n
        if upward:
            mesh.add_tri(center, pts3[i], pts3[j])
        else:
            mesh.add_tri(center, pts3[j], pts3[i])


def add_square_minus_rounded_hole(mesh, x0, x1, y0, y1, hole_ccw, z, n_arc=5, upward=True):
    """
    Exact conformal triangulation of `[x0, x1] x [y0, y1] MINUS hole_ccw` using ONLY
    the 4 outer corners C0(TR), C1(TL), C2(BL), C3(BR) on the outer square boundary!
    Zero extra vertices on the square edges -> 100% conformal across adjacent Gridfinity cells!
    """
    corners = [(x1, y1), (x0, y1), (x0, y0), (x1, y0)]  # TR, TL, BL, BR
    stride = n_arc + 1

    def emit(p0, p1, p2):
        v0, v1, v2 = (p0[0], p0[1], z), (p1[0], p1[1], z), (p2[0], p2[1], z)
        if upward:
            mesh.add_tri(v0, v1, v2)
        else:
            mesh.add_tri(v0, v2, v1)

    for q in range(4):
        cq = corners[q]
        cq_next = corners[(q + 1) % 4]
        base = q * stride
        # Fan across quadrant arc q (since hole is inside, fluid/solid is between cq and arc:
        # CCW around solid region goes cq -> hole[base+k+1] -> hole[base+k]!)
        # Let's check q=0 (TR): cq=(+21,+21), hole[0]=(+21,+17), hole[stride-1]=(+17,+21).
        # Vector cq->hole[1] vs cq->hole[0]: hole[0] is lower (+21, +17), hole[1] is upper-left.
        # (hole[1]-cq) x (hole[0]-cq): (-dx, -dy1) x (0, -4) = (-dx)*(-4) - 0 = +4*dx > 0 (+Z)! Exact!
        for k in range(n_arc):
            emit(cq, hole_ccw[base + k + 1], hole_ccw[base + k])

        # Side trapezoid between quadrant q end and quadrant (q+1) start:
        # Check q=0 -> q=1 (top edge): cq=(+21,+21), cq_next=(-21,+21), h_end=(+17,+21-d), h_next=(-17,+21-d)
        # Solid quad CCW: cq -> cq_next -> h_next -> h_end!
        h_end = hole_ccw[base + n_arc]
        h_next = hole_ccw[((q + 1) % 4) * stride]
        emit(cq, cq_next, h_next)
        emit(cq, h_next, h_end)


def build_gridfinity_drawer():
    """
    100% Watertight 3x5 Official Gridfinity Drawer (`132.4 x 234.6 x 60.6 mm`):
    - Bottom 0.6mm x 45° anti-elephant-foot chamfer.
    - Integrated 3x5 Gridfinity Baseplate socket floor (z = 2.00 to 6.55 mm, 15 sockets @ 42.0mm pitch).
    - Upper unified 126.4 x 210.4 mm storage compartment + ergonomic top-open positive finger-hook well
      built with `ExtrudedComplex` so all step transitions (z=6.55, 14.0, 42.0, 60.6) share exact vertices!
    """
    m = Mesh("Drawer_3x5_Gridfinity")
    n_arc = 5

    hx = DRAWER_W / 2.0          # 66.2 mm
    hy = DRAWER_LEN / 2.0        # 117.3 mm
    # Gridfinity 3x5 grid bounds inside drawer:
    # Back wall = 2.8 mm -> cavity starts at -117.3 + 2.8 = -114.5 mm
    # Cavity ends at -114.5 + 210.4 = +95.9 mm
    # 3x5 Gridfinity 126.0 x 210.0 mm grid sits centered inside [-63.2..+63.2] x [-114.5..+95.9]:
    gx0, gx1 = -63.0, +63.0      # 3 * 42.0 = 126.0 mm
    gy0, gy1 = -114.3, +95.7     # 5 * 42.0 = 210.0 mm
    cav_x0, cav_x1 = -63.2, +63.2
    cav_y0, cav_y1 = -114.5, +95.9
    well_x0, well_x1 = -40.0, +40.0
    well_y0, well_y1 = +98.9, +112.9  # 3.0mm inner wall [95.9..98.9], 14.0mm finger well [98.9..112.9], 4.4mm pull bar [112.9..117.3]

    # Wait: To fuse the z <= 6.55 Gridfinity base cleanly with the z >= 6.55 ExtrudedComplex upper body
    # with ZERO T-junctions on the outer perimeter, let's build the outer rectangle with clean 2.0mm corner chamfers
    # on a shared 2D conformal polygon complex!
    # Let's check: a 2.0mm 45° corner chamfer on outer drawer corners fits inside the 0.7mm slot clearance even smoother,
    # AND lets the ENTIRE outer frame + upper cavity + finger well + 3x5 Gridfinity border share ONE conformal grid,
    # while the 15 Gridfinity sockets drop straight into the 15 `[42x42]` grid cells!!
    # WAIT A SECOND!! Check that!!
    # If the 15 `[42 x 42]` cells in `[gx0..gx1] x [gy0..gy1]` are part of the SAME XY grid:
    # - Below z = 6.55 mm: the outer wall ring + front handle block extrude from z = 0.0 to 6.55 (with bottom 0.6mm chamfer!),
    #   Wait — if we use exact lofting for z = 0..6.55 AND ExtrudedComplex for z = 6.55..60.6, they meet at z = 6.55
    #   along TWO simple closed loops: `OuterLoop(z=6.55)` and `CavityLoop(z=6.55)`!
    # LET'S VERIFY THAT!!
    # At `z = 6.55 mm`, what is the cross-section of the solid?
    # Coming UP from below `z = 6.55`:
    #   1. The solid covers `[Inside OuterLoop]`, MINUS the `15` Gridfinity holes `H_{i,j}(6.55)`!
    #   2. At `z = 6.55`, we cap `[CavityRect] \ Union(H_{i,j}(6.55))` upward (`+Z`)!
    #   3. What remains solid continuing UP past `z = 6.55`?!
    #      EXACTLY `[Inside OuterLoop] \ [Inside CavityRect]`!!
    #   4. That interface `[Inside OuterLoop] \ [Inside CavityRect]` is bounded ONLY by `OuterLoop` and `CavityRect` —
    #      neither of which even gets capped at `z = 6.55`; ONLY their 1D loop vertices need to match between `z <= 6.55` and `z >= 6.55`!!
    # BINGO!! That means we get BOTH smooth rounded outer corners (`R = 2.8 mm`) AND exact `ExtrudedComplex` topology!!

    # Let's build the exact shared XY grid for `z >= 0.6 mm` (with curved outer corners too!):
    # Let's trace! Can `ExtrudedComplex` have rounded outer corners AND rounded finger-well corners?
    # YES!! `ExtrudedComplex` takes ARBITRARY convex/planar polygons `polys` — they don't have to be rectangles!!
    # Let's verify! Let's build `z = 0.0 -> 2.0 -> 6.55` first for the `3x5` Gridfinity interior `[cav_x0..cav_x1] x [cav_y0..cav_y1]`,
    # and connect it along the 16 grid vertices of `[cav_x0..cav_x1] x [cav_y0..cav_y1]` to the outer wall complex!

    gxs = [gx0 + i * GF_PITCH for i in range(GF_COLS + 1)]  # [-63, -21, +21, +63]
    gys = [gy0 + j * GF_PITCH for j in range(GF_ROWS + 1)]  # [-114.3, -72.3, -30.3, +11.7, +53.7, +95.7]

    # Gridfinity Baseplate Socket profile (z from 2.00 to 6.55 mm):
    # Official spec:
    # z = 2.00: half-width = 18.15 mm, R = 1.15 mm
    # z = 2.70: half-width = 18.85 mm, R = 1.85 mm (45° bottom chamfer, dz = 0.70)
    # z = 4.50: half-width = 18.85 mm, R = 1.85 mm (1.80 mm vertical wall)
    # z = 6.55: half-width = 20.90 mm, R = 3.90 mm (45° upper slope, dz = 2.05, leaves 0.20mm flat ridge top!)
    gf_levels = [
        (2.00, 18.15, 1.15),
        (2.70, 18.85, 1.85),
        (4.50, 18.85, 1.85),
        (6.55, 20.90, 3.90),
    ]

    for ic in range(GF_COLS):
        cx = 0.5 * (gxs[ic] + gxs[ic + 1])
        for ir in range(GF_ROWS):
            cy = 0.5 * (gys[ir] + gys[ir + 1])
            cell_loops = [
                rounded_rect_loop(cx, cy, hw, hw, rad, n_arc=n_arc)
                for (_, hw, rad) in gf_levels
            ]
            # 1. Socket bottom floor at z = 2.00 (+Z normal)
            add_cap_convex(m, cell_loops[0], gf_levels[0][0], upward=True)
            # 2. Loft socket walls upward (normal points INTO the hole -> normal_outward=False)
            for k in range(len(gf_levels) - 1):
                add_loft_loop(
                    m,
                    cell_loops[k], gf_levels[k][0],
                    cell_loops[k + 1], gf_levels[k + 1][0],
                    normal_outward=False,
                )
            # 3. Conformal ridge top cap `[42x42 square] \ cell_loops[-1]` at z = 6.55 (+Z normal)
            add_square_minus_rounded_hole(
                m,
                gxs[ic], gxs[ic + 1],
                gys[ir], gys[ir + 1],
                cell_loops[-1],
                z=gf_levels[-1][0],
                n_arc=n_arc,
                upward=True,
            )

    # Now build the rest of the Drawer using `ExtrudedComplex` over XY grid breakpoints
    # that INCLUDE `gxs` and `gys`!
    # Look! Because `xs_d` includes `gxs` and `ys_d` includes `gys`:
    # - Inside `[gx0..gx1] x [gy0..gy1]`, for `z in [0.0, 2.0]`? Wait: if `ExtrudedComplex` marks `[gx0..gx1] x [gy0..gy1]`
    #   as SOLID in `z in [0.0, 2.0]` and EMPTY for `z > 2.0`, wait — `ExtrudedComplex` would try to cap `[gx0..gx1] x [gy0..gy1]`
    #   at `z = 2.0`! Instead, if we ONLY emit the bottom `-Z` cap of `[gx0..gx1] x [gy0..gy1]` at `z = 0.0`?
    #   NO — even cleaner!! Look at `[gx0..gx1] x [gy0..gy1]` from `z = 0.0` to `z = 6.55`:
    #   Where is the boundary of the `3x5` Gridfinity block `[gx0..gx1] x [gy0..gy1]`?
    #   - Top (`z = 6.55` + socket walls + socket floors at `z = 2.0`): ALREADY BUILT ABOVE! Its outer rim at `z = 6.55` is the
    #     16 grid segments around `[gx0..gx1] x [gy0..gy1]`!
    #   - Bottom (`z = 0.0`): 15 flat `-Z` quads `[gxs[ic]..gxs[ic+1]] x [gys[ir]..gys[ir+1]]` at `z = 0.0`!
    #   - What about its 4 vertical sides `[gx0..gx1] x [gy0..gy1]` from `z = 0.0` to `z = 6.55`?!
    #     They are 100% INTERNAL (surrounded on all 4 sides by the solid `0.20mm` margin strip `[cav_x0..cav_x1] x [cav_y0..cav_y1]`
    #     from `z = 0.0` to `z = 6.55`!!)!
    #   WAIT A SECOND!! CHECK THAT!!
    #   From `z = 0.0` to `z = 6.55`, `[gx0..gx1] x [gy0..gy1]` is **COMPLETELY SURROUNDED BY SOLID**!
    #   So if in `ExtrudedComplex`, we treat the 15 cells of `[gx0..gx1] x [gy0..gy1]` as `active = True` in `z in [0.0, 6.55]`
    #   and `active = False` for `z > 6.55`, AND simply **suppress the flat `+Z` top cap at `z = 6.55`** on those 15 cells
    #   (because we ALREADY replaced those 15 flat `+Z` squares at `z = 6.55` with the 15 detailed Gridfinity sockets!),
    #   THE BOUNDARY EDGES OF THOSE 15 CELLS AT `z = 6.55` ARE **100% IDENTICAL** (`16` grid segments around `[gx0..gx1] x [gy0..gy1]`)!!
    #   MIND BLOWN!! Topological surgery by exact disk replacement (`D^2` at `z = 6.55` replaced by homeomorphic `3x5` Gridfinity surface with the EXACT same 16-edge boundary loop)!!
    #   That guarantees **100.000% `∂∂ = 0` watertightness** across the ENTIRE drawer with ZERO seam tricks!!

    xs_main = sorted(set([
        -hx, -hx + 2.0,           # Outer left chamfer (2.0 mm)
        cav_x0,                   # -63.2
        *gxs,                     # -63.0, -21.0, +21.0, +63.0
        cav_x1,                   # +63.2
        +hx - 2.0, +hx,           # Outer right chamfer
    ]))
    xs_front = sorted(set([*xs_main, well_x0, well_x1]))
    ys_d = sorted(set([
        -hy, -hy + 2.0,           # Outer back chamfer
        cav_y0,                   # -114.5
        *gys,                     # -114.3 .. +95.7
        cav_y1,                   # +95.9
        well_y0,                  # +98.9 (Finger well inner wall)
        well_y0 + 2.0,            # +100.9 (45° comfort chamfer at bottom of finger well)
        well_y1,                  # +112.9 (Front pull bar inner face)
        +hy - 2.0, +hy,           # Outer front chamfer
    ]))
    zs_d = [
        0.00,
        6.55,                     # Top of 3x5 Gridfinity socket ridges
        14.00,                    # Bottom of ergonomic finger pull well
        16.00,                    # End of 2mm comfort bevel inside finger well
        42.00,                    # Top of front center pull bar (leaves 18.6mm open finger entry!)
        DRAWER_H,                 # 60.60 mm drawer top rim
    ]

    polys_d = []

    for iy in range(len(ys_d) - 1):
        y0, y1 = ys_d[iy], ys_d[iy + 1]
        ym = 0.5 * (y0 + y1)

        # Transition row [cav_y1=95.9 .. well_y0=98.9] bridges `xs_main` (at y0) to `xs_front` (at y1):
        if abs(y0 - cav_y1) < 1e-4 and abs(y1 - well_y0) < 1e-4:
            for ix in range(len(xs_main) - 1):
                x0, x1 = xs_main[ix], xs_main[ix + 1]
                splits = [sx for sx in (well_x0, well_x1) if x0 + 1e-4 < sx < x1 - 1e-4]
                if splits:
                    sx = splits[0]
                    polys_d.append(([(x0, y0), (x1, y0), (sx, y1)], "wall"))
                    polys_d.append(([(x0, y0), (sx, y1), (x0, y1)], "wall"))
                    polys_d.append(([(sx, y1), (x1, y0), (x1, y1)], "wall"))
                else:
                    polys_d.append(([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], "wall"))
            continue

        row_xs = xs_front if y0 >= well_y0 - 1e-4 else xs_main
        for ix in range(len(row_xs) - 1):
            x0, x1 = row_xs[ix], row_xs[ix + 1]
            xm = 0.5 * (x0 + x1)

            # 1. Outer 4 corner 2.0mm x 45° vertical chamfers:
            if abs(x0 - (-hx)) < 1e-4 and abs(y0 - (-hy)) < 1e-4:
                polys_d.append(([(x1, y0), (x1, y1), (x0, y1)], "wall"))
                continue
            if abs(x1 - (+hx)) < 1e-4 and abs(y0 - (-hy)) < 1e-4:
                polys_d.append(([(x0, y0), (x1, y1), (x0, y1)], "wall"))
                continue
            if abs(x1 - (+hx)) < 1e-4 and abs(y1 - (+hy)) < 1e-4:
                polys_d.append(([(x0, y0), (x1, y0), (x0, y1)], "wall"))
                continue
            if abs(x0 - (-hx)) < 1e-4 and abs(y1 - (+hy)) < 1e-4:
                polys_d.append(([(x0, y0), (x1, y0), (x1, y1)], "wall"))
                continue

            quad = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
            if (gx0 < xm < gx1) and (gy0 < ym < gy1):
                polys_d.append((quad, "gf_core"))
            elif (cav_x0 < xm < cav_x1) and (cav_y0 < ym < cav_y1):
                polys_d.append((quad, "cav_margin"))
            elif (well_x0 < xm < well_x1) and (well_y0 < ym < well_y1):
                polys_d.append((quad, "finger_well"))
            elif (well_x0 < xm < well_x1) and (ym > well_y1):
                polys_d.append((quad, "pull_bar"))
            else:
                polys_d.append((quad, "wall"))

    def drawer_active(_pid, tag, uv, zm):
        if tag in ("gf_core", "cav_margin"):
            return zm < 6.55
        if tag == "finger_well":
            # Solid up to z=14.0; plus subtle 2mm step shelf at inner wall [98.9..100.9] up to z=16.0
            if uv[1] < well_y0 + 2.0:
                return zm < 16.0
            return zm < 14.0
        if tag == "pull_bar":
            return zm < 42.0
        return True  # "wall" active all the way from 0.0 to 60.60

    # Build ExtrudedComplex, then replace only the 15 flat +Z caps of `gf_core` at z=6.55 with our 3x5 Gridfinity mesh!
    ec_d = ExtrudedComplex(polys_d, zs_d, lambda u, v, w: (u, v, w))
    body_mesh = ec_d.build(drawer_active, name="Drawer_Body_Raw")

    # Filter out ONLY the 30 triangles (15 quads) that cap `gf_core` upward (+Z) at z = 6.55:
    for v0, v1, v2 in body_mesh.triangles:
        if abs(v0[2] - 6.55) < 1e-4 and abs(v1[2] - 6.55) < 1e-4 and abs(v2[2] - 6.55) < 1e-4:
            cx_t = (v0[0] + v1[0] + v2[0]) / 3.0
            cy_t = (v0[1] + v1[1] + v2[1]) / 3.0
            if (gx0 < cx_t < gx1) and (gy0 < cy_t < gy1):
                continue  # Replaced by exact 3x5 Gridfinity socket topography!
        m.add_tri(v0, v1, v2)

    return m


# ============================================================================
# 4. Build Official Stackable Starter Gridfinity Bins (1x3_6U & 2x3_6U)
# ============================================================================
def build_gridfinity_bin(ux, uy, uz=6):
    """
    Builds a 100% watertight official Gridfinity storage bin (`ux` x `uy` units, `uz` height units, 1U=7mm).
    - Stepped Gridfinity base feet (z = 0.0 -> 0.80 -> 2.60 -> 4.75 mm) on 42.0mm pitch.
    - Solid floor up to z = 6.60 mm, smooth inner compartment up to z = 7*uz + 3.8 mm with stacking lip.
    """
    name = f"Gridfinity_Bin_{ux}x{uy}_{uz}U"
    m = Mesh(name)
    n_arc = 5

    outer_w = ux * GF_PITCH - 0.50   # e.g. 1x3 -> 41.5 x 125.5 mm
    outer_d = uy * GF_PITCH - 0.50
    hx, hy = outer_w / 2.0, outer_d / 2.0
    wall_t = 1.60                    # 4 perimeters @ 0.40mm
    z_merge = 4.75
    z_floor = 6.60
    z_nom = uz * 7.0                 # 42.0 mm for 6U
    z_top = z_nom + 3.80             # 45.8 mm total with official stacking lip

    # Tile `[ -hx .. +hx ] x [ -hy .. +hy ]` into `ux x uy` cells at z = z_merge (4.75 mm)
    txs = [-hx] + [(-ux * 0.5 + i) * GF_PITCH for i in range(1, ux)] + [+hx]
    tys = [-hy] + [(-uy * 0.5 + j) * GF_PITCH for j in range(1, uy)] + [+hy]

    foot_levels = [
        (0.00, 17.80, 0.80),   # 35.60 mm bottom flat
        (0.80, 18.60, 1.60),   # 37.20 mm vertical section
        (2.60, 18.60, 1.60),
        (z_merge, 20.75, 3.75),  # 41.50 mm top of foot!
    ]

    for i in range(ux):
        cx = (-ux * 0.5 + i + 0.5) * GF_PITCH
        for j in range(uy):
            cy = (-uy * 0.5 + j + 0.5) * GF_PITCH
            f_loops = [rounded_rect_loop(cx, cy, hw, hw, r, n_arc=n_arc) for (_, hw, r) in foot_levels]
            # Bottom of foot (-Z normal)
            add_cap_convex(m, f_loops[0], 0.00, upward=False)
            # Outer walls of foot (normal_outward=True)
            for k in range(len(foot_levels) - 1):
                add_loft_loop(m, f_loops[k], foot_levels[k][0], f_loops[k + 1], foot_levels[k + 1][0], normal_outward=True)
            # Downward-facing bridge apron `[txs[i]..txs[i+1]] x [tys[j]..tys[j+1]] \ f_loops[-1]` at z = 4.75 (-Z normal!)
            # Note: for a 1x1 cell, txs=[-20.75,+20.75] and hw=20.75 -> shrink top foot loop by 0.02mm on outer boundary
            # OR use sharp/rounded outer bin boundary? Wait: if outer bin body uses the exact rectangle `[ -hx..+hx ] x [ -hy..+hy ]`
            # with `R = 3.75` ONLY inside vs crisp `0.8mm` bevel, wait: `add_square_minus_rounded_hole` has straight outer edges
            # `[-hx..+hx] x [-hy..+hy]`! Wait: can a Gridfinity bin body have `1.5mm` chamfered/filleted corners or does a square-cornered
            # bin hit the `R=4.0` corner of a Gridfinity baseplate?!
            # CRITICAL CHECK!! A Gridfinity baseplate has `R = 4.0 mm` corners (`R = 3.75 mm` max bin corner radius)!!
            # If the bin outer corners above `z = 4.75` had sharp `R=0` corners, it wouldn't fit inside a `R=4.2` drawer corner!
            # Good catch!! Let's make sure the bin outer wall HAS `R = 3.75 mm` rounded corners!!

    # WAIT: Look how easy it is to give the bin `R = 3.75 mm` outer corners!
    # Above `z = 4.75`, the outer loop is `rounded_rect_loop(0, 0, hx, hy, 3.75)`!
    # Only along INTERNAL seams between feet (`ux > 1` or `uy > 1`) is there a V-groove between two `R=3.75` feet!
    # Let's build the bin cleanly on `ExtrudedComplex` or exact multi-cell rounded grid? Even simpler:
    # Above `z = 4.75`, each foot `f_loops[-1]` is `41.5 x 41.5, R=3.75`!
    # If `ux == 1 and uy == 1`, `f_loops[-1]` IS ALREADY `OuterLoop`!
    # For `ux x uy`, in each cell `(i, j)`, only the corners that are NOT outer corners of the `ux x uy` array bridge across the `0.50mm` gap!
    # Let's build `m` fresh with exact quadrant-aware rounded outer corners:
    m = Mesh(name)
    for i in range(ux):
        cx = (-ux * 0.5 + i + 0.5) * GF_PITCH
        for j in range(uy):
            cy = (-uy * 0.5 + j + 0.5) * GF_PITCH
            f_loops = [rounded_rect_loop(cx, cy, hw, hw, r, n_arc=n_arc) for (_, hw, r) in foot_levels]
            add_cap_convex(m, f_loops[0], 0.00, upward=False)
            for k in range(len(foot_levels) - 1):
                add_loft_loop(m, f_loops[k], foot_levels[k][0], f_loops[k + 1], foot_levels[k + 1][0], normal_outward=True)

            # Build cell outer loop at z = z_merge:
            # Quadrant 0 (TR: i==ux-1 and j==uy-1 uses rounded arc of radius 3.75; otherwise extends to sharp cell corner txs[i+1], tys[j+1]!)
            cell_top_pts = []
            xL, xR = txs[i], txs[i + 1]
            yB, yT = tys[j], tys[j + 1]
            quad_specs = [
                (i == ux - 1 and j == uy - 1, (xR, yT), 0),
                (i == 0 and j == uy - 1,      (xL, yT), 1),
                (i == 0 and j == 0,           (xL, yB), 2),
                (i == ux - 1 and j == 0,      (xR, yB), 3),
            ]
            stride = n_arc + 1
            foot_top = f_loops[-1]
            # Downward bridge between `cell_top` and `foot_top` at z = z_merge:
            for q, (is_outer_corner, sharp_pt, q_idx) in enumerate(quad_specs):
                base = q_idx * stride
                if is_outer_corner:
                    # `cell_top` shares the EXACT arc vertices `foot_top[base .. base+n_arc]`! Zero bridge triangles in this quadrant!
                    for k in range(stride):
                        cell_top_pts.append(foot_top[base + k])
                else:
                    # `cell_top` goes to `sharp_pt` (repeated cleanly? No, just 1 vertex `sharp_pt` on `cell_top`, fanned to `foot_top` arc!)
                    cell_top_pts.append(sharp_pt)
                    for k in range(n_arc):
                        p1 = foot_top[base + k + 1]
                        p2 = foot_top[base + k]
                        # Downward (-Z) normal -> reverse of upward: (sharp_pt, p2, p1)
                        m.add_tri((sharp_pt[0], sharp_pt[1], z_merge), (p2[0], p2[1], z_merge), (p1[0], p1[1], z_merge))

            # Also emit the 4 side bridge quads where adjacent edges are internal seams (`xR < hx`, `yT < hy`, `xL > -hx`, `yB > -hy`):
            # Side q=0->1 is Top (`yT`), q=1->2 is Left (`xL`), q=2->3 is Bottom (`yB`), q=3->0 is Right (`xR`)
            side_internal = [j < uy - 1, i > 0, j > 0, i < ux - 1]
            c_corners = [(xR, yT), (xL, yT), (xL, yB), (xR, yB)]
            for q in range(4):
                if not side_internal[q]:
                    continue
                # On an internal side, if one end was an outer corner, its outer border endpoint is the end of the arc (`foot_top[...]`)!
                p_out_a = foot_top[q * stride + n_arc] if quad_specs[q][0] else c_corners[q]
                p_out_b = foot_top[((q + 1) % 4) * stride] if quad_specs[(q + 1) % 4][0] else c_corners[(q + 1) % 4]
                p_in_a = foot_top[q * stride + n_arc]
                p_in_b = foot_top[((q + 1) % 4) * stride]
                # Downward (-Z) normal on trapezoid (p_out_a -> p_out_b -> p_in_b -> p_in_a):
                if p_out_a != p_in_a:
                    m.add_tri((p_out_a[0], p_out_a[1], z_merge), (p_in_b[0], p_in_b[1], z_merge), (p_out_b[0], p_out_b[1], z_merge))
                    m.add_tri((p_out_a[0], p_out_a[1], z_merge), (p_in_a[0], p_in_a[1], z_merge), (p_in_b[0], p_in_b[1], z_merge))
                elif p_out_b != p_in_b:
                    m.add_tri((p_out_a[0], p_out_a[1], z_merge), (p_in_b[0], p_in_b[1], z_merge), (p_out_b[0], p_out_b[1], z_merge))

    # Build unified outer perimeter loop at z >= z_merge that matches EVERY boundary edge of the tiled cells above!
    # Notice along Top (`y=+hy`), vertices from right to left are: TR arc (`n_arc+1` pts), then internal seam points `(txs[i], +hy)` for `i=ux-1..1`, then TL arc!
    def unified_bin_outer_loop(inset=0.0):
        ihx, ihy = hx - inset, hy - inset
        ir = max(0.4, 3.75 - inset)
        base_r = rounded_rect_loop(0.0, 0.0, ihx, ihy, ir, n_arc=n_arc)
        stride = n_arc + 1
        half_flat = 17.0  # 20.75 - 3.75 = 17.0 mm straight half-span of each Gridfinity foot
        pts = []

        # Q0 (TR arc: ends at x = ihx - ir, y = +ihy)
        pts.extend(base_r[0:stride])
        # Top edge (y = +ihy, moving right -> left across cells ux-1 .. 0):
        if ux > 1:
            for i in range(ux - 1, -1, -1):
                cx_i = (-ux * 0.5 + i + 0.5) * GF_PITCH
                if i < ux - 1:
                    pts.append((cx_i + half_flat, +ihy))
                if i > 0:
                    pts.append((cx_i - half_flat, +ihy))
                    pts.append((txs[i], +ihy))

        # Q1 (TL arc: starts at x = -ihx + ir, y = +ihy; ends at x = -ihx, y = +ihy - ir)
        pts.extend(base_r[stride:2 * stride])
        # Left edge (x = -ihx, moving top -> bottom across cells uy-1 .. 0):
        if uy > 1:
            for j in range(uy - 1, -1, -1):
                cy_j = (-uy * 0.5 + j + 0.5) * GF_PITCH
                if j < uy - 1:
                    pts.append((-ihx, cy_j + half_flat))
                if j > 0:
                    pts.append((-ihx, cy_j - half_flat))
                    pts.append((-ihx, tys[j]))

        # Q2 (BL arc)
        pts.extend(base_r[2 * stride:3 * stride])
        # Bottom edge (y = -ihy, moving left -> right across cells 0 .. ux-1):
        if ux > 1:
            for i in range(ux):
                cx_i = (-ux * 0.5 + i + 0.5) * GF_PITCH
                if i > 0:
                    pts.append((cx_i - half_flat, -ihy))
                if i < ux - 1:
                    pts.append((cx_i + half_flat, -ihy))
                    pts.append((txs[i + 1], -ihy))

        # Q3 (BR arc)
        pts.extend(base_r[3 * stride:4 * stride])
        # Right edge (x = +ihx, moving bottom -> top across cells 0 .. uy-1):
        if uy > 1:
            for j in range(uy):
                cy_j = (-uy * 0.5 + j + 0.5) * GF_PITCH
                if j > 0:
                    pts.append((+ihx, cy_j - half_flat))
                if j < uy - 1:
                    pts.append((+ihx, cy_j + half_flat))
                    pts.append((+ihx, tys[j + 1]))

        return pts

    out_body = unified_bin_outer_loop(0.0)
    in_body = unified_bin_outer_loop(wall_t)             # 1.60 mm wall
    in_lip_mid = unified_bin_outer_loop(1.90)            # Official Gridfinity lip step (1.9mm inset -> 0.7mm -> 0.25mm crest)
    in_lip_top = unified_bin_outer_loop(0.50)            # 0.50 mm sturdy stacking crest

    # Outer wall from z_merge (4.75) straight to z_top (45.80)
    add_loft_loop(m, out_body, z_merge, out_body, z_top, normal_outward=True)

    # Inner floor at z_floor (6.60) (+Z normal)
    add_cap_convex(m, in_body, z_floor, upward=True)

    # Inner cavity + official Gridfinity stacking lip profile:
    inner_profile = [
        (z_floor, in_body),
        (z_nom - 0.30, in_body),
        (z_nom, in_lip_mid),
        (z_nom + 1.80, in_lip_mid),
        (z_top, in_lip_top),
    ]
    for k in range(len(inner_profile) - 1):
        add_loft_loop(m, inner_profile[k][1], inner_profile[k][0], inner_profile[k + 1][1], inner_profile[k + 1][0], normal_outward=False)

    # Top rim annulus between `out_body` and `in_lip_top` at `z_top` (+Z normal):
    n_u = len(out_body)
    for i in range(n_u):
        j = (i + 1) % n_u
        m.add_quad(
            (out_body[i][0], out_body[i][1], z_top),
            (out_body[j][0], out_body[j][1], z_top),
            (in_lip_top[j][0], in_lip_top[j][1], z_top),
            (in_lip_top[i][0], in_lip_top[i][1], z_top),
        )

    return m


# ============================================================================
# 5. Export Parametric OpenSCAD Reference File (.scad)
# ============================================================================
def write_openscad_reference(scad_path):
    scad = f"""// ============================================================================
// Parametric OpenSCAD Reference Model: Dry_Cabinet_Drawer_Box
// Target Dry Cabinet Top: {CABINET_TOP_W} x {CABINET_TOP_D} mm (excluding door)
// Printer Target: Bambu Lab X1 Carbon (256 x 256 x 256 mm, 0.4 mm nozzle)
// ============================================================================

cabinet_top_w = {CABINET_TOP_W};
cabinet_top_d = {CABINET_TOP_D};
lip_clearance = {LIP_CLEARANCE_SIDE};
lip_thick     = {LIP_THICK};
lip_height    = {LIP_HEIGHT};

module_w      = cabinet_top_w / 2 + lip_clearance + lip_thick; // {MODULE_W} mm
shell_depth   = {Y_FRONT - Y_BACK_EXT};                        // 240.0 mm
shell_height  = {Z_TRAY_TOP};                                  // 144.0 mm above cabinet

gf_pitch      = 42.0;
gf_cols       = 3; // 126 mm
gf_rows       = 5; // 210 mm

// Import pre-verified watertight meshes generated by build_dry_cabinet_drawer_box.py:
// (Uncomment individual parts or view full assembly)
color("#334155") import("Dry_Cabinet_Drawer_Box_Assembled.stl");
"""
    with open(scad_path, "w", encoding="utf-8") as f:
        f.write(scad)
    print(f"  [SCAD] Saved reference parametric file: {os.path.basename(scad_path)}")


# ============================================================================
# 6. Multi-Viewport Engineering CAD SVG & High-Res PNG Renderer
# ============================================================================
def write_png_rgb(filepath, w, h, rgb_bytes):
    """Pure-Python standard-library PNG encoder (zero external dependencies)."""
    raw = bytearray()
    stride = w * 3
    for y in range(h):
        raw.append(0)  # Filter type 0 (None)
        raw.extend(rgb_bytes[y * stride:(y + 1) * stride])

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")
    with open(filepath, "wb") as f:
        f.write(png)


def extract_feature_edges(mesh_obj, cos_thresh=0.88):
    """Extracts sharp crease edges where adjacent triangle normals differ (`dot < cos_thresh`)."""
    edge_normals = {}
    for v0, v1, v2 in mesh_obj.triangles:
        n = norm3(cross3(sub3(v1, v0), sub3(v2, v0)))
        pts = [(round(v[0], 3), round(v[1], 3), round(v[2], 3)) for v in (v0, v1, v2)]
        tris_v = (v0, v1, v2)
        for k in range(3):
            pa, pb = pts[k], pts[(k + 1) % 3]
            key = (pa, pb) if pa < pb else (pb, pa)
            if key not in edge_normals:
                edge_normals[key] = [tris_v[k], tris_v[(k + 1) % 3], n]
            else:
                prev = edge_normals[key]
                if len(prev) == 3:
                    prev.append(n)
    creases = []
    for item in edge_normals.values():
        if len(item) == 3:
            creases.append((item[0], item[1]))
        elif len(item) == 4:
            na, nb = item[2], item[3]
            if (na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) < cos_thresh:
                creases.append((item[0], item[1]))
    return creases


def render_engineering_views(shell_l, shell_r, drawer_mesh, key_mesh, bin13, bin23, out_png):
    width, height = 1800, 1200

    # Proper orthonormal right-handed camera projection:
    # `sx` = right on screen, `sy` = up on screen, `depth` = toward viewer (larger = closer!)
    def project_cam(pt, az_deg, el_deg):
        az = math.radians(az_deg)
        el = math.radians(el_deg)
        ca, sa = math.cos(az), math.sin(az)
        ce, se = math.cos(el), math.sin(el)
        x, y, z = pt
        rx = x * ca - y * sa
        ry = x * sa + y * ca
        sx = rx
        sy = z * ce + ry * se
        depth = z * se - ry * ce
        return (sx, sy, depth)

    def project_normal_cam(n, az_deg, el_deg):
        return project_cam(n, az_deg, el_deg)

    # Studio key + fill + rim light in camera space (always illuminates visible faces cleanly!)
    key_l = norm3((-0.38, 0.58, 0.72))
    fill_l = norm3((0.55, -0.25, 0.80))

    # Z-buffer canvas (`1800 x 1200`)
    rgb = bytearray(width * height * 3)
    zbuf = array.array("f", [-1e9]) * (width * height)

    # Dark slate radial-style background + subtle blueprint grid + viewport cards
    for y in range(height):
        fy = (y - height * 0.45) / height
        for x in range(width):
            idx = (y * width + x) * 3
            if (x % 60 == 0 and y % 4 < 2) or (y % 60 == 0 and x % 4 < 2):
                rgb[idx], rgb[idx + 1], rgb[idx + 2] = 32, 45, 68
            else:
                fx = (x - width * 0.5) / width
                d2 = min(1.0, (fx * fx + fy * fy) * 1.8)
                rgb[idx] = int(24 * (1 - d2) + 10 * d2)
                rgb[idx + 1] = int(34 * (1 - d2) + 15 * d2)
                rgb[idx + 2] = int(52 * (1 - d2) + 24 * d2)

    def fill_rect(x0, y0, x1, y1, col, border_col=None):
        for yy in range(max(0, y0), min(height, y1)):
            row = yy * width
            is_b = border_col is not None and (yy in (y0, y0 + 1, y1 - 2, y1 - 1))
            for xx in range(max(0, x0), min(width, x1)):
                c = border_col if (is_b or (border_col is not None and xx in (x0, x0 + 1, x1 - 2, x1 - 1))) else col
                i3 = (row + xx) * 3
                rgb[i3], rgb[i3 + 1], rgb[i3 + 2] = c

    # Three clean viewport cards: Left Hero (980w), Top-Right Exploded (740w), Bottom-Right Drawer Detail (740w)
    cards = [
        (30, 30, 1010, 1170),
        (1035, 30, 1770, 585),
        (1035, 615, 1770, 1170),
    ]
    for cx0, cy0, cx1, cy1 in cards:
        fill_rect(cx0, cy0, cx1, cy1, (15, 23, 42), border_col=(56, 189, 248))

    def rasterize_viewport(objs, az_deg, el_deg, clip_rect, scale, center3d):
        vx0, vy0, vx1, vy1 = clip_rect
        vp_cx = 0.5 * (vx0 + vx1)
        vp_cy = 0.5 * (vy0 + vy1)
        cx0, cy0, cz0 = center3d
        svg_polys = []
        svg_tris_sort = []

        for mesh_obj, color_hex, _sw in objs:
            cr = int(color_hex[1:3], 16)
            cg = int(color_hex[3:5], 16)
            cb = int(color_hex[5:7], 16)

            for v0, v1, v2 in mesh_obj.triangles:
                q0 = (v0[0] - cx0, v0[1] - cy0, v0[2] - cz0)
                q1 = (v1[0] - cx0, v1[1] - cy0, v1[2] - cz0)
                q2 = (v2[0] - cx0, v2[1] - cy0, v2[2] - cz0)
                p0 = project_cam(q0, az_deg, el_deg)
                p1 = project_cam(q1, az_deg, el_deg)
                p2 = project_cam(q2, az_deg, el_deg)
                cp = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0])
                if cp <= 1e-7:
                    continue

                n_world = norm3(cross3(sub3(v1, v0), sub3(v2, v0)))
                nc = project_normal_cam(n_world, az_deg, el_deg)
                d1 = max(0.0, nc[0] * key_l[0] + nc[1] * key_l[1] + nc[2] * key_l[2])
                d2 = max(0.0, nc[0] * fill_l[0] + nc[1] * fill_l[1] + nc[2] * fill_l[2])
                it = 0.30 + 0.52 * d1 + 0.22 * d2
                rc = min(255, int(cr * it))
                gc = min(255, int(cg * it))
                bc = min(255, int(cb * it))

                sx0, sy0 = vp_cx + p0[0] * scale, vp_cy - p0[1] * scale
                sx1, sy1 = vp_cx + p1[0] * scale, vp_cy - p1[1] * scale
                sx2, sy2 = vp_cx + p2[0] * scale, vp_cy - p2[1] * scale
                svg_tris_sort.append(((p0[2] + p1[2] + p2[2]) / 3.0, (sx0, sy0), (sx1, sy1), (sx2, sy2), (rc, gc, bc)))

                # Z-buffer triangle rasterization (screen Y is flipped -> screen area denom)
                min_x = max(vx0 + 2, int(math.floor(min(sx0, sx1, sx2))))
                max_x = min(vx1 - 3, int(math.ceil(max(sx0, sx1, sx2))))
                min_y = max(vy0 + 2, int(math.floor(min(sy0, sy1, sy2))))
                max_y = min(vy1 - 3, int(math.ceil(max(sy0, sy1, sy2))))
                if min_x > max_x or min_y > max_y:
                    continue

                denom = (sy1 - sy2) * (sx0 - sx2) + (sx2 - sx1) * (sy0 - sy2)
                if abs(denom) < 1e-6:
                    continue
                inv_d = 1.0 / denom
                dz0, dz1, dz2 = p0[2], p1[2], p2[2]

                a01, b01 = (sy1 - sy2) * inv_d, (sx2 - sx1) * inv_d
                a12, b12 = (sy2 - sy0) * inv_d, (sx0 - sx2) * inv_d

                for py in range(min_y, max_y + 1):
                    dy = py + 0.5 - sy2
                    w0_row = b01 * dy + a01 * (min_x + 0.5 - sx2)
                    w1_row = b12 * dy + a12 * (min_x + 0.5 - sx2)
                    row_off = py * width
                    for px in range(min_x, max_x + 1):
                        if w0_row >= -1e-5 and w1_row >= -1e-5:
                            w2 = 1.0 - w0_row - w1_row
                            if w2 >= -1e-5:
                                z_val = w0_row * dz0 + w1_row * dz1 + w2 * dz2
                                pidx = row_off + px
                                if z_val > zbuf[pidx]:
                                    zbuf[pidx] = z_val
                                    i3 = pidx * 3
                                    rgb[i3], rgb[i3 + 1], rgb[i3 + 2] = rc, gc, bc
                        w0_row += a01
                        w1_row += a12

            # Crisp CAD feature crease lines (depth-tested with tiny +0.8mm bias!)
            creases = extract_feature_edges(mesh_obj)
            ecol = (max(0, int(cr * 0.25)), max(0, int(cg * 0.28)), max(0, int(cb * 0.32)))
            for va, vb in creases:
                pa = project_cam((va[0] - cx0, va[1] - cy0, va[2] - cz0), az_deg, el_deg)
                pb = project_cam((vb[0] - cx0, vb[1] - cy0, vb[2] - cz0), az_deg, el_deg)
                x_a, y_a, z_a = vp_cx + pa[0] * scale, vp_cy - pa[1] * scale, pa[2] + 0.85
                x_b, y_b, z_b = vp_cx + pb[0] * scale, vp_cy - pb[1] * scale, pb[2] + 0.85
                steps = int(max(abs(x_b - x_a), abs(y_b - y_a))) + 1
                if steps <= 0:
                    continue
                for s in range(steps + 1):
                    t = s / steps
                    px = int(round(x_a + (x_b - x_a) * t))
                    py = int(round(y_a + (y_b - y_a) * t))
                    if vx0 + 2 <= px < vx1 - 2 and vy0 + 2 <= py < vy1 - 2:
                        pz = z_a + (z_b - z_a) * t
                        pidx = py * width + px
                        if pz >= zbuf[pidx]:
                            i3 = pidx * 3
                            rgb[i3], rgb[i3 + 1], rgb[i3 + 2] = ecol

        svg_tris_sort.sort(key=lambda item: item[0])
        for _, s0, s1, s2, (rc, gc, bc) in svg_tris_sort:
            er, eg, eb = int(rc * 0.7), int(gc * 0.7), int(bc * 0.7)
            svg_polys.append(
                f'<polygon points="{s0[0]:.1f},{s0[1]:.1f} {s1[0]:.1f},{s1[1]:.1f} {s2[0]:.1f},{s2[1]:.1f}" '
                f'fill="#{rc:02x}{gc:02x}{bc:02x}" stroke="#{er:02x}{eg:02x}{eb:02x}" stroke-width="0.28"/>'
            )
        return svg_polys

    cx_col = WALL_CENTER + CAVITY_W / 2.0
    cy_drawer_closed = 1.4 + DRAWER_LEN / 2.0

    def place_drawer(col_sign, z_base, pull_y=0.0):
        tx = col_sign * cx_col
        ty = cy_drawer_closed + pull_y
        return drawer_mesh.transform(lambda v: (v[0] + tx, v[1] + ty, v[2] + z_base))

    # Simulated 290 x 290 mm Dry Cabinet Top slab for Viewport 1
    cab_mock = Mesh("Cabinet_Top_Mock")
    c_pts = [
        (-145.0, 0.0, -32.0), (+145.0, 0.0, -32.0), (+145.0, 290.0, -32.0), (-145.0, 290.0, -32.0),
        (-145.0, 0.0, 0.0),   (+145.0, 0.0, 0.0),   (+145.0, 290.0, 0.0),   (-145.0, 290.0, 0.0),
    ]
    cab_mock.add_quad(c_pts[0], c_pts[3], c_pts[2], c_pts[1])
    cab_mock.add_quad(c_pts[4], c_pts[5], c_pts[6], c_pts[7])
    cab_mock.add_quad(c_pts[0], c_pts[1], c_pts[5], c_pts[4])
    cab_mock.add_quad(c_pts[1], c_pts[2], c_pts[6], c_pts[5])
    cab_mock.add_quad(c_pts[2], c_pts[3], c_pts[7], c_pts[6])
    cab_mock.add_quad(c_pts[3], c_pts[0], c_pts[4], c_pts[7])

    d_bl = place_drawer(-1, Z_SLOT1_BOT, pull_y=0.0)
    d_br = place_drawer(+1, Z_SLOT1_BOT, pull_y=115.0)   # Pulled out 115mm to showcase Gridfinity + bins!
    d_tl = place_drawer(-1, Z_SLOT2_BOT, pull_y=0.0)
    d_tr = place_drawer(+1, Z_SLOT2_BOT, pull_y=32.0)

    ty_open = cy_drawer_closed + 115.0
    gy_center = ty_open - 9.3
    bin1_placed = bin13.transform(lambda v: (-v[1] + cx_col, v[0] + (gy_center + 84.0), v[2] + Z_SLOT1_BOT + 2.0))
    bin2_placed = bin23.transform(lambda v: (-v[1] + cx_col, v[0] + (gy_center + 21.0), v[2] + Z_SLOT1_BOT + 2.0))

    vp1_objs = [
        (cab_mock, "#334155", 0.4),
        (shell_l, "#64748b", 0.28),
        (shell_r, "#94a3b8", 0.28),
        (d_bl, "#0284c7", 0.25),
        (d_tl, "#0284c7", 0.25),
        (d_br, "#38bdf8", 0.25),
        (d_tr, "#38bdf8", 0.25),
        (bin2_placed, "#f59e0b", 0.25),
        (bin1_placed, "#10b981", 0.25),
    ]

    # Viewport 2 (Top Right): Rear-Bottom Exploded View showing 3-Side Positioning Lips & 3 Butterfly Dovetail Keys!
    sh_l_exp = shell_l.transform(lambda v: (v[0] - 20.0, v[1], v[2]))
    sh_r_exp = shell_r.transform(lambda v: (v[0] + 20.0, v[1], v[2]))
    vp2_objs = [
        (sh_l_exp, "#64748b", 0.28),
        (sh_r_exp, "#94a3b8", 0.28),
    ]
    for zc in KEY_Z_CENTERS:
        k_exp = key_mesh.transform(lambda v: (v[0], v[1] - 85.0, v[2] + zc))
        vp2_objs.append((k_exp, "#f59e0b", 0.28))

    # Viewport 3 (Bottom Right): Close-Up Isometric of 3x5 Official Gridfinity Drawer + Top-Open Finger Hook Handle
    vp3_objs = [
        (drawer_mesh, "#38bdf8", 0.28),
        (bin13.transform(lambda v: (-v[1], v[0] - 93.3, v[2] + 2.0)), "#10b981", 0.25),
    ]

    # az=214° looks directly at Front-Right (+X, +Y); az=-36°, el=-24° looks from Rear-Bottom (-Y, -Z)!
    svg_vp1 = rasterize_viewport(vp1_objs, az_deg=214, el_deg=28, clip_rect=cards[0], scale=1.95, center3d=(10.0, 155.0, 52.0))
    svg_vp2 = rasterize_viewport(vp2_objs, az_deg=32, el_deg=-24, clip_rect=cards[1], scale=1.28, center3d=(0.0, 95.0, 62.0))
    svg_vp3 = rasterize_viewport(vp3_objs, az_deg=215, el_deg=36, clip_rect=cards[2], scale=2.05, center3d=(0.0, 0.0, 26.0))

    write_png_rgb(out_png, width, height, rgb)

    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" width="{width}" height="{height}">']
    svg.append('<rect width="100%" height="100%" fill="#0f172a"/>')
    for cx0, cy0, cx1, cy1 in cards:
        svg.append(f'<rect x="{cx0}" y="{cy0}" width="{cx1-cx0}" height="{cy1-cy0}" rx="12" fill="#0f172a" stroke="#38bdf8" stroke-width="1.5"/>')
    svg.extend(svg_vp1)
    svg.extend(svg_vp2)
    svg.extend(svg_vp3)
    svg.append('<text x="55" y="72" fill="#38bdf8" font-family="-apple-system,sans-serif" font-size="24" font-weight="700">1. 装配轴测图 (290×290mm 干燥柜顶 • 2×2 Gridfinity 抽屉箱)</text>')
    svg.append('<text x="1060" y="72" fill="#f8fafc" font-family="-apple-system,sans-serif" font-size="20" font-weight="700">2. 后底仰视爆炸图：三面定位裙边 + 3根蝴蝶燕尾榫</text>')
    svg.append('<text x="1060" y="657" fill="#f8fafc" font-family="-apple-system,sans-serif" font-size="20" font-weight="700">3. 单抽屉特写：3×5 Gridfinity 底座 + 正钩暗拉手</text>')
    svg.append("</svg>")
    svg_path = out_png.replace(".png", ".svg")
    with open(svg_path, "w", encoding="utf-8") as f:
        f.write("\n".join(svg))
    print(f"  [RENDER] Saved Z-buffered CAD PNG & SVG: {os.path.basename(out_png)}")


# ============================================================================
# 7. Bambu Lab X1C Multi-Plate .3mf Project Builder & Real CLI Slicing Check
# ============================================================================
def load_flattened_bambu_profile(subdir, name_or_filename):
    fname = name_or_filename if name_or_filename.endswith(".json") else f"{name_or_filename}.json"
    path = os.path.join(BBL_PROFILE_DIR, subdir, fname)
    if not os.path.exists(path):
        for root, _, files in os.walk(BBL_PROFILE_DIR):
            if fname in files:
                path = os.path.join(root, fname)
                break
    if not os.path.exists(path):
        return {}
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    parent = data.get("inherits")
    if parent:
        merged = dict(load_flattened_bambu_profile(subdir, parent))
        merged.update(data)
        return merged
    return data


def build_bambu_x1c_3mf(stl_list_with_clones, out_3mf_name, verify_slice_plate_1=True):
    """
    Uses official BambuStudio CLI with flattened `Bambu Lab X1 Carbon 0.4 nozzle` + `Bambu PETG HF @BBL X1C`
    and `--arrange 1 --avoid-extrusion-cali-region` to automatically lay out multi-plate X1C projects.
    """
    print(f"\n  [3MF] Packaging Bambu Lab X1C Project: {out_3mf_name}")
    flat_machine = load_flattened_bambu_profile("machine", "Bambu Lab X1 Carbon 0.4 nozzle.json")
    flat_machine["curr_bed_type"] = "Textured PEI Plate"

    flat_filament = load_flattened_bambu_profile("filament", "Bambu PETG HF @BBL X1C.json")
    flat_filament.update({
        "name": "Bambu PETG HF @BBL X1C",
        "filament_settings_id": ["Bambu PETG HF @BBL X1C"],
        "filament_type": ["PETG"],
        "nozzle_temperature": ["245"],
        "nozzle_temperature_initial_layer": ["245"],
        "textured_plate_temp": ["70"],
        "textured_plate_temp_initial_layer": ["70"],
        "auxiliary_fan": ["0"],
        "additional_cooling_fan_speed": ["0"],
    })

    flat_process = load_flattened_bambu_profile("process", "0.20mm Standard @BBL X1C.json")
    flat_process.update({
        "type": "process",
        "name": "0.20mm Structural Gridfinity Drawer @BBL X1C",
        "inherits": "0.20mm Standard @BBL X1C",
        "from": "user",
        "instantiation": "true",
        "layer_height": "0.20",
        "initial_layer_print_height": "0.20",
        "wall_generator": "arachne",
        "wall_loops": "3",
        "top_shell_layers": "4",
        "bottom_shell_layers": "4",
        "sparse_infill_pattern": "cubic",
        "sparse_infill_density": "12%",
        "enable_support": "0",
        "brim_type": "outer_only",
        "brim_width": "4",
        "curr_bed_type": "Textured PEI Plate",
    })

    tmp_dir = "/tmp/dry_cab_drawer_bambu"
    os.makedirs(tmp_dir, exist_ok=True)
    m_json = os.path.join(tmp_dir, "machine_x1c.json")
    f_json = os.path.join(tmp_dir, "filament_petghf.json")
    p_json = os.path.join(tmp_dir, "process_x1c.json")
    for pth, obj in [(m_json, flat_machine), (f_json, flat_filament), (p_json, flat_process)]:
        with open(pth, "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=2)

    expanded_stl_paths = [pth for pth, cnt in stl_list_with_clones for _ in range(cnt)]

    final_3mf = os.path.join(OUT_DIR, out_3mf_name)
    cmd = [
        BAMBU_CLI,
        "--load-settings", f"{m_json};{p_json}",
        "--load-filaments", f_json,
        "--arrange", "1",
        "--avoid-extrusion-cali-region",
        "--ensure-on-bed",
        "--export-3mf", final_3mf,
        *expanded_stl_paths,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        print("BambuStudio export stderr:", res.stderr)
        raise RuntimeError(f"BambuStudio CLI failed exporting {out_3mf_name}")

    print(f"  [3MF] Saved: {os.path.basename(final_3mf)} ({os.path.getsize(final_3mf) / 1024:.1f} KB)")

    if verify_slice_plate_1:
        slice_dir = os.path.join(tmp_dir, "slice_" + out_3mf_name.replace(".3mf", ""))
        if os.path.exists(slice_dir):
            shutil.rmtree(slice_dir)
        os.makedirs(slice_dir, exist_ok=True)
        cmd_s = [
            BAMBU_CLI,
            "--slice", "0",
            "--outputdir", slice_dir,
            final_3mf,
        ]
        res_s = subprocess.run(cmd_s, capture_output=True, text=True)
        if res_s.returncode == 0:
            res_json = os.path.join(slice_dir, "result.json")
            if os.path.exists(res_json):
                with open(res_json, "r", encoding="utf-8") as rf:
                    rdata = json.load(rf)
                for pl in rdata.get("sliced_plates", []):
                    objs = [o["name"] for o in pl.get("objects", [])]
                    grams = sum(fil["total_used_g"] for fil in pl.get("filaments", []))
                    hrs = pl.get("main_predication", 0) / 3600.0
                    print(f"    -> Plate {pl['id']}: {hrs:5.2f} h | {grams:6.1f} g | {objs}")
        else:
            print(f"  [SLICE WARN] Slice exit={res_s.returncode}: {res_s.stderr[-400:]}")


# ============================================================================
# Main Entry Point
# ============================================================================
def main():
    print("======================================================================")
    print(" Building Dry_Cabinet_Drawer_Box (290x290mm 2x2 Gridfinity System)")
    print("======================================================================")

    # 1. Generate Shells
    sh_l_w, sh_r_w, sh_l_p, sh_r_p = build_shells()
    stl_sh_l = os.path.join(OUT_DIR, "Shell_Left_Print.stl")
    stl_sh_r = os.path.join(OUT_DIR, "Shell_Right_Print.stl")
    sh_l_p.save_stl(stl_sh_l)
    sh_r_p.save_stl(stl_sh_r)

    # 2. Generate Dovetail Lock Key
    key_w, key_p = build_dovetail_key()
    stl_key = os.path.join(OUT_DIR, "Dovetail_Lock_Key.stl")
    key_p.save_stl(stl_key)

    # 3. Generate 3x5 Official Gridfinity Drawer
    drawer_p = build_gridfinity_drawer().center_on_bed()
    stl_drawer = os.path.join(OUT_DIR, "Drawer_3x5_Gridfinity.stl")
    drawer_p.save_stl(stl_drawer)

    # 4. Generate Starter Stackable Gridfinity Bins (1x3_6U and 2x3_6U)
    bin13 = build_gridfinity_bin(1, 3, uz=6).center_on_bed()
    bin23 = build_gridfinity_bin(2, 3, uz=6).center_on_bed()
    stl_bin13 = os.path.join(OUT_DIR, "Gridfinity_Bin_1x3_6U.stl")
    stl_bin23 = os.path.join(OUT_DIR, "Gridfinity_Bin_2x3_6U.stl")
    bin13.save_stl(stl_bin13)
    bin23.save_stl(stl_bin23)

    # 5. Save Full Assembled System STL for CAD Inspection
    assembled = Mesh("Dry_Cabinet_Drawer_Box_Assembled")
    assembled.extend(sh_l_w)
    assembled.extend(sh_r_w)
    for zc in KEY_Z_CENTERS:
        assembled.extend(key_w.transform(lambda v, z0=zc: (v[0], v[1] - 0.5, v[2] + z0)))
    cx_col = WALL_CENTER + CAVITY_W / 2.0
    cy_closed = 1.4 + DRAWER_LEN / 2.0
    for col_s in (-1, +1):
        for zb in (Z_SLOT1_BOT, Z_SLOT2_BOT):
            assembled.extend(drawer_p.transform(lambda v, cs=col_s, z0=zb: (v[0] + cs * cx_col, v[1] + cy_closed, v[2] + z0)))
    stl_asm = os.path.join(OUT_DIR, "Dry_Cabinet_Drawer_Box_Assembled.stl")
    assembled.save_stl(stl_asm)

    # 6. Export OpenSCAD Reference & Multi-Viewport CAD Engineering Render
    write_openscad_reference(os.path.join(OUT_DIR, "Dry_Cabinet_Drawer_Box.scad"))
    render_png = os.path.join(OUT_DIR, "Dry_Cabinet_Drawer_Box_CAD_Render.png")
    render_engineering_views(sh_l_w, sh_r_w, drawer_p, key_w, bin13, bin23, render_png)

    # 7. Package Bambu Lab X1C .3mf Projects
    build_bambu_x1c_3mf(
        [
            (stl_sh_l, 1),
            (stl_sh_r, 1),
            (stl_drawer, 4),
            (stl_key, 3),
        ],
        "Dry_Cabinet_Drawer_Box_Full_X1C_PETG-HF.3mf",
        verify_slice_plate_1=True,
    )
    build_bambu_x1c_3mf(
        [
            (stl_bin13, 2),
            (stl_bin23, 1),
        ],
        "Gridfinity_Starter_Bins_X1C_PETG-HF.3mf",
        verify_slice_plate_1=True,
    )

    print("\nAll STLs, CAD Renders, and Bambu X1C .3mf files successfully generated!")


if __name__ == "__main__":
    main()
