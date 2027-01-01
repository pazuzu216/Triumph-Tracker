import {analyseParts,voiceMap} from "./polishSource.mjs";
import {bassHz} from "./music.mjs";
import {periods} from "./composer.mjs";
import {inferChord} from "./arranger.mjs";

export const roles=["Melody","Bass","Drums","Harmony"];
const pc=n=>(n+120)%12;
const names="C Db D Eb E F F# G Ab A Bb B".split(" ");
const scaleOf=root=>[0,2,4,5,7,9,11].map(n=>pc(n+root));

// Track sounding notes across order boundaries. A later effect can pin an
// earlier attack, even when that attack is outside the requested position.
export function inspectMod(rows,instruments){
    const slots=[],active=[],parts=new Map(),usage=new Map();
    for(const {position:p,row:r,pattern,duration,speed} of rows){
        if(!parts.has(p))parts.set(p,{pattern,events:[],arps:[],seen:new Set(),bpm:Math.round(15/duration)});
        const part=parts.get(p);
        const repeated=part.seen.has(r);
        part.seen.add(r);
        pattern[r].forEach((n,c)=>{
            const slide=n.effect===3||n.effect===5;
            if(active[c] && (slide || !n.period && (n.instrument||n.effect||n.param))){
                active[c].dependent=true;
                active[c].safe=false;
                if(slide||n.effect||n.instrument)active[c].pinArp=true;
            }
            if(n.instrument)slots[c]=n.instrument;
            if(slide){part.pinned=(part.pinned||0)+1;return;}
            // A ProTracker 0xy can use the sounding period from an earlier
            // row. Keep it as harmonic context even on a locked channel.
            if(!n.effect&&n.param&&n.param>>4&&(n.param&15)){
                const base=n.period?periods.indexOf(n.period)-12:active[c]?.pitch;
                if(base>=-12)part.arps.push({r,c,i:slots[c],tones:[base,base+(n.param>>4),base+(n.param&15)].map(pc)});
            }
            if(!n.period)return;
            const i=slots[c],pitch=periods.indexOf(n.period)-12;
            if(active[c])active[c].reset=!!n.instrument;
            const e={r,c,i,pitch,baked:/chord|major|minor|(?:maj|min)7/i.test(instruments[i]?.name||""),anchor:/kick|bass[ _-]*dr|snare|clap/i.test(instruments[i]?.name||""),time:duration,speed,safe:!!instruments[i]?.sample?.length && pitch>=-12 && !n.effect&&!n.param};
            if(repeated){
                part.loop=true;
                const original=part.events.find(a=>a.c===c&&a.r===r);
                if(original)original.safe=false;
                active[c]=original;
                return;
            }
            active[c]=e;
            part.events.push(e);
            if(i){
                if(!usage.has(i))usage.set(i,[]);
                usage.get(i).push(e);
            }
        });
    }
    // Last voices can feed a restart or a backwards jump.
    for(const e of active)if(e)e.safe=false;
    const guesses={};
    for(const [i,events] of usage){
        const {name="",sample}=instruments[i]||{};
        const unique=new Set(events.map(e=>e.pitch)).size;
        const mean=events.reduce((s,e)=>s+e.pitch,0)/events.length;
        guesses[i]=!sample?.length?"Locked":/kick|bass[ _-]*dr|snare|drum|hi[ -]?hat|closed|\bhat|clap|tom\b|cymbal|percussion/i.test(name)?"Drums":
            /bass/i.test(name)?"Bass":/lead|melody|flute|piano/i.test(name)?"Melody":/chord|pad|arp|string|:str\d/i.test(name)?"Harmony":
            unique<=2 && !sample.loop?.enabled && sample.length<12000?"Drums":mean<0||sample.loop?.enabled&&sample.data&&bassHz(sample)*2**(mean/12)<100?"Bass":"Melody";
    }
    const grid=analyseParts(parts,instruments,guesses);
    return {parts,guesses,grid};
}

