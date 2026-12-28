var e=`// Container. All prices and action utilities are in game dollars.
const K = {
  ship: .74, industry: 1.25, trade: 1.54, bank: 1.33, premium: 2.05,
  third: 1.8
};
const C=['red','yellow','green','blue','white'],cards=['wgrby','grbyw','bywgr','rbywg','ywgrb'].map(s=>s.split('').map(x=>C.find(c=>c[0]===x)));
const {min,max,abs,round,exp,floor,ceil}=Math;
function sum(a){return a.reduce((x,y)=>x+y,0)}
function n(o){return o.red+o.yellow+o.green+o.blue+o.white}
function count(l){return sum(l.map(n))}
function empty(){return {red:0,yellow:0,green:0,blue:0,white:0}}
function add(a,b){let z=empty();for(let c of C)z[c]=a[c]+b[c];return z}
function lots(t,p,z){let l=Array.from({length:t},empty);l[p-(t===4?1:2)]=z;return l}
function total(l){return l.reduce(add,empty())}
function clamp(x,a=0,b=1){return min(b,max(a,x))}
function best(a,f){let r,v=-1e8;for(let i of a){let w=f(i);if(w>v){v=w;r=i}}return r}
function units(l){let a=[];l.forEach((z,i)=>{for(let c of C)for(let k=0;k<z[c];k++)a.push({c,i,p:i+l.length-3})});return a}
// Card order is ten, two-value, six, four, two. Discard before totaling.
function score(x,k){
 let [a,b,c,d,e]=cards[k],t=x[a],u=x[b],s=x[c],f=x[d],l=x[e];
 let top=max(t,u,s,f,l),uv=t*u*s*f*l?10:5;
 return 10*t+uv*u+s*6+f*4+l*2-top*(u===top?uv:l===top?2:f===top?4:s===top?6:10)
}
// Enumerate potential repairs to the discard with one or two future cubes.
// Charge more for scarce colors and fade out the option value near the end.
function value(x,k,future,stock){
 let base=score(x,k); if(future<.01)return base;
 let [a,b,c,d,e]=cards[k],linear=7.3*x[a]+5*x[b]+5.3*x[c]+4*x[d]+3.4*x[e];
 let potential=base,y={...x};
 for(let i=0;i<5;i++){
  let q=C[i],cost=5.8+1.4*(1-stock[q]);
  y[q]++;potential=max(potential,score(y,k)-cost);
  for(let j=i;j<5;j++){
   let r=C[j]; y[r]++;
   potential=max(potential,score(y,k)-cost-6.3-1.5*(1-stock[r])-(q===r?1.5:0));
   y[r]--;
  }
  y[q]--;
 }
 return base+future*(.74*(potential-base)+.26*(linear-base))
}
let M;
function init(){
 return {cash:20, hand:empty(), log:cards.map(()=>0), harbor:[], factory:[],
   bids:[], raises:[], variance:1.13, soldF:0, soldH:0, fAge:0, hAge:0, ship:0, del:0}
}
// Public transactions give a ledger even though current cash is private.
// Charge a delivery once, at settlement, and track bank escrow separately.
function observe(turn,id){
 if(!M||turn.decision.id<=M.last)M={p:[init(),init(),init(),init()],last:-1,auctions:0,turns:0,cashRaises:0,high:0,raises:0,cargo:empty()};
 M.last=turn.decision.id;
 let P=M.p;
 for(let e of turn.history){
  let i=e.player,p=P[i],a=e.auction,l=e.price;
  switch(e.type){
   case 'turnStarted':M.turns++;p.fAge++;p.hAge++;break;
   case 'built':p.cash-=e.cost;break;
   case 'wagePaid':P[e.from].cash--;P[e.to].cash++;break;
   case 'produced':p.fAge=0;break;
   case 'factoryPurchased':case 'harborPurchased':{
    let h=e.type==='harborPurchased',s=P[e.seller],b=P[e.buyer],u=units(e.bought);
    b.cash-=l;s.cash+=l;
    if(h){s.soldH+=u.length;s.hAge=0;b.ship+=u.length}
    else{s.soldF+=u.length;s.fAge=0;b.hAge=0}
    for(let x of u)b[h?'harbor':'factory'].push(x.p);
    break}
   case 'repriced':p[e.district==='factory'?'fAge':'hAge']=0;break;
   case 'loanTaken':p.cash+=10*e.count;break;
   case 'loanRepaid':p.cash-=10*e.count;break;
   case 'interestPaid':p.cash-=e.amount;break;
   case 'containersSeized':
    for(let x of e.containers)if(x.location==='scoringArea'&&p.hand[x.color])p.hand[x.color]--;
    break;
   case 'outbid':
    if(e.previous.cash)P[e.previous.holder].cash+=e.previous.cash;
    if(i!==id){
     M.raises++;
     if(a.lotKind==="cash"){
      M.cashRaises++;
      M.high=max(M.high,count(a.containers.harbor)+count(a.containers.factory))
     }
    }
    // Fall through to charge the new bidder.
   case 'auctionStarted':if(a.cash)p.cash-=a.cash;break;
   case 'auctionWon':if(typeof e.won==='number')p.cash+=e.won;break;
   case 'deliveryStarted':M.cargo=e.cargo;break;
   case 'runoffRevealed':for(let a of e.bids)P[a.player].raises.push(a.amount);break;
   // Compare revealed prices to the score change under each possible card.
   case 'bidsRevealed':{
    let z=M.cargo,r=n(z);if(!r)break;
    for(let {player,amount} of e.bids){
     let j=P[player],prev=(sum(j.bids.slice(-8))+7)/(3+min(8,j.bids.length));
     j.variance=.8*j.variance+.2*min(6,(amount/r-prev)**2);j.bids.push(amount/r);
     if(player===id||j.cash<3*r&&amount<=1)continue;
     let g=cards.map((_,k)=>score(add(j.hand,z),k)-score(j.hand,k));
     for(let k=0;k<5;k++){
      let err=abs(amount/r-max(0,.39*(g[k]/r-4)+prev));
      j.log[k]-=.82*min(2.6,err)
     }
    }break}
   case 'deliverySettled':
    if(e.action==='accept')P[e.seller].cash+=2*l;
    M.auctions++;P[e.seller].del+=n(e.containers);P[e.to].cash-=l;P[e.to].hand=add(P[e.to].hand,e.containers);break;
  }
 }
}
function decide(turn){
 const {view:v,decision:{kind,moves:m},defaultChoice:def}=turn;
 const id=v.you.player,ps=v.players,me=ps[id],opp=ps.filter(p=>p.id!==id);
 const card=v.you.scoringCard.id-1;
 observe(turn,id);
 const you=v.you,cash=you.cash,P=M.p,hist=P[id],supply=v.supply.containers;
 const fc=count(me.factoryLots),ship=me.ship.cargo,sc=n(ship),hold=me.holdingArea;
 const sorted=C.map(c=>supply[c]).sort((a,b)=>a-b);
 const end=v.turn.gameEndTriggered,rounds=max(1,M.turns/4),left=sorted[0]+sorted[1],soon=left<=3,late=left<=6;
 const stock=empty();
 for(let c of C){
  let available=min(supply[c],(ps.filter(p=>p.factories.includes(c)).length)*left*.56);
  for(let p of ps)available+=total(p.harborLots)[c]+p.ship.cargo[c]+p.holdingArea[c]*.6+total(p.factoryLots)[c]*.7;
  stock[c]=clamp(available/5)
 }
 const ending=opp.some(p=>C.filter(c=>!supply[c]||supply[c]===1&&p.factories.includes(c)).length>=2);
 const future=end?0:clamp((left-1)*.125+sum(opp.map(p=>min(3,n(p.ship.cargo))))*.065+(ending?-.16:.16));
 const prob=ps.map(p=>{
  let a=P[p.id].log.map((x,k)=>p.id===id?+(k===card):k===card?0:exp(x-max(...P[p.id].log.filter((_,j)=>j!==card))));
  return a.map(x=>x/sum(a))
 });
 // Enumerate the 24 possible assignments of cards to opponents.
 const deals=[];
 if(late){
  let sums=ps.map(()=>cards.map(()=>0)),w=0;
  const [a,b,c]=opp.map(p=>p.id);
  for(let i=0;i<5;i++)if(i!==card)for(let j=0;j<5;j++)if(j!==i&&j!==card)
   for(let k=0;k<5;k++)if(k!==card&&k!==j&&k!==i){
    const q=prob[a][i]*prob[b][j]*prob[c][k];
    sums[a][i]+=q;sums[b][j]+=q;sums[c][k]+=q;w+=q;
    let ks=[];ks[a]=i;ks[b]=j;ks[c]=k;deals.push({q,ks})
   }
  if(w>0){
   for(let {id:t} of opp)prob[t]=sums[t].map(x=>x/w);
   for(let d of deals)d.q/=w;
  }
 }
 function island(p,z){return sum(prob[p.id].map((q,k)=>q*score(z,k)))}
 const standings=ps.map(p=>(p.id===id?cash+(you.delivery?.escrow||0):P[p.id].cash)-p.loans*11+island(p,p.scoringArea)+3*(n(p.ship.cargo)+n(p.holdingArea))+2*count(p.harborLots));
 for(let a of v.bank.auctions)standings[a.holder]+=a.lotKind==="container"?3*n(v.bank.containerLots[a.lot]):v.bank.cashLots[a.lot];
 // Tiebreak in hundredths. Bank bids are already out of players' hands.
 function chance(mine,extra,cubes=0,winner=-1,z=null,payment=0){
  let r=0;
  for(let {q,ks} of deals){
   let share=1;
   for(let p of opp){
    let j=p.id,k=ks[j],x=p.scoringArea;
    let final=standings[j]-island(p,x)+score(j===winner?add(x,z):x,k);
    final+=count(p.factoryLots)*.01+(extra===j?1:0)-(winner===j?payment:0);
    let diff=mine+.01*(fc+cubes)-final;
    if(diff<-.001){share=0;break}
    if(abs(diff)<.001)share++
   }
   if(share)r+=q/share
  }
  return r
 }
 const lead=standings[id]-max(...opp.map(p=>standings[p.id]));
 const threat=p=>clamp(1+(standings[p.id]-standings[id])/(late?14:30),.1,1.65);
 const ownBase=value(me.scoringArea,card,future,stock);
 function gain(z){return value(add(me.scoringArea,z),card,future,stock)-ownBase}
 function immediate(z){return score(add(me.scoringArea,z),card)-score(me.scoringArea,card)}
 function estimate(p,z){let x=p.scoringArea;return (island(p,add(x,z))-island(p,x))*(1-.54*future)+.54*future*n(z)*4.45}
 function mean(a,prior,w){return (sum(a)+prior*w)/(a.length+w)}
 function rate(p){return mean(P[p.id].bids.slice(-10),2.14,2.3)}
 function predicted(p,z){
  let r=n(z),val=estimate(p,z)/r;
  let diverse=C.filter(c=>z[c]).length;
  let s=clamp(rate(p)+.29*(val-4)+.14*(diverse-1)-.27*(r-diverse),0,7);
  return min(max(0,P[p.id].cash+.4),r*s)
 }
 function loans(cost){return cost>cash?{loans:ceil((cost-cash)/10)}:{}}
 if(kind==='deliveryBid'||kind==='runoffBid'){
  let z=m.cargo,r=n(z),delta=gain(z),now=immediate(z),tied=m.tiedAt||0,seller=ps[m.seller];
  let rest=opp.filter(p=>p.id!==m.seller),rival=max(...rest.map(p=>predicted(p,z)));
  let target;
  {
   // Choose a bid against a distribution of the highest competing bid.
   let bids=rest.map(p=>predicted(p,z)),sd=rest.map(p=>clamp(Math.sqrt(P[p.id].variance),.58,1.6)*r**.79);
   let top=0,price=0,prob0=0;
   let worth=delta*(cash+tied<8 ? .89:.99);
   let spoil=max(0,mean(rest.map(p=>(estimate(p,z)-rival)*threat(p)),0,0))*.34;
   let expected=0;
   for(let b=0;b<=min(52,ceil(max(delta,rival+3*r)));b++){
    let pr=1;
    for(let j=0;j<2;j++)pr*=1/(1+exp(-1.65*(b+.1-bids[j])/sd[j]));
    let buyout=clamp((estimate(seller,z)*.32-b)/max(1,r)+.38,0,.82);
    expected+=(pr-prob0)*b;
    let utility=(pr*(worth-b+spoil)-(.34+.43*threat(seller))*(pr*b-expected))*(1-buyout);
    if(utility>top){top=utility;price=b}
    prob0=pr
   }
   target=clamp(price,0,min(delta*.85,3.5*r+.4*max(0,delta-5*r)));
   if(tied){
    let extra=mean(rest.flatMap(p=>P[p.id].raises),1,3);
    target=min(.85*delta,tied+clamp(round(extra+.25+max(0,delta-tied-5)*.08),1,3))
   }
  }
  target*=clamp(1.09-.09*threat(seller),.85,1.1);
  if(cash+tied-target<6&&future>.4&&delta-target<max(4,r*2.35))target*=.84;
  let amount=max(0,round(target)-tied);
  let reserve=late?0:min(5,round(left*.34));
  if(cash+tied-target<9&&future>.6&&delta-target<r*2.4&&now-target<7)amount=max(0,amount-1);
  amount=min(amount,m.maxAmount,max(0,cash-round(reserve)));
  if(amount+tied<round(target)&&target>=tied+cash-.3&&delta-tied-cash>=max(4,r*1.9)&&(late||now-cash-tied>6))amount=min(cash,m.maxAmount);
  if((soon||now>15)&&target>tied&&delta-max(cash+tied,round(target))>5&&cash+tied<target&&me.loans===0&&tied+cash+6>=target)
   amount=min(m.maxAmount,round(target)-tied);
  amount=clamp(round(amount),0,m.maxAmount);
  return {kind,amount,...loans(amount)}
 }
 if(kind==='sellerDecision'){
  let z=m.cargo,p=m.price,winner=best(m.finalists,j=>-standings[j]-.72*estimate(ps[j],z));
  if(end){
   let without=standings[id]-3*sc;
   let win=j=>chance(without+2*p,-1,0,j,z,p);
   winner=best(m.finalists,win);
   if(m.buyout&&chance(without+immediate(z)-p-m.buyout.loansNeeded,-1)>win(winner)+.001)
     return {kind:'seller',action:'buyout',...loans(p)};
   if(!m.buyout||win(winner)>chance(without+immediate(z)-p-m.buyout.loansNeeded,-1)+.001)
     return m.accept.winnerRequired?{kind:'seller',action:'accept',winner}:def
  }
  let b=gain(z),denial=clamp((estimate(ps[winner],z)-p)*threat(ps[winner])*(cash>=p+5 ? .51:.22),0,b*.6);
  if(m.buyout&&(b+denial>3*p+m.buyout.loansNeeded*4+(cash-p<4?1:0)||p===0&&b>=0))
   return {kind:'seller',action:'buyout',...loans(p)};
  return m.accept.winnerRequired?{kind:'seller',action:'accept',winner}:def
 }
 if(kind==='seizure'){
  let p=ps[m.defaulter];return best(m.choices,a=>{let z={...p.scoringArea};m.locations.forEach((l,i)=>{if(l==='scoringArea')z[a.containers[i].color]--});return -island(p,z)})||def
 }
 if(kind!=='turn')return def;
 if(m.repayLoan)return {kind:'repayLoan',count:m.repayLoan.max};
 if(!m.actionsLeft)return def;
 const fresh=m.actionsLeft===2;
 // Keep the highest priority candidate. Recompute after each action.
 let choice=def,priority=.001;
 function offer(x,a){if(x>priority){priority=x;choice=a}}
 const hprices=opp.flatMap(p=>P[p.id].harbor.slice(-6));
 const market=opp.flatMap(p=>units(p.harborLots)),items=opp.flatMap(p=>units(p.factoryLots));
 const floorH=min(6,...market.map(x=>x.p)),floorF=min(4,...items.map(x=>x.p));
 const hSales=hprices.length,fSales=sum(opp.map(p=>min(6,P[p.id].factory.length)));
 let hp=clamp(round(mean(hprices,4.25,3)+.51),4,6);
 const fp=3;
 if(floorH<hp&&market.length>=2&&mean(hprices,4,1)<hp-.38)hp=max(3,hp-1);
 if(rounds>3&&hSales<min(10,rounds*.55))hp=3;
 let hFlow=clamp((sum(opp.map(p=>P[p.id].ship))+2)/(rounds*1.3+2));
 let fFlow=clamp((sum(opp.map(p=>P[p.id].factory.length))+2)/(rounds*1.5+2));
 const raises=M.raises;
 const bankBusy=clamp(raises/3);
 const lotsize=max(...v.bank.cashLots);
 const bankNeed=lotsize>=4||raises>=2;
 const sellRate=max(...opp.map(rate)),weak=clamp((2.62-sellRate)*1.52)*clamp(M.auctions/4);
 const cold=clamp((rounds-4)*.32)*clamp(1-sum(opp.map(p=>P[p.id].del))/max(1,rounds*.65));
 const premium=K.premium*clamp(1.1-weak*.84-cold*.21,.18,1);
 hp=clamp(hp+1,3,6);
 // Hold for $3 each or resell. Only pay a premium for an active delivery market.
 if(m.callBank)for(let b of m.callBank.lots){
  let {lotKind,lot,minBid:d,holder}=b;
  if(lotKind==='container'){
   let r=n(b.containers),vol=min(r,5),extra=premium*future*min(6,vol*1.82);
   let cap=3*r+(cash>=3*r+6&&r>=2&&future>.3?floor(premium*future*vol*.72):0);
   let gain=3*r-d+extra;
   if(d<=cash&&r&&gain>=.55&&d<=cap){
    let bid=d;
    if(raises&&gain>=2&&cash>=3*r+3)bid+=min(max(0,3*r-1-d),ceil(bankBusy*max(2,r*1.3)));
    if(gain>1&&r>=2&&M.raises&&d<=cash-4&&d>=3*r-1&&premium>1.25&&cash>=3*r+6)bid=max(bid,min(cap,3*r+1));
    if(cash-bid<5&&d<bid)bid=d;
    offer(((gain-(cash-bid<5?1.5:0))*(raises ? .65:1)+(holder!=null ? .52:0)-(cash-bid<4&&cash>=4?1.7:0))*K.bank,{kind:'callBank',lotKind,lot,cash:bid})
   }
  }else{
   let containers={factory:Array.from({length:4},empty),harbor:Array.from({length:5},empty)},u=units(me.factoryLots),h=units(me.harborLots);
   let price=0;
   const maxStock=max(...opp.map(p=>count(p.factoryLots)+count(p.harborLots)+sum(p.reserveTokens.factory)+sum(p.reserveTokens.harbor)));
   // If the cash prize justifies it, jump straight to a bid nobody can raise.
   let need=d;
   if(maxStock>d&&maxStock<=fc&&M.cashRaises>=1&&b.cash>=1.31*maxStock&&b.cash>=5)need=maxStock;
   for(let k=0;k<need;k++){
    let isF=k<u.length,x=isF?u[k]:h[k-u.length];containers[isF?'factory':'harbor'][x.i][x.c]++;
    price+=isF?clamp(fp*fFlow*.41,.28,1.3):max(2,hp*hFlow*.72)
   }
   let gain=b.cash-price+(need>d ? .62*(need-d):0);
   if(d>=2&&d>u.length&&cash>=6)gain-=.9;
   if(d>=2&&b.cash<d*1.5&&fFlow>.5&&cash>=5)gain-=1.5;
   if(gain>0)offer((gain+(cash<=4?1:0)+(holder!=null ? .45:0))*K.bank,{kind:'callBank',lotKind,lot,containers})
  }
 }

 // Expansion to three factories is mainly for winning contested cash lots.
 const build=m.build.factory;
 if(build&&me.factories.length===1&&left>=12&&cash>=9&&fFlow>.54){
  let color=best(build.colors,c=>supply[c]*.3-ps.filter(p=>p.factories.includes(c)).length*.5+(c===cards[card][0]?1.3:c===cards[card][2] ? .62:0));
  offer(K.industry*(rounds<3?4.3:hist.soldF>=rounds*.5&&fSales>=4?3.1:1.5),{kind:'build',building:'factory',color});
 }
 if(build&&me.factories.length===2&&cash>=14&&left>=8&&M.raises>=3&&(M.high>=3||M.cashRaises>=2||M.raises>=6&&cash>=20)&&max(...v.bank.cashLots)>=5){
   let color=best(build.colors,c=>supply[c]-.6*ps.filter(p=>p.factories.includes(c)).length);
   offer(K.third*2.45,{kind:'build',building:'factory',color});
 }
 if(m.build.warehouse&&me.warehouses===1&&left>=10&&cash>=9&&hFlow>.6&&(hSales>=2&&hist.soldH>=1||hSales>=4))
  offer(K.trade*(items.length>=2?4.1:2.55),{kind:'build',building:'warehouse'});
 if(m.produce&&m.produce.count&&cash>=1){
  let z=total(me.factoryLots);
  for(let colors of m.produce.sets){
   let finish=sorted.filter(x=>!x).length+colors.filter(c=>supply[c]===1).length>=2;
   let t={...z};for(let c of colors)t[c]++;
   let price=fp;
   if(fc>=me.factories.length&&hist.fAge>=1&&floorF<fp&&!bankNeed)price=max(2,price-1);
   if(bankNeed&&M.raises>=3&&cash>=5&&floorF>=2)price=4;
   let profit=m.produce.count*(min(2.5,price)*.85*fFlow+.24)-1+(bankNeed&&fc<=1?1.1:0);
   let x=(profit+(fc===0 ? .46:.06)+.36*(cash<4?1:0)+.1*sum(colors.map(c=>1-stock[c])))*K.industry;
   if(finish){
    let win=chance(standings[id]-1,(id+3)%4,colors.length);
    let ready=fresh&&sc&&me.ship.location==='ocean';
    x=win>.71?60:win>.53&&(!sc||ending)?8:win>.33 ? .4:-2;
    if(ready&&win<.8&&win>.04)x=9;
   }
   if(!finish&&x<.1&&fc===0&&cash>=3)x=.22;
   if(end)x=-1;
   offer(x,{kind:'produce',colors,factoryLots:lots(4,price,t)})
  }
 }
 if(m.factoryPurchase)for(let s of m.factoryPurchase.sellers){
  let p=ps[s.player],u=units(p.factoryLots),bought=Array.from({length:4},empty),z=total(me.harborLots),cost=0;
  u.sort((a,b)=>a.p-b.p+stock[a.c]*.4-stock[b.c]*.4);
  for(let k=0;k<min(m.factoryPurchase.harborSpace,u.length);k++){
   let a=u[k];cost+=a.p;if(cost>cash)break;
   bought[a.i][a.c]++;z[a.c]++;
   let size=k+1,price=hp;
   if(rounds<=3&&market.length===0)price=max(price,4);
   if(hSales>3&&mean(hprices,0,0)<=3.8)price=min(4,price);
   let margin=size*(2+(min(price-.35,mean(hprices,4.35,4)+.32)-2.15)*hFlow)-cost;
   let profit=margin-.16*cost*threat(p)+.45+(size-1)*.33;
   if(cash-cost<4)profit-=1.2;
   if(cost>size*2)profit-=.66*threat(p)*(cost-2*size);
   if(end)profit=2*size-cost-.25*cost*threat(p);
   if(!end&&cost<=2*size&&cash>=cost+5)profit=max(.12,profit);
   if(!end&&cost>=3*size&&hFlow<.65)profit=-1;
   offer(profit*K.trade,{kind:'factoryPurchase',from:p.id,bought:bought.map(a=>({...a})),harborLots:lots(5,price,{...z})})
  }
 }
 for(let h of [true,false]){
  let district=h?'harbor':'factory',l=h?me.harborLots:me.factoryLots,u=units(l);
  if(!u.length||end)continue;
  let age=h?hist.hAge:hist.fAge,price=h?hp:fp,lo=min(...u.map(a=>a.p));
  if(age>=(h?1:2)&&lo>=price)price=max(h?(age>=2||cash<5?3:4):bankNeed&&cash>=4?3:2,lo-1);
  if(!h&&age>=4&&lo===2&&fFlow<.24&&cash<6)price=1;
  if(age>=1&&lo>price)offer(age>=2?1.55:.59,{kind:'reprice',district,lots:lots(l.length,price,total(l))})
 }
 // Compare selling with subsidy to buying out, including the advantage
 // a cheap sale gives to a rival who can use these colors.
 function revenue(z){
  let r=n(z),pred=opp.map(p=>predicted(p,z)),high=max(...pred);
  let adj=high+min(1.5,.7*r)*(.52+.51/(1+.13*M.auctions));
  let bestBidder=opp[pred.indexOf(high)],their=estimate(bestBidder,z);
  let deny=clamp((their-adj),0,5*r)*clamp(threat(bestBidder),.18,1.32);
  let caution=clamp(.14+weak*.19+cold*.32+(late ? .16:0),0,.86);
  let mine=gain(z)-adj;
  let buy=mine-(cash<adj+3?1.6:0);
  return max(adj*2-caution*deny,buy)
 }
 let rev=sc?revenue(ship):0,loc=me.ship.location,ocean=loc==='ocean';
 let raise=(rev-3*sc);
 if(sc&&((end&&ocean&&chance(standings[id],-1)<.98&&(raise!==0||lead<=0))||(!end&&raise>(cash<4&&sc>=2?-.35:.35)))){
  let q=max(.01,raise)*(sc===1 ? .65:1)+.27*sc;
  if(sc===5||late||cash<4)q+=1;
  if(ocean)offer(K.ship*q*(fresh&&cash>=4&&!end ? .26:1),{kind:'sail',to:'island'});
  else offer(K.ship*q*.68,{kind:'sail',to:'ocean'})
 }
 // At most 63 candidate subsets per source. Sailing from the ocean includes
 // the anchor purchase, while a docked ship can reload in a single action.
 if(sc<5){
  for(let p of [...opp,me]){
   const bank=p===me,here=bank?loc==='bank':loc.harbor===p.id;
   let u=bank?units([hold]).map(x=>({...x,p:3})):units(p.harborLots);
   if(!u.length)continue;
   if(bank){
    // Consider different colours first when there are more pieces than slots.
    let seen=empty();for(let x of u)x.number=seen[x.c]++;
    u.sort((a,b)=>a.number-b.number);u=u.slice(0,6)
   }
   let limit=min(5-sc,u.length);
   for(let mask=1;mask<1<<u.length&&mask<64;mask++){
    let load=empty(),bought=Array.from({length:5},empty),cost=0,r=0;
    for(let j=0;j<u.length;j++)if(mask&(1<<j)){let a=u[j];load[a.c]++;bought[a.i][a.c]++;cost+=a.p;r++}
    if(r>limit||!bank&&cost>cash)continue;
    let z=add(ship,load),val=revenue(z),gain=val-max(rev,sc*3)-cost;
    let profit=gain-(bank?0:.16*threat(p)*cost)+(here ? .33:0);
    if(bank)profit*=.85;
    if(!bank&&r>=2)profit+=.5;
    if(!bank&&cost>r*3&&r===1&&P[p.id].cash>cash+6)profit-=.6;
    if(!bank&&cash-cost<3)profit-=.8;
    if(!bank&&cost<=2*r)profit=max(profit,r-.1);
    if(!sc&&r===1&&!bank&&cost>=4)profit-=.55;
    if(end||ending&&lead>0)profit=bank?-2:3*r-cost-.2*cost*threat(p);
    if(!bank&&gain<0&&cost>=3*r)continue;
    let action=here?{kind:'harborPurchase',...(bank?{load}:{bought})}:ocean?bank?{kind:'sail',to:'bank',load}:{kind:'sail',to:{harbor:p.id},purchase:{bought}}:{kind:'sail',to:'ocean'};
    offer(K.ship*profit*(here||ocean?1:.69),action)
   }
  }
 }
 if(!ocean&&!end)offer(.28,{kind:'sail',to:'ocean'});
 return choice
}

`;export{e as default};