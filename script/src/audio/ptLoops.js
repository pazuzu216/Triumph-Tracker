// ProTracker 2.x loop effects. Each channel has its own EF clock and cursor,
// but channels using the same sample hear the same temporary loop bytes.
const increment=[0,5,6,7,8,10,11,13,16,19,22,26,32,43,64,128];

export function loopMemory(){
    const copies=new WeakMap(),channels=[];
    function select(track,sample,command){
        const ch=channels[track]??={speed:0,phase:0,cursor:0};
        if (sample){
            ch.sample=sample;
            ch.cursor=0;
        }
        ch.command=command;
        if ((command>>4)===15) ch.speed=command&15;
    }
    function tick(index,delayed=false){
        for (const ch of channels){
            if (!ch) continue;
            const {sample,command,speed}=ch;
            // On a fresh row only the EF command itself updates funk at tick 0.
            const advance=speed && (index || delayed || (command>>4)===15);
            const smooth=(command>>4)===8;
            if (advance) ch.phase+=increment[speed];
            const invert=ch.phase>=128;
            if (invert) ch.phase=0;
            if (!(invert || smooth) || !sample?.loop.enabled) continue;
            const {start,length}=sample.loop;
            if (start<0 || length<4 || start+length>sample.data.length) continue;
            let bytes=copies.get(sample);
            if (!bytes){
                bytes=Int8Array.from(sample.data.slice(start,start+length),
                    v=>Math.max(-128,Math.min(127,Math.round(v*128))));
                copies.set(sample,bytes);
            }
            if (invert){
                ch.cursor=(ch.cursor+1)%length;
                bytes[ch.cursor]=~bytes[ch.cursor];
            }
            if (smooth){
                // The wrap uses the already averaged first byte.
                for (let i=0;i<length;i++) bytes[i]=(bytes[i]+bytes[(i+1)%length])>>1;
            }
        }
    }
    return {select,tick,bytes:sample=>copies.get(sample)};
}

// A running AudioBufferSourceNode cannot see later writes to its buffer.
// Keep normal voices native until their first loop mutation, then schedule
// one PCM block per row through the same gain, panning and filter chain.
export function loopPlayback(){
    const memory=loopMemory(), voices=[],pending=[],scheduled=new Set();
    // Loop boundaries can be edited while playback is running. A held voice
    // keeps its original range until a new note picks up the edited sample.
    const versions=new WeakMap();
    function version(sample){
        if (!sample) return;
        const {data,dataRevision,loop}=sample;
        const old=versions.get(sample);
        if (old && old.data===data && old.dataRevision===dataRevision &&
            old.loop.start===loop.start && old.loop.length===loop.length &&
            old.loop.enabled===loop.enabled) return old;
        const current={data,dataRevision,loop:{...loop}};
        versions.set(sample,current);
        return current;
    }
    function trigger(track,note,sample,offset,time=note.time,rate=note.startPlaybackRate){
        // A DMA reload changes the source inside a tick. Keep both halves
        // of the row independent even though they share the channel gain.
        const looping=sample?.loop.enabled && note.source?.loop;
        note.loopVoice=looping ? {source:note.source,gain:note.volume,sample:version(sample),
            phase:offset||0,rate,rates:[],firstEnd:note.firstLoopEnd} : undefined;
        pending.push({track,time,voice:note.loopVoice});
    }
    function render(context,time,duration,ticks,delayed,adjustment=0){
        const hz=context.sampleRate;
        const end=Math.round((time+duration*ticks+adjustment)*hz);
        const blocks=[];
        for (let tick=0;tick<ticks;tick++){
            let first=Math.round((time+tick*duration+(tick?adjustment:0))*hz);
            const last=Math.round((time+(tick+1)*duration+adjustment)*hz);
            memory.tick(tick,delayed);
            // A sample swap can fall between ticks. Split the audio at
            // that frame without advancing the EF/E8 clock a second time.
            while (first<last){
                let next=last;
                for (const change of pending){
                    const frame=Math.round(change.time*hz);
                    if (frame>first && frame<next) next=frame;
                }
                renderSpan(first,next);
                first=next;
            }
        }
        function renderSpan(first,last){
            for (const {track,time,voice} of pending){
                if (Math.round(time*hz)===first){
                    const old=voices[track];
                    if (old?.block) old.block.end=first;
                    voices[track]=voice;
                }
            }
            for (const v of voices){
                if (!v) continue;
                const {sample,rates}=v;
                const {start,length}=sample.loop;
                const bytes=memory.bytes(sample);
                while (rates.length && Math.round(rates[0].time*hz)<=first)
                    v.rate=rates.shift().rate;
                if (!bytes){
                    v.phase+=(last-first)*v.rate;
                    continue;
                }
                if (!v.block){
                    if (!v.replaced){
                        v.source.stop(first/hz);
                        v.replaced=true;
                    }
                    v.block={first,end,buffer:context.createBuffer(1,end-first,hz),gain:v.gain};
                    blocks.push(v.block);
                }
                const out=v.block.buffer.getChannelData(0);
                const limit=start+length;
                // E8/EF mutate only the repeat region. The remainder of a
                // zero-start sample is still audible during the first pass.
                const read=index=>index>=start && index<limit ? bytes[index-start]/128 : sample.data[index];
                for (let i=first;i<last;i++){
                    if (v.phase>=(v.firstEnd || limit)){
                        v.phase=start+(v.phase-(v.firstEnd || limit))%length;
                        v.firstEnd=0;
                    }
                    const a=Math.floor(v.phase),b=a+1===(v.firstEnd || limit)?start:a+1;
                    const left=read(a),right=read(b);
                    out[i-v.block.first]=left+(right-left)*(v.phase-a);
                    v.phase+=v.rate;
                }
            }
        }
        pending.length=0;
        for (const v of voices) if (v) v.block=null;
        for (const block of blocks){
            const node=context.createBufferSource();
            node.buffer=block.buffer;
            node.connect(block.gain);
            node.start(block.first/hz,0,(block.end-block.first)/hz);
            if (!(context instanceof OfflineAudioContext)){
                scheduled.add(node);
                node.onended=()=>scheduled.delete(node);
            }
        }
    }
    function stop(){
        for (const node of scheduled) node.stop();
        scheduled.clear();
    }
    function select(track,sample,command){
        memory.select(track,version(sample),command);
    }
    return {select,trigger,render,stop};
}
