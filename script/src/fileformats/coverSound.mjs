import {classify} from "./kits.mjs";
import {combine,sampleAt} from "./composerSound.mjs";
import {sampleMidi,sampleNote,recordedPhrases} from "./coverNotes.mjs";
import {periods} from "./composer.mjs";
import {borrowChannels} from "./coverChannels.mjs";
import {extractTone,leadTones,leadRelease} from "./coverSample.mjs";
import {sampleSequence} from "./coverSequence.mjs";
import {ensembleAccents} from "./coverRhythm.mjs";
import {percussionKit} from "./coverPercussion.mjs";
import {riffKit} from "./coverRiff.mjs";
import {median} from "../audio/coverEvents.js";

const rate=22050;
const nonLoop=()=>({enabled:false,start:0,length:2});
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const volume=x=>clamp(Math.round(x),1,64);

// Some otherwise well tuned TR0 loops restart a bright attack on each
// wrap. Compare several cycles either side of the seam, not just the
// sample values at the splice (a zero crossing can hide the jump).
function loopJump({data,loop}){
    if(!loop?.enabled||loop.length<512)return 0;
    const size=256;
    function edge(start){
        let power=0,slope=0;
        for(let j=start;j<start+size;j++){
            power+=data[j]**2;
            if(j>start)slope+=(data[j]-data[j-1])**2;
        }
        return {level:Math.sqrt(power),brightness:Math.sqrt(slope/(power||1))};
    }
    const a=edge(loop.start),b=edge(loop.start+loop.length-size);
    const change=(x,y)=>Math.abs(x-y)/(x+y||1);
    let low=Math.min(a.level,b.level),high=Math.max(a.level,b.level);
    for(let j=loop.start+size;j+size<loop.start+loop.length;j+=size){
        const {level}=edge(j);
        low=Math.min(low,level);high=Math.max(high,level);
    }
    return Math.max(0,change(a.level,b.level)+change(a.brightness,b.brightness)-.15)+
        Math.max(0,change(low,high)-.38);
}

// Kit 0 follows the source. Explicit alternative kits keep the user's
// choice. Reject timbres which would force most notes out of range.
export function matchTimbre(grid,bank,chosen){
    const groups=classify(bank);
    for(const role of [0,1,5]){
        const notes=grid.ticks.flatMap(t=>role===1?t.low?[t.low.midi]:[]:
            role===0?t.lead?[t.lead.pitch+60]:[]:t.reply?[60+t.reply.pitch]:t.arp?[60+t.arp.root]:[]);
        if(role===5){
            for(const n of grid.extra||[])notes.push(n.pitch+60);
            for(const t of grid.ticks)if(t.lead?.voice==="answer")notes.push(t.lead.pitch+60);
        }
        // An intro may have no bass at all. Keep a usable bass register
        // for later parts without letting those parts change the first kit.
        if(role===1&&!notes.length)notes.push(28,55);
        if(!notes.length)continue;
        const target=role===0?clamp(grid.timbre.high*.65,.18,.86):role===1?.15:.32;
        function fit(c){
            const sample=c.item.capture(c.src),center=sampleMidi(sample);
            const misses=notes.filter(m=>m<center-12||m>center+23).length;
            const attack=role===0?Math.min(1,c.src.start/8287/Math.max(.06,grid.timbre.length)):0;
            // A few frozen cycles may match the attack spectrum but
            // sound like an oscillator on a long acoustic note.
            const short=role===0&&grid.timbre.length>.22?Math.max(0,1-sample.loop.length/512):0;
            return 3*misses/notes.length+Math.abs(target-c.bright)+.11*attack+.15*short+
                loopJump(sample)-(c.name===chosen[role].name?.18:0);
        }
        const options=groups[role].filter(c=>!chosen.some((other,i)=>i!==role&&other.name===c.name))
            .map(c=>({c,score:fit(c)})).sort((a,b)=>a.score-b.score);
        if(options.length)chosen[role]=options[0].c;
    }
}

function rms(data,a,b){
    let sum=0;
    for(let i=a;i<b;i++)sum+=data[i]**2;
    return Math.sqrt(sum/Math.max(1,b-a));
}

