import {periods} from "./composer.mjs";
import {median} from "../audio/coverEvents.js";

// Used by the render gates as well as pitch/hit measurements. Gates
// persist between attacks, including across 63/00 and during a slide.
function release(t,ch,cell){
    return ch===2&&cell?.instrument&&t.coverKit?.releases&&Object.values(t.coverKit.releases).includes(cell.instrument);
}

export function coverRole(t,ch,cell){
    if(t.sequence)return "Melody";
    if(!ch||ch===3&&t.reply||t.borrow&&(t.reserved&(1<<ch))||release(t,ch,cell))return "Melody";
    return ["Melody","Bass","Drums","Comp"][ch];
}

export function coverGates(grid,patterns){
    return patterns.flat().map((row,i)=>{
        const change={};
        row.forEach((cell,ch)=>{
            if(cell.period)change[ch]=coverRole(grid.ticks[i],ch,cell);
        });
        return change;
    });
}

// Compare exported notes against the timed transcription, not the
// generator's harmony/variety score. One match per source event.
export function coverCheck(grid,patterns,tuning,events,duration){
    const played=[],drums=[],positions=[];
    let elapsed=0,bpm=125,leadInstrument=0,steps=0;
    for(const [i,row] of patterns.flat().entries()){
        if(i>=grid.ticks.length)break;
        if(!(i%64))positions.push({source:grid.ticks[i].time,mod:elapsed});
        const firstTick=2.5/bpm;
        for(const cell of row)if(cell.effect===15&&cell.param>=32)bpm=cell.param;
        if(row[0].instrument)leadInstrument=row[0].instrument;
        for(const ch of [0,1,2,3]){
            const cell=row[ch];
            if(!cell.period||release(grid.ticks[i],ch,cell))continue;
            const sequence=grid.ticks[i].sequence;
            if(sequence){
                // The second side and both filter channels belong to
                // this attack. They are not additional notes or hits.
                if(!ch&&sequence.length){
                    steps++;
                    played.push({time:elapsed,midi:sequence[0].midi});
                }
                continue;
            }
            const delay=cell.effect===14&&cell.param>>4===13?cell.param&15:0;
            const time=elapsed+delay*2.5/bpm;
            const role=coverRole(grid.ticks[i],ch);
            if(role==="Drums")drums.push({time});
            else if(role==="Melody"){
                const lead=ch===0&&grid.ticks[i].lead?.voice!=="answer";
                const kit=grid.ticks[i].coverKit;
                const upper=lead&&kit?.upper&&(leadInstrument===kit.upper||leadInstrument===kit.soft?.[kit.upper]);
                played.push({time,midi:tuning[lead?0:5]+periods.indexOf(cell.period)-(upper?0:12)});
            }
        }
        elapsed+=firstTick+12.5/bpm;
    }
    function match(notes,candidates){
        let index=0;
        const errors=[];
        for(const n of notes){
            while(index<candidates.length&&candidates[index].time<n.time-.08)index++;
            let nearest;
            for(let i=index;i<candidates.length&&candidates[i].time<=n.time+.08;i++){
                const x=candidates[i];
                if(x.used||n.midi!==x.midi)continue;
                if(!nearest||Math.abs(n.time-x.time)<Math.abs(n.time-nearest.time))nearest=x;
            }
            if(nearest){nearest.used=true;errors.push(Math.abs(n.time-nearest.time))}
        }
        return {matches:errors.length,total:notes.length,errors};
    }
    const source=events.flatMap(e=>e.notes.map(n=>{
        const timbre=grid.registers?.findLast(r=>r.time<=e.time)?.timbre||grid.timbre;
        const octave=timbre?.[n.vocal?"vocalOctave":"insOctave"]||0;
        const correction=n.vocal?0:timbre?.ranges?.find(r=>r.from<=e.time&&e.time<=r.to)?.delta||0;
        return {midi:n.midi+grid.shift+octave+correction,time:e.time};
    }));
    const melody=match(source,played.sort((a,b)=>a.time-b.time)),hits=match(grid.observations?.hits||[],drums);
    const errors=[...melody.errors,...hits.errors];
    const drift=Math.round((elapsed-duration)*1000);
    // Recovered solo notes can legitimately differ from the score
    // when the transcription followed the accompaniment.
    const label=grid.ticks.some(t=>t.stab)?"Pitch vs score ":"Pitch ";
    const text=[steps?"Seq "+steps+" steps":null,label+melody.matches+"/"+melody.total,
        hits.total?"Hits "+hits.matches+"/"+hits.total:null,
        errors.length?"Median "+Math.round(median(errors)*1000)+" ms":null,
        "Length "+(drift>0?"+":"")+drift+" ms"].filter(Boolean).join(" • ");
    return {text,positions,elapsed};
}
