# Mountain 3D Studio

Created by **Marco Robol**.

A web app for making printable low-poly avalanche-training terrain, from either an invented mountain or a real location. Use **Show slope angles** on either page to toggle inclination labels on the triangular facets. The labels are preview-only and do not affect STL exports. The invented terrain is inspired by the ORTOVOX Safety Academy mountain, but is not a copy.

## The web app

Open the app and shape the mountain in the panel on the left; the 3D view always fills the remaining screen height. Drag to rotate and scroll or pinch to zoom (the model stays centred, so you can inspect the whole underside).

### Invented terrain

| Control | What it does |
| --- | --- |
| **Footprint** | Longest side of the model in mm (200–500). The terrain is slightly elliptical, so the real `X × Y` is shown next to it. |
| **Height** | Mountain height in mm (50–220), independent of the footprint: a larger footprint with the same height gives gentler slopes. |
| **Detail** | Approximate number of terrain facets (6–1,200). Use the low end for broad, simple facets. |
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

## Real location

Choose **Real location** in the header to open `real.html`. Pan or click the map to centre the north-pointing hexagon, or submit a place name and choose a result. **Maximize** enlarges the map for browsing: while it is enlarged, panning and zooming only move the hexagon, and the 3D preview is rebuilt once you press **Minimize**. Set the print **Footprint** (50–500 mm) and choose a **Horizontal scale** from the dropdown. For example, 50 mm at 1:5,000 covers 250 m corner to corner. Changing either setting keeps the other fixed and updates the ground coverage (250 m–25 km). **Vertical scale** sets the relief multiplier (1×–3×); at 1× elevations use the same scale as horizontal distances. Preview slope labels reflect the resulting model.

The model places vertices on detected summits and saddles, follows selected ridges and valleys with mesh edges, and uses the remaining facets where the simplified surface differs most from the elevation data. Raising **Detail** (14–1,200 terrain facets) also increases sampling along the straight hexagon sides. Vertical walls join the terrain to a level base. Terrain is approximate: low-poly sampling can still miss narrow features.

Turn on **Compass and scale engraving** to recess N, S, W and E and the horizontal scale (for example, `1:50,000`) into the printed side walls. E and W sit at the wall centres; N and S sit beside the pointed tips. The scale goes on a spare wall. The marks are 4 mm tall and 0.6 mm deep. Marks that don't fit are omitted and listed in the settings.

Turn on **Raised contours** for single-filament contour lines in the STL. Choose a 50, 100, 200, 500 or 1,000 m interval. The lines are about 0.2 mm wide and 0.2 mm high, with no extra width on index contours. Check the slicer preview: a standard 0.4 mm nozzle may not reproduce details this fine. Where space permits, a small raised plaque beside every fifth contour carries its engraved elevation in metres. The engraving stays within the plaque without cutting into the shell. You can show or hide slope labels independently of contours. Lines that get too fine on steep slopes are a reason to choose a wider interval.

The share link and dated STL filename include the coordinates, horizontal scale, vertical scale and print settings. Links retain their saved scale even if it is not a preset. Links with an older `km` parameter preserve their ground coverage by converting it to a horizontal scale at the saved footprint. The layout no longer depends on a random seed.

The page runs entirely in the browser, with an internet connection for [OpenStreetMap](https://www.openstreetmap.org/copyright) maps, [Nominatim](https://nominatim.org/) place search and [Mapterhorn](https://mapterhorn.com/attribution) elevations. If Mapterhorn can't supply usable data, the whole area is loaded from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) instead. The panel shows the source used and the spacing of its tile pixels, which is not the same as the accuracy of the underlying elevations. Existing share links use the same source selection and may produce a different relief than before. Search runs only on submit, with no autocomplete. Deployments can set `VITE_GEOCODER_URL` at build time to use another Nominatim-compatible endpoint.

## Run it locally

```bash
npm install
npm run dev      # local dev server
npm test         # offline mesh, DEM sampling and URL checks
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
