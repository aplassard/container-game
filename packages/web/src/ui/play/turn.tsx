// Composers for the active player's turn moves. Each one edits a local selection, builds the
// choice through src/game/choices.ts and shows the builder's reason while it is not legal.

import {
  type CallBankLot,
  type Color,
  type ColorCounts,
  FACTORY_LOT_PRICES,
  type FactoryLots,
  HARBOR_LOT_PRICES,
  type HarborLots,
  type PublicPlayer,
  type SellerOffer,
  sumLots,
  type TurnMoves,
} from "@container/engine";
import { type ReactNode, useMemo, useState } from "react";
import * as B from "../../game/choices.js";
import { COLORS, emptyCounts, emptyLots, sumCounts, totals } from "../../game/counts.js";
import { countsText, lotName, poss } from "../../game/describe.js";
import { CONTAINER_HEX } from "../../game/seats.js";
import { Box, BoxPile } from "../Box.js";
import { useGame } from "../context.js";
import { type Composer, usePlay } from "./context.js";
import {
  AmountInput,
  ArrangeLots,
  CancelButton,
  Confirm,
  LoanNote,
  Modal,
  PickContainers,
  Summary,
} from "./widgets.js";

function loansOf(built: B.Built): number {
  if (!built.ok) return 0;
  const c = built.choice as { loans?: number; purchase?: { loans?: number } };
  return c.loans ?? c.purchase?.loans ?? 0;
}

