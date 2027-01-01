import {collisions} from "./songPhrases.mjs";
import {parseScore,recoverScore,periods} from "./composer.mjs";
import {chordTone} from "./arranger.mjs";

export function variety(score,limit=100){
    const bars=[],rhythms=new Set(),phrases=new Set(),counts=new Map();
    let dense=0,run=0,longest=0,repeats=0,intervals=0;
    let strong=0,matched=0,leaps=0;
    for(const part of (score.parts||[score]).slice(0,limit)){
        const phrase=[];
        let chord,last;
        for(let r=0;r<64;r++){
            chord=part.chords.get(r)||chord;
            if(!part.lead.has(r))continue;
            const pitch=part.lead.get(r);
            if(pitch!=null && last!=null && Math.abs(pitch-last)>12)leaps++;
            last=pitch;
            // A cover may begin with a pickup or a partial bar. Its strong
            // beats follow the recording, even across a MOD pattern boundary.
            const beatRow=part.rows?.[r]?.step??r;
            if(!chord||pitch==null||beatRow%4)continue;
            strong++;
            if(chordTone(pitch,chord))matched++;
        }
        for(let start=0;start<64;start+=16){
            const notes=[...part.lead].filter(([r])=>r>=start&&r<start+16);
            const key=notes.map(([r,n])=>r%16+":"+n).join(",");
            phrase.push(key);
            if(!notes.some(([,n])=>n!==null))continue;
            bars.push(key);
            const tones=notes.filter(([,n])=>n!==null).map(([,n])=>n);
            if(tones.length>=13)dense++;
            intervals+=tones.length-1;
            repeats+=tones.filter((n,i)=>i && n===tones[i-1]).length;
            run=bars.at(-2)===key?run+1:1;
            longest=Math.max(longest,run);
            counts.set(key,(counts.get(key)||0)+1);
            rhythms.add(notes.map(([r,n])=>(n===null?"z":"n")+r%16).join(","));
        }
        phrases.add(phrase.join("|"));
    }
    const loop=bars.length>=6 && bars.slice(2).every((bar,i)=>bar===bars[i]);
    const monotone=intervals>=12 && repeats>intervals*.5;
    const repetitive=counts.size<2 || longest>=4 || loop || monotone || Math.max(...counts.values())>bars.length*.75;
    const crowded=dense>bars.length*.75;
    const clashes=strong>=6 && matched*3<strong;
    const jumps=leaps>=4 && leaps*3>intervals;
    const uniform=bars.length>=6 && rhythms.size===1 && intervals>=bars.length*3;
    const weak=repetitive||crowded||clashes||jumps||uniform;
    return {weak,reason:repetitive?"repetitive":crowded?"dense lead":clashes?"check chords":jumps?"wide leaps":uniform?"same rhythm":"",
        rhythms:rhythms.size,matched,strong,leaps,
        unique:counts.size,total:bars.length,
        rank:Number(!weak)*100000+phrases.size*1000+counts.size*10+rhythms.size*20-dense*5-longest
            -leaps*4+(strong?matched/strong:0)*30};
}

export async function chooseScore(generate,seed,signal,limit=100,maxAttempts=3){
    let best;
    for(let i=0;i<maxAttempts;i++){
        signal.throwIfAborted();
        const next=(seed+i*0x9e3779b9)>>>0;
        const text=await generate(next,i+1);
        signal.throwIfAborted();
        let abc=text,parsed,notice="";
        try{parsed=parseScore(text,true);}
        catch{
            try{
                ({abc,notice}=recoverScore(text));
                parsed=parseScore(abc,true);
            }catch{continue;}
        }
        const stats=variety(parsed,limit);
        const rank=stats.rank+(notice?0:1000000);
        if(!best||rank>best.rank)best={abc,seed:next,rank,notice,stats};
        best.attempts=i+1;
        if(!stats.weak&&!notice)break;
    }
    if(!best)throw Error("No playable score / Retry");
    return best;
}

// Use the attack and the instrument's own sample volume, never rewrite PCM.
export function kitVolume(data,volume,role,style){
    const samples=data.slice(0,1600);
    const rms=Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length);
    if(!rms)return volume;
    const target=[-12,-14,style==="Ambient"?-14:style==="Melodic Techno"?-7:-9,-10,-16,-17][role];
    return Math.round(Math.min(64,volume*1.5,Math.max(volume*.5,64*10**(target/20)/rms)));
}