// Only short isolated transients from the separated drum stem are eligible.
// Reject bleed before the hit, sustained tails, close flams and weak peaks.
export function extractDrum(observations,kind,from=0){
    const {hits,stems,reliableHigh}=observations;
    if(!reliableHigh&&kind!=="Kick")return;
    const data=stems.drums;
    let best;
    for(const [index,hit] of hits.entries()){
        if(hit.time<from||hit.kind!==kind||hit.score<.27)continue;
        const limit={Kick:.25,Snare:.26,Hat:.12,Tom:.29,Cymbal:.36}[kind];
        const end=Math.min(data.length,Math.floor(rate*Math.min(hit.time+limit,(hits[index+1]?.time??Infinity)-.012)));
        const start=Math.max(0,Math.round(rate*(hit.time-.005)));
        if(end-start<rate*(kind==="Hat"?.05:.105))continue;
        const attack=rms(data,start,start+900);
        const before=rms(data,Math.max(0,start-770),start);
        const tail=rms(data,end-400,end);
        if(attack<.004||before>attack*.15||tail>attack*.38)continue;
        let peak=0,offset=start;
        for(let i=start;i<end;i++)peak=Math.max(peak,Math.abs(data[i]));
        while(offset<end&&Math.abs(data[offset])<.04*peak)offset++;
        if(offset-start>rate*.035||peak<.02||peak>attack*12)continue;
        const score=attack/(.003+before+tail);
        if(!best||score>best.score)best={score,start:Math.max(start,offset-18),end};
    }
    if(!best)return;
    // Play at ProTracker C-3 for more headroom in the treble. Low-pass
    // before resampling, remove DC and taper both ends before 8-bit PCM.
    const step=rate*214/3546895;
    const length=Math.floor((best.end-best.start-2)/step)&~1;
    const samples=[];
    let dc=0,peak=0;
    for(let i=0;i<length;i++){
        const x=best.start+i*step,j=Math.floor(x),a=x-j;
        const y=.25*((data[j-1]||0)*(1-a)+data[j]*(2-a)+data[j+1]*(1+a)+data[j+2]*a);
        dc+=.006*(y-dc);
        const v=(y-dc)*Math.min(1,i/8,(length-1-i)/Math.min(length*.25,490));
        samples.push(v);peak=Math.max(peak,Math.abs(v));
    }
    if(!peak)return;
    const pcm=samples.map(v=>Math.round(v*122/peak)/128);
    const target=kind==="Hat"||kind==="Cymbal"?.105:.255;
    return {name:"REC "+kind,data:pcm,volume:volume(64*target/rms(pcm,0,Math.min(1500,length))),
        loop:nonLoop(),finetune:0};
}

// A held chord needs one Paula channel. Mix the selected instrument at
// three pitches, find a correlated seam in the sustain and crossfade into
// it before quantizing. Both loop offsets must be even in a MOD.
function chordLoop(sample,third){
    if(!sample.loop?.enabled||sample.loop.length<=2)return;
    const start=Math.max(2048,sample.loop.start+769)&~1;
    if(start+8192>65534)return;
    const data=new Float32Array(start+8192),a=2**(third/12),b=2**(7/12);
    for(let i=0;i<data.length;i++)
        data[i]=sampleAt(sample,i)+(third===7?0:.79*sampleAt(sample,i*a))+.72*sampleAt(sample,i*b);
    const overlap=512;
    let length,best=-Infinity;
    for(let n=5120;n<=8192;n+=2){
        let sum=0,power=0;
        for(let j=start-overlap;j<start;j+=2){
            const x=data[j],y=data[j+n];
            sum+=2*x*y;
            power+=x*x+y*y;
        }
        const score=sum/(power||1);
        if(score>best){best=score;length=n}
    }
    for(let j=start-overlap;j<start;j++){
        const mix=.5+.5*Math.cos(Math.PI*(start-j)/overlap);
        data[j+length]+=(data[j]-data[j+length])*mix;
    }
    const body=data.subarray(0,start+length);
    let peak=0;
    for(const v of body)peak=Math.max(peak,Math.abs(v));
    if(!peak||rms(body,start,body.length)<peak*.025)return;
    const pcm=Array.from(body,v=>Math.round(v*122/peak)/128);
    return {name:third===7?"TT Fifth":third===3?"TT Minor":"TT Major",data:pcm,loop:{enabled:true,start,length},
        finetune:sample.finetune||0,volume:volume(64*.108/rms(pcm,start,pcm.length))};
}

