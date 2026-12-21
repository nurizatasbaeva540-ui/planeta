(() => {
  "use strict";

  /* ---------- Config (world units = fraction of stage width) ---------- */
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mobile = matchMedia("(pointer: coarse)").matches || innerWidth < 700;
  const COUNT = mobile ? 4000 : 25000; // particle cap on mobile
  const DENSITY = Math.min(1, Math.sqrt(9000 / COUNT)); // keeps overall brightness stable as the count grows
  const PITCH0 = (25 * Math.PI) / 180; // camera elevation above the disc (≈65° from face-on)
  const ROLL0 = (-24 * Math.PI) / 180; // camera roll
  const R_IN = 0.11,
    R_OUT = 0.46,
    R_HOR = 0.07;
  const FUNNEL = 0.09,
    HOLE_Y = -0.07,
    DIST = 1.6; // funnel depth, horizon height, camera distance
  const SPEED = reduced ? 0.12 : 1,
    SPRING = 0.06,
    DAMP = 0.82;
  const rand = Math.random,
    TAU = Math.PI * 2;

  const stage = document.getElementById("stage"),
    cv = document.getElementById("cv"),
    ctx = cv.getContext("2d");
  const pill = document.getElementById("pill"),
    themeBtn = document.getElementById("theme");

  /* ---------- State: world position/velocity, orbit params, projected screen data ---------- */
  let W = 0,
    H = 0,
    U = 0,
    CX = 0,
    CY = 0,
    light = false;
  const F = (n) => new Float32Array(n);
  const wx = F(COUNT),
    wy = F(COUNT),
    wz = F(COUNT),
    vx = F(COUNT),
    vy = F(COUNT),
    vz = F(COUNT);
  const rr = F(COUNT),
    th = F(COUNT),
    om = F(COUNT),
    hh = F(COUNT),
    sz = F(COUNT),
    tt = F(COUNT);
  const sx = F(COUNT),
    sy = F(COUNT),
    sc = F(COUNT),
    cz = F(COUNT);
  const free = new Uint8Array(COUNT),
    bk = new Uint8Array(COUNT),
    col = new Array(COUNT);
  const stars = Array.from({ length: 600 }, () => ({
    x: rand(),
    y: rand(),
    z: 0.2 + rand() * 0.8,
    s: rand() * 1.3 + 0.3,
  }));
  const ptr = { on: false, x: 0, y: 0, px: 0, py: 0 };
  const kb = { pitch: 0, roll: 0 }; // keyboard camera offsets
  let cam = { cp: 1, sp: 0, cr: 1, sr: 0 },
    hole = { x: 0, y: 0, r: 0, z: 0 };
  const P = {}; // palette read from CSS variables
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 64;

  /* ---------- Theme ---------- */
  const rgbVar = (n) =>
    getComputedStyle(document.documentElement)
      .getPropertyValue(n)
      .trim()
      .split(/\s+/)
      .map(Number);
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    light = t === "light";
    const C0 = rgbVar("--c-core"),
      C1 = rgbVar("--c-mid"),
      C2 = rgbVar("--c-outer");
    P.bg = rgbVar("--bg-rgb");
    P.hole = rgbVar("--hole");
    P.rim = rgbVar("--rim");
    P.star = rgbVar("--star");
    P.fade = `rgba(${P.bg},${reduced ? 0.38 : 0.17})`;
    for (let i = 0; i < COUNT; i++) {
      // colour by orbit radius
      const k = tt[i],
        c = k < 0.45 ? mix(C0, C1, k / 0.45) : mix(C1, C2, (k - 0.45) / 0.55);
      col[i] = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
    }
    const g = sprite.getContext("2d"),
      b = rgbVar("--bokeh"),
      rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.clearRect(0, 0, 64, 64);
    rg.addColorStop(0, `rgba(${b},1)`);
    rg.addColorStop(0.35, `rgba(${b},.45)`);
    rg.addColorStop(1, `rgba(${b},0)`);
    g.fillStyle = rg;
    g.fillRect(0, 0, 64, 64);
    themeBtn.setAttribute(
      "aria-label",
      light ? "Switch to dark theme" : "Switch to light theme",
    );
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = `rgb(${P.bg})`;
    ctx.fillRect(0, 0, W, H);
  }

  /* ---------- Seed: a funnel-shaped spiral disc in true 3D ---------- */
  function seed() {
    for (let i = 0; i < COUNT; i++) {
      let k = Math.pow(rand(), 1.7); // denser toward the core
      if (rand() < 0.6) k = (Math.floor(k * 48) + rand() * 0.3) / 48; // thin filament lanes
      const r = R_IN + (R_OUT - R_IN) * k,
        arm = Math.floor(rand() * 3) * (TAU / 3);
      rr[i] = r;
      tt[i] = k;
      th[i] =
        rand() < 0.35
          ? rand() * TAU
          : arm + Math.log(r / R_IN) * 3.2 + (rand() - 0.5) * 1.1;
      om[i] = 0.062 / Math.pow(r, 1.5); // Keplerian: inner = faster
      hh[i] =
        (rand() - 0.5) * 0.025 * (r / R_OUT) - FUNNEL * Math.pow(1 - k, 2.2); // thickness + funnel
      bk[i] = rand() < 0.02 ? 1 : 0; // soft out-of-focus orbs
      sz[i] = bk[i] ? 6 + rand() * 9 : 0.8 + rand() * 1.5;
      wx[i] = Math.cos(th[i]) * r;
      wy[i] = hh[i];
      wz[i] = Math.sin(th[i]) * r;
    }
  }

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2),
      b = stage.getBoundingClientRect();
    W = b.width;
    H = b.height;
    U = W;
    CX = W / 2;
    CY = H / 2;
    cv.width = W * dpr;
    cv.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = `rgb(${P.bg})`;
    ctx.fillRect(0, 0, W, H);
  }

  /* ---------- Camera: pitch + roll, perspective projection ---------- */
  function updateCamera(now) {
    const bob = reduced ? 0 : Math.sin(now / 4000) * 0.04;
    const pitch = PITCH0 + bob + ptr.py * 0.22 + kb.pitch,
      roll = ROLL0 + ptr.px * 0.14 + kb.roll;
    cam = {
      cp: Math.cos(pitch),
      sp: Math.sin(pitch),
      cr: Math.cos(roll),
      sr: Math.sin(roll),
    };
    const v = view(0, HOLE_Y, 0); // horizon sphere
    hole = { x: v[0], y: v[1], z: v[2], r: R_HOR * U * v[3] };
  }
  function view(x, y, z) {
    // world → [screenX, screenY, depth, scale]
    const y2 = y * cam.cp + z * cam.sp,
      z2 = -y * cam.sp + z * cam.cp;
    const xr = x * cam.cr - y2 * cam.sr,
      yr = x * cam.sr + y2 * cam.cr,
      p = DIST / (DIST + z2);
    return [CX + xr * p * U, CY - yr * p * U, z2, p];
  }

  /* ---------- Simulation ---------- */
  function step(dt) {
    const damp = Math.pow(DAMP, dt),
      drag = Math.pow(0.985, dt);
    for (let i = 0; i < COUNT; i++) {
      th[i] += om[i] * 0.0167 * SPEED * dt;
      if (free[i]) {
        wx[i] += vx[i] * dt;
        wy[i] += vy[i] * dt;
        wz[i] += vz[i] * dt;
        vx[i] *= drag;
        vy[i] *= drag;
        vz[i] *= drag;
      } else {
        // 3D spring back into the orbit slot
        vx[i] =
          (vx[i] + (Math.cos(th[i]) * rr[i] - wx[i]) * SPRING * dt) * damp;
        vy[i] = (vy[i] + (hh[i] - wy[i]) * SPRING * dt) * damp;
        vz[i] =
          (vz[i] + (Math.sin(th[i]) * rr[i] - wz[i]) * SPRING * dt) * damp;
        wx[i] += vx[i] * dt;
        wy[i] += vy[i] * dt;
        wz[i] += vz[i] * dt;
      }
      const v = view(wx[i], wy[i], wz[i]);
      sx[i] = v[0];
      sy[i] = v[1];
      cz[i] = v[2];
      sc[i] = v[3];
    }
  }

  /* ---------- Interaction ---------- */
  function camToWorld(a, b, c) {
    // camera-space vector → world vector
    const x2 = a * cam.cr + b * cam.sr,
      y2 = -a * cam.sr + b * cam.cr;
    return [x2, y2 * cam.cp - c * cam.sp, y2 * cam.sp + c * cam.cp];
  }
  function shatter(x, y, R) {
    const R2 = R * R;
    for (let i = 0; i < COUNT; i++) {
      const dx = sx[i] - x,
        dy = sy[i] - y,
        d2 = dx * dx + dy * dy;
      if (d2 > R2) continue;
      const d = Math.sqrt(d2) || 1,
        s = ((1.5 + rand() * 6) / 1000) * (1.4 - d / R);
      const w = camToWorld(
        (dx / d) * s + (rand() - 0.5) * s,
        (-dy / d) * s + (rand() - 0.5) * s,
        (rand() - 0.5) * s * 2,
      );
      vx[i] = w[0];
      vy[i] = w[1];
      vz[i] = w[2];
      free[i] = 1;
    }
  }
  const reform = () => free.fill(0);
  function shock(x, y) {
    if (reduced) return;
    const el = document.createElement("div");
    el.className = "shock";
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.addEventListener("animationend", () => el.remove());
    stage.appendChild(el);
  }
  function pulse() {
    pill.classList.remove("pulse");
    void pill.offsetWidth;
    pill.classList.add("pulse");
  }
  function sheen(el, e) {
    const b = el.getBoundingClientRect();
    el.style.setProperty("--sx", e.clientX - b.left + "px");
    el.style.setProperty("--sy", e.clientY - b.top + "px");
  }
  function setTheme(t) {
    applyTheme(t);
    try {
      localStorage.setItem("bh-theme", t);
    } catch (e) {}
  }

  let lastShock = 0;
  stage.addEventListener("pointermove", (e) => {
    const b = stage.getBoundingClientRect();
    ptr.x = e.clientX - b.left;
    ptr.y = e.clientY - b.top;
    ptr.on = true;
    sheen(pill, e);
    sheen(themeBtn, e);
    if (e.timeStamp - lastShock > 320) {
      lastShock = e.timeStamp;
      shock(ptr.x, ptr.y);
    }
  });
  stage.addEventListener("pointerleave", () => (ptr.on = false));
  stage.addEventListener("pointerup", (e) => {
    if (e.pointerType === "touch") ptr.on = false;
  });
  stage.addEventListener("pointercancel", () => (ptr.on = false));
  stage.addEventListener("click", (e) => {
    const b = stage.getBoundingClientRect();
    reform();
    pulse();
    shock(e.clientX - b.left, e.clientY - b.top);
  });
  themeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setTheme(light ? "dark" : "light");
  });
  stage.addEventListener("keydown", (e) => {
    if (e.target !== stage) return;
    const k = e.key;
    if (k === "Enter" || k === " ") {
      e.preventDefault();
      reform();
      pulse();
      shock(CX, CY);
    } else if (k === "s" || k === "S") {
      shatter(hole.x, hole.y, U * 0.4);
      shock(CX, CY);
    } else if (k.startsWith("Arrow")) {
      e.preventDefault();
      if (k === "ArrowUp") kb.pitch = Math.min(kb.pitch + 0.05, 0.8);
      if (k === "ArrowDown") kb.pitch = Math.max(kb.pitch - 0.05, -0.3);
      if (k === "ArrowLeft") kb.roll -= 0.05;
      if (k === "ArrowRight") kb.roll += 0.05;
    }
  });

  /* ---------- Render ---------- */
  function drawParticles(front) {
    const R = U * 0.07,
      near2 = R * 1.8 * (R * 1.8),
      k = U / 900;
    for (let i = 0; i < COUNT; i++) {
      if (cz[i] <= hole.z !== front) continue; // split into behind / in front of the horizon
      const x = sx[i],
        y = sy[i];
      if (x < -30 || y < -30 || x > W + 30 || y > H + 30) continue;
      const depth = Math.min(Math.max(0.5 - cz[i] * 1.1, 0), 1); // 0 far .. 1 near
      let size = sz[i] * k * sc[i] * (0.65 + depth * 0.8);

      let a =
        (0.28 + depth * 0.72) *
        (1 - tt[i] * 0.45) *
        (light ? 0.9 : 1) *
        DENSITY;
      if (ptr.on) {
        // glow brighter near the cursor
        const dx = x - ptr.x,
          dy = y - ptr.y,
          d2 = dx * dx + dy * dy;
        if (d2 < near2) {
          const g = 1 - d2 / near2;
          a += g * 0.7;
          size *= 1 + g * 0.9;
        }
      }
      if (bk[i]) {
        // bokeh orb
        const s = size * 1.6;
        ctx.globalAlpha = Math.min(a * 0.35, 0.6);
        ctx.drawImage(sprite, x - s / 2, y - s / 2, s, s);
        continue;
      }
      ctx.fillStyle = col[i];
      ctx.globalAlpha = Math.min(a, 1);
      ctx.fillRect(x - size / 2, y - size / 2, size, size);
      if (!light && tt[i] < 0.28) {
        // bloom halo on hot inner particles
        ctx.globalAlpha = Math.min(a, 1) * 0.12;
        ctx.fillRect(x - size * 2, y - size * 2, size * 4, size * 4);
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawStars() {
    ctx.fillStyle = `rgb(${P.star})`;
    for (const s of stars) {
      ctx.globalAlpha = (light ? 0.2 : 0.25) + s.z * 0.5;
      const q = s.s * s.z + 0.4;
      ctx.fillRect(
        s.x * W - ptr.px * s.z * 14,
        s.y * H - ptr.py * s.z * 14,
        q,
        q,
      );
    }
    ctx.globalAlpha = 1;
  }

  function drawHole() {
    const { x, y, r } = hole;
    const g = ctx.createRadialGradient(x, y, r * 0.95, x, y, r * 2.3);
    g.addColorStop(0, `rgba(${P.rim},${light ? 0.28 : 0.34})`);
    g.addColorStop(0.3, `rgba(${P.rim},.07)`);
    g.addColorStop(1, `rgba(${P.rim},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r * 2.3, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = `rgb(${P.hole})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = `rgba(${P.rim},.5)`;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.03, 0, TAU);
    ctx.stroke();
    ctx.globalCompositeOperation = light ? "source-over" : "lighter";
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min((now - last) / 16.667, 3);
    last = now;
    ptr.px += ((ptr.on ? ptr.x / W - 0.5 : 0) - ptr.px) * 0.05;
    ptr.py += ((ptr.on ? ptr.y / H - 0.5 : 0) - ptr.py) * 0.05;
    updateCamera(now);
    if (ptr.on) shatter(ptr.x, ptr.y, U * 0.07);
    step(dt);

    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = P.fade;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = light ? "source-over" : "lighter";
    drawStars();
    drawParticles(false);
    drawHole();
    drawParticles(true);
    if (!light) {
      const r = U * 0.3,
        g = ctx.createRadialGradient(hole.x, hole.y, hole.r, hole.x, hole.y, r);
      g.addColorStop(0, "rgba(255,170,90,.10)");
      g.addColorStop(1, "rgba(255,170,90,0)");
      ctx.fillStyle = g;
      ctx.fillRect(hole.x - r, hole.y - r, r * 2, r * 2);
    }
    requestAnimationFrame(frame);
  }

  seed();
  let saved = null;
  try {
    saved = localStorage.getItem("bh-theme");
  } catch (e) {}
  applyTheme(saved === "light" ? "light" : "dark");
  new ResizeObserver(resize).observe(stage);
  resize();
  updateCamera(0);
  step(0);
  requestAnimationFrame(frame);
})();
