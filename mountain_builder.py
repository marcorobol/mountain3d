"""Procedural printable avalanche-training mountain for Blender.

Run this file from Blender's Scripting workspace.  It creates a model in the
"MountainBuilder" collection and adds a small control panel to the 3D View
sidebar (N -> Mountain Builder).

The terrain is intentionally invented and exaggerated.  The mountain is made
from horizontal, stackable contour slices.  The coarse rectangular cells are
deliberate: they make the first prototype robust and easy to print.  Increase
GRID_CELL for a smoother model after the assembly has been tested.
"""

import bpy
import math
from mathutils import Vector


COLLECTION_NAME = "MountainBuilder"


def prop_update(self, context):
    # Do not rebuild on every keystroke; the Generate button is intentional.
    pass


class MountainSettings(bpy.types.PropertyGroup):
    base_size: bpy.props.FloatProperty(name="Base size", default=300.0, min=100.0, max=1000.0, unit="LENGTH")
    base_thickness: bpy.props.FloatProperty(name="Base thickness", default=6.0, min=2.0, max=30.0, unit="LENGTH")
    ring_width: bpy.props.FloatProperty(name="Ring width", default=18.0, min=8.0, max=50.0, unit="LENGTH")
    ring_height: bpy.props.FloatProperty(name="Ring height", default=12.0, min=4.0, max=40.0, unit="LENGTH")
    mountain_height: bpy.props.FloatProperty(name="Mountain height", default=108.0, min=30.0, max=300.0, unit="LENGTH")
    slice_thickness: bpy.props.FloatProperty(name="Slice thickness", default=6.0, min=2.0, max=20.0, unit="LENGTH")
    grid_cell: bpy.props.FloatProperty(name="Terrain cell", default=6.0, min=3.0, max=20.0, unit="LENGTH")
    printer_bed: bpy.props.FloatProperty(name="Printer bed", default=220.0, min=100.0, max=1000.0, unit="LENGTH")
    compass_diameter: bpy.props.FloatProperty(name="Compass diameter", default=46.0, min=20.0, max=100.0, unit="LENGTH")
    compass_angle: bpy.props.FloatProperty(name="Compass angle", default=0.0, min=-360.0, max=360.0, unit="ROTATION")


def get_collection():
    collection = bpy.data.collections.get(COLLECTION_NAME)
    if collection is None:
        collection = bpy.data.collections.new(COLLECTION_NAME)
        bpy.context.scene.collection.children.link(collection)
    return collection


