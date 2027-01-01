import {patternFlow,sameLoopRoute} from "./patternFlow.js";
import Tracker from "../tracker.js";
import Audio from "../audio.js";
import {SETTINGS,STEREOSEPARATION} from "../enum.js";
import ProTracker from "../fileformats/protracker.js";
import {BinaryStream} from "../filesystem.js";
import {audioBufferToWav} from "../lib/audioBufferToWav.js";

// OfflineAudioContext needs the final frame count before we schedule notes.
// Follow the order list once, keeping finite E6 loops distinct from song restarts.
export function planSong(song,bpm,speed,selection,timeOnly=false,until,live=false){
    if(SETTINGS.vblank) bpm=125;
    let position=0,row=0,time=0;
    if(selection){position=selection.position;row=selection.first;}
    const starts=[],counts=[],accesses=[];
    const rows=[],seen=new Map();
    let steps=0;
    playback: while (position<song.length){
        if(position===until)break;
        const pattern=song.patterns[song.patternTable[position]];
        const key=[position,row,...pattern[row].map((_,i)=>counts[i]||0)].join(":");
        const previous=seen.get(key);
        for (let visit=previous;visit;visit=visit.previous){
            if (sameLoopRoute(visit,starts,accesses)) break playback;
        }
        seen.set(key,{starts:starts.slice(),offset:accesses.length,previous});
        const firstTick=2.5/bpm;
        let stop=false;
        for (const note of pattern[row]){
            if (note.effect!==15) continue;
            const value=note.param;
            if (!value) stop=true;
            else if (value<32 || SETTINGS.vblank) speed=value;
            else bpm=value;
        }
        if (stop) break;
        const flow=patternFlow(pattern[row],position,row,starts,counts,false,accesses);
        const delay=flow.patternDelay;
        const duration=speed*2.5/bpm;
        // Only the first tick of a tempo change uses the previous CIA interval.
        const adjustment=firstTick-2.5/bpm;
        if(!timeOnly) rows.push({position,row,time,pattern,duration,delay,adjustment,speed});
        time+=duration*(1+delay)+adjustment;
        if(timeOnly && ++steps>200000) throw Error("Song too complex to time");
        if (!timeOnly && !live && time>900) throw new Error("Audio export supports up to 15 minutes.");
        if(selection){
            if(row++===selection.last) break;
            continue;
        }
        if (flow.patternBreak || row===63){
            position=flow.targetSongPosition??position+1;
            row=flow.targetPatternPosition??0;
        } else row++;
    }
    if(until!==undefined)return {bpm,speed};
    if (!time) throw new Error("No playable rows.");
    return {rows,time};
}

