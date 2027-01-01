import {sourceBlock,decodeAnswer} from "./polishSource.mjs";

const sounding=line=>[...line].filter(([,n])=>n!=null);
const pc=n=>(n%12+12)%12;
const barCount=line=>line.split("|").slice(0,-1).reduce((n,bar)=>n+(Number(/^Z(\d+)$/.exec(bar.trim())?.[1])||1),0);

// Grade a whole response in concert pitch, before any tracker constraints
// or performance preferences. A held note or an exact copy is not a reply.
export function voiceFit(part,key,line){
    const notes=sounding(line),original=key==="lead"?part.melody:part.bass;
    if(notes.length<2||new Set(notes.map(([,n])=>n)).size<2)return 0;
    if(notes.length===sounding(original).length&&notes.every(([r,n])=>original.get(r)===n))return 0;
    let smooth=0,related=0,harmonic=0,weight=0;
    for(const [i,[r,n]] of notes.entries()){
        const tones=part.harmony[r]||part.scale;
        const w=r%part.grid?1:3;
        if(tones.includes(pc(n)))harmonic+=w;
        weight+=w;
        if(original.get(r)!=null)related+=pc(original.get(r))===pc(n)?1:.5;
        if(i&&Math.abs(notes[i-1][1]-n)<=7&&notes[i-1][1]!==n)smooth++;
    }
    const bars=new Set(notes.map(([r])=>Math.floor(r/(part.grid*4))));
    const ending=notes.at(-1);
    return .28*harmonic/weight+.24*smooth/(notes.length-1)+.22*related/notes.length+
        .16*bars.size*part.grid/16+.1*Number((part.harmony[ending[0]]||part.scale).includes(pc(ending[1])));
}

function focus(block,key){
    const vocal=key==="lead";
    const source=vocal?block.lead:block.bass;
    // Give the model the pickup and the first attack as a cue. They are
    // excluded from the proposed notes below.
    const first=source.match(/^(?:(?:"[^"]*")?z[\d/]*|[|])*(?:"[^"]*")?[=^_]?[a-gA-G][,']*/)?.[0]||"";
    const opening=(vocal?"V: Vocal\n":"V: Vocal\nZ4|\nV: Ins\n")+first;
    const prefix=block.abc+"% variation\n"+opening;
    const complete=s=>barCount(first+s)>=4||/^V:/m.test(s);
    function read(suffix,index){
        const line=(first+suffix).split(/^V:/m)[0].trim();
        if(barCount(line)!==4)throw Error("Incomplete voice");
        const result=decodeAnswer({...block,opening:vocal?"V: Vocal\n":"V: Vocal\nZ4|\nV: Ins\n"},
            line+(vocal?"\nV: Ins\nZ4|":""),index)[key];
        if(first&&!index)result.delete(sounding(result)[0]?.[0]);
        return result;
    }
    return {prefix,read,complete};
}

export async function generateTakes(selected,seed,planner,plan,signal,report){
    const answers=new Map(),cache=new Map(),themes=new Map();
    for(let j=0;j<selected.length;){
        const group=selected.slice(j,j+(selected[j][1].grid===8?2:1));
        j+=group.length;
        const block=sourceBlock(group);
        // Separate continuations keep a silent Ins voice from accidentally
        // being replaced by the Vocal line (and vice versa).
        if(!cache.has(block.abc)){
            const bank=group.map(()=>({lead:new Map(),extra:new Map(),candidates:[]}));
            const keys=["lead","extra"].filter(key=>group.some(([,s])=>sounding(key==="lead"?s.melody:s.bass).length));
            const rating=key=>bank.reduce((sum,b,i)=>sum+voiceFit(group[i][1],key,b[key]),0)/group.length;
            for(let attempt=0;keys.length&&attempt<3;attempt++){
                const key=keys[attempt]||[...keys].sort((a,b)=>rating(a)-rating(b))[0];
                if(attempt>=keys.length&&rating(key)>.7&&bank.every(b=>b[key].size))break;
                const cue=focus(block,key);
                const style="Amiga tracker, "+(key==="lead"?"melodic theme variation, answering phrase":"moving bass, chord roots and passing tones")+", 4/4, "+Math.round(group[0][1].bpm)+" BPM";
                const progress=t=>report("POS "+group[0][0]+" / "+(key==="lead"?"Melody":"Bass")+" "+(attempt+1)+"/3 · "+t);
                progress("YuE2");
                const suffix=await plan(planner,style,(seed+cache.size*3+attempt)>>>0,progress,signal,cue.complete,cue.prefix);
                signal.throwIfAborted();
                let lines;
                try{lines=group.map((_,i)=>cue.read(suffix,i));}catch{continue;}
                const score=lines.reduce((sum,line,i)=>sum+voiceFit(group[i][1],key,line),0)/group.length;
                const better=score>rating(key);
                lines.forEach((line,i)=>{
                    const b=bank[i];
                    b.candidates.push({key,line,score});
                    if((better||!b[key].size)&&voiceFit(group[i][1],key,line))b[key]=line;
                });
            }
            cache.set(block.abc,bank);
        }
        group.forEach(([p,s],i)=>{
            const b=cache.get(block.abc)[i];
            if(!b.lead.size&&!b.extra.size)return;
            const theme=JSON.stringify([s.grid,sounding(s.melody).slice(0,4),s.harmony.slice(0,s.grid)]);
            const lead=new Map(b.lead);
            if(lead.size&&sounding(s.melody).length>=4){
                if(themes.has(theme)){
                    for(const r of lead.keys())if(r<s.grid*2)lead.delete(r);
                    for(const [r,n] of themes.get(theme))if(r<s.grid*2)lead.set(r,n);
                }else themes.set(theme,lead);
            }
            answers.set(p,{...b,lead});
        });
    }
    if(!answers.size)throw Error("No usable YuE2 phrase / New Take or change Range");
    return {answers,seed};
}
