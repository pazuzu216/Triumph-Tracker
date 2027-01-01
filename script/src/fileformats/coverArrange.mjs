import {parseScore} from "./composer.mjs";
import {takeSeed} from "./highSong.mjs";
import {profiles} from "./arranger.mjs";
import {heldLead,melodyProposal,writeMelody} from "./coverMelody.mjs";
import {coverCreativity,defaultCreativity,backingExcerpt} from "./coverCreativity.mjs";

const pc=n=>(n%12+12)%12;
function abcPitch(n){
    if(n==null)return "z";
    const oct=Math.floor(n/12);
    const name=["=C","^C","=D","^D","=E","=F","^F","=G","^G","=A","^A","=B"][pc(n)];
    return oct>0?name.toLowerCase()+"'".repeat(oct-1):name+",".repeat(-oct);
}

// ABC is a portable, quantized transcription. Rendering always uses the
// timed score above, including rests, tempo changes and simultaneous voices.
function voice(rows,key,width=16,chords=false,length=64){
    let text="",pitch,end=0;
    for(let i=0;i<length;){
        const row=rows[i];
        if(row?.[key]){
            pitch=row[key].pitch;
            end=row[key].end;
        }
        if(i>=end)pitch=null;
        if(chords&&row?.chord&&(!rows[i-1]||row.change))text+='"'+row.chord.symbol+'"';
        let j=i+1;
        while(j<length&&j%width&&j!==end&&!rows[j]?.[key]&&!(chords&&(rows[j]?.change!==undefined||!rows[j-1]&&rows[j]?.chord)))j++;
        text+=abcPitch(pitch)+(j-i>1?j-i:"");
        if(end>j&&!rows[j]?.[key]&&j<length)text+="-";
        if(j%width===0||j===length)text+="|";
        i=j;
    }
    return text;
}

export function coverABC({ticks,info,tempo},title){
    const [num,den]=info.meter;
    const width=Math.max(1,Math.round(16*num/den));
    const header="X:1\nT:"+title.replace(/[\r\n]/g," ")+"\nM:"+num+"/"+den+"\nL:1/16\nQ:1/4="+(tempo||ticks[0].bpm)+"\nK:C\n";
    const sections=ticks.flatMap((r,i)=>!i||r.section!==ticks[i-1].section?["% row "+i+" "+r.section]:[]);
    const length=Math.ceil(ticks.length/width)*width;
    return header+sections.join("\n")+"\nV: Vocal\n"+voice(ticks,"vocal",width,true,length)+
        "\nV: Ins\n"+voice(ticks,"ins",width,false,length)+"\n";
}

// A musical phrase can straddle two MOD positions. Retain the actual
// row coordinates, including pickups and sections ending mid-bar.
export function coverPhrases(grid){
    const {ticks}=grid,blocks=[];
    let meter=grid.info.meter,lead,block,bar;
    for(const [i,row] of ticks.entries()){
        if(row.meter)meter=row.meter;
        const width=Math.max(1,Math.round(16*meter[0]/meter[1]));
        if(row.lead)lead=row.lead;
        if(lead?.end<=i)lead=null;
        const boundary=grid.boundaries?.has(i);
        if(boundary||!bar||!row.step||bar.pickup+i-bar.start>=width||block.meter!==meter.join("/")){
            if(boundary||!block||block.bars===4||block.meter!==meter.join("/")||block.section!==row.section){
                block={meter:meter.join("/"),width,start:i,bpm:row.bpm,section:row.section,bars:0,rows:[],map:[]};
                blocks.push(block);
            }
            bar={start:i,offset:block.bars++*width,pickup:row.step};
        }
        const r=bar.offset+bar.pickup+i-bar.start;
        block.map[r]=i;
        block.end=i+1;
        const entry=block.rows[r]={...row,lead:null};
        if(lead){
            if(row.lead||!block.rows[r-1]?.held){
                entry.lead={...lead,end:r+1};
                block.held=entry.lead;
            }
            block.held.end=r+1;
            entry.held=block.held;
        }
    }
    let previous="";
    for(const b of blocks){
        b.windowEnd=grid.boundaries?.has(b.end);
        b.header="X:1\nT:\nM:"+b.meter+"\nL:1/16\nQ:1/4="+b.bpm+"\nK:C\n";
        const line=voice(b.rows,"lead",b.width,true,b.width*4);
        b.opening="V: Vocal\n"+line+"\nV: Ins\n";
        b.prefix=b.header+previous+"% "+b.section.toLowerCase()+"\n"+b.opening;
        // A single bar of actual context costs much less than prompting
        // with eight measures of dense polyphonic notation.
        const last=line.split("|")[b.bars-1];
        previous=b.section==="silence"?"":"% previous bar "+last+"|\n";
    }
    return blocks;
}

