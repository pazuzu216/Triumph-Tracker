// Sample ranges use an inclusive start and exclusive end. Only MOD loop
// boundaries need word alignment. Odd-length PCM must survive other edits.
export function sampleLoop(start,end){
    start=Math.max(0,start & ~1);
    const length=(end & ~1)-start;
    return length>=4 ? {enabled:true,start,length,type:1} :
        {enabled:false,start:0,length:2,type:1};
}

// Only exact digital zero is safe to classify as silence. Never delete
// part of a repeat, change its alignment, or erase a fully silent sample.
export function sampleLead(sample){
    let frames=0;
    while (frames<sample.length && sample.data[frames]===0) frames++;
    const silent=frames===sample.length;
    const removable=sample.loop.enabled ? Math.min(frames,sample.loop.start)&~1 : frames;
    // A single zero is also a common waveform start (a zero crossing).
    return {frames,silent,removable:silent || removable<2 ? 0 : removable};
}

export function editAudio(sample,action,start,end,clipboard){
    const data=Array.isArray(sample.data) ? sample.data : Array.from(sample.data);
    const loop=sample.loop;
    let loopStart=loop.start,loopEnd=loop.start+loop.length;
    let next;
    if (action==="trim"){
        next=data.slice(start,end);
        loopStart=Math.max(0,loopStart-start);
        loopEnd=Math.min(end,loopEnd)-start;
        start=0;
        end=next.length;
    } else if (action==="cut" || action==="paste"){
        const insert=action==="paste" ? clipboard : [];
        const delta=insert.length-(end-start);
        if (data.length+delta>131070) throw new Error("MOD limit: 131070 samples");
        next=data.slice(0,start).concat(insert,data.slice(end));
        // Inserting exactly at the start moves the loop. An insertion at
        // the end stays outside it. A deleted loop collapses and switches off.
        if (loopStart>=end) loopStart+=delta;
        else if (loopStart>start) loopStart=start;
        if (loopEnd>start) loopEnd=loopEnd>=end ? loopEnd+delta : start+insert.length;
        end=start+insert.length;
    } else {
        next=data.slice();
        if (start===end) {start=0;end=data.length;}
        if (action==="reverse"){
            for (let i=start,j=end-1;i<j;i++,j--) [next[i],next[j]]=[data[j],data[i]];
            if (loopStart>=start && loopEnd<=end){
                [loopStart,loopEnd]=[start+end-loopEnd,start+end-loopStart];
            }
        } else if (action==="normalize"){
            let peak=0;
            for (let i=start;i<end;i++) peak=Math.max(peak,Math.abs(data[i]));
            if (!peak) return;
            const gain=(127/128)/peak;
            for (let i=start;i<end;i++) next[i]=data[i]*gain;
        } else throw new Error("Unknown sample operation");
    }
    const newLoop=loop.enabled ? sampleLoop(loopStart,loopEnd) : {...loop};
    return {data:next,loop:newLoop,start,end};
}

// Convert a complete instrument. MOD stores samples as bytes, so changing
// their count also changes the pitch at a fixed note. Keep loop ends even.
export function resampleAudio(sample,ratio){
    const length=Math.round(sample.length*ratio/2)*2;
    if(!Number.isFinite(length)||length<2||length>131070) throw Error("Resample outside MOD limits");
    const scale=length/sample.length;
    const data=Array.from({length},(_,i)=>{
        const x=i/scale, k=Math.floor(x);
        if(scale>=1){
            const next=Math.min(sample.length-1,k+1);
            return sample.data[k]+(sample.data[next]-sample.data[k])*(x-k);
        }
        // Average over the covered interval when reducing the rate.
        let total=0;
        const end=(i+1)/scale;
        for(let j=k;j<Math.min(sample.length,end);j++)
            total+=sample.data[j]*(Math.min(end,j+1)-Math.max(x,j));
        return total*scale;
    });
    const align=n=>Math.round(n*scale/2)*2;
    const loop=sample.loop.enabled?sampleLoop(align(sample.loop.start),
        align(sample.loop.start+sample.loop.length)):{...sample.loop};
    if(sample.loop.enabled && !loop.enabled) throw Error("Loop would be too short");
    return {data,loop,start:0,end:length,offset:0,span:length,
        originalSampleRate:Math.round((sample.originalSampleRate||8287)*scale)};
}

export function sampleFX(sample,action,start,end,clipboard=[],options={}){
    const data=Array.from(sample.data);
    if(start===end){start=0;end=sample.length;}
    const length=end-start;
    if(length<2) throw Error("Select at least two bytes");
    if(action==="mix" && !clipboard.length) throw Error("Copy a sample range first");
    const delay=Math.min(Math.floor(length/2),Math.round(8287*.12));
    const clip=n=>Math.max(-1,Math.min(127/128,n));
    const mix=(a,b)=>clip((a+b)*(options.clipMix?1:.5));
    if(action==="ptEcho" && (!Number.isInteger(options.pos)||options.pos<1||options.pos>=length))
        throw Error("POS must be inside the sample or shorter than the range");
    if(action==="crossfade"){
        const count=Math.min(128,Math.floor(length/2));
        for(let i=0;i<count;i++){
            const a=start+i,b=end-1-i,weight=(1-i/count)/2;
            const delta=(data[b]-data[a])*weight;
            data[a]=clip(data[a]+delta);
            data[b]=clip(data[b]-delta);
        }
    }else for(let i=start;i<end;i++){
        const t=(i-start)/(length-1),value=data[i];
        switch(action){
            case "fadein": data[i]=value*t; break;
            case "fadeout": data[i]=value*(1-t); break;
            case "ptBoost":{
                // Enhance the high frequencies using a quarter of the 8-bit first difference.
                const previous=i===start?0:sample.data[i-1];
                data[i]=clip(value+Math.trunc((value-previous)*32)/128);
                break;
            }
            case "ptFade": data[i]=mix(value,sample.data[end-1-(i-start)]);break;
            case "ptEcho": if(i>=start+options.pos) data[i]=mix(value,data[i-options.pos]);break;
            case "boost": data[i]=clip(value*1.5); break;
            case "filter": if(i>start) data[i]=(value+data[i-1])/2; break;
            case "echo": if(i>=start+delay) data[i]=clip(value+.45*sample.data[i-delay]); break;
            case "mix": if(i-start<clipboard.length) data[i]=mix(value,clipboard[i-start]); break;
            default: throw Error("Unknown effect");
        }
    }
    return {data,loop:{...sample.loop},start,end};
}

// Command 900 recalls offset memory, it cannot represent an explicit zero.
export function offset9xx(position,length){
    const step=Math.max(0,Math.min(255,Math.floor((length-1)/256),Math.round(position/256)));
    return {step,byte:step*256,code:step?"9"+step.toString(16).toUpperCase().padStart(2,"0"):"Start"};
}