export function heldChords(ticks,samples,chords){
    for(const third of [3,4]){
        if(chords[third]||samples.length>=31)continue;
        if(!ticks.some(t=>t.arp?.fifth===7&&t.arp.third===third&&(!t.backing||t.backing.triad)))continue;
        const sample=chordLoop(samples[5],third);
        if(sample)chords[third]=samples.push(sample);
    }
}

export function coverSounds(grid,bank,samples,useOriginal,opening,useTones=false,keepLead=true){
    // Append extra drum/chord sounds needed later without renumbering
    // or replacing a sample already used in the opening.
    const tuning=opening?.tuning||samples.map((s,i)=>i<2||i===5?sampleMidi(s):null);
    const drums=opening?{...opening.drums}:{Kick:{id:3,n:12},Snare:{id:4,n:12},Hat:{id:5,n:12}};
    const chords=opening?.chords||{};
    function add(sample){
        if(!sample||samples.length>=31)return;
        samples.push({loop:nonLoop(),finetune:0,...sample});
        return samples.length;
    }
    // New samples only apply from the window where they were found.
    // Earlier excerpts retain their sound even if e.g. the first clean
    // bass note is several minutes into the recording.
    const recorded={...opening?.recorded};
    let sequence=opening?.sequence;
    if(keepLead&&useTones&&grid.sequence)
        sequence=sampleSequence(grid,sequence,31-samples.length,add)||sequence;
    if(useTones&&!(grid.sequence&&sequence)){
        const detail=keepLead&&!!grid.classic;
        const tones=recorded.leadSample||samples.length>=31?[]:leadTones(grid,tuning[0],detail);
        if(tones.length){
            recorded.leadSample=add(tones[0].sample);
            recorded.leadMidi=tones[0].midi;
            if(tones[0].ensemble)recorded.ensemble=true;
        }
        if(!recorded.bassSample&&samples.length<31)
            recorded.bassSample=add(extractTone(grid,1,tuning[1],recorded.ensemble));
        if(tones.length>1){
            recorded.registers=tones.flatMap(({midi,sample},i)=>{
                const id=i?add(sample):recorded.leadSample;
                return id?[{id,midi}]:[];
            });
        }
        if(detail&&recorded.leadSample){
            recordedPhrases(grid,tuning[0]);
            if(tones.length)recorded.upperCandidate=tones.find(t=>t.upper)?.upper;
            if(recorded.upperCandidate){
                const levels=grid.ticks.flatMap(({lead})=>lead?.prominence&&lead.time>=(grid.captureFrom||0)?[lead.prominence]:[]);
                if(levels.length){
                    // EDx already occupies the volume effect slot. Set the
                    // instrument level once, from the first verified passage.
                    // A quiet high line should not mask the rest of the mix.
                    const gain=clamp(Math.sqrt(median(levels)),.45,1);
                    const sample=recorded.upperCandidate;
                    recorded.upper=add({...sample,volume:volume(sample.volume*gain)});
                    delete recorded.upperCandidate;
                }
            }
        }
    }
    const rows=[grid.ticks,grid.classic?.ticks||[]];
    let percussion=opening?.percussion;
    if(grid.percussion&&useOriginal)percussion=percussionKit(grid,percussion,31-samples.length,add);
    let riff=opening?.riff;
    if(grid.riff&&useTones)riff=riffKit(grid,riff,31-samples.length,add);
    const kinds=new Set(rows.flatMap(ticks=>ticks.flatMap(t=>t.hit&&!t.stroke&&t.time>=(grid.captureFrom||0)?[t.hit.kind]:[])));
    for(const name of ["Kick","Snare"])if(kinds.has(name+"+Hat")){kinds.add(name);kinds.add("Hat")}
    for(const kind of kinds){
        if(kind.endsWith("+Hat")||drums[kind]?.recorded)continue;
        const recording=useOriginal&&samples.length<31&&extractDrum(grid.observations,kind,grid.captureFrom);
        if(recording){
            drums[kind]={id:add(recording),n:24,recorded:true};
            if(kind==="Hat"||kind==="Kick")delete drums["Kick+Hat"];
            if(kind==="Hat"||kind==="Snare")delete drums["Snare+Hat"];
        }else if(!drums[kind]){
            const type=kind==="Tom"?4:3;
            const match=kind==="Tom"?/tom/i:/cymbal|crash/i;
            for(const item of bank.sounds){
                if(item.type!==type)continue;
                const source=item.sources.find(s=>match.test(s.name)&&s.size<=32768&&s.length<=2&&s.volume>25);
                if(source&&samples.length<31){drums[kind]={id:add(item.capture(source)),n:12};break}
            }
            drums[kind]??=kind==="Tom"?drums.Kick:drums.Hat;
        }
    }
    for(const name of ["Kick","Snare"])if(kinds.has(name+"+Hat")&&!drums[name+"+Hat"]){
        const voices=[drums[name],drums.Hat].map(({id,n},i)=>{
            const sample=samples[id-1];
            return [sample,214/periods[n]*2**((sample.finetune||0)/96),sample.volume*(i?.64:1)];
        });
        const length=Math.min(16384,Math.ceil(Math.max(...voices.map(([s,k])=>s.data.length/k))))&~1;
        const sound=combine(voices,length,.28);
        const id=sound&&add({name:"TT "+name+"+Hat",...sound});
        drums[name+"+Hat"]=id?{id,n:24}:drums[name];
    }
    if(grid.faithful){
        for(const ticks of rows)heldChords(ticks,samples,chords);
        if(recorded.ensemble&&!chords[7]&&samples.length<31&&
            rows.some(ticks=>ticks.some(t=>t.backing?.lower!=null&&!t.backing.triad)))
            chords[7]=add(chordLoop(samples[5],7));
    }
    else for(const ticks of rows)for(const t of ticks)if(t.backing?.triad&&!chords[t.arp.third]){
        const sample=samples[5],x=t.arp.third;
        const voices=[0,x,7].map((n,i)=>[sample,2**((n+(sample.finetune||0)/8)/12),[1,.79,.72][i]]);
        const sound=combine(voices,Math.min(22000,Math.round(8287*30/t.bpm)*2),.12);
        if(sound)chords[x]=add({name:x===3?"TT Minor":"TT Major",...sound});
    }
    if(keepLead&&useTones&&grid.classic&&recorded.leadSample){
        // Allocate releases last, only for registers with audible overlap.
        const releases={...recorded.releases};
        for(const t of grid.ticks){
            if(!t.lead?.ring||t.lead.time<(grid.captureFrom||0)||samples.length>=31)continue;
            const {id,midi}=registerFor(recorded,60+t.lead.pitch);
            releases[id]??=add(leadRelease(samples[id-1],midi,tuning[0]));
        }
        if(Object.keys(releases).length)recorded.releases=releases;
    }
    if(recorded.ensemble&&grid.faithful&&!grid.drumsOff&&useOriginal&&drums.Kick.recorded)
        ensembleAccents(grid,rows);
    // A doubled horn can be labelled Vocal by the transcriber. A silent
    // vocal stem gives no reason to switch to the generic lead mid-song.
    const {levels}=grid.observations;
    const instrumental=recorded.ensemble&&levels.vocals.rms<levels.other.rms*.06;
    const kit={drums,...recorded,instrumental,riff:!!(riff&&grid.riff)};
    for(const ticks of rows)for(const t of ticks)t.coverKit=kit;
    const sounds={samples,tuning,drums,chords,recorded,sequence,percussion,riff};
    borrowChannels(grid,sounds,periods);
    // EDx occupies the volume column. Give a delayed quiet entrance its
    // own sample volume, reusing the same PCM and tuning for the song.
    // A full bank keeps the original instrument and the precise timing.
    const soft={...recorded.soft};
    const delayed=n=>n?.soft&&n.delay;
    for(const ticks of rows){
        if(!ticks.some(t=>delayed(t.lead)||delayed(t.reply)))continue;
        const placed=phraseNotes({ticks},tuning);
        for(const {lead,reply} of ticks)for(const note of [lead,reply]){
            if(!delayed(note)||samples.length>=31)continue;
            const id=note===reply?6:leadInstrument(kit,lead,placed.get(lead),tuning);
            if(soft[id])continue;
            const sample=samples[id-1];
            soft[id]=add({...sample,name:"TT Soft "+id,volume:volume(sample.volume*note.gain)});
        }
    }
    if(Object.keys(soft).length)kit.soft=recorded.soft=soft;
    return sounds;
}

