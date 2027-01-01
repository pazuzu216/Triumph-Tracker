// SheetSage2 event stream and stitching, after yue2.cpp (MIT).
// Keep the original subbeat and field IDs for later overlapping windows.
const fields=["subbeat_shift","time","meter","eighth_position","structure","key","full_chord","pitch","duration"];
export function median(values){
    const a=values.slice().sort((a,b)=>a-b);
    return a.length?(a[a.length>>1]+a[(a.length-1)>>1])/2:0;
}

export function windowPrefix(t,events,start,until){
    const ids=[t.sos,...[0,1,2,3,5,7].map(i=>t.ranges.prompt[0]+i),t.out];
    const source=events.filter(e=>e.time>=start-0.0001&&e.time<until-0.0001).sort((a,b)=>a.step-b.step||a.time-b.time);
    const first=source.findIndex(e=>e.stamp||e.meter||e.eighth!=null);
    if(first<0)return {ids,base:0};
    const context=[],base=source[first].step;
    for(const e of events){
        if(e.time>source[first].time+1e-6)break;
        for(const f of [2,4,5,6])if(e.ids[f])context[f]=e.ids[f];
    }
    const [zero,end]=t.ranges.subbeat_shift;
    let previous=base;
    for(const e of source.slice(first)){
        let delta=e.step-previous;
        previous=e.step;
        while(delta>end-zero-1){ids.push(end-1);delta-=end-zero-1}
        ids.push(zero+delta);
        if(e.stamp)ids.push(t.ranges.time[0]+Math.min(29999,Math.max(0,Math.round((e.time-start)*100))));
        for(let f=2;f<=7;f++){
            const part=e.ids[f]||(e===source[first]&&(f!==2||e.eighth!=null)?context[f]:null);
            if(part)ids.push(...part);
        }
    }
    if(ids.length>=5120-128)throw Error("Dense overlap. Select a shorter range");
    return {ids,base};
}

// A shift opens an event. Rhythm and melody each have a two-token form.
export function grammar(t){
    let run=0,last=0;
    const ranges=fields.map(f=>t.ranges[f]);
    function advance(id){
        last=ranges.findIndex(([a,b])=>id>=a&&id<b);
        if(last<0)throw Error("Invalid SheetSage2 token");
        run=last?0:run+1;
    }
    function draw(logits){
        let best=last?t.eos:-1,score=last?logits[t.eos]:-Infinity;
        function allow(i){
            const [a,b]=ranges[i];
            for(let j=a;j<b;j++)if(logits[j]>score){best=j;score=logits[j]}
        }
        if(run<4)allow(0);
        if(last===2)allow(3);
        else if(last===7){allow(7);allow(8)}
        else{
            for(let i=last+1;i<7;i++)allow(i);
            allow(7);
        }
        if(!Number.isFinite(score))throw Error("Invalid SheetSage2 prediction");
        return best;
    }
    return {advance,draw};
}

export async function generateEvents(dec,t,prefix,stop,progress,inspect){
    const {advance,draw}=grammar(t);
    const ids=prefix.slice();
    let covered=0;
    for(let i=0;i<prefix.length-1;i++){
        if(i%100===0)progress("SheetSage2 • context "+i+"/"+prefix.length);
        await dec.next(prefix[i],i,true);
    }
    for(const id of prefix.slice(prefix.indexOf(t.out)+1))advance(id);
    let step=0;
    while(ids.length<5120){
        const logits=await dec.next(ids.at(-1),ids.length-1,false);
        if(!step)await inspect?.("logits_0",logits);
        const id=draw(logits);
        ids.push(id);
        if(id===t.eos)break;
        advance(id);
        if(id>=t.ranges.time[0]&&id<t.ranges.time[1]){
            covered=(id-t.ranges.time[0])/100;
            if(covered>=stop){covered=-1;break}
        }
        if(step++%40===0)progress("SheetSage2 • "+Math.floor(covered)+" / "+Math.ceil(stop)+" s");
    }
    if(ids.at(-1)!==t.eos)ids.push(t.eos);
    return {ids,covered,full:ids.length>=5104};
}

export function decodeEvents(t,ids,{start,accepted,end,duration,base}){
    const events=[],anchors=new Map(),ranges=fields.map(f=>t.ranges[f]);
    let step=0,event;
    for(const id of ids.slice(ids.indexOf(t.out)+1)){
        if(id===t.eos)break;
        const f=ranges.findIndex(([a,b])=>id>=a&&id<b);
        if(f<0)throw Error("Invalid SheetSage2 event");
        const value=id-ranges[f][0];
        if(f===0){step+=value;event=null;continue}
        if(!event){event={step:base+step,ids:[],notes:[]};events.push(event)}
        (event.ids[Math.min(7,f)]??=[]).push(id);
        switch(f){
            case 1:event.stamp=true;anchors.set(event.step,value/100);break;
            case 2:event.meter=t.meters[value];break;
            case 3:event.eighth=value;break;
            case 4:event.section=t.structures[value];break;
            case 5:event.key=t.keys_abc[value];break;
            case 6:event.chord=t.full_chords_abc[value]||"N";break;
            case 7:event.notes.push({midi:value%128,vocal:value<128,length:t.duration_templates[0]});break;
            case 8:event.notes.at(-1).length=t.duration_templates[value];break;
        }
    }
    const a=[...anchors];
    const rate=median(a.slice(1).map(([s,v],i)=>(v-a[i][1])/(s-a[i][0])));
    function time(s){
        const i=a.findIndex(p=>p[0]>=s);
        if(i>0){
            const [x,y]=a[i-1],[u,v]=a[i];
            return start+y+(v-y)*(s-x)/(u-x);
        }
        const [x,y]=a[i<0?a.length-1:0]||[base,0];
        return start+Math.max(0,Math.min(300,y+(s-x)*(rate>0?rate:0.125)));
    }
    return events.filter(e=>{
        e.time=time(e.step);
        if(e.time<accepted-0.0001||e.time>=end-0.0001)return false;
        for(const note of e.notes)note.end=Math.min(duration,Math.max(e.time+0.04,time(e.step+note.length)));
        return true;
    });
}
