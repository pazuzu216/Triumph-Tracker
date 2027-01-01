import {melWindow} from "./coverInput.js";
import {gpuOps} from "./coverGPU.js";
import {encode} from "./coverMert.js";
import {decoder} from "./coverDecoder.js";
import {decodeEvents,generateEvents,windowPrefix} from "./coverEvents.js";

export async function transcribe(pcm,{mert2,sheetsage2},progress=()=>{},signal,inspect,allowEmpty=false){
    if(!mert2||!sheetsage2)throw Error("Load MERT and SheetSage2 Q8_0");
    if(pcm.length<1025||!pcm.some(x=>Math.abs(x)>0.00001)){
        if(allowEmpty)return [];
        throw Error("No audio in selection");
    }
    const adapter=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});
    if(!adapter)throw Error("Cover needs WebGPU on localhost or HTTPS");
    const device=await adapter.requestDevice();
    const gpu=gpuOps(device,signal);
    const tap=inspect&& (async (name,data)=>{
        if(!(data instanceof GPUBuffer))return inspect(name,data);
        const stage=gpu.staging(data.size/4);
        gpu.start();
        const copy=await gpu.read(data,stage);
        stage.destroy();
        return inspect(name,copy);
    });
    const duration=pcm.length/24000,t=sheetsage2.tokens,events=[];
    let start=0,accepted=0;
    try{
        for(let index=0;;index++){
            gpu.check();
            let last=start+300>=duration-1e-6;
            let end=last?duration:start+200;
            const status=s=>progress((duration>300?"Part "+(index+1)+" • ":"")+s);
            status("MERT • spectrogram");
            const offset=Math.round(start*24000);
            const mel=await melWindow(pcm.subarray(offset,offset+7200000),mert2,signal);
            const memory=await encode(gpu,mert2,sheetsage2,mel,status,tap);
            const prefix=windowPrefix(t,events,start,accepted);
            const dec=decoder(gpu,sheetsage2,memory);
            const {ids,covered,full}=await generateEvents(dec,t,prefix.ids,end-start,status,tap);
            await dec.close();
            await tap?.("tokens_"+index,ids);
            if(covered>=0&&(!last||full)){
                last=false;
                end=Math.min(end,start+covered);
                if(end<=accepted+0.001||end<=start+100)throw Error("Too many events. Select a shorter range");
            }
            events.push(...decodeEvents(t,ids,{start,accepted,end,duration,base:prefix.base}));
            events.sort((a,b)=>a.time-b.time||a.step-b.step);
            if(last)break;
            accepted=end;
            start=end-100;
        }
        if(!allowEmpty&&!events.some(e=>e.notes.length||e.chord&&e.chord!=="N"))throw Error("No melody or chords detected. Try another range");
        return events;
    }finally{device.destroy()}
}
