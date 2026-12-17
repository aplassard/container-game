// The engine's state, decision, choice and event types. Every value is plain JSON (no Map, Set,
// class instance or undefined), so a state survives JSON.stringify/parse unchanged and the server
// can persist and replay it.

export type Color = "red" | "yellow" | "green" | "blue" | "white";
/** A multiset of containers: how many of each colour. */
export type ColorCounts = Record<Color, number>;

/** Seat index 0..N-1. Turn order is seat order, starting at `firstPlayer` (pg. 6 clockwise). */
export type PlayerId = number;
export type PlayerCount = 3 | 4 | 5;
export type GameLength = "short" | "standard" | "extended";

export interface GameConfig {
  players: PlayerCount;
  length: GameLength;
  /**
   * Any safe integer; reduced to 32 bits for the PRNG. Secret during a game: setup is
   * deterministic from it, so it reveals every player's scoring card. It must never appear in a
   * player view, event, log line or API response (specs/README.md obligation 16).
   */
  seed: number;
}

/** Lot index i holds the containers priced FACTORY_LOT_PRICES[i] ($1..$4). */
export type FactoryLots = [ColorCounts, ColorCounts, ColorCounts, ColorCounts];
/** Lot index i holds the containers priced HARBOR_LOT_PRICES[i] ($2..$6). */
export type HarborLots = [ColorCounts, ColorCounts, ColorCounts, ColorCounts, ColorCounts];
export type District = "factory" | "harbor";

/** Bank lot index: 0 = lot I, 1 = lot II, 2 = lot III. */
export type BankLotIndex = 0 | 1 | 2;
export type Triple<T> = [T, T, T];

export type ShipLocation = "ocean" | "island" | "bank" | { harbor: PlayerId };

export interface Ship {
  location: ShipLocation;
  cargo: ColorCounts;
}

/**
 * Reserve tokens left in a player's districts by containers on the container bid tile, by the lot
 * each container came from (pg. 13, R-RULE-8f). They count against the district's storage limit,
 * and their positions are where an outbid return puts the containers back by default.
 */
export interface ReserveTokens {
  factory: [number, number, number, number];
  harbor: [number, number, number, number, number];
}

export interface PlayerState {
  id: PlayerId;
  /** Cash in hand. Excludes cash on a bid tile and delivery escrow (R-BANK-2, R-AUC-1). Secret. */
  cash: number;
  /** Id of the dealt final scoring card (SCORING_CARDS). Secret. */
  scoringCard: ScoringCardId;
  /** Factory colours in build order; slot i cost FACTORY_BUILD_COSTS[i]. */
  factories: Color[];
  warehouses: number;
  factoryLots: FactoryLots;
  harborLots: HarborLots;
  reserveTokens: ReserveTokens;
  ship: Ship;
  /** The player's holding area at the Off-Shore Bank (unlimited, R-RULE-9). */
  holdingArea: ColorCounts;
  /** The player's scoring area on Container Island. */
  scoringArea: ColorCounts;
  loans: number;
}

/**
 * The general supply. Containers, factories and warehouses are the counted-out supply for this
 * player count and length (pg. 2 #4); unused components are back in the box and not modelled.
 *
 * `cash` is a signed ledger, not a pile: the cash supply is unlimited (R-RULE-20), so it records
 * the net amount the supply has received minus the amount it has paid out since the game began.
 * It starts at 0 before setup, so after dealing the starting cash and the Bank cash lots it is
 * -(20N + 6), and the sum of all cash everywhere (see `totalCash`) is always exactly 0.
 */
export interface Supply {
  containers: ColorCounts;
  factories: ColorCounts;
  warehouses: number;
  cash: number;
}

/** Containers on the container bid tile, by origin district and origin lot (pg. 12-13). */
export interface TileContainers {
  factory: FactoryLots;
  harbor: HarborLots;
}

/**
 * An active Bank auction: an auction token on one lot and the matching bid tile with the current
 * high bid (pg. 12). A container lot takes the cash bid tile; a cash lot takes the container bid
 * tile (R-RULE-8i). The bid on the tile is escrow (R-BANK-2).
 */
export type BankAuction =
  | { lotKind: "container"; lot: BankLotIndex; holder: PlayerId; cash: number }
  | { lotKind: "cash"; lot: BankLotIndex; holder: PlayerId; containers: TileContainers };

