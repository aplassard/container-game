var e=`'use strict';
const C=['red','yellow','green','blue','white'];
function zero(){return {red:0,yellow:0,green:0,blue:0,white:0}}
function lots(n){return Array.from({length:n},zero)}
function total(x){return C.reduce((a,c)=>a+(x[c]||0),0)}
function sumlots(x){return x.reduce((a,b)=>a+total(b),0)}
function vals(card){let v={};v[card.ten]=10;v[card.twoValue]=5;v[card.six]=6;v[card.four]=4;v[card.two]=2;return v}
function score(x,card){let v=vals(card), all=C.every(c=>x[c]>0);if(all)v[card.twoValue]=10;let max=Math.max(...C.map(c=>x[c]));if(!max)return 0;let tied=C.filter(c=>x[c]===max);let disc=tied.includes(card.twoValue)?card.twoValue:tied.reduce((a,c)=>v[c]<v[a]?c:a);return C.reduce((s,c)=>s+(c===disc?0:x[c]*v[c]),0)}
function marginal(base,cargo,card){let after={...base};for(let c of C)after[c]+=cargo[c];let exact=score(after,card)-score(base,card);let raw=C.reduce((s,c)=>s+cargo[c]*vals(card)[c],0);let n=total(base);return Math.max(exact,exact*.65+raw*(n<5?.30:.12));}
function loan(x,cash){return Math.max(0,Math.ceil((x-cash)/10))}
function decide(t){let v=t.view,d=t.decision,m=d.moves, me=v.players[v.you.player], card=v.you.scoringCard, cash=v.you.cash, value=vals(card);
 if(d.kind==='deliveryBid'||d.kind==='runoffBid'){
  let gain=marginal(me.scoringArea,m.cargo,card);let old=d.kind==='runoffBid'?m.tiedAt:0;
  let target=Math.max(0,Math.floor(gain*.55)); let amount=Math.max(0,Math.min(m.maxAmount,target-old));
  amount=Math.min(amount,Math.max(0,cash-2)); return {kind:d.kind,amount};
 }
 if(d.kind==='sellerDecision'){
  let gain=marginal(me.scoringArea,m.cargo,card); if(m.buyout && gain>m.price*3+2 && cash>=m.price+2)return {kind:'seller',action:'buyout'};
  let a={kind:'seller',action:'accept'};if(m.accept.winnerRequired)a.winner=m.finalists[0];return a;
 }
 if(d.kind!=='turn')return t.defaultChoice;
 if(m.repayLoan && cash>=17)return {kind:'repayLoan',count:1};
 if(!m.actionsLeft)return {kind:'endTurn'};
 // Acquire bank cash lots with cheap idle production, or bank containers at bargain prices.
 if(m.callBank){let best=null,bestval=0;for(let l of m.callBank.lots){if(l.holder===v.you.player)continue;
  if(l.lotKind==='cash' && l.minBid<=m.callBank.biddable.count){let gain=l.cash-l.minBid*1.8;if(gain>bestval && l.cash>=4){let b={factory:lots(4),harbor:lots(5)},need=l.minBid;for(let district of ['factory','harbor'])for(let i=0;i<b[district].length;i++)for(let c of C){let k=Math.min(need,m.callBank.biddable[district][i][c]);b[district][i][c]=k;need-=k}if(!need){best={kind:'callBank',lotKind:'cash',lot:l.lot,containers:b};bestval=gain}}}
  if(l.lotKind==='container'){let n=total(l.containers), gain=n*2.8-l.minBid;if(n && gain>bestval && l.minBid<=cash-3){best={kind:'callBank',lotKind:'container',lot:l.lot,cash:l.minBid};bestval=gain}}
 }if(best && bestval>=2)return best;}
 let cargo=total(me.ship.cargo), loc=me.ship.location;
 if(m.sail && m.sail.island && cargo>=2)return {kind:'sail',to:'island'};
 if(m.sail && loc!=='ocean' && cargo>=2)return {kind:'sail',to:'ocean'};
 if(m.sail && loc!=='ocean' && cargo>0 && (!m.harborPurchase || cargo>=4))return {kind:'sail',to:'ocean'};
 // Load a ship at a low-cost harbor; an anchor purchase is free with sailing.
 function select(offer,space,budget){let bought=lots(5),n=0,cost=0;for(let l of offer.lots)for(let c of C){let k=Math.min(l.containers[c],space-n,Math.floor((budget-cost)/l.price));if(k>0){bought[l.lot][c]=k;n+=k;cost+=k*l.price}}return {bought,n,cost}}
 if(m.sail && m.sail.bank && total(m.sail.bank.holdingArea)>0){let load=zero(),space=m.sail.bank.maxLoad;for(let c of C){let k=Math.min(space,m.sail.bank.holdingArea[c]);load[c]=k;space-=k}return {kind:'sail',to:'bank',load}}
 if(m.bankLoad && m.bankLoad.maxLoad>0){let load=zero(),space=m.bankLoad.maxLoad;for(let c of C){let k=Math.min(space,m.bankLoad.holdingArea[c]);load[c]=k;space-=k}return {kind:'harborPurchase',load}}
 if(m.harborPurchase){let s=select(m.harborPurchase.seller,m.harborPurchase.shipSpace,Math.max(0,cash-2));if(s.n && (cargo+s.n>=2 || s.cost<=2))return {kind:'harborPurchase',bought:s.bought}}
 if(m.sail && loc==='ocean' && m.sail.harbors.length){let best=null;for(let o of m.sail.harbors){let s=select(o,m.sail.shipSpace,Math.max(0,cash-2));let z=s.n*4-s.cost;if(s.n && (!best||z>best.z))best={o,s,z}}if(best && (best.s.n>=2||cargo>0||best.s.cost<=2))return {kind:'sail',to:{harbor:best.o.player},purchase:{bought:best.s.bought}}}
 if(m.sail && m.sail.island && cargo)return {kind:'sail',to:'island'};
 if(m.sail && loc!=='ocean' && cargo)return {kind:'sail',to:'ocean'};
 // Return the empty ship to the ocean after a delivery.
 if(m.sail && m.sail.ocean && cargo===0)return {kind:'sail',to:'ocean'};
 if(v.turn.gameEndTriggered)return {kind:'endTurn'};
 // Produce at prices that let other players profitably trade.
 if(m.produce && cash>=m.produce.wage){let set=m.produce.sets[0];let fl=me.factoryLots.map(x=>({...x}));for(let c of set)fl[1][c]++;return {kind:'produce',colors:set,factoryLots:fl}}
 // Purchase inputs cheaply for resale, using all available warehouse space.
 if(m.factoryPurchase && cash>=4){let best=null;for(let o of m.factoryPurchase.sellers){let b=lots(4),n=0,cost=0;for(let l of o.lots)for(let c of C){let k=Math.min(l.containers[c],m.factoryPurchase.harborSpace-n,Math.floor((cash-2-cost)/l.price));if(k>0){b[l.lot][c]=k;n+=k;cost+=k*l.price}}let z=n*4-cost;if(n && (!best||z>best.z))best={o,b,n,cost,z}}if(best){let hl=me.harborLots.map(x=>({...x}));for(let x of best.b)for(let c of C)hl[1][c]+=x[c];return {kind:'factoryPurchase',from:best.o.player,bought:best.b,harborLots:hl}}}
 // Expand production only while there is ample capital and space to use it.
 if(m.build.factory && me.factories.length<3 && cash>=m.build.factory.cost+9){let color=m.build.factory.colors.slice().sort((a,b)=>v.supply.containers[b]-v.supply.containers[a])[0];if(color)return {kind:'build',building:'factory',color}}
 if(m.build.warehouse && me.warehouses<2 && cash>=m.build.warehouse.cost+10 && sumlots(me.harborLots)>=me.warehouses)return {kind:'build',building:'warehouse'};
 return {kind:'endTurn'};
}
`;export{e as default};