function Shell({
  title,
  subtitle,
  moves,
  built,
  label,
  children,
  wide,
}: {
  title: string;
  subtitle?: ReactNode;
  moves: TurnMoves;
  built: B.Built;
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const { close } = usePlay();
  return (
    <Modal
      title={title}
      subtitle={subtitle}
      onClose={close}
      wide={wide ?? false}
      footer={
        <>
          <CancelButton onClick={close} />
          <Confirm built={built} label={label} decisionId={moves.decisionId} />
        </>
      }
    >
      {children}
      <LoanNote loans={loansOf(built)} />
    </Modal>
  );
}

function pickToggle<T extends ColorCounts[]>(lots: T, lot: number, color: Color, delta: 1 | -1): T {
  const next = lots.map((l) => ({ ...l })) as T;
  const target = next[lot];
  if (target) target[color] = Math.max(0, target[color] + delta);
  return next;
}

// ---- Build ----

function BuildComposer({ moves }: { moves: TurnMoves }) {
  const f = moves.build.factory;
  const w = moves.build.warehouse;
  const [pick, setPick] = useState<Color | "warehouse" | null>(
    f?.colors[0] ?? (w ? "warehouse" : null),
  );
  const built =
    pick === null
      ? ({ ok: false, reason: "Choose what to build." } as B.Built)
      : pick === "warehouse"
        ? B.buildWarehouse(moves)
        : B.buildFactory(moves, pick);
  const cost = pick === "warehouse" ? w?.cost : f?.cost;
  return (
    <Shell
      title="Build"
      subtitle="A factory lets you produce its colour; a warehouse adds harbor storage."
      moves={moves}
      built={built}
      label={cost === undefined ? "Build" : cost === 0 ? "Build (free)" : `Build for $${cost}`}
    >
      <div className="choice-grid">
        {f ? (
          f.colors.map((c) => (
            <button
              key={c}
              type="button"
              className={`choice-card${pick === c ? " choice-on" : ""}`}
              aria-pressed={pick === c}
              onClick={() => setPick(c)}
              data-testid={`build-factory-${c}`}
              style={{ borderColor: pick === c ? CONTAINER_HEX[c] : undefined }}
            >
              <Box color={c} size={18} />
              <span className="choice-name">{c} factory</span>
              <span className="choice-cost">${f.cost}</span>
            </button>
          ))
        ) : (
          <p className="muted">{B.buildFactoryBlocked(moves)}</p>
        )}
        {w ? (
          <button
            type="button"
            className={`choice-card${pick === "warehouse" ? " choice-on" : ""}`}
            aria-pressed={pick === "warehouse"}
            onClick={() => setPick("warehouse")}
            data-testid="build-warehouse"
          >
            <span className="choice-name">Warehouse</span>
            <span className="choice-cost">${w.cost}</span>
          </button>
        ) : (
          <p className="muted">{B.buildWarehouseBlocked(moves)}</p>
        )}
      </div>
    </Shell>
  );
}

// ---- Produce ----

function ProduceComposer({ moves, me }: { moves: TurnMoves; me: PublicPlayer }) {
  const { nameOf } = useGame();
  const p = moves.produce;
  const [setIndex, setSetIndex] = useState(0);
  const set = p?.sets[setIndex] ?? [];
  const [units, setUnits] = useState<B.Unit[]>(() => B.producePlacement(me, set));
  const built = B.produce(moves, me, set, units);
  if (!p) return null;
  return (
    <Shell
      title="Produce"
      subtitle={
        <>
          Pay ${p.wage} union wage to {nameOf(p.wageTo)}, make {B.plural(p.count, "container")} and
          set your factory prices.
        </>
      }
      moves={moves}
      built={built}
      label={`Produce (pay $${p.wage})`}
      wide
    >
      {p.sets.length > 1 ? (
        <fieldset className="choice-row">
          <legend className="sr-only">Colours to produce</legend>
          {p.sets.map((s, i) => (
            <button
              key={s.join("+")}
              type="button"
              className={`choice-card${i === setIndex ? " choice-on" : ""}`}
              aria-pressed={i === setIndex}
              data-testid={`produce-set-${i}`}
              onClick={() => {
                setSetIndex(i);
                setUnits(B.producePlacement(me, s));
              }}
            >
              {s.map((c) => (
                <Box key={c} color={c} size={16} />
              ))}
            </button>
          ))}
        </fieldset>
      ) : p.count === 0 ? (
        <p className="muted">
          No room or no supply: this Produce makes nothing but still costs the wage.
        </p>
      ) : null}
      <Summary
        rows={[
          ["Wage", `$${p.wage}`],
          ["New containers", String(p.count)],
          ["Factory storage", `${B.plural(p.factorySpace, "free space")} (2 per factory)`],
        ]}
      />
      <ArrangeLots
        units={units}
        prices={FACTORY_LOT_PRICES}
        onChange={setUnits}
        label="Factory prices (new containers are marked)"
      />
    </Shell>
  );
}

// ---- Factory purchase ----

function FactoryPurchaseComposer({
  moves,
  me,
  seller: initial,
}: {
  moves: TurnMoves;
  me: PublicPlayer;
  seller?: number;
}) {
  const { nameOf } = useGame();
  const fp = moves.factoryPurchase;
  const [seller, setSeller] = useState<number>(initial ?? fp?.sellers[0]?.player ?? -1);
  const [bought, setBought] = useState<FactoryLots>(emptyLots(4));
  const [moved, setMoved] = useState<B.Unit[] | null>(null);
  const offer = fp?.sellers.find((s) => s.player === seller) ?? null;
  const units = moved ?? B.purchasePlacement(me, bought);
  const built = B.factoryPurchase(moves, me, seller, bought, units);
  if (!fp) return null;
  const cost = B.price(bought, FACTORY_LOT_PRICES);
  return (
    <Shell
      title="Buy from a factory"
      subtitle={`Room in your harbor: ${B.plural(fp.harborSpace, "container")}. Pay the owner the lot price.`}
      moves={moves}
      built={built}
      label={`Buy for $${cost}`}
      wide
    >
      <SellerTabs
        sellers={fp.sellers}
        value={seller}
        onChange={(s) => {
          setSeller(s);
          setBought(emptyLots(4));
          setMoved(null);
        }}
        label={(p) => `${poss(nameOf(p))} factory`}
      />
      {offer ? (
        <PickContainers
          lots={offer.lots.map((l) => ({
            lot: l.lot,
            price: l.price,
            title: `$${l.price}`,
            containers: l.containers,
          }))}
          picked={bought}
          onChange={(lot, color, delta) => {
            setBought(pickToggle(bought, lot, color, delta));
            setMoved(null);
          }}
          label="Pick containers"
        />
      ) : null}
      <Summary
        rows={[
          ["Price", `$${cost}`],
          ["Containers", String(sumCounts(totals(bought)))],
        ]}
      />
      {sumCounts(totals(bought)) > 0 ? (
        <ArrangeLots
          units={units}
          prices={HARBOR_LOT_PRICES}
          onChange={setMoved}
          label="Your harbor prices"
          testId="harbor-arrange"
        />
      ) : null}
    </Shell>
  );
}

function SellerTabs({
  sellers,
  value,
  onChange,
  label,
}: {
  sellers: readonly SellerOffer[];
  value: number;
  onChange: (p: number) => void;
  label: (p: number) => string;
}) {
  return (
    <div className="tabs" role="tablist">
      {sellers.map((s) => (
        <button
          key={s.player}
          type="button"
          role="tab"
          aria-selected={s.player === value}
          className={`tab${s.player === value ? " tab-on" : ""}`}
          onClick={() => onChange(s.player)}
          data-testid={`seller-${s.player}`}
        >
          {label(s.player)}
        </button>
      ))}
    </div>
  );
}

// ---- Harbor purchase ----

function HarborPicker({
  offer,
  bought,
  setBought,
}: {
  offer: SellerOffer;
  bought: HarborLots;
  setBought: (b: HarborLots) => void;
}) {
  return (
    <PickContainers
      lots={offer.lots.map((l) => ({
        lot: l.lot,
        price: l.price,
        title: `$${l.price}`,
        containers: l.containers,
      }))}
      picked={bought}
      onChange={(lot, color, delta) => setBought(pickToggle(bought, lot, color, delta))}
      label="Pick containers to load"
      testId="pick-harbor"
    />
  );
}

function BankPicker({
  bank,
  load,
  setLoad,
}: {
  bank: NonNullable<TurnMoves["bankLoad"]>;
  load: ColorCounts;
  setLoad: (load: ColorCounts) => void;
}) {
  return (
    <div className="load-pick">
      <div className="arrange-label">Load from your holding area (up to {bank.maxLoad})</div>
      <div className="load-rows">
        {COLORS.filter((c) => bank.holdingArea[c] > 0).map((c) => (
          <div key={c} className="load-row">
            <Box color={c} size={16} />
            <button
              type="button"
              className="step-btn"
              disabled={load[c] === 0}
              aria-label={`One ${c} less`}
              onClick={() => setLoad({ ...load, [c]: Math.max(0, load[c] - 1) })}
            >
              −
            </button>
            <span className="load-n" data-testid={`load-${c}`}>
              {load[c]} / {bank.holdingArea[c]}
            </span>
            <button
              type="button"
              className="step-btn"
              disabled={sumCounts(load) >= bank.maxLoad || load[c] >= bank.holdingArea[c]}
              aria-label={`One ${c} more`}
              onClick={() => setLoad({ ...load, [c]: Math.min(bank.holdingArea[c], load[c] + 1) })}
            >
              +
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function HarborPurchaseComposer({ moves }: { moves: TurnMoves }) {
  const { nameOf } = useGame();
  const hp = moves.harborPurchase;
  const [bought, setBought] = useState<HarborLots>(emptyLots(5));
  const [load, setLoad] = useState<ColorCounts>(emptyCounts());
  if (moves.bankLoad)
    return (
      <Shell
        title="Load at the Off-Shore Bank"
        subtitle="Loading while docked costs one action and no cash."
        moves={moves}
        built={B.loadBank(moves, load)}
        label="Load onto ship"
      >
        <BankPicker bank={moves.bankLoad} load={load} setLoad={setLoad} />
      </Shell>
    );
  const built = B.harborPurchase(moves, bought);
  if (!hp) return null;
  const cost = B.price(bought, HARBOR_LOT_PRICES);
  return (
    <Shell
      title={`Buy from ${poss(nameOf(hp.seller.player))} harbor`}
      subtitle={`Room on your ship: ${B.plural(hp.shipSpace, "container")}.`}
      moves={moves}
      built={built}
      label={`Load for $${cost}`}
    >
      <HarborPicker offer={hp.seller} bought={bought} setBought={setBought} />
      <Summary rows={[["Price", `$${cost}`]]} />
    </Shell>
  );
}

// ---- Sail ----

type Dest = "ocean" | "island" | "bank" | { harbor: number };

function destKey(d: Dest): string {
  return typeof d === "string" ? d : `harbor-${d.harbor}`;
}

function SailComposer({ moves, initial }: { moves: TurnMoves; initial?: Dest }) {
  const { nameOf, view, me } = useGame();
  const targets = B.sailTargets(moves);
  const [dest, setDest] = useState<Dest | null>(initial ?? targets[0] ?? null);
  const [bought, setBought] = useState<HarborLots>(emptyLots(5));
  const [load, setLoad] = useState<ColorCounts>(emptyCounts());
  const s = moves.sail;
  const cargo = sumCounts(view.players[me]?.ship.cargo ?? emptyCounts());
  const atSea = view.players[me]?.ship.location === "ocean";
  const built: B.Built =
    dest === null
      ? { ok: false, reason: "Choose a destination." }
      : dest === "ocean"
        ? B.sailOcean(moves)
        : dest === "island"
          ? B.sailIsland(moves)
          : dest === "bank"
            ? B.sailBank(moves, load)
            : B.sailHarbor(moves, dest.harbor, bought);
  const harborOffer =
    dest !== null && typeof dest === "object"
      ? s?.harbors.find((h) => h.player === dest.harbor)
      : undefined;
  const cost = B.price(bought, HARBOR_LOT_PRICES);
  const label =
    dest === null
      ? "Sail"
      : dest === "island"
        ? "Sail and open the auction"
        : typeof dest === "object" && cost > 0
          ? `Sail and buy for $${cost}`
          : "Sail";
  const name = (d: Dest) =>
    d === "ocean"
      ? "Open sea"
      : d === "island"
        ? "Container Island"
        : d === "bank"
          ? "Off-Shore Bank"
          : `${poss(nameOf(d.harbor))} harbor`;
  return (
    <Shell
      title="Sail"
      subtitle="Moving your ship takes one action."
      moves={moves}
      built={built}
      label={label}
      wide
    >
      <fieldset className="choice-row">
        <legend className="sr-only">Destination</legend>
        {targets.map((d) => (
          <button
            key={destKey(d)}
            type="button"
            className={`choice-card${dest !== null && destKey(d) === destKey(dest) ? " choice-on" : ""}`}
            aria-pressed={dest !== null && destKey(d) === destKey(dest)}
            data-testid={`sail-${destKey(d)}`}
            onClick={() => {
              setDest(d);
              setBought(emptyLots(5));
              setLoad(emptyCounts());
            }}
          >
            <span className="choice-name">{name(d)}</span>
          </button>
        ))}
        {atSea && !targets.includes("island") ? (
          <button type="button" className="choice-card" disabled data-testid="sail-island-off">
            <span>
              <span className="choice-name">Container Island</span>
              <span className="choice-why">Load cargo first</span>
            </span>
          </button>
        ) : null}
      </fieldset>
      {dest === "island" ? (
        <p className="hint">
          Your {B.plural(cargo, "container")} {cargo === 1 ? "goes" : "go"} up for a sealed-bid
          auction among the other players; your turn ends when it is settled.
        </p>
      ) : null}
      {dest === "bank" && s?.bank ? (
        s.bank.maxLoad > 0 ? (
          <BankPicker bank={s.bank} load={load} setLoad={setLoad} />
        ) : (
          <p className="hint">Nothing to load (empty holding area or full ship).</p>
        )
      ) : null}
      {harborOffer ? (
        harborOffer.lots.length > 0 && s && s.shipSpace > 0 ? (
          <>
            <p className="hint">
              On arrival you may buy from this harbor for free (no extra action).
            </p>
            <HarborPicker offer={harborOffer} bought={bought} setBought={setBought} />
            <Summary rows={[["Price", `$${cost}`]]} />
          </>
        ) : (
          <p className="hint">
            {s && s.shipSpace === 0
              ? "Your ship is full: nothing can be loaded there."
              : "Nothing to buy there right now."}
          </p>
        )
      ) : null}
    </Shell>
  );
}

// ---- Reprice ----

function RepriceComposer({
  moves,
  me,
  initial,
}: {
  moves: TurnMoves;
  me: PublicPlayer;
  initial?: "factory" | "harbor";
}) {
  const [district, setDistrict] = useState<"factory" | "harbor">(
    initial ?? (sumLots(me.harborLots) ? "harbor" : "factory"),
  );
  const [units, setUnits] = useState<B.Unit[]>(() =>
    B.unitsOf(district === "factory" ? me.factoryLots : me.harborLots),
  );
  const built = B.reprice(moves, me, district, units);
  return (
    <Shell
      title="Reprice"
      subtitle="Move containers between your price lots."
      moves={moves}
      built={built}
      label="Reprice"
      wide
    >
      <div className="tabs" role="tablist">
        {(["factory", "harbor"] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={d === district}
            className={`tab${d === district ? " tab-on" : ""}`}
            data-testid={`reprice-${d}`}
            onClick={() => {
              setDistrict(d);
              setUnits(B.unitsOf(d === "factory" ? me.factoryLots : me.harborLots));
            }}
          >
            {d === "factory" ? "Factory district" : "Harbor district"}
          </button>
        ))}
      </div>
      {units.length > 0 ? (
        <ArrangeLots
          key={district}
          units={units}
          prices={district === "factory" ? FACTORY_LOT_PRICES : HARBOR_LOT_PRICES}
          onChange={setUnits}
          label={district === "factory" ? "Factory prices" : "Harbor prices"}
        />
      ) : (
        <p className="hint">This district is empty.</p>
      )}
    </Shell>
  );
}

// ---- Call Bank ----

function lotKey(l: CallBankLot): string {
  return `${l.lotKind}-${l.lot}`;
}

function CallBankComposer({ moves, initial }: { moves: TurnMoves; initial?: string }) {
  const { nameOf } = useGame();
  const cb = moves.callBank;
  const [key, setKey] = useState<string>(initial ?? (cb?.lots[0] ? lotKey(cb.lots[0]) : ""));
  const lot = cb?.lots.find((l) => lotKey(l) === key) ?? null;
  const [cash, setCash] = useState<number>(lot?.minBid ?? 1);
  const [tile, setTile] = useState(B.emptyTile());
  const built: B.Built = !lot
    ? { ok: false, reason: "Choose a Bank lot." }
    : lot.lotKind === "container"
      ? B.callBankCash(moves, lot, cash)
      : B.callBankContainers(moves, lot, tile);
  const tileCount = sumCounts(totals([...tile.factory, ...tile.harbor]));
  if (!cb) return null;
  return (
    <Shell
      title="Call the Bank"
      subtitle="Start an auction on a Bank lot, or outbid its holder. You win it at the start of your next turn if nobody outbids you."
      moves={moves}
      built={built}
      label={lot?.lotKind === "cash" ? `Bid ${B.plural(tileCount, "container")}` : `Bid $${cash}`}
      wide
    >
      {(["container", "cash"] as const).map((kind) => (
        <fieldset key={kind} className="bank-row">
          <legend className="arrange-label">
            {kind === "container"
              ? "Container lots: bid cash, win the containers"
              : "Cash lots: bid containers, win the cash"}
          </legend>
          <div className="choice-row">
            {cb.lots
              .filter((l) => l.lotKind === kind)
              .map((l) => (
                <button
                  key={lotKey(l)}
                  type="button"
                  className={`choice-card bank-choice${lotKey(l) === key ? " choice-on" : ""}`}
                  aria-pressed={lotKey(l) === key}
                  data-testid={`bank-lot-${lotKey(l)}`}
                  onClick={() => {
                    setKey(lotKey(l));
                    setCash(l.minBid);
                    setTile(B.emptyTile());
                  }}
                >
                  <span className="choice-name">Lot {lotName(l.lot)}</span>
                  {l.lotKind === "container" ? (
                    <BoxPile counts={l.containers} size={12} />
                  ) : (
                    <span className="choice-cost">${l.cash}</span>
                  )}
                  <span className="choice-meta">
                    {l.holder === null
                      ? `open · min ${l.lotKind === "container" ? `$${l.minBid}` : B.plural(l.minBid, "container")}`
                      : `${nameOf(l.holder)} holds ${l.lotKind === "container" ? `$${l.currentBid}` : B.plural(l.currentBid ?? 0, "container")}`}
                  </span>
                </button>
              ))}
          </div>
        </fieldset>
      ))}
      {lot?.lotKind === "container" ? (
        <>
          <div className="arrange-label">Cash bid (at least ${lot.minBid})</div>
          <AmountInput
            value={cash}
            min={lot.minBid}
            max={moves.budget}
            cash={moves.cash}
            onChange={setCash}
            testId="bank-amount"
          />
          <p className="hint">
            Wins {countsText(lot.containers)} to your holding area at the Bank.
          </p>
        </>
      ) : lot?.lotKind === "cash" ? (
        <>
          <PickContainers
            lots={[
              ...cb.biddable.factory.map((c, i) => ({
                lot: i,
                price: FACTORY_LOT_PRICES[i] ?? null,
                title: `Factory $${FACTORY_LOT_PRICES[i]}`,
                containers: c,
              })),
            ].filter((l) => sumCounts(l.containers) > 0)}
            picked={tile.factory}
            onChange={(i, color, delta) =>
              setTile({ ...tile, factory: pickToggle(tile.factory, i, color, delta) })
            }
            label={`Bid containers (at least ${lot.minBid}) — from your factory…`}
            testId="bid-factory"
          />
          <PickContainers
            lots={cb.biddable.harbor
              .map((c, i) => ({
                lot: i,
                price: HARBOR_LOT_PRICES[i] ?? null,
                title: `Harbor $${HARBOR_LOT_PRICES[i]}`,
                containers: c,
              }))
              .filter((l) => sumCounts(l.containers) > 0)}
            picked={tile.harbor}
            onChange={(i, color, delta) =>
              setTile({ ...tile, harbor: pickToggle(tile.harbor, i, color, delta) })
            }
            label="…and from your harbor"
            testId="bid-harbor"
          />
          <p className="hint">
            Wins ${lot.cash}. Your containers wait on the bid tile; a reserve token keeps their
            space.
          </p>
        </>
      ) : null}
    </Shell>
  );
}

// ---- Loans ----

function LoanComposer({ moves }: { moves: TurnMoves }) {
  const { close } = usePlay();
  const [take, setTake] = useState(1);
  const [repay, setRepay] = useState(1);
  return (
    <Modal
      title="Loans"
      subtitle={`You hold ${B.plural(moves.loans.outstanding, "loan")} (at most 2). Each is $10 now, $1 interest per turn, −$11 at the end.`}
      onClose={close}
      footer={<CancelButton onClick={close} label="Done" />}
    >
      <div className="loan-grid">
        <div className="loan-box">
          <h3>Take</h3>
          {moves.takeLoan ? (
            <>
              <Stepper value={take} min={1} max={moves.takeLoan.max} onChange={setTake} />
              <Confirm
                built={B.takeLoan(moves, take)}
                label={`Take $${take * 10}`}
                decisionId={moves.decisionId}
                testId="take-loan"
              />
            </>
          ) : (
            <p className="muted">You are at the loan limit.</p>
          )}
        </div>
        <div className="loan-box">
          <h3>Repay</h3>
          {moves.repayLoan ? (
            <>
              <Stepper value={repay} min={1} max={moves.repayLoan.max} onChange={setRepay} />
              <Confirm
                built={B.repayLoan(moves, repay)}
                label={`Repay $${repay * 10}`}
                decisionId={moves.decisionId}
                testId="repay-loan"
              />
            </>
          ) : (
            <p className="muted">
              {B.repayLoan(moves, 1).ok ? "" : (B.repayLoan(moves, 1) as { reason: string }).reason}
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function Stepper({
  value,
  min,
  max,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="stepper">
      <button
        type="button"
        className="step-btn"
        onClick={() => onChange(Math.max(min, value - 1))}
        disabled={value <= min}
        aria-label="Fewer"
      >
        −
      </button>
      <span className="stepper-n">{value}</span>
      <button
        type="button"
        className="step-btn"
        onClick={() => onChange(Math.min(max, value + 1))}
        disabled={value >= max}
        aria-label="More"
      >
        +
      </button>
    </div>
  );
}

// ---- dispatch ----

export function TurnComposer({
  composer,
  moves,
  me,
}: {
  composer: Composer;
  moves: TurnMoves;
  me: PublicPlayer;
}) {
  // Remount a composer when its decision changes, so no stale selection survives a new move.
  const key = useMemo(
    () => `${moves.decisionId}-${JSON.stringify(composer)}`,
    [moves.decisionId, composer],
  );
  switch (composer.kind) {
    case "build":
      return <BuildComposer key={key} moves={moves} />;
    case "produce":
      return <ProduceComposer key={key} moves={moves} me={me} />;
    case "factoryPurchase":
      return (
        <FactoryPurchaseComposer
          key={key}
          moves={moves}
          me={me}
          {...(composer.seller !== undefined ? { seller: composer.seller } : {})}
        />
      );
    case "harborPurchase":
      return <HarborPurchaseComposer key={key} moves={moves} />;
    case "sail":
      return (
        <SailComposer
          key={key}
          moves={moves}
          {...(composer.to !== undefined ? { initial: composer.to } : {})}
        />
      );
    case "reprice":
      return (
        <RepriceComposer
          key={key}
          moves={moves}
          me={me}
          {...(composer.district ? { initial: composer.district } : {})}
        />
      );
    case "callBank":
      return (
        <CallBankComposer
          key={key}
          moves={moves}
          {...(composer.lot ? { initial: composer.lot } : {})}
        />
      );
    case "loan":
      return <LoanComposer key={key} moves={moves} />;
    case "decision":
      return null;
  }
}
