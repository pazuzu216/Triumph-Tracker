import {median} from "../audio/coverEvents.js";

// Timbre is relative to this recording. Compare the balance of partials
// at the attack, independently of pitch, mastering level and transposition.
function signature(n,frames,shift){
    const m=n.pitch+60-shift;
    const {tones,attack}=frames[n.index];
    const power=[0,12,19].map(d=>tones[m+d]||0);
    const sum=power.reduce((a,b)=>a+b,0)||1;
    return [...power.map(p=>p/sum),.3*Math.min(1.5,attack||0)];
}
const distance=(a,b)=>Math.hypot(...a.map((x,k)=>x-b[k]));
const center=group=>group[0].color.map((_,i)=>median(group.map(n=>n.color[i])));

// Learn an answer only if a distinct sound keeps returning in detached
// figures. A different register or a short note alone isn't a new part.
function identify(notes,frames,shift){
    const held=[],detached=[];
    for(const [i,n] of notes.entries()){
        n.color=signature(n,frames,shift);
        const next=notes[i+1],prev=notes[i-1];
        const space=next?.index>n.end||prev?.end<n.index;
        if(n.end-n.index>=2&&!space||n.end-n.index>=4)held.push(n);
        if(space&&n.end-n.index<=4)detached.push(n);
    }
    if(held.length<3||detached.length<3)return;
    const lead=center(held);
    const separate=detached.filter(n=>distance(n.color,lead)>.4);
    if(separate.length<3)return;
    const clusters=[];
    for(const n of separate){
        const match=clusters.find(a=>distance(a[0].color,n.color)<.22);
        if(match)match.push(n);
        else clusters.push([n]);
    }
    const family=clusters.sort((a,b)=>b.length-a.length)[0];
    if(family.length<3)return;
    const answer=center(family);
    const usualLength=median(family.map(n=>n.end-n.index));
    const close=n=>n&&distance(n.color,answer)<.24;
    // The same intervals may recur transposed. Use them to recognise
    // a partially masked note between two confident attacks.
    const motifs=new Set();
    const key=(a,b)=>[b.pitch-a.pitch,b.index-a.index].join("/");
    for(const [i,n] of notes.entries()){
        const prev=notes[i-1];
        if(close(prev)&&close(n)&&n.index-prev.index<=4)motifs.add(key(prev,n));
    }
    for(const [i,n] of notes.entries()){
        const a=notes[i-1],b=notes[i+1];
        const matched=close(a)&&close(b)&&(motifs.has(key(a,n))||motifs.has(key(n,b)));
        // A glide runs through intermediate pitches with changing
        // partials. Keep it on the voice that actually began the slide.
        if(n.slide&&a?.end===n.index)n.answer=a.answer;
        else if(n.end-n.index<=3*usualLength&&(close(n)||matched&&distance(n.color,lead)>.35))n.answer=true;
    }
}

function phrases(notes){
    const groups=[];
    for(const n of notes){
        const last=groups.at(-1),prev=last?.at(-1);
        if(!prev||n.index-prev.end>1||n.answer!==prev.answer||prev.index===n.index)groups.push([n]);
        else last.push(n);
    }
    return groups;
}

// SheetSage can give only one instrument attack in a polyphonic passage.
// During simultaneous vocal and answer phrases, look for a *separate*
// stable chord tone in Other. Do not promote overtones, bass or bleed.
function counterTone(frame,chord,voices,level,shift){
    const {tones,rms}=frame;
    let best=Math.max(.004,.35*rms,.24*level),pitch;
    for(let m=55;m<=84;m++){
        if(tones[m]<=best||!chord.tones.includes((m+shift)%12))continue;
        if(voices.some(n=>[0,12,19,24].some(d=>Math.abs(m+shift-60-n.pitch-d)<=1)))continue;
        if(tones[m]<Math.max(tones[m-1],tones[m+1])*1.23||tones[m-12]>tones[m]*.5)continue;
        best=tones[m];
        pitch=m+shift-60;
    }
    return pitch;
}

