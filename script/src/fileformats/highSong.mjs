import {parseScore,recoverScore} from "./composer.mjs";
import {harmony,chordTone} from "./arranger.mjs";
import {groups,hookPosition,similarity} from "./songPhrases.mjs";
import {variety} from "./composerQuality.mjs";

// Keep the user's seed stable. The queue advances by a different stride.
export function takeSeed(seed,pos,attempt){
    return (seed+Math.imul(pos,0x85ebca6b)+Math.imul(attempt,0x51ed270b))>>>0;
}
export function chordsAt(labels,pos){
    return labels.length?Array.from({length:4},(_,i)=>labels[(4*pos+i)%labels.length]):[];
}

const notes=part=>[...part.lead].filter(([,n])=>n!=null);
function contour(events){
    return events.slice(1).map(([r,n],i)=>Math.sign(n-events[i][1])+":"+(r-events[i][0]));
}
function motifs(part){
    const steps=contour(notes(part));
    return steps.slice(1).map((step,i)=>steps[i]+" "+step);
}

// Score the four bars that will actually play, including held notes across
// chord changes. Short unaccented passing notes are free.
export function assessPhrase(part,{labels=[],previous,reference,section,answer=false,ending,style}={}){
    const events=notes(part),reasons=[];
    const stats=variety(part);
    if(stats.weak && !(labels.length && stats.reason==="check chords"))reasons.push(stats.reason);
    const first=events[0]?.[1],last=events.at(-1)?.[1];
    const prior=previous && notes(previous).at(-1)?.[1];
    const bars=Array.from({length:4},(_,i)=>events.filter(([r])=>r>>4===i));
    const masks=bars.map(bar=>bar.map(([r])=>r%16).join(","));
    const left=events.filter(([r])=>r<32),right=events.filter(([r])=>r>=32);
    const shape=motifs(part),theme=new Set(reference?motifs(reference):motifs({lead:new Map(left)}));
    const related=motifs({lead:new Map(right)}).some(v=>theme.has(v));
    const exact=Array.from({length:32},(_,i)=>part.lead.get(i)===part.lead.get(i+32)).every(Boolean);
    const sparse=style==="Ambient"||["Intro","Bridge","Outro"].includes(section);
    if(!sparse && (!left.length || !right.length))reasons.push("missing answer");
    if(exact && events.length>=6)reasons.push("copied halves");
    if(previous && !answer && similarity(previous,part)>=.76)reasons.push("copied previous phrase");
    if(reference && reference!==previous && !answer && similarity(reference,part)>=.76)
        reasons.push("copied theme");
    if(answer && reference && similarity(reference,part)>.85)reasons.push("weak answer");
    if(bars.some(bar=>bar.length>=6 && new Set(bar.map(([,n])=>n)).size===1))
        reasons.push("single pitch run");
    if(!sparse && events.length>=24 && new Set(masks).size===1 && ![...part.lead.values()].includes(null))
        reasons.push("no rhythmic contrast");
    let pitch,chord,fit=0,weight=0,held=0,breath=0,tension=0,resolved=0;
    for(let r=0;r<64;r++){
        if(labels.length)chord=harmony(labels[r>>4]);
        else chord=part.chords.get(r)||chord;
        if(part.lead.has(r))pitch=part.lead.get(r);
        if(pitch==null){breath++;held=0;continue;}
        if(!chord)continue;
        if(chordTone(pitch,chord)){
            if(held>=2)resolved++;
            held=0;
            fit+=r%4?1:2;
        }else if(++held===6)tension++;
        weight+=r%4?1:2;
    }
    if(weight>=16 && fit/weight<.44 && tension>resolved)reasons.push("sustained clash");
    const landing=chord && last!=null && chordTone(last,chord);
    if(ending==="Resolve" && chord && !landing)reasons.push("unresolved ending");
    if(answer && !right.length)reasons.push("empty answer");
    const rank=50-20*reasons.length+(weight?15*fit/weight:7)+(landing?5:0)+
        (related&&!exact?6:0)+(breath?3:0)+Math.min(4,new Set(masks).size)+
        (prior!=null && Math.abs(first-prior)>12?-5:0)+Math.min(4,new Set(shape).size)+Math.min(3,resolved);
    return {rank,reasons,fit:weight?fit/weight:null,related,landing,breath};
}

function joinAnswer(first,reply,header){
    const a=first.split("\n"),b=reply.split("\n");
    const lead=parseScore(header+first,true).voice;
    if(parseScore(header+reply,true).voice!==lead)[b[1],b[3]]=[b[3],b[1]];
    for(const row of [1,3]){
        const opening=a[row].split("|").slice(0,2);
        // Keep the duration of the last note even if the new answer starts on another pitch.
        opening[1]=opening[1].replace(/-$/,"");
        b[row]=opening.concat(b[row].split("|").slice(2)).join("|");
    }
    const block=b.join("\n");
    const before=parseScore(header+first,true),after=parseScore(header+block,true);
    if(Array.from({length:32},(_,r)=>before.lead.get(r)!==after.lead.get(r)).some(Boolean))return;
    return block;
}

