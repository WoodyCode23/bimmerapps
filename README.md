# BimmerApps

Apps for a 2022 BMW G80 M3 (iDrive 7 / MGU), installed over Wi-Fi from the
[MGU Store](https://github.com/robertnisipeanu/mgu-store).

| App | What it does |
|---|---|
| `woodr_launch` | Launch: a drag-strip style timer with a countdown tree, a full timeslip, a history, and a data log of every run (speed, revs, gear, pull, an estimate of wheelspin). Shows on the centre screen, the head-up display and the instrument cluster, with a whole-cluster view. Read-only. Closed courses and private land only |
| `woodr_dashcam` | Dashcam: the car's own drive recorder as a loop dash cam, clips kept on the car and copied to a USB stick, highlights that are never removed to make room, and a code-protected page to send clips to an iPhone on wireless CarPlay (see [docs/dashcam-phone.md](docs/dashcam-phone.md)) |
| `woodr_hud` | HUD: a menu on the head-up display worked from the steering wheel, a rev bar with a shift point, and the song that is playing |
| `woodr_diag` | Diagnostics: fault memory and live values, read-only |
| `woodr_link` | Link: the car on your own Tailscale network, locked down, with SSH from your own devices when you turn it on |
| `woodr_warmhud` | Warm-Up HUD: warm-up on the head-up display (oil, then the gearbox, then the tyres), then it turns itself off. With HUD, the rev bar's red starts lower while the oil is cold |
| `woodr_ambient` | Ambient Studio: your ambient light, built on the car's own colours and brightness |
| `woodr_hass` | Home Assistant, both ways, through [Car Relay](https://github.com/WoodyCode23/car-relay): your own tiles on the centre screen (doors, locks, lights, scenes, any service you choose), the doorbell camera on the cluster, and the car's readings as sensors in Home Assistant. Set up from your phone by QR while it is on wireless CarPlay, or on the car's own keyboard; no Home Assistant token on the car |

Developer tools, for working on the car and on apps:

| App | What it does |
|---|---|
| `woodr_screenlab` | Screen Lab: calibration grids for the HUD, instrument cluster and centre screen, with BMW's keep-out areas |
| `woodr_inputlab` | Input Lab: which steering-wheel, stalk, console and gesture inputs the head unit sees, live |
| `woodr_devhud` | Dev HUD: progress on the head-up display while you work on the car (Store installs, the battery's charge, the network) |
| `woodr_drivelog` | Drive Log: a second-by-second record of every drive, to line up with the dash cam or a tune |

Retired on 2026-11-16 and still in the history: `woodr_vitals` and `woodr_live` (Warm-Up HUD, HUD and Diagnostics cover them) and `woodr_ambientlab` (Ambient Studio is what it became).

## Dashcam Studio

`web/studio` is an editor for the dash cam's clips that runs in a browser, on a computer or a phone. Open the folder
(or the USB stick) the clips are on, cut the parts you want, and it makes a finished video with the speed on it,
your own music, and ready-made shapes for posting: a single moment, a montage cut to the music's beat, or a
launch with its lights and timeslip from Launch's data log. Nothing is uploaded: the page reads the files on
your device and connects to nothing.

Try it from a copy of this repository: `tools\serve_studio_web.cmd` on Windows, or serve `web/studio` with any
local web server, and open it in Chrome or Edge. Its rules for what an edit is live in `components/studio-core`.
Tested with one car's clips and in Edge; other browsers fall back to a plainer export.

## Marking what you see (needs extra hardware)

The HUD has a small bar and a few menu rows for saying what is on the road: "I see: police", "fire engine",
"ambulance" or "other", sent with one roll and a press of the steering wheel roller, with a minute to take it
back. It can also mark what an alert really turned out to be. Those rows and the bar only appear when the
hardware below is there and answering. Without it the HUD is unchanged.

What it needs, beyond the car:

- **A Scout box in the car.** Mine is a Raspberry Pi 3B+ with its own Wi-Fi and Bluetooth radio and a GPS
  receiver, powered from the car. It listens to the radios near the car and keeps the record; the car only
  sends it the choice you made.
- **A network both can reach.** The car and the box join the same phone hotspot (or home Wi-Fi in the garage).
- **The Scout car app**, which talks to the box. The HUD never talks to it directly.
- **The wheel gate** (`components/woodr-wheelgate`), so the roller press belongs to the HUD while the bar is up.

The Scout box's software and its car app are not in this repository. Contact me for more info: the contact
section at [bimmerapps.com](https://bimmerapps.com/#contact).

## Install
MGU Store → Settings → Add source → `WoodyCode23/bimmerapps` → channel `branch:main` → Check now.

The apps need the GPU renderer (`idrive7-renderd`) and controller gate (`mgu-inputgate`). Those
are not shipped here: install anything from `cauliflowermossgrape/idrive7-apps` first, which
brings them.

## Helper components
Three of the apps lean on a small service or library that runs outside the app sandbox. These are in
`components/` with their source. The Store does not install them: they are a root step, by hand, with the car
parked, for people who are comfortable with a shell on the head unit. `node tools/pack_component.js components/<id>`
makes the package.

| Component | For | Without it |
|---|---|---|
| `woodr-dashrec` | Dashcam: continuous recording, one minute files cut from the camera stream with nothing missing between them (needs `woodr-dashkeep`; not yet tried on a car) | Dashcam saves clips instead, with a short gap between them |
| `woodr-dashkeep` | Dashcam: keeps clips on the car and clears the oldest when its space is used | Dashcam still saves clips and copies them to a stick |
| `woodr-link` | Link: Tailscale's daemon, held to the car policy. Installs from the Store as the tool "Woody Link service" | Link shows that its service is missing |
| `woodr-wheelgate` | HUD: keeps the wheel's menu button and roller from opening the car's own list while HUD's menu is up. Installs from the Store as the tool "Wheel gate", beside the stock controller gate | HUD works; the car's list opens alongside it |

Installing one (done this way for `woodr-dashkeep` on one car; the other two have only been placed by hand):

1. On a computer: `node tools/pack_component.js components/woodr-dashkeep` makes a `.tgz` holding the component's
   description (each file with its checksum), its files and its service units.
2. Copy the `.tgz` to the head unit, into any writable folder under `/var/opt`.
3. As root on the head unit, with the car parked: `sh /var/opt/mgu-deploy/mgu-deploy.sh check --artifact <path>.tgz`
   shows what it would touch; then the same with `install --artifact <path>.tgz --yes`. This needs the MGU Store's
   deploy tool on the unit.
4. Do not start, stop or restart the new service by hand afterwards. The deploy tool hands it to the head unit's
   recovery manager, which reads its list only at boot; starting a listed service by hand reset the head unit once.
   It runs from the next head-unit start.

The wheel gate is not installed this way: its own README has the steps.

Everything here has been developed and tested on a single vehicle. Read the code before you run it on yours.

## Develop
```
python kit/tools/build.py <app_id> --preview-only
node kit/tools/preview.js dist/<app_id> out wait=6 render      # PNG frames, no car needed
python kit/tools/build.py <app_id>                             # needs oap-sdk/ from your own car
```
Bump `version` in the app's `app.json` on every change you want the car to pick up.

**Design Center:** `node tools/design-center/server.js --app <app_id>`, then open http://127.0.0.1:8090: the centre screen,
the instrument cluster and the head-up display side by side, with the HUD app running beside the app, signals and
the steering wheel on a panel. The centre screen is exact; the cluster and HUD are a stand-in, not yet calibrated
against the car. See [tools/design-center](tools/design-center/README.md).

Apps run on Node 8.16: no `?.`, `??`, object spread or `Array.flat`.

## Kit
`kit/` comes from [cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps)
as a git subtree, plus one change: `app.json` `"internet": true` now sets `package.json`
`"mguInternet": true`, which mgu-uplink needs before it lets an app online. To update:
```
git subtree pull --prefix=kit --squash <path-or-url-to-idrive7-apps> <branch-with-kit-split>
```
BMW's oap-sdk is never committed (`oap-sdk/` is ignored); the head unit supplies it at build time.

Licences: our own apps, components, tools and docs are open source under the GNU General Public License, version 3
or later (GPL-3.0-or-later): use, study, change and share them, and share what you build on them the same way. `kit/` and
anything copied from other projects keep their original licences. See [NOTICE.md](NOTICE.md) and [LICENSE](LICENSE).
