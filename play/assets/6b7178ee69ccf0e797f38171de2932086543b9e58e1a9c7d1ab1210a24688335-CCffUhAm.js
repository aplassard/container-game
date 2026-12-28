var e=`"use strict";
let rounds=0, lastH=0,lastF=0, paid=0, units=0;
let factorySales=0, factoryRevenue=0, harborSales=0, harborRevenue=0;
let pressure=0, samples=0, cargoSize=0;
let money=[20,20,20,20];

function decide(t){
  const v=t.view,{kind,moves:m}=t.decision,me=v.you.player,p=v.players[me],cash=v.you.cash;
  const C=['red','yellow','green','blue','white'];
  const sum=a=>Object.values(a).reduce((x,y)=>x+y,0);
  const zero=()=>Object.fromEntries(C.map(c=>[c,0])),lots=n=>Array.from({length:n},zero);
  const add=(a,b)=>Object.fromEntries(C.map(c=>[c,a[c]+b[c]]));
  const total=l=>l.reduce(add,zero()),need=x=>Math.max(0,Math.ceil((x-cash)/10));

  // Net cash excludes loan principal, which cancels on repayment.
  for(let e of t.history){
    let i=e.player;
    switch(e.type){
      case 'turnStarted':if(i===me)rounds++;break;
      case 'built':money[i]-=e.cost;break;
      case 'wagePaid':money[e.from]--;money[e.to]++;break;
      case 'interestPaid':money[i]-=e.amount;break;
      case 'factoryPurchased':case 'harborPurchased':
      if(e.buyer!==me){
        if(e.type==='harborPurchased'){harborSales+=sum(total(e.bought));harborRevenue+=e.price}
        else{factorySales+=sum(total(e.bought));factoryRevenue+=e.price}
      }
      money[e.buyer]-=e.price;money[e.seller]+=e.price;
      if(e.type==='harborPurchased'){if(e.seller===me){lastH=rounds}}
      else if(e.seller===me)lastF=rounds;break;
      case 'deliveryStarted':cargoSize=sum(e.cargo);break;
      case 'bidsRevealed':
      if(cargoSize){
        let high=Math.max(0,...e.bids.filter(x=>x.player!==me).map(x=>x.amount));
        pressure+=Math.min(6,high/cargoSize);samples++;
      }
      break;
      case 'auctionWon':
      money[i]+=e.lotKind==='cash'?e.won:-e.bid;break;
      case 'deliverySettled':money[e.to]-=e.price;if(e.action==='accept')money[e.seller]+=2*e.price;
      paid+=e.price;units+=sum(e.containers);break;
  }}
  const rivalBid=(pressure+6)/(samples+2), hot=harborRevenue>=4.65*harborSales&&harborSales>0;
  const supply=v.supply.containers,[a,b]=Object.values(supply).sort((x,y)=>x-y),left=a+b,late=left<=3,done=b===0;
  const cards=['wgrby','grbyw','bywgr','rbywg','ywgrb'].map(s=>[...s].map(x=>C.find(c=>c[0]===x))),card=cards[v.you.scoringCard.id-1];

  // Discard the two-value color first on ties, then the cheapest.

  function score(area,k=card){
    let n=k.map(c=>area[c]),max=Math.max(...n),vals=[10,n.every(Boolean)?10:5,6,4,2],drop=[1,4,3,2,0].find(i=>n[i]===max);
    return n.reduce((s,x,i)=>s+(i===drop?0:x*vals[i]),0)
  }

  function wealth(q){
    let sc=q===p?score(q.scoringArea):cards.filter(k=>k!==card).reduce((s,k)=>s+score(q.scoringArea,k),0)/4;
    return money[q.id]+sc+3*(sum(q.ship.cargo)+sum(q.holdingArea))+2*sum(total(q.harborLots))-q.loans
  }
  const W=v.players.map(wealth),lead=W[me]-Math.max(...W.filter((_,i)=>i!==me));
  const area=p.scoringArea;

  function value(cargo){
    const next=add(area,cargo),raw=score(next)-score(area);

    // Model future opportunities to keep useful lots and pass on bad fits.
    let extra=0;
    for(let j=0;j<80;j++){
      let u={...area},w={...next},seed=173+j*437;
      for(let r=0;r<Math.min(7,Math.ceil(left*.42));r++){
        let l=zero();
        for(let i=0;i<2+(j+r)%3;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;l[C[seed%5]]++}
        let cost=sum(l)*3.1;
        for(let x of [u,w]){
          let gain=score(add(x,l))-score(x)-cost;
          if(gain>0){extra+=(x===u?-1:1)*gain;Object.assign(x,add(x,l))}
        }
    }}
    return raw+extra/80*.86;
  }
  if(kind==='deliveryBid'||kind==='runoffBid'){
    let n=sum(m.cargo),val=value(m.cargo),base=m.tiedAt||0;
    let cap=Math.min(val*.84, n*2.45+val*.21);
    if(!sum(area)&&left>6&&m.cargo[card[0]])cap=Math.max(cap,Math.min(3.2*n, val*.92+1));
    if(samples>=2&&rivalBid<2.6){
      cap=Math.min(cap,n*(.74+rivalBid*.68)+Math.min(2.6,Math.max(0,val-4*n)*.24));
    }
    if(late&&lead<0&&val>0)cap=Math.min(val-.5,cap+1.5);
    if(W[m.seller]>W[me]+10&&late)cap*=.78;
    let amount=Math.max(0,Math.min(m.maxAmount,Math.floor(cap+(base ? 0.85:.2))-base));
    if(amount>cash&&(!late||val<amount+base+4))amount=cash;
    return {kind,amount,loans:need(amount)}
  }

  // Keeping cargo costs the bid plus the foregone double payout.
  if(kind==='sellerDecision'){
    let winner=m.finalists.slice().sort((i,j)=>W[i]-W[j])[0];
    if(m.buyout&&value(m.cargo)>=3*m.price+2*m.buyout.loansNeeded)return {kind:'seller',action:'buyout',loans:m.buyout.loansNeeded};
    return m.accept.winnerRequired?{kind:'seller',action:'accept',winner}:m.default
  }
  if(kind!=='turn')return t.defaultChoice;
  if(m.repayLoan)return {kind:'repayLoan',count:m.repayLoan.max};
  if(!m.actionsLeft)return {kind:'endTurn'};

  // Rank affordable actions again after every decision.
  let best=0,choice={kind:'endTurn'};

  function offer(x,y){if(x>best){best=x;choice=y}}
  const f=total(p.factoryLots),h=total(p.harborLots),ship=p.ship.cargo,N=sum(ship),hold=sum(p.holdingArea),nf=sum(f),nh=sum(h);
  let hp=hot&&rounds-lastH<=4?(harborRevenue>=5.3*harborSales?6:5):4;
  let fp=rounds-lastF<=3&&factorySales>=2&&factoryRevenue>2.35*factorySales?3:2;

  function price(counts,price,factory){
    let l=lots(factory?4:5);l[price-(factory?1:2)]=counts;return l
  }

  // Prefer factory stock as payment since it has no liquidation value.
  if(m.callBank)for(let z of m.callBank.lots){
    let {lot,lotKind,minBid:k}=z;
    if(lotKind==='container'){
      let n=sum(z.containers),bid=Math.max(k,n>=2?3*n:1);
      if(bid<=cash)offer(n*5.5-bid+.2,{kind:'callBank',lot,lotKind,cash:bid})
    }else{
      let containers={factory:lots(4),harbor:lots(5)},i=0;
      for(let d of ['factory','harbor'])m.callBank.biddable[d].forEach((l,j)=>{for(let c of C){let x=Math.min(k-i,l[c]);containers[d][j][c]=x;i+=x}});
      offer(z.cash-k*(late ? 0.4:1.45)-Math.max(0,k-nf)*2,{kind:'callBank',lot,lotKind,containers})
  }}
  if(m.build.warehouse&&cash>=6&&left>8&&p.warehouses===1)offer(4.9,{kind:'build',building:'warehouse'});
  if(m.build.factory&&cash>=10&&left>14&&p.factories.length===1&&rounds<=5){
    let color=m.build.factory.colors.slice().sort((x,y)=>supply[y]-supply[x])[0];
    offer(6,{kind:'build',building:'factory',color})
  }
  if(m.produce?.count&&cash){
    for(let colors of m.produce.sets){
      let l={...f};for(let c of colors)l[c]++;
      let end=C.filter(c=>supply[c]<=Number(colors.includes(c))).length>=2;
      offer(end?(lead>=1?8:0):colors.length*1.55-.55+(nf?-.35:.25)-.15*(rounds-lastF),{kind:'produce',colors,factoryLots:price(l,fp,true)})
  }}
  if(m.factoryPurchase&&!done)for(let s of m.factoryPurchase.sellers){
    let bought=lots(4),count={...h},cost=0,qty=0,utility=0;
    for(let l of s.lots)for(let c of C)for(let j=0;j<l.containers[c];j++){
      if(qty>=m.factoryPurchase.harborSpace||cost+l.price>cash)break;
      let u=(late?2.65:4.85)-l.price-(count[c] ? 0.85:0)-(l.price>=3 ? 0.8:0);
      if(u<=0)continue;
      utility+=u;count[c]++;bought[l.lot][c]++;qty++;cost+=l.price;
    }
    if(qty)offer(utility+.4-.02*(W[s.player]-W[me]),{kind:'factoryPurchase',from:s.player,bought,harborLots:price(count,hp,false)})
  }
  if(nf&&fp===2&&!sum(p.factoryLots[1]))offer(.7,{kind:'reprice',district:'factory',lots:price(f,2,true)});
  if(nh&&hp===4&&!sum(p.harborLots[2]))offer(.65,{kind:'reprice',district:'harbor',lots:price(h,4,false)});

  // Use realized prices including subsidy to screen harbor purchases.
  let sail=m.sail;
  if(sail){
    let income=(paid+10)/(units+3)*2;
    if(sail.ocean&&(N||hold||!late))offer(N?4:hold?2:.4,{kind:'sail',to:'ocean'});
    if(sail.bank?.maxLoad){
      let load=zero(),space=sail.bank.maxLoad;
      for(let c of C){load[c]=Math.min(space,p.holdingArea[c]);space-=load[c]}
      offer(hold>=2||N?4:.55,{kind:'sail',to:'bank',load})
    }
    if(sail.island)offer(N>=2?5:1.1,{kind:'sail',to:'island'});
    for(let s of sail.harbors){
      let bought=lots(5),cost=0,q=0,counts={...ship},u=0;
      for(let l of s.lots)for(let c of C)for(let j=0;j<l.containers[c];j++){
        if(q>=sail.shipSpace||cost+l.price>cash)break;
        let gain=Math.min(6.4,income)-l.price-(counts[c]?2:0);
        if(l.price>4||gain<1)continue;
        bought[l.lot][c]++;counts[c]++;q++;cost+=l.price;u+=gain;
      }
      if(q&&!late)offer(u*.54+(N===1?1:0)-(q+N===1 ? 0.6:0),{kind:'sail',to:{harbor:s.player},purchase:{bought}})
  }}
  return choice
}
`;export{e as default};