function fullAnswer(s){
    return s.split("|").slice(0,-1).reduce((n,b)=>n+Number(/^Z(\d+)$/.exec(b.trim())?.[1]||1),0)>=4||/^V:/m.test(s);
}
// Give the model a different musical task, not just a different random
// draw from the same prompt. The seed alone determines how it is voiced,
// including when replaying one entry outside its original batch.
const directions=[
    {name:"Walking",tag:"walking bass, legato, sustained chords",bass:"walk",comp:"pad",drums:"ride"},
    {name:"Offbeat",tag:"syncopated bass, offbeat chord stabs",bass:"sync",comp:"stab",drums:"offbeat"},
    {name:"Octaves",tag:"driving octave bass, disco strings",bass:"octave",comp:"pad",drums:"drive"},
    {name:"Broken chords",tag:"deep bass, broken chord arpeggios",bass:"deep",comp:"broken",drums:"offbeat"},
    {name:"Counterpoint",tag:"melodic bass, instrumental counterpoint",bass:"walk",comp:"answer",drums:"sparse"},
    {name:"Half time",tag:"half time groove, long bass notes, short chords",bass:"deep",comp:"stab",drums:"sparse"}
];
export function coverDirection(seed){
    return directions[Math.floor((Math.imul(seed,0x9e3779b1)>>>0)*directions.length/4294967296)];
}
export class NoAccompaniment extends Error {}

function bassCue(block,attempt,quality,direction){
    if(!attempt&&quality==="Standard")return "";
    const i=block.rows.findIndex(r=>r?.chord&&r.section!=="silence");
    if(i<0||i>=block.width)return "";
    const chord=block.rows[i].chord;
    const duration=Math.min([1,2,1][attempt],block.width-i%block.width);
    const pitch=attempt===2?chord.tones[direction.comp==="answer"?1:2]:chord.bass;
    return (i?"z"+i:"")+'"'+chord.symbol+'"'+abcPitch(pitch-12)+(duration===1?"":duration);
}

// parseScore returns timings normalized to sixteen units per bar.
// Map them back to the original pulse, clipping rests, ties and padding.
function answerNotes(block,cue,suffix){
    const text=cue+suffix.split(/^V:/m)[0];
    let Ins;
    try{
        ({Ins}=parseScore(block.header+block.opening+text,true,true));
    }catch{
        // A malformed or unfinished bar must not discard the other bars.
        // Keep their offsets and leave a rest where decoding failed.
        Ins=new Map();
        let bar=0;
        for(const token of text.trim().split("|")){
            if(bar>=4||!token.trim())break;
            const rest=/^Z(\d*)$/.exec(token.trim());
            Ins.set(16*bar,null);
            if(rest){bar+=Math.max(1,Number(rest[1]||1));continue}
            try{
                const parsed=parseScore(block.header+"V: Vocal\nZ4|\nV: Ins\n"+token+"|Z3|",true,true);
                for(const [r,n] of parsed.Ins)if(r<16)Ins.set(16*bar+r,n);
            }catch{/* keep the gap */}
            bar++;
        }
        if(bar<4)Ins.set(16*bar,null);
    }
    const notes=[];
    const offsets=[...Ins].map(([r,n])=>[Math.round(r*block.width/16),n]);
    for(const [k,[r,n]] of offsets.entries()){
        const at=block.map[r];
        if(n==null||at==null||cue&&r===block.rows.findIndex(t=>t?.chord&&t.section!=="silence"))continue;
        let end=r+1;
        const limit=offsets[k+1]?.[0]??block.map.length;
        while(end<limit&&block.map[end]!=null&&block.rows[end].section!=="silence")end++;
        notes.push({at,n,end:at+end-r});
    }
    return notes;
}

