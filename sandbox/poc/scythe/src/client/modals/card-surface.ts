import type { PointerEvent } from "react";

export const cardSurface = {
  onPointerMove(event: PointerEvent<HTMLElement>) {
    if (
      event.pointerType !== "mouse" ||
      !globalThis.matchMedia("(prefers-reduced-motion: no-preference)").matches
    )
      return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    const x = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left) / rect.width),
    );
    const y = Math.max(
      0,
      Math.min(1, (event.clientY - rect.top) / rect.height),
    );
    el.style.setProperty("--pitch", String((0.5 - y) * 4) + "deg");
    el.style.setProperty("--yaw", String((x - 0.5) * 5) + "deg");
    el.style.setProperty("--shine", String(25 + x * 50) + "%");
  },
  onPointerLeave(event: PointerEvent<HTMLElement>) {
    for (const variable of ["--pitch", "--yaw", "--shine"])
      event.currentTarget.style.removeProperty(variable);
  },
};
