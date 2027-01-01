import {coverCreativity,defaultCreativity,leadExcerpt} from "./coverCreativity.mjs";
import {splitSustains} from "./coverPhrasing.mjs";

// SheetSage's lead is the reference for both layouts. Only vary spans
// where both use the same main voice. Replies, channel loans and actual
// holes in the transcription must survive a new lead.
export function heldLead(ticks){
    let held;
    return ticks.map((t,i)=>{
        if(t.lead)held={...t.lead,index:i};
        return held?.end>i&&t.section!=="silence"&&held.voice!=="answer"?held:null;
    });
}

const pc=n=>(n%12+12)%12;
const nearest=(n,center)=>n+12*Math.round((center-n)/12);

// Keep one recognizable bar and the landing of the phrase. Follow the
// model's own pitches, durations and attacks elsewhere. Octave placement
// keeps the answer in reach of the original instrument.
export function melodyProposal(block,notes,ticks,source,classic,seed,direction,creativity=defaultCreativity){
    const {start,end,width}=block;
    const held=source.slice(start,end).filter(Boolean);
    if(held.length<4)return;
    const pitches=held.map(n=>n.pitch).sort((a,b)=>a-b);
    const center=pitches[pitches.length>>1];
    const scale=new Set(pitches.map(pc));
    for(const t of block.rows)for(const pitch of t?.chord?.tones||[])scale.add(pitch);
    const bars=Math.ceil((end-start)/width);
    const keep=creativity==="Creative"&&bars>=3?(start>2&&(seed&1)?0:Math.floor(bars/2)):-1;
    const canPlay=i=>{
        const n=source[i],t=ticks[i];
        if(!n||i>=end||Math.floor((i-start)/width)===keep)return false;
        if(classic&&(classic[i]?.pitch!==n.pitch||classic[i].vocal!==n.vocal))return false;
        if(t.change&&t.chord?.symbol!==ticks[i-1]?.chord?.symbol&&n.index===i)return false;
        return !(i===end-1&&n.index===i);
    };
    const line=[];
    let changed=0,fit=0,smooth=0;
    for(const note of notes){
        const at=note.at,ref=source[at];
        if(!canPlay(at)||at<start||at<line.at(-1)?.end)continue;
        const chord=ticks[at].chord;
        const previous=line.at(-1);
        const last=previous?.end===at?previous.pitch:source[at-1]?.pitch??ref.pitch;
        const pitch=nearest(note.n,.45*center+.35*ref.pitch+.2*last);
        const supported=chord?.tones.includes(pc(pitch));
        if(!supported&&!scale.has(pc(pitch)))continue;
        let stop=at+1;
        while(stop<note.end&&canPlay(stop)&&source[stop].vocal===ref.vocal&&
            ticks[stop].chord?.symbol===chord?.symbol)stop++;
        if(!supported&&stop-at>3)stop=at+3;
        if(previous?.pitch===pitch&&previous.end===at&&at-previous.at<2)continue;
        if(Math.abs(pitch-last)>10&&stop-at<2)continue;
        for(let i=at;i<stop;i++)if(source[i].pitch!==pitch)changed++;
        fit+=supported?1:.55;
        smooth+=Math.abs(pitch-last)<=5?1:.35;
        line.push({at,end:stop,pitch});
    }
    if(changed<2||new Set(line.map(x=>x.pitch)).size<2)return;
    const fraction=coverCreativity[creativity].lead;
    if(fraction<1){
        const budget=Math.max(2,Math.floor(held.length*fraction));
        const excerpt=leadExcerpt(line,block.windowEnd?source.slice(0,end):source,budget);
        if(!excerpt)return;
        const points=65*excerpt.changed/budget+(20*smooth+15*fit)/line.length;
        return rated(ticks,source,{...excerpt,points});
    }
    // An excerpt can start with a one-note pickup repeating the downbeat.
    // Anticipate a chord tone from this answer over the same harmony.
    if(direction.comp!=="stab"&&start>0&&start<=2&&source[0]?.end===start&&source[0].pitch===source[start]?.pitch&&
        ticks[0].chord?.symbol===ticks[start].chord?.symbol&&
        (!classic||classic[0]?.end===start&&classic[0].pitch===source[0].pitch)){
        const target=source[0].pitch;
        const pickup=line.filter(x=>x.at<start+2*width&&ticks[0].chord?.tones.includes(pc(x.pitch)))
            .map(x=>nearest(x.pitch,target))
            .find(n=>direction.bass==="walk"?n<target:n>target);
        if(pickup!=null){
            line.unshift({at:0,end:start,pitch:pickup});
            changed+=start;
        }
    }
    const coverage=Math.min(1,changed/(held.length*(creativity==="Experimental"?.75:.48)));
    const variety=Math.min(1,new Set(line.map(x=>pc(x.pitch))).size/4);
    const points=55*coverage+15*variety+(15*smooth+15*fit)/line.length;
    return rated(ticks,source,{line,points,changed});
}

// Compare the variations that will actually survive the joins. A busy
// candidate shouldn't win Max by counting tiny fragments as new music.
function rated(ticks,source,proposal){
    const {changed}=phrased(ticks,source,[proposal]);
    if(!changed)return;
    return {...proposal,changed,points:proposal.points*Math.min(1,changed/proposal.changed)};
}

function phrased(ticks,source,proposals){
    const slots=source.slice();
    for(const {line} of proposals)for(const n of line){
        const ref=source[n.at],row=ticks[n.at];
        const note={pitch:n.pitch,index:n.at,end:n.end,vocal:ref.vocal,voice:ref.voice,
            time:row.time,level:ref.level,gain:ref.gain??1,delay:ref.index===n.at?ref.delay:0};
        slots.fill(note,n.at,n.end);
    }
    for(const {start,end,join} of splitSustains(source,slots,i=>ticks[i].bpm)){
        if(join){
            for(const i of join){
                const note=slots[i];
                for(let j=i;j<end&&slots[j]===note;j++)slots[j]=slots[i-1];
            }
        }else for(let i=start;i<end;i++)slots[i]=source[i];
    }
    const changed=slots.filter((n,i)=>n?.pitch!==source[i]?.pitch).length;
    return {slots,changed};
}

export function writeMelody(ticks,source,proposals){
    const {slots,changed}=phrased(ticks,source,proposals);
    if(!changed)return 0;
    // Rebuild only notes touching an edit. Cut an old sustain at the
    // new onset and resume its tail without reapplying the old delay.
    for(let i=0;i<slots.length;){
        const n=slots[i];
        if(!n){i++;continue}
        let end=i+1;
        while(slots[end]===n)end++;
        if(n!==source[i]||n.index!==i&&slots[i-1]!==source[i-1]||
            n.end>end&&slots[end]!==source[end]){
            const voice=n.vocal?"vocal":"ins";
            for(let j=i;j<end;j++){
                delete ticks[j].lead;
                delete ticks[j][voice];
            }
            const note={...n,index:i,time:ticks[i].time,end,slide:false,vibrato:false,fade:0};
            if(n.index!==i)note.delay=0;
            ticks[i].lead=ticks[i][voice]=note;
        }
        i=end;
    }
    return changed;
}
