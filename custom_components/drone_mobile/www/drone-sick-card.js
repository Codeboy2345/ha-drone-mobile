const CARD_VERSION = "1.0.0";
const FONT = `font-family: 'Inter', 'Roboto', system-ui, sans-serif;`;

function polar(cx, cy, r, deg) {
  const rad = (deg - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}
function arcPath(cx, cy, r, a0, a1) {
  const s = polar(cx, cy, r, a0), e = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`;
}
function voltAngle(v, min, max) {
  return Math.max(0, Math.min(1, (v - min) / (max - min))) * 240 - 120;
}
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }

class DroneSickCard extends HTMLElement {
  static getStubConfig() { return { accent: "#00e5ff" }; }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._accent = "#00e5ff";
    this._built = false;
    this._timer = null;
    this._startedAt = null;
  }

  setConfig(cfg) {
    if (!cfg || typeof cfg !== "object") throw new Error("Invalid config");
    this._config = cfg;
    this._accent = cfg.accent || "#00e5ff";
    this._built = false;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._discover();
    this._update();
  }

  disconnectedCallback() { if (this._timer) clearInterval(this._timer); this._timer = null; }
  connectedCallback() { if (this._built && !this._timer) this._timer = setInterval(() => this._tick(), 1000); }

  _discover() {
    const ents = this._hass.entities || {};
    const byDevice = {};
    for (const [eid, meta] of Object.entries(ents)) {
      if (meta.platform !== "drone_mobile") continue;
      const dev = meta.device_id || "default";
      (byDevice[dev] = byDevice[dev] || []).push(eid);
    }
    const devs = Object.keys(byDevice);
    let devId = null;
    if (this._config.device_name) {
      for (const d of devs) {
        const st = this._hass.states[byDevice[d][0]];
        if (st && st.attributes.friendly_name && st.attributes.friendly_name.toLowerCase().includes(String(this._config.device_name).toLowerCase())) { devId = d; break; }
      }
    }
    if (!devId) devId = devs[0];
    this._device = devId;
    const eids = byDevice[devId] || [];
    const find = (...words) => eids.find(eid => {
      const st = this._hass.states[eid]; if (!st) return false;
      const n = (st.attributes.friendly_name || "").toLowerCase();
      return words.every(w => n.includes(w));
    });
    this._e = {
      engine: find("engine"),
      lock: find("lock") && this._hass.states[find("lock")]?.state !== undefined && find("lock").startsWith("lock.") ? find("lock") : null,
      doorLock: eids.find(e => e.startsWith("lock.") && (this._hass.states[e]?.attributes.friendly_name || "").toLowerCase().includes("door")),
      trunkLock: eids.find(e => e.startsWith("lock.") && (this._hass.states[e]?.attributes.friendly_name || "").toLowerCase().includes("trunk")),
      start: eids.find(e => e.startsWith("switch.") && (this._hass.states[e]?.attributes.friendly_name || "").toLowerCase().includes("remote start")),
      panic: eids.find(e => e.startsWith("switch.") && (this._hass.states[e]?.attributes.friendly_name || "").toLowerCase().includes("panic")),
      battery: find("battery"),
      temp: find("temperature"),
      odo: find("odometer"),
      fuel: find("fuel"),
      signal: find("cellular"),
      backup: find("backup battery"),
      doors: find("door status") || find("door"),
      trunk: find("trunk status") || find("trunk"),
      hood: find("hood status") || find("hood"),
    };
  }

  _update() {
    if (!this._e || !this._hass) return;
    if (!this._built) this._build();
    const e = this._e, h = this._hass;
    const st = eid => (eid ? h.states[eid] : null);
    const val = eid => st(eid)?.state;

    // vehicle name
    const anyEnt = st(e.engine || e.battery || e.odo);
    const name = anyEnt?.attributes?.friendly_name?.replace(/ (Battery|Engine|Odometer|Status)$/i, "") || "Vehicle";
    this.root.querySelector(".vname").textContent = name;

    // last update
    const upd = st(e.engine || e.battery)?.last_updated;
    if (upd) {
      const sec = Math.round((Date.now() - new Date(upd).getTime()) / 1000);
      const t = sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.round(sec / 60)}m ago` : `${Math.round(sec / 3600)}h ago`;
      this.root.querySelector(".upd").textContent = `updated ${t}`;
    }

    // start button
    const engineOn = ["on", "running", "true"].includes(String(val(e.engine)).toLowerCase());
    const starting = !engineOn && ["on", "true"].includes(String(val(e.start)).toLowerCase());
    const btn = this.root.querySelector(".startbtn");
    btn.classList.toggle("running", engineOn);
    btn.classList.toggle("starting", starting);
    btn.classList.toggle("idle", !engineOn && !starting);
    btn.querySelector(".slabel").textContent = engineOn ? "RUNNING" : starting ? "STARTING" : "START";
    if (engineOn) {
      const lc = st(e.engine).last_changed;
      this._startedAt = new Date(lc).getTime();
    } else this._startedAt = null;
    this._tick();

    // volt gauge
    const volts = parseFloat(val(e.battery));
    this._drawVolts(volts, parseFloat(val(e.backup)));

    // chips
    const chips = [];
    const chip = (label, on, goodWhenOn) => chips.push({ label, on, cls: on === null ? "" : (on === goodWhenOn ? "ok" : "warn") });
    const lockState = st(e.doorLock)?.state;
    chip("LOCKED", lockState ? lockState === "locked" : null, true);
    chips.push({ label: "ENGINE", on: engineOn ? true : null, cls: "ok" });
    chip("DOORS", val(e.doors) === undefined ? null : val(e.doors) === "on", false);
    chip("TRUNK", val(e.trunk) === undefined ? null : val(e.trunk) === "on", false);
    chip("HOOD", val(e.hood) === undefined ? null : val(e.hood) === "on", false);
    const chipBox = this.root.querySelector(".chips");
    chipBox.innerHTML = chips.filter(c => c.on !== null).map(c => `<div class="chip ${c.cls}">${c.label}</div>`).join("");

    // tiles
    const temp = st(e.temp);
    const attrs = temp?.attributes || {};
    const unitT = attrs.unit_of_measurement || "";
    const tiles = [];
    const tile = (label, value, icon) => { if (value !== undefined && value !== null && value !== "") tiles.push({ label, value, icon }); };
    tile("INSIDE", temp?.state != null && temp.state !== "unknown" ? `${temp.state}°` : null, "mdi:thermometer");
    if (attrs.exterior_temperature !== undefined) tile("OUTSIDE", `${attrs.exterior_temperature}°`, "mdi:weather-sunny");
    tile("ODO", val(e.odo) != null && val(e.odo) !== "unknown" ? `${Number(val(e.odo)).toLocaleString()} ${st(e.odo).attributes.unit_of_measurement || "mi"}` : null, "mdi:speedometer");
    tile("FUEL", val(e.fuel) != null && val(e.fuel) !== "unknown" ? `${val(e.fuel)}%` : null, "mdi:gas-station");
    tile("SIGNAL", val(e.signal) != null && val(e.signal) !== "unknown" ? `${val(e.signal)}%` : null, "mdi:signal-cellular-3");
    this.root.querySelector(".tiles").innerHTML = tiles.map(t2 => `<div class="tile"><ha-icon icon="${t2.icon}"></ha-icon><div><div class="tval">${esc(t2.value)}</div><div class="tlab">${t2.label}</div></div></div>`).join("");

    // actions
    this.root.querySelector(".actions").innerHTML = [
      { id: "lock", icon: "mdi:lock", label: "Lock", show: !!e.doorLock },
      { id: "unlock", icon: "mdi:lock-open-variant", label: "Unlock", show: !!e.doorLock },
      { id: "trunk", icon: "mdi:car-door", label: "Trunk", show: !!e.trunkLock },
      { id: "panic", icon: "mdi:alarm-light", label: "Panic", show: !!e.panic },
      { id: "refresh", icon: "mdi:refresh", label: "Refresh", show: true },
    ].filter(a => a.show).map(a => `<button class="act" id="act-${a.id}"><ha-icon icon="${a.icon}"></ha-icon><span>${a.label}</span></button>`).join("");
    this._wireActions();
  }

  _tick() {
    const el = this.root?.querySelector(".stime");
    if (!el) return;
    if (this._startedAt) {
      const s = Math.max(0, Math.round((Date.now() - this._startedAt) / 1000));
      el.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
    } else el.textContent = "";
  }

  _drawVolts(volts, backup) {
    const num = this.root.querySelector(".vnum");
    if (volts === undefined || isNaN(volts)) { num.textContent = "--.-V"; return; }
    num.textContent = `${volts.toFixed(2)}V`;
    num.style.color = volts < 11.5 ? "#ff5470" : volts < 12.4 ? "#ffb84d" : "#39d98a";
    const ang = voltAngle(volts, 9, 16);
    this.root.querySelector(".needle").setAttribute("transform", `rotate(${ang} 100 100)`);
    this.root.querySelector(".vback").textContent = backup && !isNaN(backup) ? `backup ${backup.toFixed(2)}V` : "";
  }

  _wireActions() {
    const h = this._hass, e = this._e;
    const slug = (e.start && h.states[e.start]?.attributes.friendly_name || "").toLowerCase();
    this.root.querySelectorAll(".act").forEach(btn => {
      const id = btn.id.replace("act-", "");
      btn.onclick = async () => {
        try {
          if (id === "lock") h.callService("lock", "lock", { entity_id: e.doorLock });
          if (id === "unlock") h.callService("lock", "unlock", { entity_id: e.doorLock });
          if (id === "trunk") h.callService("lock", "unlock", { entity_id: e.trunkLock });
          if (id === "panic") h.callService("switch", "toggle", { entity_id: e.panic });
          if (id === "refresh") h.callService("drone_mobile", `refresh_device_status_${slug.replace(/\s+/g, "_").replace(/remote_start/g, "").replace(/__+/g, "_").replace(/^_|_$/g, "")}`, {});
        } catch (err) { console.error(err); }
        btn.classList.add("flash"); setTimeout(() => btn.classList.remove("flash"), 600);
      };
    });
    const startbtn = this.root.querySelector(".startbtn");
    startbtn.onclick = async () => {
      const engineOn = ["on", "running", "true"].includes(String(h.states[e.engine]?.state).toLowerCase());
      h.callService("switch", engineOn ? "turn_off" : "turn_on", { entity_id: e.start });
      startbtn.classList.add("pressed"); setTimeout(() => startbtn.classList.remove("pressed"), 400);
    };
  }

  _build() {
    const a = this._accent;
    const min = 9, max = 16;
    const zones = [
      { f: [11.5, 12.5], c: "#ffb84d" },
      { f: [12.5, 16], c: "#39d98a" },
    ];
    const red = arcPath(100, 100, 78, -120, voltAngle(11.5, min, max));
    const zonePaths = zones.map(z => arcPath(100, 100, 78, voltAngle(z.f[0], min, max), voltAngle(z.f[1], min, max))).map((d, i) => `<path d="${d}" stroke="${zones[i].c}" stroke-width="10" fill="none" stroke-linecap="round"/>`).join("");
    const ticks = [];
    for (let v = 9; v <= 16; v += 1) {
      const ang = voltAngle(v, min, max);
      const p1 = polar(100, 100, 66, ang), p2 = polar(100, 100, 58, ang);
      ticks.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="rgba(255,255,255,.35)" stroke-width="2"/>`);
    }
    this.shadowRoot.innerHTML = `
    <style>
      :host { display:block; }
      .wrap { position:relative; border-radius:22px; padding:18px; background:linear-gradient(160deg,#10141c 0%,#0a0d13 60%,#0d1320 100%); color:#e8eef7; ${FONT} overflow:hidden; box-shadow:0 8px 32px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.06); }
      .glow { position:absolute; top:-60px; left:50%; transform:translateX(-50%); width:280px; height:140px; background:radial-gradient(closest-side, ${a}33, transparent 70%); pointer-events:none; }
      .head { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:12px; }
      .vname { font-size:19px; font-weight:700; letter-spacing:.3px; }
      .upd { font-size:11px; opacity:.55; }
      .main { display:flex; gap:16px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
      .startbtn { position:relative; width:148px; height:148px; border-radius:50%; border:2px solid ${a}55; background:radial-gradient(circle at 35% 30%, #1b2434, #0b0f16 70%); color:#fff; cursor:pointer; display:flex; flex-direction:column; align-items:center; justify-content:center; transition:transform .15s ease, box-shadow .3s ease; box-shadow:0 0 24px ${a}22, inset 0 0 18px rgba(0,0,0,.6); }
      .startbtn:hover { transform:scale(1.03); }
      .startbtn.pressed { transform:scale(.96); }
      .startbtn .slabel { font-size:16px; font-weight:800; letter-spacing:2px; }
      .startbtn .stime { font-size:12px; opacity:.8; margin-top:2px; font-variant-numeric:tabular-nums; }
      .startbtn.idle { animation: breathe 3.4s ease-in-out infinite; }
      .startbtn.starting { border-color:#ffb84d; box-shadow:0 0 34px #ffb84d66, inset 0 0 18px #ffb84d33; animation: crank .5s ease-in-out infinite; }
      .startbtn.running { border-color:#39d98a; box-shadow:0 0 40px #39d98a55, inset 0 0 18px #39d98a22; animation: runpulse 1.6s ease-in-out infinite; }
      .startbtn .ripple { position:absolute; inset:-10px; border-radius:50%; border:2px solid transparent; pointer-events:none; }
      .startbtn.starting .r1 { border-color:#ffb84d88; animation: ripple 1.1s linear infinite; }
      .startbtn.starting .r2 { border-color:#ffb84d55; animation: ripple 1.1s linear infinite .4s; }
      .startbtn.running .r1 { border-color:#39d98a77; animation: ripple 1.8s linear infinite; }
      .startbtn.running .r2 { border-color:#39d98a44; animation: ripple 1.8s linear infinite .6s; }
      @keyframes ripple { 0% { transform:scale(.85); opacity:.9; } 100% { transform:scale(1.5); opacity:0; } }
      @keyframes breathe { 0%,100% { box-shadow:0 0 18px ${a}18; } 50% { box-shadow:0 0 30px ${a}44; } }
      @keyframes crank { 0%,100% { transform:scale(1); } 50% { transform:scale(.965); } }
      @keyframes runpulse { 0%,100% { box-shadow:0 0 28px #39d98a44; } 50% { box-shadow:0 0 48px #39d98a77; } }
      .volt-col { flex:1; min-width:200px; max-width:270px; text-align:center; }
      .vnum { font-size:30px; font-weight:800; font-variant-numeric:tabular-nums; margin-top:-56px; }
      .vlab { font-size:10px; letter-spacing:3px; opacity:.6; margin-top:2px; }
      .vback { font-size:11px; opacity:.55; margin-top:4px; }
      .chips { display:flex; gap:6px; flex-wrap:wrap; margin-top:14px; }
      .chip { font-size:10px; font-weight:700; letter-spacing:1px; padding:4px 9px; border-radius:20px; border:1px solid rgba(255,255,255,.14); color:rgba(255,255,255,.65); }
      .chip.ok { border-color:#39d98a66; color:#39d98a; background:#39d98a12; }
      .chip.warn { border-color:#ff547066; color:#ff5470; background:#ff547012; }
      .tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(90px,1fr)); gap:8px; margin-top:14px; }
      .tile { display:flex; gap:8px; align-items:center; background:rgba(255,255,255,.04); border:1px solid rgba(255,255,255,.07); border-radius:14px; padding:8px 10px; }
      .tile ha-icon { color:${a}; width:20px; height:20px; }
      .tval { font-size:15px; font-weight:700; font-variant-numeric:tabular-nums; }
      .tlab { font-size:9px; letter-spacing:1.5px; opacity:.55; }
      .actions { display:flex; gap:8px; margin-top:14px; flex-wrap:wrap; }
      .act { flex:1; min-width:70px; display:flex; align-items:center; justify-content:center; gap:6px; padding:10px 8px; border-radius:12px; border:1px solid rgba(255,255,255,.12); background:rgba(255,255,255,.05); color:#e8eef7; font-size:12px; font-weight:600; cursor:pointer; transition:background .2s; }
      .act:hover { background:rgba(255,255,255,.11); }
      .act.flash { background:${a}33; border-color:${a}88; }
    </style>
    <div class="wrap">
      <div class="glow"></div>
      <div class="head"><div class="vname">Vehicle</div><div class="upd"></div></div>
      <div class="main">
        <div class="start-col">
          <button class="startbtn idle"><span class="ripple r1"></span><span class="ripple r2"></span><span class="slabel">START</span><span class="stime"></span></button>
        </div>
        <div class="volt-col">
          <svg viewBox="0 0 200 115" style="width:100%">
            <path d="${arcPath(100, 100, 78, -120, 120)}" stroke="rgba(255,255,255,.08)" stroke-width="10" fill="none" stroke-linecap="round"/>
            <path d="${red}" stroke="#ff5470" stroke-width="10" fill="none" stroke-linecap="round"/>
            ${zonePaths}
            ${ticks.join("")}
            <line class="needle" x1="100" y1="100" x2="100" y2="30" stroke="${a}" stroke-width="3.5" stroke-linecap="round" transform="rotate(-120 100 100)"/>
            <circle cx="100" cy="100" r="6" fill="${a}"/>
          </svg>
          <div class="vnum">--.-V</div>
          <div class="vlab">BATTERY</div>
          <div class="vback"></div>
        </div>
      </div>
      <div class="chips"></div>
      <div class="tiles"></div>
      <div class="actions"></div>
    </div>`;
    this.root = this.shadowRoot;
    this._built = true;
    if (!this._timer) this._timer = setInterval(() => this._tick(), 1000);
  }

  getCardSize() { return 6; }
}

customElements.define("drone-sick-card", DroneSickCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "drone-sick-card",
  name: "Drone Sick Card",
  description: "Slick DroneMobile dashboard: animated push-to-start, volt gauge, status chips and sensors",
});
console.info(`drone-sick-card ${CARD_VERSION} loaded`);
