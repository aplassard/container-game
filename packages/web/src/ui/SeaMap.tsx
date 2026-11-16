// The sea map: Container Island with each player's scoring area, the open sea, the Off-Shore
// Bank with its lots and bid tiles, and the quay with every player's harbor berth. Ships sail
// between places by CSS transitions on their position.

import type { BankAuction, Color, ColorCounts, PublicPlayer } from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { COLORS, sumCounts, totals } from "../game/counts.js";
import { lotName, poss } from "../game/describe.js";
import { Box, BoxPile } from "./Box.js";
import { useGame } from "./context.js";
import {
  BANK_MOORING_CENTER,
  berthCenter,
  ISLAND_DOCK_CENTER,
  MAP_H,
  MAP_W,
  OCEAN_CENTER,
  OCEAN_LABEL,
  pct,
  QUAY,
  shipSlot,
} from "./geometry.js";
import { keys } from "./keys.js";
import { useMaybePlay } from "./play/context.js";
import { SeaBackdrop } from "./SeaBackdrop.js";

const SLOT_KEYS = keys(5, "slot");

function Ship({ player, players }: { player: PublicPlayer; players: readonly PublicPlayer[] }) {
  const { nameOf, colorOf, me, view } = useGame();
  const slot = shipSlot(players, player.id);
  const cargo: Color[] = [];
  for (const c of COLORS) for (let i = 0; i < player.ship.cargo[c]; i++) cargo.push(c);
  const active = view.turn.activePlayer === player.id;
  const style = {
    ...pct(slot),
    "--pc": colorOf(player.id),
    "--s": String(slot.scale),
  } as CSSProperties;
  const name = nameOf(player.id);
  const docked = player.ship.location !== "ocean";
  return (
    <div
      className={`ship${active ? " ship-active" : ""}${player.id === me ? " ship-mine" : ""}${docked ? " ship-docked" : ""}`}
      style={style}
      data-anchor={`ship:${player.id}`}
      data-testid={`ship-${player.id}`}
      data-location={
        typeof player.ship.location === "object"
          ? `harbor:${player.ship.location.harbor}`
          : player.ship.location
      }
      role="img"
      aria-label={`${poss(name)} ship${cargo.length ? ` carrying ${cargo.length}` : ", empty"}`}
    >
      <svg className="ship-wake" viewBox="0 0 120 40" aria-hidden="true">
        <path className="wake-v" d="M118 20 L10 4 M118 20 L10 36" />
        <path className="wake-foam" d="M118 14 Q70 10 0 20 Q70 30 118 26 Z" />
      </svg>
      <div className="ship-deck">
        <span className="ship-bridge" aria-hidden="true" />
        {SLOT_KEYS.map((key, i) => {
          const c = cargo[i];
          return c ? (
            <Box key={key} color={c} className="ship-box" />
          ) : (
            <span key={key} className="ship-slot" />
          );
        })}
      </div>
      <div className="ship-hull">
        <svg viewBox="0 0 132 26" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 2 H118 Q131 2 131 9 L119 25 H7 L0 2 Z" fill="var(--pc)" />
          <path d="M0 2 H118 Q131 2 131 9 L130 10 H1.6 Z" fill="#fff" opacity="0.22" />
          <path d="M3 17 H125 L119 25 H7 Z" fill="#06111c" opacity="0.5" />
          <path d="M0 2 H118" stroke="#fff" strokeOpacity="0.5" strokeWidth="1" />
          <path className="bow-wave" d="M124 22 Q130 20 133 23" />
        </svg>
        <span className="ship-name">{name}</span>
      </div>
    </div>
  );
}

function ScoringPlots() {
  const { view, nameOf, colorOf, me } = useGame();
  const n = view.players.length;
  const top = 78;
  const bottom = 474;
  const h = (bottom - top) / n;
  return (
    <>
      <div className="map-title island-title" style={pct({ x: 222, y: 52 })}>
        Container Island
      </div>
      {view.players.map((p, i) => {
        const count = sumCounts(p.scoringArea);
        const style = {
          left: `${(66 / MAP_W) * 100}%`,
          top: `${((top + i * h) / MAP_H) * 100}%`,
          width: `${(316 / MAP_W) * 100}%`,
          height: `${((h - 8) / MAP_H) * 100}%`,
          "--pc": colorOf(p.id),
        } as CSSProperties;
        return (
          <div
            key={p.id}
            className={`plot${p.id === me ? " plot-mine" : ""}`}
            style={style}
            data-anchor={`island:${p.id}`}
            data-testid={`plot-${p.id}`}
          >
            <span className="plot-name">
              {nameOf(p.id)}
              <span className="plot-count">{count}</span>
            </span>
            <BoxPile
              counts={p.scoringArea}
              max={n > 3 ? 10 : 14}
              label={`${poss(nameOf(p.id))} scoring area`}
            />
          </div>
        );
      })}
    </>
  );
}

function auctionOn(auctions: readonly BankAuction[], kind: "container" | "cash", lot: number) {
  return auctions.find((a) => a.lotKind === kind && a.lot === lot) ?? null;
}

function BidTile({ auction }: { auction: BankAuction }) {
  const { nameOf, colorOf } = useGame();
  const style = { "--pc": colorOf(auction.holder) } as CSSProperties;
  return (
    <div className="bid-tile" style={style} data-anchor={`tile:${auction.lotKind}:${auction.lot}`}>
      <span className="bid-token" aria-hidden="true" />
      <span className="bid-holder">{nameOf(auction.holder)}</span>
      {auction.lotKind === "container" ? (
        <span className="bid-amount">${auction.cash}</span>
      ) : (
        <BoxPile
          counts={totals([...auction.containers.factory, ...auction.containers.harbor])}
          max={2}
          label="container bid"
        />
      )}
    </div>
  );
}