export interface OffShoreBank {
  containerLots: Triple<ColorCounts>;
  cashLots: Triple<number>;
  /** Auction tokens not on a lot. Tokens on lots are `auctions.length`. */
  auctionTokens: number;
  auctions: BankAuction[];
}

/** Turn-start steps then actions (pg. 6, R-RULE-8e). */
export type TurnStep = "interest" | "bankAuctions" | "actions";

export interface TurnState {
  activePlayer: PlayerId;
  step: TurnStep;
  /** Regular actions taken this turn (at most ACTIONS_PER_TURN). */
  actionsUsed: number;
  produced: boolean;
  calledBank: boolean;
  /** Won a Bank auction at this turn's start: no Call Bank this turn (pg. 12). */
  wonBankAuction: boolean;
  /** The supply ran out of 2 colours this turn; the game ends after it (pg. 18, R-RULE-15). */
  gameEndTriggered: boolean;
}

export interface DeliveryBidder {
  player: PlayerId;
  /** Id of the bidder's `deliveryBid` decision. */
  bidDecision: number;
  /** Sealed initial bid; null until the bidder's decision is resolved. */
  bid: number | null;
  /**
   * Loans taken with the initial bid (R-AUC-6); 0 until it is placed. The loans themselves are
   * public at once (`loanTaken`, R-RULE-13); this record is for the reveal event.
   */
  bidLoans: number;
  /** Id of the bidder's `runoffBid` decision; null unless it is a runoff bidder. */
  runoffDecision: number | null;
  /** Sealed runoff addition; null unless the bidder is a runoff bidder and has resolved it. */
  runoffBid: number | null;
  /** Loans taken with the runoff bid; 0 until it is placed. Public at once, like bidLoans. */
  runoffLoans: number;
  /** Cash moved out of hand by the accepted bids: always bid + runoffBid (R-AUC-1). */
  escrow: number;
}

/**
 * A delivery auction in progress (pg. 15-16). The containers stay on the seller's ship until
 * settlement, and the auction ends with it: `delivery` is null outside an auction.
 *
 * - `bidding`: every opponent has an open `deliveryBid` decision until its `bid` is set.
 *   `runoffBidders` and `finalists` are empty.
 * - `runoff`: every bid is set and at least 2 bidders tied for the highest one. `runoffBidders`
 *   is exactly that tie (pg. 16, R-RULE-5c); each has an open `runoffBid` decision until its
 *   `runoffBid` is set. `finalists` is empty.
 * - `sellerDecision`: every bid (and every runoff bid) is set. `finalists` is exactly the bidders
 *   with the highest total (bid + runoffBid): one entry means the winner is known; several mean
 *   the runoff left a tie and the seller picks among them. `runoffBidders` is empty when there
 *   was no runoff, in which case `finalists` has one entry.
 */
export interface DeliveryAuctionState {
  seller: PlayerId;
  // `bidders` is in turn order after the seller, the order its decisions were issued in.
  phase: "bidding" | "runoff" | "sellerDecision";
  bidders: DeliveryBidder[];
  /** Bidders who took part in the runoff, in turn order after the seller; empty if none (yet). */
  runoffBidders: PlayerId[];
  /** Bidders with the highest total, in turn order after the seller; set only in `sellerDecision`. */
  finalists: PlayerId[];
  /**
   * The open `roundClose` decision of the sealed round that is open now (the bids, or the
   * runoff): the round closes when it is resolved, at the round's fixed close time, never when its
   * last bid is in (R-AUC-7, owner decision 2026-11-18). Null in `sellerDecision`, and in an
   * auction that `GameState.closeOnLastBid` opened (games saved before that decision).
   */
  closeDecision: number | null;
}

/** Where a default seizes a container from (pg. 17); the order is `SEIZURE_ORDER`. */
export type SeizureLocation = "scoringArea" | "ship" | "holdingArea" | "harbor" | "factory";

export interface DecisionBase {
  /** Unique and monotonic, never reused (R-PROTO-1). */
  id: number;
  /** The one player who may resolve it. */
  player: PlayerId;
}

