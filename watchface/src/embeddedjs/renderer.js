import Poco from "commodetto/Poco";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseHexColor(render, hex, fallbackR, fallbackG, fallbackB) {
  if (typeof hex === "string" && /^#?[0-9a-fA-F]{6}$/.test(hex)) {
    const clean = hex.charAt(0) === "#" ? hex.slice(1) : hex;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return render.makeColor(r, g, b);
  }
  return render.makeColor(fallbackR, fallbackG, fallbackB);
}

function formatClockTime(epochSec, use24h) {
  const d = new Date(epochSec * 1000);
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  if (use24h) {
    return `${h}:${m}`;
  }
  h = h % 12 || 12;
  return `${h}:${m}`;
}

function shortRouteBadge(render, route, font, maxWidth) {
  const text = String(route || "?");
  if (render.getTextWidth(text, font) <= maxWidth) return text;
  if (text === "PTDOCK") return "PTDK";
  if (text === "OSBORN") return "OSBN";
  if (text === "OUTHA") return "OUTH";
  if (text.length > 5) return text.slice(0, 5);
  return text;
}

export function createRenderer() {
  const render = new Poco(screen);

  const fonts = {
    time: new render.Font("Leco-Bold", 36),
    timeSmall: new render.Font("Leco-Bold", 32),
    bold18: new render.Font("Gothic-Bold", 18),
    bold14: new render.Font("Gothic-Bold", 14),
    reg14: new render.Font("Gothic-Regular", 14),
  };

  let palette = null;
  let lastThemeKey = "";

  function ensurePalette(prefs) {
    const key = `${prefs.theme}|${prefs.hourDotColor}|${prefs.minuteDotColor}`;
    if (palette && lastThemeKey === key) return palette;
    lastThemeKey = key;
    const isLight = prefs.theme === "light";

    palette = {
      isLight,
      bg: isLight ? render.makeColor(255, 255, 255) : render.makeColor(0, 0, 0),
      fg: isLight ? render.makeColor(0, 0, 0) : render.makeColor(255, 255, 255),
      muted: isLight ? render.makeColor(85, 85, 85) : render.makeColor(170, 170, 170),
      dim: isLight ? render.makeColor(170, 170, 170) : render.makeColor(85, 85, 85),
      divider: isLight ? render.makeColor(170, 170, 170) : render.makeColor(85, 85, 85),
      trainBadge: render.makeColor(0, 85, 170),
      busBadge: render.makeColor(85, 0, 170),
      badgeText: render.makeColor(255, 255, 255),
      ok: isLight ? render.makeColor(0, 170, 0) : render.makeColor(0, 255, 85),
      warn: isLight ? render.makeColor(170, 85, 0) : render.makeColor(255, 255, 0),
      bad: isLight ? render.makeColor(170, 0, 0) : render.makeColor(255, 0, 85),
      cyan: isLight ? render.makeColor(0, 170, 170) : render.makeColor(0, 255, 255),
      sun: render.makeColor(255, 170, 0),
      hourDot: parseHexColor(render, prefs.hourDotColor, 255, 85, 0),
      minuteDot: parseHexColor(render, prefs.minuteDotColor, 0, 255, 255),
    };
    return palette;
  }

  function drawWeatherIcon(x, y, code, c) {
    // Crisp 12x12 procedural vector weather icon
    if (code === 0 || code === 1) {
      // Sun / mostly clear
      render.drawCircle(c.sun, x + 6, y + 6, 4, 0, 360);
      render.drawLine(x + 6, y, x + 6, y + 1, c.sun, 1);
      render.drawLine(x + 6, y + 11, x + 6, y + 12, c.sun, 1);
      render.drawLine(x, y + 6, x + 1, y + 6, c.sun, 1);
      render.drawLine(x + 11, y + 6, x + 12, y + 6, c.sun, 1);
    } else if (code === 2 || code === 3 || code === 45 || code === 48) {
      // Cloudy / fog
      if (code === 2) {
        render.drawCircle(c.sun, x + 4, y + 5, 3, 0, 360);
      }
      render.drawRoundRect(x + 1, y + 5, 11, 6, c.muted, 3);
      render.drawCircle(c.muted, x + 5, y + 5, 3, 0, 360);
    } else if (code >= 95) {
      // Thunderstorm
      render.drawRoundRect(x + 1, y + 2, 11, 6, c.muted, 3);
      render.drawLine(x + 6, y + 8, x + 4, y + 11, c.warn, 2);
      render.drawLine(x + 5, y + 11, x + 8, y + 11, c.warn, 1);
    } else {
      // Rain / showers
      render.drawRoundRect(x + 1, y + 2, 11, 6, c.muted, 3);
      render.drawLine(x + 4, y + 9, x + 3, y + 12, c.cyan, 1);
      render.drawLine(x + 8, y + 9, x + 7, y + 12, c.cyan, 1);
    }
  }

  function drawOuterTimeRing(now, c) {
    const cx = (render.width / 2) | 0;
    const cy = (render.height / 2) | 0;
    const ringR = Math.min(cx, cy) - 8;

    // 12 subtle hour markers around perimeter
    for (let i = 0; i < 12; i++) {
      const rad = ((i * 30 - 90) * Math.PI) / 180;
      const mx = Math.round(cx + ringR * Math.cos(rad));
      const my = Math.round(cy + ringR * Math.sin(rad));
      const r = (i % 3 === 0) ? 2 : 1;
      render.drawCircle(c.dim, mx, my, r, 0, 360);
    }

    const hours = now.getHours() % 12;
    const minutes = now.getMinutes();

    const hourAngleRad = (((hours + minutes / 60) * 30 - 90) * Math.PI) / 180;
    const minAngleRad = ((minutes * 6 - 90) * Math.PI) / 180;

    const hx = Math.round(cx + ringR * Math.cos(hourAngleRad));
    const hy = Math.round(cy + ringR * Math.sin(hourAngleRad));
    const mx = Math.round(cx + ringR * Math.cos(minAngleRad));
    const my = Math.round(cy + ringR * Math.sin(minAngleRad));

    // Draw hour dot first (larger), then minute dot (with contrast ring if overlapping)
    render.drawCircle(c.hourDot, hx, hy, 6, 0, 360);
    const dx = hx - mx;
    const dy = hy - my;
    if (dx * dx + dy * dy < 144) {
      render.drawCircle(c.bg, mx, my, 5, 0, 360);
    }
    render.drawCircle(c.minuteDot, mx, my, 4, 0, 360);
  }

  function draw(state) {
    const now = state.now || new Date();
    const prefs = state.prefs;
    const c = ensurePalette(prefs);

    const w = render.width;
    const h = render.height;
    const uh = render.unobstructed.height || h;
    const compact = uh < 220;

    render.begin();
    render.fillRectangle(c.bg, 0, 0, w, h);

    // Always draw outer time dots on full screen rim
    drawOuterTimeRing(now, c);

    // 1. Top Cap: Date + Weather
    const dateY = compact ? 18 : 24;
    const dateStr = `${DAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
    const dateW = render.getTextWidth(dateStr, fonts.bold14);
    render.drawText(dateStr, fonts.bold14, c.muted, ((w - dateW) / 2) | 0, dateY);

    const weatherY = dateY + 17;
    if (state.weather && typeof state.weather.t === "number") {
      const wData = state.weather;
      const unit = wData.u || "C";
      let wText = `${Math.round(wData.t)}°${unit}`;
      if (typeof wData.lo === "number" && typeof wData.hi === "number") {
        wText += ` ${Math.round(wData.lo)}/${Math.round(wData.hi)}`;
      }
      if (typeof wData.pop === "number" && wData.pop > 0) {
        wText += ` ${Math.round(wData.pop)}%`;
      }
      const iconW = 15;
      const textW = render.getTextWidth(wText, fonts.reg14);
      const startX = ((w - (iconW + textW)) / 2) | 0;
      drawWeatherIcon(startX, weatherY + 2, Number(wData.c || 0), c);
      render.drawText(wText, fonts.reg14, c.fg, startX + iconW, weatherY);
    } else {
      const wWait = "Weather...";
      const ww = render.getTextWidth(wWait, fonts.reg14);
      render.drawText(wWait, fonts.reg14, c.dim, ((w - ww) / 2) | 0, weatherY);
    }

    // 2. Digital Clock Band
    let cursorY = weatherY + 19;
    if (prefs.showDigitalTime !== false) {
      let hr = now.getHours();
      let ampm = "";
      if (!prefs.use24h) {
        ampm = hr >= 12 ? "p" : "a";
        hr = hr % 12 || 12;
      }
      const hrStr = prefs.use24h ? String(hr).padStart(2, "0") : String(hr);
      const minStr = String(now.getMinutes()).padStart(2, "0");
      const timeStr = `${hrStr}:${minStr}`;
      const tFont = compact ? fonts.timeSmall : fonts.time;
      const tW = render.getTextWidth(timeStr, tFont);
      const amW = ampm ? render.getTextWidth(ampm, fonts.bold14) + 2 : 0;
      const tX = ((w - tW - amW) / 2) | 0;
      render.drawText(timeStr, tFont, c.fg, tX, cursorY);
      if (ampm) {
        render.drawText(ampm, fonts.bold14, c.muted, tX + tW + 2, cursorY + tFont.height - 18);
      }
      cursorY += tFont.height + 4;
    } else {
      cursorY += 6;
    }

    // 3. Divider + Active Rule Header
    render.drawLine(32, cursorY, w - 32, cursorY, c.divider, 1);
    cursorY += 4;

    const transit = state.transit;
    const ruleLabel = (transit && transit.rule) ? String(transit.rule) : "Adelaide Metro";
    const walkMin = transit && typeof transit.walkMin === "number" ? transit.walkMin : 0;
    const sprintMin = transit && typeof transit.sprintMin === "number" ? transit.sprintMin : 0;

    // Status dot color: green = live GPS+RT, cyan = live RT time-only, warn = scheduled/stale, bad = disconnected/err
    let dotColor = c.warn;
    if (!state.connected) {
      dotColor = c.bad;
    } else if (transit && transit.deps && transit.deps.some((d) => Boolean(d.l))) {
      dotColor = transit.src === "gps" ? c.ok : c.cyan;
    }

    const headerStr = walkMin > 0 ? `${ruleLabel} (${walkMin}m)` : ruleLabel;
    const headerW = render.getTextWidth(headerStr, fonts.bold14);
    const totalHdrW = headerW + 10;
    const hdrX = ((w - totalHdrW) / 2) | 0;
    render.drawCircle(dotColor, hdrX + 3, cursorY + 8, 3, 0, 360);
    render.drawText(headerStr, fonts.bold14, c.fg, hdrX + 10, cursorY);
    cursorY += 19;

    // 4. Departures Rows (up to 3 catchable services, computed live per minute)
    const nowEpoch = Math.floor(now.getTime() / 1000);
    const deps = [];
    if (transit && Array.isArray(transit.deps)) {
      for (let i = 0; i < transit.deps.length; i++) {
        const d = transit.deps[i];
        const depEpoch = Number(d.e || 0);
        const leaveMin = Math.floor((depEpoch - nowEpoch) / 60) - walkMin;
        const minThreshold = prefs.showHurry === false ? 0 : -sprintMin;
        if (depEpoch < nowEpoch - 30) continue;
        if (leaveMin < minThreshold) continue;
        deps.push({
          route: d.r,
          routeType: Number(d.t ?? 3),
          depEpoch,
          delaySec: Number(d.d || 0),
          live: Boolean(d.l),
          canceled: Boolean(d.c),
          leaveMin,
        });
        if (deps.length >= 3) break;
      }
    }

    if (deps.length === 0) {
      const msg = state.statusMsg ||
        (transit && transit.deps ? "No upcoming services" : "Open Pebble Settings");
      const mw = render.getTextWidth(msg, fonts.reg14);
      render.drawText(msg, fonts.reg14, c.muted, ((w - mw) / 2) | 0, cursorY + 18);
    } else {
      const rowHeight = compact ? 19 : 22;
      const leftX = 38;
      const rightEdge = w - 38;
      const badgeMaxW = 54;

      for (let i = 0; i < deps.length; i++) {
        const d = deps[i];
        const ry = cursorY + i * rowHeight;

        // Route badge pill
        const badgeText = shortRouteBadge(render, d.route, fonts.bold14, badgeMaxW - 6);
        const badgeBg = d.routeType === 2 ? c.trainBadge : c.busBadge;
        const bw = Math.max(36, Math.min(badgeMaxW, render.getTextWidth(badgeText, fonts.bold14) + 10));
        render.drawRoundRect(leftX, ry + 1, bw, 17, badgeBg, 4);
        const btw = render.getTextWidth(badgeText, fonts.bold14);
        render.drawText(badgeText, fonts.bold14, c.badgeText, leftX + (((bw - btw) / 2) | 0), ry + 1);

        // Status color based on delay & live state
        const delayMin = Math.round(d.delaySec / 60);
        let rowColor = c.muted;
        if (d.canceled || d.leaveMin < 0) {
          rowColor = c.bad;
        } else if (d.live) {
          if (delayMin >= 5) rowColor = c.bad;
          else if (delayMin >= 2) rowColor = c.warn;
          else rowColor = c.ok;
        }

        const leaveStr = d.canceled
          ? "CANC"
          : d.leaveMin === 0
            ? "NOW"
            : `${d.leaveMin}m`;
        const clockBase = formatClockTime(d.depEpoch, prefs.use24h !== false);
        const delayTag = d.canceled
          ? ""
          : !d.live
            ? " sc"
            : delayMin > 0
              ? `+${delayMin}`
              : delayMin < 0
                ? `${delayMin}`
                : " ok";
        const clockStr = `${clockBase}${delayTag}`;

        const mode = prefs.departureMode || "both";
        if (mode === "leave") {
          const bigTxt = d.canceled ? "CANCELED" : (d.leaveMin === 0 ? "Leave NOW" : `Leave ${d.leaveMin}m`);
          const btw2 = render.getTextWidth(bigTxt, fonts.bold18);
          render.drawText(bigTxt, fonts.bold18, rowColor, rightEdge - btw2, ry - 1);
        } else if (mode === "clock") {
          const cw = render.getTextWidth(clockStr, fonts.bold18);
          render.drawText(clockStr, fonts.bold18, rowColor, rightEdge - cw, ry - 1);
        } else {
          // Side-by-side: countdown in middle, adjusted clock + delay on right
          const midX = leftX + badgeMaxW + 4;
          render.drawText(leaveStr, fonts.bold14, rowColor, midX, ry + 1);
          const cw = render.getTextWidth(clockStr, fonts.bold14);
          render.drawText(clockStr, fonts.bold14, rowColor, rightEdge - cw, ry + 1);
        }
      }
    }

    // 5. Bottom Footer: Freshness + Alert/BT + Battery
    const footerY = Math.min(uh - 38, cursorY + 3 * (compact ? 19 : 22) + 4);
    let ageStr = "--";
    if (transit && transit.fetchedAt) {
      const ageMin = Math.max(0, Math.floor((nowEpoch - transit.fetchedAt) / 60));
      ageStr = ageMin === 0 ? "now" : `${ageMin}m`;
    }
    const alertTag = transit && transit.hasAlert ? " !" : "";
    const btTag = state.connected ? "" : " BT!";
    const footerStr = `${ageStr} · ${state.batteryPercent}%${alertTag}${btTag}`;
    const fw = render.getTextWidth(footerStr, fonts.reg14);
    const fColor = !state.connected ? c.bad : (transit && transit.hasAlert ? c.warn : c.muted);
    render.drawText(footerStr, fonts.reg14, fColor, ((w - fw) / 2) | 0, footerY);

    render.end();
  }

  return { draw };
}
