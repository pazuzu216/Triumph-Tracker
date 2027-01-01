import {parseScore} from "./composer.mjs";

// A source is four complete bars in each voice. Preserve notation and ties
// while collecting complete groups across YuE2 voice blocks.
export function groups(text){
    const voices={Vocal:[],Ins:[]};
    let voice="Vocal";
    for(let line of text.split(/\r?\n/)){
        line=line.split("%")[0].trim();
        if(line.startsWith("V:"))voice=line.slice(2).trim().split(/\s/)[0];
        if(!line||/^[a-z]:/i.test(line)||!Object.hasOwn(voices,voice))continue;
        for(const bar of line.replace(/\|\]$/,"|").split("|").map(s=>s.trim()).filter(Boolean)){
            const rest=/^Z(\d*)$/.exec(bar);
            if(rest)voices[voice].push(...Array(Math.min(400,Number(rest[1]||1))).fill("Z"));
            else voices[voice].push(bar);
        }
    }
    const {Vocal,Ins}=voices;
    const count=Math.min(...[Vocal,Ins].filter(v=>v.length).map(v=>v.length),400);
    const list=[];
    for(let i=0;i+4<=count;i+=4){
        list.push(Object.entries(voices).map(([name,bars])=>
            "V: "+name+"\n"+(bars.length?bars.slice(i,i+4).join("|"):"Z4")+"|\n").join(""));
    }
    return list;
}

export function hookPosition(parts){
    return parts.find(p=>p.section==="Chorus")||parts.find(p=>p.section==="Verse")||parts[0];
}

export function phrasePlan(parts,mode,high=false){
    const keys=[],sections=[],map=[];
    for(const part of parts){
        // Keep the chorus recognizable, develop verse and bridge on the first return and every other return after it.
        const develop=high && ["Verse","Bridge"].includes(part.section);
        const key=mode==="Fresh"?part.index:part.section+(develop?Math.ceil((part.repeat||0)/2):"");
        if(!keys.includes(key)){keys.push(key);sections.push(part.section);}
        map[part.index]=keys.indexOf(key);
    }
    return {sections,map};
}

export function phrasePenalty(part,accepted){
    const notes=[...part.lead.values()].filter(n=>n!=null);
    const same=Math.max(0,...accepted.map(prev=>similarity(prev,part)));
    const frequencies=new Map();
    for(const n of notes)frequencies.set(n,1+(frequencies.get(n)||0));
    const monotone=notes.length>=6 && (frequencies.size<3 || Math.max(...frequencies.values())/notes.length>.66);
    const loop=notes.length>=6 && Array.from({length:32},(_,r)=>part.lead.get(r)===part.lead.get(r+32)).every(Boolean);
    const progression=p=>[...p.chords].map(([r,c])=>[r,c.root,c.fx].join(":")).join(",");
    const repeated=part.chords.size>=3 && accepted.some(prev=>progression(prev)===progression(part));
    return (same>=.9?2:0)+Number(monotone)+Number(loop)+Number(repeated)+same;
}

// Preserve the first two bars of both voices when a verse returns.
function answer(first,second,header){
    const lines=first.split("\n"),reply=second.split("\n");
    if(lines.some(line=>line.split("|")[1]?.endsWith("-")))return second;
    // YuE2 may move the lead from Ins to Vocal. Match the voices before
    // joining the two halves so the returning hook stays on CH1.
    if(parseScore(header+first,true).voice!==parseScore(header+second,true).voice)
        [reply[1],reply[3]]=[reply[3],reply[1]];
    return reply.map((line,i)=>{
        if(!line.includes("|") || !lines[i]?.includes("|"))return line;
        const opening=lines[i].split("|").slice(0,2);
        return opening.concat(line.split("|").slice(2)).join("|");
    }).join("\n");
}

