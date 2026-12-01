# Mountain Builder for Blender

This folder contains a first procedural prototype of the invented avalanche-training mountain.

## Run it

1. Open Blender (3.6+ or 4.x).
2. Switch to **Scripting**.
3. Open `mountain_builder.py`.
4. Press **Run Script**.
5. In the 3D View, press **N** and open the **Mountain** tab.

The script generates:

- Four printable base tiles for a 300 × 300 mm base.
- A segmented perimeter ring sized for the configured printer bed.
- Stackable horizontal terrain slices.
- A rotating corner compass dial and preview labels.

The default printer bed is 220 mm. Change **Printer bed** before rebuilding if your printer is different. The first prototype uses 6 mm terrain cells, so the contour edges are intentionally stepped and robust. Reduce **Terrain cell** to 4 mm after the assembly concept is validated.

## Exporting

Select objects in the `MountainBuilder` collection and use **File > Export > STL**. Export base tiles, ring pieces, terrain slices, and the compass dial separately. The text labels and compass ticks are preview geometry and can be hidden or converted to mesh before export.

## Notes

This is an original educational terrain generator, not a reconstruction of the ORTOVOX product. It is intended as a starting prototype; print one or two low slices first to verify fit and printer tolerances.
