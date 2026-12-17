// A player's board: the factory district (machines, 4 priced lots) and the harbor district
// (warehouses, 5 priced lots), the holding area at the Bank, loans and cash. The human's board is
// large and docked at the bottom; opponents get the compact version.

import {
  type Color,
  type ColorCounts,
  FACTORY_BUILD_COSTS,
  FACTORY_LOT_PRICES,
  HARBOR_LOT_PRICES,
  type PublicPlayer,
  sumLots,
  WAREHOUSE_BUILD_COSTS,
} from "@container/engine";
import type { CSSProperties, ReactNode } from "react";
import { sumCounts } from "../game/counts.js";
import { poss } from "../game/describe.js";
import { CONTAINER_HEX } from "../game/seats.js";
import { BoxPile } from "./Box.js";
import { useGame, useTurnMoves } from "./context.js";
import { Money } from "./Money.js";
import { PlayerStatus } from "./PlayerStatus.js";

function FactoryIcon({ color }: { color: Color }) {
  return (
    <svg className="machine-icon" viewBox="0 0 28 22" aria-hidden="true">
      <path d="M2 21V9l6 4V9l6 4V9l6 4V3h5v18Z" fill={CONTAINER_HEX[color]} />
      <path
        d="M2 21V9l6 4V9l6 4V9l6 4V3h5v18Z"
        fill="#000"
        opacity="0.18"
        transform="translate(0 4) scale(1 .8)"
      />
      <rect x="5" y="15" width="3" height="3" fill="#0b1a28" opacity="0.6" />
      <rect x="11" y="15" width="3" height="3" fill="#0b1a28" opacity="0.6" />
      <rect x="17" y="15" width="3" height="3" fill="#0b1a28" opacity="0.6" />
    </svg>
  );
}

function WarehouseIcon() {
  return (
    <svg className="machine-icon" viewBox="0 0 28 22" aria-hidden="true">
      <path d="M2 21V8l12-6 12 6v13Z" fill="#bbd5e8" />
      <path d="M6 21v-8h16v8" fill="#2b3b4d" />
      <path d="M6 15h16M6 17.5h16" stroke="#8aa0b6" strokeWidth="0.8" />
    </svg>
  );
}

