// The painted layer of the sea map: water at blue hour with sodium-lamp light on it, Container
// Island and the Off-Shore Bank island with shallows and surf, the island jetty, the Bank's
// mooring pier and the quay with cranes and warehouses. Pure decoration (aria-hidden); everything
// interactive or informative is HTML on top. Original artwork.

import { BANK, berthCenter, ISLAND_DOCK_X, MAP_H, MAP_W, QUAY } from "./geometry.js";

const ISLAND =
  "M64 54 C 150 18, 300 22, 372 58 C 404 78, 400 150, 392 230 C 386 300, 398 380, 380 438 C 350 492, 230 504, 140 486 C 70 470, 30 420, 34 330 C 38 250, 22 170, 30 116 C 34 84, 44 64, 64 54 Z";
const BANK_ISLAND =
  "M884 34 C 960 14, 1120 16, 1172 40 C 1196 62, 1194 140, 1190 206 C 1186 252, 1180 282, 1150 292 C 1080 300, 960 300, 890 290 C 862 282, 856 230, 858 150 C 860 90, 858 48, 884 34 Z";

/** Glints on the water: fixed pseudo-random positions so every render is the same. */
const GLINTS = Array.from({ length: 30 }, (_, i) => ({
  x: 440 + ((i * 97) % 420),
  y: 70 + ((i * 53) % 330),
  w: 6 + ((i * 7) % 12),
  d: (i % 7) * 0.6,
}));