// Runs in a disposable frame. The tracker, effects and audio graph are singletons.
export async function renderSong({buffer,audition,polishWindow,analysis,stem,scopes,selection,liveContext,from=0,rawPreview=false,modern,stereo,bpm,speed,format="wav",onTimeline,pt23Loops=false,vblank=false,amigaFilter=false},progress){
    SETTINGS.vblank=vblank;
    SETTINGS.amigaFilter=amigaFilter;
    SETTINGS.pt23Loops=pt23Loops;
    Tracker.init();
    const mod=ProTracker(), file=new BinaryStream(buffer,true);
    mod.validate(file);
    const song=mod.load(file,"export.mod");
    if(audition?.order){
        const {patterns,table,length}=audition.order;
        song.patterns=patterns;
        song.patternTable=table;
        song.length=length;
    }
    if(audition){
        for(const [slot,sound] of Object.entries(audition.samples||{})){
            const inst=Tracker.getInstrument(+slot);
            Object.assign(inst.sample,sound,{length:sound.data.length});
            inst.setFineTune(sound.finetune);
        }
        if(audition.rows){
            const pattern=song.patterns[song.patternTable[selection.position]];
            audition.rows.forEach((row,y)=>row.forEach((cell,x)=>pattern[y][x].populate(cell)));
        }
    }
    if(selection?.position && (audition||analysis?.doctor)){
        ({bpm,speed}=planSong(song,bpm,speed,undefined,true,selection.position));
    }
    if(liveContext && from){
        ({bpm,speed}=planSong(song,bpm,speed,undefined,true,from));
        song.patternTable=song.patternTable.slice(from);
        song.length-=from;
    }
    let {rows,time}=planSong(song,bpm,speed,selection,false,undefined,!!liveContext||!!analysis);
    if(analysis?.doctor){
        // Chunk by played row, including visits to the same POS via pattern loops.
        // Render context before the boundary only to measure interrupted notes.
        const first=analysis.cursor||0;
        const begin=rows[first]?.time??time;
        const end=rows.findIndex(r=>r.time>=begin+30);
        const origin=rows.find(r=>r.time>=begin-8)?.time??begin;
        if(end>=0){
            time=rows[end].time;
            analysis.next=end;
        }
        rows=rows.filter(r=>r.time>=origin && r.time<time)
            .map(r=>({...r,preRoll:r.time<begin,time:r.time-origin}));
        time-=origin;
        scopes=true;
    }else if(analysis){
        const start=analysis.position;
        const origin=rows.find(r=>r.position===Math.max(0,start-1))?.time??0;
        const end=rows.find(r=>r.position>start && r.time-origin>=30);
        if(end)time=end.time;
        rows=rows.filter(r=>r.time>=origin && r.time<time).map(r=>({...r,time:r.time-origin}));
        time-=origin;
        analysis.next=end?.position;
        scopes=true;
    }
    if(liveContext){
        Audio.init(liveContext);
        Tracker.reset();
        Tracker.setBPM(bpm);
        Tracker.setAmigaSpeed(speed);
        Audio.setStereoSeparation(stereo);
        const origin=liveContext.currentTime+.12;
        Tracker.resetPatternLoops();
        let cursor=0,shown=-1;
        return new Promise((resolve,reject)=>{
            function schedule(){
                try{
                    if(liveContext.state==="closed")return resolve();
                    const elapsed=liveContext.currentTime-origin;
                    while(cursor<rows.length && rows[cursor].time<elapsed+1){
                        const step=rows[cursor++];
                        const start=origin+step.time;
                        Tracker.playPatternStep(step.row,start,step.pattern,step.position);
                        for(let n=1;n<=step.delay;n++)Tracker.repeatEffects(start+n*step.duration+step.adjustment);
                    }
                    while(shown+1<rows.length && rows[shown+1].time<=elapsed){
                        shown++;
                        if(!shown||rows[shown-1].position!==rows[shown].position)
                            progress("Playing / "+(song.length*64)+" rows / POS "+(from+rows[shown].position));
                    }
                    if(elapsed>=time)return resolve();
                    setTimeout(schedule,75);
                }catch(e){reject(e);}
            }
            schedule();
        });
    }
    if(polishWindow){
        time=Math.min(time,polishWindow.end);
        rows=rows.filter(step=>step.time<time);
    }
    if(rawPreview && !polishWindow && time>300) throw Error("Preview over 5 minutes / reduce length or increase BPM");
    if(selection && time>30) throw Error('Select at most 30 seconds');
    if (onTimeline) onTimeline(rows.map(({position,row,time})=>({position,row,time})));
    const rate=44100,frames=Math.round(time*rate),lead=rate/10;
    progress("Rendering "+time.toFixed(1)+" s ...");
    Audio.startRendering((frames+lead+.5)/rate,scopes?6:2);
    if(scopes){
        const ctx=Audio.context, mixer=ctx.createChannelMerger(6), split=ctx.createChannelSplitter(2);
        Audio.cutOffVolume.disconnect();
        Audio.cutOffVolume.connect(split);
        split.connect(mixer,0,0);
        split.connect(mixer,1,1);
        Audio.filterChains.slice(0,4).forEach((chain,i)=>chain.output().connect(mixer,0,i+2));
        mixer.connect(ctx.destination);
    }
    Tracker.reset();
    Tracker.setBPM(bpm);
    Tracker.setAmigaSpeed(speed);
    if(selection) Audio.filterChains.forEach((chain,i)=>{
        if(i<selection.left || i>selection.right) chain.output().disconnect();
    });
    if(Number.isInteger(stem)) Audio.filterChains.forEach((chain,i)=>{
        if(i!==stem) chain.output().disconnect();
    });
    Audio.setStereoSeparation(stereo??(modern?STEREOSEPARATION.BALANCED:STEREOSEPARATION.FULL));
    // Gate individual channels after the player has processed every effect.
    // A tracker channel may change roles several times in one measure.
    const solo=polishWindow?.solo;
    const gates=solo&&Audio.filterChains.slice(0,4).map(chain=>{
        const gate=Audio.context.createGain();
        gate.gain.value=0;
        chain.output().disconnect(Audio.lowPassfilter);
        chain.output().connect(gate);
        gate.connect(Audio.lowPassfilter);
        return gate;
    });
    // Keep future voices out of the audio graph until needed. Leave enough
    // lookahead for the fade on the previous note and render-quantum rounding.
    const context=Audio.context;
    const triggers=[];
    let preRoll=false;
    if(analysis?.doctor)Tracker.onPreviewTrigger=e=>triggers.push({...e,preRoll});
    Tracker.resetPatternLoops();
    let rendering,nextBatch=8;
    for (const step of rows){
        preRoll=step.preRoll;
        const start=lead/rate+step.time;
        if (step.time>=nextBatch && context.suspend && context.resume){
            const paused=context.suspend(start-.05);
            if (!rendering) rendering=context.startRendering();
            else await context.resume();
            await paused;
            nextBatch=step.time+8;
        }
        if(gates){
            const changes=polishWindow.gates[step.position*64+step.row];
            if(changes)for(const [c,role] of Object.entries(changes)){
                const gain=gates[c].gain;
                const cell=step.pattern[step.row][c];
                const ticks=polishWindow.followDelay&&cell.effect===14&&(cell.param>>4)===13?cell.param&15:0;
                gain.setValueAtTime(role===solo?1:0,start+ticks*step.duration/step.speed);
            }
        }
        Tracker.playPatternStep(step.row,start,step.pattern,step.position);
        for (let n=1;n<=step.delay;n++) Tracker.repeatEffects(start+n*step.duration+step.adjustment);
    }
    if (rendering) await context.resume();
    const rendered=await (rendering || context.startRendering());
    progress("Encoding stereo "+format.toUpperCase()+" ...");
    const skip=audition?.first!=null?rows.find(r=>r.row===audition.first)?.time:0;
    if(skip===undefined)throw Error("Selection after stop");
    const begin=lead+Math.round((skip||polishWindow?.start||0)*rate);
    const channels=[0,1].map(i=>rendered.getChannelData(i).subarray(begin,lead+frames));
    if(analysis){
        const blocks=[];
        for(const [i,step] of rows.entries()){
            if(step.position<analysis.position)continue;
            const first=lead+Math.round(step.time*rate),last=lead+Math.round((rows[i+1]?.time??time)*rate);
            const levels=[];
            let peak=0;
            for(let c=0;c<6;c++){
                const data=rendered.getChannelData(c);
                let power=0;
                for(let j=first;j<last;j++){
                    power+=data[j]*data[j];
                    if(c<2)peak=Math.max(peak,Math.abs(data[j]));
                }
                levels.push(Math.sqrt(power/(last-first)));
            }
            blocks.push({pos:step.position,row:step.row,duration:(last-first)/rate,peak,levels});
        }
        if(analysis.doctor){
            for(const e of triggers){
                const data=rendered.getChannelData(e.track+2);
                const end=Math.min(data.length,Math.round(e.time*rate));
                let power=0;
                for(let j=Math.max(0,end-441);j<end;j++)power+=data[j]**2;
                e.before=Math.sqrt(power/441);
            }
            return {next:analysis.next,blocks,triggers};
        }
        return {next:analysis.next,blocks};
    }
    // Attenuate both sides equally only if the mix would clip.
    let peak=1;
    for (const data of channels) for (let i=0;i<data.length;i++) peak=Math.max(peak,Math.abs(data[i]));
    if (!polishWindow&&peak>1) for (const data of channels) for (let i=0;i<data.length;i++) data[i]/=peak;
    if(polishWindow){
        const rms=channels.map(data=>Math.round(10*Math.log10(1e-10+data.reduce((s,n)=>s+n*n,0)/data.length)));
        return {channels,rate,peak,check:"L/R "+rms.join("/")+" dB"};
    }
    if(selection || rawPreview) return {channels,rate};
    if(scopes){
        const traces=Array.from({length:4},(_,c)=>{
            const samples=rendered.getChannelData(c+2), trace=new Int8Array(Math.ceil(frames/8));
            for(let i=0;i<trace.length;i++) trace[i]=Math.max(-127,Math.min(127,255*samples[lead+8*i]));
            return trace;
        });
        return {channels,traces,rate};
    }
    if (format!=="wav"){
        const {encodeSong}=await import("./songEncoder.js");
        return encodeSong(format,channels,rate,progress);
    }
    const wav=audioBufferToWav({numberOfChannels:2,sampleRate:rate,getChannelData:i=>channels[i]});
    if(Number.isInteger(stem)) return wav;
    return new Blob([wav],{type:"audio/wav"});
}
