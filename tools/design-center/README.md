# Design Center

The car's three screens on this computer: the centre screen, the instrument cluster and the head-up display, with
the HUD app and one centre-screen app running together, live as files are saved. Design:
[docs/superpowers/specs/2026-11-28-design-center-design.md](../../docs/superpowers/specs/2026-11-28-design-center-design.md).

```
node tools/design-center/server.js --app woodr_launch          # then open http://127.0.0.1:8090
```

| Option | Does |
|---|---|
| `--app <id>` | the app on the centre screen (any folder under `apps/`) |
| `--hud <id>` | the app drawing on the HUD and cluster beside it (default `woodr_hud`; a cluster app works here too) |
| `--port <n>` | the page's port (default 8090); the two emulators use the next two |
| `--no-apps` | the page and the stand-in only, no emulators (tests, or apps started by hand) |

Needs Node 22 or newer (for its WebSocket) and Python 3 (found with `py -3` on Windows, or set `EMU_PYTHON`). Nothing is fetched and
nothing listens beyond 127.0.0.1. Nothing here talks to the car.

## What is exact and what is a stand-in

- **Centre screen: exact.** It is the kit's emulator (`kit/tools/emu.js`), drawn with the car's own draw engine.
- **Cluster and HUD: a stand-in.** `cluster-service.js` speaks the cluster renderer's protocol (version 1), written
  from its published protocol and source, and the page draws the result with WebGL (`web/design-center/gl.js`). Exact:
  the protocol's limits and refusal wording (layer, asset, uniform, animation and key counts, the 64 KB shader), the
  stacking order (class, z, newest), the frame caps, the upload budget (5,000 KB/s, or the 2,000 a real car was held to), the key sampling of eased
  curves, the placement of a quad (`v_uv` 0,0 at the top-left, pivot, rotate) and the blend presets.
  A stand-in: the GPU (your browser's WebGL, not the cluster's), the HUD's windscreen look, timing of a shader
  compile, and how an animation and the upload pacing are played (see below).
- **The car around the layers: measured, then drawn by us** (`web/design-center/car.js`). See "The car's cluster".
- **Uncalibrated:** the HUD's windscreen look and road, and every colour and brightness, are guesses.

### The car's cluster

BMW's own dials are drawn live behind the layers, at positions read off photos of test grids on one G80 M3 (within 1 to
2 px on the grid, up to 6 px on the dials). One **Drive** feeds them and both apps the same values, engine speed 9 to 14
times a second and road speed about 55, as measured on that car. It behaves as the car did:

| You do | The car does |
|---|---|
| draw a layer | keeps its dials under it. Seen with small layers; assumed for a see-through one the size of the panel |
| cover the gear letter (x 1380-1460, y 656-720) | paints black boxes over the picture, and they stay until "Open a door" |
| anything | draws PARK, the gear letter and the driver's belt lamp on top; the hood hides the top corners, the driver camera the top middle |

"Cluster restarts" shows what a theme too heavy for the cluster causes: dark for 8 to 60 s, every
layer waiting, then back. "Full screen" (or a double click) shows the cluster alone.

Not played: which theme is too heavy (the browser's GPU says nothing about the cluster's), the renderer's loss guard
and quarantine, BMW's other layouts (Sport, Track, assisted driving), its menu list on the cluster, fuel and
temperature gauges (they stand still).
### How the car behaves

A design that is smooth on a perfect car proves little. `conditions.js` adds what takes time and what goes wrong:

- **Perfect**: nothing. **Real car** (the start): what was measured on that G80 with the Waze map up, and guesses where
  nothing was. **Bad day**: every fault often, to see whether a design comes back cleanly.
- What it plays: the engine-to-app lag; the wait before a target is on the display; the Waze map's share of the
  upload budget ("held" under COSTS counts the waits); BMW's HUD pop-ups, also by the menu button; the HUD blank
  while the app is told "shown"; signals stopping; restarts; and an old cluster-render dropping layers.
- "The figures, and where they come from" lists each value as measured, reported, guess, set by you or made worse.
- `--car perfect|real|bad` picks the start, `--seed N` repeats a run's chances (the log prints the seed).

It cannot tell how often faults really happen, nor whether a design is too heavy for the cluster's GPU.

### What the stand-in draws

