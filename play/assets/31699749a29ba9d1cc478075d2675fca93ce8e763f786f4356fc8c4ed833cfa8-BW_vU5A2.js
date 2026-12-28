var e=`"use strict"
const colors = ["red","yellow","green","blue","white"]
const cards = [[4,2,0,3,1],[2,0,3,1,4],[3,1,4,2,0],[0,3,1,4,2],[1,4,2,0,3]]
const empty = () => ({red:0,yellow:0,green:0,blue:0,white:0})
const lots = n => Array.from({length:n},empty)
const sum = a => a.reduce((x,y)=>x+y,0)
const count = a => sum(Object.values(a))
const total = a => sum(a.map(count))
const add = (a,b) => colors.map(c=>a[c]+b[c])
const district = a => {
    let r=empty()
    for(let l of a) for(let c of colors) r[c]+=l[c]
    return r
}
function score(a,k) {
    let [t,v,s,f,b]=cards[k]
    let m=Math.max(...a)
    // First in this order wins the discard tie.
    let d=a[v]===m?v:a[b]===m?b:a[f]===m?f:a[s]===m?s:t
    let special=a.includes(0)?5:10
    let z=a[t]*10+a[v]*special+a[s]*6+a[f]*4+a[b]*2
    return z-m*(d===v?special:d===t?10:d===s?6:d===f?4:2)
}
// Estimate how much a cargo improves the best attainable island, allowing
// for future purchases of missing colors and a sacrificial majority.
function potential(a,k,horizon) {
    let base=score(a,k)
    if(horizon<=0) return base
    let best=base
    let b=a.slice()
    function search(start,left,cost) {
        for(let i=start;i<5;i++){
            b[i]++
            best=Math.max(best,score(b,k)-cost)
            if(left>1) search(i,left-1,cost+5)
            b[i]--
        }
    }
    search(0,horizon,5)
    return base*.25+best*.75
}
// Bayesian inference over the four distinct cards remaining after our own.
// Fit each bidder's scale separately for each possible card.
let hypotheses, beliefs, delivery, bidsSeen=0
const areas=Array.from({length:4},empty)
function initialize(me,k) {
    beliefs=areas.map(()=>cards.map(()=>({scale:.65,weight:6,log:0})))
    hypotheses=[]
    function deal(a){
        if(a.length===4){hypotheses.push(a);return}
        if(a.length===me)return deal([...a,k])
        for(let i=0;i<5;i++)if(i!==k&&!a.includes(i))deal([...a,i])
    }
    deal([])
}
function marginal(area,c,i,h) {
    return potential(add(area,c),i,h)-potential(colors.map(x=>area[x]),i,h)
}
function learn(bids) {
    if(!delivery)return
    let n=count(delivery)
    bidsSeen++
    for(let bid of bids) {
        let j=bid.player
        for(let i=0;i<5;i++){
            let b=beliefs[j][i], value=Math.max(0,marginal(areas[j],delivery,i,3))
            let prediction=Math.max(0,value*b.scale-.6)
            let error=bid.amount-prediction
            let noise=1.5+.65*n+.15*value
            if(wealth[j]<bid.amount+4&&error<0)error*=.4
            b.log-=Math.min(5,Math.log(1+(error/noise)**2)*1.3)
            if(value>=3&&wealth[j]>bid.amount+3){
                let weight=Math.min(6,value*.5)
                b.scale=(b.weight*b.scale+weight*Math.min(1,(bid.amount+.6)/value))/(b.weight+weight)
                b.weight+=weight
            }
        }
    }
}
function posterior(){
    let weights=hypotheses.map(a=>sum(a.map((i,j)=>beliefs[j][i].log)))
    let mx=Math.max(...weights)
    weights=weights.map(x=>Math.exp(x-mx))
    let den=sum(weights)
    return weights.map(x=>x/den)
}

// Public transfers suffice to track opponents' spendable cash outside
// sealed rounds. Record the winning settlement once, after refunds.
let wealth=[20,20,20,20], round=0, lastProgress=0
let prices=[], factorySales=[], harborSales=[]
function observe(history) {
    for(let e of history) {
        let p=e.player
        switch(e.type){
            case 'turnStarted': if(p===0)round++; break
            case 'produced': lastProgress=round;break
            case 'built': wealth[p]-=e.cost;break
            case 'wagePaid': wealth[e.from]-=e.amount;wealth[e.to]+=e.amount;break
            case 'loanTaken':wealth[p]+=10*e.count;break
            case 'loanRepaid':wealth[p]-=10*e.count;break
            case 'interestPaid':wealth[p]-=e.amount;break
            case 'factoryPurchased':case 'harborPurchased':
                wealth[e.buyer]-=e.price;wealth[e.seller]+=e.price
                ;(e.type==='factoryPurchased'?factorySales:harborSales).push([e.seller,e.price/total(e.bought),round])
                break
            case 'auctionStarted':case 'outbid':
                if(e.auction.lotKind==='container'){
                    wealth[p]-=e.auction.cash
                    if(e.previous)wealth[e.previous.holder]+=e.previous.cash
                }
                break
            case 'auctionWon':if(e.lotKind==='cash')wealth[p]+=e.won;break
            case 'deliveryStarted': delivery=e.cargo; break
            case 'bidsRevealed': learn(e.bids); break
            case 'containersSeized':
                for(let x of e.containers)if(x.location==='scoringArea')areas[p][x.color]--
                break
            case 'deliverySettled':
                for(let c of colors)areas[e.to][c]+=e.containers[c]
                wealth[e.to]-=e.price
                if(e.action==='accept')wealth[e.seller]+=2*e.price
                lastProgress=round
                prices.push(e.price/count(e.containers))
                break
        }
    }
}
function decide({view:v,decision:{kind,moves:m},history,defaultChoice}) {
    if(!hypotheses)initialize(v.you.player,v.you.scoringCard.id-1)
    observe(history)
    let me=v.you.player, p=v.players[me], cash=v.you.cash, k=v.you.scoringCard.id-1
    let supply=v.supply.containers, left=Object.values(supply).sort((x,y)=>x-y)
    let end=v.turn.gameEndTriggered, late=left[0]+left[1], near=late<=3
    let horizon=end?0:late<=2?1:late<=5?2:4
    let island=colors.map(c=>p.scoringArea[c]), base=potential(island,k,horizon)
    let gain=c=>potential(add(p.scoringArea,c),k,horizon)-base
    let loans=price=>Math.max(0,Math.ceil((price-cash)/10))
    let opponents=v.players.filter(q=>q.id!==me)
    wealth[me]=cash+(v.you.delivery?.escrow||0)
    let weights=posterior()
    let scores=v.players.map(q=>{
        let a=colors.map(c=>q.scoringArea[c])
        return cards.map((_,i)=>score(a,i)+wealth[q.id]-11*q.loans+3*(count(q.ship.cargo)+count(q.holdingArea))+2*total(q.harborLots))
    })
    let rating=q=>sum(weights.map((w,j)=>w*scores[q.id][hypotheses[j][q.id]]))
    if(kind==='deliveryBid'||kind==='runoffBid'){
        let value=gain(m.cargo), n=count(m.cargo), prior=m.tiedAt||0
        let target=value*(near?.86:.73)-.6
        if(cash<8 && !near)target-=1.4
        if(kind==='runoffBid')target+=.8
        let amount=Math.max(0,Math.min(m.maxAmount,Math.round(target)-prior))
        // Trade off surplus against beating the other two bidders.
        // A higher clearing price also increases the seller's subsidy.
        if(kind==='deliveryBid' && value>2 && bidsSeen>=2){
            let rivals=opponents.filter(q=>q.id!==m.seller)
            let forecasts=rivals.map(q=>cards.map((_,i)=>{
                let val=marginal(q.scoringArea,m.cargo,i,Math.min(horizon,3))
                return Math.min(Math.max(0,wealth[q.id]),Math.max(0,val*beliefs[q.id][i].scale-.5))
            }))
            const max=Math.min(m.maxAmount,Math.round(value*(near?.99:.95)))
            let best=-Infinity
            const highs=hypotheses.map(a=>Math.max(
                forecasts[0][a[rivals[0].id]],forecasts[1][a[rivals[1].id]]
            ))
            for(let bid=0;bid<=max;bid++){
                let utility=0
                for(let j=0;j<weights.length;j++){
                    let rival=highs[j]
                    let uncertainty=1+n*.4+rival*.09
                    let prob=1/(1+Math.exp((rival-bid)/uncertainty))
                    let margin=value*1.22-bid-(cash-bid<6&&!near?1:0)
                    utility+=weights[j]*prob*(margin-.15*Math.max(0,bid-rival))
                }
                if(utility>best){best=utility;amount=bid}
            }
        }
        if(amount>cash && !near)amount=Math.max(0,Math.min(cash,amount-3*loans(amount)))
        return {kind,amount,loans:loans(amount)}
    }
    if(kind==='sellerDecision'){
        // A buyout instead of accepting costs three times the price.
        let winner=m.finalists.slice().sort((a,b)=>rating(v.players[a])-rating(v.players[b]))[0]
        let value=gain(m.cargo)
        if(m.buyout && value>3*m.price+3*m.buyout.loansNeeded+(cash<10&&!near?2:0))
            return {kind:'seller',action:'buyout',loans:m.buyout.loansNeeded}
        return {kind:'seller',action:'accept',winner}
    }
    if(kind==='bankPlacement'){
        let paymentOrder=defaultChoice.paymentOrder.slice()
        paymentOrder.sort((a,b)=>island[colors.indexOf(a)]-island[colors.indexOf(b)])
        return {kind,paymentOrder}
    }
    if(kind!=='turn')return defaultChoice
    if(m.repayLoan && (cash>=15||end||cash>=10&&p.loans===2))return {kind:'repayLoan',count:1}
    if(!m.actionsLeft)return defaultChoice
    // Compare regular actions in approximate dollar units.
    let best=0,choice=defaultChoice
    function offer(value,move) {
        if(value>best){best=value;choice=move}
    }
    let cargo=p.ship.cargo, ship=count(cargo)
    let ownF=total(p.factoryLots), ownH=total(p.harborLots)
    let factories=p.factories.length
    let competitors=opponents.flatMap(q=>q.factoryLots.flatMap((l,i)=>Array(count(l)).fill(i+1)))
    let otherH=opponents.flatMap(q=>q.harborLots.flatMap((l,i)=>Array(count(l)).fill(i+2)))
    let buyers=opponents.filter(q=>q.warehouses>total(q.harborLots)&&wealth[q.id]>=3).length
    let sales=factorySales.filter(s=>s[2]>=round-5)
    let fprice=sales.length?sum(sales.map(s=>s[1]))/sales.length:2.5
    let hsales=harborSales.filter(s=>s[2]>=round-6)
    let hprice=hsales.length?sum(hsales.map(s=>s[1]))/hsales.length:4.5
    let cheapF=competitors.filter(x=>x<=2).length
    let fp=cheapF>=5||fprice<2.15?2:3
    if(cheapF>=10 && sales.length<3)fp=1
    let hp=hprice>=4.65&&otherH.filter(x=>x<=4).length<2?5:4
    if(otherH.filter(x=>x<=4).length>=4&&hprice<4.3)hp=3
    let pp=prices.slice(-7), bidAvg=pp.length?sum(pp)/pp.length:2.6
    let gross=c=>{
        // Average the seller's best response across possible deals.
        // Blend the predicted high bid with the recent clearing price.
        let n=count(c)
        if(!n)return 0
        let value=gain(c)
        let revenue=0
        let predictions=opponents.map(q=>cards.map((_,i)=>{
            let margin=marginal(q.scoringArea,c,i,Math.min(2,horizon))
            return Math.min(Math.max(0,wealth[q.id]),Math.max(0,margin*beliefs[q.id][i].scale-.5))
        }))
        for(let j=0;j<weights.length;j++){
            let high=0
            for(let r=0;r<3;r++)high=Math.max(high,predictions[r][hypotheses[j][opponents[r].id]])
            let price=.7*high+.3*bidAvg*n
            revenue+=weights[j]*Math.max(value-price,2*price)
        }
        return revenue
    }
    if(m.callBank)for(let l of m.callBank.lots){
        if(l.lotKind==='container'){
            let n=count(l.containers)
            let net=3*n-l.minBid
            if(!end)net+=Math.max(0,gross(l.containers)-3*n)*.45
            if(l.minBid<=cash&&n)offer(net*(l.holder===null?.75:1)+.3,{kind:'callBank',lotKind:'container',lot:l.lot,cash:l.minBid})
        }else{
            let containers={factory:lots(4),harbor:lots(5)}
            let need=l.minBid,cost=0
            for(let name of ['factory','harbor']){
                let src=m.callBank.biddable[name]
                for(let i=src.length-1;i>=0;i--)for(let c of colors){
                    let n=Math.min(need,src[i][c])
                    containers[name][i][c]=n
                    need-=n
                    cost+=n*(name==='harbor'?end?2:3.5:end?0:buyers?1.8:.8)
                }
            }
            let net=l.cash-cost
            if(net>0 && !need)offer(net*(l.holder===null?.85:1)+.4,{kind:'callBank',lotKind:'cash',lot:l.lot,containers})
        }
    }
    if(m.sail.island)offer(end?gross(cargo)-ship*3:2+gross(cargo)*.55,{kind:'sail',to:'island'})
    if(m.sail.ocean && !end && ship)offer(1+.35*gross(cargo),{kind:'sail',to:'ocean'})
    if(m.sail.ocean && !end && !ship)offer(.2,{kind:'sail',to:'ocean'})
    if(m.sail.bank?.maxLoad && !end){
        let load=empty(), n=m.sail.bank.maxLoad
        for(let c of colors){load[c]=Math.min(n,p.holdingArea[c]);n-=load[c]}
        offer(1+.45*gross(load),{kind:'sail',to:'bank',load})
    }
    let harbors=m.sail.harbors
    if(m.harborPurchase)harbors=[m.harborPurchase.seller]
    for(let q of harbors){
        let bought=lots(5), price=0,n=0,combo={...cargo}
        for(let l of q.lots)for(let c of colors)for(let i=0;i<l.containers[c];i++){
            if(n>=m.sail.shipSpace||price+l.price>cash||l.price>5)continue
            n++;price+=l.price;combo[c]++;bought[l.lot][c]++
            let reward=gross(combo)-price-(ship?gross(cargo):0)
            let value=end?n*3-price:reward*.5+.1*n-(ship?1:0)
            if(!end&&price<=4*n)value+=1
            if(!end && cash-price<6)value-=1.5
            let purchase={bought:JSON.parse(JSON.stringify(bought))}
            offer(value,m.harborPurchase?{kind:'harborPurchase',...purchase}:{kind:'sail',to:{harbor:q.player},purchase})
        }
    }
    if(m.factoryPurchase)for(let q of m.factoryPurchase.sellers){
        let bought=lots(4),stock=district(p.harborLots), price=0,n=0
        for(let l of q.lots)for(let c of colors)for(let i=0;i<l.containers[c];i++){
            if(n>=m.factoryPurchase.harborSpace||price+l.price>cash||l.price>3)continue
            n++;price+=l.price;stock[c]++;bought[l.lot][c]++
            let harborLots=lots(5)
            harborLots[hp-2]={...stock}
            let value=end?2*n-price:(hp*n-price)*.95+.4*n
            if(!end&&otherH.length>=4)value-=1
            if(!end&&cash-price<6)value-=1.5
            offer(value,{kind:'factoryPurchase',from:q.player,bought:JSON.parse(JSON.stringify(bought)),harborLots})
        }
    }
    if(m.produce?.count && cash>=1&&!end){
        for(let set of m.produce.sets){
            let stock=district(p.factoryLots),factoryLots=lots(4)
            let trigger=left.filter(n=>n===0).length+set.filter(c=>supply[c]===1).length>=2
            for(let c of set)stock[c]++
            factoryLots[fp-1]=stock
            let value=(set.length*fp-1)*1.15+(buyers?2:-.5)-ownF*.35
            if(!buyers&&competitors.length>3)value*=.55
            if(trigger){
                let projected=rating(p)-1
                if(m.actionsLeft===2&&m.sail.island)projected+=Math.max(0,gross(cargo)-3*ship)*.8
                value=projected>=Math.max(...opponents.map(rating))?20:round-lastProgress>=5?1:-1
            }
            offer(value,{kind:'produce',colors:set,factoryLots})
        }
    }
    if(!near&&m.build.factory&&cash>=m.build.factory.cost+4&&factories<3&&late>7){
        let color=m.build.factory.colors.slice().sort((a,b)=>supply[b]-supply[a])[0]
        let value=factories===1?5:ownF>=3&&buyers&&sales.length>=3&&cheapF<6?4.5:0
        offer(value,{kind:'build',building:'factory',color})
    }
    if(!near&&m.build.warehouse&&cash>=m.build.warehouse.cost+6&&p.warehouses<3&&late>7&&competitors.filter(x=>x<=3).length>=2){
        offer(p.warehouses===1?1.2:hsales.length>=3&&ownH===2?1.6:0,{kind:'build',building:'warehouse'})
    }
    // If the market has stalled, make inventory more attractive and
    // consider building on a color that can still be produced.
    if(round-lastProgress>=5&&!end){
        if(ownF&&p.factoryLots.slice(1).some(count)){
            let l=lots(4)
            l[0]=district(p.factoryLots)
            offer(2.5,{kind:'reprice',district:'factory',lots:l})
        }
        if(ownH&&p.harborLots.slice(1).some(count)){
            let l=lots(5)
            l[0]=district(p.harborLots)
            offer(2.5,{kind:'reprice',district:'harbor',lots:l})
        }
        if(m.build.factory&&cash>=m.build.factory.cost){
            let color=m.build.factory.colors.slice().sort((a,b)=>supply[b]-supply[a])[0]
            if(supply[color])offer(.7,{kind:'build',building:'factory',color})
        }
    }
    if(!end&&ownF&&p.factoryLots.slice(fp).some(count)&&buyers){
        let l=lots(4)
        l[fp-1]=district(p.factoryLots)
        offer(1.2,{kind:'reprice',district:'factory',lots:l})
    }
    if(!end&&ownH&&p.harborLots.slice(hp-1).some(count)){
        let l=lots(5)
        l[hp-2]=district(p.harborLots)
        offer(1.2,{kind:'reprice',district:'harbor',lots:l})
    }
    return choice
}
`;export{e as default};