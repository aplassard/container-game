var e=`"use strict";

var COLORS = ["red", "yellow", "green", "blue", "white"];
var turnSerial = 0;

function nsum(c) {
  var n = 0, i;
  for (i = 0; i < COLORS.length; i++) n += c[COLORS[i]] || 0;
  return n;
}
function emptyCounts() {
  return {red:0, yellow:0, green:0, blue:0, white:0};
}
function copyCounts(c) {
  var r = emptyCounts(), i;
  for (i = 0; i < COLORS.length; i++) r[COLORS[i]] = c[COLORS[i]] || 0;
  return r;
}
function addCounts(a, b) {
  var r = copyCounts(a), i;
  for (i = 0; i < COLORS.length; i++) r[COLORS[i]] += b[COLORS[i]] || 0;
  return r;
}
function lots(n) {
  var r = [], i;
  for (i = 0; i < n; i++) r.push(emptyCounts());
  return r;
}
function allLots(ls) {
  var r = emptyCounts(), i;
  for (i = 0; i < ls.length; i++) r = addCounts(r, ls[i]);
  return r;
}
function cardValues(card, full) {
  var v = {};
  v[card.ten] = 10;
  v[card.twoValue] = full ? 10 : 5;
  v[card.six] = 6;
  v[card.four] = 4;
  v[card.two] = 2;
  return v;
}
function islandScore(counts, card) {
  var total = nsum(counts), i, mx = -1, tied = [], discard;
  if (!total) return 0;
  var full = true;
  for (i = 0; i < COLORS.length; i++) {
    if (!(counts[COLORS[i]] || 0)) full = false;
    if ((counts[COLORS[i]] || 0) > mx) mx = counts[COLORS[i]] || 0;
  }
  for (i = 0; i < COLORS.length; i++) if ((counts[COLORS[i]] || 0) === mx) tied.push(COLORS[i]);
  if (tied.indexOf(card.twoValue) >= 0) discard = card.twoValue;
  else {
    var vv = cardValues(card, full), low = 999;
    for (i = 0; i < tied.length; i++) if (vv[tied[i]] < low) { low = vv[tied[i]]; discard = tied[i]; }
  }
  var vals = cardValues(card, full), score = 0;
  for (i = 0; i < COLORS.length; i++) if (COLORS[i] !== discard) score += (counts[COLORS[i]] || 0) * vals[COLORS[i]];
  return score;
}
function cargoValue(view, cargo) {
  var base = view.players[view.you.player].scoringArea;
  return islandScore(addCounts(base, cargo), view.you.scoringCard) - islandScore(base, view.you.scoringCard);
}
function strategicValue(view, cargo) {
  var me = view.players[view.you.player], combined = addCounts(me.scoringArea, me.ship.cargo);
  var before = islandScore(combined, view.you.scoringCard);
  var afterCounts = addCounts(combined, cargo);
  var gain = islandScore(afterCounts, view.you.scoringCard) - before;
  var vals = cardValues(view.you.scoringCard, false), bonus = 0, i;
  for (i = 0; i < COLORS.length; i++) {
    var col = COLORS[i], q = cargo[col] || 0;
    if (q && !(combined[col] || 0)) bonus += 2.2;
    bonus += q * vals[col] * 0.10;
  }
  return gain + bonus;
}
function neededLoans(cash, cost) {
  return cost > cash ? Math.ceil((cost - cash) / 10) : 0;
}
function withLoans(choice, cash, cost, max) {
  var n = neededLoans(cash, cost);
  if (n > 0 && n <= max) choice.loans = n;
  return choice;
}
function putAll(oldLots, extra, count, target) {
  var r = lots(count), all = allLots(oldLots), i;
  all = addCounts(all, extra);
  for (i = 0; i < COLORS.length; i++) r[target][COLORS[i]] = all[COLORS[i]];
  return r;
}
function oneColor(c) {
  var r = emptyCounts();
  r[c] = 1;
  return r;
}
function bestPurchase(view, seller, capacity, cash, reserve) {
  var bought = lots(seller.lots.length === 0 ? 5 : (seller.lots.reduce(function(m,x){return Math.max(m,x.lot);},0) + 1));
  while (bought.length < 5) bought.push(emptyCounts());
  var base = addCounts(view.players[view.you.player].scoringArea, view.players[view.you.player].ship.cargo);
  var spent = 0, taken = 0, best, li, ci, k;
  while (taken < capacity) {
    best = null;
    for (li = 0; li < seller.lots.length; li++) {
      var offer = seller.lots[li];
      for (ci = 0; ci < COLORS.length; ci++) {
        var col = COLORS[ci], avail = (offer.containers[col] || 0) - (bought[offer.lot][col] || 0);
        if (avail <= 0 || spent + offer.price > Math.max(0, cash - reserve)) continue;
        var cc = oneColor(col);
        var delta = islandScore(addCounts(base, cc), view.you.scoringCard) - islandScore(base, view.you.scoringCard);
        var vals = cardValues(view.you.scoringCard, false);
        var diversity = (base[col] || 0) === 0 ? 3.0 : 0;
        var rating = delta + diversity + vals[col] * 0.16 - offer.price * 0.72;
        if (!best || rating > best.rating) best = {lot:offer.lot, color:col, price:offer.price, rating:rating};
      }
    }
    if (!best || (best.rating < -0.5 && taken > 0) || best.rating < -2.5) break;
    bought[best.lot][best.color]++;
    spent += best.price;
    taken++;
    base[best.color]++;
  }
  return {bought:bought, spent:spent, count:taken};
}
function chooseHarbor(view, harbors, space, cash) {
  var best = null, i;
  for (i = 0; i < harbors.length; i++) {
    var p = bestPurchase(view, harbors[i], space, cash, cash > 9 ? 5 : 2);
    if (p.count) {
      var value = strategicValue(view, allLots(p.bought)) - p.spent * 0.45 + p.count * 0.3;
      if (!best || value > best.value) best = {seller:harbors[i], purchase:p, value:value};
    }
  }
  return best;
}
function chooseFactoryPurchase(view, m) {
  var prices = [1,2,3,4], me = view.players[view.you.player], cap = m.harborSpace;
  var bestSeller = null, si, li, ci;
  for (si = 0; si < m.sellers.length; si++) {
    var score = 0, cheap = 0;
    for (li = 0; li < m.sellers[si].lots.length; li++) {
      var o = m.sellers[si].lots[li];
      if (o.price <= 2) { cheap += nsum(o.containers); score += nsum(o.containers) * (3.8-o.price); }
    }
    if (cheap && (!bestSeller || score > bestSeller.score)) bestSeller = {s:m.sellers[si], score:score};
  }
  if (!bestSeller) return null;
  var bought = lots(4), spent = 0, count = 0;
  for (li = 0; li < bestSeller.s.lots.length && count < cap; li++) {
    var off = bestSeller.s.lots[li];
    if (off.price > 2) continue;
    for (ci = 0; ci < COLORS.length && count < cap; ci++) {
      var col = COLORS[ci], q;
      for (q = 0; q < (off.containers[col] || 0) && count < cap; q++) {
        if (spent + off.price > Math.max(0, view.you.cash - 5)) break;
        bought[off.lot][col]++; spent += off.price; count++;
      }
    }
  }
  if (!count) return null;
  var harbor = putAll(me.harborLots, allLots(bought), 5, 2);
  return {kind:"factoryPurchase", from:bestSeller.s.player, bought:bought, harborLots:harbor};
}
function selectProduce(view, m) {
  var set = m.sets[0], best = -1e9, i, j;
  var supply = view.supply.containers;
  for (i = 0; i < m.sets.length; i++) {
    var s = m.sets[i], val = 0;
    for (j = 0; j < s.length; j++) val += (supply[s[j]] || 0) * 0.03 + (s[j] === view.you.scoringCard.two ? 0.3 : 0);
    if (val > best) { best = val; set = s; }
  }
  var extra = emptyCounts();
  for (i = 0; i < set.length; i++) extra[set[i]]++;
  return {kind:"produce", colors:set, factoryLots:putAll(view.players[view.you.player].factoryLots, extra, 4, 1)};
}
function bankContainerValue(view, c) {
  return strategicValue(view, c) + nsum(c) * 2.2;
}
function takeContainers(source, count) {
  var r = {factory:lots(4), harbor:lots(5)}, left=count, li, ci;
  for (li=0; li<source.factory.length && left; li++) for(ci=0;ci<COLORS.length && left;ci++) {
    var q=Math.min(source.factory[li][COLORS[ci]]||0,left); r.factory[li][COLORS[ci]]=q; left-=q;
  }
  for (li=0; li<source.harbor.length && left; li++) for(ci=0;ci<COLORS.length && left;ci++) {
    var z=Math.min(source.harbor[li][COLORS[ci]]||0,left); r.harbor[li][COLORS[ci]]=z; left-=z;
  }
  return left ? null : r;
}
function chooseBank(view, m) {
  if (!m) return null;
  var best=null, i;
  for(i=0;i<m.lots.length;i++) {
    var x=m.lots[i], merit;
    if(x.lotKind==="container") {
      var fair=bankContainerValue(view,x.containers)*0.55;
      merit=fair-x.minBid;
      if(x.minBid<=view.you.cash-5 && merit>1 && (!best||merit>best.merit))
        best={merit:merit, choice:{kind:"callBank",lotKind:"container",lot:x.lot,cash:Math.min(Math.max(x.minBid,Math.floor(fair*0.7)),Math.floor(fair),view.you.cash)}};
    } else {
      merit=x.cash-x.minBid*1.4;
      var tile=takeContainers(m.biddable,x.minBid);
      if(tile && merit>2 && (!best||merit>best.merit))
        best={merit:merit,choice:{kind:"callBank",lotKind:"cash",lot:x.lot,containers:tile}};
    }
  }
  return best ? best.choice : null;
}
function chooseWinner(view, finalists) {
  var best=finalists[0], metric=1e9, i;
  for(i=0;i<finalists.length;i++) {
    var p=view.players[finalists[i]];
    var x=nsum(p.scoringArea)*5+nsum(p.holdingArea)*2+nsum(p.ship.cargo)+nsum(allLots(p.harborLots));
    if(x<metric){metric=x;best=finalists[i];}
  }
  return best;
}
function doTurn(turn) {
  var v=turn.view,m=turn.decision.moves,me=v.players[v.you.player], cash=v.you.cash;
  turnSerial++;
  if(m.repayLoan && cash>=18) return {kind:"repayLoan",count:Math.min(m.repayLoan.max,Math.floor((cash-8)/10))};
  if(m.actionsLeft<=0) return {kind:"endTurn"};

  if(me.ship.location!=="ocean") {
    if(me.ship.location==="bank" && m.bankLoad) {
      var load=copyCounts(m.bankLoad.holdingArea), left=m.bankLoad.maxLoad, i;
      for(i=0;i<COLORS.length;i++){var q=Math.min(load[COLORS[i]],left);load[COLORS[i]]=q;left-=q;}
      return {kind:"harborPurchase",load:load};
    }
    if(typeof me.ship.location==="object" && m.harborPurchase) {
      var hp=bestPurchase(v,m.harborPurchase.seller,m.harborPurchase.shipSpace,cash,cash>9?4:1);
      if(hp.count) return {kind:"harborPurchase",bought:hp.bought};
    }
    if(m.sail && m.sail.ocean) return {kind:"sail",to:"ocean"};
  }

  var cargoN=nsum(me.ship.cargo);
  if(me.ship.location==="ocean" && cargoN>=4 && m.sail && m.sail.island) return {kind:"sail",to:"island"};
  if(me.ship.location==="ocean" && cargoN>0 && m.sail) {
    var fill=chooseHarbor(v,m.sail.harbors,m.sail.shipSpace,cash);
    if(fill && cargoN<4 && fill.value>0) return {kind:"sail",to:{harbor:fill.seller.player},purchase:{bought:fill.purchase.bought}};
    if(m.sail.island && (cargoN>=2 || !fill)) return {kind:"sail",to:"island"};
  }

  var bank=chooseBank(v,m.callBank);
  if(bank && (m.actionsLeft===2 || cash>12)) return bank;

  if(m.factoryPurchase) {
    var fp=chooseFactoryPurchase(v,m.factoryPurchase);
    if(fp) return fp;
  }

  if(m.produce && m.produce.count>0 && cash>=m.produce.wage+3) return selectProduce(v,m.produce);

  if(m.build.warehouse && me.warehouses<2 && cash>=m.build.warehouse.cost+5)
    return {kind:"build",building:"warehouse"};
  if(m.build.factory && me.factories.length<3 && cash>=m.build.factory.cost+6) {
    var chosen=m.build.factory.colors[0], i, sv=-1;
    for(i=0;i<m.build.factory.colors.length;i++) {
      var val=v.supply.containers[m.build.factory.colors[i]]||0;
      if(val>sv){sv=val;chosen=m.build.factory.colors[i];}
    }
    return {kind:"build",building:"factory",color:chosen};
  }

  if(me.ship.location==="ocean" && m.sail) {
    if(nsum(me.holdingArea)>0 && m.sail.bank && m.sail.bank.maxLoad>0) {
      var ld=copyCounts(m.sail.bank.holdingArea), rem=m.sail.bank.maxLoad, j;
      for(j=0;j<COLORS.length;j++){var qq=Math.min(ld[COLORS[j]],rem);ld[COLORS[j]]=qq;rem-=qq;}
      return {kind:"sail",to:"bank",load:ld};
    }
    var h=chooseHarbor(v,m.sail.harbors,m.sail.shipSpace,cash);
    if(h) return {kind:"sail",to:{harbor:h.seller.player},purchase:{bought:h.purchase.bought}};
  }

  if(m.build.warehouse && me.warehouses<2 && cash>=m.build.warehouse.cost+3) return {kind:"build",building:"warehouse"};
  if(m.build.factory && me.factories.length<3 && cash>=m.build.factory.cost+4) return {kind:"build",building:"factory",color:m.build.factory.colors[0]};
  if(m.produce && cash>=m.produce.wage) return selectProduce(v,m.produce);
  return {kind:"endTurn"};
}
function decide(turn) {
  var d=turn.decision, m=d.moves, v=turn.view, value, amount, loans;
  if(d.kind==="turn") return doTurn(turn);
  if(d.kind==="deliveryBid") {
    value=Math.max(0,cargoValue(v,m.cargo));
    amount=Math.min(m.maxAmount,Math.max(0,Math.floor(value*0.50)),Math.max(0,m.cash-4));
    loans=neededLoans(m.cash,amount);
    return withLoans({kind:"deliveryBid",amount:amount},m.cash,amount,m.loans.available);
  }
  if(d.kind==="runoffBid") {
    value=Math.max(0,cargoValue(v,m.cargo));
    var target=Math.min(m.tiedAt+Math.max(0,Math.floor(value*0.50-m.tiedAt)),Math.floor(value*0.58));
    amount=Math.max(0,Math.min(m.maxAmount,target-m.tiedAt,Math.max(0,m.cash-3)));
    return withLoans({kind:"runoffBid",amount:amount},Math.max(0,m.cash-m.tiedAt),amount,m.loans.available);
  }
  if(d.kind==="sellerDecision") {
    value=Math.max(0,cargoValue(v,m.cargo));
    if(m.buyout && value>m.price*3.0+2) {
      var ch={kind:"seller",action:"buyout"};
      return withLoans(ch,m.cash,m.price,m.loans.available);
    }
    var ac={kind:"seller",action:"accept"};
    if(m.accept.winnerRequired) ac.winner=chooseWinner(v,m.accept.winners);
    return ac;
  }
  if(d.kind==="seizure") {
    var best=m.choices[0], bestH=-1e9, i,j;
    for(i=0;i<m.choices.length;i++) {
      var h=0;
      for(j=0;j<m.choices[i].containers.length;j++) {
        var c=m.choices[i].containers[j], loc=m.locations[j];
        h+=(loc==="scoringArea"?10:loc==="ship"?5:loc==="holdingArea"?4:loc==="harbor"?3:1);
        h+=(c.color===v.you.scoringCard.ten?2:0);
      }
      if(h>bestH){bestH=h;best=m.choices[i];}
    }
    return best;
  }
  if(d.kind==="returnPlacement") return m.default;
  if(d.kind==="bankPlacement") {
    var order=[], col;
    for(var i=0;i<COLORS.length;i++){col=COLORS[i];for(var q=0;q<(m.containers[col]||0);q++)order.push(col);}
    return {kind:"bankPlacement",paymentOrder:order};
  }
  return turn.defaultChoice;
}
`;export{e as default};