/** One move of the active player: an action, a free action, or ending the turn. */
export interface TurnDecision extends DecisionBase {
  kind: "turn";
}
/** An opponent's sealed delivery bid (R-AUC-1, R-RULE-28). */
export interface DeliveryBidDecision extends DecisionBase {
  kind: "deliveryBid";
}
/** A tied bidder's sealed runoff addition (pg. 16, R-RULE-5c). */
export interface RunoffBidDecision extends DecisionBase {
  kind: "runoffBid";
}
/** The delivering player accepts (picking among finalists) or buys out (R-RULE-5d). */
export interface SellerDecision extends DecisionBase {
  kind: "sellerDecision";
}
/**
 * The fixed close of a sealed round (the bids, or the runoff; R-AUC-7, owner decision
 * 2026-11-18). Opened with the round's bid decisions and owned by the seller, but no one submits
 * it: the server resolves it with its default (`{ kind: "roundClose" }`) when the round's bid
 * window ends, after the round's missed bids. It is legal only once every bid of its round is
 * resolved. Not listed in any view's `decisions` or `waitingFor`.
 */
export interface RoundCloseDecision extends DecisionBase {
  kind: "roundClose";
}
/**
 * After an outbid on the container bid tile, the containers have already gone back to their origin
 * lots (`returned`); the outbid player may re-place exactly these within their origin districts
 * (pg. 13, R-RULE-8f). Resolving with the same placement changes nothing (the timeout default).
 */
export interface ReturnPlacementDecision extends DecisionBase {
  kind: "returnPlacement";
  returned: TileContainers;
}
/**
 * In a default, the player on the defaulter's right (the previous seat, R-RULE-1) picks the seized
 * containers (R-RULE-12c). The defaulter is the active player, in the interest step, at the loan
 * limit (R-RULE-12a). `locations` is the location of each seized container in order: each is the
 * first location in pg. 17 order (`SEIZURE_ORDER`) still holding a seizable container after the
 * earlier seizures. It depends only on counts, so the engine knows it in advance.
 */
export interface SeizureDecision extends DecisionBase {
  kind: "seizure";
  defaulter: PlayerId;
  locations: SeizureLocation[];
}
/**
 * The Bank auction winner orders the containers of its bid into the Bank container lots (pg. 15,
 * R-RULE-8g). The containers are those on the container bid tile the owner holds; they stay there
 * until this is resolved. Open at the owner's turn start (step `bankAuctions`) or at game end.
 */
export interface BankPlacementDecision extends DecisionBase {
  kind: "bankPlacement";
}

export type Decision =
  | TurnDecision
  | DeliveryBidDecision
  | RunoffBidDecision
  | SellerDecision
  | RoundCloseDecision
  | ReturnPlacementDecision
  | SeizureDecision
  | BankPlacementDecision;
export type DecisionKind = Decision["kind"];

/**
 * Loans taken before the payment or bid in the same choice (R-AUC-6, R-RULE-23). The field exists
 * only on choices that pay or bid (Build, Produce, Factory and Harbor Purchase, the anchor
 * purchase of a Sail, Call Bank with cash, and the auction choices); on any other choice it is an
 * unexpected field. Omitted means 0.
 */
export interface WithLoans {
  loans?: number;
}

export type BuildChoice =
  | ({ kind: "build"; building: "factory"; color: Color } & WithLoans)
  | ({ kind: "build"; building: "warehouse" } & WithLoans);
/** Produce: the colours produced and the full new factory district arrangement (pg. 8-9). */
export interface ProduceChoice extends WithLoans {
  kind: "produce";
  colors: Color[];
  factoryLots: FactoryLots;
}
/** Buy from one opponent's factory lots; `harborLots` is the full new harbor arrangement (pg. 9). */
export interface FactoryPurchaseChoice extends WithLoans {
  kind: "factoryPurchase";
  from: PlayerId;
  bought: FactoryLots;
  harborLots: HarborLots;
}
/** Buy at an opponent's harbor or load from your own Bank holding area (v9 pg. 10). */
export type HarborPurchaseChoice =
  | ({ kind: "harborPurchase"; bought: HarborLots } & WithLoans)
  | { kind: "harborPurchase"; load: ColorCounts };