const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const average=values=>values.reduce((a,b)=>a+b,0)/Math.max(1,values.length);
const delta=(a,b)=>pc(b-a+6)-6;
const strong=t=>!t.step||!!t.change;
const active=t=>t?.chord&&t.section!=="silence";
const playable=(t,n)=>active(t)&&t.chord.tones.includes(pc(n));
const onBeat=t=>t.step%4===0;

// Chord anchors and slash bass are immutable. A short passing note is
// admissible only if the model resolves it by step to the next chord.
function candidate(block,notes,ticks,context,style,direction){
    const material=notes.filter(x=>active(ticks[x.at]));
    if(material.length<2||new Set(material.map(x=>pc(x.n))).size<2)return;
    const matches=material.filter(x=>playable(ticks[x.at],x.n)).length;
    const fit=matches/material.length;
    if(matches<2||fit<.25)return;
    const line=[],rhythm=[],path=[],room=[],motif=[];
    let last=context[block.start].low?.midi??40;
    for(const [i,event] of material.entries()){
        const {at}=event,t=ticks[at],next=material[i+1];
        let n=event.n;
        if(!playable(t,n)){
            const passing=next&&!onBeat(t)&&!strong(t)&&next.at-at<=2&&playable(ticks[next.at],next.n)&&
                Math.abs(delta(n,next.n))<=2&&Math.abs(delta(last,n))<=2;
            if(!passing){
                // YuE2 sometimes continues in its own harmony. Keep its
                // timing and adjust only notes one semitone from this chord.
                const neighbor=t.chord.tones.find(k=>Math.abs(delta(n,k))===1);
                if(neighbor==null)continue;
                n+=delta(n,neighbor);
            }
        }
        if(!strong(t)&&line.length&&line.at(-1).at===at-1&&!onBeat(t))continue;
        const source=context[at],anchor=strong(t),bass=anchor?t.chord.bass:pc(n);
        if(anchor&&t.bass!=null)last=t.low?.midi??36+pc(t.bass);
        const step=last+delta(last,bass);
        let midi=step<33?step+12:step>54?step-12:step;
        if(!anchor&&direction.bass==="deep"&&midi>=45)midi-=12;
        if(!anchor&&direction.bass==="octave"){
            const high=t.step%4>=2||n>material[i-1]?.n;
            if(high&&midi<=42)midi+=12;
            if(!high&&midi>=45)midi-=12;
        }
        const end=Math.min(event.end,block.end);
        // Respect bass phrasing. A cue, an octave-equivalent reattack
        // or a model note over a protected downbeat is not a new edit.
        let low;
        if(!(t.reserved&2)&&(t.bass==null||(!anchor&&pc(t.bass)!==bass))){
            const prev=source.low;
            const held=prev&&prev.index<at&&prev.end>at;
            if(!(held&&prev.midi===midi)&&!(held&&strong(ticks[prev.index])&&at-prev.index<2)){
                let stop=at+1;
                while(stop<end&&!strong(ticks[stop])&&ticks[stop].bass==null&&!(ticks[stop].reserved&2))stop++;
                low={index:at,midi,end:stop,delay:t.low?.delay??0,
                    gain:clamp((prev?.gain??1)*(onBeat(t)?1:.83),.55,1.1),arranged:true};
            }
        }
        const beat=onBeat(t),againstLead=source.lead&&pc(source.lead.pitch)===pc(n);
        const beatMatch=t.drum===2||t.low||t.lead||t.drum===3;
        rhythm.push(beatMatch?1:beat?.85:t.step%2===0?.68:.42);
        path.push(Math.abs(last-midi)<=5?1:.64);
        room.push((source.reply||t.answerSpace||againstLead) ? .55 : 1);
        motif.push(t.step+":"+pc(n-t.chord.root));
        line.push({at,n,end,low,midi,beat,anchor,againstLead});
        last=midi;
    }
    if(line.length<2||!line.some(x=>x.low||!x.anchor)||new Set(line.map(x=>pc(x.n))).size<2)return;
    if(new Set(line.map(e=>e.at)).size<line.length)return;
    const diversity=Math.min(1,new Set(motif).size/Math.min(6,line.length));
    const movement=Math.min(1,(new Set(line.map(e=>pc(e.n))).size-1)/2);
    const density=line.length/block.bars;
    const breathing=average(room)*Math.min(1,8/density);
    const harmonic=.65*fit+.35*average(path);
    const groove=average(rhythm)*Math.min(1,density/(style==="Ambient"||direction.bass==="deep"?1:2));
    const variety=.5*diversity+.5*movement;
    // Prefer answers with usable coverage over impressive runs confined to
    // one bar. The cue itself is never counted as model output.
    const coverage=new Set(line.map(x=>Math.floor((x.at-block.start)/block.width))).size/block.bars;
    const offbeats=line.filter(x=>!x.beat).length/line.length;
    const feel=direction.bass==="sync"?offbeats:direction.bass==="deep"?Math.min(1,3/density):movement;
    return {line,first:line[0].midi,last:line.at(-1).midi,motif,
        points:26*harmonic+16*groove+12*variety+8*breathing+12*coverage+6*feel};
}

