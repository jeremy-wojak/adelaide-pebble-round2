# Adelaide Metro Watchface for Pebble Round 2 (`gabbro`)

A custom Pebble Round 2 (`gabbro`, 260×260 64-color e-paper) watchface displaying:

- **Outer Circular Time Ring:** Customizable colored dots orbiting the 260×260 perimeter for the current hour and minute hands, plus subtle 12-hour markers.
- **Digital Clock, Date & Weather:** Adelaide weather via Open-Meteo (`bom_access_global` Australian BOM model, polled every 30 min).
- **Context-Aware Real-Time Adelaide Metro Departures:** Automatically selects the right stop, routes, and walk time based on day-of-week, time window, and optional Home/Work phone GPS geofencing, merging static GTFS timetables with live **GTFS-Realtime** delays, cancellations, and service alerts.
- **In-App Settings Webview:** Configure your home server URL, Home/Work geofences, dynamic priority-ordered transit rules, stop search, route filters, walk/sprint margins, outer dot colors, theme, and polling intervals right inside the Pebble mobile app.

---

## Repository Layout

- `server/` — Dockerized Node.js 22 Adelaide Metro GTFS Static + GTFS-Realtime proxy (`node:sqlite`, Express, `gtfs-realtime-bindings`).
- `watchface/` — Pebble Round 2 Alloy JS watchface + PebbleKit JS companion (`src/embeddedjs/`, `src/pkjs/`).

---

## 1. Deploy the Adelaide Metro Proxy on Your Home Server (Docker)

```bash
cd server
cp .env.example .env
# Optional: set API_TOKEN=... in .env if exposing publicly
docker compose up -d --build
```

Verify the server is synced and healthy:

```bash
curl http://localhost:3080/api/health
```

The first startup downloads `google_transit.zip` (~18 MB) into the persistent `adelaide_gtfs_data` Docker volume (`/data/gtfs.sqlite`) and checks `version.txt` every 6 hours for timetable updates. Live GTFS-RT `trip_updates` are cached for 60 seconds and `service_alerts` for 5 minutes.

### Exposing to Your Phone Securely

Your phone needs to reach the proxy while commuting away from home Wi-Fi:

- **Tailscale (recommended):** Enable Tailscale on your home server and phone (using Tailscale Serve/Funnel HTTPS `https://<machine>.<tailnet>.ts.net` or private tailnet HTTP).
- **Cloudflare Tunnel / Reverse Proxy:** Point `https://metro.yourdomain.com` at `http://127.0.0.1:3080` behind Caddy/Nginx/Traefik. Set `API_TOKEN` in `server/.env` if the endpoint is public on the internet.

> **iOS / Android Note:** Modern iOS/Android WebViews strongly prefer **HTTPS** (especially for external URLs). Using Tailscale Serve/Funnel or a reverse proxy with TLS ensures both `fetch()` in PebbleKit JS and live stop search inside the Pebble app settings page work reliably on cellular data.

---

## 2. Build & Install the Watchface on Pebble Round 2

### Prerequisites

- Pebble CLI (`pebble-tool`) + latest Pebble SDK (`4.44+` with `gabbro` Alloy support)
- Node.js 22+

### Bundle Settings UI & Build `.pbw`

```bash
cd watchface
node scripts/bundle-config.js
pebble build
```

This produces `watchface/build/watchface.pbw`.

### Sideload to Your Pebble Round 2

1. Open the Pebble mobile app → **Devices** → tap the `...` menu on your Pebble Round 2 → enable **Developer Connection** (note the Phone IP shown).
2. Install over Wi-Fi:
   ```bash
   pebble install --phone <YOUR_PHONE_IP>
   ```
   *(Or sign in with `pebble login` and run `pebble install --cloudpebble`, or share `watchface/build/watchface.pbw` directly to your phone and open it with the Pebble app.)*

### Test Locally in the `gabbro` Emulator

```bash
pebble install --emulator gabbro
pebble logs --emulator gabbro
```

---

## 3. Configure in the Pebble Mobile App

Tap the **Settings (gear)** icon next to the watchface in the Pebble app:

1. **Home Server Connection:** Enter your proxy URL (e.g. `https://metro.yourdomain.com`), optional `API_TOKEN`, and tap **Test Connection**.
2. **Home & Work Geofencing:** Enable GPS rules, stand at Home/Work and tap **Use Current GPS**, or adjust coordinates and radius manually. Leave **Fallback to Time Window if No GPS** enabled so schedules still work indoors/without GPS.
3. **Transit Rules (Top Match Wins):** Pre-seeded with your 4 Adelaide Metro defaults (editable, reorderable, or add/remove rules):
   1. **Adel -> Work** (`Mon–Fri 06:00–09:30`, not at work): Stop `16490` (Adelaide Railway Station), routes `OUTHA,PTDOCK,GRNG,OSBORN`, `15m` walk.
   2. **St Clair -> City** (`Mon–Fri 15:00–19:30`, at work): Stop `18683` (St Clair Station platform to City), routes `OUTHA,PTDOCK,OSBORN`, `7m` walk.
   3. **178 Out** (`Tue & Thu`, at home): Stop `13231` (Stop 2 North Tce NW side), routes `178,178M,178S`, `4m` walk.
   4. **Stop 2 -> City** (`All days`, at home): Stop `13214` (Stop 2 North Tce SE side), all routes, `4m` walk.
4. **Display & Outer Time Dots:** Choose Dark/Light theme, hour & minute outer dot colors (from the Pebble 64-color palette), and departure display mode (`Both`, `Leave Countdown`, or `Clock Time`).

---

## 4. Running Tests

```bash
# Server unit & API integration tests
cd server && npm test

# Watchface PKJS rules & formatting tests
cd watchface && node --test test/*.test.js
```
