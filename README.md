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
| **Variant / New variant / ← Back** | Each variant is a seeded layout. **New variant** draws another one; **← Back** steps back through the ones you left behind. Other settings are kept. |
| **Shell thickness** | Wall thickness in mm (10–30), measured perpendicular to the outer facets. |

### Print check and export

Set **Printer bed** to your printer; the app tells you whether the model **fits one piece** or needs a **split**. **Export printable STL** downloads the closed hollow shell in millimetres, with no labels or preview geometry.

### Share

The address bar always carries every model setting, for example:

```text
https://marcorobol.github.io/mountain3d/?s=300&h=108&f=30&v=17&r=0.35&w=10&p=1&d=72
```

Copy the URL straight from the browser or press **Copy link to this model**. Opening the link rebuilds exactly that model, even if the defaults change later. Unknown values are ignored and out-of-range ones are clamped to the sliders, so an edited link can't break the page. The printer bed is a personal preference and stays out of the link. Models imported from JSON can't travel in a link; share those with **Export JSON for Blender**.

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

The exported model is a hollow, open-bottom shell:

- The ground margin is a flat rim inset by exactly the shell thickness, so the model sits level on the bed.
- The inner ceiling uses the same triangulation as the outer surface, lowered and clipped against that rim, so it cannot fold or break through the outside.
- Where the mountain is thinner than the wall near the margin, the cavity floor simply sits at ground level (solid).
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