// Dynamic programming over complete phrases. A locally attractive run
// can lose to a simpler one that lands well on the following downbeat.
function connect(a,b){
    if(!a?.line||!b.line)return 16;
    const leap=Math.abs(a.last-b.first);
    const contour=Math.max(0,1-Math.max(0,leap-4)/9);
    const echo=b.motif.filter(x=>a.motif.includes(x)).length/b.motif.length;
    return 14*contour+6*(echo===1?.45:.65+echo*.35);
}
function sequence(groups,previous){
    let prior=[];
    for(const options of groups){
        for(const item of options){
            const scores=(prior.length?prior:[null]).map(prev=>{
                const join=connect(prev||previous,item);
                return {prev,rank:item.points+join,total:(prev?.total||0)+item.points+join};
            });
            Object.assign(item,scores.reduce((a,b)=>b.total>a.total?b:a));
        }
        prior=options;
    }
    const best=[];
    for(let x=prior.sort((a,b)=>b.total-a.total)[0];x;x=x.prev)best.push(x);
    return best.reverse();
}

// CH4 uses the model's upper notes to voice the original chord. Never
// steal a transcribed reply or add a sustain over a recorded rest.
function comp(ticks,context,x,mode){
    const {at,n,anchor,againstLead,end}=x,t=ticks[at],c=t.chord,ctx=context[at];
    if(ctx.reply||t.answerSpace||!playable(t,n)||anchor||againstLead||c.tones.length<3)return false;
    if(!t.arp&&!ctx.backing&&(!ctx.lead||!x.beat&&mode!=="answer"||end-at<2))return false;
    let stop=at+1;
    // The recording may repeat the same chord label inside one audible
    // sustain. Keep its full span through the repeated mark (even in a
    // melodic rest), and yield only to a different chord or actual attack.
    const limit=ctx.backing?.end??Math.min(end,at+4,ctx.lead?.end??end);
    while(stop<limit&&active(ticks[stop])&&!ticks[stop].arp&&
        !context[stop].reply&&!ticks[stop].answerSpace&&(!ticks[stop].change||ticks[stop].chord.symbol===c.symbol))stop++;
    if(stop-at<2&&!t.arp)return false;
    const root=pc(n);
    const offsets=c.tones.map(k=>pc(k-root)).filter(Boolean).sort((a,b)=>a-b);
    if(offsets.length<2)return false;
    if(mode==="broken")[offsets[0],offsets[1]]=[offsets[1],offsets[0]];
    if(mode==="stab"&&ctx.lead?.end>=stop)stop=Math.min(stop,at+2);
    t.arp={...c,root,fx:offsets[0]*16+offsets[1]};
    // An answer is a single sustained model note. A stab uses 0xy and
    // releases early. The following transcription always takes priority.
    t.backing={triad:false,end:stop,answer:mode==="answer"||mode==="pad"||!ctx.lead&&end-at>=2};
    return true;
}

