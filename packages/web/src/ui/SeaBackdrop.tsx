// The painted layer of the sea map: water at blue hour, Container Island, the Off-Shore Bank
// island and the quay with its berths. Pure decoration (aria-hidden); everything interactive or
// informative is HTML on top. Original artwork.

import { berthCenter, MAP_H, MAP_W, QUAY } from "./geometry.js";

export function SeaBackdrop({ players }: { players: number }) {
  const berthW = (QUAY.x1 - QUAY.x0) / players;
  return (
    <svg
      className="sea-backdrop"
      viewBox={`0 0 ${MAP_W} ${MAP_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="sea-water" cx="55%" cy="45%" r="75%">
          <stop offset="0" stopColor="#14466a" />
          <stop offset="0.55" stopColor="#0c2f4c" />
          <stop offset="1" stopColor="#061a2c" />
        </radialGradient>
        <radialGradient id="sea-dusk" cx="85%" cy="0%" r="70%">
          <stop offset="0" stopColor="#ff9a52" stopOpacity="0.18" />
          <stop offset="1" stopColor="#ff9a52" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="land" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2c4b3c" />
          <stop offset="1" stopColor="#1b3229" />
        </linearGradient>
        <linearGradient id="quay" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a3644" />
          <stop offset="1" stopColor="#1a2330" />
        </linearGradient>
        <radialGradient id="lamp" r="0.5">
          <stop offset="0" stopColor="#ffd27a" stopOpacity="0.9" />
          <stop offset="0.25" stopColor="#ffb547" stopOpacity="0.35" />
          <stop offset="1" stopColor="#ffb547" stopOpacity="0" />
        </radialGradient>
        <pattern id="ripples" width="140" height="44" patternUnits="userSpaceOnUse">
          <path
            d="M0 22 q17.5 -7 35 0 t35 0 t35 0 t35 0"
            fill="none"
            stroke="#8fd3ff"
            strokeOpacity="0.07"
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
      </defs>
      <rect width={MAP_W} height={MAP_H} fill="url(#sea-water)" />
      <rect width={MAP_W} height={MAP_H} fill="url(#sea-dusk)" />
      <g className="sea-ripples">
        <rect x="-140" y="0" width={MAP_W + 280} height={MAP_H} fill="url(#ripples)" />
      </g>
      <g className="sea-glints">
        <ellipse cx="640" cy="250" rx="190" ry="120" fill="#5fc6ff" opacity="0.05" />
        <ellipse cx="660" cy="230" rx="90" ry="50" fill="#9fe0ff" opacity="0.04" />
      </g>

      {/* shipping lanes */}
      <g fill="none" stroke="#9ccfe8" strokeOpacity="0.12" strokeWidth="1.5" strokeDasharray="2 9">
        <path d="M520 220 C 470 200, 440 170, 418 150" />
        <path d="M740 210 C 790 200, 830 230, 846 300" />
        {Array.from({ length: players }, (_, i) => (
          <path
            // biome-ignore lint/suspicious/noArrayIndexKey: one lane per seat, fixed order
            key={i}
            d={`M632 300 C 632 360, ${berthCenter(i, players)} 340, ${berthCenter(i, players)} 395`}
          />
        ))}
      </g>

      {/* Container Island */}
      <g>
        <path
          d="M64 54 C 150 18, 300 22, 372 58 C 420 84, 430 150, 414 230 C 404 300, 420 380, 392 438 C 360 492, 230 504, 140 486 C 70 470, 30 420, 34 330 C 38 250, 22 170, 30 116 C 34 84, 44 64, 64 54 Z"
          fill="#c7a46a"
          opacity="0.28"
          transform="translate(-6 6) scale(1.02)"
        />
        <path
          d="M64 54 C 150 18, 300 22, 372 58 C 420 84, 430 150, 414 230 C 404 300, 420 380, 392 438 C 360 492, 230 504, 140 486 C 70 470, 30 420, 34 330 C 38 250, 22 170, 30 116 C 34 84, 44 64, 64 54 Z"
          fill="url(#land)"
          stroke="#d8b878"
          strokeOpacity="0.35"
          strokeWidth="2"
        />
        <path
          d="M90 70 C 170 46, 300 50, 360 80"
          fill="none"
          stroke="#7fb59a"
          strokeOpacity="0.12"
          strokeWidth="10"
          strokeLinecap="round"
        />
        {/* jetty for arriving ships */}
        <rect
          x="408"
          y="96"
          width="22"
          height="210"
          rx="3"
          fill="#2a3644"
          stroke="#465a6e"
          strokeWidth="1"
        />
        {[110, 172, 236, 298].map((y) => (
          <circle key={y} cx="430" cy={y} r="22" fill="url(#lamp)" />
        ))}
      </g>

      {/* Off-Shore Bank island */}
      <g>
        <path
          d="M876 30 C 960 12, 1120 14, 1170 38 C 1196 60, 1192 140, 1186 206 C 1180 262, 1150 296, 1080 300 C 1000 304, 920 300, 884 280 C 852 260, 846 200, 850 130 C 852 80, 852 44, 876 30 Z"
          fill="url(#land)"
          stroke="#d8b878"
          strokeOpacity="0.3"
          strokeWidth="2"
        />
        <rect x="838" y="292" width="62" height="14" rx="3" fill="#2a3644" stroke="#465a6e" />
        <circle cx="846" cy="300" r="24" fill="url(#lamp)" />
      </g>

      {/* the quay with one berth per player */}
      <g>
        <rect
          x={QUAY.x0 - 10}
          y={QUAY.y}
          width={QUAY.x1 - QUAY.x0 + 30}
          height={MAP_H - QUAY.y + 4}
          fill="url(#quay)"
        />
        <rect
          x={QUAY.x0 - 10}
          y={QUAY.y}
          width={QUAY.x1 - QUAY.x0 + 30}
          height="3"
          fill="#ffb547"
          opacity="0.35"
        />
        {Array.from({ length: players }, (_, i) => {
          const cx = berthCenter(i, players);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: one berth per seat, fixed order
            <g key={i}>
              <rect x={cx - berthW / 2 + 8} y={QUAY.y - 26} width="10" height="26" fill="#2a3644" />
              <rect
                x={cx + berthW / 2 - 18}
                y={QUAY.y - 26}
                width="10"
                height="26"
                fill="#2a3644"
              />
              <circle cx={cx - berthW / 2 + 13} cy={QUAY.y - 2} r="26" fill="url(#lamp)" />
              {/* a crane silhouette */}
              <path
                d={`M${cx + berthW / 2 - 40} ${QUAY.y + 2} v-6 h10 v6 M${cx + berthW / 2 - 35} ${QUAY.y - 4} v-44 h-46 M${cx + berthW / 2 - 35} ${QUAY.y - 48} l-10 -10`}
                fill="none"
                stroke="#43566b"
                strokeWidth="3"
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
