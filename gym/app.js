/* Training — gym (Hevy-style) + running (Strava-style) tracker. Vanilla JS, no build step. */
"use strict";
(function () {
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r25 = v => Math.round(v / 2.5) * 2.5;
const f25 = v => Math.floor(v / 2.5 + 1e-9) * 2.5;
const uid = p => (p || "s") + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* Clock. `?now=2027-01-04T07:30` shifts the app's idea of "now" (testing / previewing a day). */
const OFF = (() => { try { const q = new URLSearchParams(location.search).get("now"); if (q) { const t = Date.parse(q); if (!isNaN(t)) return t - Date.now(); } } catch (e) {} return 0; })();
const now = () => Date.now() + OFF;

/* ---------- storage (every access wrapped) ---------- */
const KEY = "training.v1", SYNC_KEY = "training.sync.v1", NUT_KEY = "nutrition.sync.v1", SCHEMA = 1;
function lsGet(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { toast("Couldn't save (storage full or blocked)"); return false; } }
function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

const DEF_SETTINGS = { rest: { 1: "", 2: "", 3: "" }, warmRest: 60, smartRest: true, sound: true, vol: 80, voice: false, vibrate: true, unit: "kg", raceDate: "", barKg: 20 };
/* Barbell weights are logged as plates only; the bar is added for 1RM, volume and suggestions. */
const BAR_Q = new URLSearchParams(location.search).get("bar"); /* test hook, like ?now= */
function barKg(ex) { if (!ex || ex.unit !== "kg" || equipOf(ex) !== "barbell") return 0; const b = parseFloat(BAR_Q != null ? BAR_Q : S.settings.barKg); return isNaN(b) ? 20 : Math.max(0, b); }
function fresh() { return { schema: SCHEMA, updated: 0, sessions: [], body: [], deleted: {}, settings: JSON.parse(JSON.stringify(DEF_SETTINGS)), photo: {}, routines: [], customEx: [], dayOv: [], schedule: null, seeded: false, active: null, run: null, hx: null }; }
let S = lsGet(KEY) || fresh();
function migrate(s) {
  if (!s || typeof s !== "object") s = fresh();
  if (!s.schema) s.schema = SCHEMA;
  s.sessions = Array.isArray(s.sessions) ? s.sessions : [];
  s.body = Array.isArray(s.body) ? s.body : [];
  s.deleted = s.deleted || {};
  s.settings = Object.assign(JSON.parse(JSON.stringify(DEF_SETTINGS)), s.settings || {});
  s.settings.rest = Object.assign({ 1: "", 2: "", 3: "" }, s.settings.rest || {});
  s.photo = s.photo || {};
  s.routines = Array.isArray(s.routines) ? s.routines : [];
  s.customEx = Array.isArray(s.customEx) ? s.customEx : [];
  s.dayOv = Array.isArray(s.dayOv) ? s.dayOv : [];
  if (!s.schedule || typeof s.schedule !== "object" || !s.schedule.days) s.schedule = null;
  return s;
}
S = migrate(S);
/* save(true) = user data changed (bumps `updated`, triggers sync). save() = only in-progress state. */
function save(data) { if (data) { S.updated = now(); } lsSet(KEY, S); if (data) Sync.queue(); }

let P = null; // program.json

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const pd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const addD = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return ymd(d); };
const today = () => ymd(new Date(now()));
const monday = s => { const d = pd(s); const w = (d.getDay() + 6) % 7; d.setDate(d.getDate() - w); return ymd(d); };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DOWL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const fdate = (s, long) => { const d = pd(s); return (long ? DOWL : DOW)[d.getDay()] + " " + d.getDate() + " " + MON[d.getMonth()]; };
const fshort = s => { const d = pd(s); return d.getDate() + " " + MON[d.getMonth()]; };
const daysBetween = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);
function fdur(sec, h) { sec = Math.max(0, Math.round(sec)); const H = Math.floor(sec / 3600), M = Math.floor(sec % 3600 / 60), s = sec % 60; return (H || h) ? H + ":" + pad(M) + ":" + pad(s) : M + ":" + pad(s); }
function fpace(secPerKm) { if (!isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3600) return "–:––"; return fdur(secPerKm); }
function parseDur(t) { t = String(t || "").trim(); if (!t) return NaN; if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t) * 60); const p = t.split(":").map(Number); if (p.some(isNaN)) return NaN; return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; }

/* ---------- units ---------- */
const LB = 2.20462;
const wu = () => S.settings.unit === "lb" ? "lb" : "kg";
function dispW(kg) { if (kg === "" || kg == null || isNaN(kg)) return ""; const v = wu() === "lb" ? kg * LB : kg; return String(Math.round(v * 10) / 10); }
function parseW(v) { v = parseFloat(String(v).replace(",", ".")); if (isNaN(v)) return null; return wu() === "lb" ? Math.round(v / LB * 100) / 100 : v; }
function stepKg() { return 2.5; }

/* ---------- small UI helpers ---------- */
let toastT;
function toast(msg) { let t = $("#toast"); if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; document.body.appendChild(t); } t.textContent = msg; t.classList.remove("hide"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hide"), 2600); }
function sheet(html, onMount) {
  closeSheet();
  const sc = document.createElement("div"); sc.className = "scrim"; sc.id = "scrim";
  sc.innerHTML = '<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>' + html + "</div>";
  sc.addEventListener("click", e => { if (e.target === sc) closeSheet(); });
  document.body.appendChild(sc);
  if (onMount) onMount(sc.firstChild);
  return sc.firstChild;
}
function closeSheet() { const s = $("#scrim"); if (s) s.remove(); }
/* iOS action sheet: title + message, actions, separate Cancel. actions: [{label, danger, run}] */
function actionSheet(title, text, actions) {
  closeSheet();
  const sc = document.createElement("div"); sc.className = "scrim as"; sc.id = "scrim";
  sc.innerHTML = '<div class="asheet" role="dialog" aria-modal="true" aria-label="' + esc(title || "Options") + '"><div class="asg">' + (title || text ? '<div class="ash">' + (title ? "<b>" + esc(title) + "</b>" : "") + esc(text || "") + "</div>" : "") +
    actions.map((a, i) => '<button class="asb' + (a.danger ? " danger" : "") + '" data-as="' + i + '"' + (a.x ? ' data-x="' + a.x + '"' : "") + ">" + esc(a.label) + "</button>").join("") + '</div><button class="asb cancel" data-x="no">Cancel</button></div>';
  sc.addEventListener("click", e => { if (e.target === sc) closeSheet(); });
  document.body.appendChild(sc);
  sc.querySelector('[data-x="no"]').onclick = closeSheet;
  sc.querySelectorAll("[data-as]").forEach(b => b.onclick = () => { closeSheet(); actions[+b.dataset.as].run(); });
  return sc.firstChild;
}
function confirmSheet(title, text, okLabel, cb, danger) { return actionSheet(title, text, [{ label: okLabel, danger, x: "yes", run: cb }]); }

/* ---------- sound effects (Web Audio, generated; no files) + voice + vibration ---------- */
/* Everything is wrapped: if audio is unavailable nothing breaks. window.__sfx counts what played (for tests). */
let AC = null, MASTER = null, SPEAKING = false;
const SFXLOG = window.__sfx = { n: {}, last: null, voice: [] };
function unlockAudio() {
  try {
    if (!AC) { const C = window.AudioContext || window.webkitAudioContext; if (C) { AC = new C(); MASTER = AC.createGain(); MASTER.connect(AC.destination); setVol(); } }
    if (AC && AC.state === "suspended") AC.resume();
  } catch (e) {}
}
function setVol() { try { if (MASTER) MASTER.gain.value = (S.settings.vol == null ? 80 : S.settings.vol) / 100 * (SPEAKING ? 0.35 : 1); } catch (e) {} }
/* One soft note: sine/triangle with a quick attack and exponential decay. f2 = glide target. */
function note(f, t, dur, o) {
  o = o || {}; const o1 = AC.createOscillator(), g = AC.createGain(), pk = o.g || 0.3;
  o1.type = o.type || "sine"; o1.frequency.setValueAtTime(f, t); if (o.f2) o1.frequency.exponentialRampToValueAtTime(o.f2, t + dur * 0.8);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(pk, t + (o.a || 0.01)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o1.connect(g); g.connect(MASTER); o1.start(t); o1.stop(t + dur + 0.05);
}
const SOUNDS = {
  tick: t => note(520, t, 0.08, { f2: 900, g: 0.32 }),
  untick: t => note(420, t, 0.07, { f2: 300, g: 0.16 }),
  count: t => note(1046, t, 0.06, { type: "triangle", g: 0.16 }),
  restEnd: t => { note(784, t, 0.45, { g: 0.32 }); note(1568, t, 0.3, { g: 0.06 }); note(1047, t + 0.17, 0.7, { g: 0.32 }); note(2094, t + 0.17, 0.4, { g: 0.05 }); },
  pr: t => { [523, 659, 784].forEach((f, i) => note(f, t + i * 0.11, i === 2 ? 0.55 : 0.18, { type: "triangle", g: 0.26 })); note(1568, t + 0.22, 0.4, { g: 0.06 }); },
  done: t => { [262, 330, 392, 523].forEach((f, i) => note(f, t + i * 0.05, 1.3, { type: "triangle", g: 0.16, a: 0.04 })); },
  split: t => { note(988, t, 0.6, { g: 0.24 }); note(1319, t + 0.09, 0.7, { g: 0.2 }); note(2637, t + 0.09, 0.3, { g: 0.03 }); },
  runStart: t => { [440, 554, 659].forEach((f, i) => note(f, t + i * 0.08, 0.16, { g: 0.26 })); },
  runPause: t => { note(660, t, 0.14, { g: 0.24 }); note(440, t + 0.12, 0.22, { g: 0.22 }); },
  runResume: t => { note(440, t, 0.14, { g: 0.24 }); note(660, t + 0.12, 0.22, { g: 0.24 }); },
  runStop: t => { [659, 523, 392].forEach((f, i) => note(f, t + i * 0.12, i === 2 ? 0.6 : 0.2, { type: "triangle", g: 0.24 })); },
  go: t => { note(880, t, 0.38, { type: "triangle", g: 0.42 }); note(1760, t, 0.25, { g: 0.08 }); note(440, t, 0.3, { g: 0.12 }); },
  recover: t => note(523, t, 0.5, { g: 0.2, a: 0.03 }),
  roundEnd: t => { note(784, t, 0.18, { type: "triangle", g: 0.24 }); note(988, t + 0.12, 0.4, { type: "triangle", g: 0.24 }); },
};
const VIB = { restEnd: [200, 100, 200], split: [120], go: [250], recover: [80], pr: [60, 40, 60, 40, 120], roundEnd: [100] };
function sfx(name) {
  if (!S.settings.sound) return;
  SFXLOG.n[name] = (SFXLOG.n[name] || 0) + 1; SFXLOG.last = name;
  try { unlockAudio(); if (AC && MASTER && SOUNDS[name]) SOUNDS[name](AC.currentTime + 0.01); } catch (e) {}
}
function buzz(name) { if (S.settings.vibrate && VIB[name]) try { navigator.vibrate && navigator.vibrate(VIB[name]); } catch (e) {} }
function fx(name) { sfx(name); buzz(name); }
/* Voice (Web Speech API), off by default. Effects are ducked while speaking. */
function say(text) {
  if (!S.settings.voice || !S.settings.sound) return;
  SFXLOG.voice.push(text);
  try {
    const ss = window.speechSynthesis; if (!ss || !window.SpeechSynthesisUtterance) return;
    const u = new SpeechSynthesisUtterance(text); u.lang = "en-GB"; u.rate = 1; u.volume = Math.max(0.2, (S.settings.vol == null ? 80 : S.settings.vol) / 100);
    u.onstart = () => { SPEAKING = true; setVol(); }; u.onend = u.onerror = () => { SPEAKING = false; setVol(); };
    ss.speak(u);
  } catch (e) {}
}
function spokenDur(sec) { sec = Math.round(sec); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60, p = []; if (h) p.push(h + (h === 1 ? " hour" : " hours")); if (m) p.push(m + (m === 1 ? " minute" : " minutes")); if (s && !h) p.push(m ? String(s) : s + " seconds"); return p.join(" ") || s + " seconds"; }
document.addEventListener("pointerdown", unlockAudio, { passive: true });
document.addEventListener("touchend", unlockAudio, { passive: true });

/* ---------- icons ---------- */
const IC = {
  barbell: '<path d="M2 12h20M5 8v8M8 6v12M16 6v12M19 8v8"/>',
  dumbbell: '<path d="M7 12h10M4 9v6M7 7v10M17 7v10M20 9v6"/>',
  bar: '<path d="M3 4h18M7 4v3M17 4v3"/><circle cx="12" cy="10" r="2"/><path d="M8 7l2 3M16 7l-2 3M12 12v5M10 21l2-4 2 4"/>',
  cable: '<path d="M6 3v18M6 4h8l3 3v4"/><circle cx="17" cy="13" r="2"/><path d="M14 20h6"/>',
  machine: '<rect x="4" y="3" width="5" height="18" rx="1"/><path d="M9 8h8M9 16h8M17 6v12M20 9v6"/>',
  body: '<circle cx="12" cy="4.5" r="2"/><path d="M5 9h14M12 9v6M8 21l4-6 4 6"/>',
  carry: '<circle cx="12" cy="4" r="2"/><path d="M12 7v8M8 21l4-6 4 6M7 9v6M17 9v6"/><rect x="5" y="15" width="4" height="4" rx="1"/><rect x="15" y="15" width="4" height="4" rx="1"/>',
  core: '<path d="M3 17h4l4-5 4 2 6-5"/><circle cx="19" cy="6" r="2"/>',
  run: '<circle cx="14" cy="4.5" r="2"/><path d="M8 21l3-6 3 2v5M6 12l3-4 4 1 3 4 3 1M11 15l1-6"/>',
  hyrox: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6"/>',
  rest: '<path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  swap: '<path d="M7 4L3 8l4 4M3 8h13M17 20l4-4-4-4M21 16H8"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  warn: '<path d="M12 3l10 18H2zM12 10v5M12 18v.5"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/><circle cx="12" cy="12" r="6.5"/>',
};
const ic = (k, sz) => '<svg viewBox="0 0 24 24" width="' + (sz || 24) + '" height="' + (sz || 24) + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (IC[k] || IC.dumbbell) + "</svg>";

/* ---------- muscle map (original stylised figure, front + back) ---------- */
/* Shapes are drawn for the viewer's left half of a 100 × 215 figure and mirrored. Closed Catmull-Rom curves keep them soft. */
const MM = (() => {
  /* Original stylised anatomy, drawn on a 100 × 215 grid per figure (viewer's left half, mirrored).
     Finer heads share their parent's data-m id, so exercise data and stats keep using the 18 ids. */
  const FRONT = [
    [null, [[45, 25.5], [55, 25.5], [55.6, 33.5], [50, 35.5], [44.4, 33.5]], 1],                       // neck
    ["traps", [[45, 30], [44.6, 33.6], [38.4, 36.6], [32.4, 37.4], [36.4, 34.4], [42, 31.4]]],
    ["side_delts", [[32.2, 37.4], [28.6, 41], [26.4, 47.5], [26.2, 54], [24, 52], [23.2, 45], [25.5, 39.6], [29, 37.2]]],
    ["front_delts", [[36.8, 37.8], [34.4, 41], [34.6, 46.4], [31.6, 53], [28.6, 55.6], [27.4, 49], [29.4, 42], [32.6, 38.4]]],
    ["chest", [[49.4, 38.4], [42, 38], [37.4, 38.6], [35.2, 41.6], [36.6, 46.2], [43, 45.6], [49.4, 46]]],                // upper (clavicular) chest
    ["chest", [[49.4, 47], [42.4, 46.8], [36.8, 47.2], [35, 50], [36.4, 55.4], [41, 58.6], [46, 58.6], [49.4, 56.6]]],    // lower (sternal) chest
    ["biceps", [[27.6, 56.6], [31, 55.6], [32.8, 62], [32.2, 70], [29.8, 76], [26.4, 76.4], [24.6, 70], [25, 62]]],
    ["triceps", [[32.9, 57.8], [34.2, 62], [33.8, 70], [32.6, 74.6], [32.6, 68], [33.4, 62]]],
    ["forearms", [[24.4, 78.6], [28, 78.2], [27.6, 86], [24.8, 96], [22.6, 104], [20.6, 103.6], [21.2, 94], [22.4, 85]]],
    ["forearms", [[28.8, 78.6], [31.6, 79.8], [30.8, 88], [27.4, 97], [24.4, 104.4], [23.4, 103.6], [25.6, 95], [28.2, 86.6]]],
    [null, [[20.4, 105.8], [24.8, 106], [25.6, 113], [23.6, 121], [20.2, 120.6], [18.8, 113]]],              // hand
    ["obliques", [[35.9, 58.2], [38.8, 60.2], [37.8, 62.4], [35.6, 61.4]]],                                   // serratus
    ["obliques", [[35.5, 63], [38.6, 65.2], [37.6, 67.6], [35.3, 66.6]]],
    ["obliques", [[35.5, 68], [38.4, 70.2], [37.5, 72.4], [35.6, 71.6]]],
    ["obliques", [[36.4, 73.4], [41.4, 70.6], [42.6, 78], [42.4, 88], [40.6, 95.6], [37.6, 94.2], [35.6, 86], [35.5, 78]]],
    ["abs", [[43.8, 59.6], [49.3, 59.2], [49.3, 66.4], [43.9, 66.8]]],
    ["abs", [[43.6, 67.9], [49.3, 67.7], [49.3, 75], [43.6, 75.4]]],
    ["abs", [[43.4, 76.5], [49.3, 76.3], [49.3, 83.6], [43.6, 84]]],
    ["abs", [[43.7, 85.1], [49.3, 84.9], [49.3, 97.6], [46.4, 96.2], [44.4, 91.4]]],
    [null, [[38, 95.4], [42.8, 93.4], [49.8, 99.4], [49.8, 110.4], [44, 106.4], [35.4, 101.4]]],             // hip / groin
    ["quads", [[35, 101.6], [39, 104.6], [38.2, 120], [38.4, 138], [39.6, 149], [37.2, 151], [34.4, 142], [32.8, 126], [33, 112]]],   // vastus lateralis
    ["quads", [[40.8, 104.2], [44.4, 106.8], [45.4, 118], [44.6, 134], [42.6, 146], [40.4, 147], [38.9, 134], [38.7, 118]]],          // rectus femoris
    ["adductors", [[45.3, 107.6], [49.8, 110.8], [49.6, 122], [47.8, 131], [46.3, 123]]],
    ["quads", [[45.9, 124], [47.3, 132], [47.5, 142], [46.1, 150.6], [42.9, 151.6], [42.6, 146.6], [44.9, 137]]],                    // vastus medialis
    [null, [[38.6, 151.4], [42.6, 152.8], [46.4, 151.4], [46.6, 158], [42.4, 160.6], [38.4, 158.4]]],         // knee
    ["calves", [[38, 161], [42, 162], [43.4, 170], [42.6, 184], [41.6, 196], [39.6, 196.4], [38.6, 184], [37, 171]]],               // shin / tibialis
    ["calves", [[44.2, 161.2], [46.8, 163.2], [47.4, 172], [46, 182], [44.6, 181], [44.1, 170]]],                                   // inner gastrocnemius
    [null, [[39.4, 198.6], [43.6, 198.4], [45.6, 205], [44.4, 210.4], [38.4, 210], [38.2, 204.4]]],           // foot
  ];
  const BACK = [
    [null, [[45, 25.5], [55, 25.5], [55.4, 32], [50, 33], [44.6, 32]], 1],
    ["traps", [[45, 26.4], [46.6, 31], [42, 34.8], [33, 37.6], [37.4, 34], [43, 29.6]]],                        // upper traps
    ["traps", [[50, 32], [56, 35], [65.2, 37.8], [58, 45], [54, 58], [50, 66.4], [46, 58], [42, 45], [34.8, 37.8], [44, 35]], 1], // mid / lower traps
    ["side_delts", [[31.6, 37.6], [27.8, 41.4], [25.8, 48], [25.4, 54.4], [23.4, 52], [22.8, 45], [25.4, 39.6], [28.6, 37.4]]],
    ["rear_delts", [[35.6, 38.6], [34, 43], [30.6, 49.6], [27.6, 53.6], [27, 47.6], [29.4, 41.6], [32.4, 38.6]]],
    ["upper_back", [[36.6, 41.4], [41.6, 45.8], [42.9, 53], [39.6, 56.8], [35.6, 55], [34.6, 48]]],           // infraspinatus
    ["upper_back", [[43.3, 46], [45.4, 50.4], [44.8, 56.4], [43.2, 52.6]]],                                     // rhomboid
    ["upper_back", [[34.8, 56.4], [39.4, 58.2], [41, 61.6], [37.4, 63.4], [34.2, 61.2]]],                       // teres major
    ["lats", [[33.8, 62.4], [38.6, 64.2], [42, 62], [45.2, 63.4], [47.4, 70], [47.6, 80], [45, 88], [40.4, 92.6], [37.4, 86], [35.2, 74]]],
    ["lower_back", [[46.9, 68.6], [49.4, 71.4], [49.4, 98], [46.3, 98.4], [45.1, 90], [46.6, 80]]],
    ["obliques", [[37.7, 92.6], [44.6, 89.6], [45.6, 97.6], [36.6, 98.4]]],
    ["triceps", [[25.8, 54.2], [28.4, 53.2], [28, 62], [28.2, 72], [26.4, 76], [24.4, 72], [23.8, 62]]],        // lateral head
    ["triceps", [[29.2, 52.8], [32.8, 55.8], [33.8, 63], [32.6, 72], [30.2, 76.2], [28.6, 74], [28.8, 64]]],    // long head
    ["forearms", [[24.4, 78.6], [28, 78.2], [27.6, 86], [24.8, 96], [22.6, 104], [20.6, 103.6], [21.2, 94], [22.4, 85]]],
    ["forearms", [[28.8, 78.6], [31.6, 79.8], [30.8, 88], [27.4, 97], [24.4, 104.4], [23.4, 103.6], [25.6, 95], [28.2, 86.6]]],
    [null, [[20.4, 105.8], [24.8, 106], [25.6, 113], [23.6, 121], [20.2, 120.6], [18.8, 113]]],
    ["glutes", [[36.9, 98.8], [43.4, 98.4], [42.2, 103.2], [36.4, 105.8], [35, 102.4]]],                      // gluteus medius
    ["glutes", [[36.6, 106.4], [43.8, 101.8], [49.6, 102.4], [49.6, 119], [45.4, 124], [38.6, 123.2], [34.4, 116], [34.3, 110]]], // gluteus maximus
    ["hamstrings", [[34.6, 120.6], [38.4, 124.2], [41.4, 124.8], [41, 138], [41.6, 150], [38.8, 151.4], [35.6, 143], [33.8, 131]]],   // biceps femoris
    ["hamstrings", [[41.9, 125], [45.4, 124.6], [46.4, 132], [45.8, 144], [44.2, 151.6], [42.3, 150.2], [41.7, 138]]],               // semitendinosus
    ["adductors", [[46.3, 124.4], [49.6, 120.4], [49.4, 130], [47.8, 140], [46.9, 132]]],
    [null, [[38.4, 152.2], [42.6, 153.4], [46.4, 152.4], [46.6, 158.6], [42.4, 159.8], [38.4, 158.8]]],
    ["calves", [[37.6, 159.4], [41.6, 159.2], [42, 168], [41.4, 180], [39.8, 185.2], [37.2, 178], [36, 168]]],  // lateral head
    ["calves", [[42.6, 159.2], [46.6, 160.4], [47.8, 169], [46.4, 181], [43.6, 186.2], [42.4, 178], [42.4, 168]]], // medial head
    ["calves", [[39.8, 186.2], [43.4, 186.8], [43.2, 197], [40.6, 197.4]]],                                     // soleus / achilles
    [null, [[39.6, 198.6], [43.6, 198.6], [44.4, 205], [42.6, 209.8], [39.6, 209.8], [38.6, 204]]],
  ];
  const n1 = v => Math.round(v * 10) / 10;
  function curve(pts) { // closed Catmull-Rom → cubic Bézier
    const n = pts.length; let d = "M" + n1(pts[0][0]) + " " + n1(pts[0][1]);
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n], k = 0.15;
      d += "C" + n1(p1[0] + (p2[0] - p0[0]) * k) + " " + n1(p1[1] + (p2[1] - p0[1]) * k) + " " + n1(p2[0] - (p3[0] - p1[0]) * k) + " " + n1(p2[1] - (p3[1] - p1[1]) * k) + " " + n1(p2[0]) + " " + n1(p2[1]);
    }
    return d + "Z";
  }
  const mir = pts => pts.map(p => [100 - p[0], p[1]]).reverse();
  const HEAD = '<ellipse class="mm-n" cx="50" cy="14.4" rx="9" ry="11.6"/>';
  const draw = list => list.map(([m, pts, sym]) => { const d = sym ? curve(pts) : curve(pts) + curve(mir(pts)); return m ? '<path data-m="' + m + '" d="' + d + '"/>' : '<path class="mm-n" d="' + d + '"/>'; }).join("");
  let cache = null, uidN = 0;
  function build() { cache = HEAD + draw(FRONT) + '<g transform="translate(110 0)">' + HEAD + draw(BACK) + "</g>"; }
  /* fills: { muscleId: "p" | "s" | 1 | 2 | 3 } → SVG string. Trained (p, 2, 3) get a soft glow. */
  function svg(fills, o) {
    o = o || {}; if (!cache) build(); fills = fills || {};
    const id = "mmg" + (++uidN), glow = { p: 1, 2: 1, 3: 1 };
    const html = cache.replace(/data-m="(\w+)"/g, (m, k) => fills[k] ? m + ' class="mm-' + fills[k] + '"' + (glow[fills[k]] ? ' filter="url(#' + id + ')"' : "") : m);
    return '<svg class="mm' + (o.cls ? " " + o.cls : "") + '" viewBox="0 0 210 215"' + (o.h ? ' style="height:' + o.h + 'px"' : "") + ' role="img" aria-label="' + esc(o.label || "Muscle map") + '"><defs><filter id="' + id + '" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur in="SourceGraphic" stdDeviation="1.3" result="b"/><feComponentTransfer in="b" result="g"><feFuncA type="linear" slope=".7"/></feComponentTransfer><feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>' + html + "</svg>";
  }
  return { svg };
})();
const mName = id => { const m = (P.muscleMap || []).find(x => x[0] === id); return m ? m[1] : id; };
function exFills(ex) { const f = {}; (ex.secondary || []).forEach(m => f[m] = "s"); (ex.primary || []).forEach(m => f[m] = "p"); return f; }
function exMap(ex, h, cls) { return MM.svg(exFills(ex), { h, cls, label: "Primary: " + (ex.primary || []).map(mName).join(", ") + (ex.secondary && ex.secondary.length ? ". Secondary: " + ex.secondary.map(mName).join(", ") : "") }); }
/* Working sets per muscle: primary counts 1, secondary ½. */
function muscleSets(sessions) {
  const c = {};
  sessions.forEach(s => (s.exercises || []).forEach(e => { const ex = EXH(e.ex); if (!ex) return; const n = (e.sets || []).filter(x => !x.warm).length; if (!n) return; (ex.primary || []).forEach(m => c[m] = (c[m] || 0) + n); (ex.secondary || []).forEach(m => c[m] = (c[m] || 0) + n * 0.5); }));
  return c;
}
/* Single-hue ramp. bins = [low, mid, high] lower bounds. */
function heatFills(c, bins) { const f = {}; Object.keys(c).forEach(m => { const v = c[m]; f[m] = v >= bins[2] ? 3 : v >= bins[1] ? 2 : v > 0 ? 1 : 0; }); return f; }
function heatLegend(lbl) { return '<div class="legend mm-lg"><span><i class="sq" style="background:var(--mm-1)"></i>' + lbl[0] + '</span><span><i class="sq" style="background:var(--mm-2)"></i>' + lbl[1] + '</span><span><i class="sq" style="background:var(--pri)"></i>' + lbl[2] + "</span></div>"; }
const MM_LEGEND = '<div class="legend mm-lg"><span><i class="sq" style="background:var(--pri)"></i>Primary</span><span><i class="sq" style="background:var(--mm-sec)"></i>Secondary</span></div>';

/* ---------- program logic ---------- */
let CEXK = "", CEXM = {};
function cexMap() { const k = S.customEx.length + ":" + S.customEx.reduce((a, c) => Math.max(a, +c.updated || 0), 0); if (k !== CEXK) { CEXK = k; CEXM = {}; S.customEx.forEach(c => { if (c && c.id && !c.removed) CEXM[c.id] = c; }); } return CEXM; }
const EX = id => (P && (P.exercises[id] || cexMap()[id])) || null;
const hasLoad = ex => ex && (ex.unit === "kg" || ex.unit === "+kg" || ex.unit === "m");
const measure = ex => ex.unit === "s" ? "s" : ex.unit === "m" ? "m" : "reps";
const loadLbl = ex => ex.unit === "+kg" ? "+" + wu() : ex.unit === "m" ? wu() + "/hand" : wu();
function fmtLoad(ex, kg) { if (!hasLoad(ex)) return "BW"; if (ex.unit === "+kg") return kg > 0 ? "+" + dispW(kg) + " " + wu() : "BW"; return dispW(kg) + " " + wu(); }
function fmtSet(ex, s) {
  const m = measure(ex), r = s.r == null ? "?" : s.r;
  if (m === "s") return (hasLoad(ex) && s.w ? dispW(s.w) + " × " : "") + r + " s";
  if (m === "m") return dispW(s.w) + " " + wu() + " × " + r + " m";
  if (!hasLoad(ex)) return r + " reps";
  if (ex.unit === "+kg") return (s.w > 0 ? "+" + dispW(s.w) : "BW") + " × " + r;
  return dispW(s.w) + " × " + r;
}
/* Routines = program.json gym sessions + the user's edits (S.routines records, newest wins in sync). */
const GYM_KEYS = () => Object.keys(P.sessions).filter(k => P.sessions[k].kind === "gym");
function routineOv(k) { return S.routines.find(r => r.id === k) || null; }
function baseRoutine(k) { const d = P.sessions[k]; return d && d.kind === "gym" ? { id: k, title: d.title, short: d.short, kind: "gym", items: d.exercises.map(ex => ({ ex })), builtIn: true, edited: false } : null; }
function routine(k) {
  const ov = routineOv(k), base = baseRoutine(k);
  if (ov && ov.removed) return null;
  if (ov && !ov.reset) return Object.assign({}, ov, { builtIn: !!base, edited: true, items: (ov.items || []).filter(i => EX(i.ex)) });
  return base;
}
function routineIds() { return GYM_KEYS().concat(S.routines.filter(r => !P.sessions[r.id]).map(r => r.id)).filter(id => routine(id)); }
/* An exercise as configured inside a routine (sets, rep range, rest, start weight, tier, notes). */
function itemEx(it) {
  const ex = EX(it.ex); if (!ex) return null; const o = Object.assign({}, ex);
  if (+it.sets > 0) o.sets = +it.sets; if (+it.lo > 0) o.reps = [+it.lo, Math.max(+it.lo, +it.hi || +it.lo)]; if (+it.rest > 0) o.rest = +it.rest;
  if (it.start !== undefined && it.start !== null && it.start !== "" && !isNaN(+it.start)) o.start = +it.start; if (+it.tier > 0) o.tier = +it.tier; if (it.notes) o.rnote = it.notes;
  return o;
}
const EXE = e => (e.ov ? itemEx(Object.assign({ ex: e.ex }, e.ov)) : null) || EX(e.ex);
const calShort = d => !d ? "" : d.kind === "gym" ? String(d.cal || d.short || d.title || "Gym").split(/\s+/)[0] : d.short || d.title;
function sessDef(key) {
  if (!P) return null;
  const r = routine(key);
  if (r) return { id: key, kind: "gym", title: r.title, short: r.short || String(r.title).split(/\s+/)[0], cal: r.short, exercises: r.items.map(i => i.ex), items: r.items, builtIn: r.builtIn, edited: r.edited };
  return P.sessions[key] && P.sessions[key].kind !== "gym" ? P.sessions[key] : null;
}
function schedKey(dow) { const d = S.schedule && S.schedule.days; return (d && d[dow]) || P.schedule[dow] || "rest"; }
/* Day overrides (skip / move), synced like routines: { id: "ov-<date>", date, skip, moveTo, updated }. */
function dayOv(date) { const r = S.dayOv.find(x => x.date === date); return r && (r.skip || r.moveTo) ? r : null; }
function movedInto(date) { return S.dayOv.find(x => x.moveTo === date) || null; }
const srcDate = d => { const m = movedInto(d); return m ? m.date : d; };
function setDayOv(date, o) { let r = S.dayOv.find(x => x.date === date); if (!r) { r = { id: "ov-" + date, date }; S.dayOv.push(r); } r.skip = o.skip || null; r.moveTo = o.moveTo || null; r.updated = now(); save(true); }
function planKey(date) { const m = movedInto(date); if (m) return planKeyRaw(m.date); return planKeyRaw(date); }
function planKeyRaw(date) { if (!P) return "rest"; if (date < P.startDate) return "none"; if (P.calendar[date]) return P.calendar[date]; const k = schedKey(String(pd(date).getDay())); return sessDef(k) ? k : "rest"; }
function planKind(date) { const d = sessDef(planKey(date)); return d ? d.kind : "rest"; }
const countKind = k => (k === "hyrox" ? "gym" : k);
function longRunKm(date) { const t = P.longRun.byDate[date]; if (t) return t; const keys = Object.keys(P.longRun.byDate).sort(); let v = P.longRun.default; keys.forEach(k => { if (k <= date) v = P.longRun.byDate[k]; }); return v; }