// A model answer often starts *inside* the original CH4 chord. Replaying
// that full chord on every beat would bury the answer. Where CH1 carries
// the phrase, give short chords their own offbeat, or voice the held chord
// from the overlapping model tone. Leave exposed backing and replies alone.
function backingPhrase(block,line,ticks,context,mode){
    let edits=0;
    for(let i=block.start;i<block.end;i++){
        const t=ticks[i],ctx=context[i];
        if(!t.arp||!t.backing||t.backing!==ctx.backing||!ctx.lead||t.answerSpace||ctx.reply)continue;
        const end=t.backing.end;
        const notes=line.filter(x=>x.at<end&&x.end>i&&playable(t,x.n)&&pc(x.n)!==pc(ctx.lead.pitch));
        if(!notes.length)continue;
        const next=notes.find(x=>x.at>i&&ticks[x.at].backing&&ticks[x.at].backing!==context[x.at].backing);
        if(next&&(mode==="stab"||mode==="answer")&&ctx.lead.end>=next.at){
            delete t.arp;delete t.backing;
            edits++;
        }else{
            const x=notes.find(n=>n.at<=i)||notes[0];
            if(comp(ticks,context,{...x,at:i,anchor:false,againstLead:false},mode))edits++;
        }
    }
    return edits;
}

// Let the model play a phrase instead of stacking it on every original
// passing note. Never lengthen across a rest, a bass anchor or a loan.
function voiceBass(x,next,ticks,context,mode){
    const {at,low}=x;
    let end=low.end;
    if(mode==="sync"||mode==="octave")end=Math.min(end,at+2);
    if(mode==="deep"||mode==="walk"){
        const limit=Math.min(next,at+4);
        while(end<limit){
            const t=ticks[end];
            if(!active(t)||strong(t)||t.reserved&2||!context[end].lead||
                t.low?.end>limit||t.chord.symbol!==ticks[at].chord.symbol)break;
            delete t.bass;
            delete t.low;
            end++;
        }
    }
    ticks[at].bass=low.midi<36?low.midi-24:low.midi-36;
    ticks[at].low={...low,end};
}

// Derive subdivisions from the selected answer. The two neighbouring
// hits can have EDx delays, so a free row alone doesn't mean there's room.
function subdivision(ticks,at,kind){
    const t=ticks[at],prev=ticks[at-1],next=ticks[at+1];
    if(!active(t)||t.drum||t.reserved&4||t.noFill)return false;
    if(kind===4&&(prev?.drum===4||next?.drum===4))return false;
    const phase=prev?.drum&&next?.drum?Math.round(((prev.drumDelay||0)+(next.drumDelay||0))/2):0;
    const minimum=Math.max(4,Math.ceil(.085*t.bpm/2.5));
    if(prev?.drum&&6+phase-(prev.drumDelay||0)<minimum||next?.drum&&6+(next.drumDelay||0)-phase<minimum)return false;
    t.drum=kind;t.drumDelay=phase;
    t.force=kind===3?6:3;
    return true;
}

// Leave space around the new lead according to the chosen arrangement.
// Keep the recorded pulse and phrase anchors. Thin existing hits rather
// than placing new drums on top of the transcribed beat.
function phraseSpace(block,ticks,context,direction){
    let drums=0,chords=0;
    let lastSnare=-Infinity,lastKick=-Infinity;
    for(let i=block.start<=2?0:block.start;i<block.end;i++){
        const t=ticks[i],ctx=context[i];
        if(!active(t)||!ctx.lead||ctx.lead.voice==="answer")continue;
        const pickup=i<block.start;
        const anchor=t.change&&t.chord.symbol!==ticks[i-1]?.chord?.symbol;
        const sparse=direction.drums==="sparse";
        if(t.arp&&t.backing&&!t.answerSpace&&!ctx.reply){
            if(pickup&&direction.comp!=="broken"||direction.comp==="answer"&&t.lead&&!anchor){
                delete t.arp;delete t.backing;chords++;
            }else if(direction.comp==="stab"&&t.backing.end>i+2){
                t.backing={...t.backing,end:i+2};chords++;
            }
        }
        if(!t.drum||t.reserved&4||t.noFill)continue;
        const at=i+(t.drumDelay||0)/6;
        const closeSnare=t.drum===3&&at-lastSnare<7.5;
        const lightKick=t.drum===2&&!strong(t)&&!t.low&&at-lastKick<7.5;
        if(sparse&&(t.drum===4||closeSnare||lightKick)||
            t.drum===4&&direction.drums==="offbeat"&&onBeat(t)){
            delete t.drum;drums++;
        }else if(t.drum===3)lastSnare=at;
        else if(t.drum===2)lastKick=at;
    }
    return {drums,chords};
}