const roles={
    Intro:"hint at the motif, leave space for an entrance",
    Verse:"singable question, stepwise reply with a breath",
    Chorus:"memorable four bar hook with a clear rhythmic identity",
    Bridge:"contrast the main motif with sustained notes and a new rhythm",
    Outro:"recall the opening motif"
};
const endings={Fade:"leave a sustained last chord for a fade",Resolve:"land on the tonic and hold",Loop:"lead back to the opening beat"};
const head=abc=>(abc.match(/^[XMLQTK]:.*$/gm)||[]).join("\n")+"\n";
const marker="I:Triumph high ";
export function highInfo(abc){
    const data=abc?.match(/^I:Triumph high (.+)$/m)?.[1];
    if(!data)return;
    const value=JSON.parse(data);
    if(value?.version===1 && Number.isInteger(value.seed) && value.seed>=0 && value.seed<=0xffffffff &&
        Array.isArray(value.takes) && value.takes.length<=100 && value.takes.every(t=>Number.isInteger(t?.pos) &&
            (!t.rejected||Array.isArray(t.rejected)) && (!t.reasons||Array.isArray(t.reasons))))return value;
    throw Error("Invalid High Song metadata");
}

export async function highSong({parts,theme,chosen,seed,mode,evolve,labels,style,ending,tempo,generate,signal}){
    const hook=hookPosition(parts),hookPos=parts.indexOf(hook);
    const chorus=parts.filter(p=>p.section==="Chorus");
    const returns=new Set([chorus[1],chorus.at(-1)].filter(p=>p && p!==chorus[0]));
    const chunks=[],sources=[],map=[],used=new Map(),takes=[],changes=[];
    let header,anchor,previous,firstVerse;
    const order=theme?[hook]:parts;
    const chosenBlock=chosen && groups(chosen.abc)[0];
    if(chosenBlock)header=head(chosen.abc);
    for(const [i,part] of order.entries()){
        signal.throwIfAborted();
        const pos=theme?hookPos:i;
        // Duplicate in Order intentionally shares one source and must never
        // replace the chosen chorus with its own newly generated answer.
        if(!theme && map[part.index]!==undefined){
            previous=map[part.index];
            if(part===hook)anchor=previous;
            continue;
        }
        const section=theme?"Chorus":part.section;
        const next=parts[pos+1]?.section;
        const chords=chordsAt(labels,pos);
        const isHook=part===hook;
        const returning=section==="Chorus" && !isHook;
        const reply=returning && evolve && returns.has(part);
        const isEnd=!theme && pos===parts.length-1;
        const sectionKey=section+":"+Math.ceil((part.repeat||0)/2)+":"+chords.join(",");
        const reusable=mode==="Themes" && ["Verse","Bridge"].includes(section) && !isEnd;
        let id=returning && !reply?anchor:reusable?used.get(sectionKey):undefined;
        if(id===undefined){
            let best,tries=0;
            const rejected=[];
            if(isHook && chosenBlock){
                const selected=highInfo(chosen.abc)?.takes[0];
                best={block:chosenBlock,header,seed:selected?.seed??seed,selected:true,reasons:selected?.reasons||[]};
            }else{
                const ref=anchor??firstVerse??0;
                const reference=sources[ref];
                const motif=chosenBlock && anchor===undefined?parseScore(header+chosenBlock,true):reference;
                const memory=chunks[ref]||chosenBlock;
                const prior=chunks[previous];
                const answer=reply || (reusable && section==="Verse" && firstVerse!==undefined);
                const opening=answer?chunks[reply?anchor:firstVerse]:null;
                const cue=[roles[section],answer?"repeat bars 1 and 2, compose a new answer for bars 3 and 4":"",
                    next?"lead into "+next:"",isEnd?endings[ending]:"",
                    chords.length?"play over "+chords.join(" ")+" then "+labels[(4*pos+4)%labels.length]:"",
                    motif?"motif (pitch@row) "+notes(motif).slice(0,5).map(([r,n])=>n+"@"+r).join(" "):""].filter(Boolean);
                for(let attempt=0;attempt<3;attempt++){
                    signal.throwIfAborted();
                    const value=takeSeed(seed,theme?0:pos,attempt);
                    // A literal copy is often caused by the model continuing
                    // a repeated ABC block. On retries shorten the history,
                    // retaining the previous cadence and the motif cue.
                    const tail=prior && attempt?prior.split("\n").map(line=>line.includes("|")?
                        line.split("|").slice(attempt===1?2:3).join("|"):line).join("\n"):prior;
                    const prefix=header?header+(!attempt && memory && memory!==prior?memory:"")+(tail||"")+
                        "% "+section.toLowerCase()+(chords.length?" "+chords.join(" "):"")+"\nV: Vocal\n":"";
                    const retry=attempt?(best?.reasons.join(", ")||(answer?"unchanged answer":"incomplete bars")):"";
                    if(attempt)rejected.push(retry||"unchanged answer");
                    const text=await generate({prefix,seed:value,section,pos,attempt:++tries,total:order.length,
                        chords,cue:cue.concat(retry?["avoid "+retry,attempt===1?"vary the rhythmic answer":"shorter motif, pause and cadence"]:[]).join(", ")});
                    signal.throwIfAborted();
                    try{
                        let abc=prefix?header+"V: Vocal\n"+text:text;
                        let block=groups(abc)[0],recovered=false;
                        if(!block && !prefix){
                            abc=recoverScore(abc).abc;block=groups(abc)[0];recovered=true;
                        }
                        if(!block)continue;
                        const h=header||head(abc);
                        if(opening)block=joinAnswer(opening,block,h);
                        if(!block)continue;
                        const parsed=parseScore(h+block,true);
                        const rating=assessPhrase(parsed,{section,reference:motif,previous:sources[previous],
                            labels:chords,style,answer,ending:isEnd?ending:null});
                        if(recovered){rating.reasons.push("recovered bars");rating.rank-=40;}
                        if(answer){
                            const tail=p=>JSON.stringify([...p.lead].filter(([r])=>r>=32));
                            if((reply?[anchor,...changes]:[firstVerse]).some(index=>tail(parsed)===tail(sources[index])) ||
                                !notes(parsed).some(([r])=>r>=32))continue;
                        }
                        if(!best || rating.rank>best.rank || !rating.reasons.length)
                            best={block,header:h,seed:value,...rating};
                        if(!rating.reasons.length)break;
                    }catch{ /* An invalid model bar cannot win. */ }
                }
            }
            if(best){
                header=best.header.replace(/^Q:.*$/m,"Q:1/4="+tempo);
                if(!/^Q:/m.test(header))header="Q:1/4="+tempo+"\n"+header;
                if(best.selected && chunks.includes(best.block))id=chunks.indexOf(best.block);
                else{
                    id=chunks.length;
                    chunks.push(best.block);
                    sources.push(parseScore(header+best.block,true));
                }
                if(reply)changes.push(id);
            }else{
                if(!chunks.length && !chosenBlock)throw Error("No playable score / Retry");
                if(!chunks.length){
                    chunks.push(chosenBlock);
                    sources.push(parseScore(header+chosenBlock,true));
                }
                id=returning?anchor:(used.get(sectionKey)??(section==="Verse"?firstVerse:undefined)??previous??0);
            }
            takes.push({pos,tries,seed:best?.seed,kind:!best?"reuse":best.selected?"selected":reply?"answer":"phrase",
                reasons:best?.reasons,rejected});
            if(reusable)used.set(sectionKey,id);
        }
        if(isHook)anchor=id;
        if(section==="Verse" && firstVerse===undefined)firstVerse=id;
        map[theme?0:part.index]=id;
        previous=id;
    }
    // Keep the assessment tied to the actual position and chord sequence.
    // A planned return is evaluated once, not as another copied phrase.
    const grades=takes.map(t=>{
        if(t.kind==="reuse")return 0;
        const pos=t.pos,part=parts[pos],id=map[theme?0:part.index];
        const grade=assessPhrase(sources[id],{section:theme?"Chorus":part.section,
            labels:chordsAt(labels,pos),style,answer:t.kind==="answer",reference:t.kind==="answer"?sources[anchor]:null});
        return Math.max(0,Math.min(100,Math.round(grade.rank*1.16)));
    });
    const rank=Math.round(grades.reduce((s,v)=>s+v,0)/grades.length);
    const info={version:1,seed,takes,rank,arrangement:"B"};
    const abc=header+marker+JSON.stringify(info)+"\nI:Triumph hook "+anchor+"\nI:Triumph phrases "+
        Array.from(map,n=>n??0).join(",")+"\n"+chunks.join("");
    const parsed=parseScore(abc,true);
    const retries=takes.reduce((n,t)=>n+Math.max(0,t.tries-1),0);
    const notice=chunks.length+" phrases / "+retries+" retries / "+changes.length+" chorus answers"+
        (takes.some(t=>t.kind==="reuse")?" / incomplete: reused phrase":"");
    return {text:abc,seed,notice,rank,attempts:takes.reduce((n,t)=>n+t.tries,0),stats:variety(parsed),long:!theme};
}
