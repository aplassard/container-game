var e=`"use strict";
const colors = ["red","yellow","green","blue","white"];
const cards = [[6,2,5,4,10],[5,4,10,6,2],[2,5,4,10,6],[10,6,2,5,4],[4,10,6,2,5]];
const zero = () => ({red:0,yellow:0,green:0,blue:0,white:0});
const lots = n => Array.from({length:n},zero);
const sum = a => a.reduce((x,y)=>x+y,0);
const vec = o => colors.map(c=>o[c]);
const count = o => sum(vec(o));
const add = (a,b) => a.map((v,i)=>v+b[i]);
// Card values use 5 to identify the two-value color. It takes priority
// in a discard tie, even when the full set makes it worth ten.
function score(a,v){
  let mx=0,discard=11,total=0,full=true,bonus=0;
  for(let i=0;i<5;i++){
    let n=a[i];
    if(!n) full=false;
    total+=n*v[i];
    if(v[i]===5) bonus=n*5;
    let d=v[i]===5?0:v[i];
    if(n>mx || n===mx && d<discard){mx=n;discard=d;}
  }
  return total+(full?bonus:0)-mx*(discard===0?(full?10:5):discard);
}
// Estimate the value of keeping an island position open. Try adding
// one or two colors at a shadow cost of six each, then blend with a
// per-container baseline. Only the exact score matters at the end.
function value(a,v,late){
  let s=score(a,v), best=s;
  for(let i=0;i<5;i++){
    a[i]++;
    best=Math.max(best,score(a,v)-6);
    for(let j=i;j<5;j++){
      a[j]++;
      best=Math.max(best,score(a,v)-12);
      a[j]--;
    }
    a[i]--;
  }
  let base=sum(a)*5.9;
  return late*s+(1-late)*(.68*best+.32*base);
}
// State is private to one seat for the duration of a game.
let sales=[];
// Reconstruct public balances and update card likelihoods at each reveal.
let balance=[20,20,20,20],areas=Array.from({length:4},()=>Array(5).fill(0));
let odds=areas.map(a=>a.map(()=>1)),bidding=balance.map(()=>[0,0]),lastCargo;
function observe(history,w){
  for(let e of history){
    let i=e.player;
    switch(e.type){
      case "built": balance[i]-=e.cost; break;
      case "interestPaid": balance[i]-=e.amount;break;
      case "loanTaken":balance[i]+=10*e.count;break;
      case "loanRepaid":balance[i]-=10*e.count;break;
      case "wagePaid":balance[e.from]-=e.amount;balance[e.to]+=e.amount;break;
      case "factoryPurchased":case "harborPurchased":
        balance[e.buyer]-=e.price;balance[e.seller]+=e.price;
        sales.push([e.type,e.price/sum(e.bought.map(count)),e.buyer]);break;
      case "auctionStarted":case "outbid":
        if(e.previous?.lotKind==="container")balance[e.previous.holder]+=e.previous.cash;
        if(e.auction.lotKind==="container")balance[i]-=e.auction.cash;
        break;
      case "auctionWon":if(e.lotKind==="cash")balance[i]+=e.won;break;
      case "deliveryStarted":lastCargo=vec(e.cargo);break;
      case "deliverySettled":
        if(e.action==="accept"){
          balance[e.seller]+=2*e.price;balance[e.winner]-=e.price;
        }else balance[e.seller]-=e.price;
        areas[e.to]=add(areas[e.to],vec(e.containers));break;
      case "containersSeized":
        for(let x of e.containers)if(x.location==="scoringArea")areas[i][colors.indexOf(x.color)]--;
        break;
      case "bidsRevealed":
        if(!lastCargo)break;
        for(let b of e.bids){
          let j=b.player,base=areas[j],after=add(base,lastCargo),k=sum(lastCargo);
          let [paid,size]=bidding[j],rate=(paid+3)/(size+1);
          bidding[j]=[paid+b.amount,size+k];
          if(b.amount>=balance[j]-1)continue;
          let weights=odds[j].map((q,t)=>{
            let g=value(after,cards[t],.2)-value(base,cards[t],.2);
            let error=b.amount-.5*g-.35*k*(rate-3);
            return q*(.25+Math.exp(-.5*(error/(1.5+.65*k))**2));
          });
          odds[j]=weights.map(q=>q/sum(weights));
        }
    }
  }
  balance[w.you.player]=w.you.cash+(w.you.delivery?.escrow||0);
  areas=w.players.map(p=>vec(p.scoringArea));
}
// Opponents hold distinct cards. Enumerate the 24 assignments and
// weight each by the product of its three bid likelihoods.
function scenarios(w){
  let id=w.you.player,card=w.you.scoringCard.id-1;
  let players=w.players.filter(p=>p.id!==id), result=[];
  let indices=[0,1,2,3,4].filter(t=>t!==card);
  for(let x of indices)for(let y of indices)for(let z of indices){
    if(x===y||x===z||y===z)continue;
    let types=[],weight=1;
    types[id]=card;
    [x,y,z].forEach((t,i)=>{
      let j=players[i].id;
      types[j]=t;weight*=odds[j][t];
    });
    result.push({types,weight});
  }
  return result;
}
// Include escrowed bank prizes because these auctions settle at game end.
function liquidation(w){
  const totals=w.players.map(p=>{
    const cargo=count(p.ship.cargo)+count(p.holdingArea);
    return balance[p.id]-11*p.loans+3*cargo+2*sum(p.harborLots.map(count));
  });
  for(const a of w.bank.auctions){
    const prize=a.lotKind==="cash"?w.bank.cashLots[a.lot]:3*count(w.bank.containerLots[a.lot]);
    totals[a.holder]+=prize;
  }
  return totals;
}

// Compare final margins under each assignment. A clipped margin favors
// winning close games over increasing the lead in a decided game.
function terminal(w,m,kind){
  const id=w.you.player, stage=kind==="sellerDecision";
  const seller=stage?id:m.seller, t=m.tiedAt||0;
  const b=vec(m.cargo), k=sum(b);
  const other=w.players.filter(p=>p.id!==seller && p.id!==id &&
    (!m.runoffBidders || m.runoffBidders.includes(p.id)));
  const base=liquidation(w);
  base[seller]-=3*k;
  let direct=[],extra=[];
  for(let i=0;i<4;i++){
    direct[i]=cards.map(v=>base[i]+score(areas[i],v));
    extra[i]=cards.map(v=>score(add(areas[i],b),v)-score(areas[i],v));
  }
  let opts=stage?m.finalists.slice():Array.from({length:Math.min(45,m.maxAmount)+1},(_,i)=>i);
  if(stage&&m.buyout)opts.push(id);
  let utility=opts.map(()=>0);
  for(let {types,weight} of scenarios(w)){
    let totals=types.map((c,i)=>direct[i][c]), gains=types.map((c,i)=>extra[i][c]);
    let expected=other.map(p=>Math.min(balance[p.id]+10*(2-p.loans),Math.max(t,Math.round(.57*gains[p.id]))));
    let max=Math.max(0,...expected),rival=other[expected.indexOf(max)]?.id;
    for(let j=0;j<opts.length;j++){
      let q=opts[j],price=stage?m.price:Math.max(max,t+q);
      let winner=stage?q:(t+q>=max?id:rival);
      let buyout=stage?winner===id:(gains[seller]>price*3 && balance[seller]+10*(2-w.players[seller].loans)>=price);
      let s=totals.slice();
      if(buyout)s[seller]+=gains[seller]-price;
      else{
        s[seller]+=price*2;
        s[winner]+=gains[winner]-price;
        if(!stage&&winner===id)s[id]-=Math.max(0,Math.ceil((q-m.cash)/10));
      }
      let margin=s[id]-Math.max(...s.filter((x,i)=>i!==id));
      utility[j]+=weight*(Math.max(-1,Math.min(1,margin/5))+.01*margin);
    }
  }
  let q=opts[utility.indexOf(Math.max(...utility))];
  if(stage){
    if(q===id)return {kind:"seller",action:"buyout",loans:m.buyout.loansNeeded};
    return m.accept.winnerRequired?{kind:"seller",action:"accept",winner:q}:{kind:"seller",action:"accept"};
  }
  return {kind,amount:q,loans:Math.max(0,Math.ceil((q-m.cash)/10))};
}

// Spend the least valuable stock first when bidding on a cash lot.
function cashBid(m,b){
  const containers={factory:lots(4),harbor:lots(5)};
  let remaining=b.minBid, harborCount=0;
  for(const district of ["factory","harbor"]){
    for(const [i,lot] of m.callBank.biddable[district].entries()){
      for(const color of colors){
        const take=Math.min(lot[color],remaining);
        containers[district][i][color]=take;
        remaining-=take;
        if(district==="harbor") harborCount+=take;
      }
    }
  }
  return {
    move:{kind:"callBank",lotKind:"cash",lot:b.lot,containers},
    harborCount
  };
}

function decide({history,view:w,decision:{kind,moves:m},defaultChoice}){
  let id=w.you.player,p=w.players[id],v=cards[w.you.scoringCard.id-1],cash=w.you.cash;
  let supply=vec(w.supply.containers),left=supply.slice().sort((a,b)=>a-b)[1];
  let late=Math.max(0,1-left/6),a=vec(p.scoringArea),cargo=vec(p.ship.cargo),n=sum(cargo);
  observe(history,w);
  if(w.turn.gameEndTriggered && kind!=="turn" && m.cargo && w.players.length===4)return terminal(w,m,kind);
  // Track demand separately from the purchases we made ourselves.
  const recent = type=>sales.filter(s=>s[0]===type&&s[2]!==id).slice(-10);
  const fs=recent("factoryPurchased"),hs=recent("harborPurchased");
  const highF=fs.some(s=>s[1]>=3)&&fs.filter(s=>s[1]>=3).length>=fs.length*.25;
  const highH=hs.some(s=>s[1]>=5)&&hs.filter(s=>s[1]>=5).length>=hs.length*.25;
  const loan = cost=>Math.max(0,Math.ceil((cost-cash)/10));
  const baseValue=value(a,v,late);
  const gain = b=>value(add(a,b),v,late)-baseValue;
  if(kind==="sellerDecision"){
    let g=gain(vec(m.cargo));
    if(m.buyout && g>m.price*3.15+loan(m.price)*4) return {kind:"seller",action:"buyout",loans:m.buyout.loansNeeded};
    return defaultChoice;
  }
  if(kind==="deliveryBid"||kind==="runoffBid"){
    let g=gain(vec(m.cargo)),t=m.tiedAt||0;
    let k=count(m.cargo),rate=kind==="runoffBid"?.72:.49;
    if(left<=1)rate+=.07;
    if(g>k*7)rate+=.08;
    if(g<k*4)rate-=.1;
    if(cash>=28)rate+=.04;
    if(cash<=8 && left>2)rate-=.06;
    let amount=Math.min(m.maxAmount,Math.max(0,Math.round(g*rate)-t));
    if(amount>cash && left>1) amount=Math.min(amount,Math.max(cash,Math.floor(g*.6-5)-t));
    return {kind,amount,loans:loan(amount)};
  }
  if(kind!=="turn") return defaultChoice;
  if(m.repayLoan && (cash>=16||w.turn.gameEndTriggered)) return {kind:"repayLoan",count:1};
  if(!m.actionsLeft) return defaultChoice;
  // Re-evaluate the available actions after every move. A score of
  // zero represents passing, so actions need a positive justification.
  let best=0,choice=defaultChoice;
  function offer(s,c){if(s>best){best=s;choice=c}}
  let h=sum(p.harborLots.map(count)),f=sum(p.factoryLots.map(count));
  let fp=highF?3:2,hp=highH?5:4;
  if(f>=2 && !highF && fs.length>=4 && fs.every(s=>s[1]<2))fp=1;
  if(h>=2 && !highH && hs.length>=4 && hs.every(s=>s[1]<4))hp=3;
  let cheapF=0,cheapH=0;
  for(let q of w.players)if(q!==p){
    cheapF+=sum(q.factoryLots.slice(0,2).map(count));
    cheapH+=sum(q.harborLots.slice(0,3).map(count));
  }
  if(!highH&&cheapH>=3&&hs.length<3)hp=3;
  if(!highF&&f>=3&&cheapF>=4&&fs.length<3)fp=1;
  const ships=w.players.filter(q=>q.id!==id && count(q.ship.cargo)<4);
  let market=sum(w.players.filter(q=>q.id!==id).map(q=>sum(q.harborLots.map(count))));
  // When production can end the game, estimate our lead after wages.
  let imminent=left<=1;
  if(imminent && !w.turn.gameEndTriggered && w.players.length===4 && m.produce){
    let set=m.produce.sets.find(s=>supply.filter((x,i)=>x===0||x===1&&s.includes(colors[i])).length>=2);
    if(set){
      const totals=liquidation(w);
      let ahead=0,weight=0;
      for(let s of scenarios(w)){
        let points=s.types.map((t,i)=>totals[i]+score(areas[i],cards[t]));
        points[id]--;
        points[(id+3)%4]++;
        if(points[id]>=Math.max(...points))ahead+=s.weight;
        weight+=s.weight;
      }
      if(ahead>=weight*.45){
        let factoryLots=p.factoryLots.map(l=>({...l}));
        for(let c of set)factoryLots[0][c]++;
        offer(20,{kind:"produce",colors:set,factoryLots,loans:m.produce.loansNeeded});
      }
    }
  }
  // Remaining turns belong to this seat alone. Take immediate gains.
  if(w.turn.gameEndTriggered){
    if(m.callBank)for(let b of m.callBank.lots){
      if(b.lotKind==="container"){
        let profit=3*count(b.containers)-b.minBid;
        if(profit>0)offer(profit,{kind:"callBank",lotKind:"container",lot:b.lot,cash:b.minBid,loans:b.loansNeeded});
      }else if(b.cash>b.minBid*2){
        const bid=cashBid(m,b);
        offer(b.cash-2*bid.harborCount,bid.move);
      }
    }
    if(m.sail?.island)offer(1,{kind:"sail",to:"island"});
    if(m.sail?.ocean&&n)offer(.1,{kind:"sail",to:"ocean"});
    let offers=m.sail?.harbors||(m.harborPurchase?[m.harborPurchase.seller]:[]);
    for(let s of offers){
      let bought=lots(5),k=0;
      for(let l of s.lots)if(l.price===2)for(let c of colors){
        let take=Math.min(l.containers[c],5-n-k,Math.floor(cash/2)-k);
        bought[l.lot][c]=take;k+=take;
      }
      if(k) offer(k,m.sail?{kind:"sail",to:{harbor:s.player},purchase:{bought}}:{kind:"harborPurchase",bought});
    }
    if(m.factoryPurchase)for(let s of m.factoryPurchase.sellers){
      let bought=lots(4),harborLots=p.harborLots.map(l=>({...l})),k=0;
      for(let l of s.lots)if(l.price===1)for(let c of colors){
        let take=Math.min(l.containers[c],m.factoryPurchase.harborSpace-k,cash-k);
        bought[l.lot][c]=take;harborLots[0][c]+=take;k+=take;
      }
      if(k)offer(k,{kind:"factoryPurchase",from:s.player,bought,harborLots});
    }
    return choice;
  }
  if(h&&hp===3&&count(p.harborLots[2])&&h===p.warehouses){
    let l=lots(5);
    for(let x of p.harborLots)for(let c of colors)l[1][c]+=x[c];
    offer(5.5,{kind:"reprice",district:"harbor",lots:l});
  }
  if(f&&fp===1&&count(p.factoryLots[1])&&f===p.factoryStorage){
    let l=lots(4);
    for(let x of p.factoryLots)for(let c of colors)l[0][c]+=x[c];
    offer(5.5,{kind:"reprice",district:"factory",lots:l});
  }
  if(m.sail?.island) offer(n>=3||left<=2||market===0?12:5,{kind:"sail",to:"island"});
  if(m.sail?.ocean){
    const priority=n&&imminent ? 14 : (n||market||count(p.holdingArea) ? 8 : 1);
    offer(priority,{kind:"sail",to:"ocean"});
  }
  if(m.sail?.bank||m.bankLoad){
    let b=m.sail?.bank||m.bankLoad,load=zero(),k=0;
    for(let c of colors){load[c]=Math.min(b.holdingArea[c],b.maxLoad-k);k+=load[c]}
    if(k) offer(7+k,m.bankLoad?{kind:"harborPurchase",load}:{kind:"sail",to:"bank",load});
  }
  if(m.callBank) for(let b of m.callBank.lots){
    if(b.lotKind==="container"){
      let k=count(b.containers),profit=k*(left<=1?3:5)-b.minBid;
      if(profit>=3 && b.minBid<=k*3 && b.minBid<=cash) offer(1+profit*.8,{kind:"callBank",lotKind:"container",lot:b.lot,cash:b.minBid});
    }else if(b.cash>=b.minBid*2+1){
      const bid=cashBid(m,b);
      offer(4+b.cash-b.minBid*1.4,bid.move);
    }
  }
  // Prefer mixed cargo and consider its value if we buy it back.
  let sellers=m.sail?.harbors|| (m.harborPurchase?[m.harborPurchase.seller]:[]);
  for(let s of sellers){
    let bought=lots(5),k=0,cost=0,diverse=0,seen=cargo.slice();
    for(let l of s.lots) for(let c of colors){
      let j=colors.indexOf(c);
      let take=Math.min(l.containers[c],5-n-k,Math.floor((cash-cost)/l.price));
      if(l.price>4 || highH&&l.price>3) continue;
      bought[l.lot][c]=take;k+=take;cost+=take*l.price;
      if(take&&!seen[j]) diverse++;
      seen[j]+=take;
    }
    let potential=gain(seen)-gain(cargo);
    if(k) offer(1+2*k+diverse*.8-cost*.65+potential*.25+(n+k>=4?3:0),m.sail?{kind:"sail",to:{harbor:s.player},purchase:{bought}}:{kind:"harborPurchase",bought});
  }
  if(m.factoryPurchase) for(let s of m.factoryPurchase.sellers){
    let bought=lots(4),harborLots=lots(5),k=0,cost=0;
    for(let l of p.harborLots)for(let c of colors)harborLots[hp-2][c]+=l[c];
    for(let l of s.lots) for(let c of colors){
      if(l.price>Math.max(2,hp-2))continue;
      let take=Math.min(l.containers[c],m.factoryPurchase.harborSpace-k,Math.floor((cash-cost)/l.price));
      bought[l.lot][c]=take;k+=take;cost+=take*l.price;
      harborLots[hp-2][c]+=take;
    }
    if(k)offer(3+k*(hp-1)-cost*.85+(ships.length?1:0),{kind:"factoryPurchase",from:s.player,bought,harborLots});
  }
  // Avoid borrowing for wages unless the factory is empty.
  if(m.produce && (cash||!f&&m.produce.loansNeeded&&m.budget>=1)){
    let factoryLots=lots(4);
    for(let l of p.factoryLots)for(let c of colors)factoryLots[fp-1][c]+=l[c];
    let set=m.produce.sets[0];
    for(let c of set)factoryLots[fp-1][c]++;
    offer(1+set.length*3-f*1.05,{kind:"produce",colors:set,factoryLots,loans:m.produce.loansNeeded});
  }
  if(m.build.warehouse && p.warehouses<3 && cash>=m.build.warehouse.cost+6 && left>3){
    const priority=p.warehouses===1 ? (highH?8:7.6) : (highH?7:1);
    offer(priority,{kind:"build",building:"warehouse"});
  }
  if(m.build.factory && p.factories.length<2 && cash>=12 && left>4){
    let c=m.build.factory.colors.slice().sort((x,y)=>w.supply.factories[y]-w.supply.factories[x]||w.supply.containers[y]-w.supply.containers[x])[0];
    offer(10.6,{kind:"build",building:"factory",color:c});
  }
  return choice;
}
`;export{e as default};