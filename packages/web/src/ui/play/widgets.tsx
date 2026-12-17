// Shared controls for composing choices: the modal shell, an arrangement editor for priced lots,
// a container picker for purchases and bids, an amount input for bids, and the loan note.

import type { Color, ColorCounts } from "@container/engine";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Built, Unit } from "../../game/choices.js";
import { COLORS } from "../../game/counts.js";
import { Box } from "../Box.js";
import { usePlay } from "./context.js";

/**
 * The controls Tab can reach inside `root`, in document order: not disabled, not hidden (the
 * `hidden` attribute, `aria-hidden`, `inert`, or `display: none` / `visibility: hidden`). Uses only
 * attributes and computed styles, not layout, so it works the same in jsdom.
 */
export function tabbables(root: HTMLElement): HTMLElement[] {
  const all = root.querySelectorAll<HTMLElement>(
    "button, input, select, textarea, a[href], [tabindex]:not([tabindex='-1'])",
  );
  return [...all].filter((el) => {
    if ((el as HTMLButtonElement).disabled || el.tabIndex < 0) return false;
    if (el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
    if (typeof getComputedStyle !== "function") return true;
    if (getComputedStyle(el).visibility === "hidden") return false;
    for (let n: HTMLElement | null = el; n && n !== root.parentElement; n = n.parentElement) {
      if (getComputedStyle(n).display === "none") return false;
    }
    return true;
  });
}

export function Modal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  wide,
  testId,
}: {
  title: string;
  subtitle?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  onClose?: () => void;
  wide?: boolean;
  testId?: string;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const { error } = usePlay();
  // The latest onClose, so the effect below runs once per dialog (focus is set on open only).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>("[data-autofocus], button:not([disabled]), input");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && closeRef.current) {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !el) return;
      // Keep Tab inside the dialog.
      const items = tabbables(el);
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (!firstItem || !lastItem) return;
      const active = document.activeElement;
      if (e.shiftKey && (active === firstItem || !el.contains(active))) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && (active === lastItem || !el.contains(active))) {
        e.preventDefault();
        firstItem.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="modal-scrim">
      <div
        className={`modal${wide ? " modal-wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        ref={ref}
        data-testid="composer"
      >
        <header className="modal-head">
          <div>
            <h2 className="modal-title" id={`${id}-t`}>
              {title}
            </h2>
            {subtitle ? <div className="modal-sub">{subtitle}</div> : null}
          </div>
          {onClose ? (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              ×
            </button>
          ) : null}
        </header>
        <div className="modal-body" data-testid={testId ?? "composer-body"}>
          {children}
        </div>
        {error ? (
          <div className="modal-error" role="alert" data-testid="composer-error">
            {error}
          </div>
        ) : null}
        <footer className="modal-foot">{footer}</footer>
      </div>
    </div>
  );
}

/** The confirm button: disabled with the builder's reason until the choice is legal. */
export function Confirm({
  built,
  label,
  decisionId,
  testId,
  secondary = false,
}: {
  built: Built;
  label: string;
  decisionId: number;
  testId?: string;
  /** The less likely of two options: outlined instead of filled. */
  secondary?: boolean;
}) {
  const { send, busy, clearError } = usePlay();
  const key = built.ok ? JSON.stringify(built.choice) : built.reason;
  const firstKey = useRef(key);
  useEffect(() => {
    // A rejection is about the choice that was sent: clear it once the selection changes.
    if (key !== firstKey.current) clearError();
  }, [key, clearError]);
  return (
    <div className="confirm">
      {!built.ok ? <span className="confirm-why">{built.reason}</span> : null}
      <button
        type="button"
        className={`btn ${secondary ? "btn-outline" : "btn-primary"}`}
        disabled={!built.ok || busy}
        data-testid={testId ?? "confirm"}
        data-decision={decisionId}
        onClick={() => {
          if (built.ok) void send(decisionId, built.choice);
        }}
      >
        {busy ? "Sending…" : label}
      </button>
    </div>
  );
}

export function CancelButton({
  onClick,
  label = "Cancel",
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button type="button" className="btn btn-ghost" onClick={onClick}>
      {label}
    </button>
  );
}

/**
 * Arrange containers over priced lots: pick a container, then the lot it goes to. Arrow keys on a
 * focused container move it one lot cheaper or dearer.
 */
export function ArrangeLots({
  units,
  prices,
  onChange,
  label,
  testId = "arrange",
  freshTag = "new",
}: {
  units: readonly Unit[];
  prices: readonly number[];
  onChange: (units: Unit[]) => void;
  label: string;
  testId?: string;
  /** The little tag on the containers this choice places ("new", "back", …). */
  freshTag?: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  // A drop can arrive before React renders again after dragstart.
  const dragging = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const endDrag = () => {
    dragging.current = null;
    setOver(null);
  };
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<number | null>(null);
  const move = (i: number, lot: number) => {
    const next = units.map((u, k) =>
      k === i ? { ...u, lot: Math.max(0, Math.min(prices.length - 1, lot)) } : u,
    );
    onChange(next);
  };
  // A container moved with the arrow keys is drawn in another lot: keep the focus on it.
  useEffect(() => {
    if (refocus.current === null) return;
    const i = refocus.current;
    refocus.current = null;
    root.current?.querySelector<HTMLElement>(`[data-unit="${i}"]`)?.focus();
  });
  return (
    <div className="arrange" data-testid={testId} ref={root}>
      <div className="arrange-label">{label}</div>
      <div
        className="arrange-lots"
        style={{ gridTemplateColumns: `repeat(${prices.length}, minmax(0, 1fr))` }}
      >
        {prices.map((price, lot) => (
          <fieldset
            key={price}
            aria-label={`$${price} lot`}
            className={`arrange-lot${over === lot ? " arrange-over" : ""}`}
            onDragOver={(e) => {
              if (dragging.current === null) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setOver(lot);
            }}
            onDragLeave={(e) => {
              if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
                setOver(null);
            }}
            onDrop={(e) => {
              if (dragging.current === null) return;
              e.preventDefault();
              move(dragging.current, lot);
              endDrag();
            }}
          >
            <button
              type="button"
              className={`arrange-target${selected !== null ? " arrange-target-live" : ""}`}
              onClick={() => {
                if (selected !== null) {
                  move(selected, lot);
                  setSelected(null);
                }
              }}
              disabled={selected === null}
              data-testid={`${testId}-lot-${lot}`}
              aria-label={`Move the selected container to the $${price} lot`}
            >
              ${price}
            </button>
            <div className="arrange-units">
              {units.map((u, i) =>
                u.lot === lot ? (
                  <button
                    // biome-ignore lint/suspicious/noArrayIndexKey: units are positional
                    key={i}
                    type="button"
                    className={`unit${u.fresh ? " unit-fresh" : ""}${selected === i ? " unit-selected" : ""}`}
                    aria-pressed={selected === i}
                    aria-label={`${u.color} container${u.fresh ? " (new)" : ""} at $${price}; arrow keys move it`}
                    data-testid={`${testId}-unit-${i}`}
                    data-tag={u.fresh ? freshTag : undefined}
                    data-unit={i}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", u.color);
                      setSelected(null);
                      dragging.current = i;
                    }}
                    onDragEnd={endDrag}
                    onClick={() => setSelected(selected === i ? null : i)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        refocus.current = i;
                        move(i, u.lot - 1);
                      } else if (e.key === "ArrowRight") {
                        e.preventDefault();
                        refocus.current = i;
                        move(i, u.lot + 1);
                      }
                    }}
                  >
                    <Box color={u.color} size={16} />
                  </button>
                ) : null,
              )}
            </div>
          </fieldset>
        ))}
      </div>
      <p className="hint">
        Drag a container to a price lot, select it and click a price, or use the arrow keys.
      </p>
    </div>
  );
}

export interface PickUnit {
  color: Color;
  lot: number;
  price: number;
}

/** Pick containers from priced lots (purchases, container bids). */
export function PickContainers({
  lots,
  picked,
  onChange,
  testId = "pick",
  label,
}: {
  lots: { lot: number; price: number | null; title: string; containers: ColorCounts }[];
  picked: readonly ColorCounts[];
  onChange: (lot: number, color: Color, delta: 1 | -1) => void;
  testId?: string;
  label?: string;
}) {
  return (
    <div className="pick" data-testid={testId}>
      {label ? <div className="arrange-label">{label}</div> : null}
      <div className="pick-lots">
        {lots.map((l) => {
          const boxes: { color: Color; on: boolean; key: string }[] = [];
          for (const color of COLORS) {
            const chosen = picked[l.lot]?.[color] ?? 0;
            for (let i = 0; i < l.containers[color]; i++) {
              boxes.push({ color, on: i < chosen, key: `${color}${i}` });
            }
          }
          return (
            <div key={`${l.title}-${l.lot}`} className="pick-lot">
              <div className="pick-title">{l.title}</div>
              <div className="pick-boxes">
                {boxes.map((b) => (
                  <button
                    key={b.key}
                    type="button"
                    className={`unit${b.on ? " unit-picked" : ""}`}
                    aria-pressed={b.on}
                    aria-label={`${b.color} container${l.price !== null ? ` at $${l.price}` : ""}`}
                    data-testid={`${testId}-${l.lot}-${b.key}`}
                    onClick={() => onChange(l.lot, b.color, b.on ? -1 : 1)}
                  >
                    <Box color={b.color} size={16} />
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A dollar amount: stepper, slider and quick picks. */
export function AmountInput({
  value,
  min,
  max,
  cash,
  onChange,
  testId = "amount",
}: {
  value: number;
  min: number;
  max: number;
  cash: number;
  onChange: (n: number) => void;
  testId?: string;
}) {
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const id = useId();
  // What is being typed: committed when it is a number in range, clamped on blur.
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="amount" data-testid={testId}>
      <div className="amount-row">
        <button
          type="button"
          className="step-btn"
          onClick={() => onChange(clamp(value - 1))}
          disabled={value <= min}
          aria-label="One dollar less"
        >
          −
        </button>
        <label className="amount-value" htmlFor={id}>
          $
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={text ?? String(value)}
            onChange={(e) => {
              const raw = e.currentTarget.value;
              setText(raw);
              const n = Number(raw);
              if (raw !== "" && Number.isInteger(n) && n >= min && n <= max) onChange(n);
            }}
            onBlur={() => {
              if (text !== null) onChange(clamp(Number(text) || 0));
              setText(null);
            }}
            data-testid={`${testId}-input`}
          />
        </label>
        <button
          type="button"
          className="step-btn"
          onClick={() => onChange(clamp(value + 1))}
          disabled={value >= max}
          aria-label="One dollar more"
        >
          +
        </button>
      </div>
      <input
        className="amount-slider"
        type="range"
        min={min}
        max={Math.max(min, max)}
        value={value}
        onChange={(e) => onChange(clamp(Number(e.currentTarget.value)))}
        aria-label="Amount"
      />
      <div className="chips">
        <button type="button" className="chip" onClick={() => onChange(clamp(min))}>
          ${min}
        </button>
        {cash > min && cash < max ? (
          <button type="button" className="chip" onClick={() => onChange(clamp(cash))}>
            All cash ${cash}
          </button>
        ) : null}
        <button type="button" className="chip" onClick={() => onChange(clamp(max))}>
          Max ${max}
        </button>
      </div>
    </div>
  );
}

/**
 * "Takes a $10 loan" made explicit, with the cost of carrying it. `sealed`: the choice is a sealed
 * bid, whose loans are public at once while the amount stays sealed, so the others can tell that
 * the player has bid (owner decision 2026-11-18, R-AUC-7).
 */
export function LoanNote({ loans, sealed = false }: { loans: number; sealed?: boolean }) {
  if (loans <= 0) return null;
  return (
    <p className="loan-note" data-testid="loan-note">
      <span className="loan-card">$10</span> Takes {loans === 1 ? "a loan" : `${loans} loans`}: +$
      {loans * 10} now, ${loans} interest at the start of each of your turns, −$11 each at the end
      if not repaid.
      {sealed ? (
        <>
          {" "}
          Everyone sees {loans === 1 ? "the loan" : "the loans"} at once, so the others can tell you
          have bid; your amount stays sealed.
        </>
      ) : null}
    </p>
  );
}

export function Summary({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="summary">
      {rows.map(([k, v]) => (
        <div key={k} className="summary-row">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
