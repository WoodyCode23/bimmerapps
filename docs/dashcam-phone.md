# Dashcam: send clips to my phone

Status: written and tested on a PC only. Nothing here has been run on the car yet (see "Still to check at the car").

The Dashcam app (`apps/woodr_dashcam`, version 0.5.0 and later) can open a small web page for a few minutes, so an
iPhone can list the clips on the car and on the USB stick and save them as MP4 files into its own storage.

## Using it at the car

1. Connect the phone by wireless CarPlay. The phone has to be on the car's own Wi-Fi (the one wireless CarPlay
   uses). On a home Wi-Fi or a phone hotspot the head unit accepts nothing incoming, so then there is no page.
2. In Dashcam press "Send clips to my phone" (the page button on the app's screen, or the switch of the same
   name in Dashcam's settings; the switch turns itself off again). A second press closes the page.
3. The centre screen shows an address, like `http://172.16.222.97:9877`, and a 6 digit code. The address is the
   one the app really listens on. If another app already holds a port, the next one is used and the screen says so
   (the ports are 9877, 9874 and 9871; Home Assistant's set-up page uses the same ones while it is open).
4. In Safari on the phone open the address, type the code, press Open.
5. Each clip has its date and time, length, size, a thumbnail, and a "Highlight" tag when it is one. "Download
   MP4" saves it (Safari asks, then it is in Files, Downloads; from there Share, Save Video puts it in Photos).
   "Play" plays it in the page. "Select" boxes with "Download selected" save several, one after another.
6. The page closes by itself after 10 minutes, and stays open while a clip is being prepared or sent. After the
   page has closed, press the button again for a new code.

## What it does and does not do

- It lists clips from the clip keeper's folder, the stock recorder's folder and `DriveRecorder/` on the USB stick,
  one entry per clip, newest first. It never opens `Metadata.json` (that holds the VIN and GPS).
- It only reads. The page cannot delete or change a clip or a setting; the server answers GET, HEAD and the one
  login POST, and nothing else.
- iPhones do not play or save a bare MPEG-TS file, so each clip is rewrapped to MP4 without re-encoding (H.264 is
  kept as is; the clips have no audio). The rewrapper is `ts_remux.js` and `h264_cavlc.js` from
  chyiz/idrive7-dashcam-sender, GPL-3.0-only, unchanged (see NOTICE.md). It also trims the 0xFF padding BMW's
  muxer leaves in the last NAL of each frame, which Apple's decoder rejects.
- The rewrap runs in the app's own process in small steps (a `setImmediate` between each 256 KB), so the screen
  keeps being drawn. One clip is rewrapped at a time; a second one waits; a crowd is told the car is busy.
- The MP4 is never written to the car's flash. The rewrapper only writes to a file path, so the file goes in
  `/dev/shm/woody/dashcam.phone/` (RAM, mode 0700): one file at a time, a clip whose `.ts` is over 200 MB is
  refused, the file is removed when another clip is asked for, after 5 idle minutes, when the page closes and at the
  app's exit, and the folder is emptied when the app starts. That file is why the page can give a true
  Content-Length and answer Range requests, which Safari's player needs. A 40 s clip is about 91 MB of RAM while it
  is being sent.

## Security, and its limit

- Every address except the bare login page needs the code. The code is 6 random digits, shown only on the car's
  screen, compared in constant time, and never put in a URL. After it is entered the phone gets a random session
  cookie (HttpOnly, SameSite=Strict) that lives only until the page closes.
- 5 wrong codes inside a minute close the page for good: it has to be opened again from the car, with a new code.
- It listens on the wireless CarPlay address only, never on every interface.
- It is plain HTTP, because that is what exists on the car's own Wi-Fi. Someone else on that Wi-Fi who can see the
  traffic could read the code and the video while the page is open. The code, the 10 minute limit and the
  lock-out are the protection; do not leave it open.

## Limits

- Phone on the car's Wi-Fi through wireless CarPlay only. Not tested with wired CarPlay or Android.
- Clips over about 85 s (200 MB) are refused.
- Nothing on the car has been run yet.

## Still to check at the car

1. Parked, with the phone on wireless CarPlay: open the page, enter the code, download one clip, and play it in
   Photos (Files, then Share, Save Video). This is the first real test of everything below.
2. Measure how long a 40 s clip takes to rewrap, and whether the car's screen stays responsive while it does (touch
   the screen, watch the clock and the Dashcam status).
3. Whether Apple's decoder accepts the rewrapped video in Photos without a "cannot play" message (the 0xFF trimming
   is the part that matters).
4. `df /dev/shm` on the unit: how much RAM disk there is, and that a 91 MB file fits next to what the other apps
   keep there. Watch the app's memory (the 214 MB limit) during a rewrap and a download.
5. That the port is free while Home Assistant's set-up page is closed, and that the fallback to the next port works
   when it is open.
6. Playing inline ("Play") in Safari, including seeking (Range requests).
7. A clip from the USB stick, and one from the keeper's folder and the stock folder, each listed once.
8. That a recording in progress is not disturbed: do a download while the loop is saving clips.
9. That the page closes by itself after 10 minutes, after wrong codes, and when the button is pressed again, and
   that the temporary file is gone from `/dev/shm/woody/dashcam.phone/` each time.
10. Whether the thumbnails load, and the date and time shown match the car's clock.
