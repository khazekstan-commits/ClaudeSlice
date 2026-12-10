# PocketSlicer

An FDM slicer for Android with its own slicing engine, written from scratch. It is not a port of Cura and contains no Cura code.
The defaults are set for an **Elegoo Neptune 3 Pro**: 225 × 225 × 280 mm bed, 0.4 mm nozzle, 1.75 mm PLA.

## Building it on GitHub (no Android Studio needed)

See **GITHUB.md**. Upload the project to a GitHub repository and the included workflow builds the APK for you.

## Building it on your PC

1. Install **Android Studio** (any recent version).
2. Unzip this folder, then choose **File → Open** and select the `PocketSlicer` folder.
3. Wait for Gradle sync to finish. The first sync downloads Gradle 8.9, the Android plugin and two small AndroidX libraries.
   - If Android Studio offers to upgrade the Android Gradle Plugin, you can accept or skip it.
   - If it asks for an SDK, install **Android 15 (API 35)** from the SDK Manager.
4. Plug in your phone with **USB debugging** turned on and press **Run ▶**.
   Or use **Build → Build App Bundle(s) / APK(s) → Build APK(s)**. The APK is saved to `app/build/outputs/apk/debug/app-debug.apk`.

From a terminal (needs `ANDROID_HOME` set, or a `local.properties` file with `sdk.dir=...`):

```
./gradlew assembleDebug        # macOS / Linux
gradlew.bat assembleDebug      # Windows
```

Requires Android 8.0 (API 26) or newer.

## Testing in a desktop browser

The app is plain HTML and JavaScript in `app/src/main/assets/www`. To try it on your PC:

```
cd app/src/main/assets/www
python -m http.server 8000
```

Then open http://localhost:8000. G-code downloads directly to your PC.

## Features

**Multiple models per plate**
- Pick several STLs at once in Open STL, or open more later; new ones are added to the plate.
- Tap a model's name to select it (it turns orange in the 3D view), then rotate, scale, mirror, move with the arrow buttons or exact X/Y, duplicate, or remove it.
- **Arrange** packs everything neatly on the bed. You're warned if models overlap or hang off the bed.
- The whole plate slices into one G-code file.

**Thin print / hinge mode** (Quick settings, top of the settings list)
- A slider with four levels: Off, Light, Medium and Strong. It counters elephant's foot so print-in-place hinge gaps don't fuse on the first layer and thin parts like phone stands keep crisp bottom edges.
- Each level shrinks the first layer(s), lowers first-layer flow, spaces the first-layer lines further apart, and at Medium and Strong drops the extra-hot first-layer bed temperature.
- It never makes your own First layer settings less protective, and thin features are never shrunk away: if full compensation would erase a thin part, that part gets less compensation instead.

**Elephant's foot / first layer**
- Elephant's foot compensation: shrinks the first-layer outline inward by an amount you set (default 0.15 mm). It can also fade out over several layers.
- First-layer line spacing: spaces the first layer's solid lines further apart, leaving room for squish.
- First-layer line width, flow, speed, nozzle and bed temperature, and Z offset.
- Horizontal expansion for every layer.

**Tree supports**
- Supports grow down from overhangs as branches that merge into trunks.
- Branches steer around the model. With "Touching build plate only" on, branches that can't reach the bed are removed.
- Settings: overhang angle, top gap, gap from model sides, branch angle, tip diameter, branch diameter, trunk thickening angle, tip spacing and branch wall count.
- In the Model tab, surfaces that need support are shaded red.

**Walls, top/bottom and infill**
- Wall count, outer-wall-first option, seam position (aligned at back, shortest travel, or random).
- Top and bottom layer counts. Top and bottom surfaces are detected automatically, including steps and overhangs partway up a part.
- Ironing for smooth top surfaces.
- Infill patterns: lines, grid and triangles, with adjustable density and wall overlap.

**Other**
- Spiral vase mode.
- Skirt or brim.
- Retraction with Z hop.
- Fan ramp-up, minimum layer time with automatic slowdown.
- Per-feature speeds.
- Editable start and end G-code with temperature placeholders.
- Named profiles: save, save as, export and import as `.json`.
- Settings search.
- Previews: shaded 3D model, layer-by-layer view with a slider, and a 3D toolpath preview with an optional travel overlay.
- Estimates: print time, filament length, weight and cost.

## Before your first print

- **Start G-code:** the default works with Marlin. If you already have start G-code you trust, paste it into **Printer → Start G-code**. Supported placeholders: `{first_layer_nozzle_temp}`, `{first_layer_bed_temp}`, `{nozzle_temp}`, `{bed_temp}`, `{bed_x}`, `{bed_y}`.
- Watch the first layer of your first print in case the start G-code or Z offset needs adjusting.

## Known limitations

- Reads STL only (no 3MF or OBJ). All models on a plate share the same settings.
- Very thin walls (thinner than two line widths) can leave gaps, because there is no gap-fill.
- No support roof or interface layers. To get a better surface under overhangs, lower the tip spacing.
- No arc moves, pressure/linear advance, adaptive layers or multi-material.
- Print-time estimates ignore acceleration, so real prints may take somewhat longer.

## Layout

```
app/src/main/java/com/pocketslicer/app/MainActivity.kt  WebView host, file open/save
app/src/main/assets/www/engine.js     slicing engine (runs in a Web Worker)
app/src/main/assets/www/settings.js   all settings + defaults
app/src/main/assets/www/app.js        UI, previews, profiles
app/src/main/assets/www/index.html    page
app/src/main/assets/www/style.css     styles
```