/** The optional free Harbor Purchase on arrival at an opponent's harbor (pg. 11). */
export interface AnchorPurchase extends WithLoans {
  bought: HarborLots;
}
export type SailChoice =
  | { kind: "sail"; to: "ocean" }
  /** Opens the delivery auction (pg. 15); illegal with an empty ship (R-RULE-4). */
  | { kind: "sail"; to: "island" }
  /** Loads containers from the holding area on arrival (pg. 11, R-RULE-9); omitted loads nothing. */
  | { kind: "sail"; to: "bank"; load?: ColorCounts }
  | { kind: "sail"; to: { harbor: PlayerId }; purchase?: AnchorPurchase };
export type RepriceChoice =
  | { kind: "reprice"; district: "factory"; lots: FactoryLots }
  | { kind: "reprice"; district: "harbor"; lots: HarborLots };
/**
 * Start an auction on a lot or outbid the current holder there (pg. 12-13). A container lot takes a
 * cash bid; a cash lot takes containers from the factory and/or harbor districts, by origin lot.
 */
export type CallBankChoice =
  | ({ kind: "callBank"; lotKind: "container"; lot: BankLotIndex; cash: number } & WithLoans)
  | { kind: "callBank"; lotKind: "cash"; lot: BankLotIndex; containers: TileContainers };
export interface TakeLoanChoice {
  kind: "takeLoan";
  count: number;
}
export interface RepayLoanChoice {
  kind: "repayLoan";
  count: number;
}
/** Ends the turn (R-RULE-25). A turn-move timeout applies this and the server records it as a pass. */
export interface EndTurnChoice {
  kind: "endTurn";
}

export type TurnChoice =
  | BuildChoice
  | ProduceChoice
  | FactoryPurchaseChoice
  | HarborPurchaseChoice
  | SailChoice
  | RepriceChoice
  | CallBankChoice
  | TakeLoanChoice
  | RepayLoanChoice
  | EndTurnChoice;

export interface DeliveryBidChoice extends WithLoans {
  kind: "deliveryBid";
  amount: number;
}
export interface RunoffBidChoice extends WithLoans {
  kind: "runoffBid";
  amount: number;
}
export type SellerChoice =
  /**
   * `winner` is required only while finalists are still tied after the runoff (pg. 16). Loans
   * may be taken with either action (pg. 16 "at any time … even during delivery auctions",
   * R-AUC-6); they are taken before settlement.
   */
  | ({ kind: "seller"; action: "accept"; winner?: PlayerId } & WithLoans)
  | ({ kind: "seller"; action: "buyout" } & WithLoans);
/** Closes a sealed round at its fixed time: the only choice of a `roundClose` decision. */
export interface RoundCloseChoice {
  kind: "roundClose";
}
/** Where the returned containers go, by lot, within their origin districts. */
export interface ReturnPlacementChoice {
  kind: "returnPlacement";
  placement: TileContainers;
}
/**
 * One seized container: its colour, and its lot when taken from the harbor or factory district.
 * `lot` is null for the scoring area, ship and holding area; in a choice it may also be omitted
 * there, which parses to null. A harbor or factory seizure must name its lot.
 */
export interface SeizedContainer {
  color: Color;
  lot: number | null;
}
/** A seized container and where it was taken from. */
export interface SeizedFrom extends SeizedContainer {
  location: SeizureLocation;
}
/** One container paid into a Bank container lot. */
export interface ContainerPlacement {
  color: Color;
  lot: BankLotIndex;
}
/**
 * The containers seized, one per location in the decision (`containers[i]` from `locations[i]`;
 * `lot` is the district lot index in the harbor or factory district and null elsewhere), and the
 * order in which they are paid into the Bank container lots (a permutation of their colours).
 */
export interface SeizureChoice {
  kind: "seizure";
  containers: SeizedContainer[];
  paymentOrder: Color[];
}
/** The order in which the paid containers go into the Bank lots, from lot I, skipping token lots. */
export interface BankPlacementChoice {
  kind: "bankPlacement";
  paymentOrder: Color[];
}

export type Choice =
  | TurnChoice
  | DeliveryBidChoice
  | RunoffBidChoice
  | SellerChoice
  | RoundCloseChoice
  | ReturnPlacementChoice
  | SeizureChoice
  | BankPlacementChoice;

/** The choices that resolve each decision kind. */
export interface ChoiceByDecisionKind {
  turn: TurnChoice;
  deliveryBid: DeliveryBidChoice;
  runoffBid: RunoffBidChoice;
  sellerDecision: SellerChoice;
  roundClose: RoundCloseChoice;
  returnPlacement: ReturnPlacementChoice;
  seizure: SeizureChoice;
  bankPlacement: BankPlacementChoice;
}

