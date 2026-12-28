var e=`"use strict";
const colors = ["red", "yellow", "green", "blue", "white"];

// Row by card ID, columns in engine color order. Five marks the variable row.
const cards = [
  [6, 2, 5, 4, 10], [5, 4, 10, 6, 2], [2, 5, 4, 10, 6],
  [10, 6, 2, 5, 4], [4, 10, 6, 2, 5]
];
const zero = () => ({red: 0, yellow: 0, green: 0, blue: 0, white: 0});
const blanks = n => Array.from({length: n}, zero);
const count = obj => colors.reduce((n, c) => n+obj[c], 0);
const total = lots => lots.reduce((n, l) => n+count(l), 0);
const plus = (a, b) => {
  const r = zero();
  for (const c of colors) r[c] = a[c]+b[c];
  return r;
};
const merge = lots => lots.reduce(plus, zero());
const clamp = (x, a, b) => Math.max(a, Math.min(x, b));
const loans = (cost, cash) => Math.max(0, Math.ceil((cost-cash)/10));

function pay(choice, cost, cash) {
  if (cost > cash) choice.loans = loans(cost, cash);
  return choice;
}

// The variable row is first in the discard order on a tie. Its bonus
// applies only if it survives and the island had all colors.

function island(a, card) {
  let highest = 0, discard = 20, score = 0, full = true, bonus = 0;
  for (let i = 0; i < 5; i++) {
    const n = a[colors[i]], v = card[i];
    if (!n) full = false;
    if (v === 5) bonus = 5*n;
    score += n*v;
    if (n > highest) {
      highest = n;
      discard = v === 5 ? 0 : v;
    }
    else if (n === highest) discard = Math.min(discard, v === 5 ? 0: v);
  }
  return score-highest*(discard || 5)+(discard && full ? bonus: 0);
}

// Smooth discontinuous marginal values over ten possible future additions.
// Fade the smoothing as the two most depleted supplies run out.

function value(a, card, early) {
  const exact = island(a, card);
  if (!early) return exact;
  let future = 0;
  const b = {...a};
  for (let i = 0; i < 5; i++) {
    const c = colors[i], d = colors[(i+1)%5], e = colors[(i+3)%5];
    b[c]++; b[d]++;
    future += island(b, card);
    b[e]++;
    future += island(b, card);
    b[c]--; b[d]--; b[e]--;
  }
  return exact*(1-early)+early*future/10;
}

let balances, bids, trades, lastCargo, lastId = -1, islands;

// The public cash ledger uses actual settled amounts, so refunded bids
// need no separate entry. Keep islands in event order for bid inference.

function observe(t) {
  if (!balances || t.decision.id <= lastId) {
    balances = [20, 20, 20, 20];
    bids = balances.map(() => ({sum: 0, expected: 0, evidence: [0, 0, 0, 0, 0]}));
    trades = {n: 0, sum: 0, factory: [], harbor: []};
    lastCargo = null;
    islands = blanks(4);
  }
  lastId = t.decision.id;
  for (const e of t.history) {
    const p = e.player;
    switch (e.type) {
      case "built": balances[p] -= e.cost; break;
      case "wagePaid": balances[e.from] -= e.amount; balances[e.to] += e.amount; break;
      case "factoryPurchased":
      case "harborPurchased": {
        const history = e.type === "factoryPurchased"?trades.factory: trades.harbor;
        history.push(e.price/total(e.bought));
        if (history.length > 12) history.shift();
        balances[e.buyer] -= e.price;
        balances[e.seller] += e.price;
        break;
      }
      case "loanTaken": balances[p] += e.count*10; break;
      case "loanRepaid": balances[p] -= e.count*10; break;
      case "containersSeized":
        for (const box of e.containers) if (box.location === "scoringArea") islands[p][box.color]--;
        break;
      case "interestPaid": balances[p] -= e.amount; break;
      case "outbid":
        if (e.previous.lotKind === "container") balances[e.previous.holder] += e.previous.cash;
        // Fall through to record the new bid.
      case "auctionStarted":
        if (e.auction.lotKind === "container") balances[p] -= e.auction.cash;
        break;
      case "auctionWon": if (e.lotKind === "cash") balances[p] += e.won; break;
      case "deliveryStarted": lastCargo = e.cargo; break;
      case "bidsRevealed":
        if (lastCargo) for (const b of e.bids) {
          const info = bids[b.player];
          const area = islands[b.player];
          const next = plus(area, lastCargo);
          const values = cards.map(c => value(next, c, .55)-value(area, c, .55));
          const avg = values.reduce((a, x) => a+x, 0)/5;
          const rate = clamp((info.sum+10)/(info.expected+21), .26, .8);
          const noise = 1.7+count(lastCargo)*.85;
          for (let j = 0; j < 5; j++) {
            const error = (Math.max(0, values[j])*rate-b.amount)/noise;
            info.evidence[j] -= Math.log(1+error*error)*.8;
          }
          info.expected += Math.max(0, avg);
          info.sum += b.amount;
        }
        break;
      case "deliverySettled":
        islands[e.to] = plus(islands[e.to], e.containers);
        if (e.action === "accept") {
          balances[e.seller] += 2*e.price; balances[e.to] -= e.price;
        } else balances[e.seller] -= e.price;
        trades.n += count(e.containers); trades.sum += e.price;
        break;
    }
  }
}

function decide(t) {
  observe(t);
  const {view: v, decision: {kind, moves: m}}=t;
  const me = v.you.player, self = v.players[me], others = v.players.filter(p => p.id !== me);
  if (kind === "bankPlacement" || kind === "returnPlacement" || kind === "seizure") return t.defaultChoice;
  const card = cards[v.you.scoringCard.id-1], area = self.scoringArea;
  const supply = v.supply.containers, remaining = colors.map(c => supply[c]).sort((a, b) => a-b);
  const distance = remaining[0]+remaining[1];
  const early = clamp((distance-1)/10, 0, 1)*0.68;
  const base = value(area, card, early);
  const gain = cargo => value(plus(area, cargo), card, early)-base;
  const cash = m.cash, budget = cash+10*(2-self.loans);
  // Enumerate the 24 possible deals to the other three players.
  const weights = others.map(() => [0, 0, 0, 0, 0]);
  let sum = 0;
  for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) for (let c = 0; c < 5; c++) {
    if (a === b || b === c || c === a || cards[a] === card || cards[b] === card || cards[c] === card) continue;
    const w = Math.exp(Math.max(-300, bids[others[0].id].evidence[a]+bids[others[1].id].evidence[b]+bids[others[2].id].evidence[c]));
    weights[0][a] += w; weights[1][b] += w; weights[2][c] += w; sum += w;
  }
  for (const row of weights) for (let i = 0; i < 5; i++) row[i] /= sum;
  const scores = v.players.map(p => {
    const raw = (p.id === me ? v.you.cash: balances[p.id])-11*p.loans+3*count(p.ship.cargo)+2*total(p.harborLots)+3*count(p.holdingArea);
    if (p.id === me) return raw+island(area, card);
    const weightsForPlayer = weights[others.indexOf(p)];
    return raw+cards.reduce((s, c, i) => s+weightsForPlayer[i]*island(p.scoringArea, c), 0);
  });
  for (const auction of v.bank.auctions) {
    if (auction.lotKind === "cash") scores[auction.holder] += v.bank.cashLots[auction.lot];
    else scores[auction.holder] += 3*count(v.bank.containerLots[auction.lot]);
  }
  const strength = p => scores[p.id];
  const leader = Math.max(...others.map(strength));
  const margin = score => score-leader;
  const opponentData = others.map((p, i) => {
    const info = bids[p.id];
    const rate = clamp((info.sum+10)/(info.expected+21), .2, .85);
    const limit = Math.max(0, balances[p.id]+10*(2-p.loans));
    const old = cards.map(c => value(p.scoringArea, c, early));
    return {p, rate, limit, old, weights: weights[i]};
  });
  // Predict the high bid from opponents' value distributions, their
  // past spending relative to value, and their available credit.
  function predict(cargo, skip) {
    const n = count(cargo);
    const forecasts = [];
    for (const data of opponentData) {
      const {p, old, weights, rate, limit}=data;
      if (p.id === skip) continue;
      const next = plus(p.scoringArea, cargo);
      let mean = 0, second = 0, gross = 0;
      for (let j = 0; j < 5; j++) {
        if (!weights[j]) continue;
        const delta = value(next, cards[j], early)-old[j];
        const bid = clamp(delta*rate, 0, limit);
        mean += weights[j]*bid;
        gross += weights[j]*delta;
        second += weights[j]*bid*bid;
      }
      const variance = second-mean*mean+.6*n+.16*mean*mean;
      forecasts.push({mean, variance, gross, id: p.id});
    }
    forecasts.sort((a, b) => b.mean-a.mean);
    const top = forecasts[0], runner = forecasts[1];
    const spread = Math.sqrt(top.variance+runner.variance);
    const high = top.mean+.4*Math.max(0, spread-top.mean+runner.mean);
    return {high, top, spread};
  }
  if (kind === "sellerDecision") {
    // A sale earns twice the price. Keeping the cargo costs that
    // price, so its island gain must cover three times the price.
    const price = m.price;
    const extra = gain(m.cargo)-3*price;
    const winner = m.finalists.slice().sort((a, b) => scores[a]-scores[b])[0];
    const rival = predict(m.cargo).top;
    const denial = clamp((rival.gross-price)*.18, -1, 4);
    const buyCost = loans(price, cash)*(1+early*6);
    if (m.buyout && v.turn.gameEndTriggered) {
      // Compare final margins including the winner's change in island score.
      const raw = scores[me]-3*count(m.cargo);
      const purchaseMargin = margin(raw+gain(m.cargo)-price-buyCost);
      const winnerData = opponentData.find(d => d.p.id === winner);
      const newArea = plus(winnerData.p.scoringArea, m.cargo);
      const winnerGain = cards.reduce((acc, c, i) => acc+winnerData.weights[i]*(island(newArea, c)-winnerData.old[i]), 0);
      const competitor = Math.max(...others.map(p => scores[p.id]+(p.id === winner ? winnerGain-price: 0)));
      const saleMargin = raw+price*2-competitor;
      if (purchaseMargin > saleMargin) return pay({kind: "seller", action: "buyout"}, price, cash);
    } else if (m.buyout && extra+denial > buyCost-0.5)
      return pay({kind: "seller", action: "buyout"}, price, cash);
    return m.accept.winnerRequired ? {kind: "seller", action: "accept", winner}: {kind: "seller", action: "accept"};
  }
  if (kind === "deliveryBid" || kind === "runoffBid") {
    const previous = m.tiedAt || 0, n = count(m.cargo);
    const worth = gain(m.cargo);
    let target = worth*(kind === "runoffBid" ? .59 : .435);
    if (!count(area)) target = Math.max(target, n*1.4);
    const {high, spread}=predict(m.cargo, m.seller);
    const sellerScore = scores[m.seller]-3*n;
    const aim = high+Math.min(1, .26*spread);
    const late = clamp((5-distance)/4, 0, 1);
    const risk = clamp((sellerScore-leader+12)/20, 0, 1);
    const limit = worth*(.58+late*.21-.1*risk);
    const push = clamp((worth-aim*1.6)/8, 0, 1);
    if (kind === "deliveryBid") {
      target = .52*target+.48*Math.min(Math.max(aim, 1.1*n), limit);
      if (push > 0) target += push*.35*(limit-target);
      if (aim > limit+2 && late < .5) target *= .85;
    } else target = Math.min(worth*(.64+.2*late), Math.max(target, previous+1));
    if (distance <= 2) target = worth*(kind === "runoffBid" ? .82 : .68);
    if (v.turn.gameEndTriggered) {
      const needed = Math.max(0, leader-scores[me]);
      const cap = Math.min(worth-needed+1, (worth+scores[me]-sellerScore+1)/3);
      target = Math.min(target, Math.max(0, cap));
    }
    if (cash < target-previous && distance > 2) {
      target = Math.min(target, Math.max(cash+previous, worth*.46-1));
    }
    const amount = clamp(Math.round(target)-previous, 0, m.maxAmount);
    return pay({kind, amount}, amount, cash);
  }
  if (kind !== "turn") return t.defaultChoice;
  if (m.repayLoan && (cash >= 18 || distance <= 1 || v.turn.gameEndTriggered)) return {kind: "repayLoan", count: 1};
  if (!m.actionsLeft) return t.defaultChoice;
  const cargo = self.ship.cargo, size = count(cargo), holding = count(self.holdingArea);
  const f = total(self.factoryLots), h = total(self.harborLots), factories = self.factories.length;
  const factorySupply = others.reduce((n, p) => n+total(p.factoryLots), 0);
  const harborSupply = others.reduce((n, p) => n+total(p.harborLots), 0);
  let choice = t.defaultChoice, best = 0;
  function offer(score, move) {
    if (score > best) {
      choice = move;
      best = score;
    }
  }
  const ending = v.turn.gameEndTriggered;
  // Compare the opportunity cost of using an action across the three
  // markets. Delivery estimates combine the table and bidder models.
  const market = (trades.sum+22)/(trades.n+8);
  const late = distance <= 2;
  const rivals = others.filter(p => p.factories.some(c => supply[c] === 1));
  const urgent = late && (rivals.length > 0 || distance === 0);
  const price = clamp(market*2-0.65, 3.4, 5.6);
  const avgSale = (history, initial) => (history.reduce((a, b) => a+b, 0)+initial*4)/(history.length+4);
  const factoryPrice = avgSale(trades.factory, 2.6);
  const harborPrice = avgSale(trades.harbor, 4.2);
  const rivalsBelowThree = others.reduce((n, p) => n+total(p.factoryLots.slice(0, 2)), 0);
  const rivalsBelowFive = others.reduce((n, p) => n+total(p.harborLots.slice(0, 3)), 0);
  const cache = new Map();
  const loadValue = c => {
    const key = colors.map(k => c[k]).join("");
    if (cache.has(key)) return cache.get(key);
    const n = count(c);
    if (!n) return 0;
    const diversity = colors.filter(k => c[k]).length;
    const bid = market*n+0.65*(diversity-n*.55)-.55;
    const expected = predict(c).high;
    const sale = bid*.55+expected*.45;
    const result = Math.max(2*sale, gain(c)-sale);
    cache.set(key, result);
    return result;
  };
  if (m.produce?.count) {
    for (const set of m.produce.sets) {
      const end = colors.filter(c => supply[c] === 0 || supply[c] === 1 && set.includes(c)).length >= 2;
      const stock = merge(self.factoryLots);
      for (const c of set) stock[c]++;
      const ask = rivalsBelowThree >= 3 || factorySupply >= 7 ||
        (factorySupply >= 4 && factoryPrice < 2.55) ? 2 : 3;
      const lots = blanks(4);
      lots[ask-1] = stock;
      let priority = set.length*(ask-.45)-.75+.65*(f === 0);
      if (f >= factories) priority *= .8;
      if (end) {
        const finalScore = strength(self)-1+Math.min(self.loans, Math.floor((cash-1)/10));
        const ahead = margin(finalScore) >= -1;
        const possibleDelivery = size && m.actionsLeft === 2 && self.ship.location === "ocean";
        const canImprove = possibleDelivery && margin(finalScore+loadValue(cargo)-3*size) >= -2;
        priority = ahead || canImprove ? 40: 0;
      }
      offer(priority, pay({kind: "produce", colors: set, factoryLots: lots}, 1, cash));
    }
  }
  if (!ending && distance > 4 && m.build.factory && factories < 2) {
    for (const c of m.build.factory.colors) {
      const competing = others.filter(p => p.factories.includes(c)).length;
      const priority = 6.4+.13*supply[c]-.4*competing-.35*f;
      offer(priority, pay({kind: "build", building: "factory", color: c}, m.build.factory.cost, cash));
    }
  }
  if (!ending && distance > 5 && m.build.warehouse && self.warehouses < 2) {
    const priority = 3.6+.25*Math.min(6, factorySupply)-.2*harborSupply;
    offer(priority, pay({kind: "build", building: "warehouse"}, m.build.warehouse.cost, cash));
  }
  if (m.factoryPurchase && !ending && !urgent) {
    for (const seller of m.factoryPurchase.sellers) {
      const bought = blanks(4), stock = merge(self.harborLots);
      let cost = 0, n = 0;
      const ask = (harborPrice >= 4.55 || price >= 4.95) && rivalsBelowFive < 2 ? 5: 4;
      for (const l of seller.lots) {
        if (l.price >= ask) continue;
        for (const c of colors) {
          const take = Math.min(l.containers[c], m.factoryPurchase.harborSpace-n, Math.floor((budget-cost)/l.price));
          bought[l.lot][c] = take;
          n += take; cost += l.price*take; stock[c] += take;
        }
      }
      if (!n) continue;
      const lots = blanks(5); lots[ask-2] = stock;
      const profit = n*ask-cost;
      offer(profit-.06*n+.5*h-.5*loans(cost, cash)-.2*rivalsBelowFive, pay({kind: "factoryPurchase", from: seller.player, bought, harborLots: lots}, cost, cash));
    }
  }
  if (m.callBank) {
    // A raise just before the old holder's turn leaves fewer seats
    // with a chance to outbid us.
    for (const l of m.callBank.lots) {
      if (l.lotKind === "container") {
        const n = count(l.containers);
        if (!n) continue;
        const worth = Math.max(n*3, loadValue(l.containers)-2);
        const profit = worth-l.minBid;
        const timeLeft = l.holder === null ? 3: (l.holder-me+3)%4;
        const chance = clamp(1-.19*timeLeft, .4, 1);
        if (profit > 0) offer(profit*(l.holder === null ? .72 : .4)*chance, pay({kind: "callBank", lotKind: "container", lot: l.lot, cash: l.minBid}, l.minBid, cash));
      } else{
        const bid = {factory: blanks(4), harbor: blanks(5)};
        let need = l.minBid;
        for (let i = 3; i >= 0; i--) for (const c of colors) {
          const take = Math.min(need, self.factoryLots[i][c]);
          bid.factory[i][c] = take; need -= take;
        }
        if (!need) offer(l.cash-l.minBid*(f >= self.factoryStorage ? 1.45: 2.1), {kind: "callBank", lotKind: "cash", lot: l.lot, containers: bid});
      }
    }
  }
  const ocean = self.ship.location === "ocean";
  const load = m.sail?.bank || m.bankLoad;
  if (load && holding) {
    const add = zero();
    let n = 0;
    for (const c of colors) {
      add[c] = Math.min(load.holdingArea[c], load.maxLoad-n); n += add[c];
    }
    if (n && !ending) offer((loadValue(plus(cargo, add))-loadValue(cargo)-3*n)/2.5+1.5,
      ocean ? {kind: "sail", to: "bank", load: add}: {kind: "harborPurchase", load: add});
  }
  const sellers = m.sail?.harbors || (m.harborPurchase ? [m.harborPurchase.seller]: []);
  for (const seller of sellers) {
    // Score each distinct affordable subset, including a partial purchase.
    const items = [];
    for (const l of seller.lots) for (const c of colors) {
      if (l.containers[c]) items.push({c, lot: l.lot, price: l.price, num: l.containers[c]});
    }
    const add = zero(), bought = blanks(5);
    const oldValue = loadValue(cargo);
    function subsets(index, n, cost) {
      if (n > 0) {
        const gross = loadValue(plus(cargo, add))-oldValue;
        const priority = (gross-cost-.7*loans(cost, cash))/(ocean ? 4: 1.9)-.2*n;
        if (priority > best) {
          const purchase = pay({bought: bought.map(l => ({...l}))}, cost, cash);
          offer(priority, ocean ? {kind: "sail", to: {harbor: seller.player}, purchase}: {kind: "harborPurchase", ...purchase});
        }
      }
      for (let j = index; j < items.length; j++) {
        const item = items[j];
        const max = Math.min(item.num, 5-size-n, Math.floor((budget-cost)/item.price));
        for (let k = 1; k <= max; k++) {
          add[item.c] += k;
          bought[item.lot][item.c] = k;
          subsets(j+1, n+k, cost+k*item.price);
          add[item.c] -= k;
        }
        bought[item.lot][item.c] = 0;
      }
    }
    if (!ending && !urgent) subsets(0, 0, 0);
  }
  if (m.sail?.ocean && !ending) offer(size ? 2.6+.85*size: 1, {kind: "sail", to: "ocean"});
  if (m.sail?.island) {
    const change = loadValue(cargo)-3*size;
    const priority = change*.45+size*.55+(m.actionsLeft === 1 ? 1: -1)+(late ? 4: 0);
    if (!ending || change > 0 || strength(self) < leader) offer(priority, {kind: "sail", to: "island"});
  }
  if (best === 0 && !ending && m.produce?.count && distance > 2) {
    const set = m.produce.sets[0], stock = merge(self.factoryLots);
    for (const c of set) stock[c]++;
    const lots = blanks(4); lots[1] = stock;
    return pay({kind: "produce", colors: set, factoryLots: lots}, 1, cash);
  }
  if (best === 0 && !ending && h && total(self.harborLots.slice(3))) {
    const lots = blanks(5); lots[2] = merge(self.harborLots);
    return {kind: "reprice", district: "harbor", lots};
  }
  if (best === 0 && !ending && f && total(self.factoryLots.slice(2))) {
    const lots = blanks(4); lots[1] = merge(self.factoryLots);
    return {kind: "reprice", district: "factory", lots};
  }
  return choice;
}
`;export{e as default};