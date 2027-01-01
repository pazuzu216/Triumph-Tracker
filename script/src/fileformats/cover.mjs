import {median} from "../audio/coverEvents.js";
import {stablePulse} from "./coverRhythm.mjs";
import {sequenceAnalysis} from "./coverSequence.mjs";
import {percussionDetail} from "./coverPercussion.mjs";
import {separateRiff} from "./coverRiff.mjs";
import {writeVoices,writeReleases} from "./coverSound.mjs";
import {clearBacking} from "./coverPhrasing.mjs";
import {refineNotes,sampleNote} from "./coverNotes.mjs";
import {periods} from "./composer.mjs";
import {harmony,profiles} from "./arranger.mjs";

const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const pc=n=>(n%12+12)%12;
const names=["C","C#","D","Eb","E","F","F#","G","Ab","A","Bb","B"];
const tempo=b=>clamp(Math.round(b),32,255);

export function coverInfo(events){
    const beats=events.filter(e=>e.eighth!=null&&e.stamp);
    const bars=beats.filter(e=>e.eighth===0);
    const rates=[];
    for(let i=0;i<beats.length-1;i++){
        const a=beats[i],b=beats[Math.min(i+4,beats.length-1)];
        const bpm=15*(b.step-a.step)/(b.time-a.time);
        if(bpm>=32&&bpm<=255)rates.push(bpm);
    }
    // A pickup can be a one-eighth measure. Display and export the
    // prevailing meter, while the pattern clock follows each actual bar.
    const durations=new Map();
    let current;
    for(const beat of beats){
        if(beat.meter)current=beat.meter;
        if(current){
            const id=current.join("/");
            durations.set(id,(durations.get(id)||0)+1);
        }
    }
    const primary=[...durations].sort((a,b)=>b[1]-a[1])[0]?.[0];
    const meter=primary?primary.split("/").map(Number):events.find(e=>e.meter)?.meter||[4,4];
    const notes=events.flatMap(e=>e.notes);
    const key=events.find(e=>e.key)?.key;
    return {key,bpm:Math.round(median(rates))||null,downbeat:bars[0]?.time??beats[0]?.time??0,
        meter,beats,bars,
        vocal:notes.filter(n=>n.vocal).length,ins:notes.filter(n=>!n.vocal).length};
}

// Fit a few neighbouring bars at a time. A slightly late beat shortens
// the next interval, so following either interval literally makes the
// player lurch twice. Keep a real step change when the new pace persists.
function barRates(bars){
    const spans=bars.slice(1).map((b,i)=>{
        const a=bars[i],steps=b.step-a.step,seconds=b.time-a.time;
        return steps>=4&&seconds>0?{steps,seconds,bpm:15*steps/seconds}:null;
    });
    function boundary(i){
        const a=spans[i-1],b=spans[i];
        if(!a||!b)return true;
        const diff=Math.abs(b.bpm-a.bpm);
        if(diff<.055*a.bpm)return false;
        const left=spans[i-2],right=spans[i+1];
        return (!left||Math.abs(left.bpm-a.bpm)<diff*.5)&&
            (!right||Math.abs(right.bpm-b.bpm)<diff*.5);
    }
    return spans.map((span,i)=>{
        if(!span)return null;
        let {steps,seconds}=span;
        for(const dir of [-1,1]){
            for(let j=i+dir;Math.abs(j-i)<=2;j+=dir){
                if(boundary(dir===1?j:j+1))break;
                steps+=spans[j].steps;
                seconds+=spans[j].seconds;
            }
        }
        return tempo(steps*15/seconds);
    });
}

