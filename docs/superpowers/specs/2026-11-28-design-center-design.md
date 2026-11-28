# Design Center: the car's three screens on the PC

Status: design, waiting for Ryan's approval. Written 2026-11-28.

## Why

Ryan wants to design and test apps, HUD looks and custom instrument clusters from his PC, and only go to the car to
confirm. Sitting in the car for every change is slow, and the HUD and cluster previews made so far "acted way
differently than when they were on the car". The designs and the software stay free and open source; custom one-off
designs for someone's car, and help setting them up, may be paid work later.

Success: a design that looks right in the Design Center looks the same on the car, closely enough that a trip to the
car is a final check and not a debugging session.

## What it is

One page in a browser on the PC, served from this repository, showing the car's three displays at once, each at its
real size and live as files are saved:

- **Centre screen** (1920 x 720): the app as the car draws it.
- **Instrument cluster** (the "panel", 1920 x 720 drawn area; layers stop at y 646 on the car): our layers over a
  picture of the stock cluster.
- **Head-up display** (800 x 480; only the window x 120..690, y 100..378 is visible on the glass): our layers as
  they appear on the windscreen.

Our apps run unchanged against it: the same Node code that runs on the head unit, talking to the same two renderers
through stand-ins on the PC. A shared panel drives the vehicle signals (speed, revs, gear, temperatures, the existing
demo drive) and each app's settings, so all three screens react to the same drive.

Assumption to confirm with Ryan: "console" in his request means the instrument cluster behind the wheel, not the
centre console. The design below reads it that way.

## Goals

1. The centre screen is exact: it uses the kit's live emulator (`kit/tools/emu.js`), which already draws with the
   car's own draw engine compiled to WebAssembly (frames within 3 of 255 per colour of the car's).
2. The cluster and the HUD follow the cluster renderer's own documented rules (cluster-render PROTOCOL.md, version 1)
   closely enough that layout, stacking, size, smoothing, update rate and what is visible match the car.
3. The HUD pane shows what the windscreen shows: black is see-through, light adds up, colours and brightness as
   measured on Ryan's car, and only the visible window.
4. Every difference between the Design Center and the car is measured against the car (approach C) and either
   fixed or written down.
5. It runs on Ryan's Windows PC with Node and a browser, on 127.0.0.1 only.

## Non-goals

- BMW's own screens: the HMI's menus, pop-ups and settings, and the stock cluster's gauges, are pictures (photos
  or captures from his car), not live. The stock pop-ups that take the HUD from us ("yield") are a switch on the
  panel.
- The car's speed: frame times are the PC's. Frame rate is checked on the car.
- RAMSES scene files (`scene` op) and hosting other targets, in the first version (see Phases).
- iDrive 8 (RAMSES 27) cars.
- Diagnostics and other car services: as in the kit's emulator, nothing answers them.

## Anti-goals

- No BMW file in the repository or on the PC beyond what Ryan captures from his own car for his own use, and none
  of those published. The real cluster renderer needs BMW's libraries, so it is not run on the PC (approach B).
- Nothing about the car changes to make testing easier: read-only toward the car's modules, installs on Ryan's word,
  parked only.
- No cluster design is shown or shared that hides the speedometer or the warning lights.

## Approaches considered

- **A. Extend the kit's emulator with a cluster pane and a HUD pane** (chosen). Write the PC side of the cluster
  renderer's socket ourselves, from its published protocol, and composite the layers in the browser by its rules,
  over pictures from Ryan's car. Close, not exact; it improves as it is calibrated.
- **B. Run the real cluster renderer on the PC** (not chosen). Exact, but it needs the head unit's own RAMSES and
  BMW libraries, which cannot be shipped and would take weeks to host.
- **C. The car as the reference** (chosen, with A). Push a design to the car over Tailscale (Link 0.2.0, once Ryan
  has set it up and approved the PC's SSH key), look at the cluster and HUD, ideally capture them straight from the
  head unit, and tune A until the two agree. Ryan plugs in a battery maintainer and puts the car in diagnostic mode
  for these sessions, so nobody has to sit in it.

## How it fits together

```
 apps/<id> (unchanged) ──▶ the kit's head-unit stand-in (kit/tools/hu-stub.js)
     │  centre screen: mgu-render protocol          │  cluster + HUD: cluster-render protocol (v1)
     ▼                                                ▼
 kit/tools/emu.js (as it is)                    tools/design-center: our cluster-render stand-in
     │  WebSocket                                     │  WebSocket
     ▼                                                ▼
 browser: gfx.c as WebAssembly, centre screen    browser: WebGL compositor, cluster and HUD panes
                    └──────── one page: three screens + the shared signals/settings panel ────────┘
```

- **Where the code lives:** in `tools/design-center/` and `web/design-center/`, outside `kit/`. The kit is a squashed
  copy of cauliflowermossgrape/idrive7-apps and is updated from it; our additions must not be overwritten by, or
  block, those updates. Where the kit needs a hook (a second socket in the head-unit stand-in, a second WebSocket in
  the page), prefer wrapping or requiring the kit's modules over editing them; any edit to a kit file is kept small
  and listed so it can be offered upstream.
- **How apps reach the stand-in:** our apps open the cluster renderer with `new ClusterRender(APP_ID)` and its
  default path `/dev/shm/cluster-render/render.sock` (cluster_render_client.js, MPL-2.0, a copy in each app). On the
  PC the stand-in listens on a local socket or named pipe and the app is pointed at it without changing the app's
  own code (for example by the head-unit stand-in mapping that path, or by an environment variable the client copy
  honours). The builder picks the mechanism.
- **What the stand-in implements first:** what our apps use today: `hello` (answered with the capabilities the
  service on the car reports), `layer` of kind `image`, `set`, `drop`, `F` frames (whole and partial rectangles),
  `status`, and the events the client waits for (`ready`, layer and target states, `budget`). The layer fields that
  matter for looks: `class`, `z`, `x`, `y`, `w`, `h`, `visible`, `opacity`, `rotate`, `sx`, `sy`, `px`, `py`,
  `sampling`, `fps`, `exclusive`, `yield`. Limits as on the car (64 layers per client, 96 in all, message size),
  refusals with the car's error texts.
- **Faithful timing:** each layer's `fps` cap and the upload budget (5,000 KB/s on Ryan's unit, cluster-render 0.6.4
  at last check; the stand-in uses the budget the protocol's `budget` event announces) are applied, so a layer that
  would update slowly on the car updates slowly here. This is what made our rev bar look different (it was capped at
  8 updates a second).
- **The HUD's look:** the HUD pane draws the layers, then a windscreen model: black transparent, an additive mix over
  a road picture, a brightness and colour curve, the visible window. The curve starts as a reasonable guess and is
  fitted from captures or photos of the car (approach C).
- **The cluster's look:** layers over a capture or photo of Ryan's stock cluster, with the stock HMI's areas that sit
  above our layers marked (where pop-ups and warnings appear) so a design can be checked against them.
- **Signals and settings:** one panel for all three screens, reusing the emulator's (manual sliders and the demo
  drive), so the HUD app's rev bar, the cluster and a centre-screen app see the same revs.

