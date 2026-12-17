// Compares what the board shows with the view it was rendered from (lots, holding areas, ships,
// island plots, loans, warehouses, cash). Returns the mismatches, empty when the DOM agrees.

import type { ColorCounts, PlayerView } from "@container/engine";

const COLORS = ["red", "yellow", "green", "blue", "white"] as const;

function parsePile(label: string | null | undefined): Record<string, number> | null {
  const counts: Record<string, number> = { red: 0, yellow: 0, green: 0, blue: 0, white: 0 };
  if (label == null) return null;
  const text = label.includes(": ") ? label.slice(label.lastIndexOf(": ") + 2) : label;
  if (text === "empty" || text === "") return counts;
  for (const part of text.split(", ")) {
    const [n, color] = part.split(" ");
    if (color && color in counts) counts[color] = Number(n);
  }
  return counts;
}

function counts(c: ColorCounts): Record<string, number> {
  return Object.fromEntries(COLORS.map((k) => [k, c[k]]));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function pileOf(el: Element | null): string | null {
  return el?.querySelector(".pile")?.getAttribute("aria-label") ?? null;
}

export function domMismatches(root: ParentNode, view: PlayerView, me: number): string[] {
  const problems: string[] = [];
  const q = (sel: string) => root.querySelector(sel);
  for (const p of view.players) {
    const board = q(`[data-testid="board-${p.id}"]`);
    if (!board) {
      problems.push(`no board for ${p.id}`);
      continue;
    }
    p.factoryLots.forEach((lot, i) => {
      const dom = parsePile(pileOf(q(`[data-testid="factory-lot-${p.id}-${i}"]`)) ?? "empty");
      if (!same(dom, counts(lot))) problems.push(`p${p.id} factory lot ${i}`);
    });
    p.harborLots.forEach((lot, i) => {
      const dom = parsePile(pileOf(q(`[data-testid="harbor-lot-${p.id}-${i}"]`)) ?? "empty");
      if (!same(dom, counts(lot))) problems.push(`p${p.id} harbor lot ${i}`);
    });
    const warehouses =
      p.id === me
        ? board.querySelectorAll(".district-harbor .slot-built").length
        : Number(board.querySelector(".warehouse-count")?.textContent?.slice(1));
    if (warehouses !== p.warehouses) problems.push(`p${p.id} warehouses`);
    if (board.querySelectorAll(".loan-card").length !== p.loans) problems.push(`p${p.id} loans`);
    const holding = parsePile(pileOf(board.querySelector(".district-holding")) ?? "empty");
    if (!same(holding, counts(p.holdingArea))) problems.push(`p${p.id} holding`);
    const ship = q(`[data-testid="ship-${p.id}"]`) as HTMLElement | null;
    const loc =
      typeof p.ship.location === "object" ? `harbor:${p.ship.location.harbor}` : p.ship.location;
    if (ship?.dataset.location !== loc) problems.push(`p${p.id} ship at ${ship?.dataset.location}`);
    const cargo: Record<string, number> = { red: 0, yellow: 0, green: 0, blue: 0, white: 0 };
    for (const box of ship?.querySelectorAll<HTMLElement>(".ship-box") ?? []) {
      const c = box.dataset.color;
      if (c && c in cargo) cargo[c] = (cargo[c] ?? 0) + 1;
    }
    if (!same(cargo, counts(p.ship.cargo))) problems.push(`p${p.id} cargo`);
    const plot = parsePile(pileOf(q(`[data-testid="plot-${p.id}"]`)) ?? "empty");
    if (!same(plot, counts(p.scoringArea))) problems.push(`p${p.id} island plot`);
    const cash = board.querySelector(".board-cash")?.textContent ?? "";
    const expected =
      p.id === me
        ? `$${view.you.cash}`
        : view.phase === "finished"
          ? `$${view.scores.players[p.id]?.cash}`
          : "$ ?";
    if (cash !== expected) problems.push(`p${p.id} cash ${cash}`);
  }
  return problems;
}