export function phrase(part,assignment,locked,mode,blocked=new Set(),grid=4){
    const events=part.events.map(e=>{
        const role=(assignment.auto?.has(e.i)&&e.autoRole)||assignment[e.i]||"Locked";
        const arp=part.arps.some(a=>a.c===e.c&&a.r===e.r);
        return {...e,role:arp&&role!=="Locked"&&role!=="Drums"&&assignment.auto?.has(e.i)?"Harmony":role};
    });
    const melody=voiceMap(part,events,"Melody"),bass=voiceMap(part,events,"Bass");
    const hits=Array(grid).fill(0);
    for(const e of events)if(e.anchor&&e.role==="Drums")hits[e.r%grid]++;
    const phase=hits.indexOf(Math.max(...hits));
    const lead=new Map();
    const tonal=events.filter(e=>!e.echo&&e.pitch>=-12&&e.role!=="Drums");
    for(const e of [...(tonal.length?tonal:events),...tonal.filter(e=>e.role==="Melody")])
        if(e.pitch>=-12)lead.set(e.r,e.pitch+e.offset);
    const inversions=[];
    if(!part.loop&&!blocked.has("Harmony")&&["Full Polish","Harmony"].includes(mode)){
        for(const e of events){
            if(e.role!=="Harmony"||e.baked||locked.has(e.c)||!e.reset||e.pinArp||e.pitch< -12||!part.pattern[e.r][e.c].instrument)continue;
            const next=events.find(x=>x.c===e.c&&x.r>e.r);
            if(!next)continue;
            const chain=part.arps.filter(a=>a.c===e.c&&a.r>=e.r&&a.r<next.r);
            if(!chain.length||chain[0].r!==e.r||new Set(chain[0].tones).size!==3)continue;
            if(chain.some(a=>a.tones.join()!==chain[0].tones.join()))continue;
            if(part.pattern.slice(e.r,next.r).some((row,k)=>row[e.c].param&&!chain.some(a=>a.r===e.r+k)))continue;
            inversions.push({e,chain});
        }
    }
    const harmony=[];
    for(const a of part.arps||[]){
        if(assignment[a.i]==="Drums"||new Set(a.tones).size!==3)continue;
        // Use the latest explicit chord in this beat, not a guessed key
        // across a modulation or a new attack on the arpeggio channel.
        for(let row=a.r;row<Math.ceil((a.r+1)/grid)*grid;row++){
            if(row>a.r&&events.some(e=>e.r===row&&e.c===a.c))break;
            harmony[row]=a.tones;
        }
    }
    const score=root=>[...lead.values()].reduce((s,n)=>s+(scaleOf(root).includes(pc(n))?4:0)+(pc(n)===root),0);
    const root=names.map((_,i)=>i).sort((a,b)=>score(b)-score(a))[0];
    const scale=scaleOf(root),chords=[0,16,32,48].map(r=>inferChord(lead,r,scale));
    const targets=events.filter(e=>!part.loop&&e.safe&&!e.echo&&!e.echoes?.some(x=>locked.has(x.c))&&!locked.has(e.c)&&!blocked.has(e.role)&&roles.includes(e.role)&&
        (mode==="Full Polish"||mode===e.role||mode==="Arrangement"&&e.r%(grid*4)>=grid*3));
    const guide=harmony.flatMap((tones,r)=>tones&&tones.join()!==harmony[r-1]?.join()?[tones.map(t=>names[t]).join("-")]:[]);
    const description=guide.length?"MOD arps "+guide.slice(0,6).join(" / "):null;
    return {lead,melody,bass,grid,phase,inversions,targets,events,scale,chords,root,harmony,guide,pinned:part.pinned||0,bpm:part.bpm*4/grid,
        description:description||names[root]+" major / "+names[pc(root+9)]+"m · "+chords.map(x=>x?names[x.root]+(x.third===3?"m":""):"–").join(" ")};
}

export function patchedMod(song,edits,clone){
    const patterns=song.patterns.slice(),patternTable=song.patternTable.slice(),groups=new Map();
    for(let p=0;p<song.length;p++){
        const index=patternTable[p],list=edits.get(p)||[],key=JSON.stringify(list);
        if(!groups.has(index))groups.set(index,new Map());
        const variants=groups.get(index);
        if(!variants.has(key))variants.set(key,{list,positions:[]});
        variants.get(key).positions.push(p);
    }
    for(const [index,variants] of groups){
        let keep=variants.has("[]");
        for(const {list,positions} of variants.values()){
            if(!list.length)continue;
            const dest=keep?patterns.length:index;
            if(dest>=100)throw Error("No free pattern / include all repeats");
            keep=true;
            patterns[dest]=song.patterns[index].map(row=>row.map(clone));
            for(const {r,c,period,instrument,effect,param} of list){
                const cell=patterns[dest][r][c];
                cell.setPeriod(period);
                if(instrument)cell.instrument=instrument;
                if(effect!=null){cell.effect=effect;cell.param=param;}
            }
            for(const p of positions)patternTable[p]=dest;
        }
    }
    return {patterns,patternTable};
}