function registerFor(kit,midi){
    const distance=z=>Math.abs(midi-z.midi);
    return kit.registers?.reduce((a,b)=>distance(b)<distance(a)?b:a)||{id:kit.leadSample,midi:kit.leadMidi};
}

function leadInstrument(kit,lead,placement,tuning){
    if(lead?.voice==="answer")return 6;
    if(placement?.upper)return kit.upper;
    if(lead?.vocal&&!kit?.instrumental)return 1;
    // Choose by sounding register after fitting the phrase to the MOD.
    if(lead&&kit?.registers)return registerFor(kit,tuning[0]+placement.n-12).id;
    return kit?.leadSample||1;
}

// Run after global commands. A release never moves the clock, steals a
// drum tail, displaces a reply or crosses an analysis splice. CH1 keeps
// every original attack. All releases die away in the sample itself.
export function writeReleases(patterns,grid,samples){
    const rows=patterns.flat(),{ticks,boundaries}=grid;
    const length=cell=>{
        const s=samples[cell.instrument-1];
        if(!s||s.loop?.enabled)return Infinity;
        return s.data.length*cell.period/(3546895*2**((s.finetune||0)/96));
    };
    const delay=c=>c.effect===14&&c.param>>4===13?c.param&15:0;
    let busy=0,previous;
    for(const [i,t] of ticks.entries()){
        const [lead,,slot]=rows[i],step=2.5/t.bpm;
        const last=previous;
        if(t.lead)previous=t.lead;
        if(slot.period)busy=length(slot)+delay(slot)*step;
        else if(slot.effect===12&&!slot.param)busy=0;
        const free=busy<=0;
        busy=Math.max(0,busy-6*step);
        if(!free||!last?.ring||last.end!==i||!lead.instrument||!lead.period||
            slot.effect||slot.param||t.reserved&4||boundaries?.has(i))continue;
        const old=rows[last.index][0];
        const id=t.coverKit?.releases?.[old.instrument];
        if(!id||!old.period)continue;
        const tail={instrument:id,period:old.period,effect:0,param:0};
        const d=delay(lead);
        if(d)Object.assign(tail,{effect:14,param:0xd0+d});
        else Object.assign(tail,{effect:12,param:volume(samples[id-1].volume*last.ring*(last.gain||1))});
        let left=length(tail)+(d-6)*step;
        for(let j=i+1;left>0;j++){
            if(!ticks[j]||ticks[j].section==="silence"||boundaries?.has(j)||ticks[j].reserved&4||
                rows[j][2].period||rows[j][2].effect===12)break;
            left-=15/ticks[j].bpm;
        }
        if(left<=0)rows[i][2]=tail;
    }
}

