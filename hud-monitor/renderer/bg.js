'use strict';
// Background engine shared by the widget and the full-screen dashboard.
//   live      – built-in animated wallpaper drawn on a canvas (no files needed)
//   image     – any picture incl. animated GIF / WebP / APNG (sample GIF until one is chosen)
//   slideshow – a folder of pictures/GIFs that cross-fade every N seconds
//   video     – an .mp4/.webm file
//   ink, nebula, hex, carbon, plain – static styles from CSS
window.HUDBG = (() => {
  let host, W, H, sample;
  let live = null;
  let slideTimer = null;
  let slideList = [];
  let slideIdx = 0;
  let front = 'a';
  let lastSig = '';

  const $ = (id) => document.getElementById(id);

  function hexToRgb(hex, fallback) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '').trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : fallback;
  }
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  // ---------- live wallpaper ----------
  function Live(canvas) {
    const ctx = canvas.getContext('2d');
    const tall = H > W;
    const ang = (tall ? -62 : -22) * Math.PI / 180;
    const dx = Math.cos(ang), dy = Math.sin(ang);
    const big = Math.max(W, H);
    let dpr = 1, raf = 0, last = 0, running = false;
    let colors = { a: [229, 50, 45], b: [31, 181, 168], c: [150, 90, 255] };

    function readColors() {
      const cs = getComputedStyle(document.documentElement);
      colors.a = hexToRgb(cs.getPropertyValue('--accent'), colors.a);
      colors.b = hexToRgb(cs.getPropertyValue('--accent2'), colors.b);
    }
    function size() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }

    // hex grid tile
    const tile = document.createElement('canvas');
    const ts = tall ? 1.35 : 1;
    tile.width = Math.round(26 * ts); tile.height = Math.round(45 * ts);
    const tc = tile.getContext('2d');
    tc.strokeStyle = '#9a9ab4'; tc.lineWidth = 0.8;
    tc.scale(ts, ts);
    tc.beginPath();
    tc.moveTo(13, 0); tc.lineTo(13, 7.5); tc.lineTo(26, 15); tc.lineTo(26, 30); tc.lineTo(13, 37.5); tc.lineTo(0, 30); tc.lineTo(0, 15); tc.lineTo(13, 7.5);
    tc.moveTo(13, 37.5); tc.lineTo(13, 45);
    tc.stroke();
    let pattern = null;

    const rnd = (a, b) => a + Math.random() * (b - a);
    function spawnStreak(s, anywhere) {
      s.len = rnd(60, tall ? 420 : 260);
      s.w = rnd(0.6, 2.6);
      s.speed = rnd(0.25, 1.1) * (tall ? 1.4 : 1);
      s.alpha = rnd(0.12, 0.5);
      s.accent = Math.random() < 0.18;
      if (anywhere) { s.x = rnd(-0.2, 1.2) * W; s.y = rnd(-0.2, 1.2) * H; }
      else {
        // enter from the lower-left edges and travel up-right
        if (Math.random() < 0.5) { s.x = rnd(-0.3, 0.7) * W; s.y = H + rnd(0, 0.2) * H; }
        else { s.x = -rnd(0, 0.2) * W; s.y = rnd(0.3, 1.2) * H; }
      }
      return s;
    }
    const streaks = Array.from({ length: tall ? 46 : 30 }, () => spawnStreak({}, true));
    const sparks = Array.from({ length: tall ? 110 : 55 }, () => ({ x: rnd(0, W), y: rnd(0, H), r: rnd(0.6, 2.2), vy: rnd(0.05, 0.35), ph: rnd(0, 6.28) }));
    let flare = { t0: -1e9, x: 0, y: 0, dur: 2600 };

    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (now - last < 33) return; // ~30 fps is plenty for a background
      const dt = Math.min(100, now - last || 33);
      last = now;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // base
      const g = ctx.createLinearGradient(0, 0, W * 0.3, H);
      g.addColorStop(0, '#0b0910'); g.addColorStop(1, '#05050a');
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

      // drifting glows
      const t = now * 0.001;
      const glows = [
        [colors.a, 0.30 + 0.22 * Math.sin(t * 0.11), 0.30 + 0.25 * Math.cos(t * 0.09), 0.62, 0.42],
        [colors.c, 0.75 + 0.18 * Math.cos(t * 0.07 + 1), 0.72 + 0.2 * Math.sin(t * 0.08 + 2), 0.55, 0.36],
        [colors.b, 0.55 + 0.3 * Math.sin(t * 0.05 + 4), 0.50 + 0.3 * Math.cos(t * 0.06 + 3), 0.42, 0.16]
      ];
      ctx.globalCompositeOperation = 'lighter';
      for (const [c, fx, fy, fr, a] of glows) {
        const x = fx * W, y = fy * H, r = fr * big;
        const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
        const pulse = 0.85 + 0.15 * Math.sin(t * 0.7 + fx * 5);
        rg.addColorStop(0, rgba(c, a * pulse)); rg.addColorStop(1, rgba(c, 0));
        ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
      }
      ctx.globalCompositeOperation = 'source-over';

      // hex grid, slowly scrolling
      if (!pattern) pattern = ctx.createPattern(tile, 'repeat');
      ctx.save();
      ctx.globalAlpha = 0.07;
      ctx.translate(0, -((now * 0.004) % tile.height));
      ctx.fillStyle = pattern; ctx.fillRect(0, 0, W, H + tile.height);
      ctx.restore();

      // speed streaks
      ctx.lineCap = 'round';
      for (const s of streaks) {
        s.x += dx * s.speed * dt * 0.25; s.y += dy * s.speed * dt * 0.25;
        const hx = s.x, hy = s.y, tx = s.x - dx * s.len, ty = s.y - dy * s.len;
        if (tx > W + 50 || ty < -50) { spawnStreak(s, false); continue; }
        const lg = ctx.createLinearGradient(tx, ty, hx, hy);
        const col = s.accent ? colors.a : [235, 235, 245];
        lg.addColorStop(0, rgba(col, 0)); lg.addColorStop(1, rgba(col, s.alpha));
        ctx.strokeStyle = lg; ctx.lineWidth = s.w;
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(hx, hy); ctx.stroke();
      }

      // rising sparks
      for (const p of sparks) {
        p.y -= p.vy * dt * 0.06; p.x += Math.sin(t + p.ph) * 0.05;
        if (p.y < -5) { p.y = H + 5; p.x = rnd(0, W); }
        const a = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2 + p.ph));
        ctx.fillStyle = rgba(p.r > 1.8 ? colors.a : [230, 230, 240], a);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
      }

      // occasional lens flare
      if (now - flare.t0 > flare.dur + rnd(3000, 7000)) flare = { t0: now, x: rnd(0.15, 0.85) * W, y: rnd(0.1, 0.9) * H, dur: 2600 };
      const fp = (now - flare.t0) / flare.dur;
      if (fp >= 0 && fp <= 1) {
        const a = Math.sin(fp * Math.PI);
        const L = (tall ? 120 : 70) * (0.7 + 0.5 * a);
        ctx.save();
        ctx.translate(flare.x, flare.y); ctx.rotate(0.35 + fp * 0.15);
        ctx.shadowColor = 'rgba(160,196,255,0.9)'; ctx.shadowBlur = 14;
        ctx.strokeStyle = `rgba(255,255,255,${0.9 * a})`; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(-L, 0); ctx.lineTo(L, 0); ctx.moveTo(0, -L * 0.75); ctx.lineTo(0, L * 0.75); ctx.stroke();
        ctx.fillStyle = `rgba(255,255,255,${a})`;
        ctx.beginPath(); ctx.arc(0, 0, 3.5, 0, 6.283); ctx.fill();
        ctx.restore();
      }

      // vignette
      const v = ctx.createRadialGradient(W / 2, H / 2, big * 0.25, W / 2, H / 2, big * 0.75);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
    }

    let colorTimer = 0;
    return {
      start() {
        if (running) return;
        running = true; size(); readColors();
        colorTimer = setInterval(readColors, 2000);
        last = 0; raf = requestAnimationFrame(frame);
      },
      stop() {
        running = false; cancelAnimationFrame(raf); clearInterval(colorTimer);
      },
      get running() { return running; }
    };
  }

  // ---------- slideshow ----------
  function showImage(url) {
    const next = front === 'a' ? $('bg-img-b') : $('bg-img-a');
    const cur = front === 'a' ? $('bg-img-a') : $('bg-img-b');
    next.onload = () => { next.style.opacity = '1'; cur.style.opacity = '0'; front = front === 'a' ? 'b' : 'a'; };
    next.onerror = () => { if (slideList.length > 1) advance(); };
    next.src = url;
  }
  function advance() {
    if (!slideList.length) return;
    slideIdx = (slideIdx + 1) % slideList.length;
    showImage(slideList[slideIdx]);
  }
  function stopSlides() { clearInterval(slideTimer); slideTimer = null; }

  // ---------- public ----------
  function init(opts) {
    host = opts.host; W = opts.width; H = opts.height; sample = opts.sample;
    document.addEventListener('visibilitychange', () => {
      if (!live) return;
      if (document.hidden) live.stop();
      else if (host.dataset.bg === 'live') live.start();
    });
  }

  function apply(s) {
    let bg = s.background || 'live';
    if (bg === 'video' && !s.videoUrl) bg = 'live';
    if (bg === 'slideshow' && !(s.slideshow && s.slideshow.length)) bg = s.imageUrl ? 'image' : 'live';
    host.dataset.bg = bg;

    // live
    if (bg === 'live') {
      if (!live) live = Live($('bg-live'));
      if (!document.hidden) live.start();
    } else if (live) live.stop();

    // video
    const video = $('bg-video');
    if (bg === 'video') {
      if (video.getAttribute('src') !== s.videoUrl) { video.src = s.videoUrl; video.play().catch(() => {}); }
    } else if (video.getAttribute('src')) { video.pause(); video.removeAttribute('src'); video.load(); }

    // image / slideshow
    const sig = JSON.stringify([bg, s.imageUrl, s.slideshowSeconds, (s.slideshow || []).length, (s.slideshow || [])[0]]);
    if (sig === lastSig) return;
    lastSig = sig;
    stopSlides();
    if (bg === 'image') {
      slideList = [s.imageUrl || sample];
      slideIdx = 0;
      showImage(slideList[0]);
    } else if (bg === 'slideshow') {
      slideList = s.slideshow.slice();
      slideIdx = 0;
      showImage(slideList[0]);
      if (slideList.length > 1) slideTimer = setInterval(advance, Math.max(5, s.slideshowSeconds || 60) * 1000);
    } else {
      $('bg-img-a').style.opacity = '0'; $('bg-img-b').style.opacity = '0';
      $('bg-img-a').removeAttribute('src'); $('bg-img-b').removeAttribute('src');
    }
  }

  function resize(w, h) {
    if (w === W && h === H) return;
    W = w; H = h;
    if (live) {
      const was = live.running;
      live.stop();
      live = null;
      if (was) { live = Live($('bg-live')); live.start(); }
    }
  }

  return { init, apply, resize };
})();
