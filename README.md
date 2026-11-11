# container-game
Let's play container

A digital version of the board game *Container* (2024 edition): one human in
a browser plays against 2–4 LLM agents. Formal specs come first; the game
code arrives in later pull requests.

## Model checking

The protocol and the auction rules are specified in TLA+ under
[`specs/`](specs/README.md) and checked with TLC:

```sh
scripts/tlc.sh                                   # needs Java 17+; downloads the pinned TLC jar
TLA_JAR=/path/to/tla2tools.jar scripts/tlc.sh    # or use an existing jar
```

What is checked:

- **ActionSubmit**: decisions are applied at most once, in order, and only
  by their owner, even with a lossy, duplicating network and crashing
  agents. When every player has a deadline, every decision resolves and the
  game progresses with only the server's timer assumed fair. A dedicated
  config shows that a player without a deadline (the human, by default) can
  make the game wait.
- **DeliveryAuction** (3 and 4 players): money and containers are
  conserved, bids are escrowed and never disclosed while their bidding round
  is open, settlement is correct, and every auction resolves.
- **BankAuction** (3–5 players): conservation, interest, forced loans and
  default, reserve tokens and storage limits, the minimum raise, the
  auction-token lot freeze, the auction limits per player count, the win at
  the holder's own turn start, and every auction resolving even in a game
  that never ends.

CI runs the same script on every pull request. Counterexamples found along
the way are in [`docs/SPEC_NOTES.md`](docs/SPEC_NOTES.md), and rule
interpretations are in [`docs/RULINGS.md`](docs/RULINGS.md).
