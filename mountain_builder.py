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
import random
import json
from mathutils import Vector
from bpy_extras.io_utils import ImportHelper


COLLECTION_NAME = "MountainBuilder"


def prop_update(self, context):
    # Do not rebuild on every keystroke; the Generate button is intentional.
    pass


class MountainSettings(bpy.types.PropertyGroup):
    base_size: bpy.props.FloatProperty(name="Base size", default=300.0, min=100.0, max=1000.0, unit="LENGTH")
    mountain_height: bpy.props.FloatProperty(name="Mountain height", default=108.0, min=30.0, max=300.0, unit="LENGTH")
    slice_thickness: bpy.props.FloatProperty(name="Slice thickness", default=6.0, min=2.0, max=20.0, unit="LENGTH")
    facet_count: bpy.props.IntProperty(name="Facet grid", default=5, min=2, max=10)
    random_seed: bpy.props.IntProperty(name="Random seed", default=17, min=1, max=99)
    roughness: bpy.props.FloatProperty(name="Terrain variation", default=0.35, min=0.0, max=0.8)
    printer_bed: bpy.props.FloatProperty(name="Printer bed", default=220.0, min=100.0, max=1000.0, unit="LENGTH")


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
    footprint = max(0.0, 1.0 - ((x / 116.0) ** 2 + (y / 106.0) ** 2))
    footprint = footprint ** 0.72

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


def make_faceted_mountain(settings):
    """Create a closed, deliberately low-poly solid with broad triangular faces."""
    size = settings.base_size
    half = size / 2.0
    segments = settings.facet_count
    base_z = 0.0
    height = settings.mountain_height
    verts = []
    faces = []
    top_triangles = []
    rng = random.Random(settings.random_seed)
    cell = size / segments
    top_index = []
    bottom_index = []
    for j in range(segments + 1):
        y = -half + size * j / segments
        top_row, bottom_row = [], []
        for i in range(segments + 1):
            x = -half + size * i / segments
            if 0 < i < segments:
                x += rng.uniform(-0.28, 0.28) * cell
            if 0 < j < segments:
                y_point = y + rng.uniform(-0.28, 0.28) * cell
            else:
                y_point = y
            top_row.append(len(verts))
            is_margin = i == 0 or i == segments or j == 0 or j == segments
            h = 0.0 if is_margin else mountain_height(x, y_point, height) * (1.0 + settings.roughness * rng.uniform(-0.5, 0.5))
            verts.append((x, y_point, base_z + max(0.0, h)))
            bottom_row.append(len(verts))
            verts.append((x, y, base_z))
        top_index.append(top_row)
        bottom_index.append(bottom_row)

    for j in range(segments):
        for i in range(segments):
            a, b = top_index[j][i], top_index[j][i + 1]
            c, d = top_index[j + 1][i + 1], top_index[j + 1][i]
            h00 = verts[a][2] - base_z
            h10 = verts[b][2] - base_z
            h11 = verts[c][2] - base_z
            h01 = verts[d][2] - base_z
            # Do not create flat cells outside the mountain footprint. They
            # would overlap the floor at exactly the same Z height.
            if max(h00, h10, h11, h01) > 0.5:
                # Alternating diagonals avoid a repetitive regular grid pattern.
                if (i + j) % 2:
                    triangles = [(a, b, d), (b, c, d)]
                else:
                    triangles = [(a, b, c), (a, c, d)]
                faces.extend(triangles)
                top_triangles.extend(triangles)
            ba, bb = bottom_index[j][i], bottom_index[j][i + 1]
            bc, bd = bottom_index[j + 1][i + 1], bottom_index[j + 1][i]
            if max(h00, h10, h11, h01) > 0.5:
                faces.extend([(ba, bd, bb), (bb, bd, bc)])

    # Close the four outer walls.
    for i in range(segments):
        faces.append((top_index[0][i], top_index[0][i + 1], bottom_index[0][i + 1], bottom_index[0][i]))
        faces.append((top_index[segments][i + 1], top_index[segments][i], bottom_index[segments][i], bottom_index[segments][i + 1]))
        faces.append((top_index[i + 1][0], top_index[i][0], bottom_index[i][0], bottom_index[i + 1][0]))
        faces.append((top_index[i][segments], top_index[i + 1][segments], bottom_index[i + 1][segments], bottom_index[i][segments]))

    obj = mesh_object("Mountain_LowPoly_Faceted", verts, faces, "faceted_mountain")
    obj.show_wire = True
    obj.show_all_edges = True
    palette = ["Mountain Snow", "Mountain Light", "Mountain Mid", "Mountain Shadow"]
    colors = [(0.92, 0.94, 0.90, 1), (0.76, 0.82, 0.78, 1), (0.56, 0.64, 0.61, 1), (0.36, 0.45, 0.44, 1)]
    for name, color in zip(palette, colors):
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = color
        obj.data.materials.append(mat)
    for poly in obj.data.polygons:
        poly.use_smooth = False
        if poly.normal.z > 0.5:
            poly.material_index = min(3, int((poly.center.z - base_z) / max(1.0, height) * 3.0))
        else:
            poly.material_index = 2

    # Angle labels are preview-only Blender text objects. They are deliberately
    # separate from the printable mesh and can be hidden before STL export.
    label_material = bpy.data.materials.new("Preview angle labels")
    label_material.diffuse_color = (0.03, 0.04, 0.04, 1)
    for label_number, tri in enumerate(top_triangles):
        p0, p1, p2 = (Vector(verts[index]) for index in tri)
        normal = (p1 - p0).cross(p2 - p0).normalized()
        if normal.z < 0:
            normal.negate()
        angle = round(math.degrees(math.atan2(math.sqrt(normal.x ** 2 + normal.y ** 2), abs(normal.z))))
        center = (p0 + p1 + p2) / 3.0 + normal * 1.5
        bpy.ops.object.text_add(location=center)
        text = bpy.context.object
        text.data.body = "%d°" % angle
        text.data.align_x = "CENTER"
        text.data.align_y = "CENTER"
        text.data.size = 5.5
        text.data.extrude = 0.0
        text.rotation_mode = "QUATERNION"
        text.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(normal)
        text.data.materials.append(label_material)
        link_object(text, "Preview_Angle_%03d" % label_number, "angle_label")
    return obj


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
    make_faceted_mountain(settings)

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


