var e=`"use strict";
const C=['red','yellow','green','blue','white'], zero=()=>({red:0,yellow:0,green:0,blue:0,white:0});
const sum=a=>a.red+a.yellow+a.green+a.blue+a.white, lots=n=>Array.from({length:n},zero);
function add(a,b){let z=zero();for(let c of C)z[c]=a[c]+b[c];return z}
const total=l=>l.reduce(add,zero());
const cards=['wgrby','grbyw','bywgr','rbywg','ywgrb'].map(s=>[...s].map(k=>C.find(c=>c[0]==k)));
// Cards are ordered by ten, variable, six, four and two.
// Starting at the variable color implements the first discard tie break.
function score(a,row){
  let [t,v,s,f,l]=row,d=v;
  for(let c of [l,f,s,t])if(a[c]>a[d])d=c;
  return (d==t?0:a[t]*10)+(d==v?0:a[v]*(a[t]*a[v]*a[s]*a[f]*a[l]?10:5))+(d==s?0:a[s]*6)+(d==f?0:a[f]*4)+(d==l?0:a[l]*2)
}
// Net of loan principal. Escrow is recognized only when it settles.
let money=[20,20,20,20], clock=0, lastF=0,lastH=0,prices=[],sales=[],offers=[], idle=0;
// Track evidence about cards from the shape of revealed bids.
let beliefs=Array.from({length:4},()=>cards.map(()=>1)),areas=C.map(zero),cargo;
let style=C.map(()=>[6,10]);
function observe(i,bid){
  let a=areas[i],b=add(a,cargo),n=sum(cargo);
  let pri=beliefs[i],vs=cards.map(r=>Math.max(0,score(b,r)-score(a,r)));
  let norm=0;
  for(let j=0;j<5;j++){
    let pred=.53*vs[j]+.5*n;
    let err=Math.abs(pred-bid)/(1.5+1.2*n);
    pri[j]=Math.pow(pri[j],.94)*Math.exp(-Math.min(2,err));
    norm+=pri[j]
  }
  for(let j=0;j<5;j++)pri[j]/=norm;
  style[i][0]+=bid/n;style[i][1]+=vs.reduce((x,y,j)=>x+y*pri[j],0)/n+1;
}

function update(events,id){
  for(let e of events){
    let p=e.player;
    switch(e.type){
      case 'deliveryStarted':cargo=e.cargo;break;
      case 'bidsRevealed':if(cargo)for(let b of e.bids)observe(b.player,b.amount);break;
      case 'turnStarted':if(p===id)clock++;break;
      case 'built':money[p]-=e.cost;break;
      case 'interestPaid':money[p]-=e.amount;break;
      case 'wagePaid':money[e.from]--;money[e.to]++;break;
      case 'factoryPurchased':case 'harborPurchased':
      money[e.buyer]-=e.price;money[e.seller]+=e.price;
      if(e.type==='factoryPurchased'){prices.push(e.price/sum(total(e.bought)));if(e.seller===id)lastF=clock}
      else {sales.push(e.price/sum(total(e.bought)));if(e.seller===id)lastH=clock}
      break;
      case 'produced':idle=0;break;
      case 'auctionWon':money[p]+=e.lotKind==='cash'?e.won:-e.bid;break;
      case 'deliverySettled':areas[e.to]=add(areas[e.to],e.containers);money[e.to]-=e.price;if(e.action==='accept')money[e.seller]+=2*e.price;
      offers.push(e.price/sum(e.containers));break;
    }
  }
}

function avg(a,b){return (a.slice(-8).reduce((x,y)=>x+y,0)+2*b)/(2+Math.min(a.length,8))}

function decide(t){
  let {view:v,decision:{moves:m,kind},defaultChoice:def}=t, {player:id,cash,scoringCard:card}=v.you,P=v.players,p=P[id],row=cards[card.id-1],a=p.scoringArea,S=v.supply.containers;
  update(t.history,id);
  let rem=C.map(c=>S[c]).sort((x,y)=>x-y),left=rem[0]+rem[1],future=Math.min(1,left/10),end=v.turn.gameEndTriggered;
  // Discount the best repair of the discard or completion of the set.
  function potential(b){
    let raw=score(b,row),best=raw;
    for(let c of C){
      let z={...b};z[c]++;
      best=Math.max(best,score(z,row)-5);
      for(let d of C){z[d]++;best=Math.max(best,score(z,row)-11);z[d]--}
    }
    return raw+(best-raw)*future*.4
  }
  let baseline;
  function value(z){
    if(baseline===undefined)baseline=potential(a);
    return potential(add(a,z))-baseline
  }
  let others=P.filter(q=>q.id!==id);
  function expected(q,fn){
    let prob=0,t=0;
    for(let j=0;j<5;j++)if(cards[j]!==row){
      let w=beliefs[q.id][j];prob+=w;t+=fn(cards[j])*w
    }
    return t/prob
  }

  function strength(q){
    let stock=sum(q.holdingArea)*3+sum(q.ship.cargo)*3+sum(total(q.harborLots))*2;
    return money[q.id]-q.loans+stock+expected(q,r=>score(q.scoringArea,r));
  }
  // Weight the 24 assignments without replacement once per decision.
  function auctionModel(){
    let worlds=[],mass=0;
    for(let i=0;i<5;i++)if(cards[i]!==row){
      for(let j=0;j<5;j++)if(j!==i&&cards[j]!==row){
        for(let k=0;k<5;k++)if(k!==i&&k!==j&&cards[k]!==row){
          let w=beliefs[others[0].id][i]*beliefs[others[1].id][j]*beliefs[others[2].id][k];
          worlds.push({i,j,k,w});
          mass+=w;
        }
      }
    }
    return function(est,own){
      let t=0;
      for(let {i,j,k,w} of worlds){
        let bid=Math.max(0,est[0][i],est[1][j],est[2][k]);
        t+=w*(own===undefined?bid:Math.max(2*bid,own-bid));
      }
      return t/mass;
    }
  }
  if(kind==='deliveryBid'||kind==='runoffBid'){
    let n=sum(m.cargo),val=value(m.cargo),old=m.tiedAt||0;

    let current=P.map(strength);
    current[id]+=score(a,row)-expected(p,r=>score(a,r));
    current[m.seller]-=3*n;
    let high=Math.max(...current);
    let importance=i=>Math.exp((current[i]-high)/(9+future*15));
    let share=importance(m.seller)/others.reduce((x,q)=>x+importance(q.id),0);
    // The seller gives up twice the bid and pays once to keep the cargo.
    let info=others.map(q=>{
      let i=q.id,bb=add(q.scoringArea,m.cargo),cap=Math.max(0,money[i]+q.loans*10);
      return cards.map(r=>{
        let x=score(bb,r)-score(q.scoringArea,r);
        let f=Math.min(.8,Math.max(.28,style[i][0]/style[i][1]));
        return i===m.seller?x/3:Math.min(cap+future*2,Math.max(0,f*(x*.9+n*.8)))
      })
    });
    let price=auctionModel()(info);
    let anchor=Math.min(.69*val,3.35*n+.29*Math.max(0,val-5*n));
    let target=Math.min(anchor,price*.65+val*.29+.4);
    target*=1.07-.65*share;
    if(cash<7&&future>.5)target*=.88;
    if(!future){
      let opp=Math.max(...others.filter(q=>q.id!==m.seller).map(q=>current[q.id]));
      let beat=Math.min(val+current[id]-opp,(val+current[id]-current[m.seller])/3);
      if(beat>=1)target=Math.min(beat-.1,Math.max(target,price+1));
    }
    if(kind==='runoffBid')target=Math.min(.76*val,old+Math.max(1,Math.ceil(.23*(val-old))));
    let amount=Math.max(0,Math.min(m.maxAmount,Math.round(target)-old));
    if(amount>cash && (future>.45||val-old-amount<4))amount=cash;
    return {kind,amount,loans:Math.max(0,Math.ceil((amount-cash)/10))}
  }
  if(kind==='sellerDecision'){
    let winner=m.finalists.reduce((x,y)=>strength(P[x])<strength(P[y])?x:y);
    let island=P[winner].scoringArea;
    let recipientGain=expected(P[winner],r=>score(add(island,m.cargo),r)-score(island,r));
    let keep=value(m.cargo)+.24*Math.max(0,recipientGain-m.price);
    if(m.buyout && keep>3*m.price+2*m.buyout.loansNeeded)return {kind:'seller',action:'buyout',loans:m.buyout.loansNeeded};
    return {kind:'seller',action:'accept',winner}
  }
  if(kind!=='turn')return def;
  if(m.repayLoan)return {kind:'repayLoan',count:m.repayLoan.max};
  if(!m.actionsLeft)return {kind:'endTurn'};
  if(m.actionsLeft===2)idle++;
  // Compare action priorities again after each resolution.
  let best=0,act={kind:'endTurn'};
  function tryIt(u,b){if(u>best){act=b;best=u}}
  let power=P.map(strength);
  power[id]+=score(a,row)-expected(p,r=>score(a,r));
  let ahead=power[id]-Math.max(...others.map(q=>power[q.id]));
  function bias(i){return Math.max(-1,Math.min(1,(power[i]-power[id])/22))}
  let F=total(p.factoryLots),H=total(p.harborLots),nf=sum(F),nh=sum(H),g=p.ship.cargo,ng=sum(g),holding=sum(p.holdingArea);
  let fp=2,hp=4;
  if(avg(prices,2)>2.65&&clock-lastF<3)fp=3;
  if(clock-lastF>=5&&nf>=2&&(avg(prices,2)<1.85||idle>=3))fp=1;
  if(avg(sales,4)>=4.7)hp=5;
  if(clock-lastH>=3&&nh)hp=Math.min(hp,4);
  if(clock-lastH>=5&&nh)hp=3;
  if(idle>=4&&nh)hp=2;
  function place(z,n,i){let l=lots(n);l[i]=z;return l}
  // Factory stock has no liquidation value. Spend it first.
  if(m.callBank)for(let l of m.callBank.lots){
    let {lot,lotKind,minBid:k}=l;
    if(lotKind==='container'){
      let n=sum(l.containers);
      tryIt((end?3:3.65)*n-k+(l.holder!==null ? 0.35:0)-l.loansNeeded*2,{kind:'callBank',lot,lotKind,cash:k,loans:l.loansNeeded});
    }else{
      let containers={factory:lots(4),harbor:lots(5)},r=k;
      for(let d of ['factory','harbor'])m.callBank.biddable[d].forEach((z,i)=>{
        for(let c of C){
          let w=Math.min(r,z[c]);
          r-=w;
          containers[d][i][c]=w;
        }
      })
      tryIt(l.cash-Math.min(k,nf)*(end?0:0.82)-Math.max(0,k-nf)*(end?2:3.6)+(l.holder!==null ? 0.4:0),{kind:'callBank',lot,lotKind,containers})
    }
  }
  if(end){
    if(m.factoryPurchase)for(let s of m.factoryPurchase.sellers){
      let l=s.lots[0];
      if(l.price!==1)continue;
      let bought=lots(4),n=0;
      for(let c of C){let k=Math.min(l.containers[c],m.factoryPurchase.harborSpace-n,cash-n);n+=k;bought[0][c]=k}
      if(n)tryIt(n,{kind:'factoryPurchase',from:s.player,bought,harborLots:place(add(H,bought[0]),5,1)})
    }
    return act;
  }

  let b=m.build.factory,w=m.build.warehouse;
  if(b&&p.factories.length===1&&left>13&&cash>=7){
    let rank=c=>S[c]+v.supply.factories[c]*3+(c===row[0]?2:0);
    tryIt(4.5,{kind:'build',building:'factory',color:b.colors.slice().sort((x,y)=>rank(y)-rank(x))[0]})
  }
  if(w&&p.warehouses===1&&left>11&&cash>=6)tryIt(3.2,{kind:'build',building:'warehouse'});
  if(m.produce&&cash){
    let colors=m.produce.sets[0],z={...F};for(let c of colors)z[c]++;
    let u=colors.length*fp-1+(nf===0 ? 0.55:0)-.38*nf;
    if(left<=3)u*=.3;
    if(colors.filter(c=>S[c]===1).length+rem.filter(x=>x===0).length>=2){
      u=ahead>1?12:(idle>3 ? 0.15:-1);
    }
    tryIt(u,{kind:'produce',colors,factoryLots:place(z,4,fp-1)})
  }
  if(m.factoryPurchase){
    for(let s of m.factoryPurchase.sellers){
      let bought=lots(4),cost=0,z={...H},n=0;
      for(let l of s.lots)for(let c of C)for(let j=0;j<l.containers[c];j++){
        if(n===m.factoryPurchase.harborSpace||cost+l.price>cash||l.price>Math.max(1,Math.min(3,hp-2)))continue;
        n++;cost+=l.price;z[c]++;bought[l.lot][c]++
      }
      if(n)tryIt(n*(left<=2?2:hp)-cost+.15*n-.3*nh-.35*bias(s.player),{kind:'factoryPurchase',from:s.player,bought,harborLots:place(z,5,hp-2)})
    }
  }
  // Estimate sale proceeds under the possible assignments of scoring cards.
  let sail=m.sail,rate=avg(offers,2.65);
  let quiet=Math.min(1,Math.max(0,(2.65-rate)*1.25));
  let cautious=quiet*Math.min(1,Math.max(0,avg(sales,4)-3.5));
  function proceeds(z){
    let n=sum(z);
    if(!n)return 0;
    let own=value(z);
    let est=others.map(q=>{
      let b=add(q.scoringArea,z),i=q.id,cap=Math.max(1,money[i]+q.loans*10);
      let ratio=Math.min(.8,Math.max(.3,style[i][0]/style[i][1]));
      return cards.map(r=>{
        let dv=Math.max(0,score(b,r)-score(q.scoringArea,r));
        return Math.min(cap+1,ratio*(.83*dv+1.55*n),4.6*n)
      })
    });
    if(!model)model=auctionModel();
    return .8*model(est,own)+.2*rate*n*2;
  }
  let model;
  let rev=sail&&sail.island?proceeds(g):0;
  if(sail){
    if(sail.ocean)tryIt(ng?4.2:holding>=2?1.6:.65,{kind:'sail',to:'ocean'});
    if(sail.bank&&holding&&left>=2){
      let z=zero(),n=0;
      for(let c of row)for(let j=0;j<p.holdingArea[c]&&n<sail.bank.maxLoad;j++){z[c]++;n++}
      if(n)tryIt(.65-.5*cautious+(proceeds(add(g,z))-rev-2*n)/2.4,{kind:'sail',to:'bank',load:z});
    }
    if(sail.island&&m.actionsLeft===1)tryIt((rev-3*ng)*.38+(cash<5?1:0)+(left<4?2:0),{kind:'sail',to:'island'});
    // Search distinct subsets of the available lots, buying cheap copies first.
    for(let s of sail.harbors){
      let bought=lots(5),z={...g};
      let items=[];
      for(let l of s.lots)for(let c of row)for(let j=0;j<l.containers[c];j++)items.push([c,l]);
      function load(i,n,cost){
        if(n){
          let gain=proceeds(z)-rev-cost;
          let u=gain/(ng?2:3)+.45+(ng ? 0.8:0)-bias(s.player)*.38;
          u-=.85*cautious+Math.max(0,5-cash+cost)*.22;
          if(left>1&&u>best)tryIt(u,{kind:'sail',to:{harbor:s.player},purchase:{bought:bought.map(x=>({...x}))}})
        }
        if(n===sail.shipSpace)return;
        let seen={};
        for(let j=i;j<items.length;j++){
          let [c,l]=items[j];
          if(seen[c]||l.price+cost>cash||l.price>4&&rate<3)continue;
          seen[c]=1;
          bought[l.lot][c]++;z[c]++;
          load(j+1,n+1,cost+l.price);
          bought[l.lot][c]--;z[c]--;
        }
      }
      load(0,0,0);
    }
  }
  if(nh&&clock-lastH>=3&&sum(p.harborLots[hp-2])<nh)tryIt(1.2,{kind:'reprice',district:'harbor',lots:place(H,5,hp-2)});
  if(nf&&clock-lastF>=4&&sum(p.factoryLots[fp-1])<nf)tryIt(.9,{kind:'reprice',district:'factory',lots:place(F,4,fp-1)});
  if(sail&&sail.island&&best===0&&(rev>=ng*3||idle>=3)) return {kind:'sail',to:'island'};
  return act;
}
`;export{e as default};