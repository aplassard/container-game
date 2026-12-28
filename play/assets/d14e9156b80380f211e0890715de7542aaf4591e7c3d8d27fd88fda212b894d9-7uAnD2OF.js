var e=`'use strict';
const C=['red','yellow','green','blue','white'];
function zero(){return {red:0,yellow:0,green:0,blue:0,white:0};}
function lots(n){return Array.from({length:n},zero);}
function sum(x){return C.reduce((a,c)=>a+(x[c]||0),0);}
function add(a,b){let x=zero(); for(const c of C)x[c]=(a[c]||0)+(b[c]||0);return x;}
function cp(a){return a.map(x=>Object.assign({},x));}
function val(card,c){return c===card.ten?10:c===card.twoValue?5:c===card.six?6:c===card.four?4:2;}
function island(x,card){let max=Math.max(...C.map(c=>x[c]||0)); if(!max)return 0; let ties=C.filter(c=>x[c]===max); let discard=ties.includes(card.twoValue)?card.twoValue:ties.sort((a,b)=>val(card,a)-val(card,b))[0]; let all=C.every(c=>x[c]>0); return C.reduce((s,c)=>s+(c===discard?0:x[c]*(c===card.twoValue&&all?10:val(card,c))),0);}
function potential(x,card){let n=sum(x); if(!n)return 0; let raw=C.reduce((s,c)=>s+x[c]*val(card,c),0); let max=Math.max(...C.map(c=>x[c])); let penalty=Math.max(0,max-(n-max+1))*2; return island(x,card)*0.65+raw*0.35-penalty;}
function delta(base,cargo,card){return potential(add(base,cargo),card)-potential(base,card);}
function loan(choice,cash,cost){let n=Math.max(0,Math.ceil((cost-cash)/10));if(n)choice.loans=n;return choice;}
function decide(t){
 let v=t.view, d=t.decision, m=d.moves, me=v.players[v.you.player], card=v.you.scoringCard, cash=v.you.cash;
 if(d.kind==='deliveryBid'||d.kind==='runoffBid'){
  let value=delta(me.scoringArea,m.cargo,card), seller=v.players[m.seller];
  let n=sum(m.cargo), amount=Math.max(0,Math.floor(value*0.48 + n*0.4));
  if(d.kind==='runoffBid')amount=Math.max(0,amount-m.tiedAt);
  amount=Math.min(amount,m.maxAmount,Math.max(0,cash-2));
  return {kind:d.kind,amount};
 }
 if(d.kind==='sellerDecision'){
  let value=delta(me.scoringArea,m.cargo,card), p=m.price;
  if(m.buyout && value>p*2.35+2 && cash>=p+2) return {kind:'seller',action:'buyout'};
  let out={kind:'seller',action:'accept'};
  if(m.accept.winnerRequired){let best=m.finalists[0], score=Infinity;for(let id of m.finalists){let q=v.players[id];let threat=sum(q.scoringArea)*4-q.loans*3;if(threat<score){score=threat;best=id;}}out.winner=best;}
  return out;
 }
 if(d.kind!=='turn')return t.defaultChoice;
 if(m.repayLoan && cash>=16)return {kind:'repayLoan',count:1};
 if(!m.actionsLeft)return {kind:'endTurn'};
 let best=null, bs=0; function offer(s,x){if(s>bs){bs=s;best=x;}}
 let cargo=sum(me.ship.cargo), holding=sum(me.holdingArea);
 // Bank auction lots are valued as immediate assets, with a premium for productive stock turnover.
 if(m.callBank){for(let a of m.callBank.lots){if(a.holder===v.you.player)continue;
  if(a.lotKind==='cash'){
   let b=m.callBank.biddable, need=a.minBid; if(need>b.count)continue;
   let arr=[]; for(let district of ['factory','harbor'])for(let i=0;i<b[district].length;i++)for(let c of C)for(let k=0;k<b[district][i][c];k++)arr.push({district,i,c,cost:district==='factory'?1.1:3});
   arr.sort((x,y)=>x.cost-y.cost); let cost=arr.slice(0,need).reduce((s,x)=>s+x.cost,0); let gain=a.cash-cost;
   if(gain>1.3){let tiles={factory:lots(4),harbor:lots(5)};for(let x of arr.slice(0,need))tiles[x.district][x.i][x.c]++;offer(gain*0.85+1,{kind:'callBank',lotKind:'cash',lot:a.lot,containers:tiles});}
  }else{let n=sum(a.containers), bid=a.minBid;let gain=n*3.1-bid; if(n&&bid<=cash-3&&gain>1.5)offer(gain*0.8+1,{kind:'callBank',lotKind:'container',lot:a.lot,cash:bid});}
 }}
 // Ship deliveries and efficient anchor purchases.
 if(m.sail){
  if(m.sail.island){let dv=delta(me.scoringArea,me.ship.cargo,card);offer(3+cargo*1.5+Math.max(0,dv)*0.17,{kind:'sail',to:'island'});}
  if(m.sail.ocean && (cargo>0 || holding>0))offer(2.5+cargo*0.8+Math.min(holding,5)*0.3,{kind:'sail',to:'ocean'});
  if(m.sail.bank && m.sail.bank.maxLoad>0){let load=zero(), left=m.sail.bank.maxLoad;for(let c of C){load[c]=Math.min(left,me.holdingArea[c]);left-=load[c];} offer(2+sum(load)*2,{kind:'sail',to:'bank',load});}
  for(let s of m.sail.harbors){let bought=lots(5), cnt=0,cost=0; for(let lot of s.lots)for(let c of C)for(let k=0;k<lot.containers[c] && cnt<m.sail.shipSpace;k++){if(cost+lot.price>cash-3 || lot.price>4)continue;bought[lot.lot][c]++;cnt++;cost+=lot.price;}
   if(cnt)offer(1+cnt*2.5-cost*0.3,{kind:'sail',to:{harbor:s.player},purchase:{bought}});
  }
 }
 if(m.bankLoad && m.bankLoad.maxLoad>0){let load=zero(),left=m.bankLoad.maxLoad;for(let c of C){load[c]=Math.min(left,me.holdingArea[c]);left-=load[c];} offer(1+2*sum(load),{kind:'harborPurchase',load});}
 if(m.harborPurchase){let bought=lots(5), n=0,cost=0;for(let lot of m.harborPurchase.seller.lots)for(let c of C)for(let k=0;k<lot.containers[c]&&n<m.harborPurchase.shipSpace;k++){if(cost+lot.price>cash-3||lot.price>4)continue;bought[lot.lot][c]++;n++;cost+=lot.price;}if(n)offer(n*2-cost*.25,{kind:'harborPurchase',bought});}
 // Factories replenish market or supply cheap bids to the bank.
 if(m.produce && cash>=2){let colors=m.produce.sets[0], fl=cp(me.factoryLots);for(let c of colors)fl[1][c]++;offer(colors.length*1.7+0.1,{kind:'produce',colors,factoryLots:fl});}
 if(m.build.factory && me.factories.length===1 && cash>=14 && sum(v.supply.containers)>30){let colors=m.build.factory.colors;let color=colors[0], sc=-Infinity;for(let c of colors){let s=v.supply.containers[c]+(c===card.two?2:0);if(s>sc){sc=s;color=c;}}offer(3.1,{kind:'build',building:'factory',color});}
 // Buy cheap factory stock for resale, prioritizing larger batches.
 if(m.factoryPurchase){for(let seller of m.factoryPurchase.sellers){let bought=lots(4), hl=cp(me.harborLots), n=0,cost=0;for(let lot of seller.lots)for(let c of C)for(let k=0;k<lot.containers[c]&&n<m.factoryPurchase.harborSpace;k++){if(lot.price>2 || cost+lot.price>cash-5)continue;bought[lot.lot][c]++;hl[1][c]++;cost+=lot.price;n++;}if(n)offer(n*1.6-cost*.25,{kind:'factoryPurchase',from:seller.player,bought,harborLots:hl});}}
 return best||{kind:'endTurn'};
}
`;export{e as default};