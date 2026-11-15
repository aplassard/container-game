import type { Color, PlayerId } from "@container/engine";

/**
 * Player (ship) colours. Deliberately unlike the five container colours, so a ship or name chip
 * is never mistaken for a container.
 */
export const PLAYER_COLORS = ["#ff9248", "#b58cff", "#3fd6d0", "#ff6fb1", "#d9c08c"] as const;

export function playerColor(player: PlayerId): string {
  return PLAYER_COLORS[player % PLAYER_COLORS.length] ?? "#cccccc";
}

export const CONTAINER_HEX: Record<Color, string> = {
  red: "#e5484d",
  yellow: "#f2c443",
  green: "#3dae7c",
  blue: "#3d8bf2",
  white: "#e9eef4",
};

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