function bwAt(date) { let v = P ? P.athlete.weightKg : 70; S.body.slice().sort((a, b) => a.date < b.date ? -1 : 1).forEach(b => { if (b.date <= date) v = b.kg; }); return v; }
function sessPain(s) { return !!(s.pain || (s.exercises || []).some(e => e.pain || (e.sets || []).some(x => x.pain))); }
function recentPain(date, days) { const from = addD(date, -(days || 14)); return liveSessions().some(s => s.date > from && s.date <= date && sessPain(s)); }

/* Rep range for an exercise on a date, applying the Tier-1 phase rule. */
function rangeFor(ex, date) {
  if (!ex || !ex.reps) return null;
  let lo = ex.reps[0], hi = ex.reps[1], rir = ex.tier === 1 ? P.tiers["1"].rir : null, phase = null;
  if (ex.tier === 1) (P.phases || []).forEach(ph => {
    if (ph.tier === 1 && date >= ph.from) {
      if (ph.requiresNoPain && recentPain(date, 14)) phase = { blocked: true, label: ph.label };
      else { lo = ph.reps[0]; hi = ph.reps[1]; rir = ph.rir; phase = { label: ph.label }; }
    }
  });
  return { lo, hi, rir, phase };
}
const rgTxt = (ex, rg) => { if (!rg) return "max"; const u = measure(ex) === "s" ? " s" : measure(ex) === "m" ? " m" : ""; return (rg.lo === rg.hi ? rg.lo : rg.lo + "–" + rg.hi) + u; };
function restFor(ex) { const o = parseInt(S.settings.rest[ex.tier], 10); return o > 0 ? o : (ex.rest || P.tiers[String(ex.tier)].rest || 90); }
/* Smart rest: base = restFor (Settings override wins); hard working set +30 s, easy one −15 s (min 45 s). Warm-ups unchanged. */
function smartRest(ex, s, rg) {
  const base = s.warm ? Math.min(S.settings.warmRest || 60, restFor(ex)) : restFor(ex);
  if (s.warm || S.settings.smartRest === false || !rg || s.r == null) return { sec: base, why: "" };
  if (s.r < rg.lo || s.rir === 0) return { sec: base + 30, why: "+30 s · " + (s.rir === 0 ? "RIR 0" : "hard set") };
  if (s.r >= rg.hi && s.rir != null && s.rir >= 3) { const v = Math.max(45, base - 15); if (v < base) return { sec: v, why: "−" + (base - v) + " s · easy set" }; }
  return { sec: base, why: "" };
}
/* Deload weeks from program.json ({from, to, label}). */
function deloadAt(date) { return P && date ? (P.deloads || []).find(d => date >= d.from && date <= d.to) || null : null; }
const setsFor = (ex, date) => deloadAt(date) ? Math.max(1, (ex.sets || 1) - 1) : ex.sets;
const sessDeload = s => !!deloadAt(s.date);

function liveSessions() { return S.sessions.filter(s => !S.deleted[s.id]); }
function sortedSessions() { return liveSessions().slice().sort((a, b) => a.date === b.date ? (a.start || 0) - (b.start || 0) : a.date < b.date ? -1 : 1); }
const before = (s, date, start) => s.date < date || (s.date === date && (s.start || 0) < (start || 0));

/* All sets (warm-ups + working) of the last time an exercise was logged: the logger's "Previous" column. */
function prevSets(exId, date, start, exceptId) {
  const list = sortedSessions().filter(s => s.type === "gym" && s.id !== exceptId && before(s, date, start == null ? Infinity : start));
  for (let i = list.length - 1; i >= 0; i--) {
    const e = (list[i].exercises || []).find(x => x.ex === exId);
    if (e && e.sets.some(x => !x.warm && x.r != null)) return { date: list[i].date, warm: e.sets.filter(x => x.warm).map(x => ({ w: x.w || 0, r: x.r })), work: e.sets.filter(x => !x.warm).map(x => ({ w: x.w || 0, r: x.r })) };
  }
  return null;
}
/* Most recent previous performance (working sets) of an exercise. */
function lastPerf(exId, date, start, exceptId, skipDeload) {
  const list = sortedSessions().filter(s => s.type === "gym" && s.id !== exceptId && before(s, date, start == null ? Infinity : start));
  for (let pass = skipDeload ? 0 : 1; pass < 2; pass++)
    for (let i = list.length - 1; i >= 0; i--) {
      if (!pass && sessDeload(list[i])) continue; // pass 0: ignore deload-week sessions (lighter on purpose)
      const e = (list[i].exercises || []).find(x => x.ex === exId);
      if (e) { const sets = e.sets.filter(x => !x.warm && x.r != null); if (sets.length) return { date: list[i].date, sets, sid: list[i].id }; }
    }
  return null;
}
/* Basis for a progression suggestion: outside deload weeks, deload sessions are skipped. */
const suggestBase = (exId, date, start, exceptId) => lastPerf(exId, date, start, exceptId, !deloadAt(date));

/* Progression suggestion. Returns {w, r, text, cls, short}. */
function suggest(ex, last, rg, date, forDate) {
  const res = suggest0(ex, last, rg, date), dl = deloadAt(forDate || date);
  if (!dl) return res;
  // Deload week: ~90 % of the normal target (rounded down to 2.5), one fewer working set, same reps.
  const L = hasLoad(ex), n = setsFor(ex, forDate || date), w = L && res.w > 0 ? Math.max(0, f25((res.w + barKg(ex)) * 0.9 - barKg(ex))) : res.w;
  res.normalW = res.w; res.w = w; res.deload = true; res.cls = ""; res.short = "Deload";
  res.text = "<b>Deload week: " + (L && res.normalW > 0 ? esc(fmtLoad(ex, w)) + " × " : "") + rgTxt(ex, rg) + ", " + n + " working set" + (n === 1 ? "" : "s") + "</b>" + (L && res.normalW > 0 ? " (~90% of the normal " + esc(fmtLoad(ex, res.normalW)) + ")" : "") + ". Leave 2–3 reps in reserve.";
  return res;
}
function suggest0(ex, last, rg, date) {
  const L = hasLoad(ex), m = measure(ex), u = m === "s" ? " s" : m === "m" ? " m" : "";
  const lastTxt = last ? "Last (" + fshort(last.date) + "): " + last.sets.map(s => fmtSet(ex, s)).join(", ") : "";
  if (!last) {
    const w = L ? ex.start : 0, r = rg ? rg.lo : null;
    return { w, r, cls: "", short: "Start " + (L ? fmtLoad(ex, w) + " × " : "") + rgTxt(ex, rg), text: "No history yet. <b>Start: " + (L ? esc(fmtLoad(ex, w)) + " × " : "") + rgTxt(ex, rg) + "</b>" + (ex.test ? " (test day: find a weight with 1–2 reps in reserve)" : "") };
  }
  const w0 = Math.max.apply(null, last.sets.map(s => s.w || 0));
  const atW = last.sets.filter(s => (s.w || 0) === w0);
  const key = atW.slice(0, 2), minR = Math.min.apply(null, key.map(s => s.r)), maxR = Math.max.apply(null, last.sets.map(s => s.r));
  const stale = daysBetween(last.date, date) > 28;
  let res;
  if (!rg) {
    res = { w: w0, r: maxR + 1, cls: "", short: "Beat " + maxR, text: "<b>Today: beat " + maxR + u + " → " + (maxR + 1) + "+</b>" };
  } else if (key.length >= Math.min(2, ex.sets) && key.every(s => s.r >= rg.hi)) {
    if (L) { const nw = w0 + stepKg(); res = { w: nw, r: rg.lo, cls: "up", short: "+2.5 kg", text: "Both sets hit " + rg.hi + u + " → <b>Today try " + esc(fmtLoad(ex, nw)) + " × " + rgTxt(ex, rg) + "</b>" }; }
    else if (m === "s") res = { w: 0, r: rg.hi + 5, cls: "up", short: "+5 s", text: "Both sets hit " + rg.hi + " s → <b>Today try " + (rg.hi + 5) + " s</b> or a harder variation" };
    else res = { w: 0, r: rg.hi + 1, cls: "up", short: "+1–2 reps", text: "Both sets hit " + rg.hi + " → <b>Today: +1–2 reps (" + (rg.hi + 1) + "–" + (rg.hi + 2) + ")</b> or a harder variation" };
  } else if (minR < rg.lo) {
    const rir = rg.rir != null ? rg.rir : 2, tail = " When both sets hit " + rg.hi + u + ", add " + (L ? "2.5 kg" : "reps or a harder variation") + ".";
    if (L && m === "reps") {
      // Lighter weight for the bottom of the range: e1RM (Epley, best working set) / (1 + (lo + RIR) / 30), rounded down to 2.5, never above last weight.
      const bw = ex.unit === "+kg" ? bwAt(date) : barKg(ex);
      const best = Math.max.apply(null, last.sets.map(s => (bw + (s.w || 0)) * (1 + s.r / 30)));
      let lw = f25(best / (1 + (rg.lo + rir) / 30) - bw); lw = clamp(lw, 0, w0);
      const bwNote = ex.unit === "+kg" && lw === 0 ? " (bodyweight; use an easier variation or assistance if you can't reach " + rg.lo + ")" : "";
      res = { w: lw, r: rg.lo, cls: "down", short: "Lighter", text: "Below " + rgTxt(ex, rg) + ". <b>Today: " + esc(fmtLoad(ex, lw)) + " × " + rgTxt(ex, rg) + "</b> (" + rir + " in reserve)" + bwNote + "." + tail };
    } else if (L) {
      res = { w: w0, r: rg.lo, cls: "down", short: "Same load", text: "Below " + rgTxt(ex, rg) + ". <b>Today: " + esc(fmtLoad(ex, w0)) + " × " + rgTxt(ex, rg) + "</b>; go lighter if you can't reach it." };
    } else {
      res = { w: 0, r: Math.min(rg.lo, minR + 1), cls: "down", short: "Same", text: "Below " + rgTxt(ex, rg) + ". <b>Today: aim " + Math.min(rg.lo, minR + 1) + u + "+</b>, or an easier variation to reach " + rgTxt(ex, rg) + "." };
    }
  } else {
    const t = Math.min(rg.hi, minR + 1);
    res = { w: w0, r: t, cls: "", short: "+1 rep", text: "<b>Today try " + (L ? esc(fmtLoad(ex, w0)) + " × " : "") + t + u + "+</b> (same weight, +1 rep)" };
  }
  if (stale && L && ex.start != null && res.w > ex.start && (ex.unit === "kg" || ex.unit === "+kg")) {
    res.text = "Last time was " + Math.round(daysBetween(last.date, date) / 7) + " weeks ago. <b>Today: " + esc(fmtLoad(ex, ex.start)) + " × " + rgTxt(ex, rg) + "</b> (program start weight, ease back in)." + (rg ? " When both sets hit " + rg.hi + ", add 2.5 kg." : "");
    res.w = ex.start; if (rg) res.r = rg.lo; res.cls = "";
  }
  res.last = lastTxt;
  return res;
}

/* Epley e1RM. For +kg exercises the bodyweight is included. */
function e1rm(ex, s, date) { if (!ex || s.r == null || s.r < 1 || measure(ex) !== "reps") return null; let load = ex.unit === "kg" ? (s.w || 0) + barKg(ex) : ex.unit === "+kg" ? bwAt(date) + (s.w || 0) : null; if (!load) return null; return load * (1 + s.r / 30); }

/* PRs of a gym session versus everything before it. */
function computePRs(sess) {
  const prs = [];
  const prev = sortedSessions().filter(s => s.type === "gym" && s.id !== sess.id && before(s, sess.date, sess.start || Infinity));
  (sess.exercises || []).forEach(e => {
    const ex = EX(e.ex); if (!ex) return;
    const cur = e.sets.filter(s => !s.warm && s.r != null); if (!cur.length) return;
    const old = []; prev.forEach(p => (p.exercises || []).forEach(x => { if (x.ex === e.ex) x.sets.forEach(s => { if (!s.warm && s.r != null) old.push({ s, date: p.date }); }); }));
    if (!old.length) return;
    const nm = ex.name;
    if (hasLoad(ex)) {
      const cw = Math.max.apply(null, cur.map(s => s.w || 0)), ow = Math.max.apply(null, old.map(o => o.s.w || 0));
      if (cw > ow) prs.push({ ex: e.ex, kind: "weight", text: nm + ": heaviest weight " + fmtLoad(ex, cw) + " (was " + fmtLoad(ex, ow) + ")" });
    }
    const ce = Math.max.apply(null, cur.map(s => e1rm(ex, s, sess.date) || 0)), oe = Math.max.apply(null, old.map(o => e1rm(ex, o.s, o.date) || 0));
    if (ce > 0 && oe > 0 && ce > oe + 0.05) prs.push({ ex: e.ex, kind: "e1rm", text: nm + ": best est. 1RM " + dispW(ce) + " " + wu() + " (was " + dispW(oe) + ")" + (ex.unit === "+kg" ? " incl. bodyweight" : "") });
    const ws = Array.from(new Set(cur.map(s => s.w || 0)));
    ws.forEach(w => {
      const cr = Math.max.apply(null, cur.filter(s => (s.w || 0) === w).map(s => s.r));
      const atw = old.filter(o => (o.s.w || 0) === w); if (!atw.length) return;
      const or = Math.max.apply(null, atw.map(o => o.s.r));
      if (cr > or) prs.push({ ex: e.ex, kind: "reps", text: nm + ": most " + (measure(ex) === "s" ? "seconds" : measure(ex) === "m" ? "metres" : "reps") + " at " + fmtLoad(ex, w) + ": " + cr + " (was " + or + ")" });
    });
  });
  return prs;
}

/* ---------- planned vs done ---------- */
function sessionsOn(date) { return liveSessions().filter(s => s.date === date); }
function dayStatus(date) {
  const k = planKey(date), def = sessDef(k), kind = def ? def.kind : "rest", ss = sessionsOn(date), t = today();
  const ov = dayOv(date), skipped = ov && ov.skip || null, moved = ov && ov.moveTo || null;
  const done = !moved && ss.some(s => kind === "rest" ? false : countKind(s.type) === countKind(kind));
  const missed = kind !== "rest" && !done && !skipped && !moved && date < t && date >= P.startDate;
  return { key: k, def, kind, sessions: ss, done, missed, skipped, moved, movedIn: movedInto(date), any: ss.length > 0 };
}
function weekCounts(mon) {
  let gym = 0, run = 0;
  for (let i = 0; i < 7; i++) sessionsOn(addD(mon, i)).forEach(s => { if (countKind(s.type) === "gym") gym++; else if (s.type === "run") run++; });
  return { gym, run };
}
function monthCounts(mId) {
  let gym = 0, run = 0, missed = 0;
  liveSessions().forEach(s => { if (s.date.slice(0, 7) === mId) { if (countKind(s.type) === "gym") gym++; else if (s.type === "run") run++; } });
  const [y, m] = mId.split("-").map(Number), n = new Date(y, m, 0).getDate();
  for (let d = 1; d <= n; d++) if (dayStatus(mId + "-" + pad(d)).missed) missed++;
  return { gym, run, missed };
}
/* The first training block: program start (Mon 28 Dec) to the end of the month in program.json. */
function blockCounts() {
  const M = P.month, from = P.startDate, [y, m] = M.id.split("-").map(Number), to = M.id + "-" + pad(new Date(y, m, 0).getDate());
  let gym = 0, run = 0, missed = 0, gymSlots = 0, runs = 0;
  liveSessions().forEach(s => { if (s.date >= from && s.date <= to) { if (countKind(s.type) === "gym") gym++; else if (s.type === "run") run++; } });
  let skipped = 0; for (let d = from; d <= to; d = addD(d, 1)) { const st = dayStatus(d); if (st.skipped || st.moved) { if (st.skipped) skipped++; continue; } if (countKind(st.kind) === "gym") gymSlots++; else if (st.kind === "run") runs++; if (st.missed) missed++; }
  return { from, to, gym, run, missed, skipped, gymSlots, runs, gymTarget: Math.max(1, gymSlots - Math.max(0, M.gymSlots - M.gymTarget)) };
}
/* Planned gym / run days in a week (skipped and moved-away days don't count; moved-in days do). */
function weekPlan(mon) { let gym = 0, run = 0; for (let i = 0; i < 7; i++) { const st = dayStatus(addD(mon, i)); if (st.skipped || st.moved) continue; if (countKind(st.kind) === "gym") gym++; else if (st.kind === "run") run++; } return { gym, run }; }
function streak() {
  let d = today(), n = 0, guard = 0;
  const st0 = dayStatus(d); if (st0.kind !== "rest" && st0.done) n++;
  d = addD(d, -1);
  while (d >= P.startDate && guard++ < 800) { const st = dayStatus(d); if (st.kind !== "rest" && !st.skipped && !st.moved) { if (st.done) n++; else break; } d = addD(d, -1); }
  return n;
}

/* ---------- router ---------- */
const TITLES = { today: "Today", workout: "Workout", summary: "Summary", run: "Run", hyrox: "HYROX", history: "History", stats: "Stats", more: "More", body: "Body", program: "Program & rules", settings: "Settings", routines: "Routines", routine: "Edit routine", library: "Exercise library" };
const PARENT = { workout: "today", summary: "history", hyrox: "today", body: "more", program: "more", settings: "more", routines: "more", routine: "routines", library: "more" };
let VIEW = "today", ARG = "";
function go(h) { if (location.hash === "#" + h) route(); else location.hash = h; }
function route() {
  const h = (location.hash || "#today").slice(1).split("/");
  VIEW = TITLES[h[0]] ? h[0] : "today"; ARG = h.slice(1).join("/");
  if (VIEW === "workout" && !S.active) VIEW = "today";
  $$(".view").forEach(v => v.classList.toggle("on", v.id === "v-" + VIEW));
  let tabK = VIEW; while (PARENT[tabK] && ["today", "run", "history", "stats", "more"].indexOf(tabK) < 0) tabK = PARENT[tabK];
  $$("#tabs a").forEach(a => a.classList.toggle("on", a.dataset.k === tabK));
  $("#ttl").textContent = TITLES[VIEW]; $("#ltT").textContent = TITLES[VIEW];
  $("#ltS").textContent = VIEW === "today" ? fdate(today(), true) : "";
  $("#backBtn").classList.toggle("hide", !PARENT[VIEW]); $("#backLbl").textContent = PARENT[VIEW] ? TITLES[PARENT[VIEW]] : "";
  document.body.classList.toggle("nolt", !!PARENT[VIEW] && ["summary", "routine", "workout"].indexOf(VIEW) >= 0);
  render();
  window.scrollTo(0, 0);
}
$("#backBtn").onclick = () => { if (VIEW === "summary" && ARG && history.length > 1) history.back(); else go(PARENT[VIEW] || "today"); };
addEventListener("hashchange", route);
/* Large title collapses into the blurred compact bar once you scroll. */
let scrolled = false;
addEventListener("scroll", () => { const s2 = window.scrollY > 34; if (s2 !== scrolled) { scrolled = s2; document.body.classList.toggle("scrolled", s2); } }, { passive: true });
function render() {
  if (!P) return;
  document.body.classList.toggle("full", VIEW === "workout" || (VIEW === "run" && !!S.run) || (VIEW === "hyrox" && !!S.hx && !!S.hx.started));
  const f = { today: rToday, workout: rWorkout, summary: rSummary, run: rRun, hyrox: rHyrox, history: rHistory, stats: rStats, more: rMore, body: rBody, program: rProgram, settings: rSettings, routines: rRoutines, routine: rRoutine, library: rLibrary }[VIEW];
  if (VIEW !== "workout") $("#restbar").classList.add("hide");
  if (VIEW !== "run" && VIEW !== "hyrox") $("#ctrls").classList.add("hide");
  f && f($("#v-" + VIEW));
}

