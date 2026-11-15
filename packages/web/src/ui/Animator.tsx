// Flies ghost containers between board locations when events arrive. Source positions are
// measured while the old board is still on screen (the batch arrives before the new snapshot);
// targets are measured once the new snapshot has rendered. Nothing here changes game state.

import { useLayoutEffect, useRef } from "react";
import type { StateSnapshot } from "../client/api.js";
import { CONTAINER_HEX } from "../game/seats.js";
import type { EventBatch } from "../store/reducer.js";
import { type Flight, flightsFor } from "./flights.js";
import { prefersReducedMotion } from "./motion.js";

interface Pending {
  flight: Flight;
  from: DOMRect;
}

function rectOf(anchor: string): DOMRect | null {
  const el = document.querySelector(`[data-anchor="${CSS.escape(anchor)}"]`);
  if (!el) {
    // A lot anchor may be missing (e.g. compact boards): fall back to its district.
    const parts = anchor.split(":");
    if (parts.length === 3) return rectOf(`${parts[0]}:${parts[1]}`);
    return null;
  }
  return el.getBoundingClientRect();
}

function launch(layer: HTMLElement, pending: Pending, index: number): void {
  const to = rectOf(pending.flight.to);
  if (!to) return;
  const from = pending.from;
  const ghost = document.createElement("span");
  ghost.className = `box box-${pending.flight.color} ghost-box`;
  ghost.style.setProperty("--c", CONTAINER_HEX[pending.flight.color]);
  layer.appendChild(ghost);
  const sx = from.left + from.width / 2;
  const sy = from.top + from.height / 2;
  const tx = to.left + to.width / 2 + ((index % 3) - 1) * 6;
  const ty = to.top + to.height / 2;
  const lift = Math.min(120, Math.hypot(tx - sx, ty - sy) * 0.35);
  const mx = (sx + tx) / 2;
  const my = Math.min(sy, ty) - lift;
  const animation = ghost.animate(
    [
      { transform: `translate(${sx}px, ${sy}px) translate(-50%, -50%) scale(1)`, opacity: 0 },
      {
        transform: `translate(${sx}px, ${sy}px) translate(-50%, -50%) scale(1.15)`,
        opacity: 1,
        offset: 0.1,
      },
      {
        transform: `translate(${mx}px, ${my}px) translate(-50%, -50%) scale(1.35)`,
        opacity: 1,
        offset: 0.55,
      },
      {
        transform: `translate(${tx}px, ${ty}px) translate(-50%, -50%) scale(1)`,
        opacity: 0.9,
        offset: 0.95,
      },
      { transform: `translate(${tx}px, ${ty}px) translate(-50%, -50%) scale(.9)`, opacity: 0 },
    ],
    { duration: 900, delay: index * 70, easing: "cubic-bezier(.45,.05,.3,1)", fill: "both" },
  );
  animation.onfinish = () => ghost.remove();
  animation.oncancel = () => ghost.remove();
  // Safety net: a hidden tab may never finish the animation; never let ghosts pile up.
  setTimeout(() => ghost.remove(), 900 + index * 70 + 1500);
  while (layer.childElementCount > MAX_GHOSTS) layer.firstElementChild?.remove();
}

/** At most this many ghosts on screen at once. */
const MAX_GHOSTS = 48;

export function Animator({
  batch,
  snapshot,
}: {
  batch: EventBatch;
  snapshot: StateSnapshot | null;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending[]>([]);
  const seenBatch = useRef(batch.id);

  // A new batch: measure where its containers start, on the board as it still is.
  useLayoutEffect(() => {
    if (batch.id === seenBatch.current) return;
    seenBatch.current = batch.id;
    if (!batch.animate) return;
    if (prefersReducedMotion() || typeof Element.prototype.animate !== "function") return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    for (const flight of flightsFor(batch.events)) {
      const from = rectOf(flight.from);
      if (from) pending.current.push({ flight, from });
    }
  }, [batch]);

  // A new snapshot rendered: fly everything pending to where it is now.
  useLayoutEffect(() => {
    if (!snapshot || pending.current.length === 0 || !layer.current) return;
    if (snapshot.seq < (batch.events[batch.events.length - 1]?.seq ?? 0)) return;
    const list = pending.current;
    pending.current = [];
    list.forEach((p, i) => {
      if (layer.current) launch(layer.current, p, i);
    });
  }, [snapshot, batch]);

  return <div className="flight-layer" ref={layer} aria-hidden="true" />;
}