def clear_collection():
    collection = bpy.data.collections.get(COLLECTION_NAME)
    if not collection:
        return
    for obj in list(collection.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def link_object(obj, name, category):
    # New objects are initially linked to the active collection. Move them to
    # the dedicated collection so repeated generation is safe.
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    get_collection().objects.link(obj)
    obj.name = name
    obj["category"] = category
    return obj


def mesh_object(name, verts, faces, category):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return link_object(obj, name, category)


def add_box_mesh(verts, faces, x0, x1, y0, y1, z0, z1):
    start = len(verts)
    verts.extend([
        (x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
        (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1),
    ])
    faces.extend([
        (start + 0, start + 3, start + 2, start + 1),
        (start + 4, start + 5, start + 6, start + 7),
        (start + 0, start + 1, start + 5, start + 4),
        (start + 1, start + 2, start + 6, start + 5),
        (start + 2, start + 3, start + 7, start + 6),
        (start + 3, start + 0, start + 4, start + 7),
    ])


def mountain_height(x, y, max_height):
    """An invented, asymmetric mountain with a summit, ridge, bowl and gully."""
    # Broad footprint / soft edge.
    footprint = max(0.0, 1.0 - ((x / 137.0) ** 2 + (y / 125.0) ** 2))
    footprint = footprint ** 0.35

    summit = 0.90 * math.exp(-(((x + 35.0) / 58.0) ** 2 + ((y - 30.0) / 52.0) ** 2))
    secondary = 0.42 * math.exp(-(((x - 70.0) / 68.0) ** 2 + ((y + 60.0) / 42.0) ** 2))
    diagonal_ridge = 0.25 * math.exp(-((y - 0.52 * x - 8.0) / 18.0) ** 2) * math.exp(-((x + 5.0) / 145.0) ** 2)
    bowl = 0.23 * math.exp(-(((x - 55.0) / 45.0) ** 2 + ((y + 8.0) / 34.0) ** 2))
    gully = 0.30 * math.exp(-((x - 5.0) / 20.0) ** 2) * math.exp(-((y + 55.0) / 75.0) ** 2)
    shoulder = 0.12 * math.sin((x + y) / 24.0) * footprint

    value = min(1.0, max(0.0, summit + secondary + diagonal_ridge - bowl - gully + shoulder))
    return max_height * value * footprint


def make_base_tiles(settings):
    size = settings.base_size
    half = size / 2.0
    t = settings.base_thickness
    gap = 0.35
    verts, faces = [], []
    # Four individually printable base tiles.
    for ix in range(2):
        for iy in range(2):
            x0 = -half + ix * half + (gap if ix else 0.0)
            x1 = -half + (ix + 1) * half - (gap if ix == 1 else 0.0)
            y0 = -half + iy * half + (gap if iy else 0.0)
            y1 = -half + (iy + 1) * half - (gap if iy == 1 else 0.0)
            add_box_mesh(verts, faces, x0, x1, y0, y1, 0.0, t)
    return mesh_object("BaseTiles_4Part", verts, faces, "base")


def make_ring(settings):
    size = settings.base_size
    half = size / 2.0
    w = settings.ring_width
    z0 = settings.base_thickness
    z1 = z0 + settings.ring_height
    usable = max(80.0, settings.printer_bed - 10.0)
    verts, faces = [], []
    segments = []

    def split_strip(axis, length, fixed0, fixed1, start, end):
        count = max(1, math.ceil(length / usable))
        for i in range(count):
            a = start + length * i / count
            b = start + length * (i + 1) / count
            # Tiny gap between ring pieces for easy assembly.
            gap = 0.35
            a += gap if i else 0.0
            b -= gap if i == count - 1 else gap / 2.0
            if axis == "x":
                add_box_mesh(verts, faces, a, b, fixed0, fixed1, z0, z1)
            else:
                add_box_mesh(verts, faces, fixed0, fixed1, a, b, z0, z1)
            segments.append(count)

    # Full-width top/bottom strips; side strips fit between them.
    split_strip("x", size, half - w, half, -half, half)
    split_strip("x", size, -half, -half + w, -half, half)
    split_strip("y", size - 2 * w, -half, -half + w, -half + w, half - w)
    split_strip("y", size - 2 * w, half - w, half, -half + w, half - w)
    return mesh_object("BaseRing_PrintParts", verts, faces, "ring")


def make_slices(settings):
    size = settings.base_size
    half = size / 2.0
    cell = settings.grid_cell
    thickness = settings.slice_thickness
    base_z = settings.base_thickness
    height = settings.mountain_height
    count = max(1, math.ceil(height / thickness))
    # Use one object per slice. The cell runs are contiguous boxes, producing
    # robust, support-free contour layers that slicers can process reliably.
    for layer in range(count):
        z0 = base_z + layer * thickness
        z1 = base_z + min((layer + 1) * thickness, height)
        verts, faces = [], []
        y = -half + cell / 2.0
        row = 0
        while y < half:
            x = -half
            active_start = None
            while x < half:
                x_center = x + cell / 2.0
                active = mountain_height(x_center, y, height) >= (layer + 1) * thickness
                if active and active_start is None:
                    active_start = x
                if (not active or x + cell >= half) and active_start is not None:
                    end = x + cell if active and x + cell >= half else x
                    add_box_mesh(verts, faces, active_start, min(end, half), y - cell / 2.0, y + cell / 2.0, z0, z1)
                    active_start = None
                x += cell
            y += cell
            row += 1
        if verts:
            mesh_object("TerrainSlice_%03d" % (layer + 1), verts, faces, "terrain_slice")


def add_cylinder(name, location, radius, depth, angle, category):
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=radius, depth=depth, location=location, rotation=(0, 0, math.radians(angle)))
    obj = bpy.context.object
    return link_object(obj, name, category)


def add_compass(settings):
    size = settings.base_size
    # In the north-east corner, extending slightly into the terrain area.
    c = size / 2.0 - settings.ring_width - settings.compass_diameter * 0.25
    z = settings.base_thickness + settings.ring_height + 1.5
    dial = add_cylinder("Compass_Dial_ROTATING", (c, c, z), settings.compass_diameter / 2.0, 3.0, settings.compass_angle, "compass")
    dial["rotation_degrees"] = settings.compass_angle

    # Tick marks and cardinal labels are preview geometry; the dial itself is
    # printable. Text objects can be converted to mesh in Blender if desired.
    for i in range(16):
        a = math.radians(i * 22.5 + settings.compass_angle)
        r0 = settings.compass_diameter * 0.38
        r1 = settings.compass_diameter * (0.46 if i % 4 else 0.50)
        x0, y0 = c + math.cos(a) * r0, c + math.sin(a) * r0
        x1, y1 = c + math.cos(a) * r1, c + math.sin(a) * r1
        dx, dy = x1 - x0, y1 - y0
        length = math.hypot(dx, dy)
        bpy.ops.mesh.primitive_cube_add(size=1, location=((x0+x1)/2, (y0+y1)/2, z + 1.7))
        tick = bpy.context.object
        tick.dimensions = (1.0, length, 0.8)
        tick.rotation_euler[2] = a - math.pi / 2.0
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        link_object(tick, "Compass_Tick_%02d" % i, "compass_preview")

    for label, angle in (("N", 90), ("E", 0), ("S", 270), ("W", 180)):
        dial_angle = angle + settings.compass_angle
        bpy.ops.object.text_add(location=(c + math.cos(math.radians(dial_angle)) * settings.compass_diameter * 0.62,
                                         c + math.sin(math.radians(dial_angle)) * settings.compass_diameter * 0.62,
                                         z + 2.0), rotation=(0, 0, 0))
        text = bpy.context.object
        text.data.body = label
        text.data.align_x = "CENTER"
        text.data.align_y = "CENTER"
        text.data.size = 5.0
        text.data.extrude = 0.25
        text.rotation_euler[2] = math.radians(settings.compass_angle)
        link_object(text, "Compass_Label_" + label, "compass_preview")


def build_model(settings):
    clear_collection()
    make_base_tiles(settings)
    make_ring(settings)
    make_slices(settings)
    add_compass(settings)

    # Helpful scene metadata for future exporters.
    scene = bpy.context.scene
    scene["mountain_builder_version"] = "0.1"
    scene["print_note"] = "Base and ring are segmented for the configured printer bed; terrain is stacked contour slices."


class MOUNTAIN_OT_generate(bpy.types.Operator):
    bl_idname = "mountain.generate"
    bl_label = "Generate / Rebuild Model"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        build_model(context.scene.mountain_settings)
        self.report({"INFO"}, "Mountain model generated in the MountainBuilder collection")
        return {"FINISHED"}


class MOUNTAIN_PT_panel(bpy.types.Panel):
    bl_label = "Mountain Builder"
    bl_idname = "MOUNTAIN_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Mountain"

    def draw(self, context):
        layout = self.layout
        s = context.scene.mountain_settings
        col = layout.column(align=True)
        col.label(text="Printable invented mountain")
        col.prop(s, "base_size")
        col.prop(s, "base_thickness")
        col.prop(s, "ring_width")
        col.prop(s, "ring_height")
        col.separator()
        col.prop(s, "mountain_height")
        col.prop(s, "slice_thickness")
        col.prop(s, "grid_cell")
        col.separator()
        col.prop(s, "printer_bed")
        col.prop(s, "compass_diameter")
        col.prop(s, "compass_angle")
        col.operator("mountain.generate", icon="FILE_REFRESH")
        layout.label(text="N-panel: View 3D > Mountain")


CLASSES = (MountainSettings, MOUNTAIN_OT_generate, MOUNTAIN_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.mountain_settings = bpy.props.PointerProperty(type=MountainSettings)


def unregister():
    del bpy.types.Scene.mountain_settings
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    try:
        unregister()
    except Exception:
        pass
    register()
    build_model(bpy.context.scene.mountain_settings)
