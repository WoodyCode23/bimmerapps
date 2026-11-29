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
| `--hud <id>` | the app drawing on the HUD and cluster beside it (default `woodr_hud`) |
| `--port <n>` | the page's port (default 8090); the two emulators use the next two |
| `--no-apps` | the page and the stand-in only, no emulators (tests, or apps started by hand) |

Needs Node 22 or newer (for its WebSocket) and Python 3 (found with `py -3` on Windows, or set `EMU_PYTHON`). Nothing is fetched and
nothing listens beyond 127.0.0.1. Nothing here talks to the car.

## What is exact and what is a stand-in

- **Centre screen: exact.** It is the kit's emulator (`kit/tools/emu.js`), drawn with the car's own draw engine.
- **Cluster and HUD: a stand-in** (`cluster-service.js`), written from the cluster renderer's published protocol:
  the same layers, stacking, sizes, frame caps, upload budget (5,000 KB/s) and the stock HMI's pop-ups (a switch on
  the page). Image layers only, so far; other kinds are refused with "not in the Design Center yet".
- **Uncalibrated:** until the calibration session at the car, the cluster behind the layers is a placeholder picture
  and the HUD's windscreen look is a guess. Both panes say so.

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