/**
 * Who may see an event: everyone, or one player only (R-RULE-13, R-AUC-7).
 *
 * Rule for every event: an event visible `{ to: "all" }` never contains a player's cash in hand,
 * scoring card, or an unrevealed delivery or runoff bid or escrow amount (specs/README.md
 * obligation 8). Such values go only in events visible to the one player they belong to. That is
 * why `decisionResolved` carries no choice: what a choice did is told by the events that follow
 * it, each with its own visibility.
 *
 * Sealed rounds: resolving a `deliveryBid` or `runoffBid` decision emits no event visible to
 * anyone but the bidder; the round's `roundClose` decision closes it at a fixed time with the
 * reveal event (`bidsRevealed` / `runoffRevealed`), so the other seats cannot tell who has bid,
 * the bidders included (R-AUC-7, owner decision 2026-11-18). The one exception is a `loanTaken`
 * for loans taken with the bid: loan cards are public at once (R-RULE-13, owner decision
 * 2026-11-18).
 */
export type Visibility = { to: "all" } | { to: "player"; player: PlayerId };

/**
 * What happened, for the event log, the UI animations and the agents' context. Besides the two
 * decision events, every state change has a semantic event. Cash transfers (wages, prices, build
 * costs) are public at the table (R-RULE-13); cash-in-hand totals are not.
 */
