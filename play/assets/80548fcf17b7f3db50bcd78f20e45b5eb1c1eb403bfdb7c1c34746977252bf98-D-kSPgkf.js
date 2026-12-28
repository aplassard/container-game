var e=`'use strict';
const C=['red','yellow','green','blue','white'];
function zero(){return {red:0,yellow:0,green:0,blue:0,white:0}}
function lots(n){return Array.from({length:n},zero)}
function total(x){return C.reduce((s,c)=>s+x[c],0)}
function copy(x){return JSON.parse(JSON.stringify(x))}
function score(a,card){let values={};values[card.ten]=10;values[card.twoValue]=C.every(c=>a[c]>0)?10:5;values[card.six]=6;values[card.four]=4;values[card.two]=2;let max=Math.max(...C.map(c=>a[c]));if(!max)return 0;let tied=C.filter(c=>a[c]===max);let discard=tied.includes(card.twoValue)?card.twoValue:tied.sort((a,b)=>values[a]-values[b])[0];return C.reduce((s,c)=>s+(c===discard?0:a[c]*values[c]),0)}
function value(a,b,card){let base=score(a,card), now=copy(a);for(let c of C)now[c]+=b[c];let direct=score(now,card)-base;let n=total(a);let raw=0;let vals={};vals[card.ten]=10;vals[card.twoValue]=7;vals[card.six]=6;vals[card.four]=4;vals[card.two]=2;for(let c of C) raw+=b[c]*vals[c];return Math.max(0,direct*(n<4?0.55:0.8)+raw*(n<4?0.30:0.12));}
function loan(choice,cost,cash){let n=Math.max(0,Math.ceil((cost-cash)/10));if(n)choice.loans=n;return choice}
function decide(t){let v=t.view,d=t.decision,m=d.moves,me=v.players[v.you.player],cash=v.you.cash,card=v.you.scoringCard;
if(d.kind==='deliveryBid'||d.kind==='runoffBid'){let val=value(me.scoringArea,m.cargo,card);let amount=Math.max(0,Math.floor(val*0.65)-(d.kind==='runoffBid'?m.tiedAt:0));amount=Math.min(amount,Math.max(0,cash-2),m.maxAmount);return {kind:d.kind,amount};}
if(d.kind==='sellerDecision'){let val=value(me.scoringArea,m.cargo,card);if(m.buyout && val>3*m.price+2 && m.price<=cash-2)return {kind:'seller',action:'buyout'};let x={kind:'seller',action:'accept'};if(m.accept.winnerRequired)x.winner=m.accept.winners[0];return x;}
if(d.kind!=='turn')return t.defaultChoice;
if(m.repayLoan && cash>=12)return {kind:'repayLoan',count:Math.min(m.repayLoan.max,Math.floor((cash-2)/10))};
if(!m.actionsLeft)return {kind:'endTurn'};
// Bank cash lots turn low-value factory stock into cash.
if(m.callBank){let best=null;for(let l of m.callBank.lots){if(l.holder===v.you.player)continue;if(l.lotKind==='cash'){let gain=l.cash-l.minBid*2.1;if(gain>1.5 && (!best||gain>best.gain))best={l,gain};}else{let gain=total(l.containers)*3-l.minBid;if(gain>1.5 && l.minBid<=cash-2 && (!best||gain>best.gain))best={l,gain};}}if(best){let l=best.l;if(l.lotKind==='container')return {kind:'callBank',lotKind:'container',lot:l.lot,cash:l.minBid};let bid={factory:lots(4),harbor:lots(5)},left=l.minBid;for(let district of ['factory','harbor'])for(let i=0;i<bid[district].length;i++)for(let c of C){let take=Math.min(left,m.callBank.biddable[district][i][c]);bid[district][i][c]=take;left-=take;}if(!left)return {kind:'callBank',lotKind:'cash',lot:l.lot,containers:bid};}}
let cargo=total(me.ship.cargo),loc=me.ship.location;
if(m.sail && m.sail.island && cargo>=2)return {kind:'sail',to:'island'};
if(m.sail && m.sail.ocean && (cargo>0 || loc==='island'||loc==='bank'||typeof loc==='object'))return {kind:'sail',to:'ocean'};
if(m.sail && m.sail.bank && total(m.sail.bank.holdingArea)>0){let load=zero(),n=m.sail.bank.maxLoad;for(let c of C){let k=Math.min(n,m.sail.bank.holdingArea[c]);load[c]=k;n-=k;}return {kind:'sail',to:'bank',load};}
if(m.sail && m.sail.harbors.length && m.sail.shipSpace){let best=null;for(let s of m.sail.harbors){let bought=lots(5),n=m.sail.shipSpace,cost=0,count=0;for(let offer of s.lots)for(let c of C){let k=Math.min(n,offer.containers[c],Math.max(0,Math.floor((cash-3-cost)/offer.price)));if(k>0){bought[offer.lot][c]+=k;n-=k;count+=k;cost+=k*offer.price;}}let merit=count*3-cost*.65;if(count && (!best||merit>best.merit))best={s,bought,merit};}if(best && best.merit>=3.5)return {kind:'sail',to:{harbor:best.s.player},purchase:{bought:best.bought}};}
if(m.build.factory && me.factories.length<2 && cash>=m.build.factory.cost+10 && C.reduce((a,c)=>a+v.supply.containers[c],0)>35){let colors=m.build.factory.colors.slice().sort((a,b)=>v.supply.containers[b]-v.supply.containers[a]);return {kind:'build',building:'factory',color:colors[0]};}
if(m.produce && cash>=m.produce.wage){let colors=m.produce.sets[0];let arrangement=copy(me.factoryLots);for(let c of colors)arrangement[1][c]++;return {kind:'produce',colors,factoryLots:arrangement};}
if(m.factoryPurchase && m.factoryPurchase.harborSpace){let best=null;for(let s of m.factoryPurchase.sellers){let bought=lots(4),arr=copy(me.harborLots),n=m.factoryPurchase.harborSpace,cost=0,count=0;for(let offer of s.lots)for(let c of C){let k=Math.min(n,offer.containers[c],Math.max(0,Math.floor((cash-4-cost)/offer.price)));if(k>0){bought[offer.lot][c]+=k;arr[Math.min(4,offer.price)][c]+=k;n-=k;cost+=k*offer.price;count+=k;}}let merit=count*3-cost;if(count&&(!best||merit>best.merit))best={s,bought,arr,merit};}if(best)return {kind:'factoryPurchase',from:best.s.player,bought:best.bought,harborLots:best.arr};}
if(m.build.factory && me.factories.length<2 && cash>=m.build.factory.cost+7){let colors=m.build.factory.colors.slice().sort((a,b)=>v.supply.containers[b]-v.supply.containers[a]);return {kind:'build',building:'factory',color:colors[0]};}
return {kind:'endTurn'};
}
`;export{e as default};