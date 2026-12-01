# Mountain Builder for Blender

This folder contains a first procedural prototype of the invented avalanche-training mountain.

## Run it

1. Open Blender (3.6+ or 4.x).
2. Switch to **Scripting**.
3. Open `mountain_builder.py`.
4. Press **Run Script**.
5. In the 3D View, press **N** and open the **Mountain** tab.

The script generates:

- A closed, low-poly faceted mountain with broad triangular faces.
- Preview-only inclination labels calculated from each face normal.
- Seeded irregular facet placement with adjustable variation.
- JSON export/import bridge between the web builder and Blender.
- A rotating corner compass dial and preview labels.

The default printer bed is 220 mm. Change **Printer bed** before rebuilding if your printer is different. The **Facet grid** control sets the number of broad terrain facets; 4–6 is a good range for the simplified reference style. Change **Random seed** to explore different layouts and use **Terrain variation** for controlled irregularity. The generated object is the mountain only, without a separate floor or base.

## Exporting

Select `Mountain_LowPoly_Faceted` in the `MountainBuilder` collection and use **File > Export > STL**. Leave the `Preview_Angle_*` text objects unselected; the inclination numbers are for Blender/web preview only and are not printed.

## Web → Blender

In the web builder, click **Export JSON for Blender**. In Blender, run the script, then open the **Mountain** sidebar and click **Import Mountain JSON**. This imports the exact generated vertices/faces as a watertight printable solid. The `Preview_Angle_*` text remains non-printing preview geometry.

The web builder can also export **Printable STL** directly. It contains only the closed double-wall shell in millimetres—no labels or preview lines.

## Notes

This is an original educational terrain generator, not a reconstruction of the ORTOVOX product. The mountain is intended to be printed as one low-poly solid and sliced automatically by the printer software. If the printer is too small, split the solid into a few vertical panels rather than stacking many contour layers.

## Hollow shell

The web builder exports a double-wall, open-bottom shell. Its **Shell thickness** slider controls the vertical structural spacing between the external mountain surface and its internal ceiling (10–30 mm). The inner shell retains the outer mesh's XY topology to prevent self-intersections on irregular facets. The underside central cavity is intentionally open. In the slicer use **0–5% infill** only for local support; do not add a bottom skin that would close the cavity.