export function rhythmReport(patterns,parts){
    let last,begin=0,longest=0,at=0;
    const masks=new Set(),bass=new Set(),drums=new Set();
    for(const [i,pattern] of patterns.entries()){
        const mask=c=>pattern.map(row=>row[c]?.period?1:0).join("");
        bass.add(mask(1));drums.add(mask(2));
        const m=mask(0);
        if(m.includes("1"))masks.add(m);
        if(m!==last||!m.includes("1")||parts[i]?.index===parts[i-1]?.index)begin=i;
        if(i-begin+1>longest){longest=i-begin+1;at=begin;}
        last=m;
    }
    return "CH1 beats "+masks.size+" / Bass "+bass.size+" / Drums "+drums.size+
        (longest>=3?" / Same rhythm P"+at+"-"+(at+longest-1):"");
}

export function review(patterns,score,instruments,enabled,parts=[]){
    const stats=variety(score);
    const flags=new Set();
    patterns.forEach((pattern,pos)=>{
        const pitches=[];
        const item=parts[pos];
        if(item && pos)enabled.forEach((on,ch)=>{
            const source=score.parts?.[score.phraseMap?.[item.index]??item.index];
            const silent=(item.mute & (1<<ch)) || (item.section==="Bridge" && ch===3 && source?.extra.get(0)==null);
            const cell=pattern[0][ch];
            if(on && silent && !(cell?.effect===12 && cell.param===0))
                flags.add("Transition P"+pos+" R0 CH"+(ch+1));
        });
        pattern.forEach((row,r)=>row.forEach((cell,ch)=>{
            if(!enabled[ch]||!cell)return;
            const at=" P"+pos+" R"+r+" CH"+(ch+1);
            if(cell.period){
                pitches[ch]=periods.indexOf(cell.period);
                if(pitches[ch]<0)flags.add("Range"+at);
            }
            if(cell.effect===0&&cell.param&&pitches[ch]+Math.max(cell.param&15,cell.param>>4)>35)
                flags.add("Chord"+at);
            if(cell.instrument){
                const sample=instruments[cell.instrument]?.sample;
                if(!sample?.length||!sample.volume||sample.volume>64)flags.add("Level"+at);
                else if(sample.loop?.enabled && sample.loop.start+sample.loop.length>sample.length)
                    flags.add("Loop"+at);
            }
        }));
    });
    return "MOD "+patterns.length+"×64 · Melody "+stats.unique+"/"+stats.total+
        (stats.weak?" "+stats.reason:"")+" · Rhythms "+stats.rhythms+
        (stats.strong?" · Chord tones "+stats.matched+"/"+stats.strong:"")+
        " · "+collisions(score,parts)+(flags.size?[...flags].slice(0,3).join(" / "):"Range, levels, transitions, loops OK")+" / "+rhythmReport(patterns,parts);
}


// A transparent comparison aid, not a prediction of personal taste.
export function seedRank(abc){
    try{
        const score=parseScore(abc);
        const stats=variety(score);
        const diversity=stats.unique/Math.max(1,stats.total);
        const rhythm=Math.min(1,stats.rhythms/Math.max(2,stats.total/3));
        const fit=stats.strong?stats.matched/stats.strong:.5;
        return Math.round(35*diversity+25*rhythm+25*fit+15*Number(!stats.weak));
    }catch{return null;}
}

export function favorites(entries){
    const saved=entries.filter(e=>e.favorite && e.buffer);
    if(!saved.length)return null;
    function mode(values){
        const counts=new Map();
        for(const v of values)if(v)counts.set(v,(counts.get(v)||0)+1);
        return [...counts].sort((a,b)=>b[1]-a[1])[0]?.[0];
    }
    return {names:Array.from({length:6},(_,i)=>mode(saved.map(e=>e.kitNames?.[i]))||null),
        phrases:mode(saved.map(e=>e.settings?.phrases)),
        energy:mode(saved.map(e=>e.settings?.soundOptions?.energy)),count:saved.length};
}