export async function extendSong(abc,parts,mode,seed,generate,signal,high=false,hook=false){
    const {sections,map}=phrasePlan(parts,mode,high);
    const header=(abc.match(/^[XMLQTK]:.*$/gm)||[]).join("\n")+"\n";
    const chunks=groups(abc).slice(0,sections.length);
    const valid=block=>{
        try{return !parseScore(header+block,true).silent;}catch{return false;}
    };
    if(!chunks.length||!chunks.every(valid))return {abc,notice:"Short source / local variations"};
    const anchor=chunks[0];
    const hookNotes=hook?[...parseScore(header+anchor,true).lead].filter(([,n])=>n!=null).slice(0,5):[];
    const motif=hookNotes.map(([r,n])=>["C","C#","D","Eb","E","F","F#","G","Ab","A","Bb","B"][(n%12+12)%12]+"@"+r).join(" ");
    const hookIndex=hook?map[hookPosition(parts).index]:-1;
    const original=hook?[]:chunks.splice(high?1:chunks.length);
    if(hook)chunks.length=0;
    const assignment=chunks.map((_,i)=>i);
    let missing=0,retries=0;
    const accepted=high && !hook?[parseScore(header+anchor,true)]:[];
    function penalty(block){
        if(!block || !valid(block))return Infinity;
        return phrasePenalty(parseScore(header+block,true),accepted);
    }
    let verse;
    if(sections[0]==="Verse")verse=chunks[0];
    for(let i=chunks.length;i<sections.length;i++){
        signal.throwIfAborted();
        const fresh=mode==="Fresh";
        if(i===hookIndex){
            assignment[i]=chunks.length;
            chunks.push(anchor);
            if(high)accepted.push(parseScore(header+anchor,true));
            continue;
        }
        const pos=parts.findIndex(p=>map[p.index]===i);
        const previous=parts[pos-1];
        const prior=previous?.takeABC?groups(previous.takeABC)[0]:
            chunks[assignment[map[previous?.index]]]||chunks.at(-1)||anchor;
        const prev=parseScore(header+prior,true);
        const before=chunks.length>1?parseScore(header+chunks.at(-2),true):null;
        const rhythm=p=>[...p.lead].filter(([,v])=>v!=null).map(([r])=>r).join(",");
        const stuck=fresh && before && (similarity(prev,before)>=.9 || rhythm(prev)===rhythm(before));
        const direction=stuck?["syncopated upbeat, long held notes","sparse opening, rising answer","dotted rhythm and rests"][i%3]:"";
        const harmony=prior.match(/"[^"]+"/g)?.slice(-4).join(" ")||"";
        const memory=(prior!==anchor && (hook||!fresh||stuck)?anchor:"")+prior+
            (stuck?"% "+harmony+" "+direction+"\n":"");
        const prefix=header+memory+"% "+sections[i].toLowerCase()+"\nV: Vocal\n";
        async function request(retry){
            const next=(seed+Math.imul(i,0x9e3779b9)+(retry?0x51ed270b:0))>>>0;
            const contrast=high && sections[i]==="Bridge"?"contrasting bridge, sparse sustained melody, new chord progression":
                high && sections[i]==="Verse" && verse?"returning motif, different answer in bars three and four":direction;
            const role={Intro:"hint at",Verse:"answer",Bridge:"contrast with",Outro:"resolve",Chorus:"develop"};
            const cue=(hook?role[sections[i]]+" hook "+motif+", ":"")+(retry?"new chord progression, varied pitches, dotted rhythm and a clear cadence":contrast);
            const context=retry?header+memory+"% "+sections[i].toLowerCase()+" contrast\nV: Vocal\n":prefix;
            const suffix=await generate(context,sections[i],next,i+1,sections.length,cue);
            signal.throwIfAborted();
            return groups("V: Vocal\n"+suffix)[0];
        }
        let block=original[i-1]||await request(false);
        if(high && penalty(block)>=1){
            retries++;
            const alternative=await request(true);
            if(penalty(alternative)<penalty(block))block=alternative;
        }
        if(block && valid(block)){
            if(high && !fresh && sections[i]==="Verse"){
                if(verse){
                    const theme=answer(verse,block,header);
                    if(valid(theme) && penalty(theme)<2)block=theme;
                }else verse=block;
            }
            if(high)accepted.push(parseScore(header+block,true));
            assignment[i]=chunks.length;
            chunks.push(block);
        }else missing++;
    }
    const combined=header+(hook?"I:Triumph hook "+assignment[hookIndex]+"\n":"")+"I:Triumph phrases "+Array.from(map,i=>assignment[i]??(sections.length>=100?100:99)).join(",")+"\n"+chunks.join("");
    let parsed;
    try{parsed=parseScore(combined,true);}catch{return {abc,notice:"Short source / local variations"};}
    const distinct=new Set(parsed.parts.map(p=>JSON.stringify([...p.lead]))).size;
    return {abc:combined,notice:distinct+"/"+sections.length+" unique phrases"+(retries?" / "+retries+" phrase retries":"")+(missing?" / "+missing+" local variations":"")};
}

