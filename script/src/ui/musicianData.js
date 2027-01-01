import {sampleLoop} from "../audio/sampleEdits.js";

// A sequence number distinguishes successive passes through the same row.
let lastSong, playing, origin, events=[];
export function rememberNote(song,now,rowTime,clock,note){
    if(song!==lastSong || playing!==!!clock){
        events=[];
        origin=now;
    }
    lastSong=song;
    playing=!!clock;
    const row=clock?clock.serial:Math.round((now-origin)/rowTime);
    events.push({row,note});
    while(events.length>512 || events[0].row<=row-64) events.shift();
}
export function forgetNotes(){events=[];lastSong=null;}
export function recent(song,length,grid,width){
    const take=lastSong===song?events:[];
    const end=take.at(-1)?.row??0;
    const first=Math.max(take[0]?.row??0,end-length+1);
    const rows=[];
    let lost=0,count=0;
    for(const e of take){
        if(e.row<first)continue;
        const y=Math.round((e.row-first)/grid)*grid;
        if(y>=length){lost++;continue;}
        while(rows.length<=y)rows.push(Array.from({length:width},()=>({})));
        const cell=rows[y].find(n=>!n.period);
        if(cell){Object.assign(cell,e.note);count++;}
        else lost++;
    }
    return {rows,lost,count};
}

// Compare short windows ending at each seam, including slope and energy.
// Bound search work even for long samples, refine around the best lags.
export function loopChoices(sample,first=0,last=sample.length){
    const data=sample.data,lo=(first+1)&~1,hi=last&~1,size=hi-lo;
    if(size<64)return [];
    const window=Math.min(128,Math.floor(size/4)),hits=[];
    for(let k=0;k<12;k++){
        const end=(hi-Math.floor(k*size/30))&~1;
        const base=Math.max(lo+window,(lo+Math.floor(size*.16)+1)&~1);
        const score=start=>{
            if(start<base||start>end-16)return;
            let energy=0,error=0,sum=0;
            for(let j=1;j<=window;j++){
                const x=data[start-j],y=data[end-j];
                energy+=x*x+y*y;sum+=x+y;
                error+=(x-y)**2;
            }
            if(energy-sum*sum/(2*window)<window*.0002)return;
            const seam=data[start]-data[end-1]-(data[end-1]-data[end-2]);
            const value=(error+8*seam*seam)/energy;
            if(value<.22)hits.push({loop:sampleLoop(start,end),value});
            return value;
        };
        const step=Math.max(2,Math.ceil(size/3000)*2);
        let best=Infinity,center;
        for(let a=end-16;a>=base;a-=end-a<512?2:step){
            const value=score(a);
            if(value<best){best=value;center=a;}
        }
        if(center)for(let a=center-step;a<=center+step;a+=2)score(a);
    }
    const result=[];
    for(const hit of hits.sort((a,b)=>a.value-b.value)){
        if(result.every(({loop})=>Math.abs(loop.start-hit.loop.start)>8||Math.abs(loop.length-hit.loop.length)>16))result.push(hit);
        if(result.length===3)break;
    }
    return result;
}
