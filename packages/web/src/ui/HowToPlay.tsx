// A short reminder of how a turn works, in our own words, in a drawer from the side.

import { useEffect, useRef, useState } from "react";

export function HowToPlay() {
  const [open, setOpen] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={() => setOpen(true)}
        data-testid="how-to-play"
      >
        How to play
      </button>
      {open ? (
        <div className="drawer-scrim" onClick={() => setOpen(false)} aria-hidden="true" />
      ) : null}
      {open ? (
        <aside className="drawer" aria-label="How to play" data-testid="how-to-play-drawer">
          <header className="drawer-head">
            <h2>How to play</h2>
            <button
              type="button"
              className="icon-btn"
              ref={close}
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              ×
            </button>
          </header>
          <p>
            You run a shipping company. Make containers, sell them to the other players, ship them
            to Container Island and get the most money by the end.
          </p>
          <h3>Your turn: two actions</h3>
          <ul>
            <li>
              <b>Build</b> a factory (a new colour you can make) or a warehouse (more room in your
              harbor).
            </li>
            <li>
              <b>Produce</b>: pay a small wage to another player and make one container per factory,
              priced $1–$4 in your factory.
            </li>
            <li>
              <b>Buy from a factory</b>: pay another player's prices and put the containers in your
              harbor at $2–$6 for others to buy.
            </li>
            <li>
              <b>Sail</b> to another harbor to load what it sells, to the Bank, or to Container
              Island to auction your cargo. You can load your Bank winnings on arrival for free or
              use one action to load while docked. Neither costs cash.
            </li>
            <li>
              <b>Call the Bank</b> to bid on one of its lots; <b>reprice</b> your lots when stock
              sits unsold.
            </li>
          </ul>
          <h3>Delivery auctions</h3>
          <p>
            The other players seal a bid for your cargo. You either sell to the best bid — and the
            Bank pays you the same again — or pay that amount to keep the cargo yourself.
          </p>
          <h3>Scoring</h3>
          <p>
            Your secret card values each colour on your island. The colour you hold most of is
            discarded first; the $10/$5 colour is worth $10 only with all five colours. Leftover
            containers score a little, every unpaid loan costs $11. Cash counts too.
          </p>
          <p className="muted">Loans ($10 each, at most two) are free actions.</p>
        </aside>
      ) : null}
    </>
  );
}