- Image layers, and **effect layers**: your fragment shader on a rectangle, with uniforms (float, vec2 to vec4, mat,
  int, arrays), sampler binds, `u_time` (`time`, `time_fps`), values shared between layers, animations from keys
  (`rotate`, `translate`, `scale`, uniforms; `linear`, `step`, eased, `loop`), the blend presets (alpha, add, none,
  premultiplied, max, min, subtract, or your own factors and `color_mask`), fonts and text layers, and cut-outs.
- Assets (rgba8 and r8) with the sampling modes; a layer with an asset that has no pixels yet is `stalled`.
- A shader that does not compile: the page shows the log in a banner and in the "Shader errors and notes" panel, and
  the app gets the protocol's `error` event for that layer (its state becomes `error`).
- **Animations** play in the page from the keys at the display's frame rate, from the moment the `animate` message
  arrives. An animated `scale` replaces the layer's `sx` and `sy`; an animated `rotate` replaces its `rotate`.
- Shaders are compiled by the page, so a refusal comes back a moment after the layer is made. With no page open
  nothing is compiled and a bad shader is not found.

### Not yet supported

Refused with "not in the Design Center yet": mesh layers and meshes, canvas assets, cube maps, video layers, scene
files (`scene`, `edit`), hosting another client's layer (`host`, `unhost`), and the shared-memory, slot, part and
transform operations (`shm`, `slot`, `part`, `transform`, `repeat`). Compressed (etc2) assets are refused with a
reason. The `map` target is accepted and costed but not drawn on the page.

## Designing a cluster

1. Copy `apps/woodr_cluster` to a new folder (change `id`, `title` and `loggingId` in `app.json`). `theme.js` holds the
   layout, the colours and the four shaders; `main.js` reads the car and turns each new value into one small message.
2. Run it:

```
node tools/design-center/server.js --app woodr_cluster
```

3. Open http://127.0.0.1:8090, open the app's Settings on the centre screen and switch on "Show my cluster" (the
   starter draws nothing until you do). In the left panel, set Manual signals (rpm, speed, gear) and watch the needles.
   Edit `theme.js` and save: the app restarts and the cluster follows.
   To run the starter beside another centre-screen app, use `--hud woodr_cluster`.
4. Turn on **Car guides** (left panel) to mark what the car owns: BMW's bottom strip (y 646 and below) with the gear
   letter and the belt lamp in it, the PARK lamp, and what the driver camera hides.
5. Read **What the apps cost**: per app, messages a second, bytes a second and pixel bytes uploaded, against the shared
   link budget of about 5,000 KB/s (the map shares it). A shader theme should show a handful of messages and no pixels.

Rules the starter keeps, and yours should: nothing below y 646, fewer than 16 distinct shaders (the cluster compiles
a new shader in one frame), one animation per new value and nothing per frame, and read-only signals.

## Car checks still needed

Everything in the cluster pane is unchecked against the car until these are done at the car:

- a shader compiles and draws on the cluster's GPU as it does in the browser (precision, `#version`, loops);
- the `v_uv` and `rotate` directions and the needle pivot match the real panel;
- the animated needle keeps up (the renderer plays the animations by itself) and the car's own cluster picture and
  the gear, PARK and belt lamps still show;
- colours and brightness against a straight photo of the real cluster;
- how many shaders and how big a theme the cluster takes before it restarts, and the real upload budget with the map.

## Test cards

`node tools/design-center/testcard.js <pipe>` draws a grid, colour bars, text sizes and moving bars (10, 20 and 30
updates a second) on the HUD and the cluster; the server prints the pipe to use when it starts. With no pipe it
uses the car's own renderer, for the calibration session.

## How it fits together

- `server.js` starts the kit's emulator twice (centre-screen app on port+1, HUD app on port+2), the stand-in on a
  named pipe (Windows) or Unix socket, and serves `web/design-center/` with its WebSocket `/dc`.
- `shim.js` is loaded into the apps (`NODE_OPTIONS`): their cluster client's car path goes to the stand-in.
- Both apps share `preview/design-center/shm/` as the head unit's `/dev/shm/woody` (`WOODY_SHM`).
- The page's signals and steering-wheel buttons go to both apps, as the car sends them.
- Kit edits needed for this: [KIT-CHANGES.md](KIT-CHANGES.md).

## Tests

```
for t in tools/design-center/test/*.test.js; do node $t || break; done
```
