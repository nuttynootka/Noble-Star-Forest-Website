"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { DoorPhase } from "./doorPhysics";
import type { RealisticDoorEngine } from "./doorScene";

/** Width / height of the framed doorway (casing to casing, drip cap to sill). */
export const REALISTIC_DOOR_ASPECT = 0.497;

export interface RealisticDoorProps {
  /** Which side the hinges are on, seen from outside. Default "left". */
  hinge?: "left" | "right";
  /** Called whenever the door moves to a new phase: opening, open, closing, settling, closed. */
  onPhaseChange?: (phase: DoorPhase) => void;
  /** Accessible name for the door. */
  label?: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * A photoreal 3D front door. Click or tap the door (or focus it and press
 * Enter or Space) and it swings open into the house, out of sight, then swings
 * back and slams shut.
 *
 * The 3D engine (three.js) loads on demand, so it is not part of the page's
 * first download. Give the component a width; its height follows the doorway's
 * proportions unless you set one.
 */
export function RealisticDoor({ hinge = "left", onPhaseChange, label = "Front door", className = "", style }: RealisticDoorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<RealisticDoorEngine | null>(null);
  const onPhaseRef = useRef(onPhaseChange);
  onPhaseRef.current = onPhaseChange;
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [phase, setPhase] = useState<DoorPhase>("closed");
  const [hover, setHover] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    let engine: RealisticDoorEngine | null = null;
    let observer: ResizeObserver | null = null;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    import("./doorScene")
      .then(({ createRealisticDoor }) => {
        if (cancelled) return;
        engine = createRealisticDoor(canvas, {
          hinge,
          reducedMotion: reduced,
          onPhaseChange: (p) => {
            setPhase(p);
            onPhaseRef.current?.(p);
          },
        });
        engineRef.current = engine;
        observer = new ResizeObserver(() => engine?.resize());
        observer.observe(canvas);
        setStatus("ready");
      })
      .catch((err) => {
        console.error("RealisticDoor: could not start 3D rendering.", err);
        if (!cancelled) setStatus("failed");
      });

    return () => {
      cancelled = true;
      observer?.disconnect();
      engine?.dispose();
      engineRef.current = null;
    };
  }, [hinge]);

  const open = useCallback(() => {
    engineRef.current?.open();
  }, []);

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const engine = engineRef.current;
    if (!engine || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (engine.phase === "closed" && engine.hitTest(e.clientX, e.clientY)) open();
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const engine = engineRef.current;
    if (!engine || e.pointerType !== "mouse") return;
    const over = engine.phase === "closed" && engine.hitTest(e.clientX, e.clientY);
    if (over !== hover) setHover(over);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (engineRef.current?.phase === "closed") open();
    }
  };

  const moving = phase !== "closed";
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={moving ? `${label}, swinging` : `${label}. Press to open it.`}
      aria-disabled={moving || status !== "ready"}
      onPointerUp={onPointerUp}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHover(false)}
      onKeyDown={onKeyDown}
      className={className}
      style={{
        position: "relative",
        aspectRatio: String(REALISTIC_DOOR_ASPECT),
        background: "#0b0b0d",
        cursor: hover ? "pointer" : "default",
        touchAction: "manipulation",
        WebkitTapHighlightColor: "transparent",
        outlineOffset: 4,
        ...style,
      }}
    >
      <canvas ref={canvasRef} style={{ display: "block", width: "100%", height: "100%" }} />
      {status !== "ready" && (
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            display: "grid",
            placeItems: "center",
            color: "#a39c90",
            font: "14px/1.4 system-ui, sans-serif",
            textAlign: "center",
            padding: 16,
          }}
        >
          {status === "loading" ? "Loading the door…" : "This browser can't show the 3D door (WebGL is off or unavailable)."}
        </div>
      )}
    </div>
  );
}
