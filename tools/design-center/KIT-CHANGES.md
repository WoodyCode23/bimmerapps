# Changes to the kit made for the Design Center

The kit (`kit/`) is a copy of cauliflowermossgrape/idrive7-apps's and is updated from it. These are the only edits
the Design Center needs in it. Each is small, changes nothing on the car, and is worth offering upstream.

| File | Edit | Why | Offer upstream |
|---|---|---|---|
| `kit/tools/emu.js` | On Windows the renderer's socket is a named pipe (`\\.\pipe\mgu-emu-<pid>`) | A path in the temp folder cannot be listened on with Node on Windows (`listen EACCES`) | yes |
| `kit/tools/emu.js` | The build runs `EMU_PYTHON` (default `python3`) and adds `--preview-only` when `EMU_PREVIEW_ONLY` is set | On Windows `python3` is often only the Store's stand-in; the emulator does not need BMW's oap-sdk | yes |
| `kit/tools/emu.js` | Page message `{t:'feed', iface, field, value}` is handed to the app's stub | Any vehicle signal from the page, e.g. the steering wheel's buttons | yes |
| `kit/tools/hu-stub.js` | IPC message `{t:'feed', ...}` calls `hu.feed(iface, field, value)` | The other half of the line above | yes |
| `kit/runtime/renderd.js` | `isSocket` counts a Windows named pipe as a socket | A pipe has no `stat`; without this the app never connects to the emulator on Windows | yes |
| `kit/tools/hu-stub.js` | With `EMU_CAR_RATES` set, manual signals come at the rates measured on a G80: engine speed 9 to 14 a second, unevenly, road speed about 55 | An app that looks smooth at an even 20 a second may not on the car | yes |
| `kit/tools/emu.js`, `kit/tools/hu-stub.js` | A `sigpause` message (`ms`, at most 60000) stops the manual signals for that long | How an app looks when the car's signals stop |