export function riffABC({lead},tempo){
    let text="X:1\nT:\nM:4/4\nL:1/16\nQ:1/4="+tempo+"\nK:C\nV: Vocal\nZ4|\nV: Ins\n";
    let pitch=null;
    const accidentals=new Set();
    for(let r=0;r<64;){
        if(lead.has(r))pitch=lead.get(r);
        let end=r+1;
        while(end%16 && !lead.has(end))end++;
        const note=["=C","^C","=D","^D","=E","=F","^F","=G","^G","=A","^A","=B"][(pitch+12)%12];
        if(r%16===0)accidentals.clear();
        let token=pitch==null?"z":pitch<0?note+",":pitch>=12?note.toLowerCase():note;
        if(token[0]==="^")accidentals.add(token.slice(1));
        else if(token[0]==="=" && !accidentals.delete(token.slice(1)))token=token.slice(1);
        text+=token+(end-r===1?"":end-r);
        if(end%16===0){
            if(end<64 && pitch!=null && !lead.has(end))text+="-";
            text+="|";
        }
        r=end;
    }
    return text+"\n";
}

export function contextFor(abc,first,last,section){
    const blocks=groups(abc);
    const header=(abc.match(/^[XMLQTK]:.*$/gm)||[]).join("\n")+"\n";
    return header+(first!==last?blocks[first]||"":"")+(blocks[last]||blocks[0])+"% "+section.toLowerCase()+"\nV: Vocal\n";
}

export function fromSuffix(abc,suffix){
    const block=groups("V: Vocal\n"+suffix)[0];
    if(!block)throw Error("Incomplete YuE2 phrase / try again");
    const result=(abc.match(/^[XMLQTK]:.*$/gm)||[]).join("\n")+"\nI:Triumph YuE2\n"+block;
    parseScore(result,true);
    return result;
}

// Compare onset/pitch pairs and the relative contour at the same rows.
export function similarity(a,b){
    const notes=p=>[...p.lead].filter(([,n])=>n!=null);
    const x=notes(a),y=notes(b);
    if(!x.length||!y.length)return 0;
    let same=0,shape=0;
    const steps=new Map(y.map(([r,n],i)=>[r,i?n-y[i-1][1]:0]));
    x.forEach(([r,n],i)=>{
        if(b.lead.get(r)===n)same++;
        if(steps.get(r)===(i?n-x[i-1][1]:0))shape++;
    });
    return 2*Math.max(same,shape)/(x.length+y.length);
}

export function collisions(score,parts){
    const seen=[],warnings=[];
    for(const [i,p] of parts.entries()){
        const source=p.override || score.parts?.[score.phraseMap?.[p.index]??p.index];
        if(!source)continue;
        const match=seen.find(s=>s.source!==source && similarity(source,s.source)>=.9);
        if(match)warnings.push("P"+match.i+"/P"+i);
        if(!seen.some(s=>s.source===source))seen.push({source,i});
    }
    return warnings.length?"Similar "+warnings.slice(0,4).join(", ")+" / ":"";
}