// Fit an entire connected figure into the sample's three octaves. Folding
// individual notes at B-3 can turn an ascending phrase into a falling one.
// Bound the lookahead at analysis joins so a longer export cannot retune
// the portion the user has already auditioned.
function phraseNotes(grid,tuning){
    const placed=new Map();
    for(const lane of ["lead","reply"]){
        let group=[],low=-Infinity,high=Infinity,previous;
        function finish(){
            if(!group.length)return;
            const shift=12*clamp(0,low,high);
            // Keep the same timbre and level on both sides of B-3.
            // The upper sample sounds one octave above its MOD note.
            const top=group.filter(({n})=>n+shift>=24);
            const confirmed=top.filter(({note})=>note.upperVote>0).length;
            let unfold=false;
            if(shift<0&&group.every(({note})=>note.voice==="instrument"&&grid.ticks[note.index].coverKit?.upper)){
                const vote=group.reduce((v,{note})=>v+(note.upperVote||0),0);
                unfold=confirmed>0&&vote>0;
                if(!unfold&&group.every(({note})=>grid.ticks[note.index].coverKit.ensemble)){
                    // A doubled line can have a louder lower part. A few
                    // ambiguous high notes late in the next window must
                    // not move an already established theme down at the join.
                    const first=group[0].note;
                    const joined=previous?.concert&&grid.boundaries?.has(first.index)&&
                        previous.end>=first.index-1&&Math.abs(first.pitch-previous.pitch)<=12;
                    const clear=group.filter(({note})=>note.upperVote>0);
                    const moving=clear.length>=3&&new Set(clear.map(({note})=>note.pitch)).size>=2;
                    const doubled=confirmed>=3&&confirmed*2>=top.filter(({note})=>note.upperVote<0).length;
                    // Even a note beyond both registers needs only one
                    // octave of displacement if the lower line is audible.
                    const beyondBoth=shift < -12&&(vote<0||group.every(({note})=>note.soft));
                    unfold=doubled||beyondBoth||(moving&&(joined||vote>=0));
                }
            }
            for(const {note,n} of group){
                const upper=unfold&&n+shift>=12;
                placed.set(note,{upper,n:n+shift+(unfold&&!upper?12:0)});
            }
            const last=group.at(-1).note;
            previous={concert:shift+(unfold?12:0)===0,end:last.end,pitch:last.pitch};
            group=[];
            low=-Infinity;high=Infinity;
        }
        for(const [i,t] of grid.ticks.entries()){
            if(grid.boundaries?.has(i))finish();
            const note=t[lane];
            if(!note)continue;
            const last=group.at(-1)?.note;
            const base=tuning[lane==="reply"||note.voice==="answer"?5:0];
            const n=Math.round(60+note.pitch-base+12);
            const min=Math.ceil(-n/12),max=Math.floor((35-n)/12);
            if(last&&(note.voice!==last.voice||note.vocal!==last.vocal||i-last.end>4||
                Math.abs(note.pitch-last.pitch)>12||min>high||max<low))finish();
            low=Math.max(low,min);
            high=Math.min(high,max);
            group.push({note,n});
        }
        finish();
    }
    return placed;
}

