// A shipping container: a chunky little box with a lit top edge, corrugation and a shape glyph per
// colour so colours are never the only cue.

import type { Color, ColorCounts } from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { COLORS } from "../game/counts.js";

const GLYPHS: Record<Color, ReactNode> = {
  red: <path d="M5 1.2 8.8 5 5 8.8 1.2 5Z" />,
  yellow: <circle cx="5" cy="5" r="3.3" />,
  green: <path d="M5 1.4 8.9 8.3H1.1Z" />,
  blue: <rect x="1.8" y="1.8" width="6.4" height="6.4" />,
  white: <path d="M3.9 1.2h2.2v2.7h2.7v2.2H6.1v2.7H3.9V6.1H1.2V3.9h2.7Z" />,
};

export function Glyph({ color }: { color: Color }) {
  return (
    <svg className="glyph" viewBox="0 0 10 10" aria-hidden="true">
      {GLYPHS[color]}
    </svg>
  );
}

export interface BoxProps {
  color: Color;
  /** Unit size in px (box height); width is about twice that. */
  size?: number;
  dim?: boolean;
  className?: string;
  title?: string;
}

export function Box({ color, size, dim, className, title }: BoxProps) {
  const style = size ? ({ "--u": `${size}px` } as CSSProperties) : undefined;
  return (
    <span
      className={`box box-${color}${dim ? " box-dim" : ""}${className ? ` ${className}` : ""}`}
      style={style}
      data-color={color}
      title={title ?? color}
    >
      <Glyph color={color} />
    </span>
  );
}

/** Containers of a multiset as a wrapping pile, in colour order. */
export function BoxPile({
  counts,
  size,
  max,
  label,
}: {
  counts: ColorCounts;
  size?: number;
  /** Collapse to "×n" badges per colour beyond this many boxes. */
  max?: number;
  label?: string;
}) {
  const total = COLORS.reduce((n, c) => n + counts[c], 0);
  const text = COLORS.filter((c) => counts[c] > 0)
    .map((c) => `${counts[c]} ${c}`)
    .join(", ");
  if (max !== undefined && total > max) {
    return (
      <span
        className="pile pile-compact"
        role="img"
        aria-label={`${label ? `${label}: ` : ""}${text}`}
      >
        {COLORS.filter((c) => counts[c] > 0).map((c) => (
          <span className="pile-count" key={c}>
            <Box color={c} {...(size ? { size } : {})} />
            {counts[c] > 1 ? <span className="pile-n">×{counts[c]}</span> : null}
          </span>
        ))}
      </span>
    );
  }
  const boxes: ReactNode[] = [];
  for (const c of COLORS) {
    for (let i = 0; i < counts[c]; i++) {
      boxes.push(<Box key={`${c}${i}`} color={c} {...(size ? { size } : {})} />);
    }
  }
  return (
    <span
      className="pile"
      role="img"
      aria-label={
        total === 0 ? `${label ? `${label}: ` : ""}empty` : `${label ? `${label}: ` : ""}${text}`
      }
    >
      {boxes}
    </span>
  );
}