function perform(block,line,ticks,context,style,direction,varyLead,creativity){
    const profile=profiles[style]||profiles.Custom;
    const beats=line.filter(x=>x.beat).length;
    let changes=0,drums=0,chords=0;
    const percussion=creativity!=="Strict"&&block.rows.some(t=>t?.drum);
    let last=-Infinity;
    for(const [index,x] of line.entries()){
        const {at,low,beat}=x,t=ticks[at];
        const next=line[index+1]?.at??block.end;
        const space=direction.bass==="deep"?3:direction.bass==="sync"&&beat?3:1;
        if(low&&!(t.reserved&2)&&(x.anchor||at-last>=space)){
            voiceBass(x,next,ticks,context,direction.bass);
            last=at;changes++;
        }
        if(comp(ticks,context,x,direction.comp))chords++;
        if(!percussion||style==="Ambient"||t.reserved&4||t.noFill)continue;
        // Reinforce the answer at existing hits. Use only offbeat hats
        // and bass-aligned kicks, or a snare pickup into the next bar.
        const slot=t.step%16;
        const end=block.end-at;
        const pickup=end<=4&&end>=2&&ticks[block.end]?.step===0&&active(ticks[block.end])&&
            t.step%2===0&&line.some(e=>e.at>=block.end-8&&e.at<at);
        const feel=direction.drums;
        if(feel==="sparse"){
            if(t.drum===4&&!x.anchor){delete t.drum;drums++}
            else if(t.hit?.kind?.endsWith("+Hat")){t.hit={...t.hit,kind:t.hit.kind.split("+")[0]};drums++}
            continue;
        }
        if(t.drum){
            const force=clamp((t.force??8)+(beat?3:pickup?2:-3),1,17);
            if(!t.drumDelay&&force!==t.force){t.force=force;drums++}
        }else if(!ticks[at-1]?.drum&&!ticks[at+1]?.drum&&!x.anchor){
            const hit=profile.beat[slot];
            const drum=pickup?3:low&&beat&&hit==="K"?2:!beat&&hit==="h"&&beats?4:0;
            if(drum){t.drum=drum;t.force=drum===2?8:drum===3?6:3;drums++}
        }
        // Offbeats follow the generated rhythm. The driving variation
        // answers a held note between hits, with a pickup at a phrase end.
        if(feel==="drive"||feel==="ride"&&beat||feel==="offbeat"&&!beat){
            const pos=t.drum?at+1:at;
            if(pos<next&&pos<x.end&&(context[pos].lead||context[pos].backing)&&
                subdivision(ticks,pos,pickup&&feel==="drive"?3:4))drums++;
        }
    }
    chords+=backingPhrase(block,line,ticks,context,direction.comp);
    if(creativity==="Experimental"||varyLead&&creativity==="Creative"){
        const space=phraseSpace(block,ticks,context,direction);
        drums+=space.drums;
        chords+=space.chords;
    }
    return {changes,drums,chords};
}

// The large immutable stems can be shared across takes. Each row and
// its pattern view must still refer to the same per-take object.
export function copyCover(grid){
    const ticks=grid.ticks.map(t=>({...t}));
    const parts=grid.parts.map((part,i)=>({...part,rows:ticks.slice(i*64,i*64+64),bass:new Map(part.bass)}));
    return {...grid,ticks,parts,classic:grid.classic&&copyCover(grid.classic)};
}

// The WebGPU planner stores the attention keys/values by absolute token
// position. Reuse only the unmodified prefix of the previous attempt.
// Always compute predictions, including the first branch token.
export function sharedPrefix(planner){
    if(!planner.step)return planner;
    const ids=[];
    return {...planner,async step(token,i,predict){
        if(!predict&&ids[i]===token)return;
        ids.length=i;
        const result=await planner.step(token,i,predict);
        ids[i]=token;
        return result;
    }};
}

