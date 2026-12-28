var e=`"use strict";
const C=["red","yellow","green","blue","white"];
function Z(){return{red:0,yellow:0,green:0,blue:0,white:0}}
function T(x){let n=0;for(const c of C)n+=x[c]||0;return n}
function A(a,b){let z=Z();for(const c of C)z[c]=(a[c]||0)+(b[c]||0);return z}
function EL(n){let a=[];while(n--)a.push(Z());return a}
function CL(x){return x.map(a=>A(Z(),a))}
function V(card,c,all){return card.ten===c?10:card.twoValue===c?(all?10:5):card.six===c?6:card.four===c?4:2}
function score(card,a){
 let most=0;for(const c of C)most=Math.max(most,a[c]||0);if(!most)return 0;
 let tie=C.filter(c=>(a[c]||0)===most),d;
 if(tie.length===1)d=tie[0];else if(tie.includes(card.twoValue))d=card.twoValue;
 else{d=tie[0];for(const c of tie)if(V(card,c,0)<V(card,d,0))d=c}
 let all=C.every(c=>a[c]>0),s=0;for(const c of C)if(c!==d)s+=(a[c]||0)*V(card,c,all);return s
}
function delta(v,x){let a=v.players[v.you.player].scoringArea;return score(v.you.scoringCard,A(a,x))-score(v.you.scoringCard,a)}
function loans(m,p){return p>m.cash?Math.min(m.loans.available,Math.ceil((p-m.cash)/10)):0}
function pick(turn,offer,space,budget,current){
 let v=turn.view,card=v.you.scoringCard,work=A(v.players[v.you.player].scoringArea,current||Z()),units=[];
 for(const o of offer.lots)for(const c of C)for(let n=o.containers[c]||0;n--; )units.push({lot:o.lot,c,price:o.price});
 let got=[],spent=0;
 while(got.length<space){
  let bi=-1,bv=-1e9;
  for(let i=0;i<units.length;i++)if(units[i]){
   let u=units[i];if(spent+u.price>budget)continue;
   let q=A(Z(),work);q[u.c]++;
   let val=score(card,q)-score(card,work)+(work[u.c]===0?1.2:0)-u.price*.22;
   if(val>bv||(val===bv&&u.price<(units[bi]||{price:99}).price)){bi=i;bv=val}
  }
  if(bi<0)break;let u=units[bi];units[bi]=null;got.push(u);spent+=u.price;work[u.c]++
 }
 let n=5,bought=EL(n);for(const u of got)bought[u.lot][u.c]++;
 return{bought,spent,count:got.length}
}
function merge(lots,x){let out=CL(lots);for(const c of C)out[0][c]+=x[c]||0;return out}
function counts(lots){let z=Z();for(const l of lots)for(const c of C)z[c]+=l[c]||0;return z}
function futureValue(v,x){
 let n=T(x),raw=0,k=0;for(const c of C)if(x[c]){raw+=x[c]*V(v.you.scoringCard,c,1);k++}
 return Math.max(Math.max(0,delta(v,x)),Math.floor(raw*.65)+Math.max(0,k-1))
}
function auction(turn,runoff){
 let m=turn.decision.moves,d=futureValue(turn.view,m.cargo);
 let cap=Math.min(Math.min(Math.floor(d*.55),T(m.cargo)*2),m.maxAmount,Math.max(0,m.cash-2));
 let amount=runoff?Math.max(0,cap-m.tiedAt):Math.max(0,cap)
 let x={kind:runoff?"runoffBid":"deliveryBid",amount},n=loans(m,amount);if(n)x.loans=n;return x
}
function play(turn){
 let v=turn.view,m=turn.decision.moves,me=v.players[v.you.player],ship=me.ship,cash=m.cash;
 if(m.sail){
  if(ship.location==="island")return{kind:"sail",to:"ocean"};
  if(ship.location!=="ocean")return{kind:"sail",to:"ocean"};
  if(T(ship.cargo)&&m.sail.island)return{kind:"sail",to:"island"};
  if(!T(ship.cargo)){
   let best=null;
   for(const seller of m.sail.harbors){if(!seller.lots.length)continue;let p=pick(turn,seller,m.sail.shipSpace,Math.max(0,cash-2),ship.cargo);
    if(p.count&&(!best||p.count>best.p.count||(p.count===best.p.count&&p.spent<best.p.spent)))best={seller,p}}
   if(best){let x={kind:"sail",to:{harbor:best.seller.player},purchase:{bought:best.p.bought}},n=loans(m,best.p.spent);if(n)x.purchase.loans=n;return x}
  }
 }
 if(m.harborPurchase&&m.actionsLeft>1){
  let p=pick(turn,m.harborPurchase.seller,m.harborPurchase.shipSpace,Math.max(0,cash-2),ship.cargo);
  if(p.count){let x={kind:"harborPurchase",bought:p.bought},n=loans(m,p.spent);if(n)x.loans=n;return x}
 }
 if(m.build.warehouse&&me.warehouses<2&&cash>=m.build.warehouse.cost+4)return{kind:"build",building:"warehouse"};
 if(m.build.factory&&me.factories.length<2&&cash>=m.build.factory.cost+4){
  let color=m.build.factory.colors[0],low=99;for(const c of m.build.factory.colors)if(V(v.you.scoringCard,c,0)<low){low=V(v.you.scoringCard,c,0);color=c}
  return{kind:"build",building:"factory",color}
 }
 if(m.factoryPurchase&&cash>=3){
  let best=null;
  for(const s of m.factoryPurchase.sellers){let p=pick(turn,s,m.factoryPurchase.harborSpace,Math.max(0,cash-3),Z());
   if(p.count&&(!best||p.spent<best.p.spent||(p.spent===best.p.spent&&p.count>best.p.count)))best={s,p}}
  if(best)return{kind:"factoryPurchase",from:best.s.player,bought:best.p.bought.slice(0,4),harborLots:(()=>{let q=CL(me.harborLots),z=counts(best.p.bought);for(const c of C)q[3][c]+=z[c];return q})()}
 }
 if(m.produce&&cash>=2){
  let set=m.produce.sets[0],low=1e9;for(const s of m.produce.sets){let q=0;for(const c of s)q+=V(v.you.scoringCard,c,0);if(q<low){low=q;set=s}}
  let made=Z();for(const c of set)made[c]++;return{kind:"produce",colors:set,factoryLots:(()=>{let q=CL(me.factoryLots);for(const c of C)q[2][c]+=made[c];return q})()}
 }
 if(m.build.warehouse&&me.warehouses<3&&cash>=m.build.warehouse.cost+4)return{kind:"build",building:"warehouse"};
 if(m.build.factory&&me.factories.length<3&&cash>=m.build.factory.cost+4){
  let color=m.build.factory.colors[0],low=99;for(const c of m.build.factory.colors)if(V(v.you.scoringCard,c,0)<low){low=V(v.you.scoringCard,c,0);color=c}
  return{kind:"build",building:"factory",color}
 }
 if(m.callBank){
  let lot=null;for(const x of m.callBank.lots)if(x.lotKind==="cash"&&x.cash>=x.minBid*3&&(!lot||x.cash-x.minBid>lot.cash-lot.minBid))lot=x;
  if(lot){let out={factory:EL(4),harbor:EL(5)},need=lot.minBid;
   for(const d of["factory","harbor"])for(let i=0;i<m.callBank.biddable[d].length&&need;i++)for(const c of C){let n=Math.min(need,m.callBank.biddable[d][i][c]||0);out[d][i][c]=n;need-=n}
   if(!need)return{kind:"callBank",lotKind:"cash",lot:lot.lot,containers:out}
  }
 }
 if(m.repayLoan&&cash>=12)return{kind:"repayLoan",count:1};
 return{kind:"endTurn"}
}
function decide(turn){
 let d=turn.decision,m=d.moves;
 try{
  if(d.kind==="turn")return play(turn);
  if(d.kind==="deliveryBid")return auction(turn,0);
  if(d.kind==="runoffBid")return auction(turn,1);
  if(d.kind==="sellerDecision"){
   let gain=futureValue(turn.view,m.cargo);
   if(m.buyout&&gain>3*m.price+2){let x={kind:"seller",action:"buyout"};if(m.buyout.loansNeeded)x.loans=m.buyout.loansNeeded;return x}
   let x={kind:"seller",action:"accept"};if(m.accept.winnerRequired)x.winner=m.accept.winners[0];return x
  }
  return turn.defaultChoice
 }catch(e){return turn.defaultChoice}
}
`;export{e as default};