// Fit bar lengths to Fxx on the Amiga clock. Keep the subbeat spacing
// inside bars. A manual BPM locks the playback rate, not the note count.
function clock(duration,info,options){
    if(options.bpm!=null&&(!Number.isInteger(options.bpm)||options.bpm<32||options.bpm>255))throw Error("BPM must be 32-255");
    const bpm=info.bpm||options.fallbackBpm||options.bpm;
    if(!bpm)throw Error("No beat detected. Set BPM");
    const downbeat=options.downbeat??info.downbeat;
    if(!(downbeat>=0&&downbeat<(options.duration??duration)))throw Error("Check downbeat in seconds");
    const changes=[{time:0,row:0,bpm}];
    const bounds=info.stable?[]:info.bars;
    const rates=barRates(bounds);
    for(const [i,rate] of rates.entries()){
        if(!rate)continue;
        const a=bounds[i];
        const prev=changes.at(-1);
        const next=Math.abs(rate-prev.bpm)<=1?prev.bpm:rate;
        if(a.time<prev.time||next===prev.bpm)continue;
        const row=Math.round(prev.row+(a.time-prev.time)*prev.bpm/15);
        // The player changes rate on a row boundary. Use its real time
        // here, so rounding at one change cannot accumulate across a song.
        const time=prev.time+(row-prev.row)*15/prev.bpm;
        if(row===prev.row)changes.pop();
        changes.push({time,row,bpm:next});
    }
    function rowAt(time){
        const point=changes.findLast(c=>c.time<=time)||changes[0];
        return Math.max(0,Math.round(point.row+(time-point.time)*point.bpm/15));
    }
    // Align the measuring frames themselves to the last Amiga tick.
    // A six-second overlap usually contains a fractional number of rows.
    // Simply rounding the cut after pitch analysis splits attacks across
    // two frames, especially on fast bass lines.
    const join=options.continuation;
    const cut=join?rowAt(join.time):0;
    if(join){
        const point=changes.findLast(c=>c.row<=cut);
        const offset=join.time-(point.time+(cut-point.row)*15/point.bpm);
        for(const c of changes)c.time+=offset;
    }
    const rows=Math.max(1,rowAt(duration));
    if(rows>6400)throw Error("Cover needs "+Math.ceil(rows/64)+" patterns (100 max). Select a shorter range");
    const ticks=Array.from({length:rows},(_,i)=>{
        const c=changes.findLast(c=>c.row<=i);
        return {time:c.time+(i-c.row)*15/c.bpm,bpm:options.bpm||c.bpm,sourceBpm:c.bpm};
    });
    const keepPhase=join&&(options.downbeat!=null||info.stable===join.stable&&info.stable&&info.meter.join("/")===join.meter);
    return {ticks,rowAt,first:rowAt(downbeat),cut,phase:keepPhase?join.step:null};
}

// Positive band-energy changes around the actual beat grid. Return no
// drum for a quiet row or a sustained note. A kick, backbeat and hat
// compete for one channel, never stack or displace the melody.
function accents(pcm,ticks){
    const frames=[],bands=[];
    let low=0,mid=0,prev=[0,0,0];
    for(let i=0;i<pcm.length;i+=240){
        let l=0,m=0,h=0;
        for(let j=i;j<Math.min(pcm.length,i+240);j++){
            low+=0.04*(pcm[j]-low);
            mid+=0.53*(pcm[j]-mid);
            l+=low*low;m+=(mid-low)**2;h+=(pcm[j]-mid)**2;
        }
        const energy=[l,m,h].map(x=>Math.sqrt(x/240));
        bands.push(energy);
        frames.push(energy.map((x,i)=>Math.max(0,x-prev[i])));
        prev=energy;
    }
    // Standard has no separated drum stem. Require a fast rise AND a
    // short release in the same band. A regular plucked melody or bass
    // alone must not become a kit just because it falls on the beat.
    function transient(i,k){
        const onset=bands[i][k];
        if(onset<[.012,.016,.006][k]||frames[i][k]<onset*.32)return false;
        const peak=Math.max(onset,bands[i+1]?.[k]||0,bands[i+2]?.[k]||0);
        // Allow a real snare or kick to ring before measuring its tail.
        const tail=i+(k===0?13:10);
        if(!bands[tail+2])return false;
        const after=(bands[tail][k]+bands[tail+1][k]+bands[tail+2][k])/3;
        const before=Math.max(bands[i-2]?.[k]||0,bands[i-3]?.[k]||0);
        if(peak<before*2.1||peak<after*1.65)return false;
        const [low,mid,high]=bands[i];
        return k===0?low>mid*.8:high>mid*.25&&high>low*.14;
    }
    const hits=ticks.map(({time,bpm})=>{
        const center=Math.round(time*100),range=Math.min(5,Math.floor(720/bpm));
        return [0,1,2].map(k=>{
            let peak=0,at=0;
            for(let i=Math.max(0,center-range);i<=center+range&&i<frames.length;i++)
                if(frames[i][k]>peak){peak=frames[i][k];at=i}
            return {peak,percussive:peak>0&&transient(at,k)};
        });
    });
    const scale=[0,1,2].map(k=>Math.max([.006,.007,.003][k],hits.map(x=>x[k].peak).sort((a,b)=>b-a)[Math.floor(hits.length*.12)]));
    return hits.map(hit=>({low:hit[0].peak/scale[0],drums:hit.map((h,k)=>h.percussive?h.peak/scale[k]:0)}));
}