export function splitVoices(source,frames,level,shift,octave,singing){
    const ticks=source.map(row=>({...row,lead:row.vocal&&{...row.vocal},reply:null,arp:null,backing:null}));
    for(const t of ticks)if((t.snareHat||t.hit?.withHat)&&t.drum===3){
        t.drum=3;
        t.hit={...(t.snareHat||t.hit),kind:"Snare+Hat"};
    }
    const notes=ticks.flatMap(t=>t.ins&&t.vocal?.pitch!==t.ins.pitch?[{...t.ins}]:[]);
    identify(notes,frames,shift);
    const sung=new Uint8Array(ticks.length);
    const backing=new Uint8Array(ticks.length);
    let confirmed=0;
    for(const [i,t] of source.entries()){
        if(t.backing)backing.fill(1,i,t.backing.end);
        if(!t.vocal)continue;
        sung.fill(1,i,t.vocal.end);
        if(singing?.[i].rms>frames[i].rms*1.25)confirmed++;
    }
    const extra=[];
    for(const group of phrases(notes)){
        const start=group[0].index,end=group.at(-1).end;
        // In a vocal recording a clear instrumental solo is still a
        // different voice when the singer pauses. Keep the reply sound
        // even when CH1 can carry it above a sounding CH4 chord.
        const separate=confirmed>=3&&group.filter(n=>frames[n.index].rms>
            1.5*singing[n.index].rms).length>group.length/2;
        const answer=group[0].answer||sung.subarray(start,end).includes(1)||
            separate&&!backing.subarray(start,end).includes(1);
        if(answer)for(let i=start;i<end;i++)ticks[i].answerSpace=true;
        for(const n of group){
            const row=ticks[n.index];
            n.voice=answer||separate?"answer":"instrument";
            n.channel=answer?3:0;
            row[answer?"reply":"lead"]=n;
        }
    }
    // Classic caps all Ins durations at the next Ins attack. Recover only
    // the portion still supported by the recording on the same voice.
    for(const n of notes){
        const key=n.channel===3?"reply":"lead";
        const pitch=n.pitch+60-shift;
        if(!n.voice||n.end>=n.predictedEnd||!ticks[n.end]?.ins)continue;
        while(n.end<n.predictedEnd&&n.end<ticks.length){
            const t=ticks[n.end],frame=frames[n.end];
            if(t[key]||t.section==="silence"||t.ins?.pitch===n.pitch||
                !(frame.tones[pitch]>Math.max(.15*n.level,.18*frame.rms,.11*level)))break;
            if(key==="reply")t.answerSpace=true;
            n.end++;
        }
    }
    // Retain concurrent Ins pitches which would otherwise be discarded
    // when quantizing to one event per row. Reject unisons and overtones.
    for(const [i,t] of ticks.entries()){
        if(!(t.ins?.candidates?.length>=2)||t.section==="silence")continue;
        const frame=frames[i];
        const candidates=[];
        for(const src of t.ins.candidates){
            const pitch=src.pitch+octave,m=pitch+60-shift;
            if([t.ins,t.vocal].some(n=>n&&[0,12,19,24].includes(pitch-n.pitch)))continue;
            const power=frame.tones[m];
            if(!(power>Math.max(.23*frame.rms,.22*level)))continue;
            let end=i+1;
            while(end<src.end&&end<ticks.length&&ticks[end].section!=="silence"&&
                frames[end].tones[m]>Math.max(.15*power,.13*frames[end].rms))end++;
            candidates.push({...src,pitch,index:i,end,level:power,delay:t.ins.delay,gain:.83,voice:"counter"});
        }
        if(candidates.length)extra.push(candidates.sort((a,b)=>b.level-a.level)[0]);
    }
    let main,answer;
    const residual=ticks.map((t,i)=>{
        if(t.lead)main=t.lead;
        if(t.reply)answer=t.reply;
        if(!t.chord||t.section==="silence"||!(main?.end>i&&answer?.end>i)||t.ins?.candidates?.length>1)return;
        return counterTone(frames[i],t.chord,[main,answer],level,shift);
    });
    for(let i=0;i<ticks.length;){
        const pitch=residual[i];
        if(pitch==null){i++;continue}
        let end=i+1;
        while(residual[end]===pitch)end++;
        if(end-i>=2)extra.push({index:i,pitch,end,gain:.68,level:frames[i].tones[pitch+60-shift],
            voice:"counter",time:ticks[i].time,delay:0});
        i=end;
    }
    extra.sort((a,b)=>a.index-b.index);
    for(let i=1;i<extra.length;i++)extra[i-1].end=Math.min(extra[i-1].end,extra[i].index);
    const leadSpace=new Uint8Array(ticks.length);
    for(const t of ticks)if(t.lead)leadSpace.fill(1,t.lead.index,t.lead.end);
    const overflow=[];
    for(const group of phrases(extra)){
        const span=ticks.slice(group[0].index,group.at(-1).end);
        if(span.some(t=>t.answerSpace)){
            if(leadSpace.subarray(group[0].index,group.at(-1).end).includes(1))overflow.push(...group);
            else for(const n of group)ticks[n.index].lead=n;
            continue;
        }
        for(const t of span)t.answerSpace=true;
        for(const n of group)ticks[n.index].reply=n;
    }
    return {dynamic:ticks,extra:overflow};
}

