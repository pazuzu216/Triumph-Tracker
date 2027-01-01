// Model 01 uses a 103 x 43 pixel grid. The snow and bell stay still while
// a single sprite plays a short sequence at a highlight on the chrome.
const highlights=[[28,7],[75,19],[10,8],[53,7],[88,12],[39,20],[66,12],[19,17],[97,7]];
const frames=[0,1,2,3,2,1,0];
const colors={w:"#fffbea",s:"#bfdeec",g:"#10452e",d:"#072f28",m:"#137044",l:"#40a950",
    a:"#90cf62",r:"#c81c2c",R:"#ff4439",b:"#680e21",y:"#ffd456",o:"#c17a1b",h:"#78411f"};

function sprites(){
    const sheet=document.createElement("canvas");
    sheet.width=103;
    sheet.height=50;
    const ctx=sheet.getContext("2d");
    function pixel(x,y,key){
        ctx.fillStyle=colors[key];
        ctx.fillRect(x,y,1,1);
    }
    function draw(x,y,rows,dir=1){
        rows.forEach((row,v)=>[...row].forEach((key,u)=>{
            if(key!==".")pixel(x+dir*u,y+v,key);
        }));
    }
    for(const [x,width] of [[5,23],[33,4],[47,11],[73,12],[96,4]]){
        for(let k=0;k<width;k++){
            const high=k>0&&k<width-1&&Math.sin(k*.73+x*.6)>.05;
            pixel(x+k,6,"s");
            pixel(x+k,5,"w");
            if(high)pixel(x+k,4,"w");
            if(k===4||k===width-3)pixel(x+k,7,"s");
        }
    }
    draw(12,7,["ss..s","s...s","s"]);
    draw(51,7,["s..s.","...s."]);
    const leaf=["......l","..l..llm..l","..llmlmlmlm","alllaaaaaamm","..ggggmgmggd","..g..dgd..g","......d"];
    draw(75,29,leaf);
    draw(98,29,leaf,-1);
    draw(83,32,["..hh..",".oyyo.",".ywyo.",".ywyo.","oyyyyo","ohhhho","yyyyyy","..oh.."]);
    for(const x of [84,87])draw(x,30,[".Rr.","Rwrb","rrrb",".bb."]);
    // Four 7 x 7 frames on the last row of the sheet.
    pixel(3,46,"w");
    draw(9,45,[".s.","sws",".s."]);
    draw(15,44,["..s..","..w..","swwws","..w..","..s.."]);
    draw(21,43,["...s...","...w...","..sws..","swwwwws","..sws..","...w...","...s..."]);
    return sheet;
}

export function christmasLogo(brand){
    const motion=matchMedia("(prefers-reduced-motion: reduce)");
    const canvas=document.createElement("canvas");
    canvas.className="christmas-logo";
    canvas.setAttribute("aria-hidden","true");
    canvas.width=103;
    canvas.height=43;
    const ctx=canvas.getContext("2d");
    let sheet,timer,midnight,index=0;
    function paint(frame){
        ctx.clearRect(0,0,103,43);
        ctx.drawImage(sheet,0,0,103,43,0,0,103,43);
        if(frame!==undefined){
            const [x,y]=highlights[index];
            ctx.drawImage(sheet,frame*7,43,7,7,x-3,y-3,7,7);
        }
    }
    function sparkle(step=0){
        paint(frames[step]);
        if(step<frames.length){
            timer=setTimeout(()=>sparkle(step+1),85);
        }else{
            index=(index+1)%highlights.length;
            timer=setTimeout(sparkle,2200+Math.random()*2900);
        }
    }
    function refresh(){
        clearTimeout(timer);
        clearTimeout(midnight);
        const now=new Date();
        const next=new Date(now.getFullYear(),now.getMonth(),now.getDate()+1);
        midnight=setTimeout(refresh,next-now+100);
        const active=now.getMonth()===11||(now.getMonth()===0&&now.getDate()<=6);
        brand.classList.toggle("christmas",active);
        if(!active){
            canvas.remove();
            return;
        }
        sheet??=sprites();
        if(!canvas.parentNode)brand.append(canvas);
        paint();
        if(!document.hidden&&!motion.matches)timer=setTimeout(sparkle,900);
    }
    motion.addEventListener("change",refresh);
    document.addEventListener("visibilitychange",refresh);
    refresh();
}