/* ---------- Nutrition link (read-only): the Nutrition app at ../ keeps "fuelweek.v1" = { food: [{ d, slot, name, kcal, p, c, f }] } ---------- */
const FUEL_KEY = "fuelweek.v1", PT_KEY = "training.ptarget.v1";
let PTARGET = (() => { const v = lsGet(PT_KEY); return v && +v.protein > 0 ? +v.protein : 110; })();
function loadProteinTarget() {
  return fetch("../plan.json", { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(p => {
    const v = p && p.targets && +p.targets.protein; if (!(v > 0)) return;
    lsSet(PT_KEY, { protein: v, at: Date.now() }); if (v !== PTARGET) { PTARGET = v; render(); }
  }).catch(() => {}); // offline: keep the cached / default target
}
/* Grams of protein logged on a date, or null if no food was logged that day. */
function proteinOn(date) {
  const f = lsGet(FUEL_KEY), list = f && Array.isArray(f.food) ? f.food.filter(x => x && x.d === date) : [];
  return list.length ? Math.round(list.reduce((a, x) => a + (+x.p || 0), 0)) : null;
}
function proteinCard(date, title, id) {
  const g = proteinOn(date), T = PTARGET, isT = date === today();
  const head = '<div class="row"><span class="sp small"><b>' + esc(title || (isT ? "Protein today" : "Protein · " + fdate(date))) + "</b></span>";
  if (g == null) return '<div class="card pcard" id="' + (id || "protCard") + '">' + head + '<a class="btn sm" href="../">Log meals</a></div><p class="small mut" style="margin-top:4px">No food logged ' + (isT ? "today" : "on " + fdate(date)) + " in the Nutrition app. Target " + T + " g.</p></div>";
  const hit = g >= T;
  return '<div class="card pcard" id="' + (id || "protCard") + '">' + head + '<b class="num">' + g + " / " + T + ' g</b></div><div class="bar' + (hit ? " sec" : "") + '"><i style="width:' + clamp(g / T * 100, 0, 100) + '%"></i></div><div class="row tiny mut" style="margin-top:6px"><span class="sp">' + (hit ? "✓ Target hit" : (T - g) + " g to go") + '</span><a href="../" style="color:var(--pri)">Log meals ›</a></div></div>';
}

/* ---------- Bodyweight helpers ---------- */
const bodySorted = () => S.body.slice().sort((a, b) => a.date < b.date ? -1 : 1);
/* 7-day rolling average of logged weights ending on each entry's date. */
function bwRolling(list) { return list.map((b, i) => { const from = addD(b.date, -6), win = list.slice(0, i + 1).filter(x => x.date >= from); return { x: b.date, v: win.reduce((a, x) => a + x.kg, 0) / win.length }; }); }
const kgD = d => (d > 0 ? "+" : d < 0 ? "−" : "±") + dispW(Math.abs(d)) + " " + wu();

/* ---------- Early warning (not an automatic deload) ---------- */
function deloadWarning(t) {
  const why = [];
  const byKey = {}; sortedSessions().forEach(s => { const sc = s.type === "gym" && s.key ? sessionScore(s) : null; if (sc) (byKey[s.key] = byKey[s.key] || []).push({ s, v: sc.score }); });
  Object.keys(byKey).forEach(k => { const L = byKey[k], n = L.length; if (n < 3 || daysBetween(L[n - 1].s.date, t) > 14) return; const a = L[n - 3].v, b = L[n - 2].v, c = L[n - 1].v; if (b - a <= -1.5 && c - b <= -1.5) why.push(esc(L[n - 1].s.title || "Routine") + " score fell twice in a row (" + a.toFixed(1) + " → " + b.toFixed(1) + " → " + c.toFixed(1) + ")"); });
  const from = addD(t, -14), pain = liveSessions().filter(s => s.date > from && s.date <= t && sessPain(s));
  if (pain.length >= 2) why.push("Pain logged in " + pain.length + " sessions in the last 14 days");
  return why;
}
function nextDeload(t) { return (P.deloads || []).find(d => d.from > t) || null; }

/* ---------- Weekly summary ---------- */
function weekData(mon) {
  const end = addD(mon, 6), ss = liveSessions().filter(s => s.date >= mon && s.date <= end), wc = weekCounts(mon), wp = weekPlan(mon);
  const sc = ss.map(sessionScore).filter(Boolean), gym = ss.filter(s => s.type === "gym");
  let pd0 = 0, pl = 0; for (let i = 0; i < 7; i++) { const d = addD(mon, i); if (d > today()) break; const g = proteinOn(d); if (g != null) { pl++; if (g >= PTARGET) pd0++; } }
  const inW = S.body.filter(b => b.date >= mon && b.date <= end && !b.imported).sort((a, b) => a.date < b.date ? -1 : 1);
  return { mon, end, done: wc.gym + wc.run, planned: wp.gym + wp.run, score: sc.length ? sc.reduce((a, x) => a + x.score, 0) / sc.length : null, nScore: sc.length,
    vol: gym.reduce((a, s) => a + sessVolume(s).v, 0), km: ss.filter(s => s.type === "run").reduce((a, s) => a + (s.distM || 0), 0) / 1000,
    prs: gym.reduce((a, s) => a.concat((s.prs || []).map(p => p.text)), []), pHit: pd0, pLogged: pl, bw: inW.length ? inW[inW.length - 1].kg - bwAt(addD(mon, -1)) : null };
}
const kfmt = v => v >= 10000 ? (Math.round(v / 100) / 10) + "k" : String(Math.round(v));
function weekSummaryHTML(mon, picker) {
  const W = weekData(mon), Pv = weekData(addD(mon, -7)), dV = W.vol - Pv.vol, dK = Math.round((W.km - Pv.km) * 10) / 10, dS = W.score != null && Pv.score != null ? Math.round((W.score - Pv.score) * 10) / 10 : null;
  const tile = (v, l, d) => '<div class="tile"><div class="v">' + v + '</div><div class="l">' + l + "</div>" + (d || "") + "</div>";
  const vs = (d, txt) => dlt(d, txt);
  let h = '<div class="card" id="' + (picker ? "weekSum" : "weekSumT") + '"><div class="row">' + (picker ? '<button class="ibtn" id="wsPrev" aria-label="Previous week">‹</button>' : "") + '<h3 class="sp"' + (picker ? ' style="text-align:center"' : "") + ">" + (picker ? "" : "Last week · ") + fshort(W.mon) + " – " + fshort(W.end) + "</h3>" + (picker ? '<button class="ibtn" id="wsNext" aria-label="Next week"' + (addD(mon, 7) > today() ? " disabled" : "") + ">›</button>" : '<a class="btn sm" href="#stats">All weeks</a>') + "</div>";
  if (deloadAt(W.mon)) h += '<p class="tiny mut" style="margin:2px 0 0;text-align:' + (picker ? "center" : "left") + '">Deload week</p>';
  h += '<div class="stats3 wsg">' +
    tile(W.done + "/" + W.planned, "Sessions done") +
    tile(W.score != null ? W.score.toFixed(1) : "–", "Avg score" + (W.nScore ? " (" + W.nScore + ")" : ""), dS != null ? vs(dS, dS ? sgn(dS, v => v.toFixed(1)) : "same") : "") +
    tile(W.vol ? kfmt(W.vol) : "–", "Gym volume " + wu(), Pv.vol ? vs(dV, dV ? sgn(dV, v => kfmt(v)) : "same") : (W.vol ? '<span class="dl eq">first week</span>' : "")) +
    tile(W.km ? W.km.toFixed(1) : "–", "Run km", Pv.km || W.km ? vs(dK, dK ? sgn(dK, v => v.toFixed(1)) : "same") : "") +
    tile(W.pLogged ? W.pHit + "/" + W.pLogged : "–", "Protein days", W.pLogged ? '<span class="dl eq">' + PTARGET + " g target</span>" : '<span class="dl eq">no meals logged</span>') +
    tile(W.bw != null ? (W.bw > 0 ? "▲ " : W.bw < 0 ? "▼ " : "") + kgD(W.bw).replace(" " + wu(), "") : "–", "Bodyweight " + wu(), W.bw == null ? '<span class="dl eq">not logged</span>' : "") + "</div>";
  h += '<div class="small" style="margin-top:4px"><b>' + ic("trophy", 14) + " " + W.prs.length + " PR" + (W.prs.length === 1 ? "" : "s") + "</b>" + (W.prs.length ? '<span class="mut"> · ' + esc(W.prs.slice(0, 3).join(" · ")) + (W.prs.length > 3 ? " · +" + (W.prs.length - 3) + " more" : "") + "</span>" : '<span class="mut"> this week</span>') + "</div>";
  h += '<p class="tiny mut" style="margin-top:6px">▲ ▼ vs the week before (' + fshort(Pv.mon) + "). Protein days = days with meals logged in the Nutrition app that hit " + PTARGET + " g.</p></div>";
  return h;
}

/* ---------- Today ---------- */
function exList(key, date) {
  const d = sessDef(key); if (!d || !d.exercises) return "";
  return '<div class="list">' + (d.items || d.exercises.map(ex => ({ ex }))).map(it => { const id = it.ex, ex = itemEx(it), rg = rangeFor(ex, date); return '<button class="li" data-info="' + id + '"><span class="mms">' + exMap(ex, 52) + '</span><span class="sp"><span class="t">' + esc(ex.name) + '</span><br><span class="s">' + setsFor(ex, date) + " × " + rgTxt(ex, rg) + (rg && rg.rir != null ? " · RIR " + rg.rir : "") + " · Tier " + ex.tier + '</span></span><span class="chev">›</span></button>'; }).join("") + "</div>";
}
function sessionTitle(s) { if (s.type === "run") return (P.runTypes[s.runType] || "Run") + " run"; if (s.type === "hyrox") return "HYROX circuit"; return s.title || "Workout"; }
function sessionSub(s) {
  if (s.type === "run") return (s.distM / 1000).toFixed(2) + " km · " + fdur(s.durS) + " · " + fpace(s.durS / (s.distM / 1000)) + " /km";
  if (s.type === "hyrox") return (s.rounds || []).length + " rounds · " + fdur(s.workS || 0) + " work";
  const n = (s.exercises || []).reduce((a, e) => a + e.sets.filter(x => !x.warm).length, 0);
  const sc = sessionScore(s);
  return (sc ? sc.score.toFixed(1) + "/10 · " : "") + (s.exercises || []).length + " exercises · " + n + " working sets" + (s.imported ? " · imported" : "");
}
function sessIcon(s) { return s.type === "run" ? '<span class="ico run">' + ic("run") + "</span>" : s.type === "hyrox" ? '<span class="ico hyx">' + ic("hyrox") + "</span>" : '<span class="ico">' + ic("barbell") + "</span>"; }
function inProgressBanner() {
  if (S.active) { const ex = S.active.exercises.length, mins = Math.floor((now() - S.active.start) / 60000); return '<a class="banner" href="#workout"><span class="ico">' + ic("barbell") + '</span><span class="sp"><b>' + (S.active.editing ? "Editing" : "Workout in progress") + "</b><br><span class=\"small mut\">" + esc(S.active.title) + " · " + ex + " exercises" + (S.active.editing ? "" : " · " + mins + " min") + '</span></span><span class="btn sm pri">Resume</span></a>'; }
  if (S.run) return '<a class="banner run" href="#run"><span class="ico run">' + ic("run") + '</span><span class="sp"><b>Run in progress</b><br><span class="small mut">' + (S.run.dist / 1000).toFixed(2) + ' km</span></span><span class="btn sm sec">Open</span></a>';
  if (S.hx && S.hx.started) return '<a class="banner" href="#hyrox"><span class="ico hyx">' + ic("hyrox") + '</span><span class="sp"><b>HYROX circuit in progress</b><br><span class="small mut">Round ' + (S.hx.rounds.length + 1) + '</span></span><span class="btn sm ok">Open</span></a>';
  return "";
}
function painCard(text) {
  return '<div class="warncard"><h3>' + ic("warn", 20) + " " + esc(text || "Pain logged") + '</h3><p><b>Warning sign:</b> ' + esc(P.pain.warning) + '</p><p class="mut"><b>Normal:</b> ' + esc(P.pain.normal) + "</p></div>";
}
/* Activity-ring style progress: [{v, max, color}] outer → inner. */
function ringsSVG(rs) {
  const R0 = 48, W = 10, g = 2;
  return '<svg viewBox="0 0 112 112" role="img" aria-label="' + esc(rs.map(r => r.label + " " + r.v + " of " + r.max).join(", ")) + '">' + rs.map((r, i) => {
    const rad = R0 - i * (W + g), c = 2 * Math.PI * rad, f = r.max ? clamp(r.v / r.max, 0, 1) : 0;
    return '<circle class="rg" cx="56" cy="56" r="' + rad + '" stroke="' + r.color + '" stroke-opacity=".22" stroke-width="' + W + '"/>' + (f > 0 ? '<circle class="rg" cx="56" cy="56" r="' + rad + '" stroke="' + r.color + '" stroke-width="' + W + '" stroke-dasharray="' + (c * f).toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 56 56)"/>' : "");
  }).join("") + "</svg>";
}
/* HYROX countdown (S.settings.raceDate). */
function raceHTML(t) {
  const r = S.settings.raceDate;
  if (!r || r < t) return '<a class="racelink small" id="raceSet" href="#settings/race">' + ic("hyrox", 16) + " " + (r ? "Race done? Set your next HYROX race date" : "Set your HYROX race date") + " ›</a>";
  const n = daysBetween(t, r), w = Math.floor(n / 7), d = n % 7;
  return '<a class="card race" id="raceCd" href="#settings/race"><span class="ico hyx">' + ic("hyrox") + '</span><span class="sp"><b class="num">' + (n === 0 ? "Race day!" : [w ? w + " week" + (w === 1 ? "" : "s") : "", d || !w ? d + " day" + (d === 1 ? "" : "s") : ""].filter(Boolean).join(" ") + " to HYROX") + '</b><br><span class="small mut">' + fdate(r, true) + " " + pd(r).getFullYear() + "</span></span></a>";
}
function rToday(el) {
  const t = today(), st = dayStatus(t), def = st.def || sessDef("rest"), k = st.key, mon = monday(t);
  let h = inProgressBanner();
  if (recentPain(t, 7)) h += painCard("Pain logged in the last 7 days");
  const dl = deloadAt(t);
  if (dl) h += '<div class="banner dlw" id="deloadBanner"><span class="ico">' + ic("rest") + '</span><span class="sp"><b>Deload week</b><br><span class="small mut">' + fshort(dl.from) + " – " + fshort(dl.to) + " · ~90% weights, one fewer working set. Recover, keep the habit.</span></span></div>";
  else { const why = deloadWarning(t); if (why.length) h += '<div class="note" id="dlWarn"><b>Early warning: think about an easier week.</b><br>' + why.join("<br>") + '.<br><span class="tiny">Not an automatic deload' + (nextDeload(t) ? "; the next planned one starts " + fdate(nextDeload(t).from) : "") + ". Sleep, eat, go a little lighter if it keeps up.</span></div>"; }
  const wc = weekCounts(mon), wp = weekPlan(mon), mc = blockCounts();
  // hero: rings + today's session
  const kindLbl = def.kind === "gym" ? "Gym" : def.kind === "run" ? "Run" : def.kind === "hyrox" ? "HYROX" : "Rest day";
  h += '<div class="card hero"><div class="rings">' + ringsSVG([{ v: wc.gym, max: wp.gym, color: "#0A84FF", label: "Gym this week" }, { v: wc.run, max: wp.run, color: "#30D158", label: "Runs this week" }, { v: mc.gym + mc.run, max: mc.gymTarget + mc.runs, color: "#FFFFFF", label: "Ramp block" }]) +
    '<div class="rleg"><div><span class="l">Gym this week</span><b class="c1">' + wc.gym + "/" + wp.gym + '</b></div><div><span class="l">Runs this week</span><b class="c2">' + wc.run + "/" + wp.run + '</b></div><div><span class="l">Ramp block</span><b class="c3">' + (mc.gym + mc.run) + "/" + (mc.gymTarget + mc.runs) + "</b></div></div></div>";
  h += '<div class="row" style="margin-top:10px"><span class="kicker ' + (def.kind === "gym" ? "pri" : def.kind === "hyrox" ? "ok" : "") + '">' + kindLbl + (st.skipped ? " · skipped" : st.moved ? " · moved to " + fdate(st.moved) : "") + '</span><span class="sp"></span>' + (st.done ? '<span class="pill ok">✓ Done</span>' : st.skipped ? '<span class="pill">Skipped</span>' : "") + "</div>";
  h += "<h2>" + esc(def.title) + "</h2>";
  if (def.kind === "gym") {
    const n = def.items.length, ws = def.items.reduce((a, i) => { const e = itemEx(i); return a + (e ? setsFor(e, t) : 0); }, 0); h += '<p class="small mut">' + n + " exercises · " + ws + " working sets · ≤ 60 min" + (def.edited ? ' <span class="pill pri">Edited</span>' : "") + "</p>";
    const t1i = def.items.map(itemEx).filter(Boolean), t1 = t1i.length ? rangeFor(t1i.find(e => e.tier === 1) || t1i[0], t) : null;
    if (t1 && t1i.some(e => e.tier === 1)) h += '<p class="small"><span class="pill pri">Heavy lifts ' + t1.lo + "–" + t1.hi + " @ RIR " + t1.rir + "</span>" + (t1.phase && t1.phase.blocked ? ' <span class="pill bad">Phase 2 on hold: pain logged</span>' : "") + "</p>";
  } else if (def.kind === "run") {
    h += '<p class="small mut">' + esc(def.text) + "</p>";
    if (def.runType === "long") h += '<p><span class="pill sec">Target ' + longRunKm(t) + " km</span></p>";
  } else if (def.kind === "hyrox") h += '<p class="small mut">' + P.hyrox.rounds.join("–") + " rounds at " + esc(P.hyrox.effort) + ", " + P.hyrox.restS / 60 + " min rest between rounds.</p>";
  else h += '<p class="small mut">' + esc(def.text) + "</p>";
  if (!S.active && !S.run && !(S.hx && S.hx.started)) {
    if (def.kind === "gym") h += '<button class="btn big pri" id="startBtn" style="margin-top:12px">' + ic("play", 18) + " " + (st.done ? "Start another workout" : "Start workout") + "</button>";
    else if (def.kind === "run") h += '<button class="btn big pri" id="startBtn" style="margin-top:12px">' + ic("play", 18) + " " + (st.done ? "Start another run" : "Start run") + '</button><button class="btn block ghost" id="manBtn" style="margin-top:6px">Add run manually</button>';
    else if (def.kind === "hyrox") h += '<button class="btn big ok" id="startBtn" style="margin-top:12px">' + ic("play", 18) + " Start HYROX circuit</button>";
    else h += '<button class="btn block" id="anyBtn" style="margin-top:12px">Train anyway…</button>';
    h += dayActions(t);
  }
  if (st.sessions.length) h += '<div class="list" style="margin-top:8px">' + st.sessions.map(s => '<button class="li" data-sess="' + s.id + '">' + sessIcon(s) + '<span class="sp"><span class="t">' + esc(sessionTitle(s)) + '</span><br><span class="s">' + esc(sessionSub(s)) + '</span></span><span class="chev">›</span></button>').join("") + "</div>";
  h += "</div>";
  h += proteinCard(t);
  h += raceHTML(t);
  if (pd(t).getDay() === 1 && !S.body.some(b => !b.imported && b.date >= addD(t, -6) && b.date <= t)) h += '<a class="banner wi" id="weighIn" href="#body"><span class="ico run">' + ic("body") + '</span><span class="sp"><b>Monday weigh-in</b><br><span class="small mut">No bodyweight logged in the last 6 days. Morning, before eating.</span></span><span class="chev">›</span></a>';
  // this week
  h += '<div class="sec-title"><h2>This week</h2><span class="tiny mut">' + ic("trophy", 13) + " Streak " + streak() + "</span></div><div class=\"card\" style=\"padding:8px 10px\"><div class=\"week\" style=\"margin:0\">";
  for (let i = 0; i < 7; i++) { const d = addD(mon, i), L = dayLabel(d); h += '<div class="wd' + (d === t ? " today" : "") + (L.done ? " done" : L.missed ? " miss" : L.kind === "skip" || L.kind === "moved" ? " skip" : L.kind === "rest" ? " rest" : "") + '"><span class="d">' + DOW[pd(d).getDay()].slice(0, 2) + " " + pd(d).getDate() + '</span><span class="m">' + (L.done ? "✓" : L.missed ? "×" : "") + '</span><span class="k k-' + L.kind + '">' + esc(L.txt) + "</span></div>"; }
  h += "</div></div>";
  const dow = pd(t).getDay(); if (dow === 0 || dow === 1) h += weekSummaryHTML(dow === 0 ? mon : addD(mon, -7), false);
  // plan rows
  const tm = addD(t, 1), td = sessDef(planKey(tm)) || sessDef("rest");
  h += '<div class="card tight">';
  if (def.kind === "gym") h += '<details' + (def.edited ? " open" : "") + '><summary><span class="ico">' + ic("barbell") + '</span><span style="margin-left:12px">Exercises today</span></summary>' + exList(k, t) + "</details>";
  h += '<div class="list"><a class="li" href="#history"><span class="ico ' + (td.kind === "run" ? "run" : td.kind === "hyrox" ? "hyx" : td.kind === "rest" ? "rest" : "") + '">' + ic(td.kind === "run" ? "run" : td.kind === "hyrox" ? "hyrox" : td.kind === "rest" ? "rest" : "barbell") + '</span><span class="sp"><span class="t">' + esc(td.title) + (td.runType === "long" ? " · " + longRunKm(tm) + " km" : "") + '</span><br><span class="s">Tomorrow · ' + fdate(tm) + '</span></span><span class="chev">›</span></a>' +
    '<a class="li" href="#routines"><span class="ico">' + ic("swap") + '</span><span class="sp t">Routines &amp; schedule</span><span class="chev">›</span></a><a class="li" href="#library"><span class="ico t3">' + ic("dumbbell") + '</span><span class="sp t">Exercise library</span><span class="chev">›</span></a></div></div>';
  // ramp block
  const M = P.month;
  h += '<div class="sec-title"><h2>' + esc(M.title) + " · " + fshort(mc.from) + " – " + fshort(mc.to) + '</h2></div><div class="card" id="blockCard">';
  h += '<div><div class="row small"><span class="sp">Gym sessions (' + mc.gymSlots + " slots)</span><b>" + mc.gym + " / " + mc.gymTarget + '</b></div><div class="bar"><i style="width:' + clamp(mc.gym / mc.gymTarget * 100, 0, 100) + '%"></i></div></div>';
  h += '<div style="margin-top:12px"><div class="row small"><span class="sp">Runs</span><b>' + mc.run + " / " + mc.runs + '</b></div><div class="bar sec"><i style="width:' + clamp(mc.run / Math.max(1, mc.runs) * 100, 0, 100) + '%"></i></div></div>';
  h += '<p class="tiny mut" style="margin-top:12px">' + (mc.missed ? '<span class="pill bad">' + mc.missed + " missed</span> " : '<span class="pill ok">0 missed</span> ') + (mc.skipped ? '<span class="pill">' + mc.skipped + " skipped</span> " : "") + esc(M.fifthDayRule) + "</p></div>";
  el.innerHTML = h;
  const sb = $("#startBtn"); if (sb) sb.onclick = () => { if (def.kind === "gym") startWorkout(k); else if (def.kind === "run") { RUNTYPE = def.runType; go("run"); } else if (def.kind === "hyrox") go("hyrox"); };
  const mb = $("#manBtn"); if (mb) mb.onclick = () => manualRun(def.runType);
  const ab = $("#anyBtn"); if (ab) ab.onclick = pickSession;
  bindDayActions(el);
  bindCommon(el);
}
function bindCommon(el) {
  el.querySelectorAll("[data-info]").forEach(b => b.onclick = () => exInfo(b.dataset.info));
  el.querySelectorAll("[data-sess]").forEach(b => b.onclick = () => go("summary/" + b.dataset.sess));
}
function pickSession() {
  const keys = routineIds();
  sheet("<h2>Start a session</h2>" + keys.map(k => { const r = routine(k), days = [1, 2, 3, 4, 5, 6, 0].filter(d => schedKey(String(d)) === k).map(d => DOW[d]); return '<button class="opt" data-k="' + k + '"><span class="ico">' + ic("barbell") + '</span><span class="sp">' + esc(r.title) + '<br><span class="small mut">' + (days.length ? days.join(", ") + " · " : "") + esc(routineSub(r)) + "</span></span></button>"; }).join("") +
    '<button class="opt" data-k="hyrox"><span class="ico hyx">' + ic("hyrox") + '</span><span class="sp">HYROX circuit</span></button><button class="opt" data-k="run"><span class="ico run">' + ic("run") + '</span><span class="sp">Run (GPS)</span></button><button class="opt" data-k="manual"><span class="ico run">' + ic("run") + '</span><span class="sp">Add run manually</span></button>', sh => {
    sh.querySelectorAll("[data-k]").forEach(b => b.onclick = () => { closeSheet(); const k = b.dataset.k; if (k === "run") go("run"); else if (k === "manual") manualRun("easy"); else if (k === "hyrox") go("hyrox"); else startWorkout(k); });
  });
}
/* Per-exercise history: one point per session (warm-ups ignored). Weighted reps → best est. 1RM; others → best reps / seconds / metres. */
function exProgress(id) {
  const ex = EX(id); if (!ex) return null;
  const isE = measure(ex) === "reps" && (ex.unit === "kg" || ex.unit === "+kg"), m = measure(ex), u = m === "s" ? " s" : m === "m" ? " m" : " reps";
  const rows = [];
  sortedSessions().filter(s => s.type === "gym").forEach(s => (s.exercises || []).forEach(e => {
    if (e.ex !== id) return; const ws = e.sets.filter(x => !x.warm && x.r != null); if (!ws.length) return;
    let best = null, bv = 0; ws.forEach(x => { const v = isE ? e1rm(ex, x, s.date) || 0 : x.r; if (v > bv || (v === bv && best && (x.w || 0) > (best.w || 0))) { bv = v; best = x; } });
    if (bv > 0) rows.push({ s, ws, best, v: bv });
  }));
  return { ex, isE, u, rows };
}
function exProgressHTML(id) {
  const P0 = exProgress(id); if (!P0) return "";
  const { ex, isE, u, rows } = P0, vf = v => isE ? dispW(v) + " " + wu() : Math.round(v) + u;
  let h = '<div class="exprog" id="exProg"><h3 style="margin-top:14px">Progress</h3>';
  if (!rows.length) return h + '<p class="small mut">No working sets logged yet. Your sessions will show up here.</p></div>';
  const pts = rows.map(r => ({ x: r.s.date, v: isE && wu() === "lb" ? r.v * LB : r.v, color: r.s.imported ? "var(--mut)" : null, tip: fdate(r.s.date) + ": " + vf(r.v) + (isE ? " est. 1RM" : "") + " (" + fmtSet(ex, r.best) + ")" + (r.s.imported ? " · imported, before the break" : "") }));
  h += '<p class="small mut">' + (isE ? "Best estimated 1RM per session (Epley" + (ex.unit === "+kg" ? ", bodyweight included" : barKg(ex) ? ", " + dispW(barKg(ex)) + " " + wu() + " bar included" : "") + ")" : "Best " + u.trim() + " per session") + ". Grey dots = imported, before the break.</p>";
  h += lineChart("exp", pts, { title: ex.name + " progress", unit: isE ? " " + wu() : u, fmt: v => isE ? String(Math.round(v * 10) / 10) : String(Math.round(v)), head: ["Session", isE ? "Est. 1RM" : "Best"] });
  const top = rows.reduce((a, r) => !a || r.v > a.v ? r : a, null);
  h += '<div class="kv"><span>Best set ever</span><span><b>' + esc(fmtSet(ex, top.best)) + "</b>" + (isE ? " · " + vf(top.v) + " e1RM" : "") + '<br><span class="tiny mut">' + fdate(top.s.date) + " " + pd(top.s.date).getFullYear() + (top.s.imported ? " · imported" : "") + "</span></span></div>";
  h += '<div class="kicker" style="margin:12px 0 2px">Last ' + Math.min(5, rows.length) + " session" + (rows.length === 1 ? "" : "s") + '</div><div class="list exl5">' + rows.slice(-5).reverse().map(r => '<div class="li"><span class="sp"><span class="t">' + fdate(r.s.date) + (r.s.imported ? ' <span class="pill" style="padding:1px 7px">Imported</span>' : deloadAt(r.s.date) ? ' <span class="pill" style="padding:1px 7px">Deload</span>' : "") + '</span><br><span class="s">' + esc(r.ws.map(x => fmtSet(ex, x) + (x.rir != null ? " @" + x.rir : "")).join(", ")) + '</span></span><span class="num small"><b>' + vf(r.v) + "</b></span></div>").join("") + "</div></div>";
  return h;
}
function exInfo(id) {
  const ex = EX(id), rg = rangeFor(ex, today()), dm = P.demo && P.demo[id], L = P.demoLicense || {};
  const q = "https://www.youtube.com/results?search_query=" + encodeURIComponent(ex.name.replace(/\(.*?\)/g, "") + " proper form");
  const ml = (k, arr) => arr && arr.length ? '<div class="kv"><span>' + k + "</span><span>" + esc(arr.map(mName).join(", ")) + "</span></div>" : "";
  sheet('<div class="row"><span class="ico t' + ex.tier + '">' + ic(ex.icon) + '</span><h2 class="sp">' + esc(ex.name) + '</h2></div>' +
    '<div class="mm-big">' + exMap(ex, 0, "lg") + '<div class="mm-cap"><span>Front</span><span>Back</span></div></div>' + MM_LEGEND +
    '<div style="margin:6px 0 10px">' + ml("Primary", ex.primary) + ml("Secondary", ex.secondary) + "</div>" +
    '<p><span class="pill">' + esc(eqName(equipOf(ex))) + '</span> <span class="pill">Tier ' + ex.tier + '</span>' + (ex.custom ? ' <span class="pill pri">Custom</span>' : "") + ' <span class="pill">' + ex.sets + " × " + rgTxt(ex, rg) + '</span> <span class="pill">Rest ' + fdur(restFor(ex)) + "</span>" + (rg && rg.rir != null ? ' <span class="pill">RIR ' + rg.rir + "</span>" : "") + (ex.test ? ' <span class="pill warn">Test</span>' : "") + "</p>" +
    (ex.note ? '<p class="note">' + esc(ex.note) + "</p>" : "") + '<h3 style="margin-top:8px">How to</h3><ol class="cues">' + ((ex.cues || []).length ? ex.cues.map(c => "<li>" + esc(c) + "</li>").join("") : "<li>" + (ex.custom ? "Your own exercise. Use the YouTube link for form tips." : "Controlled reps, full range.") + "</li>") + "</ol>" +
    (dm ? '<figure class="demo"><img src="' + esc(dm.img) + '" width="' + dm.w + '" height="' + dm.h + '" alt="' + esc(ex.name) + ': start and end position" loading="lazy" decoding="async"><figcaption>Illustration: ' + esc(dm.author) + ', via <a href="' + esc(dm.src) + '" target="_blank" rel="noopener">' + esc(L.via || "wger.de") + '</a> · <a href="' + esc(L.url) + '" target="_blank" rel="noopener">' + esc(L.name) + "</a>. " + esc(L.note || "") + "</figcaption></figure>" : "") +
    '<p class="small mut">Start weight: ' + esc(fmtLoad(ex, ex.start)) + '</p><a class="btn block" href="' + esc(q) + '" target="_blank" rel="noopener">Watch on YouTube ↗</a>' + exProgressHTML(id) +
    (ex.custom ? '<div class="cxa"><button class="btn" id="ixEdit">Edit</button><button class="btn bad" id="ixDel">Delete</button></div>' : ""), sh => {
      chartClicks(sh);
      const e1 = sh.querySelector("#ixEdit"); if (e1) e1.onclick = () => customExSheet(() => render(), id);
      const e2 = sh.querySelector("#ixDel"); if (e2) e2.onclick = () => deleteCustomEx(id);
    });
}

/* ---------- More / Program ---------- */
function rMore(el) {
  const it = (h, i, t, s, c) => '<a class="li" href="#' + h + '" style="text-decoration:none"><span class="ico ' + (c || "") + '">' + ic(i) + '</span><span class="sp"><span class="t">' + t + '</span><br><span class="s">' + s + '</span></span><span class="chev">›</span></a>';
  el.innerHTML = '<div class="card tight"><div class="list">' + it("routines", "barbell", "Routines", "Edit your workouts, the weekly schedule, sets, reps, rest") + it("library", "dumbbell", "Exercise library", "Every exercise with its muscle map, plus your own", "t2") + it("program", "info", "Program & rules", "Weekly plan, rep-range tiers, January calendar, exercise how-tos", "t3") + it("hyrox", "hyrox", "HYROX circuit", "Round timer and history", "hyx") + it("body", "body", "Body", "Bodyweight, waist, BMI, check-in reminder", "run") + it("settings", "gear", "Settings", "Rest timer, sound, units, export / import, sync", "t3") + "</div></div>" +
    '<div class="card"><h3>' + esc(P.athlete.sex === "male" ? "You" : "You") + '</h3><div class="kv"><span>Height</span><span>' + P.athlete.heightCm + ' cm</span></div><div class="kv"><span>Bodyweight</span><span>' + dispW(bwAt(today())) + " " + wu() + '</span></div><div class="kv"><span>Training slot</span><span>' + esc(P.athlete.trainTime) + '</span></div><div class="kv"><span>Sleep</span><span>' + esc(P.athlete.bed) + " – " + esc(P.athlete.wake) + '</span></div><ul class="small" style="padding-left:18px;margin:10px 0 0">' + P.athlete.goals.map(g => "<li>" + esc(g) + "</li>").join("") + "</ul></div>";
}
function rProgram(el) {
  const order = [1, 2, 3, 4, 5, 6, 0];
  let h = '<div class="card"><h3>Weekly schedule</h3><div class="list">' + order.map(d => { const k = schedKey(String(d)), def = sessDef(k) || sessDef("rest"); let extra = ""; if (d === 2) extra = "2 Tuesdays a month: intervals"; if (d === 5) extra = "2 Fridays a month: HYROX circuit"; if (d === 6) extra = "+0.5–1 km per week"; return '<div class="li"><span class="ico ' + (def.kind === "run" ? "run" : def.kind === "rest" ? "" : "") + '">' + ic(def.kind === "run" ? "run" : def.kind === "rest" ? "rest" : "barbell") + '</span><span class="sp"><span class="t">' + DOWL[d] + " · " + esc(def.title) + '</span><br><span class="s">' + esc(extra || (def.text || (def.exercises ? def.exercises.length + " exercises" : ""))) + "</span></span>" + (def.kind === "gym" ? '<button class="btn sm" data-start="' + k + '">Start</button>' : "") + "</div>"; }).join("") + "</div></div>";
  // January mini calendar
  const M = P.month, [y, m] = M.id.split("-").map(Number), first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate(), lead = (first.getDay() + 6) % 7;
  h += '<div class="card"><h3>' + esc(M.label) + " · " + esc(M.title) + '</h3><p class="small mut">' + M.gymSlots + " gym slots, target " + M.gymTarget + " · " + M.runs + ' runs. Intervals and HYROX are highlighted.</p><div class="minical">' + ["M", "T", "W", "T", "F", "S", "S"].map(x => '<div class="h">' + x + "</div>").join("");
  for (let i = 0; i < lead; i++) h += '<div class="e"></div>';
  for (let d = 1; d <= n; d++) { const ds = M.id + "-" + pad(d), k = planKey(ds), def = sessDef(k); h += '<div class="' + (k === "run_intervals" ? "ivl" : k === "hyrox" ? "hx" : "") + '"><b>' + d + "</b>" + esc(def.short) + (k === "run_long" ? " " + longRunKm(ds) : "") + "</div>"; }
  h += "</div></div>";
  // rules
  h += '<div class="card"><h3>Rep-range hierarchy</h3>' + ["1", "2", "3"].map(t => '<div style="margin-top:10px"><span class="pill ' + (t === "1" ? "pri" : t === "2" ? "ok" : "sec") + '">' + esc(P.tiers[t].name) + '</span><p class="small">' + esc(P.tiers[t].text) + "</p></div>").join("") + '<h3 style="margin-top:14px">Rules</h3><ul class="small" style="padding-left:18px">' + P.rules.map(r => "<li>" + esc(r) + "</li>").join("") + "<li>" + esc(P.month.fifthDayRule) + "</li><li>" + esc(P.longRun.rule) + "</li></ul></div>";
  h += painCard("Pain: what's normal, what's not");
  // sessions with exercises
  routineIds().forEach(k => { h += '<div class="card tight"><details><summary>' + esc(routine(k).title) + "</summary>" + exList(k, today()) + '<a class="btn sm" href="#routine/' + k + '" style="margin:6px 0 4px">Edit routine</a></details></div>'; });
  h += '<div class="card tight"><details><summary>HYROX circuit</summary><ol class="cues">' + P.hyrox.stations.map(s => "<li>" + esc(s.name) + (s.note ? '<br><span class="small mut">' + esc(s.note) + "</span>" : "") + "</li>").join("") + '</ol><p class="small mut">' + P.hyrox.rounds.join("–") + " rounds · " + esc(P.hyrox.effort) + " · " + P.hyrox.restS / 60 + ' min rest between rounds</p></details></div>';
  h += '<div class="card tight"><details><summary>Intervals</summary><p class="small">' + esc(P.sessions.run_intervals.text) + '</p></details></div>';
  el.innerHTML = h;
  el.querySelectorAll("[data-start]").forEach(b => b.onclick = () => startWorkout(b.dataset.start));
  bindCommon(el);
}

/* ---------- Routines (Hevy-style), weekly schedule, exercise library ---------- */
const MGROUPS = [["chest", "Chest", ["chest"]], ["shoulders", "Shoulders", ["front_delts", "side_delts", "rear_delts"]], ["back", "Back", ["traps", "upper_back", "lats", "lower_back"]], ["arms", "Arms", ["biceps", "triceps", "forearms"]], ["core", "Core", ["abs", "obliques"]], ["legs", "Legs", ["glutes", "quads", "hamstrings", "adductors", "calves"]]];
const EQUIP = [["barbell", "Barbell"], ["dumbbell", "Dumbbell"], ["cable", "Cable"], ["machine", "Machine"], ["bodyweight", "Bodyweight"], ["other", "Other"]];
const EQ_ICON = { barbell: "barbell", dumbbell: "dumbbell", cable: "cable", machine: "machine", bodyweight: "body", other: "core" };
const UNITS = [["kg", "Weight × reps"], ["+kg", "Bodyweight + added weight"], ["bw", "Bodyweight reps"], ["s", "Time (seconds)"], ["m", "Carry (weight × metres)"]];
const equipOf = ex => ex.equip || ({ barbell: "barbell", dumbbell: "dumbbell", cable: "cable", machine: "machine", bar: "bodyweight", body: "bodyweight", core: "bodyweight" }[ex.icon] || "other");
const eqName = k => (EQUIP.find(e => e[0] === k) || [k, k])[1];
const RUN_OPTS = [["run_easy", "Easy run"], ["run_long", "Long run"], ["run_intervals", "Intervals"], ["hyrox", "HYROX circuit"], ["rest", "Rest"]];
function allExIds() { return Object.keys(P.exercises).concat(Object.keys(cexMap())); }
/* Write a routine edit: the first edit of a built-in routine copies it into S.routines. */
function editRoutine(id, fn) {
  let rec = routineOv(id); const cur = routine(id);
  if (!rec) { rec = { id, kind: "gym" }; S.routines.push(rec); }
  if (rec.reset || !rec.items) { const b = cur || baseRoutine(id); rec.title = b.title; rec.short = b.short; rec.items = b.items.map(i => Object.assign({}, i)); }
  delete rec.reset; delete rec.removed;
  fn(rec); rec.updated = now(); save(true);
}
function newRoutineId() { return "rt-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
function routineSub(r) { const n = r.items.length, sets = r.items.reduce((a, i) => { const e = itemEx(i); return a + (e ? e.sets : 0); }, 0); return n + " exercise" + (n === 1 ? "" : "s") + " · " + sets + " working sets"; }
function schedLabel(k) { const d = sessDef(k); return d ? d.title : "Rest"; }
function rRoutines(el) {
  const order = [1, 2, 3, 4, 5, 6, 0], ids = routineIds();
  let h = '<div class="card"><div class="row"><h3 class="sp">Weekly schedule</h3>' + (S.schedule ? '<button class="btn sm ghost" id="schReset" style="color:var(--pri)">Reset</button>' : "") + '</div><p class="small mut">Pick what you do on each weekday. Today, the calendar and the week strip follow this. January extras stay: intervals on 12 &amp; 26 Jan, HYROX on 15 &amp; 29 Jan.</p>';
  h += order.map(d => { const k = schedKey(String(d)), ok = !!sessDef(k) || k === "rest"; return '<label class="toggle"><span>' + DOWL[d] + '</span><select class="inp sel" data-dow="' + d + '" aria-label="' + DOWL[d] + ' plan">' + ids.map(id => '<option value="' + id + '"' + (id === k ? " selected" : "") + ">" + esc(routine(id).title) + "</option>").join("") + RUN_OPTS.map(o => '<option value="' + o[0] + '"' + (o[0] === k || (!ok && o[0] === "rest") ? " selected" : "") + ">" + o[1] + "</option>").join("") + "</select></label>"; }).join("") + "</div>";
  h += '<div class="sec-title"><h2>Gym routines</h2><button class="btn sm pri" id="rtNew">+ New</button></div><div class="card tight"><div class="list">' + ids.map(id => { const r = routine(id); return '<a class="li" href="#routine/' + id + '" style="text-decoration:none" data-rt="' + id + '"><span class="ico">' + ic("barbell") + '</span><span class="sp"><span class="t">' + esc(r.title) + (r.edited ? ' <span class="pill pri" style="padding:1px 7px">' + (r.builtIn ? "Edited" : "Custom") + "</span>" : "") + '</span><br><span class="s">' + esc(routineSub(r)) + '</span></span><span class="chev">›</span></a>'; }).join("") + "</div></div>";
  h += '<div class="sec-title"><h2>Cardio &amp; HYROX</h2></div><div class="card tight"><div class="list">' +
    '<a class="li" href="#hyrox" style="text-decoration:none"><span class="ico hyx">' + ic("hyrox") + '</span><span class="sp"><span class="t">HYROX circuit</span><br><span class="s">' + P.hyrox.rounds.join("–") + " rounds · " + P.hyrox.stations.length + ' stations</span></span><span class="chev">›</span></a>' +
    ["easy", "long", "intervals"].map(t => { const d = P.sessions["run_" + t]; return '<button class="li" data-run="' + t + '"><span class="ico run">' + ic("run") + '</span><span class="sp"><span class="t">' + esc(d.title) + '</span><br><span class="s">' + esc(t === "long" ? P.longRun.rule : d.text) + '</span></span><span class="chev">›</span></button>'; }).join("") + "</div></div>";
  h += '<a class="btn block" href="#library">' + ic("dumbbell", 20) + " Exercise library</a>";
  el.innerHTML = h;
  el.querySelectorAll("[data-dow]").forEach(sel => sel.onchange = () => { const days = {}; [0, 1, 2, 3, 4, 5, 6].forEach(d => days[d] = schedKey(String(d))); days[sel.dataset.dow] = sel.value; S.schedule = { days, updated: now() }; save(true); toast(DOWL[sel.dataset.dow] + ": " + schedLabel(sel.value)); render(); });
  const sr = $("#schReset"); if (sr) sr.onclick = () => confirmSheet("Reset the weekly schedule?", "Back to the program: Mon push, Tue easy run, Wed lower, Thu pull, Fri full body, Sat long run, Sun rest.", "Reset", () => { S.schedule = { days: Object.assign({}, P.schedule), updated: now() }; save(true); render(); });
  $("#rtNew").onclick = () => { const id = newRoutineId(); S.routines.push({ id, kind: "gym", title: "New routine", short: "New", items: [], updated: now() }); save(true); go("routine/" + id); };
  el.querySelectorAll("[data-run]").forEach(b => b.onclick = () => { RUNTYPE = b.dataset.run; go("run"); });
}
/* iOS-style stepper (− value +) around a number input; the input keeps data-f/data-i for the editor. */
function stepper(label, f, i, v, step, ph) { return '<div class="f"><span class="tiny mut" style="display:block;margin:0 0 6px 2px">' + label + '</span><div class="stp"><button type="button" data-stp="-' + step + '" aria-label="' + label + ' minus">−</button><input inputmode="numeric" data-f="' + f + '" data-i="' + i + '" value="' + v + '"' + (ph ? ' placeholder="' + ph + '"' : "") + ' aria-label="' + label + '"><button type="button" data-stp="' + step + '" aria-label="' + label + ' plus">+</button></div></div>'; }
function rRoutine(el) {
  const id = ARG, r = routine(id);
  if (!r) { el.innerHTML = '<div class="card"><p>Routine not found.</p><a class="btn" href="#routines">Routines</a></div>'; return; }
  let h = '<div class="card"><label class="f"><span>Routine name</span><input class="inp" id="rtName" value="' + esc(r.title) + '" maxlength="40"></label><label class="f" style="margin:0"><span>Calendar label (short)</span><input class="inp" id="rtShort" value="' + esc(r.short || "") + '" maxlength="8" placeholder="e.g. Push"></label></div>';
  h += r.items.map((it, i) => {
    const ex = itemEx(it), base = EX(it.ex), L = hasLoad(ex);
    return '<div class="ex rte" id="rti-' + i + '"><div class="ex-h"><button class="mmb" data-info="' + it.ex + '" aria-label="How-to for ' + esc(ex.name) + '">' + exMap(ex, 56) + '</button><div class="sp"><div class="nm">' + esc(ex.name) + '</div><div class="tg">' + ex.sets + " × " + rgTxt(ex, rangeFor(ex, today())) + " · rest " + fdur(restFor(ex)) + " · Tier " + ex.tier + "</div></div>" +
      '<button class="ibtn" data-mv="-1" data-i="' + i + '" aria-label="Move up"' + (i ? "" : " disabled") + ">↑</button><button class=\"ibtn\" data-mv=\"1\" data-i=\"" + i + '" aria-label="Move down"' + (i < r.items.length - 1 ? "" : " disabled") + '>↓</button><button class="ibtn del" data-rm="' + i + '" aria-label="Remove ' + esc(ex.name) + '">✕</button></div>' +
      '<div class="rtg">' + stepper("Sets", "sets", i, ex.sets, 1) + stepper("Reps min", "lo", i, ex.reps ? ex.reps[0] : "", 1, "max") + stepper("Reps max", "hi", i, ex.reps ? ex.reps[1] : "", 1, "max") + stepper("Rest (s)", "rest", i, ex.rest || "", 15) +
      (L ? '<label class="f"><span>Start ' + esc(loadLbl(ex)) + '</span><input class="inp" inputmode="decimal" data-f="start" data-i="' + i + '" value="' + dispW(ex.start || 0) + '"></label>' : '<div></div>') +
      '<label class="f"><span>Tier</span><select class="inp" data-f="tier" data-i="' + i + '">' + [1, 2, 3].map(t => '<option value="' + t + '"' + (t === ex.tier ? " selected" : "") + ">" + t + "</option>").join("") + "</select></label></div>" +
      '<label class="f" style="margin:0"><span>Notes</span><input class="inp" data-f="notes" data-i="' + i + '" value="' + esc(it.notes || "") + '" placeholder="e.g. seat 4, pause at the bottom"></label>' +
      (base && (+it.sets || +it.lo || +it.rest || +it.tier || (it.start != null && it.start !== "")) ? '<p class="tiny mut" style="margin-top:6px">Program default: ' + base.sets + " × " + rgTxt(base, rangeFor(base, today())) + ", rest " + fdur(base.rest || 90) + ", start " + esc(fmtLoad(base, base.start)) + "</p>" : "") + "</div>";
  }).join("") || '<div class="card"><p class="mut">No exercises yet.</p></div>';
  h += '<button class="btn block" id="rtAdd" style="margin-bottom:12px">+ Add exercise</button>';
  h += '<button class="btn big pri" id="rtStart"' + (r.items.length ? "" : " disabled") + ">" + ic("play", 20) + ' Start this routine</button><div class="btns" style="margin-top:10px"><button class="btn sm" id="rtDup">Duplicate</button>' + (r.builtIn && r.edited ? '<button class="btn sm" id="rtReset">Reset to plan</button>' : "") + '<button class="btn sm bad" id="rtDel">Delete</button></div>';
  el.innerHTML = h;
  $("#rtName").oninput = e => editRoutine(id, rec => { rec.title = e.target.value.trim() || "Untitled routine"; });
  $("#rtShort").oninput = e => editRoutine(id, rec => { rec.short = e.target.value.trim(); });
  el.querySelectorAll("[data-f]").forEach(inp => {
    const f = inp.dataset.f, i = +inp.dataset.i, num = f !== "notes";
    const apply = () => editRoutine(id, rec => { const it = rec.items[i], v = inp.value.trim(); if (!num) { it.notes = v; return; } if (f === "start") { const w = parseW(v); it.start = w == null ? "" : w; return; } const n = parseInt(v, 10); it[f] = n > 0 ? n : ""; if (f === "lo" && it.lo && !it.hi) { const b = itemEx({ ex: it.ex }); it.hi = Math.max(it.lo, b && b.reps ? b.reps[1] : it.lo); } });
    if (inp.tagName === "SELECT") inp.onchange = () => { apply(); render(); }; else { inp.oninput = apply; inp.onchange = () => { apply(); const c = $("#rti-" + i + " .tg"); if (c) { const ex = itemEx(routine(id).items[i]); c.textContent = ex.sets + " × " + rgTxt(ex, rangeFor(ex, today())) + " · rest " + fdur(restFor(ex)) + " · Tier " + ex.tier; } }; }
  });
  el.querySelectorAll("[data-stp]").forEach(b => b.onclick = () => { const inp = b.parentNode.querySelector("input"), st = +b.dataset.stp, f = inp.dataset.f, min = f === "rest" ? 15 : 1; let v = parseInt(inp.value, 10); if (isNaN(v)) v = f === "rest" ? 90 : f === "hi" ? (parseInt(b.closest(".rtg").querySelector('[data-f="lo"]').value, 10) || 8) : 8; inp.value = Math.max(min, v + st); inp.dispatchEvent(new Event("input")); inp.dispatchEvent(new Event("change")); });
  el.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => { const i = +b.dataset.i, j = i + +b.dataset.mv; editRoutine(id, rec => { const L = rec.items; if (j < 0 || j >= L.length) return; L.splice(j, 0, L.splice(i, 1)[0]); }); render(); });
  el.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => { const i = +b.dataset.rm; editRoutine(id, rec => rec.items.splice(i, 1)); render(); });
  $("#rtAdd").onclick = () => pickExercise("Add to " + r.title, exId => { editRoutine(id, rec => rec.items.push({ ex: exId })); render(); setTimeout(() => { const c = $("#rti-" + (routine(id).items.length - 1)); c && c.scrollIntoView({ block: "center" }); }, 50); });
  $("#rtStart").onclick = () => startWorkout(id);
  $("#rtDup").onclick = () => { const nid = newRoutineId(), cur = routine(id); S.routines.push({ id: nid, kind: "gym", title: cur.title + " (copy)", short: cur.short, items: cur.items.map(i => Object.assign({}, i)), updated: now() }); save(true); toast("Duplicated"); go("routine/" + nid); };
  const rs = $("#rtReset"); if (rs) rs.onclick = () => confirmSheet("Reset " + r.title + " to the plan?", "Your changes to this routine are removed and the program version comes back.", "Reset", () => { const rec = routineOv(id); rec.reset = true; rec.updated = now(); save(true); render(); });
  $("#rtDel").onclick = () => confirmSheet("Delete " + r.title + "?", "Logged sessions stay in History. Days scheduled with it become rest days." + (r.builtIn ? " You can bring it back with Reset in Routines › schedule." : ""), "Delete", () => { let rec = routineOv(id); if (!rec) { rec = { id, kind: "gym" }; S.routines.push(rec); } rec.removed = true; rec.updated = now(); save(true); go("routines"); }, true);
  bindCommon(el);
}
/* Exercise picker sheet with search (routine editor + logger). */
function pickExercise(title, cb) {
  const ids = allExIds().sort((a, b) => EX(a).name.localeCompare(EX(b).name));
  const row = id => { const ex = EX(id); return '<button class="opt" data-id="' + id + '" data-q="' + esc((ex.name + " " + equipOf(ex) + " " + (ex.primary || []).map(mName).join(" ")).toLowerCase()) + '"><span class="mms">' + exMap(ex, 44) + '</span><span class="sp">' + esc(ex.name) + '<br><span class="small mut">' + esc(eqName(equipOf(ex))) + " · " + esc((ex.primary || []).map(mName).join(", ")) + "</span></span></button>"; };
  sheet("<h2>" + esc(title) + '</h2><input class="inp" id="pkQ" type="search" placeholder="Search exercises" autocomplete="off" style="margin-bottom:6px"><div id="pkL">' + ids.map(row).join("") + '</div><button class="btn block" id="pkNew" style="margin-top:10px">+ Create custom exercise</button>', sh => {
    const q = sh.querySelector("#pkQ");
    q.oninput = () => { const v = q.value.trim().toLowerCase(); sh.querySelectorAll("#pkL [data-q]").forEach(b => b.classList.toggle("hide", !!v && b.dataset.q.indexOf(v) < 0)); };
    sh.querySelectorAll("[data-id]").forEach(b => b.onclick = () => { closeSheet(); cb(b.dataset.id); });
    sh.querySelector("#pkNew").onclick = () => customExSheet(cb);
  });
}
let LQ = "", LMG = "", LEQ = "";
function rLibrary(el) {
  const ids = allExIds();
  let h = '<div class="card tight"><input class="inp" id="lbQ" type="search" placeholder="Search ' + ids.length + ' exercises" value="' + esc(LQ) + '" autocomplete="off"><div class="kicker" style="margin:12px 0 6px">Muscle group</div><div class="chips">' + [["", "All"]].concat(MGROUPS).map(g => '<button class="chip' + (LMG === g[0] ? " on" : "") + '" data-mg="' + g[0] + '">' + g[1] + "</button>").join("") + '</div><div class="kicker" style="margin:10px 0 6px">Equipment</div><div class="chips">' + [["", "All"]].concat(EQUIP).map(g => '<button class="chip' + (LEQ === g[0] ? " on" : "") + '" data-eq="' + g[0] + '">' + g[1] + "</button>").join("") + "</div></div>";
  h += '<button class="btn block pri" id="lbNew" style="margin-bottom:12px">+ Create custom exercise</button><div class="card tight"><div class="list" id="lbL"></div><p class="small mut hide" id="lbE">No exercises match.</p></div>';
  el.innerHTML = h;
  const list = () => {
    const q = LQ.trim().toLowerCase(), grp = MGROUPS.find(g => g[0] === LMG);
    const rows = ids.filter(id => { const ex = EX(id); if (LEQ && equipOf(ex) !== LEQ) return false; if (grp && !(ex.primary || []).some(m => grp[2].indexOf(m) >= 0)) return false; if (q && (ex.name + " " + (ex.primary || []).concat(ex.secondary || []).map(mName).join(" ")).toLowerCase().indexOf(q) < 0) return false; return true; })
      .sort((a, b) => EX(a).name.localeCompare(EX(b).name));
    $("#lbL").innerHTML = rows.map(id => { const ex = EX(id); return (ex.custom ? '<div class="lrow">' : "") + '<button class="li" data-info="' + id + '"' + (ex.custom ? ' style="flex:1;width:auto"' : "") + '><span class="mms">' + exMap(ex, 52) + '</span><span class="sp"><span class="t">' + esc(ex.name) + (ex.custom ? ' <span class="pill pri" style="padding:1px 7px">Custom</span>' : ex.alt ? ' <span class="pill" style="padding:1px 7px">Alt</span>' : "") + '</span><br><span class="s">' + esc(eqName(equipOf(ex))) + " · " + esc((ex.primary || []).map(mName).join(", ")) + '</span></span>' + (ex.custom ? "" : '<span class="chev">›</span>') + "</button>" + (ex.custom ? '<button class="ibtn" data-cxm="' + id + '" aria-label="Edit or delete ' + esc(ex.name) + '">•••</button></div>' : ""); }).join("");
    $("#lbL").querySelectorAll("[data-cxm]").forEach(b => b.onclick = () => { const id = b.dataset.cxm, ex = EX(id); actionSheet(ex.name, "Custom exercise", [{ label: "Edit", x: "edit", run: () => customExSheet(() => render(), id) }, { label: "Delete exercise", danger: true, x: "del", run: () => deleteCustomEx(id) }]); });
    $("#lbE").classList.toggle("hide", rows.length > 0); bindCommon($("#lbL"));
  };
  list();
  $("#lbQ").oninput = e => { LQ = e.target.value; list(); };
  el.querySelectorAll("[data-mg]").forEach(b => b.onclick = () => { LMG = b.dataset.mg; el.querySelectorAll("[data-mg]").forEach(x => x.classList.toggle("on", x === b)); list(); });
  el.querySelectorAll("[data-eq]").forEach(b => b.onclick = () => { LEQ = b.dataset.eq; el.querySelectorAll("[data-eq]").forEach(x => x.classList.toggle("on", x === b)); list(); });
  $("#lbNew").onclick = () => customExSheet(() => render());
}
/* Create a custom exercise: tap muscles on the map (or the chips) to cycle none → primary → secondary. */
function customExSheet(cb, editId) {
  const M = {}, ids = P.muscleMap.map(m => m[0]), E = editId ? cexMap()[editId] : null;
  if (E) { (E.secondary || []).forEach(m => M[m] = "s"); (E.primary || []).forEach(m => M[m] = "p"); }
  const paint = sh => { const f = {}; ids.forEach(m => { if (M[m]) f[m] = M[m]; }); sh.querySelector("#cxMap").innerHTML = MM.svg(f, { cls: "lg", label: "Tap muscles to choose" }) + '<div class="mm-cap"><span>Front</span><span>Back</span></div>'; sh.querySelectorAll("[data-cm]").forEach(b => { const v = M[b.dataset.cm]; b.className = "chip" + (v === "p" ? " on" : v === "s" ? " half" : ""); }); };
  const cyc = m => { M[m] = M[m] === "p" ? "s" : M[m] === "s" ? undefined : "p"; };
  sheet('<h2>' + (E ? "Edit exercise" : "Custom exercise") + '</h2><label class="f"><span>Name</span><input class="inp" id="cxN" maxlength="50" placeholder="e.g. Cable Crunch" value="' + esc(E ? E.name : "") + '"></label><div class="grid2"><label class="f"><span>Equipment</span><select class="inp" id="cxE">' + EQUIP.map(e => '<option value="' + e[0] + '">' + e[1] + "</option>").join("") + '</select></label><label class="f"><span>Tier</span><select class="inp" id="cxT"><option value="1">1 · heavy</option><option value="2" selected>2 · compound</option><option value="3">3 · small</option></select></label></div>' +
    '<label class="f"><span>Logged as</span><select class="inp" id="cxU">' + UNITS.map(u => '<option value="' + u[0] + '">' + u[1] + "</option>").join("") + '</select></label><div class="stats3"><label class="f"><span>Sets</span><input class="inp" id="cxS" inputmode="numeric" value="2"></label><label class="f"><span>Reps min</span><input class="inp" id="cxLo" inputmode="numeric" value="8"></label><label class="f"><span>Reps max</span><input class="inp" id="cxHi" inputmode="numeric" value="12"></label></div><label class="f"><span>Rest (s)</span><input class="inp" id="cxR" inputmode="numeric" value="90"></label>' +
    '<div class="kicker">Muscles: tap once = primary, twice = secondary</div><div class="mm-big" id="cxMap"></div>' + MM_LEGEND + '<div class="chips wrap" style="margin-top:10px">' + ids.map(m => '<button class="chip" data-cm="' + m + '">' + esc(mName(m)) + "</button>").join("") + '</div><p class="small" id="cxErr" style="color:var(--bad)"></p><button class="btn big pri" id="cxSave">' + (E ? "Save changes" : "Save exercise") + "</button>" + (E ? '<button class="btn block ghost" id="cxDel" style="margin-top:8px;color:var(--bad)">Delete exercise</button>' : ""), sh => {
    if (E) { const v = (q, x) => { const el = sh.querySelector(q); if (el && x != null) el.value = x; }; v("#cxE", E.equip); v("#cxT", E.tier); v("#cxU", E.unit); v("#cxS", E.sets); v("#cxLo", E.reps ? E.reps[0] : ""); v("#cxHi", E.reps ? E.reps[1] : ""); v("#cxR", E.rest); sh.querySelector("#cxDel").onclick = () => deleteCustomEx(E.id); }
    paint(sh);
    sh.querySelector("#cxMap").onclick = e => { const t = e.target.closest("[data-m]"); if (!t) return; cyc(t.dataset.m); paint(sh); };
    sh.querySelectorAll("[data-cm]").forEach(b => b.onclick = () => { cyc(b.dataset.cm); paint(sh); });
    sh.querySelector("#cxSave").onclick = () => {
      const name = sh.querySelector("#cxN").value.trim(), prim = ids.filter(m => M[m] === "p"), sec = ids.filter(m => M[m] === "s");
      if (!name) { sh.querySelector("#cxErr").textContent = "Give it a name."; return; }
      if (!prim.length) { sh.querySelector("#cxErr").textContent = "Pick at least one primary muscle."; return; }
      const eq = sh.querySelector("#cxE").value, unit = sh.querySelector("#cxU").value, lo = parseInt(sh.querySelector("#cxLo").value, 10) || 8, hi = Math.max(lo, parseInt(sh.querySelector("#cxHi").value, 10) || lo), tier = +sh.querySelector("#cxT").value;
      const c = { id: E ? E.id : "cx-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), custom: true, name, equip: eq, icon: EQ_ICON[eq], unit, tier, sets: clamp(parseInt(sh.querySelector("#cxS").value, 10) || 2, 1, 10), reps: unit === "bw" && !lo ? null : [lo, hi], rest: parseInt(sh.querySelector("#cxR").value, 10) || 90, start: 0, primary: prim, secondary: sec, cues: [], updated: now() };
      if (E) { Object.assign(E, c, { start: E.start || 0, cues: E.cues || [] }); } else S.customEx.push(c);
      save(true); closeSheet(); toast((E ? "Updated " : "Saved ") + name); cb && cb(c.id);
    };
  });
}
/* Delete a custom exercise: tombstone (removed + updated) so sync carries it; routines drop it, history keeps the sets. */
function deleteCustomEx(id) {
  const c = cexMap()[id]; if (!c) return;
  const used = routineIds().filter(r => routine(r).items.some(i => i.ex === id));
  actionSheet("Delete " + c.name + "?", (used.length ? "Used in " + used.length + " routine" + (used.length === 1 ? "" : "s") + " — it will be removed from " + (used.length === 1 ? "it" : "them") + ". " : "") + "Logged sessions keep their sets.", [{ label: "Delete exercise", danger: true, x: "yes", run: () => {
    used.forEach(r => editRoutine(r, rec => { rec.items = rec.items.filter(i => i.ex !== id); }));
    c.removed = true; c.updated = now(); save(true); toast("Deleted " + c.name); render();
  } }]);
}
/* Saved exercise for history: also finds deleted custom exercises. */
const EXH = id => EX(id) || (() => { const c = S.customEx.find(x => x.id === id); return c ? Object.assign({}, c, { deleted: true }) : null; })();
/* Plan of one day as HTML (calendar card + week view). */
function planDetail(date, full) {
  const k = planKey(date), d = sessDef(k);
  if (k === "none") return '<p class="small mut">Before the program started (' + fshort(P.startDate) + ").</p>";
  if (!d || d.kind === "rest") return '<p class="small mut">' + esc((P.sessions.rest || {}).text || "Rest day") + "</p>";
  if (d.kind === "gym") {
    return (!full && calShort(d) === d.title ? "" : '<div class="small" style="margin:2px 0 ' + (full ? 8 : 2) + 'px"><b>' + esc(d.title) + "</b>") + (!full && calShort(d) === d.title ? "" : (d.edited ? ' <span class="pill pri" style="padding:1px 7px">Edited</span>' : "") + "</div>") + (full ? '<div class="list plan">' : '<div class="small mut">') + d.items.map(it => {
      const ex = itemEx(it); if (!ex) return ""; const rg = rangeFor(ex, date);
      if (!full) return esc(ex.name) + " " + setsFor(ex, date) + "×" + rgTxt(ex, rg);
      const sg = suggest(ex, suggestBase(it.ex, date, null), rg, date);
      return '<button class="li" data-info="' + it.ex + '"><span class="mms">' + exMap(ex, 44) + '</span><span class="sp"><span class="t">' + esc(ex.name) + '</span><br><span class="s">' + setsFor(ex, date) + " × " + rgTxt(ex, rg) + (hasLoad(ex) ? " · target " + esc(fmtLoad(ex, sg.w)) : "") + " · rest " + fdur(restFor(ex)) + '</span></span><span class="chev">›</span></button>';
    }).join(full ? "" : " · ") + "</div>";
  }
  if (d.kind === "run") return '<p class="small"><b>' + esc(d.title) + "</b> · " + (d.runType === "long" ? "target " + longRunKm(srcDate(date)) + " km, easy" : esc(d.text)) + "</p>";
  if (d.kind === "hyrox") return '<p class="small"><b>HYROX circuit</b> · ' + P.hyrox.rounds.join("–") + " rounds: " + esc(P.hyrox.stations.map(s => s.name).join(", ")) + "</p>";
  return "";
}
/* Skip / Move buttons for a planned day (today or past). */
function dayActions(date) {
  const st = dayStatus(date), t = today();
  if (st.skipped) return '<div class="btns dact" style="margin-top:10px"><span class="small mut sp">Skipped' + (st.skipped !== "none" ? " · " + esc(st.skipped) : "") + '</span><button class="btn sm" data-unskip="' + date + '">Undo skip</button></div>';
  if (st.moved) return '<div class="btns dact" style="margin-top:10px"><span class="small mut sp">Moved to ' + fdate(st.moved) + '</span><button class="btn sm" data-unmove="' + date + '">Undo move</button></div>';
  if (st.kind === "rest" || st.done || date > t || st.key === "none" || st.movedIn) return "";
  return '<div class="btns dact" style="margin-top:10px"><button class="btn sm" data-skip="' + date + '">Skip</button><button class="btn sm" data-move="' + date + '">Move to…</button></div>';
}
function bindDayActions(el) {
  el.querySelectorAll("[data-skip]").forEach(b => b.onclick = () => { const d = b.dataset.skip, st = dayStatus(d); actionSheet("Skip " + (st.def ? st.def.title : "this day") + " · " + fdate(d) + "?", "It won't count as missed. Why? (optional)", ["Tired", "Sick", "Busy", "Other"].map(r => ({ label: r, run: () => { setDayOv(d, { skip: r.toLowerCase() }); toast("Skipped"); render(); } })).concat([{ label: "Skip without a reason", run: () => { setDayOv(d, { skip: "none" }); toast("Skipped"); render(); } }])); });
  el.querySelectorAll("[data-move]").forEach(b => b.onclick = () => {
    const d = b.dataset.move, st = dayStatus(d), t = today(), base = d < t ? addD(t, -1) : d, opts = [];
    for (let i = 1; i <= 7; i++) { const x = addD(base, i), xs = dayStatus(x); if (xs.kind === "rest" && !xs.movedIn && !xs.any) opts.push(x); }
    if (!opts.length) { toast("No free rest day in the next 7 days"); return; }
    actionSheet("Move " + (st.def ? st.def.title : "") + " to…", "Rest days in the next 7 days", opts.map(x => ({ label: fdate(x, true) + (x === t ? " (today)" : ""), x: "mv-" + x, run: () => { setDayOv(d, { moveTo: x }); toast("Moved to " + fdate(x)); render(); } })));
  });
  el.querySelectorAll("[data-unskip],[data-unmove]").forEach(b => b.onclick = () => { setDayOv(b.dataset.unskip || b.dataset.unmove, {}); render(); });
}
/* Short calendar label of a day: done session first, else the plan. */
function dayLabel(date) {
  const st = dayStatus(date), s0 = st.sessions[0];
  const runLbl = km => "Run " + (Math.round(km * 10) / 10) + "k";
  if (s0 && st.done && st.def && st.def.kind !== "run") return { txt: st.def.kind === "hyrox" ? "HYROX" : calShort(st.def), kind: st.def.kind === "hyrox" ? "hyrox" : "gym", done: true, missed: false };
  if (s0) {
    const g = s0.type === "gym" ? (sessDef(s0.key) ? calShort(sessDef(s0.key)) : String(s0.title || "Gym").split(/\s+/)[0]) : s0.type === "run" ? runLbl(s0.distM / 1000) : "HYROX";
    return { txt: g, kind: s0.type === "run" ? "run" : s0.type === "hyrox" ? "hyrox" : "gym", done: true, missed: false };
  }
  if (st.key === "none") return { txt: "", kind: "none" };
  if (st.skipped) return { txt: "Skipped", kind: "skip", skipped: true };
  if (st.moved) return { txt: "Moved →", kind: "moved", moved: true };
  const d = st.def;
  if (!d || d.kind === "rest") return { txt: "Rest", kind: "rest", missed: false };
  const txt = d.kind === "gym" ? calShort(d) : d.kind === "hyrox" ? "HYROX" : d.runType === "long" ? runLbl(longRunKm(srcDate(date))) : d.runType === "intervals" ? "6×400" : "Easy";
  return { txt, kind: d.kind, done: false, missed: st.missed };
}

/* ---------- Workout logger ---------- */
function mkEx(id, date, start, exceptId, it) {
  const ov = it ? Object.assign({}, it) : null; if (ov) delete ov.ex;
  const ex = (ov && itemEx(Object.assign({ ex: id }, ov))) || EX(id), rg = rangeFor(ex, date), last = suggestBase(id, date, start, exceptId), sg = suggest(ex, last, rg, date);
  const sets = [], L = hasLoad(ex), m = measure(ex);
  const nWarm = (!L && ex.tier === 3) ? 0 : ex.tier === 1 ? 2 : 1;
  const tw = sg.w, tr = sg.r;
  for (let i = 0; i < nWarm; i++) {
    let w = 0, r = 6;
    if (ex.unit === "kg") { const f = nWarm === 2 ? [0.5, 0.75][i] : 0.6; w = r25(tw * f); if (ex.icon === "barbell") w = Math.max(20, w); }
    else if (ex.unit === "m") w = r25(tw * 0.5);
    if (m === "s") r = Math.round((tr || 30) / 2); else if (m === "m") r = Math.round((tr || 40) / 2); else r = ex.tier === 1 ? [8, 5][i] : 6;
    sets.push({ w: null, r: null, rir: null, warm: true, done: false, pain: false, pw: L ? w : 0, pr: r });
  }
  for (let i = 0, n = setsFor(ex, date); i < n; i++) sets.push({ w: null, r: null, rir: null, warm: false, done: false, pain: false, pw: L ? tw : 0, pr: tr });
  return { ex: id, name: ex.name, ov: ov && Object.keys(ov).length ? ov : undefined, prev: prevSets(id, date, start, exceptId), sets, notes: "", pain: false, sg: { text: sg.text, cls: sg.cls, last: sg.last }, rg: rg ? { lo: rg.lo, hi: rg.hi, rir: rg.rir } : null };
}
function startWorkout(key) {
  if (S.active) { toast("A workout is already in progress"); go("workout"); return; }
  const def = sessDef(key), date = today(), st = now();
  S.active = { id: uid("w"), type: "gym", key, title: def.title, date, start: st, exercises: (def.items || def.exercises.map(ex => ({ ex }))).map(it => mkEx(it.ex, date, st, undefined, it)), notes: "", pain: false, rest: null };
  save(); go("workout");
}
function wkElapsed() { return S.active ? (S.active.editing ? (S.active.durS || 0) : (now() - S.active.start) / 1000) : 0; }
function rWorkout(el) {
  const A = S.active; if (!A) { go("today"); return; }
  const anyPain = A.pain || A.exercises.some(e => e.pain || e.sets.some(s => s.pain));
  let h = '<div class="wk-head"><div class="sp"><div class="kicker pri">' + (A.editing ? "Editing · " + fdate(A.date) : fdate(A.date)) + '</div><div style="font-weight:700;font-size:17px">' + esc(A.title) + "</div></div>" + (A.editing ? "" : '<div class="wk-clock" id="wkClock">' + fdur(wkElapsed()) + "</div>") + "</div>";
  h += '<div id="wkPain">' + (anyPain ? painCard("Pain flagged in this workout") : "") + "</div>";
  h += A.exercises.map((e, i) => exCard(e, i)).join("");
  h += '<button class="btn block" id="addEx" style="margin-bottom:12px">+ Add exercise</button>';
  h += '<div class="card"><label class="f"><span>Workout notes</span><textarea class="inp" id="wkNotes" placeholder="How did it feel? Sleep, energy, gym busy…">' + esc(A.notes) + '</textarea></label><div class="toggle"><span><b>Pain during this session</b><br><span class="small mut">Shows the warning guide</span></span><input type="checkbox" class="sw" id="wkPainSw"' + (A.pain ? " checked" : "") + "></div></div>";
  h += '<button class="btn big ok" id="finBtn">' + (A.editing ? "Save changes" : "Finish workout") + '</button><button class="btn block ghost" id="discBtn" style="margin-top:8px;color:var(--bad)">' + (A.editing ? "Cancel editing" : "Discard workout") + "</button>";
  el.innerHTML = h;
  bindWorkout(el);
  updateRestBar();
}
function exCard(e, i) {
  const ex = EXE(e), L = hasLoad(ex), m = measure(ex), rg = e.rg;
  const working = e.sets.filter(s => !s.warm), allDone = working.length && working.every(s => s.done);
  let h = '<div class="ex' + (allDone ? " alldone" : "") + '" id="ex-' + i + '" data-i="' + i + '">';
  h += '<div class="ex-h"><button class="mmb" data-a="info" aria-label="Muscles and how-to for ' + esc(ex.name) + '">' + exMap(ex, 72) + '</button><div class="sp"><div class="nm">' + esc(ex.name) + (e.pr ? ' <span class="prb' + (e.prAt && Date.now() - e.prAt < 1500 ? " pop" : "") + '">' + ic("trophy", 13) + "PR</span>" : "") + '</div><div class="tg">Tier ' + ex.tier + " · " + (S.active ? setsFor(ex, S.active.date) : ex.sets) + " × " + rgTxt(ex, rg) + (rg && rg.rir != null ? " · RIR " + rg.rir : "") + " · rest " + fdur(restFor(ex)) + (e.swappedFrom ? " · swapped" : "") + '</div></div><button class="ibtn" data-a="info" aria-label="How to">' + ic("info", 22) + '</button><button class="ibtn" data-a="menu" aria-label="More">⋯</button></div>';
  h += '<div class="sugg ' + (e.sg.cls || "") + '">' + (e.sg.last ? '<span class="mut">' + esc(e.sg.last) + "</span><br>→ " : "") + e.sg.text + "</div>";
  if (barKg(ex)) h += '<div class="tiny mut" style="margin:0 2px 4px">Log plates only. The ' + dispW(barKg(ex)) + " " + wu() + " bar is added for you.</div>";
  else if (ex.note) h += '<div class="tiny mut" style="margin:0 2px 4px">' + esc(ex.note) + "</div>";
  if (e.prev === undefined && S.active) e.prev = prevSets(e.ex, S.active.date, S.active.start, S.active.id);
  if (ex.rnote) h += '<div class="tiny mut" style="margin:0 2px 4px">Routine note: ' + esc(ex.rnote) + "</div>";
  h += '<table class="sets"><thead><tr><th style="width:42px">Set</th><th class="pvh">Previous</th>' + (L ? "<th>" + esc(loadLbl(ex)) + "</th>" : "") + "<th>" + (m === "s" ? "Sec" : m === "m" ? "Metres" : "Reps") + '</th><th style="width:44px">RIR</th><th style="width:46px"></th></tr></thead><tbody>';
  let wn = 0, wk = 0;
  e.sets.forEach((s, j) => {
    const lab = s.warm ? "W" : String(++wn), pv = e.prev ? (s.warm ? e.prev.warm[wk++] : e.prev.work[wn - 1]) : null;
    h += '<tr class="' + (s.done ? "done " : "") + (s.warm ? "warm" : "") + '"><td><button class="lab" data-a="set" data-j="' + j + '" aria-label="Set options">' + lab + (s.pain ? '<span class="pd"></span>' : "") + "</button></td>";
    h += '<td class="pvc">' + (pv ? '<button class="pvb" data-a="prev" data-j="' + j + '" aria-label="Copy previous: ' + esc(fmtSet(ex, pv)) + '">' + esc(fmtSet(ex, pv).replace(/ reps$/, "").replace(" × ", "×")) + "</button>" : '<span class="pvb none">–</span>') + "</td>";
    if (L) h += '<td><input inputmode="decimal" data-j="' + j + '" data-f="w" value="' + dispW(s.w) + '" placeholder="' + dispW(s.pw) + '" aria-label="Weight"></td>';
    h += '<td><input inputmode="numeric" data-j="' + j + '" data-f="r" value="' + (s.r == null ? "" : s.r) + '" placeholder="' + (s.pr == null ? (rg ? rg.lo : "max") : s.pr) + '" aria-label="' + (m === "s" ? "Seconds" : m === "m" ? "Metres" : "Reps") + '"></td>';
    h += '<td><input inputmode="numeric" data-j="' + j + '" data-f="rir" value="' + (s.rir == null ? "" : s.rir) + '" placeholder="–" aria-label="Reps in reserve"></td>';
    h += '<td><button class="tick" data-a="tick" data-j="' + j + '" aria-label="Complete set">' + ic("check") + '</button><button class="sdel" data-a="sdel" data-j="' + j + '">Delete</button></td></tr>';
  });
  h += "</tbody></table>";
  if (allDone) { const sg = afterSuggest(e); h += '<div class="sugg ' + sg.cls + '">Next time: ' + sg.text + "</div>"; }
  h += '<div class="ex-f"><button class="btn sm" data-a="add">+ Set</button><button class="btn sm" data-a="note">' + (e.notes ? "Note ✓" : "Note") + '</button><button class="btn sm' + (e.pain ? " bad" : "") + '" data-a="pain">' + (e.pain ? "Pain ✓" : "Pain") + "</button></div>";
  if (e.notes || e.noteOpen) h += '<textarea class="inp" data-a="notes" placeholder="Notes for this exercise">' + esc(e.notes) + "</textarea>";
  return h + "</div>";
}
/* "Next time" after a deload-week session (when next week is normal): build on the last normal session instead. */
function nextBase(exId, date, sid) { const nd = addD(date, 7); return deloadAt(date) && !deloadAt(nd) ? lastPerf(exId, nd, null, sid, true) : null; }
function afterSuggest(e) {
  const ex = EXE(e), sets = e.sets.filter(s => !s.warm && s.done && s.r != null).map(s => ({ w: s.w || 0, r: s.r }));
  if (!sets.length) return { text: "–", cls: "" };
  const nd = addD(S.active ? S.active.date : today(), 7), rg = rangeFor(ex, nd);
  const d0 = S.active ? S.active.date : today();
  return suggest(ex, nextBase(e.ex, d0, S.active && S.active.id) || { date: d0, sets }, rg, d0, nd);
}
function rerenderCard(i) { const old = $("#ex-" + i); if (!old) return; old.outerHTML = exCard(S.active.exercises[i], i); bindCard($("#ex-" + i)); refreshPain(); }
function refreshPain() { const A = S.active, w = $("#wkPain"); if (!A || !w) return; const p = A.pain || A.exercises.some(e => e.pain || e.sets.some(s => s.pain)); w.innerHTML = p ? painCard("Pain flagged in this workout") : ""; }
function bindWorkout(el) {
  el.querySelectorAll(".ex").forEach(bindCard);
  $("#addEx").onclick = addExercise;
  $("#wkNotes").oninput = e => { S.active.notes = e.target.value; save(); };
  $("#wkPainSw").onchange = e => { S.active.pain = e.target.checked; save(); refreshPain(); };
  $("#finBtn").onclick = finishWorkout;
  $("#discBtn").onclick = () => confirmSheet(S.active.editing ? "Cancel editing?" : "Discard workout?", S.active.editing ? "Your changes will be lost. The saved session stays as it was." : "All sets in this workout will be deleted.", S.active.editing ? "Cancel editing" : "Discard", () => { const ed = S.active.editing, id = S.active.id; S.active = null; save(); go(ed ? "summary/" + id : "today"); }, true);
}
/* Swipe a set row left to reveal Delete (fallbacks: long-press or the set-number menu). */
function bindSwipe(card, i) {
  card.querySelectorAll("tbody tr").forEach((tr, j) => {
    let x0 = null, y0 = 0, lp = null;
    tr.addEventListener("pointerdown", ev => { x0 = ev.clientX; y0 = ev.clientY; clearTimeout(lp); if (!ev.target.closest("input,button")) lp = setTimeout(() => { if (x0 != null) { x0 = null; setMenu(i, j); } }, 600); });
    tr.addEventListener("pointermove", ev => { if (x0 == null) return; const dx = ev.clientX - x0, dy = ev.clientY - y0; if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(lp); if (Math.abs(dy) > 24) { x0 = null; return; } if (dx < -36) { card.querySelectorAll("tr.sw-open").forEach(r => r !== tr && r.classList.remove("sw-open")); tr.classList.add("sw-open"); x0 = null; } else if (dx > 24) { tr.classList.remove("sw-open"); x0 = null; } });
    const end = () => { x0 = null; clearTimeout(lp); }; tr.addEventListener("pointerup", end); tr.addEventListener("pointercancel", end);
  });
}
function bindCard(card) {
  const i = +card.dataset.i, e = S.active.exercises[i];
  bindSwipe(card, i);
  card.querySelectorAll("input[data-f]").forEach(inp => {
    inp.oninput = () => { const s = e.sets[+inp.dataset.j], f = inp.dataset.f, v = inp.value.trim(); if (f === "w") s.w = v === "" ? null : parseW(v); else { const n = parseInt(v, 10); s[f] = isNaN(n) ? null : n; } save(); };
    inp.onfocus = () => { try { inp.select(); } catch (x) {} };
  });
  card.querySelectorAll("[data-a]").forEach(b => {
    const a = b.dataset.a;
    if (a === "notes") { b.oninput = () => { e.notes = b.value; save(); }; return; }
    b.onclick = () => {
      if (a === "tick") tickSet(i, +b.dataset.j);
      else if (a === "prev") copyPrev(i, +b.dataset.j);
      else if (a === "sdel") { e.sets.splice(+b.dataset.j, 1); save(); rerenderCard(i); toast("Set deleted"); }
      else if (a === "info") exInfo(e.ex);
      else if (a === "add") { const last = e.sets[e.sets.length - 1] || {}; e.sets.push({ w: null, r: null, rir: null, warm: false, done: false, pain: false, pw: last.w != null ? last.w : last.pw, pr: last.r != null ? last.r : last.pr }); save(); rerenderCard(i); }
      else if (a === "note") { e.noteOpen = true; rerenderCard(i); const t = $("#ex-" + i + " textarea"); t && t.focus(); }
      else if (a === "pain") { e.pain = !e.pain; save(); rerenderCard(i); }
      else if (a === "set") setMenu(i, +b.dataset.j);
      else if (a === "menu") exMenu(i);
    };
  });
}
/* Tap "Previous" → copy last time's weight × reps into this row. */
function copyPrev(i, j) {
  const e = S.active.exercises[i], s = e.sets[j], ex = EXE(e); if (!e.prev || !s) return;
  let wk = 0, wn = 0, pv = null; e.sets.forEach((x, k) => { const p0 = x.warm ? e.prev.warm[wk++] : e.prev.work[wn++]; if (k === j) pv = p0; });
  if (!pv) return; if (hasLoad(ex)) s.w = pv.w; s.r = pv.r; save(); rerenderCard(i);
}
function tickSet(i, j) {
  const e = S.active.exercises[i], s = e.sets[j], ex = EXE(e);
  s.done = !s.done;
  if (s.done) {
    if (s.w == null) s.w = hasLoad(ex) ? (s.pw || 0) : 0;
    if (s.r == null) { if (s.pr == null) { s.done = false; toast("Enter reps first"); rerenderCard(i); return; } s.r = s.pr; }
    if (!S.active.editing) { const sr = smartRest(ex, s, e.rg), sec = sr.sec; S.active.rest = { start: now(), end: now() + sec * 1000, total: sec, label: (s.warm ? "Warm-up · " : "") + ex.name, why: sr.why, beeped: false }; }
  }
  const pr = livePRs(e, j);
  sfx(s.done ? "tick" : "untick");
  if (pr.fresh && !S.active.editing) { e.prAt = Date.now(); setTimeout(() => fx("pr"), 120); }
  save(); rerenderCard(i); updateRestBar();
}
/* PRs of this exercise so far in the active workout; `fresh` = the set just ticked created a new one. */
function livePRs(e, j) {
  const A = S.active, mk = skip => computePRs({ id: A.id, date: A.date, start: A.start, exercises: [{ ex: e.ex, sets: e.sets.filter((x, k) => x.done && k !== skip).map(x => ({ w: x.w || 0, r: x.r, warm: !!x.warm })) }] });
  const after = mk(-1), s = e.sets[j];
  e.pr = after.length;
  if (!s || !s.done || s.warm) return { fresh: false };
  const before = mk(j);
  return { fresh: after.some(p => !before.some(b => b.kind === p.kind && b.text === p.text)) };
}
function setMenu(i, j) {
  const e = S.active.exercises[i], s = e.sets[j];
  sheet("<h2>Set options</h2>" + '<button class="opt" data-x="warm">' + (s.warm ? "Make it a working set" : "Make it a warm-up set") + '</button><button class="opt" data-x="pain">' + (s.pain ? "Remove pain flag" : "⚠ Pain on this set") + '</button><button class="opt danger" data-x="del">Delete set</button>', sh => {
    sh.querySelectorAll("[data-x]").forEach(b => b.onclick = () => { const x = b.dataset.x; if (x === "warm") s.warm = !s.warm; if (x === "pain") s.pain = !s.pain; if (x === "del") e.sets.splice(j, 1); closeSheet(); save(); rerenderCard(i); });
  });
}
function exMenu(i) {
  const e = S.active.exercises[i], ex = EX(e.ex), orig = e.swappedFrom ? EX(e.swappedFrom) : null;
  const alts = Array.from(new Set((ex.alts || []).concat(orig ? [e.swappedFrom].concat(orig.alts || []) : []))).filter(a => a !== e.ex && EX(a));
  sheet("<h2>" + esc(ex.name) + "</h2>" + (alts.length ? '<div class="kicker" style="margin-top:6px">Swap for</div>' + alts.map(a => '<button class="opt" data-sw="' + a + '"><span class="ico t' + EX(a).tier + '">' + ic(EX(a).icon) + '</span><span class="sp">' + esc(EX(a).name) + '<br><span class="small mut">' + EX(a).sets + " × " + rgTxt(EX(a), rangeFor(EX(a), S.active.date)) + "</span></span>" + ic("swap", 18) + "</button>").join("") : '<p class="mut">No alternatives listed in program.json.</p>') +
    '<div class="kicker" style="margin-top:12px">Exercise</div>' + (i > 0 ? '<button class="opt" data-x="up">Move up</button>' : "") + (i < S.active.exercises.length - 1 ? '<button class="opt" data-x="down">Move down</button>' : "") + '<button class="opt" data-x="warm">+ Add warm-up set</button><button class="opt danger" data-x="rm">Remove exercise</button>', sh => {
    sh.querySelectorAll("[data-sw]").forEach(b => b.onclick = () => { const nid = b.dataset.sw, from = e.swappedFrom || e.ex; const ne = mkEx(nid, S.active.date, S.active.start, S.active.id); ne.swappedFrom = nid === from ? undefined : from; ne.notes = e.notes; S.active.exercises[i] = ne; closeSheet(); save(); render(); toast("Swapped to " + EX(nid).name); });
    sh.querySelectorAll("[data-x]").forEach(b => b.onclick = () => {
      const x = b.dataset.x, L = S.active.exercises; closeSheet();
      if (x === "rm") { const done = e.sets.some(s => s.done); const doIt = () => { L.splice(i, 1); save(); render(); }; if (done) confirmSheet("Remove " + ex.name + "?", "Its ticked sets will be deleted.", "Remove", doIt, true); else doIt(); return; }
      if (x === "up") { L.splice(i - 1, 0, L.splice(i, 1)[0]); }
      if (x === "down") { L.splice(i + 1, 0, L.splice(i, 1)[0]); }
      if (x === "warm") { const f = e.sets[0] || {}; e.sets.unshift({ w: null, r: null, rir: null, warm: true, done: false, pain: false, pw: hasLoad(ex) ? r25((f.pw || 0) * 0.5) : 0, pr: 8 }); }
      save(); render();
    });
  });
}
function addExercise() {
  pickExercise("Add exercise", id => { S.active.exercises.push(mkEx(id, S.active.date, S.active.start, S.active.id)); save(); render(); setTimeout(() => { const c = $("#ex-" + (S.active.exercises.length - 1)); c && c.scrollIntoView({ block: "center" }); }, 50); });
}
/* Rest timer: computed from timestamps so it survives screen lock / reload. */
function updateRestBar() {
  const bar = $("#restbar"), A = S.active;
  if (VIEW !== "workout" || !A || !A.rest) { bar.classList.add("hide"); return; }
  const R = A.rest, left = (R.end - now()) / 1000;
  if (left < -20) { A.rest = null; save(); bar.classList.add("hide"); return; }
  if (left > 0 && left <= 3.05) { const c = Math.ceil(left); if (R.cd !== c) { R.cd = c; if (left > c - 0.6) sfx("count"); } }
  if (left <= 0 && !R.beeped) { R.beeped = true; save(); if (left > -3) fx("restEnd"); }
  bar.classList.remove("hide"); bar.classList.toggle("over", left <= 0);
  const pct = clamp((1 - left / R.total) * 100, 0, 100);
  if (!bar.firstChild) {
    bar.innerHTML = '<div class="rp"></div><div class="rwhy hide" id="rW"></div><div class="rt num" id="rT"></div><div class="sp"><div class="rl" id="rL"></div></div><button class="btn sm" id="rM" aria-label="Minus 15 seconds">−15</button><button class="btn sm" id="rP" aria-label="Plus 15 seconds">+15</button><button class="btn sm pri" id="rS">Skip</button>';
    $("#rM").onclick = () => { if (S.active.rest) { S.active.rest.end -= 15000; S.active.rest.total = Math.max(15, S.active.rest.total - 15); save(); updateRestBar(); } };
    $("#rP").onclick = () => { if (S.active.rest) { if (S.active.rest.end < now()) { S.active.rest.end = now(); S.active.rest.beeped = false; } S.active.rest.end += 15000; S.active.rest.total += 15; save(); updateRestBar(); } };
    $("#rS").onclick = () => { S.active.rest = null; save(); updateRestBar(); };
  }
  bar.querySelector(".rp").style.width = pct + "%";
  $("#rT").textContent = left > 0 ? fdur(Math.ceil(left)) : "Go!";
  $("#rL").innerHTML = left > 0 ? "Rest<br>" + esc(R.label) : "Rest over<br>Next set";
  const rw = $("#rW"), why = left > 0 && R.why ? R.why : ""; if (rw.textContent !== why) rw.textContent = why; rw.classList.toggle("hide", !why); bar.classList.toggle("why", !!why);
  $("#rS").textContent = left > 0 ? "Skip" : "OK";
}
function sessVolume(s) { let v = 0, n = 0; (s.exercises || []).forEach(e => { const ex = EX(e.ex); e.sets.forEach(x => { if (x.warm) return; n++; if (ex && (ex.unit === "kg" || ex.unit === "+kg")) v += ((x.w || 0) + barKg(ex)) * (x.r || 0); }); }); return { v, n }; }
let JUSTFIN = null;
function finishWorkout() {
  const A = S.active; let undone = 0, done = 0;
  A.exercises.forEach(e => e.sets.forEach(s => { if (s.done) done++; else if (s.w != null || s.r != null || !s.warm) undone++; }));
  if (!done) { confirmSheet("No sets ticked", "Tick ✓ on the sets you did. Discard this workout instead?", "Discard", () => { S.active = null; save(); go("today"); }, true); return; }
  const doIt = () => {
    const sess = { id: A.id, type: "gym", key: A.key, title: A.title, date: A.date, start: A.start, end: A.editing ? A.end : now(), notes: A.notes, pain: !!A.pain, updated: now() };
    sess.durS = A.editing ? A.durS : Math.round((sess.end - sess.start) / 1000);
    if (A.imported) sess.imported = true;
    sess.exercises = A.exercises.map(e => ({ ex: e.ex, name: e.name, swappedFrom: e.swappedFrom, notes: e.notes, pain: !!e.pain, sets: e.sets.filter(s => s.done).map(s => ({ w: s.w || 0, r: s.r, rir: s.rir, warm: !!s.warm, pain: !!s.pain })) })).filter(e => e.sets.length);
    sess.prs = computePRs(sess);
    const ix = S.sessions.findIndex(s => s.id === sess.id);
    if (ix >= 0) S.sessions[ix] = sess; else S.sessions.push(sess);
    S.active = null; save(true); JUSTFIN = sess.id;
    $("#restbar").classList.add("hide");
    go("summary/" + sess.id);
    if (!A.editing) { fx("done"); if (sess.prs.length) setTimeout(() => fx("pr"), 650); }
  };
  if (undone) confirmSheet("Finish workout?", undone + " set" + (undone > 1 ? "s" : "") + " not ticked will be left out.", A.editing ? "Save" : "Finish", doIt); else doIt();
}
function editSession(id) {
  if (S.active) { toast("Finish or discard the current workout first"); go("workout"); return; }
  const s = S.sessions.find(x => x.id === id); if (!s) return;
  S.active = { id: s.id, type: "gym", key: s.key, title: s.title, date: s.date, start: s.start, end: s.end, durS: s.durS, imported: s.imported, notes: s.notes || "", pain: !!s.pain, editing: true, rest: null,
    exercises: s.exercises.map(e => { const m = EX(e.ex) ? mkEx(e.ex, s.date, s.start || 0, s.id) : null; return { ex: e.ex, name: e.name, swappedFrom: e.swappedFrom, notes: e.notes || "", pain: !!e.pain, sg: m ? m.sg : { text: "", cls: "" }, rg: m ? m.rg : null, sets: e.sets.map(x => ({ w: x.w, r: x.r, rir: x.rir == null ? null : x.rir, warm: !!x.warm, pain: !!x.pain, done: true, pw: x.w, pr: x.r })) }; }).filter(e => EX(e.ex)) };
  save(); go("workout");
}

/* ---------- Session detail / summary ---------- */
function routeSVG(pts, H) {
  if (!pts || pts.length < 2) return "";
  H = H || 200; const W = 360;
  const lat0 = pts[0][0] * Math.PI / 180, xs = pts.map(p => p[1] * Math.cos(lat0)), ys = pts.map(p => -p[0]);
  const x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
  const sc = Math.min((W - 24) / ((x1 - x0) || 1e-9), (H - 24) / ((y1 - y0) || 1e-9)), ox = (W - (x1 - x0) * sc) / 2, oy = (H - (y1 - y0) * sc) / 2;
  const P2 = pts.map((p, i) => [ox + (xs[i] - x0) * sc, oy + (ys[i] - y0) * sc]);
  let d = "", seg = null; pts.forEach((p, i) => { d += (p[3] !== seg ? "M" : "L") + P2[i][0].toFixed(1) + " " + P2[i][1].toFixed(1); seg = p[3]; });
  const a = P2[0], b = P2[P2.length - 1];
  return '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Route"><path d="' + d + '" fill="none" stroke="var(--sec)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><circle cx="' + a[0] + '" cy="' + a[1] + '" r="6" fill="var(--ok)" stroke="var(--s2)" stroke-width="2"/><circle cx="' + b[0] + '" cy="' + b[1] + '" r="6" fill="var(--bad)" stroke="var(--s2)" stroke-width="2"/></svg>';
}
function tiles(arr) { return '<div class="stats3" style="margin:12px 0">' + arr.map(t => '<div class="tile"><div class="v">' + t[0] + '</div><div class="l">' + t[1] + "</div></div>").join("") + "</div>"; }
/* ---------- compare with last time ---------- */
function setStats(ex, sets) {
  const ws = sets.filter(x => !x.warm && x.r != null), L = hasLoad(ex);
  let best = null; ws.forEach(x => { if (!best || (L && (x.w || 0) > (best.w || 0)) || ((!L || (x.w || 0) === (best.w || 0)) && x.r > best.r)) best = x; });
  return { best, reps: ws.reduce((a, x) => a + (x.r || 0), 0), vol: ex.unit === "kg" || ex.unit === "+kg" ? ws.reduce((a, x) => a + ((x.w || 0) + barKg(ex)) * (x.r || 0), 0) : null, n: ws.length };
}
/* d > 0 better, < 0 worse. */
const dlt = (d, txt) => '<span class="dl ' + (d > 0 ? "up" : d < 0 ? "dn" : "eq") + '">' + (d > 0 ? "▲ " : d < 0 ? "▼ " : "= ") + txt + "</span>";
const sgn = (v, f) => (v > 0 ? "+" : v < 0 ? "−" : "") + f(Math.abs(v));
/* Session score out of 10 (gym only). Parts that can't be judged are left out and the rest rescaled.
   Exercises 2 · Sets 3 · Reps in range 2 · Progress vs last time 2 · No pain 1. */
function sessionScore(s) {
  if (!s || s.type !== "gym" || s.imported) return null;
  const parts = [], rt = s.key ? routine(s.key) : null;
  const logged = (s.exercises || []).filter(e => EXH(e.ex) && e.sets.some(x => !x.warm && x.r != null));
  if (!logged.length) return null;
  const planIds = rt ? rt.items.map(i => i.ex) : null;
  if (planIds && planIds.length) {
    const done = planIds.filter(id => logged.some(e => e.ex === id)), miss = planIds.filter(id => done.indexOf(id) < 0);
    parts.push({ k: "Exercises", max: 2, got: 2 * done.length / planIds.length, txt: done.length + " of " + planIds.length + " done" + (miss.length ? " · missed " + miss.map(id => (EXH(id) || {}).name || id).join(", ") : "") });
    let want = 0, got = 0; planIds.forEach(id => { const ex = EXH(id); if (!ex) return; const n = deloadAt(s.date) ? Math.max(1, (ex.sets || 2) - 1) : ex.sets || 2; want += n; const e = logged.find(x => x.ex === id); if (e) got += Math.min(n, e.sets.filter(x => !x.warm && x.r != null).length); });
    if (want) parts.push({ k: "Working sets", max: 3, got: 3 * got / want, txt: got + " of " + want + " planned" });
  }
  let inR = 0, tot = 0; logged.forEach(e => { const ex = EXH(e.ex), rg = rangeFor(ex, s.date); if (!rg || measure(ex) !== "reps") return; e.sets.forEach(x => { if (x.warm || x.r == null) return; tot++; if (x.r >= rg.lo) inR++; }); });
  if (tot) parts.push({ k: "Reps in range", max: 2, got: 2 * inR / tot, txt: inR + " of " + tot + " sets reached the bottom of the range" });
  let pg = 0, pn = 0, up = 0, dn = 0; if (!deloadAt(s.date)) logged.forEach(e => { // deload week: lighter on purpose, progress not judged
    const ex = EXH(e.ex), lp = lastPerf(e.ex, s.date, s.start, s.id, true); if (!lp || daysBetween(lp.date, s.date) > 28) return;
    const val = sets => measure(ex) === "reps" && hasLoad(ex) ? Math.max.apply(null, sets.map(x => e1rm(ex, { w: x.w || 0, r: x.r }, s.date) || 0)) : Math.max.apply(null, sets.map(x => x.r || 0));
    const c = val(e.sets.filter(x => !x.warm && x.r != null)), o = val(lp.sets); if (!o) return;
    pn++; if (c > o * 1.01) { pg += 1; up++; } else if (c >= o * 0.97) pg += 0.75; else { pg += 0.25; dn++; }
  });
  if (pn) parts.push({ k: "Progress", max: 2, got: 2 * pg / pn, txt: up + " better · " + (pn - up - dn) + " held · " + dn + " lower vs last time" });
  parts.push({ k: "No pain", max: 1, got: sessPain(s) ? 0 : 1, txt: sessPain(s) ? "pain logged" : "no pain" });
  const mx = parts.reduce((a, p) => a + p.max, 0), g = parts.reduce((a, p) => a + p.got, 0);
  return { score: Math.round(g / mx * 100) / 10, parts };
}
function scoreWord(v) { return v >= 9 ? "Excellent" : v >= 7.5 ? "Strong" : v >= 6 ? "Solid" : v >= 4.5 ? "Okay" : "Rough"; }
function scoreHTML(s) {
  const sc = sessionScore(s); if (!sc) return "";
  const ps = prevRoutineSession(s), pv = ps ? sessionScore(ps) : null, d = pv ? Math.round((sc.score - pv.score) * 10) / 10 : null;
  const tip = sc.parts.filter(p => p.got < p.max * 0.75).sort((a, b) => (a.got / a.max) - (b.got / b.max))[0];
  const tips = { "Exercises": "Do every exercise in the routine, even one quick set.", "Working sets": "Do both hard sets per exercise; that second set is the one that builds muscle.", "Reps in range": "Pick a weight you can lift for the full rep range.", "Progress": "Beat last time by 1 rep or 2.5 kg on at least one lift.", "No pain": "Pain logged: go lighter and check with the pain rules." };
  return '<div class="card" id="scoreCard"><h3>Session score</h3><div class="row" style="align-items:baseline;gap:10px;margin:4px 0 10px"><span class="disp num" style="font-size:44px;font-weight:800">' + sc.score.toFixed(1) + '</span><span class="mut">/ 10 · ' + scoreWord(sc.score) + "</span>" + (d != null ? '<span class="dl ' + (d > 0 ? "up" : d < 0 ? "dn" : "eq") + '" style="margin-left:auto">' + (d > 0 ? "▲ +" : d < 0 ? "▼ " : "= ") + (d ? d.toFixed(1) : "same") + " vs " + fshort(ps.date) + "</span>" : "") + "</div>" +
    sc.parts.map(p => '<div style="margin:8px 0"><div class="row small"><span class="sp">' + p.k + '</span><b class="num">' + (Math.round(p.got * 10) / 10) + " / " + p.max + '</b></div><div style="height:6px;border-radius:3px;background:var(--line);margin:4px 0"><div style="height:6px;border-radius:3px;background:var(--pri);width:' + Math.round(p.got / p.max * 100) + '%"></div></div><div class="tiny mut">' + esc(p.txt) + "</div></div>").join("") +
    (tip ? '<div class="note small" style="margin-top:10px"><b>To score higher next time:</b> ' + tips[tip.k] + "</div>" : "") + "</div>";
}
function prevRoutineSession(s) {
  const prev = sortedSessions().filter(x => x.type === "gym" && x.id !== s.id && before(x, s.date, s.start || Infinity));
  for (let i = prev.length - 1; i >= 0; i--) if (s.key && prev[i].key === s.key) return prev[i];
  const ids = (s.exercises || []).map(e => e.ex);
  for (let i = prev.length - 1; i >= 0; i--) if ((prev[i].exercises || []).filter(e => ids.indexOf(e.ex) >= 0).length >= 2) return prev[i];
  return null;
}
function compareHTML(s) {
  const rows = (s.exercises || []).map(e => {
    const ex = EXH(e.ex); if (!ex) return "";
    const last = lastPerf(e.ex, s.date, s.start || Infinity, s.id), cur = setStats(ex, e.sets);
    if (!cur.best) return "";
    if (!last) return '<div class="cmp"><div class="cn">' + esc(ex.name) + '</div><div class="small mut">First time logged: best ' + esc(fmtSet(ex, cur.best)) + "</div></div>";
    const old = setStats(ex, last.sets), L = hasLoad(ex);
    const dw = L ? (cur.best.w || 0) - (old.best.w || 0) : 0, dr = cur.best.r - old.best.r;
    const bestD = L && dw !== 0 ? dlt(dw, sgn(dw, v => dispW(v) + " " + wu())) : dlt(dr, dr ? sgn(dr, v => v + (measure(ex) === "s" ? " s" : " reps")) : "same");
    const unit = measure(ex) === "s" ? " s" : measure(ex) === "m" ? " m" : " reps", drep = cur.reps - old.reps;
    const vol = cur.vol != null && old.vol != null ? dlt(cur.vol - old.vol, cur.vol - old.vol ? sgn(cur.vol - old.vol, v => dispW(v) + " " + wu()) : "same") : "";
    return '<div class="cmp"><div class="row"><div class="cn sp">' + esc(ex.name) + '</div><span class="tiny mut">vs ' + fshort(last.date) + "</span></div>" +
      '<div class="cg"><div><span class="cl">Best set</span><b>' + esc(fmtSet(ex, cur.best)) + '</b><span class="tiny mut">was ' + esc(fmtSet(ex, old.best)) + "</span>" + bestD + "</div>" +
      '<div><span class="cl">Total' + (unit === " reps" ? " reps" : unit) + "</span><b>" + cur.reps + '</b><span class="tiny mut">was ' + old.reps + "</span>" + dlt(drep, drep ? sgn(drep, v => v + unit) : "same") + "</div>" +
      (vol ? '<div><span class="cl">Volume</span><b>' + dispW(cur.vol) + '</b><span class="tiny mut">was ' + dispW(old.vol) + "</span>" + vol + "</div>" : "<div></div>") + "</div></div>";
  }).join("");
  const ps = prevRoutineSession(s), vo = sessVolume(s);
  let tot = "";
  if (ps) {
    const pv = sessVolume(ps), dd = s.durS != null && ps.durS != null ? s.durS - ps.durS : null;
    tot = '<div class="kicker" style="margin:4px 0 6px">Session vs ' + esc(ps.title || "last session") + " · " + fshort(ps.date) + '</div><div class="stats3 cmpt">' +
      '<div class="tile"><div class="l">Duration</div><div class="v">' + (s.durS == null ? "–" : s.durS < 60 ? "<1 min" : Math.round(s.durS / 60) + " min") + "</div>" + (dd == null ? '<span class="dl eq">no time last</span>' : '<span class="dl eq">' + sgn(Math.round(dd / 60), v => v + " min") + "</span>") + "</div>" +
      '<div class="tile"><div class="l">Volume ' + wu() + '</div><div class="v">' + dispW(vo.v) + "</div>" + dlt(vo.v - pv.v, vo.v - pv.v ? sgn(vo.v - pv.v, v => dispW(v)) : "same") + "</div>" +
      '<div class="tile"><div class="l">Working sets</div><div class="v">' + vo.n + "</div>" + dlt(vo.n - pv.n, vo.n - pv.n ? sgn(vo.n - pv.n, v => v) : "same") + "</div></div>";
  }
  if (!rows && !tot) return "";
  return '<div class="card" id="cmpCard"><h3>Compared with last time</h3>' + tot + rows + '<p class="tiny mut" style="margin-top:8px">▲ better · ▼ lower · = same. Best set = heaviest weight (then most reps). Volume = weight × reps of working sets.</p></div>';
}
function deleteSession(id) {
  confirmSheet("Delete this session?", "This can't be undone.", "Delete", () => { S.sessions = S.sessions.filter(s => s.id !== id); S.deleted[id] = now(); save(true); toast("Deleted"); go("history"); }, true);
}
function rSummary(el) {
  const s = liveSessions().find(x => x.id === ARG);
  if (!s) { el.innerHTML = '<div class="card"><p>Session not found.</p><a class="btn" href="#history">History</a></div>'; return; }
  let h = '<div class="card hero"><div class="kicker ' + (s.type === "run" ? "sec" : s.type === "hyrox" ? "ok" : "pri") + '">' + fdate(s.date, true) + (s.start ? " · " + new Date(s.start).toTimeString().slice(0, 5) : "") + "</div><h2>" + esc(sessionTitle(s)) + "</h2>" + (s.imported ? '<span class="pill">Imported history</span> ' : "") + (s.source === "manual" ? '<span class="pill">Added manually</span> ' : "") + (s.source === "gps" ? '<span class="pill">GPS</span> ' : "");
  const isNew = ARG === JUSTFIN; JUSTFIN = null;
  if (s.type === "gym") {
    const vo = sessVolume(s);
    h += tiles([[s.durS == null ? "–" : s.durS < 60 ? "<1 min" : Math.round(s.durS / 60) + " min", "Duration"], [vo.n, "Working sets"], [vo.v ? (dispW(vo.v) >= 10000 ? (Math.round(vo.v / 100) / 10) + "k" : dispW(vo.v)) : "–", "Volume " + wu()]]) + "</div>";
    if (sessPain(s)) h += painCard("Pain logged in this session");
    h += '<div class="card"><h3>' + ic("trophy", 18) + " Personal records</h3>" + ((s.prs || []).length ? s.prs.map(p => '<div class="pr' + (isNew ? " pop" : "") + '"><span class="tro">' + ic("trophy", 18) + "</span><span>" + esc(p.text) + "</span></div>").join("") : '<p class="mut small">No new PRs this time' + (s.imported ? " (imported sessions are the baseline)" : "") + ".</p>") + "</div>";
    const mc = muscleSets([s]), mk = Object.keys(mc).filter(m => mc[m] > 0).sort((a, b) => mc[b] - mc[a]);
    h += '<div class="card" id="musToday"><h3>Muscles trained ' + (s.date === today() ? "today" : "this session") + "</h3>" + (mk.length ? '<div class="mm-big">' + MM.svg(heatFills(mc, [1, 2, 4]), { cls: "lg", label: "Muscles trained: " + mk.map(m => mName(m) + " " + mc[m] + " sets").join(", ") }) + '<div class="mm-cap"><span>Front</span><span>Back</span></div></div>' + heatLegend(["under 2 sets", "2–3", "4+"]) + '<p class="small mut" style="margin-top:8px">' + esc(mk.map(m => mName(m) + " " + mc[m]).join(" · ")) + '</p><p class="tiny mut">Working sets; secondary muscles count ½.</p>' : '<p class="small mut">No working sets logged.</p>') + "</div>";
    h += scoreHTML(s);
    h += compareHTML(s);
    if (!s.imported) h += proteinCard(s.date, s.date === today() ? "Protein today" : "Protein that day · " + fdate(s.date), "protSum");
    h += '<div class="card"><h3>Exercises</h3>' + s.exercises.map(e => {
      const ex = EXH(e.ex); if (!ex) return "";
      const ws = e.sets.filter(x => !x.warm), wm = e.sets.filter(x => x.warm);
      const sg = ws.length ? suggest(ex, nextBase(e.ex, s.date, s.id) || { date: s.date, sets: ws.map(x => ({ w: x.w || 0, r: x.r })) }, rangeFor(ex, addD(s.date, 7)), s.date, addD(s.date, 7)) : null;
      return '<div style="padding:10px 0;border-bottom:var(--hair) solid var(--line)"><div class="row"><span class="ico t' + ex.tier + '">' + ic(ex.icon, 18) + '</span><b class="sp">' + esc(ex.deleted ? (e.name || ex.name) + " (deleted exercise)" : ex.name) + "</b>" + (e.pain ? '<span class="pill bad">Pain</span>' : "") + '</div><div class="small" style="margin-top:6px">' + (wm.length ? '<span class="mut">Warm-up: ' + wm.map(x => esc(fmtSet(ex, x))).join(", ") + "</span><br>" : "") + "Working: " + ws.map(x => esc(fmtSet(ex, x)) + (x.rir != null ? " @" + x.rir : "") + (x.pain ? " ⚠" : "")).join(", ") + "</div>" + (sg ? '<div class="sugg ' + sg.cls + '" style="margin-bottom:0">Next time: ' + sg.text + "</div>" : "") + (e.notes ? '<p class="small mut">' + esc(e.notes) + "</p>" : "") + "</div>";
    }).join("") + "</div>";
  } else if (s.type === "run") {
    const km = s.distM / 1000;
    h += tiles([[km.toFixed(2), "km"], [fdur(s.durS), "Time"], [fpace(s.durS / km), "Avg /km"]]) + "</div>";
    if (s.pain) h += painCard("Pain logged on this run");
    if (s.points && s.points.length > 1) h += '<div class="mapbox" style="height:auto;padding:6px">' + routeSVG(s.points) + "</div>";
    if (s.splits && s.splits.length) { let prev = 0; h += '<div class="card"><h3>Splits</h3><table class="t"><thead><tr><th>Km</th><th>Split</th><th>Total</th></tr></thead><tbody>' + s.splits.map((t, i) => { const r = "<tr><td>" + (i + 1) + "</td><td>" + fdur(t - prev) + "</td><td>" + fdur(t) + "</td></tr>"; prev = t; return r; }).join("") + "</tbody></table></div>"; }
    if (s.laps && s.laps.length) h += '<div class="card"><h3>Intervals</h3><table class="t"><thead><tr><th>Rep</th><th>Time</th><th>Distance</th><th>Target</th></tr></thead><tbody>' + s.laps.map(l => "<tr><td>" + l.rep + "</td><td>" + fdur(l.s) + "</td><td>" + Math.round(l.m) + " m</td><td>" + (l.s >= P.intervals.targetS[0] - 3 && l.s <= P.intervals.targetS[1] + 3 ? '<span class="pill ok">✓</span>' : l.s < P.intervals.targetS[0] ? '<span class="pill warn">fast</span>' : '<span class="pill warn">slow</span>') + "</td></tr>").join("") + "</tbody></table></div>";
  } else if (s.type === "hyrox") {
    h += tiles([[(s.rounds || []).length, "Rounds"], [fdur(s.workS || 0), "Work time"], [fdur(s.totalS || 0), "Total incl. rest"]]) + "</div>";
    if (s.pain) h += painCard("Pain logged in this circuit");
    h += hyroxCompare(s);
  }
  if (s.notes) h += '<div class="card"><h3>Notes</h3><p class="small">' + esc(s.notes) + "</p></div>";
  h += '<div class="btns">' + (s.type !== "hyrox" || true ? '<button class="btn" id="edB">Edit</button>' : "") + '<button class="btn bad" id="dlB">Delete</button></div><a class="btn block pri" href="#today" style="margin-top:10px">Done</a>';
  el.innerHTML = h;
  $("#edB").onclick = () => s.type === "gym" ? editSession(s.id) : s.type === "run" ? manualRun(s.runType, s) : editHyrox(s);
  $("#dlB").onclick = () => deleteSession(s.id);
}

/* ---------- Run tracker ---------- */
let RUNTYPE = null, WATCH = null, WL = null, mapEl = null, LMAP = null, LLINES = null, LDOT = null, lastRunSave = 0;
const hav = (a, b) => { const R = 6371000, r = Math.PI / 180, dl = (b.lat - a.lat) * r, dn = (b.lng - a.lng) * r, x = Math.sin(dl / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
function runElapsed(t) { const R = S.run; if (!R) return 0; t = t || Date.now(); return R.segs.reduce((a, s) => a + Math.max(0, Math.min(s.b || t, t) - s.a), 0) / 1000; }
function ivlPhases() { const I = P.intervals, ph = [{ k: "warm", dur: I.warmupS, name: "Warm-up jog" }]; for (let r = 1; r <= I.reps; r++) { ph.push({ k: "work", rep: r, m: I.workM, name: "Rep " + r + " of " + I.reps }); if (r < I.reps) ph.push({ k: "rest", rep: r, dur: I.restS, name: "Easy jog" }); } ph.push({ k: "cool", dur: I.cooldownS, name: "Cool-down" }); return ph; }
function curPace() { const R = S.run; if (!R || R.paused) return NaN; const seg = R.segs.length - 1, t = Date.now(), pts = R.pts.filter(p => p[3] === seg && p[2] >= t - 30000); if (pts.length < 2) return NaN; let d = 0; for (let i = 1; i < pts.length; i++) d += hav({ lat: pts[i - 1][0], lng: pts[i - 1][1] }, { lat: pts[i][0], lng: pts[i][1] }); const dt = (pts[pts.length - 1][2] - pts[0][2]) / 1000; if (d < 8 || dt < 3) return NaN; return dt / (d / 1000); }
function startRun(type) {
  if (S.run) return;
  if (!("geolocation" in navigator)) { toast("GPS not available on this device"); return; }
  const t = Date.now();
  S.run = { id: uid("r"), runType: type, date: today(), start: t, segs: [{ a: t }], pts: [], dist: 0, splits: [], laps: [], last: null, gps: null, rej: 0, paused: false, ph: type === "intervals" ? { i: 0, t0: 0, d0: 0 } : null };
  save(); watchOn(); wakeOn(); fx("runStart"); render();
}
function watchOn() {
  if (WATCH != null || !S.run) return;
  try { WATCH = navigator.geolocation.watchPosition(onPos, err => { if (S.run && err && err.code === 1) { S.run.gpsErr = "Location permission denied. Allow location for this site in Settings › Privacy › Location Services › Safari Websites."; liveTick(); } }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }); } catch (e) {}
}
function watchOff() { if (WATCH != null) try { navigator.geolocation.clearWatch(WATCH); } catch (e) {} WATCH = null; }
async function wakeOn() { try { if ("wakeLock" in navigator && !WL) { WL = await navigator.wakeLock.request("screen"); WL.addEventListener("release", () => { WL = null; }); } } catch (e) { WL = null; } }
function wakeOff() { try { WL && WL.release(); } catch (e) {} WL = null; }
function onPos(p) {
  const R = S.run; if (!R) return;
  const c = p.coords, t = p.timestamp || Date.now();
  R.gps = { acc: Math.round(c.accuracy), t: Date.now() }; R.gpsErr = "";
  if (R.paused) { liveTick(); return; }
  if (c.accuracy > 30) { R.rej++; liveTick(); return; }
  const seg = R.segs.length - 1, pt = { lat: c.latitude, lng: c.longitude }, L = R.last;
  if (L && L.seg === seg) {
    const d = hav(L, pt), dt = (t - L.t) / 1000;
    if (dt <= 0) return;
    if (d / dt > 8) { R.rej++; liveTick(); return; } // faster than 8 m/s = GPS jump
    if (d < 2) return; // jitter while standing
    const e0 = runElapsed(L.t), e1 = runElapsed(t), b0 = R.dist; R.dist += d;
    while (R.dist >= (R.splits.length + 1) * 1000) { const f = ((R.splits.length + 1) * 1000 - b0) / d; R.splits.push(Math.round(e0 + (e1 - e0) * f)); kmSplit(); }
  }
  R.pts.push([+c.latitude.toFixed(6), +c.longitude.toFixed(6), t, seg]); R.last = { lat: c.latitude, lng: c.longitude, t, seg };
  if (Date.now() - lastRunSave > 4000) { lastRunSave = Date.now(); save(); }
  liveTick(); mapUpdate();
}
function ivlAdvance(manual) {
  const R = S.run, ph = ivlPhases(); if (!R || !R.ph || R.ph.i >= ph.length) return;
  const cur = ph[R.ph.i], el = runElapsed();
  if (cur.k === "work") R.laps.push({ rep: cur.rep, s: Math.round(el - R.ph.t0), m: Math.round(R.dist - R.ph.d0) });
  R.ph = { i: R.ph.i + 1, t0: el, d0: R.dist }; save(); ivlCue(ph[R.ph.i]); liveTick();
}
/* Sound + voice for each km split and interval phase. */
function kmSplit() {
  const R = S.run, n = R.splits.length, sp = R.splits[n - 1] - (n > 1 ? R.splits[n - 2] : 0);
  fx("split");
  say("Kilometre " + n + ". Pace " + spokenDur(sp) + ". Time " + spokenDur(R.splits[n - 1]) + ".");
}
function ivlCue(nx) {
  if (!nx) { fx("done"); say("Intervals done. Cool-down complete."); return; }
  if (nx.k === "work") { fx("go"); say("Rep " + nx.rep + " of " + P.intervals.reps + ", go"); }
  else if (nx.k === "rest") { fx("recover"); say("Recover, " + spokenDur(nx.dur)); }
  else { fx("recover"); say(nx.name + ", " + spokenDur(nx.dur)); }
}
function ivlCheck() {
  const R = S.run; if (!R || !R.ph || R.paused) return; const ph = ivlPhases(); if (R.ph.i >= ph.length) return;
  const cur = ph[R.ph.i], el = runElapsed();
  if (cur.dur) { const left = cur.dur - (el - R.ph.t0), c = Math.ceil(left); if (left > 0 && c <= 3 && R.ph.cd !== c) { R.ph.cd = c; sfx("count"); } }
  if (cur.dur && el - R.ph.t0 >= cur.dur) ivlAdvance(); else if (cur.k === "work" && R.dist - R.ph.d0 >= cur.m) ivlAdvance();
}
function ivlHTML() {
  const R = S.run, ph = ivlPhases(); if (!R.ph) return "";
  if (R.ph.i >= ph.length) return '<div class="ivl"><div class="ph">Intervals done ✓</div><p class="small">Stop the run to save it.</p></div>';
  const cur = ph[R.ph.i], el = runElapsed() - R.ph.t0, I = P.intervals;
  let main = "", sub = "";
  if (cur.dur) { main = fdur(Math.max(0, cur.dur - el)); sub = cur.k === "rest" ? "Easy jog, then rep " + (cur.rep + 1) : cur.k === "warm" ? "Then 6 × 400 m" : "Then stop and save"; }
  else { main = Math.max(0, Math.round(cur.m - (R.dist - R.ph.d0))) + " m"; sub = fdur(el) + " · target " + fdur(I.targetS[0]) + "–" + fdur(I.targetS[1]) + " for 400 m"; }
  const nx = ph[R.ph.i + 1];
  return '<div class="ivl"><div class="row"><span class="kicker sec sp">' + (cur.k === "work" ? "Work · 400 m" : cur.k === "rest" ? "Recovery " + fdur(I.restS) : cur.name) + '</span><span class="pill sec">Rep ' + (cur.rep || (cur.k === "cool" ? I.reps : 0)) + "/" + I.reps + '</span></div><div class="ph">' + esc(cur.name) + '</div><div class="cd" id="ivCd">' + main + '</div><div class="small" id="ivSub">' + esc(sub) + "</div>" + (R.laps.length ? '<div class="small mut" style="margin-top:6px">Reps: ' + R.laps.map(l => fdur(l.s)).join(" · ") + "</div>" : "") + '<button class="btn sm" id="ivNext" style="margin-top:10px">Next phase' + (nx ? ": " + esc(nx.name) : "") + " ›</button></div>";
}
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (loadLeaflet.p) return loadLeaflet.p;
  loadLeaflet.p = new Promise((res, rej) => {
    const css = document.createElement("link"); css.rel = "stylesheet"; css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"; css.integrity = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="; css.crossOrigin = ""; document.head.appendChild(css);
    const js = document.createElement("script"); js.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"; js.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="; js.crossOrigin = ""; js.onload = () => res(window.L); js.onerror = () => { loadLeaflet.p = null; rej(new Error("leaflet")); }; document.head.appendChild(js);
    setTimeout(() => rej(new Error("timeout")), 12000);
  });
  return loadLeaflet.p;
}
function mapMount(holder) {
  if (!mapEl) { mapEl = document.createElement("div"); mapEl.id = "map"; }
  holder.replaceWith(mapEl);
  loadLeaflet().then(L => {
    if (!LMAP) {
      LMAP = L.map(mapEl, { zoomControl: false, attributionControl: true }).setView([33.5731, -7.5898], 15);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(LMAP);
      LLINES = L.layerGroup().addTo(LMAP);
    }
    setTimeout(() => { LMAP.invalidateSize(); mapUpdate(true); }, 60);
  }).catch(() => { mapEl.dataset.fallback = "1"; mapUpdate(); });
}
function mapUpdate(fit) {
  const R = S.run; if (!R || !mapEl) return;
  if (mapEl.dataset.fallback) { mapEl.innerHTML = R.pts.length > 1 ? '<div style="padding:6px">' + routeSVG(R.pts, 200) + "</div>" : '<div class="mut small" style="padding:16px">Map unavailable offline. Your route is still recorded.</div>'; return; }
  if (!LMAP || !window.L) return;
  LLINES.clearLayers();
  const segs = {}; R.pts.forEach(p => { (segs[p[3]] = segs[p[3]] || []).push([p[0], p[1]]); });
  Object.values(segs).forEach(ll => { if (ll.length > 1) window.L.polyline(ll, { color: getComputedStyle(document.documentElement).getPropertyValue("--sec").trim() || "#ff8a3d", weight: 5 }).addTo(LLINES); });
  if (R.last) { window.L.circleMarker([R.last.lat, R.last.lng], { radius: 7, color: "#fff", weight: 2, fillColor: "#4da3ff", fillOpacity: 1 }).addTo(LLINES); if (fit && R.pts.length > 1) LMAP.fitBounds(R.pts.map(p => [p[0], p[1]]), { padding: [20, 20], maxZoom: 17 }); else LMAP.panTo([R.last.lat, R.last.lng], { animate: false }); }
}
function liveTick() {
  const R = S.run; if (!R || VIEW !== "run") return;
  ivlCheck();
  const el = runElapsed(), km = R.dist / 1000, set = (id, v) => { const e = document.getElementById(id); if (e && e.textContent !== v) e.textContent = v; };
  set("rTime", fdur(el)); set("rDist", km.toFixed(2)); set("rAvg", km > 0.02 ? fpace(el / km) : "–:––"); set("rCur", fpace(curPace())); const rs = document.getElementById("rSplits"); if (rs) { const n = R.splits.length, v = n ? fdur(R.splits[n - 1] - (n > 1 ? R.splits[n - 2] : 0)) + '<span class="small mut" style="font-weight:600"> · km ' + n + "</span>" : "–"; if (rs.dataset.v !== v) { rs.dataset.v = v; rs.innerHTML = v; } }
  const g = $("#rGps"); if (g) g.innerHTML = R.gpsErr ? '<span class="dot err"></span>' + esc(R.gpsErr) : !R.gps ? '<span class="dot busy"></span>Waiting for GPS…' : '<span class="dot ' + (R.gps.acc <= 30 ? "ok" : "busy") + '"></span>GPS ±' + R.gps.acc + " m" + (R.paused ? " · paused" : "") + (Date.now() - R.gps.t > 15000 ? " · no signal for " + Math.round((Date.now() - R.gps.t) / 1000) + " s" : "");
  if (R.ph) { const box = $("#ivBox"), html = ivlHTML(); if (box && box.dataset.i !== String(R.ph.i)) { box.dataset.i = R.ph.i; box.innerHTML = html; bindIvl(); } else if (box) { const tmp = document.createElement("div"); tmp.innerHTML = html; const cd = tmp.querySelector("#ivCd"), sb = tmp.querySelector("#ivSub"); if (cd) set("ivCd", cd.textContent); if (sb) set("ivSub", sb.textContent); } }
  const sp = $("#rSpl"); if (sp && sp.dataset.n !== String(R.splits.length)) { sp.dataset.n = R.splits.length; let prev = 0; sp.innerHTML = R.splits.length ? '<table class="t"><thead><tr><th>Km</th><th>Split</th><th>Total</th></tr></thead><tbody>' + R.splits.map((t, i) => { const r = "<tr><td>" + (i + 1) + "</td><td>" + fdur(t - prev) + "</td><td>" + fdur(t) + "</td></tr>"; prev = t; return r; }).join("") + "</tbody></table>" : '<p class="small mut">Km splits appear here.</p>'; }
}
function bindIvl() { const b = $("#ivNext"); if (b) b.onclick = () => ivlAdvance(true); }
function rRun(el) {
  const R = S.run, ctr = $("#ctrls");
  if (!R) {
    ctr.classList.add("hide");
    const t = today(), pdef = sessDef(planKey(t)), def0 = pdef && pdef.kind === "run" ? pdef.runType : "easy";
    const type = RUNTYPE || def0;
    let h = '<div class="card"><div class="kicker sec">New run</div><div class="seg" id="rType" style="margin-top:10px">' + Object.keys(P.runTypes).map(k => '<button data-t="' + k + '" class="' + (k === type ? "on" : "") + '">' + esc(P.runTypes[k]) + "</button>").join("") + "</div>";
    const info = type === "intervals" ? P.sessions.run_intervals.text : type === "long" ? "Target today: " + longRunKm(t) + " km, easy. " + P.longRun.rule : type === "easy" ? P.sessions.run_easy.text : "All-out test or race. Previous 5K: about " + P.athlete.previous5kMin + " min (before 2–3 months off).";
    h += '<p class="small" style="margin:12px 0">' + esc(info) + '</p><button class="btn big sec" id="goRun">' + ic("play", 20) + " Start GPS run</button>";
    h += '<button class="btn block" id="manRun" style="margin-top:10px">Add run manually</button></div>';
    h += '<div class="note"><b>iPhone note:</b> a home-screen web app can\'t record GPS in the background or with the screen locked. Keep the app open; the screen is kept on while running (when supported). For runs recorded with a watch or another app, use <b>Add run manually</b>.</div>';
    const runs = sortedSessions().filter(s => s.type === "run").reverse().slice(0, 8);
    h += '<div class="sec-title"><h2>Recent runs</h2></div><div class="card tight">' + (runs.length ? '<div class="list">' + runs.map(s => '<button class="li" data-sess="' + s.id + '">' + sessIcon(s) + '<span class="sp"><span class="t">' + esc(sessionTitle(s)) + " · " + fshort(s.date) + '</span><br><span class="s">' + esc(sessionSub(s)) + '</span></span><span class="chev">›</span></button>').join("") + "</div>" : '<p class="mut small">No runs yet.</p>') + "</div>";
    el.innerHTML = h;
    el.querySelectorAll("#rType button").forEach(b => b.onclick = () => { RUNTYPE = b.dataset.t; render(); });
    $("#goRun").onclick = () => startRun(type);
    $("#manRun").onclick = () => manualRun(type);
    bindCommon(el);
    return;
  }
  let h = '<div class="row" style="margin-bottom:10px"><span class="pill sec">' + esc(P.runTypes[R.runType]) + '</span><span class="gps sp" id="rGps"></span></div>';
  if (R.ph) h += '<div id="ivBox" data-i="' + R.ph.i + '">' + ivlHTML() + "</div>";
  h += '<div class="live"><div class="metric big"><div class="l">Time</div><div class="v" id="rTime">0:00</div></div><div class="metric"><div class="l">Distance km</div><div class="v" id="rDist">0.00</div></div><div class="metric"><div class="l">Avg pace /km</div><div class="v" id="rAvg">–:––</div></div><div class="metric"><div class="l">Current /km</div><div class="v" id="rCur">–:––</div></div><div class="metric"><div class="l">Last km split</div><div class="v" id="rSplits">–</div></div></div>';
  if (R.paused) h += '<div class="note">Paused. Time and distance stop until you resume.</div>';
  h += '<div id="mapHold"></div><div class="card tight" id="rSpl" data-n="-1"></div>';
  h += '<p class="small mut">Keep the screen on and the app open: iPhone stops GPS for web apps when the screen locks.</p>';
  el.innerHTML = h;
  bindIvl();
  mapMount($("#mapHold"));
  ctr.classList.remove("hide");
  ctr.innerHTML = '<button class="btn" id="rPause">' + (R.paused ? "Resume" : "Pause") + '</button><button class="btn sec" id="rStop">Stop</button>';
  $("#rPause").onclick = () => { const t = Date.now(); if (R.paused) { R.segs.push({ a: t }); R.paused = false; wakeOn(); fx("runResume"); } else { R.segs[R.segs.length - 1].b = t; R.paused = true; fx("runPause"); } save(); render(); };
  $("#rStop").onclick = stopRun;
  liveTick();
}
function stopRun() {
  const R = S.run;
  sheet('<h2>Finish run?</h2><p class="mut">' + (R.dist / 1000).toFixed(2) + " km in " + fdur(runElapsed()) + '</p><label class="f"><span>Notes</span><textarea class="inp" id="rNotes" placeholder="How did it feel?"></textarea></label><div class="toggle"><span>Pain during the run</span><input type="checkbox" class="sw" id="rPain"></div><div class="btns" style="margin-top:12px"><button class="btn" id="rCancel">Keep going</button><button class="btn sec" id="rSave">Save run</button></div><button class="btn block ghost" id="rDiscard" style="color:var(--bad);margin-top:6px">Discard run</button>', sh => {
    $("#rCancel").onclick = closeSheet;
    $("#rDiscard").onclick = () => { closeSheet(); confirmSheet("Discard this run?", "The GPS track will be deleted.", "Discard", () => { watchOff(); wakeOff(); S.run = null; save(); render(); }, true); };
    $("#rSave").onclick = () => {
      const t = Date.now(); if (!R.paused) R.segs[R.segs.length - 1].b = t;
      if (R.ph) { const ph = ivlPhases(); if (R.ph.i < ph.length && ph[R.ph.i].k === "work" && R.dist - R.ph.d0 > 50) R.laps.push({ rep: ph[R.ph.i].rep, s: Math.round(runElapsed(t) - R.ph.t0), m: Math.round(R.dist - R.ph.d0) }); }
      let pts = R.pts; if (pts.length > 3000) { const k = Math.ceil(pts.length / 3000); pts = pts.filter((p, i) => i % k === 0 || i === pts.length - 1); }
      const s = { id: R.id, type: "run", runType: R.runType, date: R.date, start: R.start, durS: Math.round(runElapsed(t)), distM: Math.round(R.dist), splits: R.splits, laps: R.laps, points: pts, source: "gps", notes: $("#rNotes").value.trim(), pain: $("#rPain").checked, updated: now() };
      closeSheet(); watchOff(); wakeOff(); S.run = null; S.sessions.push(s); save(true); fx("runStop"); go("summary/" + s.id);
    };
  });
}
function manualRun(type, existing) {
  const s = existing || {}, ds = s.date || today();
  const sh = sheet("<h2>" + (existing ? "Edit run" : "Add run manually") + '</h2><div class="grid2"><label class="f"><span>Date</span><input class="inp" type="date" id="mDate" value="' + ds + '"></label><label class="f"><span>Type</span><select class="inp" id="mType">' + Object.keys(P.runTypes).map(k => '<option value="' + k + '"' + (k === (s.runType || type || "easy") ? " selected" : "") + ">" + esc(P.runTypes[k]) + "</option>").join("") + '</select></label><label class="f"><span>Distance (km)</span><input class="inp" id="mDist" inputmode="decimal" placeholder="5.0" value="' + (s.distM ? (s.distM / 1000).toFixed(2) : "") + '"></label><label class="f"><span>Time (mm:ss or h:mm:ss)</span><input class="inp" id="mTime" inputmode="text" placeholder="32:30" value="' + (s.durS ? fdur(s.durS) : "") + '"></label></div><label class="f"><span>Notes</span><textarea class="inp" id="mNotes" placeholder="Watch / app, how it felt">' + esc(s.notes || "") + '</textarea></label><div class="toggle"><span>Pain during the run</span><input type="checkbox" class="sw" id="mPain"' + (s.pain ? " checked" : "") + '></div><p class="small mut" id="mErr"></p><button class="btn big sec" id="mSave">Save run</button>');
  sh.querySelector("#mSave").onclick = () => {
    const d = parseFloat(String($("#mDist").value).replace(",", ".")), t = parseDur($("#mTime").value), date = $("#mDate").value;
    if (!(d > 0 && d < 200)) { $("#mErr").textContent = "Enter the distance in km, e.g. 5.2"; return; }
    if (!(t > 0)) { $("#mErr").textContent = "Enter the time as mm:ss, e.g. 31:45"; return; }
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) { $("#mErr").textContent = "Pick a date"; return; }
    const o = Object.assign({}, s, { id: s.id || uid("r"), type: "run", runType: $("#mType").value, date, start: s.start || pd(date).getTime() + 7 * 3600e3, durS: t, distM: Math.round(d * 1000), notes: $("#mNotes").value.trim(), pain: $("#mPain").checked, source: s.source || "manual", updated: now() });
    if (existing && s.distM && Math.abs(s.distM - o.distM) > 5) { o.splits = []; }
    const ix = S.sessions.findIndex(x => x.id === o.id); if (ix >= 0) S.sessions[ix] = o; else S.sessions.push(o);
    closeSheet(); save(true); toast("Run saved"); go("summary/" + o.id);
  };
}

/* ---------- HYROX circuit ---------- */
function stationName(st, swaps) { const a = swaps && swaps[st.id]; const alt = a && st.alts.find(x => x.id === a); return alt ? alt.name : st.name; }
function prevHyrox(s) { return sortedSessions().filter(x => x.type === "hyrox" && x.id !== (s && s.id) && (!s || before(x, s.date, s.start || Infinity))).pop() || null; }
function hyroxCompare(s) {
  const pv = prevHyrox(s);
  let h = '<div class="card"><h3>Rounds</h3><table class="t"><thead><tr><th>Round</th><th>Time</th><th>Stations</th>' + (pv ? "<th>vs " + fshort(pv.date) + "</th>" : "") + "</tr></thead><tbody>";
  (s.rounds || []).forEach((r, i) => { const o = pv && pv.rounds[i]; const d = o ? r.s - o.s : null; h += "<tr><td>" + (i + 1) + "</td><td>" + fdur(r.s) + "</td><td>" + (r.checks || []).filter(Boolean).length + "/" + (r.checks || []).length + "</td>" + (pv ? "<td>" + (d == null ? "–" : '<span style="color:' + (d <= 0 ? "var(--ok)" : "var(--bad)") + '">' + (d <= 0 ? "−" : "+") + fdur(Math.abs(d)) + "</span>") + "</td>" : "") + "</tr>"; });
  h += "</tbody></table>";
  if (s.stations) h += '<p class="small mut" style="margin-top:8px">Stations: ' + s.stations.map(esc).join(" · ") + "</p>";
  return h + "</div>";
}
function hxElapsed() { return S.hx && S.hx.start ? (Date.now() - S.hx.start) / 1000 : 0; }
function rHyrox(el) {
  const H = S.hx, ctr = $("#ctrls"), st = P.hyrox.stations;
  if (!H || !H.started) {
    ctr.classList.add("hide");
    if (!S.hx) { S.hx = { id: uid("h"), date: today(), target: 4, swaps: {}, started: false, rounds: [] }; save(); }
    const X = S.hx;
    let h = '<div class="card"><div class="kicker ok">HYROX circuit</div><p class="small">' + P.hyrox.rounds.join("–") + " rounds at " + esc(P.hyrox.effort) + ", " + P.hyrox.restS / 60 + ' min rest between rounds.</p><div class="kicker" style="margin-top:12px">Rounds</div><div class="seg" id="hxR" style="margin-top:6px">' + [3, 4].map(n => '<button data-n="' + n + '" class="' + (X.target === n ? "on" : "") + '">' + n + " rounds</button>").join("") + '</div><div class="kicker" style="margin-top:14px">Stations (swap if the gym lacks the equipment)</div>';
    h += st.map(s => '<label class="f" style="margin-top:8px"><span>' + esc(s.name) + '</span><select class="inp" data-st="' + s.id + '"><option value="">' + esc(s.name) + "</option>" + s.alts.map(a => '<option value="' + a.id + '"' + (X.swaps[s.id] === a.id ? " selected" : "") + ">Swap: " + esc(a.name) + "</option>").join("") + "</select>" + (s.note ? '<span class="small mut" style="display:block;margin-top:4px;font-weight:400">' + esc(s.note) + "</span>" : "") + "</label>").join("");
    h += '<button class="btn big ok" id="hxGo" style="margin-top:6px">' + ic("play", 20) + " Start round 1</button></div>";
    const past = sortedSessions().filter(s => s.type === "hyrox").reverse();
    h += '<div class="sec-title"><h2>History</h2></div><div class="card tight">' + (past.length ? '<div class="list">' + past.map(s => { const avg = s.rounds.length ? s.workS / s.rounds.length : 0; return '<button class="li" data-sess="' + s.id + '">' + sessIcon(s) + '<span class="sp"><span class="t">' + fdate(s.date) + '</span><br><span class="s">' + s.rounds.length + " rounds · " + s.rounds.map(r => fdur(r.s)).join(" / ") + " · avg " + fdur(avg) + '</span></span><span class="chev">›</span></button>'; }).join("") + "</div>" : '<p class="mut small">No circuits yet. Your round times will be compared here.</p>') + "</div>";
    el.innerHTML = h;
    el.querySelectorAll("#hxR button").forEach(b => b.onclick = () => { X.target = +b.dataset.n; save(); render(); });
    el.querySelectorAll("[data-st]").forEach(s => s.onchange = () => { X.swaps[s.dataset.st] = s.value; save(); });
    $("#hxGo").onclick = () => { const t = Date.now(); Object.assign(X, { started: true, date: today(), start: t, rounds: [], cur: { t0: t, checks: st.map(() => false) }, restEnd: null }); save(); fx("go"); render(); };
    bindCommon(el);
    return;
  }
  const n = H.rounds.length + (H.cur ? 1 : 0);
  let h = '<div class="live"><div class="metric big"><div class="l">' + (H.cur ? "Round " + n + " of " + H.target : "Rest") + '</div><div class="v" id="hxMain">0:00</div></div><div class="metric"><div class="l">Total</div><div class="v" id="hxTot">0:00</div></div><div class="metric"><div class="l">Rounds done</div><div class="v">' + H.rounds.length + "/" + H.target + "</div></div></div>";
  if (H.cur) h += '<div class="card"><h3>Stations · round ' + n + "</h3>" + st.map((s, i) => '<button class="st' + (H.cur.checks[i] ? " on" : "") + '" data-c="' + i + '"><span class="cb">' + ic("check", 18) + '</span><span class="tx sp">' + esc(stationName(s, H.swaps)) + "</span></button>").join("") + "</div>";
  else h += '<div class="card"><p>' + (H.rounds.length >= H.target ? "<b>All " + H.target + " rounds done.</b> Finish to save, or do an extra round." : "Rest " + fdur(P.hyrox.restS) + ", then start round " + (H.rounds.length + 1) + ".") + "</p></div>";
  if (H.rounds.length) h += '<div class="card"><h3>Splits</h3><table class="t"><tbody>' + H.rounds.map((r, i) => "<tr><td>Round " + (i + 1) + "</td><td>" + fdur(r.s) + "</td></tr>").join("") + "</tbody></table></div>";
  el.innerHTML = h;
  el.querySelectorAll("[data-c]").forEach(b => b.onclick = () => { H.cur.checks[+b.dataset.c] = !H.cur.checks[+b.dataset.c]; save(); b.classList.toggle("on"); });
  ctr.classList.remove("hide");
  if (H.cur) ctr.innerHTML = '<button class="btn ok" id="hxEnd">Finish round ' + n + "</button>";
  else ctr.innerHTML = '<button class="btn' + (H.rounds.length >= H.target ? "" : " ok") + '" id="hxNext">Start round ' + (H.rounds.length + 1) + '</button><button class="btn' + (H.rounds.length >= H.target ? " ok" : "") + '" id="hxFin">Finish</button>';
  const e1 = $("#hxEnd"); if (e1) e1.onclick = () => { const t = Date.now(); H.rounds.push({ s: Math.round((t - H.cur.t0) / 1000), checks: H.cur.checks }); H.cur = null; H.restEnd = t + P.hyrox.restS * 1000; H.restBeeped = false; save(); fx("roundEnd"); render(); };
  const e2 = $("#hxNext"); if (e2) e2.onclick = () => { H.cur = { t0: Date.now(), checks: st.map(() => false) }; H.restEnd = null; save(); fx("go"); render(); };
  const e3 = $("#hxFin"); if (e3) e3.onclick = finishHyrox;
  hxTick();
}
function hxTick() {
  const H = S.hx; if (!H || !H.started || VIEW !== "hyrox") return;
  const m = $("#hxMain"), t = $("#hxTot"); if (!m) return;
  t.textContent = fdur(hxElapsed());
  if (H.cur) m.textContent = fdur((Date.now() - H.cur.t0) / 1000);
  else if (H.restEnd) { const left = (H.restEnd - Date.now()) / 1000; m.textContent = left > 0 ? fdur(Math.ceil(left)) : "Go!"; m.style.color = left > 0 ? "" : "var(--ok)"; if (left > 0 && left <= 3.05) { const c = Math.ceil(left); if (H.cd !== c) { H.cd = c; if (left > c - 0.6) sfx("count"); } } if (left <= 0 && !H.restBeeped) { H.restBeeped = true; save(); if (left > -3) fx("restEnd"); } }
}
function finishHyrox() {
  const H = S.hx;
  if (!H.rounds.length) { confirmSheet("No rounds recorded", "Discard this circuit?", "Discard", () => { S.hx = null; save(); render(); }, true); return; }
  sheet('<h2>Save circuit</h2><p class="mut">' + H.rounds.length + " rounds · " + H.rounds.map(r => fdur(r.s)).join(" / ") + '</p><label class="f"><span>Notes</span><textarea class="inp" id="hxNotes" placeholder="Weights used, how it felt"></textarea></label><div class="toggle"><span>Pain during the circuit</span><input type="checkbox" class="sw" id="hxPain"></div><button class="btn big ok" id="hxSave" style="margin-top:12px">Save</button><button class="btn block ghost" id="hxDis" style="color:var(--bad);margin-top:6px">Discard</button>', sh => {
    $("#hxDis").onclick = () => { closeSheet(); confirmSheet("Discard this circuit?", "Round times will be deleted.", "Discard", () => { S.hx = null; save(); render(); }, true); };
    $("#hxSave").onclick = () => {
      const s = { id: H.id, type: "hyrox", date: H.date, start: H.start, rounds: H.rounds, workS: H.rounds.reduce((a, r) => a + r.s, 0), totalS: Math.round(hxElapsed()), swaps: H.swaps, stations: P.hyrox.stations.map(x => stationName(x, H.swaps)), notes: $("#hxNotes").value.trim(), pain: $("#hxPain").checked, updated: now() };
      closeSheet(); S.hx = null; S.sessions.push(s); save(true); fx("done"); go("summary/" + s.id);
    };
  });
}
function editHyrox(s) {
  const sh = sheet('<h2>Edit circuit</h2><label class="f"><span>Date</span><input class="inp" type="date" id="eDate" value="' + s.date + '"></label>' + s.rounds.map((r, i) => '<label class="f"><span>Round ' + (i + 1) + ' time (mm:ss)</span><input class="inp" data-r="' + i + '" value="' + fdur(r.s) + '"></label>').join("") + '<label class="f"><span>Notes</span><textarea class="inp" id="eNotes">' + esc(s.notes || "") + '</textarea></label><div class="toggle"><span>Pain</span><input type="checkbox" class="sw" id="ePain"' + (s.pain ? " checked" : "") + '></div><button class="btn big ok" id="eSave" style="margin-top:12px">Save</button>');
  sh.querySelector("#eSave").onclick = () => {
    sh.querySelectorAll("[data-r]").forEach(inp => { const v = parseDur(inp.value); if (v > 0) s.rounds[+inp.dataset.r].s = v; });
    s.workS = s.rounds.reduce((a, r) => a + r.s, 0); s.date = $("#eDate").value || s.date; s.notes = $("#eNotes").value.trim(); s.pain = $("#ePain").checked; s.updated = now();
    closeSheet(); save(true); render();
  };
}

/* ---------- History ---------- */
let HMONTH = null, HSEL = null, HVIEW = "month";
function calCell(ds, t) {
  const L = dayLabel(ds), d = +ds.slice(8);
  return '<button data-d="' + ds + '" class="' + (ds === t ? "today " : "") + (ds === HSEL ? "sel " : "") + (L.done ? "dn " : L.missed ? "ms " : L.skipped || L.moved ? "sk " : "") + "k-" + L.kind + '" aria-label="' + fdate(ds) + (L.txt ? ": " + esc(L.txt) : "") + (L.done ? ", done" : L.missed ? ", missed" : L.skipped ? ", skipped" : L.moved ? ", moved" : "") + '"><span class="cd">' + d + '</span><span class="cl">' + (L.done ? "✓ " : "") + esc(L.txt) + "</span></button>";
}
function rHistory(el) {
  const t = today(); HMONTH = HMONTH || t.slice(0, 7); HSEL = HSEL || t;
  const [y, m] = HMONTH.split("-").map(Number), first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate(), lead = (first.getDay() + 6) % 7;
  let h = '<div class="seg" id="hView" style="margin-bottom:10px"><button data-v="month" class="' + (HVIEW === "month" ? "on" : "") + '">Month</button><button data-v="week" class="' + (HVIEW === "week" ? "on" : "") + '">Week</button></div>';
  if (HVIEW === "month") {
    h += '<div class="card tight"><div class="row" style="margin-bottom:8px"><button class="ibtn" id="hPrev" aria-label="Previous month">‹</button><h3 class="sp" style="text-align:center">' + MONL[m - 1] + " " + y + '</h3><button class="ibtn" id="hNext" aria-label="Next month">›</button></div><div class="cal">' + ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => '<div class="h">' + d.slice(0, 2) + "</div>").join("");
    for (let i = 0; i < lead; i++) h += "<div></div>";
    for (let d = 1; d <= n; d++) h += calCell(HMONTH + "-" + pad(d), t);
    h += '</div><div class="legend"><span><i class="dg"></i>Gym</span><span><i class="dr"></i>Run</span><span><i class="dh"></i>HYROX</span><span><i class="dp"></i>Rest</span><span>✓ Done</span><span><i class="dm"></i>Missed</span><span><i class="ds"></i>Skipped</span></div></div>';
  } else {
    const wm = monday(HSEL), we = addD(wm, 6);
    h += '<div class="card tight"><div class="row" style="margin-bottom:4px"><button class="ibtn" id="wkPrev" aria-label="Previous week">‹</button><h3 class="sp" style="text-align:center">' + fshort(wm) + " – " + fshort(we) + '</h3><button class="ibtn" id="wkNext" aria-label="Next week">›</button></div><div class="list" id="wkList">';
    for (let i = 0; i < 7; i++) {
      const ds = addD(wm, i), L = dayLabel(ds), st = dayStatus(ds);
      h += '<button class="li wkd' + (ds === HSEL ? " sel" : "") + '" data-d="' + ds + '"><span class="wdn' + (ds === t ? " today" : "") + '"><b>' + DOW[pd(ds).getDay()] + "</b><span>" + pd(ds).getDate() + '</span></span><span class="sp"><span class="t"><span class="kl k-' + L.kind + '">' + esc(L.txt || "–") + "</span>" + (L.done ? ' <span class="pill ok">✓ Done</span>' : L.missed ? ' <span class="pill bad">Missed</span>' : "") + "</span>" + planDetail(ds, false) + (st.sessions.length ? '<span class="s">Logged: ' + esc(st.sessions.map(sessionTitle).join(", ")) + "</span>" : "") + "</span></button>";
    }
    h += "</div></div>";
  }
  // selected day: the plan in full + what was logged
  const sd = dayStatus(HSEL), def = sd.def, k = sd.key, idle = !S.active && !S.run && !(S.hx && S.hx.started);
  h += '<div class="card" id="dayCard"><div class="row"><h3 class="sp">' + fdate(HSEL, true) + "</h3>" + (sd.done ? '<span class="pill ok">✓ Done</span>' : sd.missed ? '<span class="pill bad">Missed</span>' : sd.skipped ? '<span class="pill">Skipped</span>' : sd.moved ? '<span class="pill">Moved →</span>' : HSEL > t && def && def.kind !== "rest" ? '<span class="pill">Planned</span>' : "") + "</div>";
  if (sd.movedIn) h += '<p class="small mut" style="margin:0 0 6px">Moved here from ' + fdate(sd.movedIn.date) + "</p>";
  h += planDetail(HSEL, true) + dayActions(HSEL);
  if (def && idle) {
    const lbl = HSEL === t ? "" : " now";
    if (def.kind === "gym") h += '<button class="btn block pri" id="dStart" style="margin-top:10px">' + ic("play", 18) + " Start " + esc(def.title) + lbl + "</button>";
    else if (def.kind === "run") h += '<div class="btns" style="margin-top:10px"><button class="btn sec" id="dRun">' + ic("play", 18) + ' Start run</button><button class="btn" id="dMan">Add manually</button></div>';
    else if (def.kind === "hyrox") h += '<button class="btn block ok" id="dHx" style="margin-top:10px">' + ic("play", 18) + " Start HYROX circuit</button>";
  }
  h += sd.sessions.length ? '<div class="kicker" style="margin-top:12px">Logged</div><div class="list">' + sd.sessions.map(s => '<button class="li" data-sess="' + s.id + '">' + sessIcon(s) + '<span class="sp"><span class="t">' + esc(sessionTitle(s)) + '</span><br><span class="s">' + esc(sessionSub(s)) + '</span></span><span class="chev">›</span></button>').join("") + "</div>" : HSEL <= t && (!def || def.kind !== "run") ? '<p class="small mut" style="margin-top:8px">Nothing logged.</p>' : "";
  if (HSEL <= t && (!def || def.kind !== "run")) h += '<button class="btn sm" id="hAddRun" style="margin-top:8px">+ Add run on this day</button>';
  h += "</div>";
  const ms = sortedSessions().filter(s => s.date.slice(0, 7) === HMONTH).reverse();
  h += '<div class="sec-title"><h2>' + MONL[m - 1] + " sessions</h2><span class=\"pill\">" + ms.length + '</span></div><div class="card tight">' + (ms.length ? '<div class="list">' + ms.map(s => '<button class="li" data-sess="' + s.id + '">' + sessIcon(s) + '<span class="sp"><span class="t">' + esc(sessionTitle(s)) + " · " + fshort(s.date) + '</span><br><span class="s">' + esc(sessionSub(s)) + '</span></span><span class="chev">›</span></button>').join("") + "</div>" : '<p class="mut small">No sessions this month.</p>') + "</div>";
  el.innerHTML = h;
  el.querySelectorAll("#hView button").forEach(b => b.onclick = () => { HVIEW = b.dataset.v; render(); });
  const shift = k2 => { const d = new Date(y, m - 1 + k2, 1); HMONTH = d.getFullYear() + "-" + pad(d.getMonth() + 1); render(); };
  const hp = $("#hPrev"); if (hp) { hp.onclick = () => shift(-1); $("#hNext").onclick = () => shift(1); }
  const wp = $("#wkPrev"); if (wp) { const mv = k2 => { HSEL = addD(HSEL, 7 * k2); HMONTH = HSEL.slice(0, 7); render(); }; wp.onclick = () => mv(-1); $("#wkNext").onclick = () => mv(1); }
  el.querySelectorAll("[data-d]").forEach(b => b.onclick = () => { HSEL = b.dataset.d; HMONTH = HSEL.slice(0, 7); render(); const c = $("#dayCard"); if (c && HVIEW === "week") c.scrollIntoView({ block: "nearest" }); });
  const ds0 = $("#dStart"); if (ds0) ds0.onclick = () => startWorkout(k);
  const dr = $("#dRun"); if (dr) dr.onclick = () => { RUNTYPE = def.runType; go("run"); };
  const dm = $("#dMan"); if (dm) dm.onclick = () => manualRun(def.runType, HSEL <= t ? { date: HSEL } : undefined);
  const dh = $("#dHx"); if (dh) dh.onclick = () => go("hyrox");
  const ar = $("#hAddRun"); if (ar) ar.onclick = () => manualRun("easy", { date: HSEL });
  bindDayActions(el);
  bindCommon(el);
}

