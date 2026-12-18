"use client";

import { useEffect, useRef } from "react";

type Particle = { x: number; y: number; vx: number; vy: number; r: number };

/**
 * Global interactive background (all pages): emerald aurora blobs that drift
 * and parallax toward the pointer, plus a subtle particle network whose
 * nodes near the pointer brighten and link to it. Pure decoration:
 * pointer-events-none, aria-hidden, paused when the tab is hidden, and a
 * single static frame when the user prefers reduced motion.
 */
export function InteractiveBg() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Cap pixel ratio harder on small screens and throttle the repaint to
    // ~30fps: the backdrop is decoration, it must never compete with the app.
    const dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 1024 ? 1.25 : 1.5);
    let lastFrameAt = 0;
    let w = 0;
    let h = 0;
    let raf = 0;
    let running = true;
    let baseGradient: CanvasGradient | null = null;
    const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999 };
    let particles: Particle[] = [];

    const seedParticles = () => {
      const count = w < 640 ? 26 : w < 1024 ? 42 : 58;
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        vx: (Math.random() - 0.5) * 0.35,
        vy: (Math.random() - 0.5) * 0.35,
        r: 1 + Math.random() * 1.6,
      }));
    };

    // The canvas paints its own backdrop, so it must follow the theme too.
    let isDarkTheme = false;
    const isDark = () => document.documentElement.classList.contains("dark");
    const buildGradient = () => {
      baseGradient = ctx!.createLinearGradient(0, 0, 0, h);
      if (isDarkTheme) {
        baseGradient.addColorStop(0, "#08131f");
        baseGradient.addColorStop(0.55, "#071426");
        baseGradient.addColorStop(1, "#0a1626");
      } else {
        baseGradient.addColorStop(0, "#f4faf7");
        baseGradient.addColorStop(0.55, "#f5f7fa");
        baseGradient.addColorStop(1, "#eef6f2");
      }
    };

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      isDarkTheme = isDark();
      buildGradient();
      seedParticles();
      if (reducedMotion) draw(0);
    };

    const t0 = performance.now();
    function draw(now: number) {
      if (!reducedMotion && now - lastFrameAt < 33) { if (running) raf = requestAnimationFrame(draw); return; }
      lastFrameAt = now;
      // Theme can change at runtime (toggle): rebuild the backdrop when it does.
      const darkNow = isDark();
      if (darkNow !== isDarkTheme) { isDarkTheme = darkNow; buildGradient(); }
      const t = (now - t0) / 1000;
      ctx!.fillStyle = baseGradient ?? (isDarkTheme ? "#071426" : "#f5f7fa");
      ctx!.fillRect(0, 0, w, h);

      // Faint professional grid (drawn, since the canvas fill covers CSS backgrounds).
      ctx!.strokeStyle = isDarkTheme ? "rgba(45,212,191,0.06)" : "rgba(4,120,87,0.05)";
      ctx!.lineWidth = 1;
      ctx!.beginPath();
      for (let gx = 28; gx < w; gx += 56) { ctx!.moveTo(gx, 0); ctx!.lineTo(gx, h); }
      for (let gy = 28; gy < h; gy += 56) { ctx!.moveTo(0, gy); ctx!.lineTo(w, gy); }
      ctx!.stroke();

      // Pointer eases toward its target; absent pointer = slow self-drift.
      mouse.x += (mouse.tx - mouse.x) * 0.06;
      mouse.y += (mouse.ty - mouse.y) * 0.06;
      const hasMouse = mouse.tx > -9000;
      const mx = hasMouse ? mouse.x : w * 0.5 + Math.sin(t * 0.18) * w * 0.3;
      const my = hasMouse ? mouse.y : h * 0.4 + Math.cos(t * 0.14) * h * 0.2;

      // Aurora blobs (emerald family), parallaxed by pointer distance from centre.
      const fade = isDarkTheme ? "rgba(7,20,38,0)" : "rgba(255,255,255,0)";
      const blobs: Array<[number, number, number, string]> = isDarkTheme
        ? [
            [w * 0.82 + (mx - w / 2) * 0.06 + Math.sin(t * 0.21) * 24, h * 0.08 + (my - h / 2) * 0.06, Math.max(w, h) * 0.55, "rgba(0,191,165,0.10)"],
            [w * 0.08 + (mx - w / 2) * -0.04 + Math.cos(t * 0.17) * 20, h * 0.3 + (my - h / 2) * 0.04, Math.max(w, h) * 0.45, "rgba(14,159,140,0.10)"],
            [w * 0.55 + Math.sin(t * 0.13 + 2) * 30, h * 0.95, Math.max(w, h) * 0.5, "rgba(99,102,241,0.08)"],
          ]
        : [
            [w * 0.82 + (mx - w / 2) * 0.06 + Math.sin(t * 0.21) * 24, h * 0.08 + (my - h / 2) * 0.06, Math.max(w, h) * 0.55, "rgba(0,191,165,0.14)"],
            [w * 0.08 + (mx - w / 2) * -0.04 + Math.cos(t * 0.17) * 20, h * 0.3 + (my - h / 2) * 0.04, Math.max(w, h) * 0.45, "rgba(8,127,112,0.12)"],
            [w * 0.55 + Math.sin(t * 0.13 + 2) * 30, h * 0.95, Math.max(w, h) * 0.5, "rgba(99,102,241,0.06)"],
          ];
      for (const [bx, by, br, color] of blobs) {
        const g = ctx!.createRadialGradient(bx, by, 0, bx, by, br);
        g.addColorStop(0, color);
        g.addColorStop(1, fade);
        ctx!.fillStyle = g;
        ctx!.fillRect(bx - br, by - br, br * 2, br * 2);
      }

      // Pointer halo.
      if (hasMouse) {
        const g = ctx!.createRadialGradient(mx, my, 0, mx, my, 180);
        g.addColorStop(0, isDarkTheme ? "rgba(0,191,165,0.08)" : "rgba(8,127,112,0.10)");
        g.addColorStop(1, fade);
        ctx!.fillStyle = g;
        ctx!.fillRect(mx - 180, my - 180, 360, 360);
      }

      // Particle network.
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < -10) p.x = w + 10;
        if (p.x > w + 10) p.x = -10;
        if (p.y < -10) p.y = h + 10;
        if (p.y > h + 10) p.y = -10;
      }
      ctx!.lineWidth = 1;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i]!;
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j]!;
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < 120 * 120) {
            const alpha = (1 - Math.sqrt(distSq) / 120) * 0.16;
            ctx!.strokeStyle = isDarkTheme ? `rgba(45,212,191,${alpha.toFixed(3)})` : `rgba(8,127,112,${alpha.toFixed(3)})`;
            ctx!.beginPath();
            ctx!.moveTo(a.x, a.y);
            ctx!.lineTo(b.x, b.y);
            ctx!.stroke();
          }
        }
        if (hasMouse) {
          const dx = a.x - mx;
          const dy = a.y - my;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < 170) {
            ctx!.strokeStyle = isDarkTheme ? `rgba(0,191,165,${((1 - d / 170) * 0.4).toFixed(3)})` : `rgba(8,127,112,${((1 - d / 170) * 0.35).toFixed(3)})`;
            ctx!.beginPath();
            ctx!.moveTo(a.x, a.y);
            ctx!.lineTo(mx, my);
            ctx!.stroke();
          }
        }
        ctx!.fillStyle = isDarkTheme ? "rgba(45,212,191,0.42)" : "rgba(8,127,112,0.38)";
        ctx!.beginPath();
        ctx!.arc(a.x, a.y, a.r, 0, Math.PI * 2);
        ctx!.fill();
      }

      if (!reducedMotion && running) raf = requestAnimationFrame(draw);
    }

    const onPointer = (e: PointerEvent) => {
      mouse.tx = e.clientX;
      mouse.ty = e.clientY;
    };
    const onVisibility = () => {
      running = !document.hidden;
      if (running && !reducedMotion) raf = requestAnimationFrame(draw);
      else cancelAnimationFrame(raf);
    };

    resize();
    if (reducedMotion) {
      window.addEventListener("resize", resize);
      return () => window.removeEventListener("resize", resize);
    }
    raf = requestAnimationFrame(draw);
    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={ref} className="interactive-bg-canvas" aria-hidden="true" />;
}
