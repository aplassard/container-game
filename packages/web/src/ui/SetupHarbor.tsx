/** The setup card's harbor panorama. */
export function SetupHarbor() {
  return (
    <svg
      className="setup-harbor"
      aria-hidden="true"
      viewBox="0 0 960 176"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#1d4862" />
          <stop offset=".42" stopColor="#8d7180" />
          <stop offset=".76" stopColor="#ff9761" />
        </linearGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="#245674" />
          <stop offset="1" stopColor="#0e2235" />
        </linearGradient>
        <radialGradient id="glow">
          <stop stopColor="#ffbc5c" />
          <stop offset="1" stopColor="#ff8f5d" stopOpacity="0" />
        </radialGradient>
        <pattern id="ribs" width="4" height="15" patternUnits="userSpaceOnUse">
          <path d="M1 0v15" stroke="#091e32" strokeOpacity=".23" strokeWidth="1.7" />
        </pattern>
        <g id="crane" fill="currentColor">
          <path d="M0 0h149v6H0zM82-41h5v46h-5zM70 6h9L58 84h-9zm23 0h10l18 78h-10zM66 24h38v7H66zM108-8h34v9h-34zM126 6h13v9h-13z" />
          <path
            d="M3 0l81-40 50 40M36 0l48-40 20 40M21 6v28m11-28v28"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path d="M15 33h23v4H15z" />
          <circle cx="85" cy="-42" r="2" fill="#ffad62" />
        </g>
      </defs>
      <path fill="url(#sky)" d="M0 0h960v176H0z" />
      <circle cx="340" cy="95" r="206" fill="url(#glow)" />
      <circle cx="340" cy="95" r="48" fill="#ffe19a" />
      <path
        fill="#ffc388"
        opacity=".55"
        d="M0 49l210 5-166 4zm214 38 174-4-55 5zm129-19 142-5 77 3-96 4zm206-25 238-5-82 6zm-440-9 103-3 75 3z"
      />
      <path
        d="M214 59q7-3 12 4 4-7 12-7m-2-11q6 0 10 5 4-6 10-5m155-8q9 0 13 6 5-7 14-6m-47 13q5-1 9 3 3-5 8-4"
        stroke="#25354c"
        strokeWidth="2"
        fill="none"
      />
      <path
        fill="#574d65"
        d="M0 104h170V88h20v13h14V74h11v17h6v19h15V85h13v11h16v11h16v-8h14v9h33v10h82v-16h34V89h20v14h89V80h38v25h50V81h38v10h38V55h18v45h225v40H0z"
      />
      <use href="#crane" transform="translate(204 79) scale(-.66 .66)" color="#303c56" />
      <use href="#crane" transform="translate(630 76) scale(.8)" color="#303c56" />
      <use href="#crane" transform="translate(752 48) scale(1.12)" color="#10273e" />
      <use href="#crane" transform="translate(165 48) scale(-1.15 1.15)" color="#10273e" />
      <path
        fill="#10273e"
        d="M0 83h40v21h57V91h37v26h39v-9h39v6h66v10h445v-19h74V94h43v14h35V92h51V66h44v85H0z"
      />
      <path fill="url(#water)" d="M0 128h960v48H0z" />
      <path
        d="M286 130h111m-97 4h60m-41 5h54m-74 5h44m-20 4h52m-66 4h44m-19 5h24"
        stroke="#fdb875"
        opacity=".75"
        strokeWidth="2"
      />
      <path
        fill="#0a1a2a"
        d="M394 117h33V96h12V67h-4v-8h17V40h3v19h18v8h-4v30h11v20h160v-6h41l-19 20-13 9H414z"
      />
      <path fill="#e96044" d="M409 134h248l-8 6H414z" />
      <path
        stroke="#ffca7e"
        strokeWidth="4"
        strokeDasharray="5 3"
        d="M440 64h29m-25 11h21m-21 9h21m174 39h24"
      />
      {[
        "#df5746",
        "#489baf",
        "#f6a53f",
        "#d5473c",
        "#4e88d4",
        "#f6a53f",
        "#446f99",
        "#db4c47",
        "#4e88d4",
        "#53af9e",
        "#dc6540",
        "#f8b947",
        "#c04b3c",
        "#418db5",
      ].map((fill, i) => (
        <g
          // biome-ignore lint/suspicious/noArrayIndexKey: static cargo slots are identified by their position
          key={i}
          transform={`translate(${485 + (i % 5) * 31} ${101 - Math.floor(i / 5) * 16})`}
        >
          <rect width="30" height="15" rx="1" fill={fill} />
          <rect width="30" height="15" fill="url(#ribs)" />
        </g>
      ))}
      <path
        d="M0 133h139m-79 8h96m40-4h65m-26 15h46m-138 6h70m-99-7h43m221-5h85m190 3h59m67-11h72m-42 12h132m-425 11h99m-178-5h65m199 3h70"
        stroke="#69b4c6"
        strokeWidth="2"
        opacity=".38"
      />
      <path d="M415 144h234m-213 5h173m-140 4h81" stroke="#071829" strokeWidth="3" opacity=".6" />
    </svg>
  );
}