export type GameEventBody =
  | { type: "decisionOpened"; decision: Decision }
  | { type: "decisionResolved"; decisionId: number; player: PlayerId }
  | { type: "turnStarted"; player: PlayerId }
  | { type: "turnEnded"; player: PlayerId; actionsUsed: number }
  /** Build paid `cost` to the supply (pg. 8). */
  | { type: "built"; player: PlayerId; building: "factory"; color: Color; cost: number }
  | { type: "built"; player: PlayerId; building: "warehouse"; cost: number }
  /** Union wages, paid to the player on the right (pg. 8, R-RULE-1). */
  | { type: "wagePaid"; from: PlayerId; to: PlayerId; amount: number }
  /** Containers taken from the supply and the new factory district arrangement (pg. 8). */
  | { type: "produced"; player: PlayerId; colors: Color[]; factoryLots: FactoryLots }
  | {
      type: "factoryPurchased";
      buyer: PlayerId;
      seller: PlayerId;
      bought: FactoryLots;
      price: number;
      harborLots: HarborLots;
    }
  /** `anchor`: taken as the free anchor action of a Sail (pg. 11), not as a regular action. */
  | {
      type: "harborPurchased";
      buyer: PlayerId;
      seller: PlayerId;
      bought: HarborLots;
      price: number;
      anchor: boolean;
    }
  | { type: "repriced"; player: PlayerId; district: "factory"; lots: FactoryLots }
  | { type: "repriced"; player: PlayerId; district: "harbor"; lots: HarborLots }
  | { type: "sailed"; player: PlayerId; from: ShipLocation; to: ShipLocation }
  /** Loaded from the holding area at the Off-Shore Bank (pg. 10-11, R-RULE-9). */
  | { type: "loaded"; player: PlayerId; containers: ColorCounts }
  /**
   * Loans taken: $10 each from the supply (pg. 16). `forced`: taken in the interest step because
   * the player could not pay interest (pg. 17, R-RULE-12a). Loan cards are public (R-RULE-13),
   * at once, loans taken with a sealed bid or runoff bid included (owner decision 2026-11-18).
   */
  | { type: "loanTaken"; player: PlayerId; count: number; forced: boolean }
  /** Loans repaid: $10 each from hand to the supply (pg. 17). */
  | { type: "loanRepaid"; player: PlayerId; count: number }
  /** Interest paid as one payment to the Bank cash lots: `lots[i]` dollars went to lot i (pg. 14, 17). */
  | { type: "interestPaid"; player: PlayerId; amount: number; lots: Triple<number> }
  /** The player could not pay `unpaid` dollars of interest at the loan limit (pg. 17, R-RULE-12a). */
  | { type: "defaulted"; player: PlayerId; unpaid: number }
  /**
   * The Bank seized the defaulter's containers (pg. 17): `containers` in seizure order, then paid
   * them into the Bank container lots as one payment (`placements`, in payment order). `decidedBy`
   * is the player on the defaulter's right (R-RULE-12c), also when nothing was left to decide.
   */
  | {
      type: "containersSeized";
      player: PlayerId;
      decidedBy: PlayerId;
      containers: SeizedFrom[];
      placements: ContainerPlacement[];
    }
  /** Unpaid interest with no container left to seize is forgiven for this turn (pg. 17). */
  | { type: "interestForgiven"; player: PlayerId; amount: number }
  /**
   * Call Bank started an auction: the token is on the lot and the opening bid on the tile
   * (pg. 12). Bank bids are public: cash bids are face up, container bids sit on the tile
   * (R-RULE-13).
   */
  | { type: "auctionStarted"; player: PlayerId; auction: BankAuction }
  /**
   * Call Bank outbid `previous.holder` on the same lot (pg. 12-13). Their bid went back at once:
   * cash to their hand, containers to the lots they came from (reserve tokens removed); a
   * container return is followed by their `returnPlacement` decision.
   */
  | { type: "outbid"; player: PlayerId; auction: BankAuction; previous: BankAuction }
  /** The outbid player re-placed the returned containers within their districts (pg. 13). */
  | { type: "returnPlaced"; player: PlayerId; placement: TileContainers }
  /**
   * A Bank auction won (pg. 14): at the holder's turn start, or at game end (`atGameEnd`, pg. 18).
   * `paid` is the bid as paid into the Bank lots (dollars per cash lot, or each container's lot);
   * `won` is what was collected: a container lot's containers (to the holding area) or a cash
   * lot's cash (to the hand).
   */
  | {
      type: "auctionWon";
      player: PlayerId;
      lotKind: "container";
      lot: BankLotIndex;
      bid: number;
      paid: Triple<number>;
      won: ColorCounts;
      atGameEnd: boolean;
    }
  | {
      type: "auctionWon";
      player: PlayerId;
      lotKind: "cash";
      lot: BankLotIndex;
      bid: TileContainers;
      paid: ContainerPlacement[];
      won: number;
      atGameEnd: boolean;
    }
  /**
   * The ship arrived at Container Island and the delivery auction of all its cargo began
   * (pg. 15, R-RULE-27): every opponent in `bidders` (turn order after the seller) now has an
   * open sealed `deliveryBid` decision (R-RULE-28).
   */
  | { type: "deliveryStarted"; seller: PlayerId; cargo: ColorCounts; bidders: PlayerId[] }
  /**
   * Private to `player`: it has made its sealed initial bid. Whether a bidder has bid is not
   * shown to the other seats until the round closes (R-AUC-7, owner decision 2026-11-18).
   */
  | { type: "bidPlaced"; player: PlayerId }
  /** Private to `player`: it has made its sealed runoff bid (R-AUC-7). */
  | { type: "runoffBidPlaced"; player: PlayerId }
  /**
   * Private to `player`: its own accepted sealed amount, moved from hand into escrow (R-AUC-1).
   * Never public: other parties learn amounts only from the reveal events.
   */
  | { type: "bidEscrowed"; player: PlayerId; round: "initial" | "runoff"; amount: number }
  /**
   * The bidding round closed: every initial bid, in turn order after the seller (pg. 15), with
   * the loans taken with it (R-AUC-6; those were public at once, as `loanTaken`).
   */
  | {
      type: "bidsRevealed";
      seller: PlayerId;
      bids: { player: PlayerId; amount: number; loans: number }[];
    }
  /** The bidders tied for the highest bid hold the one runoff (pg. 16, R-RULE-5c). */
  | { type: "runoffStarted"; seller: PlayerId; players: PlayerId[] }
  /**
   * The runoff closed: each runoff bid, the loans taken with it, and the bidder's new total
   * (pg. 16).
   */
  | {
      type: "runoffRevealed";
      seller: PlayerId;
      bids: { player: PlayerId; amount: number; loans: number; total: number }[];
    }
  /**
   * The seller accepted the winner's total (`price`): the escrow went to the seller with an equal
   * `subsidy` from the supply, and the cargo to the winner's scoring area (pg. 15-16). `refunds`
   * are the other bidders' escrows returned to their hands.
   */
  | {
      type: "deliverySettled";
      action: "accept";
      seller: PlayerId;
      winner: PlayerId;
      price: number;
      subsidy: number;
      containers: ColorCounts;
      to: PlayerId;
      refunds: { player: PlayerId; amount: number }[];
    }
  /**
   * The seller bought the auction out: `price` (the winning total) paid into the Bank cash lots,
   * `paid[i]` dollars to lot i (pg. 14, 16; R-BANK-1), and the cargo to the seller's own scoring
   * area. Every bidder's escrow was returned (`refunds`).
   */
  | {
      type: "deliverySettled";
      action: "buyout";
      seller: PlayerId;
      price: number;
      paid: Triple<number>;
      containers: ColorCounts;
      to: PlayerId;
      refunds: { player: PlayerId; amount: number }[];
    }
  /** The supply ran out of a second colour; the game ends after this turn (pg. 18). */
  | { type: "gameEndTriggered"; player: PlayerId; emptyColors: Color[] }
  /**
   * The game is over (pg. 18): the game-end sequence is complete and nothing is open. `reason` says
   * why it ended. `scores` is the final scoring (`finalScores`), so the event log alone can show
   * the final scoring screen. It is the one public event that carries cash-in-hand totals and
   * scoring cards: both are revealed at the game end (pg. 18, R-RULE-13, R-RULE-14).
   */
  | {
      type: "gameFinished";
      reason: GameEndReason;
      /**
       * Only with reason `idleSeats`: the idle seats the end ignored, in seat order (R-RULE-37).
       */
      idle?: PlayerId[];
      scores: Scores;
    };

