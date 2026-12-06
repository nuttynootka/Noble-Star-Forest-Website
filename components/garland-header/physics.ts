"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return reduced;
}

export function usePendulum(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const state = useRef({ angle: 0, velocity: 0, raf: 0, last: 0 });
  const k = ((2 * Math.PI) / 1.7) ** 2;
  const c = 2 * 0.16 * Math.sqrt(k);
  const maxAngle = 0.15;

  const step = useCallback(
    (now: number) => {
      const s = state.current;
      const el = ref.current;
      const dt = Math.min(0.032, (now - s.last) / 1000);
      s.last = now;
      s.velocity += (-k * s.angle - c * s.velocity) * dt;
      s.angle = Math.max(-maxAngle, Math.min(maxAngle, s.angle + s.velocity * dt));
      if (Math.abs(s.angle) < 6e-4 && Math.abs(s.velocity) < 0.002) {
        s.angle = 0;
        s.velocity = 0;
        s.raf = 0;
        if (el) el.style.transform = "";
        return;
      }
      if (el) el.style.transform = `rotate(${s.angle.toFixed(4)}rad)`;
      s.raf = requestAnimationFrame(step);
    },
    [k, c],
  );

  const kick = useCallback(
    (deltaV: number) => {
      if (!enabled) return;
      const s = state.current;
      s.velocity = Math.max(-0.9, Math.min(0.9, s.velocity + deltaV));
      if (!s.raf) {
        s.last = performance.now();
        s.raf = requestAnimationFrame(step);
      }
    },
    [enabled, step],
  );

  useEffect(() => () => cancelAnimationFrame(state.current.raf), []);
  return { ref, kick };
}

export function usePointerWarmth(containerRef: RefObject<HTMLElement | null>, enabled: boolean, radius = 120) {
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !enabled) return;
    let lights: HTMLElement[] = [];
    const warmMap = new WeakMap<HTMLElement, number>();
    const scan = () => {
      lights = Array.from(root.querySelectorAll<HTMLElement>("[data-fairy-light]"));
    };
    scan();
    const observer = new MutationObserver(scan);
    observer.observe(root, { childList: true, subtree: true });

    let px = 0;
    let py = 0;
    let active = false;
    let raf = 0;
    let touchTimer = 0;

    const update = () => {
      raf = 0;
      const rects = lights.map((el) => el.getBoundingClientRect());
      for (let i = 0; i < lights.length; i++) {
        let warm = 0;
        if (active) {
          const dist = Math.hypot(rects[i].left - px, rects[i].top - py);
          if (dist < radius) {
            const t = 1 - dist / radius;
            warm = t * t * (3 - 2 * t);
          }
        }
        const prev = warmMap.get(lights[i]) ?? 0;
        if (Math.abs(prev - warm) > 0.02 || (warm === 0 && prev !== 0)) {
          lights[i].style.setProperty("--warm", warm.toFixed(2));
          warmMap.set(lights[i], warm);
        }
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onMove = (e: PointerEvent) => {
      window.clearTimeout(touchTimer);
      px = e.clientX;
      py = e.clientY;
      active = true;
      schedule();
    };
    const onLeave = () => {
      active = false;
      schedule();
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        window.clearTimeout(touchTimer);
        touchTimer = window.setTimeout(onLeave, 700);
      }
    };

    root.addEventListener("pointermove", onMove, { passive: true });
    root.addEventListener("pointerdown", onMove, { passive: true });
    root.addEventListener("pointerup", onUp, { passive: true });
    root.addEventListener("pointerleave", onLeave, { passive: true });
    root.addEventListener("pointercancel", onLeave, { passive: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      window.clearTimeout(touchTimer);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerdown", onMove);
      root.removeEventListener("pointerup", onUp);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("pointercancel", onLeave);
    };
  }, [containerRef, enabled, radius]);
}

export function useImageStatus(src?: string): "loading" | "ok" | "missing" {
  const [status, setStatus] = useState<"loading" | "ok" | "missing">(src ? "loading" : "missing");
  useEffect(() => {
    if (!src) {
      setStatus("missing");
      return;
    }
    let mounted = true;
    setStatus("loading");
    const img = new Image();
    img.onload = () => mounted && setStatus("ok");
    img.onerror = () => mounted && setStatus("missing");
    img.src = src;
    return () => {
      mounted = false;
    };
  }, [src]);
  return status;
}

export { LadderPhysics, ladderCloseDurationSec } from "./ladder3d";