function chordAt(label,shift){
    const c=harmony(label);
    if(!c)return null;
    const slash=harmony(label.split("/")[1]);
    c.bass=pc((slash||c).root+shift);
    c.root=pc(c.root+shift);
    c.symbol=names[c.root]+label.replace(/^[A-G][#b]?/,"").split("/")[0]+(slash?"/"+names[c.bass]:"");
    c.tones=[0,c.third,c.fifth,...(c.seventh?[c.seventh]:[])].map(n=>pc(c.root+n));
    return c;
}

export function coverGrid(events,pcm,options={}){
    const info=coverInfo(events);
    const {precise=true,faithful=false}=options;
    let observations=options.observations&&options.drums===false?
        {...options.observations,hits:[]}:options.observations;
    const sequence=options.sequence&&sequenceAnalysis(options.observations,info);
    const detail=(options.sequence||options.recordDrums)&&faithful&&!sequence&&observations&&
        percussionDetail(options.observations,info.bpm);
    const percussion=options.drums!==false&&detail?.hits;
    if(percussion)observations={...observations,hits:percussion};
    info.stable=sequence?.bpm||stablePulse(pcm,info,options.observations?.pulseHits||options.observations?.hits);
    if(info.stable)info.bpm=info.stable;
    const {ticks,rowAt,first,cut,phase}=clock(pcm.length/24000,info,options);
    const hits=observations?null:accents(pcm,ticks);
    const style=profiles[options.style]||profiles.Custom;
    const target=harmony(options.key),detected=harmony(info.key);
    const shift=options.shift??(target&&detected?pc(target.root-detected.root+6)-6:0);
    const remap=options.downbeat!=null;
    for(const e of events){
        const r=rowAt(e.time),row=ticks[r];
        if(!row)continue;
        if(e.section)row.section=e.section;
        if(e.chord)row.change=chordAt(e.chord,shift);
        if(e.meter)row.meter=e.meter;
        if(e.eighth!=null&&!remap)row.beat=e.eighth*2;
        for(const n of e.notes){
            const end=Math.max(r+1,rowAt(n.end));
            const voice=n.vocal?"vocal":"ins";
            const note={pitch:n.midi-60+shift,end,vocal:n.vocal,time:e.time};
            if(observations&&!n.vocal)(row.candidates??=[]).push(note);
            if(!row[voice]||row[voice].end<end)row[voice]={...note};
        }
    }
    let section="Cover",chord=null,meter=info.meter,anchor=first;
    let vocalUntil=0,replyUntil=0;
    for(const [i,row] of ticks.entries()){
        if(row.meter)meter=row.meter;
        // A stable pulse has one phase. Re-anchoring every beat to a
        // rounded detector timestamp can skip or duplicate a backing row.
        if(row.beat!=null&&(!info.stable||row.meter||i<first))anchor=i-row.beat;
        // Any pickup detected in the discarded context ends here.
        if(i===cut&&phase!=null)anchor=i-phase;
        const width=Math.max(1,Math.round(16*meter[0]/meter[1]));
        const beat=((i-anchor)%width+width)%width;
        row.step=beat;
        row.section=section=row.section||section;
        if(row.change!==undefined)chord=row.change;
        row.chord=chord;
        if(observations)continue;
        if(row.vocal){
            row.lead=row.vocal;
            vocalUntil=row.vocal.end;
        }
        if(row.ins){
            if(i>=vocalUntil)row.lead=row.ins;
            else if(row.ins.pitch!==row.vocal?.pitch){
                row.reply=row.ins;
                replyUntil=row.ins.end;
            }
        }
        if(section==="silence")continue;
        if(chord){
            const attack=row.change||beat===0||beat===8||hits[i].low>0.85&&beat%2===0;
            if(attack)row.bass=chord.bass;
            if(i>=replyUntil&&(row.change||i===replyUntil||beat%style.pulse===0))row.arp=chord;
        }
        if(options.drums!==false&&(info.beats.length||options.bpm)){
            const [low,mid,high]=hits[i].drums;
            const back=beat%8===4;
            if(back&&mid+high>.65)row.drum=3;
            else if(low>(beat%4===0?.38:.95)&&low>.55*high)row.drum=2;
            else if(high>(beat%2===0?.65:1.3))row.drum=4;
            else if(mid>1.3&&high>.4)row.drum=3;
            row.force=clamp(Math.round(Math.max(low,mid,high)*12),0,18);
        }
    }
    const analysis=observations&&refineNotes(ticks,observations,shift,precise,info.stable,rowAt,options.phrases,faithful);
    const riff=detail&&options.sequence&&!info.vocal&&
        separateRiff(ticks,analysis,observations,detail,shift,precise,rowAt,options.continuation?.riff);
    const grid={info,shift,precise,faithful,drumsOff:options.drums===false,observations,percussion,riff,
        timbre:analysis?.timbre,tempo:options.bpm||info.bpm||options.fallbackBpm};
    const original={...grid,ticks,parts:coverParts(ticks)};
    if(!analysis)return original;
    const {dynamic,extra}=analysis;
    return {...grid,sequence,classic:original,extra,ticks:dynamic,parts:coverParts(dynamic)};
}

// Each local score includes a little of the preceding recording. Join
// the clocks by source time. Keep fractional row error for the next join
// so independently rounded durations cannot drift over a long song.
function appendWindow(head,part,start){
    const rows=head.ticks.length;
    const seconds=head.sourceEnd-start;
    const cut=part.ticks.findIndex(t=>t.time>=seconds-1e-6);
    if(cut<0)return head;
    const offset=rows-cut;
    if(part.ticks.length+offset>6400)throw Error("Cover exceeds 100 patterns. Choose a shorter range");
    const voices=["vocal","ins","lead","reply","low","backing","borrow"];
    function rebase(n){
        const note={...n,end:n.end+offset};
        if(n.time!=null)note.time+=start;
        if(n.index!=null)note.index+=offset;
        if(n.predictedEnd!=null)note.predictedEnd+=offset;
        return note;
    }
    function join(previousGrid,song){
        const tail=song.ticks.slice(cut).map(t=>{
            const row={...t,time:t.time+start};
            for(const key of voices)if(t[key])row[key]=rebase(t[key]);
            return row;
        });
        // Resume a voice already in progress at the cut. A delayed or
        // sliding attack belonged to the old onset, never replay it here.
        const first=tail[0];
        for(const key of voices){
            if(first[key]||first.section==="silence")continue;
            let previous;
            for(let i=cut-1;i>=0;i--)if(song.ticks[i][key]){previous=song.ticks[i];break}
            if(!(previous?.[key].end>cut))continue;
            if(key==="borrow"&&!first.reserved||key==="low"&&(first.reserved&2)||
                key==="backing"&&(first.reply||first.answerSpace))continue;
            // A sampled chord stab has already ended. Do not restart
            // the looped TR0 backing when the overlap still hears its tail.
            if(key==="backing"&&!previous.backing.attack){
                const last=previousGrid.ticks.findLast(t=>t.stab||t.backing);
                if(last?.stab||last?.coverKit?.riff&&last.backing.end<rows)continue;
            }
            first[key]={...rebase(previous[key]),index:rows,time:first.time,delay:0,slide:false,continued:true};
            if(key==="low")first.bass=previous.bass;
            if(key==="backing")first.arp=previous.arp;
        }
        let meter=song.info.meter;
        for(let i=0;i<=cut;i++)if(song.ticks[i].meter)meter=song.ticks[i].meter;
        first.meter=meter;
        if(first.chord&&!first.change&&first.chord.symbol!==previousGrid.ticks.at(-1).chord?.symbol)first.change=first.chord;
        const ticks=previousGrid.ticks.concat(tail);
        const boundaries=new Set(previousGrid.boundaries);
        boundaries.add(rows);
        const registers=previousGrid.registers||[{time:0,timbre:previousGrid.timbre}];
        return {...previousGrid,ticks,boundaries,parts:coverParts(ticks),
            registers:[...registers,{time:first.time,timbre:song.timbre}]};
    }
    const result=join(head,part);
    if(part.classic)result.classic=join(head.classic,part.classic);
    const last=part.ticks.at(-1);
    result.sourceEnd=start+last.time+15/last.sourceBpm;
    return result;
}

export function joinCover(windows){
    const first=windows[0].grid;
    if(windows.length===1)return first;
    const last=first.ticks.at(-1);
    let score={...first,sourceEnd:last.time+15/last.sourceBpm};
    for(const {grid,start} of windows.slice(1))score=appendWindow(score,grid,start);
    return score;
}

function coverParts(ticks){
    const parts=[];
    for(let i=0;i<ticks.length;i+=64){
        const rows=ticks.slice(i,i+64),lead=new Map(),chords=new Map(),bass=new Map(),harmony=[];
        for(const [r,row] of rows.entries()){
            if(row.lead){
                lead.set(r,row.lead.pitch);
                if(row.lead.end-i<64)lead.set(row.lead.end-i,null);
            }
            if(row.bass!=null)bass.set(r,row.bass-12);
            if(row.chord&&(r===0||row.change))chords.set(r,row.chord);
            harmony.push(row.chord?.tones||[]);
        }
        parts.push({rows,lead,melody:lead,bass,chords,harmony,grid:4,bpm:rows[0].bpm,section:rows[0].section});
    }
    return parts;
}

function register(ticks,key){
    const notes=ticks.flatMap(t=>t[key]?[t[key].pitch]:[]);
    const candidates=[-36,-24,-12,0,12,24,36,48];
    function cost(shift){
        return notes.reduce((v,n)=>v+Math.abs(n+shift-18)+(n+shift<0||n+shift>35?100:0),0);
    }
    const shift=candidates.sort((a,b)=>cost(a)-cost(b))[0];
    return n=>n+shift>=0&&n+shift<36?n+shift:12+pc(n);
}

export function coverPatterns(grid,melodyOnly=false,sounds,reference,clock){
    const {ticks,parts}=grid;
    const pitch=sounds?n=>sampleNote(n+60,sounds.tuning[0]):register(ticks,"lead");
    const answer=sounds?n=>sampleNote(n+60,sounds.tuning[5]):register(ticks,"reply");
    const patterns=parts.map(()=>Array.from({length:64},()=>Array.from({length:4},()=>({period:0,instrument:0,effect:0,param:0}))));
    if(grid.observations)writeVoices(patterns,grid,melodyOnly,sounds);
    let leadEnd,replyEnd,arp,bass;
    if(!grid.observations)for(const [i,tick] of ticks.entries()){
        const row=patterns[i>>6][i%64];
        function sound(ch,instrument,n,effect=0,param=0){
            row[ch]={instrument,period:periods[n],effect,param};
        }
        function fx(ch,effect,param){Object.assign(row[ch],{effect,param})}
        if(tick.lead){
            sound(0,1,pitch(tick.lead.pitch));
            leadEnd=tick.lead.end;
        }else if(i===leadEnd)fx(0,12,0);
        if(tick.reply){
            sound(3,6,answer(tick.reply.pitch));
            replyEnd=tick.reply.end;arp=null;
        }else if(i===replyEnd)fx(3,12,0);
        if(!melodyOnly){
            if(tick.bass!=null){
                sound(1,2,tick.bass);bass=true;
            }else if(bass&&(!tick.chord||tick.section==="silence")){fx(1,12,0);bass=false}
            if(tick.drum){
                sound(2,tick.drum+1,12,12,(tick.drum===4?10:27)+tick.force);
            }
            if(!tick.reply){
                if(tick.arp){
                    const change=arp?.symbol!==tick.arp.symbol;
                    arp=tick.arp;
                    if(!grid.faithful)sound(3,6,12+arp.root,0,arp.fx);
                    else if(change){
                        const id=arp.fifth===7&&sounds?.chords?.[arp.third]||6;
                        sound(3,id,answer(arp.root));
                    }
                }else if(arp){
                    if(!tick.chord||tick.section==="silence"){fx(3,12,0);arp=null}
                    else if(!grid.faithful)fx(3,0,arp.fx);
                }
            }
        }
    }
    if(!melodyOnly&&sounds?.samples)clearBacking(patterns.flat(),sounds.samples,sounds.chords);
    function finish(){
        if(grid.classic&&sounds?.recorded?.releases)writeReleases(patterns,grid,sounds.samples);
        return patterns;
    }
    // Preserve the exact clock and channel allocation of the reference.
    // At mandatory command slots keep the reference note on a collision.
    if(reference){
        for(const [p,pattern] of reference.entries())for(const [r,row] of pattern.entries()){
            for(const [ch,cell] of row.entries()){
                if(cell.effect!==15&&cell.effect!==13)continue;
                const next=patterns[p][r][ch];
                if(next.effect||next.param)patterns[p][r][ch]={...cell};
                else Object.assign(next,{effect:cell.effect,param:cell.param});
            }
        }
        return finish();
    }
    // Global commands may share a note, but must not erase its effect.
    // Delay an exceptional fully occupied tempo row by one row if needed.
    let active;
    for(const [i,tick] of ticks.entries()){
        const row=patterns[i>>6][i%64];
        const free=order=>order.find(ch=>!row[ch].effect&&!row[ch].param);
        function global(effect,param,order,required){
            let ch=free(order);
            if(ch==null&&required){
                // At the endpoints D00 and the initial BPM are mandatory.
                // Prefer the backing arpeggio or a nonzero volume to a cut.
                ch=[3,1,0,2].find(c=>!row[c].effect||row[c].effect===12&&row[c].param) ??
                    [3,1,2,0].find(c=>![13,15].includes(row[c].effect));
            }
            if(ch==null)return false;
            Object.assign(row[ch],{effect,param});
            return true;
        }
        const final=i===ticks.length-1&&i%64!==63;
        if(final)global(13,0,[2,1,3,0],true);
        if(clock){
            // Match the actual placement of tempo changes, even when a
            // crowded row deferred a command in the other layout.
            for(const c of clock[i>>6][i%64])if(c.effect===15)
                global(15,c.param,c.param===6?[1,2,3,0]:[2,1,3,0],c.param!==6||!!tick.sequence);
            continue;
        }
        if(active!==tick.bpm&&global(15,tick.bpm,[2,1,3,0],!i||!!tick.sequence))active=tick.bpm;
        if(!i)global(15,6,[1,2,3,0],!!tick.sequence);
    }
    return finish();
}