/* ---------- Charts (plain SVG) ---------- */
function niceMax(v) { if (!(v > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
function chartWrap(id, svg, table) { return '<div class="chart" id="ch-' + id + '">' + svg + '<div class="readout" id="ro-' + id + '"></div><button class="btn sm ghost" data-tbl="' + id + '" style="padding:0;min-height:36px;color:var(--pri)">Show as table</button><div class="tbl-t hide" id="tbl-' + id + '">' + table + "</div></div>"; }
function tableHTML(head, rows) { return '<table class="t"><thead><tr>' + head.map(x => "<th>" + esc(x) + "</th>").join("") + "</tr></thead><tbody>" + rows.map(r => "<tr>" + r.map(c => "<td>" + esc(c) + "</td>").join("") + "</tr>").join("") + "</tbody></table>"; }
function barChart(id, data, o) {
  o = o || {}; const W = 360, H = 170, L = 34, B = 22, T = 8, max = niceMax(Math.max.apply(null, data.map(d => d.v).concat([o.min || 0]))), n = data.length, bw = (W - L) / n, fmt = o.fmt || (v => String(Math.round(v * 10) / 10));
  let s = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(o.title || id) + '">';
  for (let g = 0; g <= 4; g++) { const y = T + (H - T - B) * (1 - g / 4); s += '<line class="gl" x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '"/><text class="ax" x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + esc(fmt(max * g / 4)) + "</text>"; }
  data.forEach((d, i) => {
    const x = L + i * bw, w = Math.max(4, bw - 6), hh = (H - T - B) * (d.v / max), y = H - B - hh, cx = x + 3;
    if (d.v > 0) { const r = Math.min(4, w / 2, hh); s += '<path data-bar="' + i + '" d="M' + cx + " " + (H - B) + "V" + (y + r) + "Q" + cx + " " + y + " " + (cx + r) + " " + y + "H" + (cx + w - r) + "Q" + (cx + w) + " " + y + " " + (cx + w) + " " + (y + r) + "V" + (H - B) + 'Z" fill="' + (d.color || o.color || "var(--pri)") + '"/>'; }
    if (n <= 12 || i % 2 === 0) s += '<text class="ax" x="' + (x + bw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(d.label) + "</text>";
    s += '<rect class="hit" x="' + x + '" y="' + T + '" width="' + bw + '" height="' + (H - T) + '" data-tip="' + esc(d.tip) + '" data-ch="' + id + '" data-i="' + i + '"/>';
  });
  s += "</svg>";
  return chartWrap(id, s, tableHTML(o.head || ["", "Value"], data.map(d => [d.full || d.label, fmt(d.v) + (o.unit || "")])));
}
function lineChart(id, pts, o) {
  o = o || {}; const W = 360, H = 170, L = 38, B = 22, T = 10, R = 10, fmt = o.fmt || (v => String(Math.round(v * 10) / 10));
  if (!pts.length) return '<p class="mut small">' + esc(o.empty || "No data yet.") + "</p>";
  const xs = pts.map(p => pd(p.x).getTime()), x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), av = o.avg || [], all = pts.concat(av);
  let lo = Math.min.apply(null, all.map(p => p.v)), hi = Math.max.apply(null, all.map(p => p.v)); const pad0 = (hi - lo) * 0.15 || Math.max(1, hi * 0.05); lo -= pad0; hi += pad0; if (o.zero) lo = 0;
  const X = t => x1 === x0 ? (L + W - R) / 2 : L + (W - L - R) * (t - x0) / (x1 - x0), Y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  let s = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(o.title || id) + '">';
  for (let g = 0; g <= 3; g++) { const v = lo + (hi - lo) * g / 3, y = Y(v); s += '<line class="gl" x1="' + L + '" x2="' + (W - R) + '" y1="' + y + '" y2="' + y + '"/><text class="ax" x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + esc(fmt(v)) + "</text>"; }
  const lbl = [pts[0], pts[pts.length - 1]]; if (pts.length > 2) lbl.splice(1, 0, pts[Math.floor(pts.length / 2)]);
  const seen = {}; lbl.forEach((p, k) => { if (seen[p.x]) return; seen[p.x] = 1; s += '<text class="ax" x="' + X(pd(p.x).getTime()) + '" y="' + (H - 6) + '" text-anchor="' + (k === 0 && pts.length > 1 ? "start" : k === lbl.length - 1 && pts.length > 1 ? "end" : "middle") + '">' + esc(fshort(p.x)) + "</text>"; });
  if (pts.length > 1) s += '<path d="' + pts.map((p, i) => (i ? "L" : "M") + X(xs[i]).toFixed(1) + " " + Y(p.v).toFixed(1)).join("") + '" fill="none" stroke="' + (o.color || "var(--pri)") + '" stroke-width="2" stroke-linejoin="round"' + (av.length ? ' stroke-opacity=".35"' : "") + "/>";
  if (av.length > 1) s += '<path class="avg" d="' + av.map((p, i) => (i ? "L" : "M") + X(pd(p.x).getTime()).toFixed(1) + " " + Y(p.v).toFixed(1)).join("") + '" fill="none" stroke="' + (o.avgColor || "var(--pri)") + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
  pts.forEach((p, i) => { s += '<circle cx="' + X(xs[i]) + '" cy="' + Y(p.v) + '" r="' + (av.length ? 3.5 : 4.5) + '" fill="' + (p.color || o.color || "var(--pri)") + '" stroke="var(--s1)" stroke-width="2" data-dot="' + i + '"/><circle class="hit" cx="' + X(xs[i]) + '" cy="' + Y(p.v) + '" r="16" data-tip="' + esc(p.tip) + '" data-ch="' + id + '" data-i="' + i + '"/>'; });
  s += "</svg>";
  return chartWrap(id, s, tableHTML(o.head || ["Date", "Value"], pts.map((p, i) => [fdate(p.x) + (p.lbl ? " · " + p.lbl : ""), fmt(p.v) + (o.unit || "")].concat(av.length ? [av[i] ? fmt(av[i].v) + (o.unit || "") : ""] : []))));
}
function groupedBars(id, data, o) {
  const W = 360, H = 170, L = 26, B = 22, T = 8, max = niceMax(Math.max.apply(null, data.map(d => Math.max(d.a, d.b)).concat([1]))), n = data.length, bw = (W - L) / n;
  let s = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(o.title) + '">';
  for (let g = 0; g <= 4; g++) { const y = T + (H - T - B) * (1 - g / 4); s += '<line class="gl" x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '"/><text class="ax" x="' + (L - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + Math.round(max * g / 4 * 10) / 10 + "</text>"; }
  data.forEach((d, i) => {
    const x = L + i * bw, w = Math.max(3, (bw - 8) / 2 - 1);
    [[d.a, "#59606a"], [d.b, "var(--pri)"]].forEach((q, k) => { const hh = (H - T - B) * q[0] / max, y = H - B - hh, cx = x + 4 + k * (w + 2); if (q[0] > 0) { const r = Math.min(3, w / 2, hh); s += '<path d="M' + cx + " " + (H - B) + "V" + (y + r) + "Q" + cx + " " + y + " " + (cx + r) + " " + y + "H" + (cx + w - r) + "Q" + (cx + w) + " " + y + " " + (cx + w) + " " + (y + r) + "V" + (H - B) + 'Z" fill="' + q[1] + '"/>'; } });
    s += '<text class="ax" x="' + (x + bw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(d.label) + '</text><rect class="hit" x="' + x + '" y="' + T + '" width="' + bw + '" height="' + (H - T) + '" data-tip="' + esc(d.tip) + '" data-ch="' + id + '" data-i="' + i + '"/>';
  });
  s += "</svg>";
  return '<div class="legend" style="margin:0 0 6px"><span><i style="background:#59606a"></i>Planned</span><span><i style="background:var(--pri)"></i>Done</span></div>' + chartWrap(id, s, tableHTML(["Week", "Planned", "Done"], data.map(d => [d.full, d.a, d.b])));
}
function chartClicks(el) {
  el.onclick = e => {
    const tb = e.target.closest("[data-tbl]"); if (tb) { const t = $("#tbl-" + tb.dataset.tbl); t.classList.toggle("hide"); tb.textContent = t.classList.contains("hide") ? "Show as table" : "Hide table"; return; }
    const h = e.target.closest("[data-tip]"); if (!h) return;
    const id = h.dataset.ch, ro = $("#ro-" + id); if (ro) ro.textContent = h.dataset.tip;
    const ch = $("#ch-" + id); ch.querySelectorAll("[data-bar],[data-dot]").forEach(m => m.style.opacity = (m.dataset.bar || m.dataset.dot) === h.dataset.i ? "1" : "0.45");
    const hb = e.target.closest(".hbar"); if (hb) { el.querySelectorAll(".hbar").forEach(x => x.classList.toggle("sel", x === hb)); }
  };
}

/* ---------- Stats ---------- */
let WOFF = 0, E1 = "bench", WSOFF = 0;
function rStats(el) {
  const t = today(), mon0 = monday(t), all = sortedSessions();
  // 1. sets per muscle group
  const wm = addD(mon0, -7 * WOFF), we = addD(wm, 6);
  const cnt = muscleSets(all.filter(s => s.type === "gym" && s.date >= wm && s.date <= we));
  const groups = P.muscleMap.map(m => m[0]), gl = g => mName(g);
  const mx = Math.max.apply(null, groups.map(g => cnt[g] || 0).concat([1]));
  let h = weekSummaryHTML(addD(mon0, -7 * WSOFF), true);
  h += '<div class="card"><div class="row"><h3 class="sp">Sets per muscle group</h3><button class="ibtn" id="wPrev" aria-label="Previous week">‹</button><button class="ibtn" id="wNext" aria-label="Next week"' + (WOFF === 0 ? " disabled" : "") + '>›</button></div><p class="small mut">Week of ' + fshort(wm) + " · working sets (secondary muscles count ½)</p>";
  h += '<div class="mm-big" id="mmWeek">' + MM.svg(heatFills(cnt, [1, 5, 10]), { cls: "lg", label: "Weekly sets per muscle: " + groups.filter(g => cnt[g]).map(g => gl(g) + " " + cnt[g]).join(", ") }) + '<div class="mm-cap"><span>Front</span><span>Back</span></div></div>' + heatLegend(["1–4 sets", "5–9", "10+"]) + '<div style="height:12px"></div>';
  h += '<div class="chart" id="ch-mus">' + groups.map((g, i) => '<button class="hbar" data-tip="' + esc(gl(g) + ": " + (cnt[g] || 0) + " sets") + '" data-ch="mus" data-i="' + i + '"><span class="n">' + esc(gl(g)) + '</span><span class="tr"><i style="width:' + ((cnt[g] || 0) / mx * 100) + '%"></i></span><span class="v">' + (cnt[g] || 0) + "</span></button>").join("") + '<div class="readout" id="ro-mus"></div><button class="btn sm ghost" data-tbl="mus" style="padding:0;min-height:36px;color:var(--pri)">Show as table</button><div class="tbl-t hide" id="tbl-mus">' + tableHTML(["Muscle", "Sets"], groups.map(g => [gl(g), cnt[g] || 0])) + "</div></div></div>";
  // 2. e1RM
  const lift = EX(E1), pts = [];
  all.filter(s => s.type === "gym").forEach(s => s.exercises.forEach(e => { if (e.ex !== E1) return; let best = 0, bs = null; e.sets.filter(x => !x.warm).forEach(x => { const v = e1rm(lift, x, s.date) || 0; if (v > best) { best = v; bs = x; } }); if (best) pts.push({ x: s.date, v: wu() === "lb" ? best * LB : best, tip: fdate(s.date) + ": " + dispW(best) + " " + wu() + " est. 1RM (from " + fmtSet(lift, bs) + ")" }); }));
  h += '<div class="card"><h3>Estimated 1RM</h3><p class="small mut">Epley: weight × (1 + reps / 30)' + (lift.unit === "+kg" ? ", bodyweight included" : "") + '</p><div class="chips" style="margin:10px 0">' + P.e1rmLifts.map(id => '<button class="chip' + (id === E1 ? " on" : "") + '" data-e1="' + id + '">' + esc(EX(id).name.replace("Weighted ", "W. ")) + "</button>").join("") + "</div>" + lineChart("e1", pts, { title: "Estimated 1RM " + lift.name, unit: " " + wu(), empty: "No " + lift.name + " sets logged yet." }) + "</div>";
  // 2b. session score trend (logged gym sessions; imported history has no score)
  const scp = all.map(s => { const sc = sessionScore(s); return sc ? { x: s.date, v: sc.score, color: deloadAt(s.date) ? "var(--mut)" : null, lbl: s.title, tip: (s.title || "Workout") + " · " + fdate(s.date) + ": " + sc.score.toFixed(1) + "/10 " + scoreWord(sc.score) + (deloadAt(s.date) ? " · deload week" : "") } : null; }).filter(Boolean);
  h += '<div class="card" id="scoreTrend"><h3>Session score</h3><p class="small mut">Out of 10, every logged gym session (imported history is not scored)</p>' + lineChart("sc", scp, { title: "Session score trend", fmt: v => v.toFixed(1), head: ["Session", "Score"], empty: "Finish a gym workout to see your score trend." }) + "</div>";
  // 3. running
  const weeks = []; for (let i = 9; i >= 0; i--) weeks.push(addD(mon0, -7 * i));
  const runs = all.filter(s => s.type === "run");
  const kmW = weeks.map(w => { const e = addD(w, 6), rs = runs.filter(r => r.date >= w && r.date <= e), km = rs.reduce((a, r) => a + r.distM, 0) / 1000; return { label: pd(w).getDate() + "/" + (pd(w).getMonth() + 1), full: "Week of " + fshort(w), v: Math.round(km * 100) / 100, tip: "Week of " + fshort(w) + ": " + km.toFixed(2) + " km in " + rs.length + " run" + (rs.length === 1 ? "" : "s") }; });
  h += '<div class="card"><h3>Running km per week</h3>' + barChart("km", kmW, { title: "km per week", unit: " km", color: "var(--sec)", head: ["Week", "km"] }) + "</div>";
  const pace = []; weeks.forEach(w => { const e = addD(w, 6), rs = runs.filter(r => r.date >= w && r.date <= e && (r.runType === "easy" || r.runType === "long")), d = rs.reduce((a, r) => a + r.distM, 0), s = rs.reduce((a, r) => a + r.durS, 0); if (d > 0) pace.push({ x: w, v: s / (d / 1000) / 60, tip: "Week of " + fshort(w) + ": " + fpace(s / (d / 1000)) + " /km average easy pace" }); });
  h += '<div class="card"><h3>Average easy pace</h3><p class="small mut">min per km, easy and long runs (lower = faster)</p>' + lineChart("pace", pace, { title: "Easy pace", color: "var(--sec)", fmt: v => fpace(v * 60), head: ["Week", "Pace /km"], empty: "Log an easy or long run to see your pace trend." }) + "</div>";
  // 4. 5K estimate
  const recent = runs.filter(r => r.distM >= 2000 && daysBetween(r.date, t) <= 90); let best = null;
  recent.forEach(r => { const e = r.durS * Math.pow(5000 / r.distM, 1.06); if (!best || e < best.e) best = { e, r }; });
  h += '<div class="card"><h3>5K estimate</h3>' + (best ? '<div class="disp" style="font-size:40px;font-weight:800;margin:6px 0">' + fdur(best.e) + '</div><p class="small mut">From your ' + (best.r.distM / 1000).toFixed(2) + " km in " + fdur(best.r.durS) + " on " + fdate(best.r.date) + " (Riegel formula, best of the last 90 days). Before the break: about " + P.athlete.previous5kMin + ":00.</p>" : '<div class="disp" style="font-size:40px;font-weight:800;margin:6px 0">~' + P.athlete.previous5kMin + ':00</div><p class="small mut">Your 5K before the 2–3 month break. Log a run of 2 km or more for a fresh estimate.</p>') + "</div>";
  // 5. consistency
  const cw = []; for (let i = 7; i >= 0; i--) { const w = addD(mon0, -7 * i); if (addD(w, 6) < P.startDate) continue; let a = 0, b = 0; for (let k = 0; k < 7; k++) { const d = addD(w, k); if (d < P.startDate) continue; const st = dayStatus(d); if (st.kind !== "rest") { a++; if (st.done) b++; } } cw.push({ label: pd(w).getDate() + "/" + (pd(w).getMonth() + 1), full: "Week of " + fshort(w), a, b, tip: "Week of " + fshort(w) + ": " + b + " of " + a + " planned sessions done" }); }
  h += '<div class="card"><h3>Consistency</h3><p class="small mut">Planned vs done per week (from ' + fshort(P.startDate) + ")</p>" + groupedBars("cons", cw, { title: "Planned vs done" }) + "</div>";
  // 6. bodyweight
  const bw = S.body.slice().sort((a, b) => a.date < b.date ? -1 : 1).map(b => ({ x: b.date, v: wu() === "lb" ? b.kg * LB : b.kg, tip: fdate(b.date) + ": " + dispW(b.kg) + " " + wu() + (b.waist ? " · waist " + b.waist + " cm" : "") }));
  h += '<div class="card"><div class="row"><h3 class="sp">Bodyweight</h3><a class="btn sm" href="#body">Log</a></div>' + lineChart("bw", bw, { title: "Bodyweight", unit: " " + wu(), color: "var(--ok)", empty: "Log your weight in Body." }) + "</div>";
  el.innerHTML = h;
  $("#wsPrev").onclick = () => { WSOFF++; render(); }; $("#wsNext").onclick = () => { if (WSOFF > 0) { WSOFF--; render(); } };
  $("#wPrev").onclick = () => { WOFF++; render(); }; $("#wNext").onclick = () => { if (WOFF > 0) { WOFF--; render(); } };
  el.querySelectorAll("[data-e1]").forEach(b => b.onclick = e => { e.stopPropagation(); E1 = b.dataset.e1; render(); });
  chartClicks(el);
}

/* ---------- Body ---------- */
function rBody(el) {
  const t = today(), list = S.body.slice().sort((a, b) => a.date < b.date ? 1 : -1), cur = list[0], hM = P.athlete.heightCm / 100;
  const kg = cur ? cur.kg : P.athlete.weightKg, bmi = kg / (hM * hM), mKey = t.slice(0, 7);
  let h = '<div class="card">' + tiles([[dispW(kg), "Weight " + wu()], [P.athlete.heightCm, "Height cm"], [bmi.toFixed(1), "BMI"]]) + '<p class="small mut">BMI is information only. For people who lift it is limited: it can\'t tell muscle from fat. Waist, photos, strength and how clothes fit tell you more.</p></div>';
  const bl = bodySorted(), conv = v => wu() === "lb" ? v * LB : v;
  if (bl.length) {
    const ra = bwRolling(bl), last = bl[bl.length - 1], wk = last.kg - bwAt(addD(last.date, -7)), st0 = last.kg - bwAt(P.startDate);
    const pts = bl.map((b, i) => ({ x: b.date, v: conv(b.kg), tip: fdate(b.date) + ": " + dispW(b.kg) + " " + wu() + " · 7-day avg " + dispW(ra[i].v) + (b.imported ? " · starting value" : "") }));
    h += '<div class="card" id="bwCard"><h3>Trend</h3><div class="stats2 bwt" style="margin:10px 0">' +
      '<div class="tile"><div class="v num">' + kgD(wk) + '</div><div class="l">Change this week</div><span class="dl eq">vs ' + fshort(addD(last.date, -7)) + "</span></div>" +
      '<div class="tile"><div class="v num">' + kgD(st0) + '</div><div class="l">Since ' + fshort(P.startDate) + '</div><span class="dl eq">start ' + dispW(bwAt(P.startDate)) + " " + wu() + "</span></div></div>" +
      lineChart("bwb", pts, { title: "Bodyweight with 7-day average", unit: " " + wu(), color: "var(--ok)", avg: ra.map(r => ({ x: r.x, v: conv(r.v) })), avgColor: "var(--pri)", head: ["Date", "Weight", "7-day avg"] }) +
      '<div class="legend" style="margin:4px 0 0"><span><i style="background:var(--ok)"></i>Daily weigh-in</span><span><i style="background:var(--pri)"></i>7-day average</span></div></div>';
  }
  h += '<div class="card"><h3>Log</h3><div class="grid2" style="margin-top:10px"><label class="f"><span>Date</span><input class="inp" type="date" id="bDate" value="' + t + '"></label><label class="f"><span>Weight (' + wu() + ')</span><input class="inp" id="bKg" inputmode="decimal" placeholder="' + dispW(kg) + '"></label></div><label class="f"><span>Waist (cm, optional, at the navel)</span><input class="inp" id="bWaist" inputmode="decimal" placeholder="e.g. 74"></label><p class="small" id="bErr" style="color:var(--bad)"></p><button class="btn block pri" id="bSave">Save</button></div>';
  h += '<div class="card"><div class="row"><h3 class="sp">Lean V-taper check-in</h3>' + (S.photo[mKey] ? '<span class="pill ok">Done for ' + MON[+mKey.slice(5) - 1] + "</span>" : '<span class="pill warn">Due this month</span>') + '</div><p class="small">Once a month: front, side and back photos in the same light, same time of day (morning, before eating). Look at shoulders, back width and waist. <b>Photos are not stored in this app</b>; keep them in your phone\'s gallery.</p><button class="btn sm" id="bPhoto">' + (S.photo[mKey] ? "Mark as not done" : "I took this month's photos") + "</button></div>";
  h += '<div class="sec-title"><h2>History</h2></div><div class="card tight">' + (list.length ? '<div class="list">' + list.map(b => '<div class="li"><span class="sp"><span class="t">' + dispW(b.kg) + " " + wu() + (b.waist ? " · waist " + b.waist + " cm" : "") + '</span><br><span class="s">' + fdate(b.date) + (b.imported ? " · starting value" : "") + '</span></span><button class="ibtn" data-del="' + b.id + '" aria-label="Delete">✕</button></div>').join("") + "</div>" : '<p class="mut small">No entries.</p>') + "</div>";
  el.innerHTML = h;
  chartClicks(el);
  $("#bSave").onclick = () => {
    const w = parseW($("#bKg").value), waist = parseFloat(String($("#bWaist").value).replace(",", ".")), d = $("#bDate").value;
    if (!(w > 25 && w < 250)) { $("#bErr").textContent = "Enter your weight, e.g. 60.4"; return; }
    const ex = S.body.find(b => b.date === d);
    if (ex) { ex.kg = Math.round(w * 100) / 100; if (waist > 0) ex.waist = waist; ex.updated = now(); } else S.body.push({ id: uid("b"), date: d, kg: Math.round(w * 100) / 100, waist: waist > 0 ? waist : null, updated: now() });
    save(true); toast("Saved"); render();
  };
  $("#bPhoto").onclick = () => { if (S.photo[mKey]) delete S.photo[mKey]; else S.photo[mKey] = now(); save(true); render(); };
  el.querySelectorAll("[data-del]").forEach(b => b.onclick = () => confirmSheet("Delete entry?", "", "Delete", () => { S.body = S.body.filter(x => x.id !== b.dataset.del); S.deleted[b.dataset.del] = now(); save(true); render(); }, true));
}

/* ---------- Settings ---------- */
function exportObj() { return { app: "training", schema: SCHEMA, exportedAt: new Date().toISOString(), updated: S.updated, sessions: S.sessions, body: S.body, deleted: S.deleted, settings: S.settings, photo: S.photo, routines: S.routines, customEx: S.customEx, dayOv: S.dayOv, schedule: S.schedule }; }
function rSettings(el) {
  const st = Sync.status();
  let h = '<div class="card"><h3>Rest timer</h3><p class="small mut">Leave empty to use the program values (per exercise: 2:30–3:00 main lifts, 1:30–2:00 others, 1:00 small isolation).</p><div class="stats3" style="margin-top:10px">' + [1, 2, 3].map(k => '<label class="f"><span>Tier ' + k + " (s)</span><input class=\"inp\" inputmode=\"numeric\" data-rest=\"" + k + '" value="' + esc(S.settings.rest[k]) + '" placeholder="auto"></label>').join("") + '</div><label class="f"><span>Warm-up sets rest (s)</span><input class="inp" inputmode="numeric" id="sWarm" value="' + esc(S.settings.warmRest) + '"></label>';
  h += '<div class="toggle"><span>Smart rest<br><span class="small mut">+30 s after a hard set (below the rep range or RIR 0), −15 s after an easy one (top of the range, RIR 3+)</span></span><input type="checkbox" class="sw" id="sSmart"' + (S.settings.smartRest !== false ? " checked" : "") + "></div>";
  h += '<p class="tiny mut">The countdown is based on the clock, so it is correct when you come back after locking the screen.</p></div>';
  h += '<div class="card" id="barCard"><h3>Barbell</h3><label class="f" style="margin:10px 0 0"><span>Bar weight (' + wu() + ')</span><input class="inp" id="sBar" inputmode="decimal" value="' + dispW(barKg({ unit: "kg", equip: "barbell" })) + '"></label><p class="tiny mut">You log plates only on barbell lifts (bench, overhead press, squat, RDL). This bar weight is added for 1RM, volume and the next-weight suggestions. A standard Olympic bar is 20 kg; set 0 if you ever log the total.</p></div>';
  h += '<div class="card" id="raceCard"><h3>HYROX race</h3><label class="f" style="margin:10px 0 0"><span>HYROX race date</span><input class="inp" type="date" id="sRace" value="' + esc(S.settings.raceDate || "") + '" min="' + today() + '"></label><p class="tiny mut">Shows a countdown on Today. Leave empty if it isn\'t booked yet.</p>' + (S.settings.raceDate ? '<button class="btn sm ghost" id="sRaceClr" style="padding:0;color:var(--pri)">Clear date</button>' : "") + "</div>";
  const vol = S.settings.vol == null ? 80 : S.settings.vol;
  h += '<div class="card" id="sSound"><h3>Sound &amp; voice</h3><div class="toggle"><span>Sound effects<br><span class="small mut">Set ticks, rest timer, PRs, runs, HYROX</span></span><input type="checkbox" class="sw" id="sSnd"' + (S.settings.sound ? " checked" : "") + '></div>' +
    '<label class="toggle" style="gap:14px"><span>Volume</span><input type="range" id="sVol" min="0" max="100" step="5" value="' + vol + '" class="sp" aria-label="Effects volume"' + (S.settings.sound ? "" : " disabled") + '><span class="num small" id="sVolV" style="width:40px;text-align:right">' + vol + '%</span></label>' +
    '<div class="toggle"><span>Voice announcements<br><span class="small mut">Each km on runs, every rep in intervals</span></span><input type="checkbox" class="sw" id="sVoice"' + (S.settings.voice ? " checked" : "") + '></div>' +
    '<div class="toggle"><span>Vibration (where supported)</span><input type="checkbox" class="sw" id="sVib"' + (S.settings.vibrate ? " checked" : "") + '></div>' +
    '<div class="kicker" style="margin-top:12px">Test sounds</div><div class="chips wrap" id="sTest" style="margin-top:8px;overflow:visible">' + [["tick", "Set ✓"], ["restEnd", "Rest over"], ["count", "3-2-1"], ["pr", "PR"], ["done", "Finished"], ["split", "Km split"], ["runStart", "Run start"], ["runPause", "Pause"], ["runResume", "Resume"], ["runStop", "Stop"], ["go", "Interval go"], ["recover", "Recover"], ["voice", "Voice"]].map(t => '<button class="chip" data-snd="' + t[0] + '">' + t[1] + "</button>").join("") + '</div>' +
    '<p class="tiny mut" style="margin-top:10px">On iPhone, sounds need the ring/silent switch on. iOS web apps can\'t play sounds, speak or vibrate while the screen is locked (iPhone doesn\'t support vibration for web apps at all).</p></div>';
  h += '<div class="card"><h3>Units</h3><div class="seg" id="sUnit" style="margin-top:10px"><button data-u="kg" class="' + (wu() === "kg" ? "on" : "") + '">kg</button><button data-u="lb" class="' + (wu() === "lb" ? "on" : "") + '">lb</button></div><p class="tiny mut">Data is stored in kg; distances are in km.</p></div>';
  h += '<div class="card" id="sync"><div class="row"><h3 class="sp">Sync</h3><span class="dot ' + st.cls + '"></span></div><p class="small">' + esc(st.text) + "</p>" + (st.on ? '<p class="tiny mut">Saved to data/training.json in your private repo, using the key you set in the Nutrition app.</p><button class="btn sm" id="sNow">Sync now</button>' : '<p class="small mut">Sync is set up in the Nutrition app. Connect GitHub there and this app will use the same private repository (separate file). Until then everything works offline on this phone.</p><a class="btn sm" href="../#sync">Open Nutrition app</a>') + "</div>";
  h += '<div class="card"><h3>Export</h3><p class="small mut">All your data as JSON. Copy it and keep it in Notes or email it to yourself.</p><div class="btns" style="margin-top:8px"><button class="btn sm pri" id="sCopy">Copy JSON</button><button class="btn sm" id="sDl">Download</button></div><textarea class="inp hide" id="sOut" readonly style="margin-top:10px;font-size:12px;min-height:120px"></textarea></div>';
  h += '<div class="card"><h3>Import</h3><p class="small mut">Paste an export. Merge keeps both (newer edits win); Replace overwrites this phone.</p><textarea class="inp" id="sIn" placeholder="Paste JSON here" style="font-size:13px"></textarea><p class="small" id="sErr" style="color:var(--bad)"></p><div class="btns"><button class="btn sm" id="sMerge">Merge</button><button class="btn sm bad" id="sRepl">Replace</button></div></div>';
  h += '<div class="card"><h3>Reset</h3><p class="small mut">Deletes everything on this phone and restores the starting history. If sync is on, data in GitHub comes back at the next sync.</p><button class="btn sm bad" id="sReset">Reset all data</button></div>';
  h += '<p class="tiny mut" style="text-align:center">Training · program v' + P.version + " · data schema v" + SCHEMA + "</p>";
  el.innerHTML = h;
  el.querySelectorAll("[data-rest]").forEach(i => i.oninput = () => { const v = parseInt(i.value, 10); S.settings.rest[i.dataset.rest] = v > 0 ? v : ""; save(true); });
  $("#sWarm").oninput = e => { const v = parseInt(e.target.value, 10); S.settings.warmRest = v > 0 ? v : 60; save(true); };
  $("#sBar").onchange = e => { const v = parseFloat(String(e.target.value).replace(",", ".")); S.settings.barKg = isNaN(v) ? 20 : Math.max(0, wu() === "lb" ? v / LB : v); save(true); toast("Bar weight saved"); render(); };
  $("#sSmart").onchange = e => { S.settings.smartRest = e.target.checked; save(true); };
  $("#sRace").onchange = e => { const v = e.target.value; S.settings.raceDate = /^\d{4}-\d\d-\d\d$/.test(v) ? v : ""; save(true); toast(S.settings.raceDate ? "Race date saved" : "Race date cleared"); render(); };
  const rc = $("#sRaceClr"); if (rc) rc.onclick = () => { S.settings.raceDate = ""; save(true); render(); };
  if (ARG === "race") setTimeout(() => { const c = $("#raceCard"); c && c.scrollIntoView({ block: "center" }); }, 30);
  $("#sSnd").onchange = e => { S.settings.sound = e.target.checked; save(true); $("#sVol").disabled = !e.target.checked; if (e.target.checked) sfx("tick"); else try { window.speechSynthesis && speechSynthesis.cancel(); } catch (x) {} };
  $("#sVol").oninput = e => { S.settings.vol = +e.target.value; $("#sVolV").textContent = S.settings.vol + "%"; setVol(); };
  $("#sVol").onchange = () => { save(true); sfx("tick"); };
  $("#sVoice").onchange = e => { S.settings.voice = e.target.checked; save(true); if (e.target.checked) say("Voice announcements on"); };
  el.querySelectorAll("[data-snd]").forEach(b => b.onclick = () => { const k = b.dataset.snd; if (!S.settings.sound) { toast("Sound effects are off"); return; } if (k === "voice") { if (!S.settings.voice) toast("Turn on voice announcements first"); else say("Kilometre 2. Pace 6 minutes 45. Time 13 minutes 30."); } else fx(k); });
  $("#sVib").onchange = e => { S.settings.vibrate = e.target.checked; save(true); };
  el.querySelectorAll("#sUnit button").forEach(b => b.onclick = () => { S.settings.unit = b.dataset.u; save(true); render(); });
  const sn = $("#sNow"); if (sn) sn.onclick = () => Sync.run(true);
  $("#sCopy").onclick = async () => { const txt = JSON.stringify(exportObj()); const o = $("#sOut"); o.value = txt; o.classList.remove("hide"); let ok = false; try { await navigator.clipboard.writeText(txt); ok = true; } catch (e) { try { o.select(); ok = document.execCommand("copy"); } catch (x) {} } toast(ok ? "Copied " + Math.round(txt.length / 1024) + " KB" : "Select the text below and copy it"); };
  $("#sDl").onclick = () => { try { const b = new Blob([JSON.stringify(exportObj(), null, 1)], { type: "application/json" }), a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "training-" + today() + ".json"; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); } catch (e) { toast("Download blocked: use Copy instead"); } };
  const imp = mode => { let d; try { d = JSON.parse($("#sIn").value); } catch (e) { $("#sErr").textContent = "That isn't valid JSON."; return; } if (!d || !Array.isArray(d.sessions)) { $("#sErr").textContent = "This doesn't look like a Training export."; return; } const go2 = () => { if (mode === "replace") { const keep = { active: S.active, run: S.run, hx: S.hx }; S = migrate(Object.assign(fresh(), d, keep, { seeded: true })); } else mergeInto(d); save(true); toast("Imported " + d.sessions.length + " sessions"); render(); }; if (mode === "replace") confirmSheet("Replace all data?", "Everything on this phone is replaced by the pasted data.", "Replace", go2, true); else go2(); };
  $("#sMerge").onclick = () => imp("merge"); $("#sRepl").onclick = () => imp("replace");
  $("#sReset").onclick = () => confirmSheet("Reset all data?", "All sessions, body entries and settings on this phone will be deleted.", "Reset", () => { watchOff(); wakeOff(); lsDel(KEY); S = fresh(); seed(); save(); toast("Reset done"); go("today"); }, true);
}

/* ---------- merge (import + sync) ---------- */
function mergeList(a, b, del) {
  const m = new Map(); (a || []).concat(b || []).forEach(x => { if (!x || !x.id) return; const o = m.get(x.id); if (!o || (+x.updated || 0) > (+o.updated || 0)) m.set(x.id, x); });
  return Array.from(m.values()).filter(x => !(del[x.id] && del[x.id] >= (+x.updated || 0)));
}
function mergeInto(r) {
  const del = Object.assign({}, S.deleted); Object.keys(r.deleted || {}).forEach(k => { del[k] = Math.max(del[k] || 0, r.deleted[k]); });
  S.deleted = del; S.sessions = mergeList(S.sessions, r.sessions, del); S.body = mergeList(S.body, r.body, del);
  S.routines = mergeList(S.routines, r.routines, {}); S.customEx = mergeList(S.customEx, r.customEx, {}); S.dayOv = mergeList(S.dayOv, r.dayOv, {});
  if (r.schedule && r.schedule.days && (+r.schedule.updated || 0) > (+(S.schedule && S.schedule.updated) || 0)) S.schedule = r.schedule;
  if ((+r.updated || 0) > (+S.updated || 0)) { if (r.settings) S.settings = migrate({ settings: r.settings }).settings; if (r.photo) S.photo = Object.assign({}, S.photo, r.photo); }
  else if (r.photo) Object.keys(r.photo).forEach(k => { if (!(k in S.photo)) S.photo[k] = r.photo[k]; });
  S.updated = Math.max(+S.updated || 0, +r.updated || 0);
}

/* ---------- GitHub sync (reuses the Nutrition app's repo + key; never logs the key) ---------- */
const Sync = (() => {
  const API = "https://api.github.com/repos/", PATH = "data/training.json";
  let timer = null, busy = false, again = false;
  const b64e = t => btoa(unescape(encodeURIComponent(t))), b64d = t => decodeURIComponent(escape(atob(String(t).replace(/\n/g, ""))));
  const cfg = () => { const c = lsGet(NUT_KEY); return c && c.repo && c.tok ? { repo: c.repo, tok: c.tok } : null; };
  const meta = () => lsGet(SYNC_KEY) || { sha: "", last: 0, err: "" };
  const setMeta = m => lsSet(SYNC_KEY, m);
  const sig = d => JSON.stringify([(d.sessions || []).slice().sort((a, b) => a.id < b.id ? -1 : 1).map(x => [x.id, x.updated || 0]), (d.body || []).slice().sort((a, b) => a.id < b.id ? -1 : 1).map(x => [x.id, x.updated || 0, x.kg]), Object.keys(d.deleted || {}).sort(), d.settings || {}, d.photo || {}, (d.routines || []).map(x => [x.id, x.updated || 0]).sort(), (d.customEx || []).map(x => [x.id, x.updated || 0]).sort(), (d.dayOv || []).map(x => [x.id, x.updated || 0]).sort(), d.schedule ? d.schedule.updated || 0 : 0]);
  function status() {
    const c = cfg(), m = meta();
    if (!c) return { on: false, cls: "", text: "Sync off", short: "" };
    if (busy) return { on: true, cls: "busy", text: "Syncing…", short: "" };
    if (m.err) return { on: true, cls: "err", text: "Sync error: " + m.err + (/^401/.test(m.err) ? " (key wrong or expired: reconnect in the Nutrition app)" : /^404/.test(m.err) ? " (key can't see this repository)" : /^403/.test(m.err) ? " (key needs Contents: Read and write)" : ""), short: "Sync error" };
    return { on: true, cls: m.last ? "ok" : "", text: m.last ? "Synced " + new Date(m.last).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " · " + c.repo : "Connected to " + c.repo + ", not synced yet", short: "" };
  }
  function badge() { const s = status(); $("#dot").className = "dot " + s.cls; $("#syncLbl").textContent = s.short; $("#syncBtn").title = s.text; }
  async function gh(c, method, body) {
    const r = await fetch(API + c.repo + "/contents/" + PATH, { method, headers: { Authorization: "Bearer " + c.tok, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
    if (r.status === 404 && method === "GET") return null;
    if (!r.ok) { let m = ""; try { m = (await r.json()).message || ""; } catch (e) {} const er = new Error(r.status + (m ? " " + m : "")); er.status = r.status; throw er; }
    return r.json();
  }
  async function run(manual, tries) {
    const c = cfg(); if (!c) { badge(); return; }
    if (!navigator.onLine) { if (manual) toast("No internet right now"); return; }
    if (busy) { again = true; return; }
    busy = true; badge(); const m = meta();
    try {
      const cur = await gh(c, "GET");
      let remote = null;
      if (cur) { m.sha = cur.sha; try { remote = JSON.parse(b64d(cur.content)); } catch (e) { remote = null; } } else m.sha = "";
      if (remote && remote.app === "training") { const before0 = sig(S); mergeInto(remote); lsSet(KEY, S); if (sig(S) !== before0) render(); }
      if (!remote || sig(S) !== sig(remote)) {
        const put = await gh(c, "PUT", { message: "Training app sync " + new Date().toISOString(), content: b64e(JSON.stringify(exportObj(), null, 1)), ...(m.sha ? { sha: m.sha } : {}) });
        m.sha = (put.content && put.content.sha) || "";
      }
      m.last = Date.now(); m.err = "";
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && !(tries > 0)) { busy = false; return run(manual, 1); }
      m.err = String(e.message || e).replace(/gh[pousr]_[A-Za-z0-9_]+/g, "[key]").slice(0, 120);
    }
    setMeta(m); busy = false; badge(); if (VIEW === "settings") render();
    if (again) { again = false; queue(); }
  }
  function queue() { if (!cfg()) return; clearTimeout(timer); timer = setTimeout(() => run(false), 2500); }
  return { run, queue, status, badge };
})();

/* ---------- private profile (athlete + earlier history) from the private data repo ---------- */
const PROF_KEY = "training.profile.v1", PROF_PATH = "data/training-profile.json";
let PROFILE_ON = false;
function applyProfile(pr) { if (!P || !pr || pr.app !== "training-profile") return false; if (pr.athlete) P.athlete = Object.assign({}, P.athlete, pr.athlete); if (Array.isArray(pr.history)) P.history = pr.history; PROFILE_ON = true; return true; }
async function loadProfile() {
  const c = lsGet(NUT_KEY); if (!c || !c.repo || !c.tok || !navigator.onLine) return;
  try {
    const r = await fetch("https://api.github.com/repos/" + c.repo + "/contents/" + PROF_PATH, { headers: { Authorization: "Bearer " + c.tok, Accept: "application/vnd.github.raw+json", "X-GitHub-Api-Version": "2022-11-28" }, cache: "no-store" });
    if (!r.ok) return;
    const pr = await r.json(); const was = JSON.stringify(lsGet(PROF_KEY));
    if (applyProfile(pr)) { lsSet(PROF_KEY, pr); seed(); save(); if (was !== JSON.stringify(pr)) render(); }
  } catch (e) {}
}

/* ---------- seed history ---------- */
function seed() {
  if (S.seeded || !P || !PROFILE_ON) return;
  (P.history || []).forEach(hh => {
    if (S.sessions.some(s => s.id === hh.id)) return;
    S.sessions.push({ id: hh.id, type: "gym", key: null, title: hh.title, date: hh.date, start: pd(hh.date).getTime() + 7.5 * 3600e3, imported: true, notes: "Imported from earlier logs.", updated: 1, prs: [],
      exercises: hh.exercises.map(e => ({ ex: e.ex, name: EX(e.ex) ? EX(e.ex).name : e.ex, sets: e.sets.map(s => ({ w: s[0], r: s[1], warm: s[2] === "w", rir: null, pain: false })) })) });
  });
  if (!S.body.length) S.body.push({ id: "seed-bw", date: P.startDate, kg: P.athlete.weightKg, waist: null, imported: true, updated: 1 });
  S.seeded = true; // no `updated` bump: seeds never overwrite synced data
}

/* ---------- boot ---------- */
let tickN = 0;
setInterval(() => {
  tickN++;
  if (VIEW === "workout" && S.active) { const c = $("#wkClock"); if (c) c.textContent = fdur(wkElapsed()); updateRestBar(); }
  if (VIEW === "run" && S.run && tickN % 2 === 0) liveTick();
  if (VIEW === "hyrox") hxTick();
}, 250);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") { if (S.active || S.run || S.hx) save(); return; }
  if (S.run && !S.run.paused) { wakeOn(); watchOn(); }
  if (VIEW === "today" || VIEW === "history") render();
  updateRestBar(); Sync.run(false);
});
addEventListener("online", () => Sync.run(false));
addEventListener("pagehide", () => { if (S.active || S.run || S.hx) save(); });

fetch("program.json", { cache: "no-store" }).then(r => r.json()).then(p => {
  P = p; applyProfile(lsGet(PROF_KEY)); seed(); save(); Sync.badge(); route(); loadProteinTarget(); loadProfile();
  if (S.run && !S.run.paused) { watchOn(); wakeOn(); }
  Sync.run(false);
}).catch(e => { if (P) { console.error(e); return; } $("#v-today").classList.add("on"); $("#v-today").innerHTML = '<div class="card"><h2>Couldn\'t load the program</h2><p class="mut">Open the app once while online so it can be saved for offline use.</p></div>'; });

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  const had = !!navigator.serviceWorker.controller; let done = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had && !done && !S.run) { done = true; if (S.active || S.hx) save(); location.reload(); } });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none", scope: "./" }).then(reg => { const chk = () => reg.update().catch(() => {}); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") chk(); }); chk(); }).catch(() => {});
}
})();