/**
 * Why the game ended: `supplyExhausted`, the supply ran out of 2 colours and the triggering turn
 * was completed (pg. 18, R-RULE-15); `deadEconomy`, no player could ever again act toward that end
 * (R-RULE-36), so the game ended at once; `idleSeats`, no player still playing could (the idle
 * seats, which had stopped taking their turns, aside: R-RULE-37), so the game ended at once too.
 */
export type GameEndReason = "supplyExhausted" | "deadEconomy" | "idleSeats";

/**
 * Who resolved a decision: its owner (`player`), or the server when the decision's deadline
 * passed, with the decision's default (`timeout`, R-PROTO-3).
 */
export type ResolvedBy = "player" | "timeout";

/**
 * Which seats are still taking their turns (R-RULE-37), from who resolved each decision (see
 * `resolve`'s `by`). Part of the replayed state, so a replay of the resolution log rebuilds it;
 * nothing here depends on a clock.
 */
export interface Liveness {
  /**
   * By seat: how many of the seat's own turns in a row, its latest ones, it missed: it resolved
   * none of the turn's decisions itself, so the turn ended by a timeout. Any decision the seat
   * resolves itself, in its turn or not, sets it back to 0. Idle from IDLE_AFTER_MISSED_TURNS on.
   */
  missedTurns: number[];
  /** Whether the active player has resolved a decision of the current turn itself. */
  activeResolved: boolean;
}

export type GameEvent = GameEventBody & { visibility: Visibility };

/** mulberry32 state: one unsigned 32-bit integer. */
export type PrngState = number;

/**
 * `playing`: turns are being taken. `ending`: the game-end sequence (pg. 18, R-RULE-15) is
 * resolving active Bank auctions, so only `bankPlacement` decisions are open. `finished`: final
 * scoring is done and nothing is open.
 */
export type GamePhase = "playing" | "ending" | "finished";

export interface GameState {
  config: GameConfig;
  phase: GamePhase;
  /** Indexed by seat: players[i].id === i. */
  players: PlayerState[];
  firstPlayer: PlayerId;
  supply: Supply;
  bank: OffShoreBank;
  turn: TurnState;
  delivery: DeliveryAuctionState | null;
  /**
   * Only in games saved before the owner's decision of 2026-11-18 (R-AUC-7), set by the server
   * while it replays them: delivery auctions opened while it is set have no `roundClose`
   * decision, and each of their sealed rounds closes when its last bid is resolved. Absent in
   * every game created since (`createGame` never sets it).
   */
  closeOnLastBid?: true;
  /**
   * Not in any view: only the idle seats of a game that ended for them are made public (the
   * `gameFinished` event's `idle`).
   */
  liveness: Liveness;
  /**
   * Only in games saved before the owner's decision of 2026-11-21 (R-RULE-37), set by the server
   * while it replays them: while it is set, idle seats count as any other in the dead-economy end,
   * as they did when those resolutions were made. Absent in every game created since.
   */
  idleSeatsPlayOn?: true;
  openDecisions: Decision[];
  /** The id the next decision gets; ids are never reused (R-PROTO-1). */
  nextDecisionId: number;
  /**
   * Secret, like `config.seed`: with it, future draws can be predicted. It must never appear in a
   * player view, event, log line or API response (specs/README.md obligation 16).
   */
  prng: PrngState;
}

