import {coverGrid,coverInfo} from "./cover.mjs";
import {stablePulse} from "./coverRhythm.mjs";

// Keep a bounded musical context for the transcriber, onset thresholds,
// octave votes and dynamics. Overlap only on the left so adding audio to
// the end cannot change the input to an already completed window.
export function coverWindows(duration){
    const windows=[];
    for(let from=0;from<duration-1e-6;from+=30){
        const start=Math.max(0,from-6),end=Math.min(duration,from+30);
        windows.push({start,from,end,duration:end-start});
    }
    return windows;
}

function observationsFor(windows,duration){
    if(!windows[0].observations)return;
    if(windows.length===1)return windows[0].observations;
    const join=read=>{
        const data=new Float32Array(Math.ceil(duration*22050));
        for(const w of windows){
            const i=Math.round(w.from*22050),skip=Math.round((w.from-w.start)*22050);
            data.set(read(w.observations).subarray(skip,skip+data.length-i),i);
        }
        return data;
    };
    return {
        stems:{vocals:join(o=>o.stems.vocals),drums:join(o=>o.stems.drums)},
        melody:join(o=>o.melody),bass:join(o=>o.bass),
        weakBass:windows.every(w=>w.observations.weakBass),
        hits:windows.flatMap(w=>w.observations.hits.filter(h=>h.time+w.start>=w.from)
            .map(h=>({...h,time:h.time+w.start})))
    };
}

export async function scanTimeline(clip,selected,high,analyze,signal,report,previous){
    const windows=[];
    const ranges=coverWindows(selected.duration);
    for(const [i,range] of ranges.entries()){
        signal.throwIfAborted();
        const start=selected.start+range.start;
        const status=s=>report((ranges.length>1?"Part "+(i+1)+"/"+ranges.length+" • ":"")+s);
        const cached=previous?.clip===clip&&previous.high===high&&previous.windows.find(w=>
            w.start+previous.start===start&&w.duration===range.duration);
        if(cached){
            windows.push({...cached,...range});
            status("Analysis reused");
            continue;
        }
        const pcm=selected.pcm.subarray(Math.round(range.start*24000),Math.round(range.end*24000));
        const {events,observations}=await analyze({pcm,start,duration:range.duration},status);
        signal.throwIfAborted();
        const info=coverInfo(events);
        info.bpm=stablePulse(pcm,info,observations?.pulseHits||observations?.hits)||info.bpm;
        windows.push({...range,pcm,events,observations,info});
    }
    const events=windows.flatMap(w=>w.events.filter(e=>e.time+w.start>=w.from)
        .map(e=>({...e,time:e.time+w.start,notes:e.notes.map(n=>({...n,end:n.end+w.start}))})));
    if(!events.some(e=>e.notes.length||e.chord&&e.chord!=="N"))throw Error("No melody or chords detected. Try another range");
    const notes=events.flatMap(e=>e.notes);
    const first=windows.find(w=>w.info.bpm)||windows[0];
    const info={...first.info,key:windows.find(w=>w.info.key)?.info.key,
        vocal:notes.filter(n=>n.vocal).length,ins:notes.filter(n=>!n.vocal).length};
    return {...selected,clip,high,windows,events,info,observations:observationsFor(windows,selected.duration)};
}

export function scoreWindows(selection,options){
    let shift,previous,previousTempo=selection.info.bpm;
    const history=[];
    return selection.windows.map(({start,from,pcm,observations,events,info})=>{
        // Transpose the recording once. A modulation must not reset the
        // selected target key at every join.
        const grid=coverGrid(events,pcm,{...options,duration:selection.duration,observations,shift,fallbackBpm:previousTempo,
            phrases:{history,start,from:from??start},
            continuation:previous&&{...previous,time:previous.time-start}});
        // The overlap is for analysis. Do not harvest another instrument
        // from attacks that belong to the preceding window.
        grid.captureFrom=(from??start)-start;
        if(info.key)shift=grid.shift;
        const last=grid.ticks.at(-1);
        previousTempo=last.sourceBpm;
        previous={time:start+last.time+15/last.sourceBpm,step:last.step+1,stable:grid.info.stable,meter:info.meter.join("/"),riff:!!grid.riff};
        return {start,grid};
    });
}
