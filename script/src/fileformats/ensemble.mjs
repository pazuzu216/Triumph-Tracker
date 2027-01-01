import {periods} from "./composer.mjs";
import {leadState} from "./music.mjs";

const cut=()=>({period:0,instrument:0,effect:12,param:0});
const hit=(instrument,n,level)=>({instrument,period:periods[n],effect:level?12:0,param:level||0});
const pc=n=>(n%12+12)%12;

// Work before Part FX transpose and mute. Tension comes from approaching the
// next bass note and making space before the downbeat, not extra off-grid kicks.
export function ensemble(rows,phrase,parts,pos,slots,enabled,style,log){
    const {section,repeat,mute}=parts[pos],next=parts[pos+1]?.section;
    const on=c=>enabled[c] && !(mute&(1<<c));
    const final=section==="Chorus" && pos===parts.findLastIndex(p=>p.section==="Chorus");
    const lift=next==="Chorus" && section!==next;
    const afterBridge=parts[pos-1]?.section==="Bridge";
    const double=section==="Chorus" && next==="Chorus";
    const reprise=section==="Chorus" && repeat && !final && (afterBridge || double);
    const build=section==="Verse" && repeat && lift;
    const drop=next==="Bridge" || next==="Outro";
    const chorus=section==="Chorus";
    const sparse=section==="Bridge" || section==="Intro" || section==="Outro";
    const quiet=style==="Ambient";
    const state=leadState(rows);
    const attacks=(r,n)=>rows.slice(r,r+n).filter(row=>row[0]?.period).length;
    let chord,extra=false,previous;
    const chords=rows.map((_,r)=>chord=phrase.chords.get(r)||chord);
    const future=r=>chords.find((c,i)=>i>r && c && c!==chords[r]);
    let replies=0;
    for(let r=0;r<64;r++){
        const row=rows[r],step=r%16,beat=r%4;
        const busy=attacks(r-beat,4)>=2;
        const root=chords[r]?.root;
        if(phrase.extra.has(r))extra=phrase.extra.get(r)!=null;
        if(on(2) && !quiet && !sparse){
            const hat=row[2]?.instrument===slots[4];
            // Thin the hats in the opening verse. Answer the melody on
            // existing offbeats and open up the last chorus.
            if(hat && !chorus && (busy || (!repeat && step===6)))row[2]=null;
            if(final && beat===2 && !row[2] && !busy)row[2]=hit(slots[4],14,26);
            if(hat && row[2] && chorus)row[2].param=final?36:reprise && r<32?23:31;
            if(reprise && r<16 && hat && step%8===6)row[2]=null;
            if(build && hat && row[2] && r>=32)row[2].param=26+Math.floor((r-32)/4);
        }
        if(on(1) && !quiet && !sparse && root!=null){
            const kick=on(2) && row[2]?.instrument===slots[2];
            const anchor=phrase.chords.has(r) || !step;
            // Bass attacks share the kick. Use a fifth or third as a short
            // answer, approaching a new root by the closest chord tone.
            if(!anchor && beat && !kick && (busy || (!chorus && !repeat && state[r]))){
                if(row[1]?.period)row[1]=cut();
            }else if(anchor || kick){
                const octave=step===8 && (final || (chorus && !busy && !reprise) || (build && r>=32 && !busy));
                row[1]=hit(slots[1],root+(octave?12:0));
            }else if(beat===2 && !busy && (!state[r] || chorus) && !phrase.chords.has(r+1)){
                const {third,fifth}=chords[r];
                const target=future(r)?.root??root;
                const distance=n=>Math.abs(pc(n-target+6)-6);
                const options=[root+third,root+fifth,root+12];
                const pitch=reprise && r<32 && step===6?null:
                    step===14?options.sort((a,b)=>distance(a)-distance(b))[0]:
                    step===6?root+fifth:step===10?root+third:null;
                if(pitch!=null)row[1]=hit(slots[1],pitch);
            }
        }
        if(!on(3) || extra || root==null || section==="Outro")continue;
        const arp=row[3];
        if(!arp?.period || arp.effect || !arp.param)continue;
        let end=r+1;
        while(end<64 && !rows[end][3]?.period && rows[end][3]?.effect===0 && rows[end][3].param)end++;
        const tones=[root,root+chords[r].third,root+chords[r].fifth];
        if(!quiet && ((!chorus && busy) || (reprise && r<16)) && step!==0 && !phrase.chords.has(r)){
            row[3]=cut();
            for(let j=r+1;j<end;j++)rows[j][3]=null;
        }else if(!quiet && end-r>=4 && on(0) && !state.slice(r,end).some(Boolean) &&
            !state[r-1] && replies<2 && !phrase.lockedHarmony && step>=4){
            const last=rows.slice(0,r).findLast(a=>a[0]?.period)?.[0];
            if(!last)continue;
            const near=previous??periods.indexOf(last.period);
            const choices=tones.flatMap(n=>[pc(n)+12,pc(n)+24]).sort((a,b)=>Math.abs(a-near)-Math.abs(b-near));
            previous=choices[1];
            for(let j=r;j<end;j++)rows[j][3]=j===r||j===r+2?hit(slots[5],choices[(j-r)/2],24):j===r+1||j===r+3?cut():null;
            replies++;
        }
    }
    if(quiet || section==="Outro")return;
    let move="pulse";
    const opening=parts[pos+1];
    const finalLift=lift && pos+1===parts.findLastIndex(p=>p.section==="Chorus");
    if(drop || (lift && attacks(56,8)>=4) || (double && !attacks(60,4))){
        move="break";
        if(on(2))for(let r=61;r<64;r++)rows[r][2]=null;
        if(on(1) && !phrase.chords.has(62) && !phrase.chords.has(63)){
            rows[62][1]=cut();rows[63][1]=null;
        }
    }else if(lift){
        move=finalLift?"fill":"pickup";
        if(on(2)){
            const accents=finalLift?[58,60,62,63]:[60,62];
            for(const r of accents){
                if(rows[r][0]?.period && r!==60)continue;
                if(rows[r][2]?.instrument===slots[2])continue;
                rows[r][2]=hit(slots[3],r===63?14:12,r===60?0:26+(r-58)*4);
            }
        }
    }
    if(on(1) && opening && !opening.locked && !(opening.mute&2) && !drop && move!=="break" &&
        !phrase.chords.has(62) && !phrase.chords.has(63) && !attacks(62,2) && chords[62]){
        const {root,third,fifth}=chords[62];
        const target=phrase.nextRoot;
        if(target!=null && target!==root){
            const options=[root,root+third,root+fifth];
            const distance=n=>Math.abs(pc(n-target+6)-6);
            const best=options.sort((a,b)=>distance(a)-distance(b))[0];
            rows[62][1]=hit(slots[1],best);
        }
    }
    if(log && (next && next!==section || replies || final || reprise))log.push("P"+pos+" "+
        (final?"final chorus / ":reprise?"reprise / ":build?"build / ":"")+move+(replies?" / CH4 replies "+replies:""));
}