function Lot({
  forSale,
  canReprice,
  price,
  counts,
  reserve,
  anchor,
  testId,
  max,
}: {
  forSale: boolean;
  canReprice: boolean;
  price: number;
  counts: ColorCounts;
  reserve: number;
  anchor: string;
  testId: string;
  /** Collapse to "×n" badges beyond this many boxes. */
  max: number;
}) {
  const empty = sumCounts(counts) === 0 && reserve === 0;
  return (
    <div
      className={`lot${empty ? " lot-empty" : ""}`}
      data-anchor={anchor}
      data-testid={testId}
      data-for-sale={forSale || undefined}
      data-reprice={(canReprice && sumCounts(counts) > 0) || undefined}
    >
      <span className="lot-price">${price}</span>
      <span className="lot-content">
        <BoxPile counts={counts} max={max} label={`$${price} lot`} />
        {reserve > 0 ? (
          <span
            className="pile-count"
            role="img"
            aria-label={`${reserve} reserved for a Bank bid`}
            title="Reserved for a Bank bid"
          >
            <span className="reserve" />
            {reserve > 1 ? <span className="pile-n">×{reserve}</span> : null}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function Storage({ used, limit }: { used: number; limit: number }) {
  return (
    <span
      className={`storage${used >= limit ? " storage-full" : ""}`}
      title="Storage used / capacity, including Bank reserves"
    >
      {used}/{limit}
    </span>
  );
}

function Slots({ children }: { children: ReactNode }) {
  return <div className="slots">{children}</div>;
}

export function PlayerBoard({ player, size }: { player: PublicPlayer; size: "full" | "compact" }) {
  const { nameOf, colorOf, me, view, seats } = useGame();
  const mine = player.id === me;
  const moves = useTurnMoves();
  const own = mine ? moves : undefined;
  const escrow = view.you.delivery?.escrow ?? 0;
  // Sellers can also list lots beyond our budget, even after taking loans.
  const factory = moves?.factoryPurchase?.sellers.find((s) => s.player === player.id);
  const harbor = moves?.harborPurchase?.seller;
  const budget = moves?.budget ?? 0;
  const name = nameOf(player.id);
  const kind = seats.find((s) => s.seat === player.id)?.kind ?? "agent";
  const compact = size === "compact";
  const pileMax = compact ? 1 : 4;
  const factoryUsed =
    sumLots(player.factoryLots) + player.reserveTokens.factory.reduce((a, b) => a + b, 0);
  const harborUsed =
    sumLots(player.harborLots) + player.reserveTokens.harbor.reduce((a, b) => a + b, 0);
  const active = view.turn.activePlayer === player.id && view.phase === "playing";
  const style = { "--pc": colorOf(player.id) } as CSSProperties;
  const holding = sumCounts(player.holdingArea);
  // Once the game is over the final scores reveal everyone's cash (pg. 18).
  const revealed =
    view.phase === "finished" ? (view.scores.players[player.id]?.cash ?? null) : null;
  return (
    <section
      className={`board board-${size}${active ? " board-active" : ""}${mine ? " board-mine" : ""}`}
      style={style}
      aria-label={mine ? "Your board" : `${poss(name)} board`}
      data-testid={`board-${player.id}`}
    >
      <header className="board-head">
        <span className="board-swatch" aria-hidden="true" />
        <span className="board-name">{name}</span>
        {mine ? null : <span className="board-kind">{kind === "human" ? "human" : "AI"}</span>}
        <span className="board-spacer" />
        {mine ? null : <PlayerStatus player={player.id} />}
        {mine && escrow > 0 ? <span className="escrow">${escrow} sealed in a bid</span> : null}
        {mine ? <span className="cash-label">Cash</span> : null}
        <span
          className="board-cash"
          data-anchor={`cash:${player.id}`}
          title={mine ? "Your cash" : revealed !== null ? "Cash at the end" : "Cash is secret"}
        >
          {mine ? (
            <Money value={view.you.cash} testId="your-cash" />
          ) : revealed !== null ? (
            `$${revealed}`
          ) : (
            <span className="cash-hidden">$ ?</span>
          )}
        </span>
        <span
          className="loans"
          role="img"
          aria-label={`${player.loans} loan${player.loans === 1 ? "" : "s"}`}
        >
          {Array.from({ length: player.loans }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: identical loan cards
            <span key={i} className="loan-card" title="Loan: $10, $1 interest per turn">
              $10
            </span>
          ))}
        </span>
      </header>
      <div className="districts">
        <div className="district district-factory">
          <div className="district-head" data-produce={own?.produce ? true : undefined}>
            <span className="district-name">Factory</span>
            <Slots>
              {FACTORY_BUILD_COSTS.map((cost, i) => {
                const color = player.factories[i];
                return color ? (
                  <span key={cost} className="slot slot-built" title={`${color} factory`}>
                    <FactoryIcon color={color} />
                  </span>
                ) : (
                  <span
                    key={cost}
                    className="slot slot-open"
                    data-build={
                      own?.build.factory && i === player.factories.length ? true : undefined
                    }
                    title={`Next factory costs $${cost}`}
                  >
                    ${cost}
                  </span>
                );
              })}
            </Slots>
            <Storage used={factoryUsed} limit={player.factoryStorage} />
          </div>
          <div className="lots" data-anchor={`factory:${player.id}`}>
            {compact && !factoryUsed ? <span className="empty-stock">Empty</span> : null}
            {player.factoryLots.map((lot, i) => (
              <Lot
                // biome-ignore lint/suspicious/noArrayIndexKey: the fixed priced lots
                key={i}
                forSale={factory?.lots.some((l) => l.lot === i && l.price <= budget) ?? false}
                canReprice={own?.reprice.includes("factory") ?? false}
                price={FACTORY_LOT_PRICES[i] ?? 0}
                counts={lot}
                reserve={player.reserveTokens.factory[i] ?? 0}
                anchor={`factory:${player.id}:${i}`}
                max={pileMax}
                testId={`factory-lot-${player.id}-${i}`}
              />
            ))}
          </div>
        </div>
        <div className="district district-harbor">
          <div className="district-head">
            <span className="district-name">Warehouse</span>
            <Slots>
              {compact ? (
                <span
                  className="warehouse-count"
                  title={`${player.warehouses} warehouse${player.warehouses > 1 ? "s" : ""}`}
                >
                  <WarehouseIcon />×{player.warehouses}
                </span>
              ) : (
                WAREHOUSE_BUILD_COSTS.map((cost, i) =>
                  i < player.warehouses ? (
                    <span key={cost} className="slot slot-built" title="Warehouse">
                      <WarehouseIcon />
                    </span>
                  ) : (
                    <span
                      key={cost}
                      className="slot slot-open"
                      data-build={
                        own?.build.warehouse && i === player.warehouses ? true : undefined
                      }
                      title={`Next warehouse costs $${cost}`}
                    >
                      ${cost}
                    </span>
                  ),
                )
              )}
            </Slots>
            <Storage used={harborUsed} limit={player.harborStorage} />
          </div>
          <div className="lots" data-anchor={`harbor:${player.id}`}>
            {compact && !harborUsed ? <span className="empty-stock">Empty</span> : null}
            {player.harborLots.map((lot, i) => (
              <Lot
                // biome-ignore lint/suspicious/noArrayIndexKey: the fixed priced lots
                key={i}
                forSale={
                  harbor?.player === player.id &&
                  harbor.lots.some((l) => l.lot === i && l.price <= budget)
                }
                canReprice={own?.reprice.includes("harbor") ?? false}
                price={HARBOR_LOT_PRICES[i] ?? 0}
                counts={lot}
                reserve={player.reserveTokens.harbor[i] ?? 0}
                anchor={`harbor:${player.id}:${i}`}
                max={pileMax}
                testId={`harbor-lot-${player.id}-${i}`}
              />
            ))}
          </div>
        </div>
        <div
          className="district district-holding"
          hidden={compact && !holding}
          data-anchor={`holding:${player.id}`}
          data-bank-load={own?.bankLoad ? true : undefined}
        >
          <div className="district-head">
            <span className="district-name">Bank holding</span>
          </div>
          <div className="holding" title="Containers waiting at the Off-Shore Bank">
            {holding > 0 ? (
              <BoxPile counts={player.holdingArea} max={1} label="holding area" />
            ) : (
              <span className="muted">empty</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