// Only borrow a whole phrase. Resolve sample tails once the actual kit
// is known, before the first YuE2 take. Bits 2 and 4 reserve CH2 and CH3.
export function borrowChannels(grid,sounds,periods){
    if(!grid.extra?.length||grid.routed)return;
    grid.routed=true;
    const {ticks}=grid;
    function length({id,n}){
        const s=sounds.samples[id-1];
        return s.loop?.enabled?Infinity:s.data.length*periods[n]/(3546895*2**((s.finetune||0)/96));
    }
    const fillLength=Math.max(...["Kick","Snare","Hat"].map(k=>length(sounds.drums[k])));
    let low,drumEnd=0,time=0;
    const cost=ticks.map((t,i)=>{
        if(t.low)low=t.low;
        const held=low&&ticks[low.index];
        const passing=held&&low.end-low.index<=2&&held.step%4!==0&&!held.change&&
            low.midi%12!==held.chord?.bass&&t.step%4!==0&&!t.change;
        const bass=low&&low.end>i?passing?2:Infinity:0;
        const beat=t.drum;
        const ringing=drumEnd>time;
        const drum=beat?beat===4&&t.hit?.kind==="Hat"?1:Infinity:0;
        if(beat){
            drumEnd=time+(t.drumDelay||0)*2.5/t.bpm+length(t.stroke||sounds.drums[t.hit.kind]);
        }
        time+=15/t.bpm;
        return {ringing,bass,drum};
    });
    for(const group of phrases(grid.extra)){
        const start=group[0].index,end=group.at(-1).end;
        const price=ch=>{
            // Only the sound in flight *before* the loan can collide.
            // A displaced hat inside the loan will have no sample tail.
            if(ch===2&&cost[start].ringing)return Infinity;
            if(ch===1&&ticks[start].low==null&&cost[start].bass)return Infinity;
            let total=0;
            for(let i=start;i<end;i++){
                if(ticks[i].reserved)return Infinity;
                total+=ch===1?cost[i].bass:cost[i].drum;
            }
            // An EDx on the next note would let a looping sample leak
            // into the following beat before the instrument changes.
            const next=ticks[end];
            if(ch===1&&next?.low?.delay||ch===2&&next?.drumDelay)return Infinity;
            return total;
        };
        const bass=price(1),drum=price(2);
        if(!Number.isFinite(Math.min(bass,drum)))continue;
        const ch=bass<=drum?1:2;
        if(ch===2){
            let gap=0;
            for(let i=start-1;i>=0&&!ticks[i].drum;i--){
                gap+=15/ticks[i].bpm;
                if(gap>=fillLength)break;
                ticks[i].noFill=true;
            }
        }
        for(let i=start;i<end;i++)ticks[i].reserved=1<<ch;
        for(const note of group)ticks[note.index].borrow=note;
    }
}