function voiceContext(ticks){
    let lead,reply,low,backing;
    return ticks.map((t,i)=>{
        if(t.lead)lead=t.lead;
        if(t.reply)reply=t.reply;
        if(t.low)low=t.low;
        if(t.backing)backing=t.backing;
        return {lead:lead?.end>i?lead:null,reply:reply?.end>i?reply:null,
            low:low?.end>i?low:null,backing:backing?.end>i?backing:null};
    });
}

// Ask for a continuation of the transcribed Vocal part. This uses a
// separate seed range so enabling lead variations keeps the bass draws.
async function varyMelody(grid,blocks,style,direction,seed,planner,plan,signal,progress,quality,creativity){
    const source=heldLead(grid.ticks),classic=grid.classic&&heldLead(grid.classic.ticks);
    const proposals=[];
    const tries=quality==="Max"?3:quality==="High"?2:1;
    let attempts=0;
    for(const [index,b] of blocks.entries()){
        const lead=b.rows.find(r=>r?.lead)?.lead;
        const chords=[...new Set(b.rows.flatMap(r=>r?.chord?[r.chord.symbol]:[]))];
        if(!lead||!chords.length||!source.slice(b.start,b.end).some(Boolean))continue;
        const prompt=style+", "+direction.tag+", "+b.bpm+" BPM, melodic variation, keep the theme, play over "+chords.join(" ");
        let best;
        for(let attempt=0;attempt<tries;attempt++){
            signal.throwIfAborted();
            const status=t=>progress("Lead "+(index+1)+"/"+blocks.length+" • "+(attempt+1)+"/"+tries+" • "+t);
            status("YuE2");
            const cue='"'+chords[0]+'"'+(attempt===1?"":abcPitch(lead.pitch)+(attempt===2?"2":""));
            const prefix=b.prefix+"Z4|\n% variation\nV: Vocal\n"+cue;
            attempts++;
            const profile=creativity==="Creative"&&attempt>0?"Experimental":creativity;
            const suffix=await plan(planner,prompt,takeSeed(seed,index,attempt+3),status,signal,
                s=>s.split("|").length>=5||/^V:/m.test(s),prefix,profile);
            signal.throwIfAborted();
            // A chord-only cue leaves the first note to the model.
            const notes=attempt===1?answerNotes(b,"",cue+suffix):answerNotes(b,cue,suffix);
            const proposal=melodyProposal(b,notes,grid.ticks,source,classic,seed,direction,creativity);
            if(proposal&&(!best||proposal.points>best.points))best=proposal;
        }
        if(best)proposals.push(best);
    }
    const changed=writeMelody(grid.ticks,source,proposals);
    if(!changed)throw new NoAccompaniment("No usable YuE2 lead variation. Try a different seed or Lead Original");
    grid.varyLead=true;
    if(classic){
        writeMelody(grid.classic.ticks,classic,proposals);
        grid.classic.varyLead=true;
    }
    return {attempts,changed};
}

