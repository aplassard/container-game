// A dollar amount that counts up or down to its new value, and flashes the direction.

import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "./motion.js";

export function useTweened(value: number, durationMs = 650): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const shownRef = useRef(value);
  shownRef.current = shown;
  useEffect(() => {
    if (prefersReducedMotion() || typeof requestAnimationFrame === "undefined") {
      setShown(value);
      return;
    }
    from.current = shownRef.current;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - (1 - t) ** 3;
      setShown(Math.round(from.current + (value - from.current) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, durationMs]);
  return shown;
}

export function Money({
  value,
  className,
  testId,
}: {
  value: number;
  className?: string;
  testId?: string;
}) {
  const shown = useTweened(value);
  const prev = useRef(value);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    if (value === prev.current) return;
    setFlash(value > prev.current ? "up" : "down");
    prev.current = value;
    const t = setTimeout(() => setFlash(null), 900);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <span
      className={`money${flash ? ` money-${flash}` : ""}${className ? ` ${className}` : ""}`}
      data-testid={testId}
      data-value={value}
    >
      {shown < 0 ? "−" : ""}${Math.abs(shown)}
    </span>
  );
}
