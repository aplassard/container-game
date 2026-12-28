var e=`"use strict";

function decide(t) {
  const d=t.decision, v=t.view, m=d.moves, me=v.you.player;
  const C=["red","yellow","green","blue","white"];
  const zero=()=>({red:0,yellow:0,green:0,blue:0,white:0});
  const cp=x=>C.reduce((o,c)=>(o[c]=x[c]||0,o),{});
  const lots=x=>x.map(cp);
  const n=x=>C.reduce((s,c)=>s+(x[c]||0),0);
  const add=(a,b)=>{let z=cp(a);C.forEach(c=>z[c]+=b[c]||0);return z};
  const vals=()=>{let q={}; let s=v.you.scoringCard;q[s.ten]=10;q[s.twoValue]=5;q[s.six]=6;q[s.four]=4;q[s.two]=2;return q};
  function islandScore(x) {
    let q=vals(), mx=Math.max(...C.map(c=>x[c]||0)); if(!mx)return 0;
    let ties=C.filter(c=>(x[c]||0)===mx), discard;
    if(ties.includes(v.you.scoringCard.twoValue)) discard=v.you.scoringCard.twoValue;
    else discard=ties.sort((a,b)=>q[a]-q[b])[0];
    let all=C.every(c=>(x[c]||0)>0), z=0;
    C.forEach(c=>{if(c!==discard)z+=(x[c]||0)*(c===v.you.scoringCard.twoValue&&all?10:q[c])});
    return z;
  }
  function marginal(cargo) {
    let a=v.players[me].scoringArea;
    return islandScore(add(a,cargo))-islandScore(a);
  }
  function loans(cost){return Math.max(0,Math.ceil((cost-m.cash)/10))}
  function wl(o,k){if(k>0)o.loans=k;return o}
  function takeFrom(offers,limit,budget,L) {
    let bought=L===4?[zero(),zero(),zero(),zero()]:[zero(),zero(),zero(),zero(),zero()];
    let spent=0,cnt=0;
    for(let o of offers) for(let c of C) for(let k=0;k<(o.containers[c]||0);k++)
      if(cnt<limit&&spent+o.price<=budget){bought[o.lot][c]++;spent+=o.price;cnt++}
    return {bought,spent,cnt};
  }
  if(d.kind==="deliveryBid"){
    let value=Math.max(0,marginal(m.cargo)), amount=Math.min(m.maxAmount,Math.max(0,Math.floor(value*.58)));
    return wl({kind:"deliveryBid",amount},Math.max(0,Math.ceil((amount-m.cash)/10)));
  }
  if(d.kind==="runoffBid"){
    let value=Math.max(0,marginal(m.cargo)), amount=Math.min(m.maxAmount,Math.max(0,Math.min(2,Math.floor(value*.62-m.tiedAt))));
    return wl({kind:"runoffBid",amount},Math.max(0,Math.ceil((amount-m.cash)/10)));
  }
  if(d.kind==="sellerDecision"){
    let value=Math.max(0,marginal(m.cargo));
    if(m.buyout&&value>3*m.price+2) return wl({kind:"seller",action:"buyout"},m.buyout.loansNeeded);
    let z={kind:"seller",action:"accept"};if(m.accept.winnerRequired)z.winner=m.accept.winners[0];return z;
  }
  if(d.kind==="returnPlacement") return m.default;
  if(d.kind==="bankPlacement") return m.default;
  if(d.kind==="seizure") return m.default;
  if(d.kind!=="turn") return t.defaultChoice;
  const p=v.players[me], cargoN=n(p.ship.cargo);
  // Deliver full ships promptly once back in the ocean.
  // Exploit undervalued Bank container lots and turn winnings into ship cargo.
  if(m.bankLoad&&m.bankLoad.maxLoad>0){let z=zero(),left=m.bankLoad.maxLoad;for(let c of C){let q=Math.min(left,m.bankLoad.holdingArea[c]||0);z[c]=q;left-=q}return {kind:"harborPurchase",load:z}}
  if(m.sail&&m.sail.bank&&n(m.sail.bank.holdingArea)>0){let z=zero(),left=m.sail.bank.maxLoad;for(let c of C){let q=Math.min(left,m.sail.bank.holdingArea[c]||0);z[c]=q;left-=q}return {kind:"sail",to:"bank",load:z}}
  if(m.callBank){let best=null;for(let x of m.callBank.lots)if(x.lotKind==="container"&&n(x.containers)>0&&x.minBid<=Math.min(m.cash,3*n(x.containers))&&(!best||n(x.containers)/x.minBid>n(best.containers)/best.minBid))best=x;if(best)return {kind:"callBank",lotKind:"container",lot:best.lot,cash:best.minBid}}
  if(m.sail&&m.sail.island&&cargoN>=3) return {kind:"sail",to:"island"};
  // At a harbor, buy remaining useful cheap stock before departing.
  if(m.harborPurchase){
    let z=takeFrom(m.harborPurchase.seller.lots,m.harborPurchase.shipSpace,m.budget,5);
    if(z.cnt) return wl({kind:"harborPurchase",bought:z.bought},loans(z.spent));
  }
  if(m.sail&&m.sail.ocean&&!m.sail.island) return {kind:"sail",to:"ocean"};
  // From the ocean, prioritize acquiring cargo before another production cycle.
  if(m.sail&&m.sail.harbors.length){
    let best=null;
    for(let s of m.sail.harbors){let z=takeFrom(s.lots,m.sail.shipSpace,m.budget,5);if(z.cnt&&(!best||z.cnt>best.z.cnt))best={s,z}}
    if(best)return {kind:"sail",to:{harbor:best.s.player},purchase:wl({bought:best.z.bought},loans(best.z.spent))};
  }
  // Buy cheap factory goods and mark them up into harbor.
  if(m.factoryPurchase&&p.harborStorage>0){
    let best=null;
    for(let s of m.factoryPurchase.sellers){
      let z=takeFrom(s.lots,m.factoryPurchase.harborSpace,m.budget,4);
      if(z.cnt&&(!best||z.spent/best.cnt>z.spent/z.cnt))best={s,z};
    }
    if(best){
      let h=lots(p.harborLots); C.forEach(c=>h[2][c]+=C.reduce((s,x)=>s+best.z.bought[x===c?0:0][c]*0,0));
      // add all purchases at $4
      C.forEach(c=>{let q=0;best.z.bought.forEach(l=>q+=l[c]);h[2][c]+=q});
      return wl({kind:"factoryPurchase",from:best.s.player,bought:best.z.bought,harborLots:h},loans(best.z.spent));
    }
  }
  // Produce whenever space permits, pricing at $1 for reliable turnover.
  if(m.produce){
    let colors=m.produce.sets[0], f=lots(p.factoryLots);colors.forEach(c=>f[0][c]++);
    return wl({kind:"produce",colors,factoryLots:f},loans(m.produce.wage));
  }
  // Expand production/storage early, without taking speculative loans.
  if(m.build.factory&&m.cash>=m.build.factory.cost&&p.factories.length<2)
    return {kind:"build",building:"factory",color:m.build.factory.colors[0]};
  if(m.build.warehouse&&m.cash>=m.build.warehouse.cost&&p.warehouses<3)
    return {kind:"build",building:"warehouse"};
  // Ship partial loads if the economy is winding down.
  if(m.sail&&m.sail.island&&cargoN>0&&v.supply.containers&&C.filter(c=>v.supply.containers[c]===0).length)
    return {kind:"sail",to:"island"};
  return {kind:"endTurn"};
}
`;export{e as default};