export async function arrangeCover(grid,style,seed,planner,plan,signal,progress,quality="Standard",varyLead=false,creativity=defaultCreativity){
    planner=sharedPrefix(planner);
    // Condition on the full transcription, including a theme whose
    // physical playback was moved off CH1. Both layouts share this draw.
    const direction=coverDirection(seed);
    const ticks=grid.ticks,groups=[],themes=new Map();
    // The cue and a single remaining row cannot form a two-note answer.
    // Keep short pickups in the score and in the following prompt.
    const blocks=coverPhrases(grid.classic||grid).filter(b=>b.end-b.start>2&&b.rows.some(r=>r?.held)&&b.rows.some(active));
    const lead=varyLead?await varyMelody(grid,blocks,style,direction,seed,planner,plan,signal,progress,quality,creativity):null;
    const context=voiceContext(ticks),classic=grid.classic&&voiceContext(grid.classic.ticks);
    const max=quality==="Max";
    let attempts=lead?.attempts||0;
    for(const [index,b] of blocks.entries()){
        signal.throwIfAborted();
        const options=[];
        const prompt=style+", "+direction.tag+", "+b.bpm+" BPM, "+b.section;
        const harmony=voice(b.rows,"rest",b.width,true,b.width*4);
        for(let attempt=0;attempt<(max?3:2);attempt++){
            const cue=bassCue(b,attempt,quality,direction);
            const status=t=>progress("Phrase "+(index+1)+"/"+blocks.length+" • "+(attempt+1)+"/"+(max?3:2)+" • "+t);
            status("YuE2");
            attempts++;
            // A simultaneous dense Vocal line often makes YuE2 emit Z4
            // for Ins. Ask it for a variation after the complete source
            // phrase, keeping the first bass cue out of the result.
            const guide=attempt===0?harmony:"Z4|";
            const variation=cue?"Z4|\n% variation\nV: Vocal\n"+(attempt===2?"":guide+"\nV: Ins\n"):"";
            const profile=creativity==="Creative"&&attempt===0?"Balanced":creativity;
            const suffix=await plan(planner,prompt,takeSeed(seed,index,attempt),status,signal,
                s=>fullAnswer(cue+s),b.prefix+variation+cue,profile);
            signal.throwIfAborted();
            let notes;
            try{notes=answerNotes(b,cue,suffix)}catch{continue}
            const choice=candidate(b,notes,ticks,context,style,direction);
            if(!choice)continue;
            options.push(choice);
            if(!max&&choice.line.filter(n=>n.low).length>=2)break;
        }
        groups.push(options.length?options:[{points:0}]);
    }
    const chosen=[];
    // Commit phrase choices in playback order. Future windows can echo
    // earlier themes, but cannot change an earlier winning arrangement.
    function chooseWindow(from,until){
        const previous=chosen.at(-1);
        chosen.push(...sequence(groups.slice(from,until),previous));
        let reprises=false;
        for(let i=from;i<until;i++){
            const b=blocks[i];
            if(!/chorus|refrain/i.test(b.section)||!chosen[i].line||b.bars<2)continue;
            const key=b.meter+" "+b.opening.split("|").slice(0,2).join("|");
            if(!themes.has(key)){themes.set(key,i);continue}
            const j=themes.get(key),first=blocks[j];
            const opening=chosen[j].line.filter(x=>x.at<first.start+b.width*2)
                .map(x=>({n:x.n,at:b.start+(x.at-first.start),end:Math.min(b.end,b.start+(x.end-first.start))}));
            if(!opening.length)continue;
            if(j>=from)groups[j]=[chosen[j]];
            groups[i]=groups[i].map(option=>{
                const joined=opening.concat(option.line.filter(n=>n.at>=b.start+b.width*2));
                return candidate(b,joined,ticks,context,style,direction)||option;
            });
            reprises=true;
        }
        if(reprises)chosen.splice(from,until-from,...sequence(groups.slice(from,until),previous));
    }
    let from=0;
    for(const boundary of grid.boundaries||[]){
        let until=from;
        while(until<blocks.length&&blocks[until].end<=boundary)until++;
        if(until>from)chooseWindow(from,until);
        from=until;
    }
    if(from<blocks.length)chooseWindow(from,blocks.length);
    const positions=new Set(),ratings=[];
    let changes=0,drums=0,chords=0;
    for(const [i,item] of chosen.entries()){
        if(!item.line)continue;
        const {block,line}=backingExcerpt(blocks[i],item.line,coverCreativity[creativity].backing);
        const local=rows=>block.windowEnd?rows.slice(0,blocks[i].end):rows;
        const edits=perform(block,line,local(ticks),context,style,direction,varyLead,creativity);
        if(classic)perform(block,line,local(grid.classic.ticks),classic,style,direction,varyLead,creativity);
        if(!edits.changes&&!edits.drums&&!edits.chords)continue;
        for(const x of line)positions.add(x.at>>6);
        ratings.push(item.rank);
        changes+=edits.changes;
        drums+=edits.drums;
        chords+=edits.chords;
    }
    if(!ratings.length)throw new NoAccompaniment("No suitable YuE2 accompaniment. Try a different seed or choose Faithful");
    for(const [i,t] of ticks.entries())if(t.low?.arranged)grid.parts[i>>6].bass.set(i%64,t.low.midi-48);
    return {direction:direction.name,used:positions.size,changes,leadRows:lead?.changed||0,drums,chords,attempts,phrases:blocks.length,accepted:ratings.length,rank:Math.round(average(ratings))};
}