class MOUNTAIN_OT_import_json(bpy.types.Operator, ImportHelper):
    bl_idname = "mountain.import_json"
    bl_label = "Import Mountain JSON"
    bl_options = {"REGISTER", "UNDO"}
    filename_ext = ".json"
    filter_glob: bpy.props.StringProperty(default="*.json", options={"HIDDEN"})

    def execute(self, context):
        try:
            with open(self.filepath, "r", encoding="utf-8") as source:
                payload = json.load(source)
            if payload.get("format") != "mountain3d-json" or payload.get("version") not in (1, 2):
                raise ValueError("This is not a supported Mountain 3D JSON export.")
            raw_vertices = payload["vertices"]
            raw_faces = payload["faces"]
            if len(raw_vertices) % 3 or len(raw_faces) % 3:
                raise ValueError("The mesh data is malformed.")
            vertices = [tuple(raw_vertices[index:index + 3]) for index in range(0, len(raw_vertices), 3)]
            top_faces = [tuple(raw_faces[index:index + 3]) for index in range(0, len(raw_faces), 3)]
            if not vertices or not top_faces:
                raise ValueError("The exported mesh is empty.")

            clear_collection()
            count = len(vertices)
            # Version 2 contains an inset inner surface: a strong, hollow,
            # open-bottom shell. Version 1 remains supported as a solid legacy
            # import with its flat lower surface.
            if payload.get("version") == 2:
                raw_inner = payload.get("innerVertices", [])
                if raw_inner and len(raw_inner) != len(raw_vertices):
                    raise ValueError("The shell's inner surface is malformed.")
                inner_vertices = [tuple(raw_inner[index:index + 3]) for index in range(0, len(raw_inner), 3)] if raw_inner else [(x, y, 0.0) for x, y, _ in vertices]
            else:
                inner_vertices = [(x, y, 0.0) for x, y, _ in vertices]
            solid_vertices = vertices + inner_vertices
            faces = list(top_faces) + [(c + count, b + count, a + count) for a, b, c in top_faces]
            edge_count = {}
            for a, b, c in top_faces:
                for left, right in ((a, b), (b, c), (c, a)):
                    key = tuple(sorted((left, right)))
                    edge_count[key] = edge_count.get(key, 0) + 1
            for (a, b), occurrences in edge_count.items():
                if occurrences == 1:
                    faces.append((a, b, b + count, a + count))
            obj = mesh_object("Mountain_Imported_From_Web", solid_vertices, faces, "faceted_mountain")
            obj.show_wire = True
            obj.show_all_edges = True
            obj["source"] = "Mountain 3D web export"
            obj["web_settings"] = json.dumps(payload.get("settings", {}))

            material = bpy.data.materials.new("Imported mountain")
            material.diffuse_color = (0.76, 0.82, 0.78, 1)
            obj.data.materials.append(material)

            label_material = bpy.data.materials.new("Preview angle labels")
            label_material.diffuse_color = (0.03, 0.04, 0.04, 1)
            for number, (a, b, c) in enumerate(top_faces):
                p0, p1, p2 = Vector(vertices[a]), Vector(vertices[b]), Vector(vertices[c])
                normal = (p1 - p0).cross(p2 - p0).normalized()
                if normal.z < 0:
                    normal.negate()
                angle = round(math.degrees(math.atan2(math.hypot(normal.x, normal.y), abs(normal.z))))
                bpy.ops.object.text_add(location=(p0 + p1 + p2) / 3.0 + normal * 1.5)
                text = bpy.context.object
                text.data.body = "%d°" % angle
                text.data.align_x = "CENTER"
                text.data.align_y = "CENTER"
                text.data.size = 5.5
                text.rotation_mode = "QUATERNION"
                text.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(normal)
                text.data.materials.append(label_material)
                link_object(text, "Preview_Angle_%03d" % number, "angle_label")
            description = "hollow shell" if payload.get("version") == 2 else "solid"
            self.report({"INFO"}, "Imported web mountain as a printable %s" % description)
            return {"FINISHED"}
        except (OSError, ValueError, KeyError, TypeError) as error:
            self.report({"ERROR"}, str(error))
            return {"CANCELLED"}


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
        col.separator()
        col.prop(s, "mountain_height")
        col.prop(s, "slice_thickness")
        col.prop(s, "facet_count")
        col.prop(s, "random_seed")
        col.prop(s, "roughness")
        col.separator()
        col.prop(s, "printer_bed")
        col.operator("mountain.generate", icon="FILE_REFRESH")
        col.operator("mountain.import_json", icon="IMPORT")
        layout.label(text="N-panel: View 3D > Mountain")


CLASSES = (MountainSettings, MOUNTAIN_OT_generate, MOUNTAIN_OT_import_json, MOUNTAIN_PT_panel)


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
