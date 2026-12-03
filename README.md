# Mountain 3D Studio

Created by **Marco Robol**.

A web app for designing an invented, low-poly avalanche-training mountain and exporting it as a 3D-printable hollow shell. Broad triangular facets are labelled with their slope inclination on screen, inspired by the ORTOVOX Safety Academy mountain but not a copy of it. An optional Blender script is included for importing the generated terrain.

## The web app

Open the app and shape the mountain in the panel on the left; the 3D view always fills the remaining screen height. Drag to rotate and scroll or pinch to zoom (the model stays centred, so you can inspect the whole underside).

### Shape

| Control | What it does |
| --- | --- |
| **Footprint** | Longest side of the model in mm (200–500). The terrain is slightly elliptical, so the real `X × Y` is shown next to it. |
| **Height** | Mountain height in mm (50–220), independent of the footprint: a larger footprint with the same height gives gentler slopes. |
| **Detail** | Approximate number of terrain facets (6–70). 4–6 is a good range for the simplified reference style. |
| **Terrain variation** | How irregular the facet heights are (0–80 %). |
| **Variant / New variant / ← Back** | The bar at the top of the panel, so it stays visible on a phone without scrolling. Each variant is a seeded layout. **New variant** draws another one; **← Back** steps back through the ones you left behind. Other settings are kept. |
| **Shell thickness** | Wall thickness in mm (5–150), measured perpendicular to the outer facets. Thicker walls shrink the cavity; once the underside is completely flat the label shows `· solid`. |
| **Fully filled** | Ignores the thickness and prints a solid model at any size. |

### Export

**Export printable STL** downloads the closed hollow shell in millimetres, with no labels or preview geometry. Check the model's `X × Y × Z` (shown in the top-left of the 3D view) against your printer's bed.

Exported files (STL and JSON) are named after the date and the same parameters as the share link, so a file always maps back to its model:

```text
m3d_2026-12-03_s300_h108_f30_v17_r35_w10_p1_d72_solid0.stl
```

`r` is the variation in percent; the other letters match the link.

### Share

The address bar always carries every model setting, for example:

```text
https://marcorobol.github.io/mountain3d/?s=300&h=108&f=30&v=17&r=0.35&w=10&p=1&d=72&solid=0
```

Copy the URL straight from the browser or press **Copy link to this model**, just above the export button. Opening the link rebuilds exactly that model, even if the defaults change later. Unknown values are ignored and out-of-range ones are clamped to the sliders, so an edited link can't break the page. Models imported from JSON can't travel in a link; share those with **Export JSON for Blender**.

### Advanced shape and Import / export

- **Advanced shape**: **Extra peaks** (0–3) adds secondary summits; **Peak separation** (45–110 mm) controls how far apart they must be.
- **Import / export**: **Export JSON for Blender** saves the current terrain and settings; **Import Mountain JSON** reloads it (the app rebuilds the hollow shell from the imported surface); **Reset to defaults** restores the starting model.

## Run it locally

```bash
npm install
npm run dev      # local dev server
npm run build    # production build in dist/
```

A GitHub Actions workflow (`.github/workflows/deploy.yml`) publishes every push to `main` at `https://marcorobol.github.io/mountain3d/`.

## Printing

By default the exported model is a hollow, open-bottom shell. With **Fully filled** on it is a solid with a flat bottom instead.

- The ground margin is a flat rim inset by exactly the shell thickness, so the model sits level on the bed.
- The inner ceiling uses the same triangulation as the outer surface, lowered and clipped against that rim, so it cannot fold or break through the outside.
- Where the mountain is thinner than the wall, the cavity floor sits at ground level. Past roughly the inradius of the footprint (about 110 mm at the default 300 mm size) the cavity is gone and the model is simply solid; the app switches to a clean solid mesh automatically.
- The underside cavity is intentionally open. In the slicer use 0–5 % infill for local support only, and do not add a bottom skin that would close the cavity.

If the model is too large for your printer, split it into a few vertical panels rather than stacking many contour layers.

## Blender companion (optional)

`mountain_builder.py` adds a **Mountain** tab to Blender's 3D View sidebar:

1. Open Blender (3.6+ or 4.x) and switch to **Scripting**.
2. Open `mountain_builder.py` and press **Run Script**.
3. In the 3D View press **N** and open the **Mountain** tab.

The panel can generate the same procedural mountain and import a JSON exported from the web app, giving you the exact terrain vertices and faces as a printable solid with non-printing `Preview_Angle_*` labels. To export from Blender select `Mountain_LowPoly_Faceted` in the `MountainBuilder` collection and use **File > Export > STL**, leaving the preview objects unselected.

## Notes

This is an original educational terrain generator by Marco Robol, not a reconstruction of the ORTOVOX product.