function Bank() {
  const { view } = useGame();
  const { bank } = view;
  const lotW = 92;
  const x0 = 878;
  return (
    <>
      <div className="map-title bank-title" style={pct({ x: 1018, y: 48 })}>
        Off-Shore Bank
        {bank.auctionTokens > 0 ? (
          <span className="tokens" title="Auction tokens available">
            {Array.from({ length: bank.auctionTokens }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: identical tokens
              <span key={i} className="bid-token" />
            ))}
          </span>
        ) : null}
      </div>
      {bank.containerLots.map((lot: ColorCounts, i) => {
        const auction = auctionOn(bank.auctions, "container", i);
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the three fixed lots
            key={`c${i}`}
            className={`bank-lot${auction ? " bank-lot-auction" : ""}`}
            style={{
              ...pct({ x: x0 + i * (lotW + 8), y: 70 }),
              width: `${(lotW / MAP_W) * 100}%`,
              height: `${(96 / MAP_H) * 100}%`,
            }}
            data-anchor={`bank-c:${i}`}
            data-testid={`bank-container-lot-${i}`}
          >
            <span className="bank-lot-name">{lotName(i)}</span>
            <BoxPile counts={lot} max={6} label={`Bank container lot ${lotName(i)}`} />
            {auction ? <BidTile auction={auction} /> : null}
          </div>
        );
      })}
      {bank.cashLots.map((cash, i) => {
        const auction = auctionOn(bank.auctions, "cash", i);
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the three fixed lots
            key={`m${i}`}
            className={`bank-lot bank-cash${auction ? " bank-lot-auction" : ""}`}
            style={{
              ...pct({ x: x0 + i * (lotW + 8), y: 176 }),
              width: `${(lotW / MAP_W) * 100}%`,
              height: `${(96 / MAP_H) * 100}%`,
            }}
            data-anchor={`bank-cash:${i}`}
            data-testid={`bank-cash-lot-${i}`}
          >
            <span className="bank-lot-name">{lotName(i)}</span>
            <span className="coin" role="img" aria-label={`$${cash} in cash lot ${lotName(i)}`}>
              ${cash}
            </span>
            {auction ? <BidTile auction={auction} /> : null}
          </div>
        );
      })}
    </>
  );
}

function Berths() {
  const { view, nameOf, colorOf, me } = useGame();
  const n = view.players.length;
  const w = (QUAY.x1 - QUAY.x0) / n;
  return (
    <>
      {view.players.map((p: PublicPlayer) => {
        const style = {
          left: `${((berthCenter(p.id, n) - w / 2 + 4) / MAP_W) * 100}%`,
          top: `${((QUAY.y + 8) / MAP_H) * 100}%`,
          width: `${((w - 8) / MAP_W) * 100}%`,
          "--pc": colorOf(p.id),
        } as CSSProperties;
        return (
          <div
            key={p.id}
            className={`berth${p.id === me ? " berth-mine" : ""}`}
            style={style}
            data-anchor={`berth:${p.id}`}
          >
            <span className="berth-full">
              {p.id === me ? "Your harbor" : `${poss(nameOf(p.id))} harbor`}
            </span>
            <span className="berth-short">{p.id === me ? "You" : nameOf(p.id)}</span>
          </div>
        );
      })}
    </>
  );
}

/** Clickable destinations for the human's Sail, shown while a Sail is legal. */
function SailHotspots() {
  const play = useMaybePlay();
  const { snapshot, view, nameOf } = useGame();
  const turn = snapshot.decisions.find((d) => d.kind === "turn");
  if (!play || !turn || turn.kind !== "turn" || !turn.moves.sail) return null;
  const s = turn.moves.sail;
  const n = view.players.length;
  const spots: {
    key: string;
    label: string;
    to: "ocean" | "island" | "bank" | { harbor: number };
    at: { x: number; y: number };
  }[] = [];
  if (s.ocean)
    spots.push({
      key: "ocean",
      label: "Sail to the open sea",
      to: "ocean",
      at: OCEAN_CENTER,
    });
  if (s.island)
    spots.push({
      key: "island",
      label: "Sail to Container Island",
      to: "island",
      at: ISLAND_DOCK_CENTER,
    });
  if (s.bank)
    spots.push({
      key: "bank",
      label: "Sail to the Off-Shore Bank",
      to: "bank",
      at: BANK_MOORING_CENTER,
    });
  for (const h of s.harbors) {
    spots.push({
      key: `harbor-${h.player}`,
      label: `Sail to ${poss(nameOf(h.player))} harbor`,
      to: { harbor: h.player },
      at: { x: berthCenter(h.player, n), y: 366 },
    });
  }
  return (
    <>
      {spots.map((spot) => (
        <button
          key={spot.key}
          type="button"
          className="hotspot"
          style={pct(spot.at)}
          title={spot.label}
          aria-label={spot.label}
          data-testid={`hotspot-${spot.key}`}
          onClick={() => play.open({ kind: "sail", to: spot.to })}
        >
          <span className="hotspot-ring" aria-hidden="true" />
        </button>
      ))}
    </>
  );
}

export function SeaMap({ children }: { children?: ReactNode }) {
  const { view } = useGame();
  return (
    <div className="sea-wrap">
      <div className="sea" data-testid="sea-map">
        <SeaBackdrop players={view.players.length} />
        <ScoringPlots />
        <Bank />
        <Berths />
        <div className="map-title sea-title" style={pct(OCEAN_LABEL)}>
          Open sea
        </div>
        {view.players.map((p: PublicPlayer) => (
          <Ship key={p.id} player={p} players={view.players} />
        ))}
        <SailHotspots />
        {children}
      </div>
    </div>
  );
}
