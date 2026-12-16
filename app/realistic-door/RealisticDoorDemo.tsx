"use client";

import { RealisticDoor } from "@/components/realistic-door";

export function RealisticDoorDemo() {
  return (
    <main
      style={{
        minHeight: "100vh",
        margin: 0,
        background: "#0b0b0d",
        display: "grid",
        placeItems: "center",
        padding: "4vh 16px",
        boxSizing: "border-box",
      }}
    >
      {/* Width follows the available height, so the whole doorway fits on any screen. */}
      <RealisticDoor hinge="left" style={{ width: "min(92vw, calc(92vh * 0.497))" }} />
    </main>
  );
}
