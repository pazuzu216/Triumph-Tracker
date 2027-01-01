import {renderFrame} from "./renderFrame.js";
import {SETTINGS} from "../enum.js";
import {withPatterns,backingGates} from "../fileformats/coverVersions.mjs";

function power(data){
    let sum=0;
    for(const x of data)sum+=x*x;
    return Math.sqrt(sum/data.length);
}

// Render through the same MOD player, including tempo, envelopes and
// effects before the selected pattern. No model runs during comparison.
export async function coverCompare(ctx,clip,selection,result,position,part,signal){
    const {source,mod}=result.check.positions[position];
    const seconds=Math.min(8,result.check.elapsed-mod,selection.duration-source);
    if(seconds<=0)throw Error("Select an earlier position");
    const stem={Melody:0,Bass:1,Drums:2}[part];
    const render=renderFrame({buffer:result.buffer,bpm:125,speed:6,rawPreview:true,
        polishWindow:{start:mod,end:mod+seconds,solo:stem==null?null:part,gates:result.gates,followDelay:true},
        stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
    signal.addEventListener("abort",render.cancel,{once:true});
    let b;
    try{b=await render.result}finally{signal.removeEventListener("abort",render.cancel)}
    signal.throwIfAborted();
    const n=b.channels[0].length;
    if(!n)throw Error("Nothing to compare");
    const output=ctx.createBuffer(2,n*2,b.rate);
    const obs=selection.observations;
    let isolated,description=part;
    if(stem===0){
        const a=Math.round(source*22050);
        const vocal=obs.stems.vocals.subarray(a,a+Math.floor(n/2));
        const primary=obs.melody.subarray(a,a+Math.floor(n/2));
        const singing=power(vocal)>.15*power(primary)&&selection.events.some(e=>e.time>=source&&e.time<source+seconds&&e.notes.some(n=>n.vocal));
        isolated=singing?obs.stems.vocals:obs.melody;
        description=singing?"Vocals / Melody":"Instruments / Melody";
    }
    if(stem===1){
        isolated=obs.bass;
        if(obs.weakBass)description="Low pass / Bass";
    }
    if(stem===2)isolated=obs.stems.drums;
    const begin=Math.round((isolated?source:selection.start+source)*b.rate);
    let aa=0,bb=0,pa=0,pb=0;
    for(let c=0;c<2;c++){
        const a=isolated||clip.audio.getChannelData(Math.min(c,clip.audio.numberOfChannels-1));
        const dest=output.getChannelData(c);
        let low=0;
        for(let i=0;i<n;i++){
            const j=begin+i;
            let x=isolated?((a[j>>1]||0)+(a[(j+1)>>1]||0))*.5:a[j]||0;
            if(stem===1&&obs.weakBass){low+=.025*(x-low);x=low}
            const y=b.channels[c][i];
            aa+=x*x;bb+=y*y;pa=Math.max(pa,Math.abs(x));pb=Math.max(pb,Math.abs(y));
            const fade=Math.min(1,i/200,(n-1-i)/200);
            dest[i]=x*fade;dest[i+n]=y*fade;
        }
    }
    const gain=Math.min(4,Math.sqrt(aa/Math.max(1e-10,bb)));
    const scale=1/Math.max(1,pa,pb*gain);
    for(let c=0;c<2;c++){
        const data=output.getChannelData(c);
        for(let i=0;i<n;i++){data[i]*=scale;data[n+i]*=scale*gain}
    }
    return {output,description,seconds};
}

// A stored take includes the unarranged pattern bytes. Both renders use
// exactly the same sample data and pre-roll from the beginning of the MOD.
export async function compareVersions(ctx,buffer,reference,start,duration,signal,melody){
    const original=withPatterns(buffer,reference);
    const halves=[];
    for(const data of [original,buffer]){
        signal.throwIfAborted();
        const solo=melody?{solo:"Backing",gates:backingGates(data,melody[halves.length]),followDelay:true}:{};
        const task=renderFrame({buffer:data,bpm:125,speed:6,rawPreview:true,
            polishWindow:{start,end:Math.min(duration,start+8),...solo},stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
        signal.addEventListener("abort",task.cancel,{once:true});
        try{halves.push(await task.result)}finally{signal.removeEventListener("abort",task.cancel)}
    }
    signal.throwIfAborted();
    const n=Math.min(...halves.map(x=>x.channels[0].length));
    if(!n)throw Error("No audio at this position");
    const audio=ctx.createBuffer(2,n*2,halves[0].rate);
    let peak=1;
    for(const {channels} of halves)for(const data of channels)for(const x of data)peak=Math.max(peak,Math.abs(x));
    for(let ch=0;ch<2;ch++){
        const out=audio.getChannelData(ch);
        halves.forEach(({channels},i)=>{
            for(let j=0;j<n;j++)out[i*n+j]=channels[ch][j]*Math.min(1,j/200,(n-j-1)/200)/peak;
        });
    }
    const node=ctx.createBufferSource();
    node.buffer=audio;
    node.loop=true;
    node.connect(ctx.destination);
    return node;
}