export function writeVoices(patterns,grid,melodyOnly,sounds){
    const {samples,tuning,drums,chords}=sounds;
    const placed=phraseNotes(grid,tuning);
    const upper=voice=>placed.get(voice)?.upper;
    const pitch=(voice,id)=>placed.get(voice)?.n??sampleNote(60+voice.pitch,tuning[id-1]);
    let lead,reply,low,arp;
    const borrowed=[];
    const levels=[0,0,0,0];
    // Fade a sustained instrument into a real rest. At speed 6 A0x has
    // five volume steps. Use only free effect slots, even across patterns.
    function release(ch,last,end){
        if(grid.boundaries?.has(end))return;
        const length=end-last.index;
        if(!(length>=2)||ch===3&&!last.fade)return;
        const rows=Math.min(length-1,last.fade||1);
        const drop=last.fade ? .9 : length>=4 ? .55 : .32;
        const steps=Math.min(Math.floor((levels[ch]-1)/5),Math.round(levels[ch]*drop/5));
        // Round the whole fade once. Rounding each row can otherwise
        // reach volume zero a row before the recorded note actually ends.
        for(let k=0;k<rows;k++){
            const j=end-rows+k,cell=patterns[j>>6][j%64][ch];
            const amount=Math.round(steps*(k+1)/rows)-Math.round(steps*k/rows);
            if(amount>0&&!cell.period&&!cell.effect&&!cell.param)Object.assign(cell,{effect:10,param:amount});
        }
    }
    for(const [i,tick] of grid.ticks.entries()){
        const row=patterns[i>>6][i%64];
        function fx(ch,effect,param){Object.assign(row[ch],{effect,param})}
        function sound(ch,id,n,delay,gain=1){
            row[ch]={instrument:id,period:periods[n],effect:0,param:0};
            if(delay)fx(ch,14,0xd0+delay);
            else if(Math.abs(gain-1)>.08)fx(ch,12,volume(samples[id-1].volume*gain));
            levels[ch]=row[ch].effect===12?row[ch].param:samples[id-1].volume;
        }
        if(tick.sequence){
            if(!tick.sequence.length)continue;
            // ProTracker has hard-wired stereo. Ride one left and one
            // right channel with Cxx instead of a player-specific pan FX.
            for(const ch of [0,1,2,3]){
                const {id,n,levels}=tick.sequence[ch>>1];
                sound(ch,id,n);
                fx(ch,12,levels[ch===0||ch===3?0:1]);
            }
            lead=low=arp=reply=null;
            borrowed.length=0;
            continue;
        }
        function phrase(ch,id,voice,last){
            if(voice){
                if(voice.continued&&last?.end===i&&last.pitch===voice.pitch&&
                    last.vocal===voice.vocal&&last.voice===voice.voice){
                    placed.set(voice,placed.get(last));
                    return voice;
                }
                const n=pitch(voice,id);
                const heldLevel=levels[ch];
                if(voice.soft&&voice.delay)id=tick.coverKit?.soft?.[id]||id;
                sound(ch,id,n,voice.delay,voice.gain);
                if(last?.end>=i&&last.vocal===voice.vocal&&last.voice===voice.voice&&voice.slide&&!voice.delay&&upper(last)===upper(voice)){
                    const diff=Math.abs(periods[n]-periods[pitch(last,id)]);
                    if(diff&&diff<100){
                        row[ch].instrument=0;
                        levels[ch]=heldLevel;
                        fx(ch,3,Math.ceil(diff/5));
                    }
                }
                return voice;
            }
            if(last?.end<=i){release(ch,last,i);fx(ch,12,0);return}
            if(last?.vibrato&&i>=last.index+2){
                // Speed 6 advances the 64-step LFO five times per row.
                // Depth is in period units, so compensate for register.
                const {frequency,cents}=last.vibrato;
                const speed=Math.round(frequency*192/tick.bpm);
                const depth=clamp(Math.round((periods[pitch(last,id)]*(2**(cents/1200)-1)+.5)/2),1,6);
                if(speed>0&&speed<=15)fx(ch,4,speed*16+depth);
            }
            return last;
        }
        const kit=tick.coverKit;
        const leadId=leadInstrument(kit,tick.lead,placed.get(tick.lead),tuning);
        lead=phrase(0,leadId,tick.lead,lead);
        reply=phrase(3,6,tick.reply,reply);
        if(tick.reply)arp=null;
        for(const ch of [1,2]){
            const voice=tick.reserved&(1<<ch)?tick.borrow:null;
            borrowed[ch]=phrase(ch,6,voice,borrowed[ch]);
        }
        if(melodyOnly)continue;
        if(tick.reserved&2){
            if(low&&!tick.borrow)fx(1,12,0);
            low=null;
        }else if(tick.bass!=null){
            const note=tick.low||{index:i,midi:36+tick.bass,end:i+4};
            if(!(note.continued&&low?.end===i&&low.midi===note.midi))
                sound(1,kit?.bassSample||2,sampleNote(note.midi,tuning[1]),note.delay,note.gain);
            low=note;
        }else if(low?.end<=i||low&&tick.section==="silence"){release(1,low,i);fx(1,12,0);low=null}
        if(tick.drum&&!(tick.reserved&4)){
            const set=kit?.drums||drums;
            const {id,n}=tick.stroke||set[tick.hit?.kind]||[null,null,set.Kick,set.Snare,set.Hat][tick.drum];
            sound(2,id,n,tick.drumDelay,tick.stroke?.gain??clamp(.42+tick.force*.034,.42,1));
        }
        if(!reply){
            if(tick.stab){
                const {id,n,delay,gain}=tick.stab;
                sound(3,id,n,delay,gain);
                arp=null;
            }else if(tick.arp){
                const {backing}=tick;
                const lower=kit?.ensemble&&backing.lower!=null;
                let id=backing.triad&&chords[tick.arp.third];
                if(lower&&!id)id=chords[7];
                const tone=id?(lower?backing.lower:tick.arp.root):backing.tone??tick.arp.root;
                const n=sampleNote(60+tone,tuning[5]);
                if(grid.faithful){
                    if(arp?.end!==i||arp.n!==n||arp.id!==id||backing.attack){
                        const gain=lower?backing.gain+(backing.strength||0):backing.gain;
                        sound(3,id||6,n,0,(id?gain:.56)*(backing.soft??1));
                    }
                    arp={...backing,n,id,fade:2};
                    continue;
                }
                arp=backing;
                // At higher pitches a sampled chord plays
                // faster. Use the looping instrument with 0xy when the
                // one-shot would end before the next recorded attack.
                if(id&&grid.classic){
                    const seconds=samples[id-1].data.length*periods[n]/3546895;
                    const span=(grid.ticks[arp.end]?.time??(tick.time+(arp.end-i)*15/tick.bpm))-tick.time;
                    if(seconds<span*.94)id=null;
                }
                sound(3,id||6,n);
                if(!id&&!arp.answer){fx(3,0,tick.arp.fx);arp={...arp,fx:tick.arp.fx}}
            }else if(arp?.end<=i){
                if(arp.fade)release(3,arp,i);
                fx(3,12,0);
                arp=null;
            }
            else if(arp?.fx)fx(3,0,arp.fx);
        }
    }
}
