# La Langosta de Amor con Pedales

A small Zwift/TrainerRoad-style workout player. Build structured cycling workouts, see the workout on screen while riding, read live power/cadence from an SRAM AXS power meter and heart rate from a Garmin strap over Bluetooth, and record how closely the ride tracked the targets.

## Run

```sh
python3 -m http.server 8765
# then open http://localhost:8765 in Chrome
```

Chrome (or Edge) is required for Web Bluetooth. `http://localhost` counts as a secure context. The Simulator works in any browser.

## Use

1. **Workouts** — pick a starter or build one. Targets can be `% FTP`, absolute `W`, a range (`% FTP` or `W`), a ramp (`100 → 150 W` over the block), or a free ride (no target).
2. **Difficulty** — `−5%` / `+5%` in the editor scales every power target in the workout (saved with it). Free-ride blocks are never scaled. The same buttons on the ride screen adjust the live ride: finished intervals keep their targets, the current and later ones rescale.
3. **Ride** — connect the power meter (spin the crank to wake it; close the SRAM AXS app, the meter takes one BLE connection), connect the Garmin HR strap, Start. Or hit **Use simulator** to ride with no hardware.
4. **Dashboard** — current interval, target, time left, 3-second power (color-coded against target), interval average, heart rate, cadence, live workout profile with actual-power trace.
5. **Summary** — overall average power, normalized power, intensity factor, TSS, time in the ±5% band, per-interval compliance (avg vs target, ±5% and ±10% time in band, HR, cadence), Export TCX (upload to Garmin Connect / Strava) and JSON.
6. **History** — saved rides in localStorage.

## Hardware notes

| Device | Service | Use |
|---|---|---|
| SRAM AXS power meter | BLE Cycling Power `0x1818` / `0x2A63` | power + crank-rev cadence |
| Garmin HR strap | BLE Heart Rate `0x180D` / `0x2A37` | heart rate |
| Garmin Edge 830 | — | optional; if it records too, pair the meter to it over **ANT+** (the app holds the BLE link) |
| InsideRide E-Motion rollers | BLE FTMS `0x1826` | **v2** — erg control via a power-match loop against SRAM-measured power |

## Tests

```sh
node tests/run.mjs          # 41 fixture tests: BLE parsers, cadence, expansion, engine, compliance, TCX
python3 tests/e2e.py        # needs the server on :8765 and Chrome; screenshots -> tests/screens/
```

## Layout

- `js/workouts.js` — model (`target` kinds, sets, difficulty), storage, expansion to flat segments
- `js/session.js` — ride engine: clock, pause/skip, 3s power, 1 Hz samples, live difficulty, compliance math
- `js/ble.js` — packet parsers, Web Bluetooth connections, simulator source
- `js/ride-ui.js` — connect screen + live dashboard
- `js/editor.js` — workout builder
- `js/history.js` — history + summary + exports
- `js/ui.js` — formatting, colors, profile SVG
- `js/export.js` — TCX builder
- `js/log.js` — structured JSONL event log (downloadable from the top bar)
