import roster from "./roster.json";

export const players = roster.map((entry, i) => ({
  ...entry,
  rank: i + 1,
  label: `${entry.name} ${entry.effort}`,
}));
export type Entry = (typeof players)[number];

export const presets = {
  strongest: ["Strongest", "The three highest win rates"],
  random: ["Random players", "Draw three from all 18"],
  family: ["Best by family", "Three distinct models"],
  opus: ["All Opus", "Low, medium and high"],
  elite: ["Random elite", "Draw from the top six"],
  astra: ["All Astra", "Low, medium and high"],
} as const;

export type Preset = keyof typeof presets;
export function lineup(preset: Preset, random = Math.random): Entry[] {
  switch (preset) {
    case "strongest":
      return players.slice(0, 3);
    case "family":
      return players
        .filter((p, i) => players.findIndex((other) => other.name === p.name) === i)
        .slice(0, 3);
    case "opus":
    case "astra":
      return ["Low", "Medium", "High"].map((effort) => {
        const entry = players.find(
          (p) => p.name.toLowerCase().startsWith(preset) && p.effort === effort,
        );
        if (!entry) throw Error("Missing effort");
        return entry;
      });
    default: {
      const pool = players.slice(0, preset === "elite" ? 6 : 18);
      const result: Entry[] = [];
      while (result.length < 3) {
        const draw = pool.splice(Math.floor(random() * pool.length), 1)[0];
        if (draw) result.push(draw);
      }
      return result;
    }
  }
}