export function SeaBackdrop({ players }: { players: number }) {
  const berthW = (QUAY.x1 - QUAY.x0) / players;
  const bankRight = BANK.x0 + 3 * BANK.lotW + 2 * BANK.gap;
  return (
    <svg
      className="sea-backdrop"
      viewBox={`0 0 ${MAP_W} ${MAP_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="sea-water" cx="55%" cy="40%" r="80%">
          <stop offset="0" stopColor="#164d73" />
          <stop offset="0.45" stopColor="#0d3352" />
          <stop offset="1" stopColor="#051626" />
        </radialGradient>
        <radialGradient id="sea-dusk" cx="88%" cy="-10%" r="75%">
          <stop offset="0" stopColor="#ff9a52" stopOpacity="0.26" />
          <stop offset="0.5" stopColor="#ff7a45" stopOpacity="0.06" />
          <stop offset="1" stopColor="#ff9a52" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="sea-vignette" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#020a12" stopOpacity="0.35" />
          <stop offset="0.25" stopColor="#020a12" stopOpacity="0" />
          <stop offset="0.8" stopColor="#020a12" stopOpacity="0" />
          <stop offset="1" stopColor="#020a12" stopOpacity="0.45" />
        </linearGradient>
        <linearGradient id="land" x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor="#33553f" />
          <stop offset="0.6" stopColor="#223d30" />
          <stop offset="1" stopColor="#172b22" />
        </linearGradient>
        <linearGradient id="quay" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#334354" />
          <stop offset="0.25" stopColor="#222e3c" />
          <stop offset="1" stopColor="#111923" />
        </linearGradient>
        <radialGradient id="lamp" r="0.5">
          <stop offset="0" stopColor="#ffe2a3" stopOpacity="0.95" />
          <stop offset="0.2" stopColor="#ffb547" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ffb547" stopOpacity="0" />
        </radialGradient>
        {/* a lamp's reflection: a tall soft streak on the water */}
        <radialGradient id="lamp-pool" cx="0.5" cy="0.15" r="0.6">
          <stop offset="0" stopColor="#ffc56b" stopOpacity="0.5" />
          <stop offset="1" stopColor="#ffc56b" stopOpacity="0" />
        </radialGradient>
        <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
        <filter id="foam-blur" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="1.4" />
        </filter>
        <pattern id="ripples" width="140" height="44" patternUnits="userSpaceOnUse">
          <path
            d="M0 22 q17.5 -7 35 0 t35 0 t35 0 t35 0"
            fill="none"
            stroke="#8fd3ff"
            strokeOpacity="0.08"
            strokeWidth="1.2"
          />
          <path
            d="M-20 40 q17.5 -5 35 0 t35 0"
            fill="none"
            stroke="#8fd3ff"
            strokeOpacity="0.05"
            strokeWidth="1"
          />
        </pattern>
        <pattern id="ripples-far" width="90" height="26" patternUnits="userSpaceOnUse">
          <path
            d="M0 13 q11 -4 22 0 t22 0 t22 0 t22 0"
            fill="none"
            stroke="#b4e4ff"
            strokeOpacity="0.045"
            strokeWidth="0.9"
          />
        </pattern>
        <pattern id="crates" width="18" height="10" patternUnits="userSpaceOnUse">
          <rect width="16" height="8" fill="#3b4c5e" />
          <rect width="16" height="2" fill="#4c6075" />
        </pattern>
      </defs>

      {/* water */}
      <rect width={MAP_W} height={MAP_H} fill="url(#sea-water)" />
      <rect width={MAP_W} height={MAP_H} fill="url(#sea-dusk)" />
      <g className="sea-ripples-far">
        <rect x="-90" y="0" width={MAP_W + 180} height={MAP_H} fill="url(#ripples-far)" />
      </g>
      <g className="sea-ripples">
        <rect x="-140" y="0" width={MAP_W + 280} height={MAP_H} fill="url(#ripples)" />
      </g>
      <g className="sea-glints">
        <ellipse cx="660" cy="230" rx="210" ry="130" fill="#5fc6ff" opacity="0.06" />
        {GLINTS.map((g) => (
          <rect
            key={`${g.x}-${g.y}`}
            className="glint"
            x={g.x}
            y={g.y}
            width={g.w}
            height="1.4"
            rx="0.7"
            fill="#d9f2ff"
            style={{ animationDelay: `${g.d}s` }}
          />
        ))}
      </g>

      {/* shallows and surf around the islands */}
      <g filter="url(#soft)">
        <path d={ISLAND} fill="none" stroke="#3fc3c0" strokeOpacity="0.2" strokeWidth="30" />
        <path d={BANK_ISLAND} fill="none" stroke="#3fc3c0" strokeOpacity="0.18" strokeWidth="26" />
      </g>
      <g className="surf" filter="url(#foam-blur)">
        <path
          d={ISLAND}
          fill="none"
          stroke="#e8f8ff"
          strokeOpacity="0.38"
          strokeWidth="2.2"
          strokeDasharray="18 7 4 9"
          transform="translate(-3 3) scale(1.012)"
        />
        <path
          d={BANK_ISLAND}
          fill="none"
          stroke="#e8f8ff"
          strokeOpacity="0.34"
          strokeWidth="2"
          strokeDasharray="16 8 3 10"
          transform="translate(3 3)"
        />
      </g>

      {/* Container Island: sand rim, land and the jetty where arriving ships tie up */}
      <g>
        <path d={ISLAND} fill="#c7a46a" opacity="0.32" transform="translate(-5 6) scale(1.018)" />
        <path d={ISLAND} fill="url(#land)" stroke="#d8b878" strokeOpacity="0.4" strokeWidth="2" />
        <path
          d="M90 70 C 170 46, 300 50, 360 80"
          fill="none"
          stroke="#8fc8a8"
          strokeOpacity="0.12"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <rect
          x={ISLAND_DOCK_X - 78}
          y="78"
          width="14"
          height="300"
          rx="3"
          fill="#2c3a49"
          stroke="#4b6075"
        />
        {[106, 166, 226, 286, 346].map((y) => (
          <g key={y}>
            <rect x={ISLAND_DOCK_X - 66} y={y - 1.5} width="10" height="3" fill="#4b6075" />
            <ellipse cx={ISLAND_DOCK_X - 52} cy={y + 20} rx="6" ry="26" fill="url(#lamp-pool)" />
            <circle cx={ISLAND_DOCK_X - 71} cy={y - 18} r="18" fill="url(#lamp)" />
          </g>
        ))}
      </g>

      {/* the Off-Shore Bank island with its mooring pier below the lots */}
      <g>
        <path d={BANK_ISLAND} fill="#c7a46a" opacity="0.28" transform="translate(4 6)" />
        <path
          d={BANK_ISLAND}
          fill="url(#land)"
          stroke="#d8b878"
          strokeOpacity="0.35"
          strokeWidth="2"
        />
        <rect
          x={BANK.x0 - 4}
          y="372"
          width={bankRight - BANK.x0 + 8}
          height="9"
          rx="2"
          fill="#2c3a49"
          stroke="#4b6075"
        />
        {[0, 1, 2, 3].map((i) => {
          const x = BANK.x0 + (i * (bankRight - BANK.x0)) / 3;
          return (
            <g key={i}>
              <rect x={x - 3} y="292" width="6" height="84" fill="#2c3a49" opacity="0.9" />
              <circle cx={x} cy="290" r="16" fill="url(#lamp)" />
              <ellipse cx={x} cy="322" rx="6" ry="30" fill="url(#lamp-pool)" />
            </g>
          );
        })}
      </g>

      {/* the quay: lamp light on the water, the wall, bollards, cranes and warehouses */}
      <g>
        {Array.from({ length: players + 1 }, (_, i) => {
          const x = QUAY.x0 + i * berthW;
          return (
            <ellipse
              // biome-ignore lint/suspicious/noArrayIndexKey: one lamp per berth edge
              key={i}
              cx={x}
              cy={QUAY.y - 26}
              rx="7"
              ry="30"
              fill="url(#lamp-pool)"
            />
          );
        })}
        <rect
          x={QUAY.x0 - 10}
          y={QUAY.y}
          width={QUAY.x1 - QUAY.x0 + 30}
          height={MAP_H - QUAY.y + 4}
          fill="url(#quay)"
        />
        <rect
          x={QUAY.x0 - 10}
          y={QUAY.y - 1}
          width={QUAY.x1 - QUAY.x0 + 30}
          height="3"
          fill="#ffb547"
          opacity="0.45"
        />
        {Array.from({ length: players }, (_, i) => {
          const cx = berthCenter(i, players);
          const left = cx - berthW / 2;
          const right = left + berthW;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: one berth per seat, fixed order
            <g key={i}>
              <rect x={left + 10} y={QUAY.y - 3} width="6" height="5" rx="1" fill="#4b6075" />
              <rect x={right - 16} y={QUAY.y - 3} width="6" height="5" rx="1" fill="#4b6075" />
              <circle cx={left} cy={QUAY.y - 4} r="22" fill="url(#lamp)" />
              {/* a gantry crane: legs on the quay, boom out over the water */}
              <path
                d={`M${right - 44} ${QUAY.y} l6 -56 l6 56 M${right - 41} ${QUAY.y - 28} h6 M${right - 38} ${QUAY.y - 56} h-58 M${right - 38} ${QUAY.y - 56} h14 M${right - 38} ${QUAY.y - 56} l-26 -9`}
                fill="none"
                stroke="#506579"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <circle cx={right - 38} cy={QUAY.y - 58} r="2" fill="#ff5a4a" />
              <rect
                x={left + 18}
                y={QUAY.y + 26}
                width={berthW * 0.42}
                height="14"
                fill="#1a2532"
                stroke="#2c3a49"
              />
              <rect
                x={left + 22 + berthW * 0.42}
                y={QUAY.y + 30}
                width={berthW * 0.22}
                height="10"
                fill="url(#crates)"
                opacity="0.6"
              />
            </g>
          );
        })}
      </g>
      <rect width={MAP_W} height={MAP_H} fill="url(#sea-vignette)" />
    </svg>
  );
}