## Calibration against the car (approach C)

1. First, find out whether the head unit can hand us a picture of what it draws on the cluster and the HUD (for
   example a screenshot facility of the cluster renderer or of RAMSES). This is checked read-only on the car once
   Link is set up. If it can, captures from the car are the reference. If it cannot, the reference is phone photos
   taken from a fixed spot, and the comparison is by eye.
2. A short set of test cards (a grid, colour bars, text sizes, a moving bar at known rates) is drawn on the car and
   in the Design Center, and the differences are recorded: position, size, colour, brightness, smoothing, update
   rate.
3. The Design Center is tuned until the cards agree, and the remaining differences are listed on the page itself.

## Phases

1. Cluster-render stand-in with image layers, the cluster and HUD panes, the shared panel, and our HUD app, Launch
   and Screen Lab running in it. Test cards drawn.
2. Calibration session on the car (C): the capture question answered, the HUD windscreen model and the positions
   fitted.
3. Text and effect layers (`text`, `font`, `asset`, `effect`, `uniform`, `bind`), which custom clusters use.
4. Later, if wanted: video layers, canvases, mesh layers, scene files.

## Testing

- The stand-in is tested with the real cluster_render_client.js against the protocol's documented answers and
  refusals.
- Each phase ends with the same test cards drawn in the Design Center and, from phase 2, on the car, and a recorded
  comparison.
- Our apps' existing tests keep passing; the kit's emulator keeps working on its own.

## Decisions made after the builder check (my calls, for Ryan to overrule)

1. **Several apps at once, as in the car.** Ryan asked for the screens "all behaving exactly how they do in the
   car", where the HUD app runs beside whatever is on the centre screen. So the Design Center runs more than one app:
   phase 1 runs the HUD app together with one centre-screen app of the user's choice, each as its own process, with
   a shared folder standing in for the head unit's `/dev/shm/woody` (the HUD menu lists the other running apps'
   settings through it, as on the car). The cluster stand-in is a multi-client service from the start, with the
   stacking rules (`class`, `z`, `exclusive`) between clients; `contend`/`yield` arbitration against the stock HMI is
   a panel switch, not a model of BMW's HMI.
2. **Steering-wheel input.** The panel gets the wheel's menu button, roller up, roller down and roller press, with
   keys for each, delivered to the apps the way the head-unit stand-in delivers the car's other inputs. With the
   wheel gate setting on, the panel shows whether the gate would hold them (from the gate files in the shared folder).
3. **Before any car data exists, placeholders.** A neutral stock-cluster picture, a gradient road behind the HUD and
   a guessed windscreen curve, with both panes labelled "uncalibrated" until phase 2 replaces them with Ryan's.
4. **What the stand-in says it supports.** Until the car is read (phase 2: the `hello` and `status` answers of the
   cluster renderer on Ryan's unit, read-only over Link), it answers as the version our apps' newest client copy was
   written for, with the iDrive 7 targets `panel`, `hud` and `map`, the 5,000 KB/s budget and no phase-3 features.
   After phase 2 it answers exactly as the car's does, and that answer is kept in the repository as the reference.
5. **One client version.** The stand-in is tested against the newest `cluster_render_client.js` in this repository
   (the HUD app's). Apps carrying an older copy (Screen Lab, Dev HUD) get the newest copy as part of phase 1.
6. **Phase-1 pass bar.** Layout is exact to the protocol's rules: position, size, stacking, visibility, the visible
   HUD window, update rates and the budget. Colour and brightness are judged from phase 2, against the car.
7. **A small edit to `kit/tools/emu.js` is allowed** where wrapping cannot work (it starts its server when loaded and
   exports nothing): for example exporting its server and signal state, or taking the extra socket from an
   environment variable. Every kit edit is listed in `tools/design-center/KIT-CHANGES.md` to offer upstream.

## What is left to the builder

The code structure inside `tools/design-center/` and `web/design-center/`, the socket mechanism on Windows, the
WebGL details, the page's layout, and the exact form of the test cards.