export type ScoringCardId = 1 | 2 | 3 | 4 | 5;

export interface ScoringCard {
  id: ScoringCardId;
  ten: Color;
  /** Scores $10 each if the scoring area held all 5 colours before the discard, else $5 (pg. 18). */
  twoValue: Color;
  six: Color;
  four: Color;
  two: Color;
}

// Final scoring (pg. 18-19, R-RULE-14). See scoring.ts.

/** The rows of a scoring card, top to bottom: $10, the two-value colour, $6, $4, $2 (pg. 18). */
export type ScoringRow = "ten" | "twoValue" | "six" | "four" | "two";

/**
 * Why the discarded colour was discarded (pg. 18 step 1, R-RULE-14):
 * - `mostCommon`: it was the one most common colour;
 * - `twoValueTied`: the two-value colour was tied for most common, so it must be discarded;
 * - `lowestValue`: several colours tied without the two-value colour; the player's free choice is
 *   made automatically as the tied colour with the lowest card value, which maximises the score
 *   (R-RULE-14).
 */
export type DiscardReason = "mostCommon" | "twoValueTied" | "lowestValue";

export interface Discard {
  color: Color;
  /** Containers of `color` returned to the supply; they score $0. */
  count: number;
  /** Every colour tied for most common, `color` included, in colour order. */
  tied: Color[];
  reason: DiscardReason;
  /** True when the player had a choice (a tie without the two-value colour) and the engine made it. */
  automatic: boolean;
}

/** One row of the player's scoring card applied to the scoring area after the discard. */
export interface IslandRow {
  row: ScoringRow;
  color: Color;
  /** Containers of `color` scored (0 for the discarded colour). */
  count: number;
  /** Value per container: the row's value; for the two-value row $10 or $5 (pg. 18). */
  value: number;
  total: number;
}

export interface IslandScore {
  /** The scoring area at the game end, before the discard. */
  containers: ColorCounts;
  /** The scoring area held at least 1 container of every colour before the discard (pg. 18). */
  allColors: boolean;
  /** Null when the scoring area is empty (R-RULE-14). */
  discard: Discard | null;
  /** The five card rows in card order. */
  rows: IslandRow[];
  total: number;
}

export interface LeftoverLine {
  count: number;
  /** Per container, any colour (pg. 18 step 3). */
  value: number;
  total: number;
}

export interface LeftoverScore {
  ship: LeftoverLine;
  holdingArea: LeftoverLine;
  harbor: LeftoverLine;
  factory: LeftoverLine;
  total: number;
}

export interface LoanScore {
  count: number;
  /** Each outstanding loan costs $10 plus $1 interest (pg. 18 step 4). */
  perLoan: number;
  /** Zero or negative. */
  total: number;
}

export interface PlayerScore {
  player: PlayerId;
  /** The player's scoring card, revealed at the game end (pg. 18). */
  card: ScoringCard;
  /** Cash in hand at the game end. */
  cash: number;
  island: IslandScore;
  leftovers: LeftoverScore;
  loans: LoanScore;
  /** cash + island.total + leftovers.total + loans.total; may be negative (R-RULE-14). */
  total: number;
  /** Containers left in the factory district: the tiebreak (pg. 18 step 5). */
  factoryContainers: number;
  /**
   * 1 for the winner(s). Players share a rank only when tied on total and on factory containers:
   * that is a shared victory for rank 1 (pg. 18 step 5).
   */
  rank: number;
}

export interface Scores {
  /** By seat: players[i].player === i. */
  players: PlayerScore[];
  /** Seats from first place to last; equal ranks in seat order. */
  ranking: PlayerId[];
  /** Every player of rank 1: more than one is a shared victory. */
  winners: PlayerId[];
}
