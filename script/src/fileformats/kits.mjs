import {bassHz} from "./music.mjs";
import {tailRatio} from "./composerSound.mjs";
import {profiles} from "./arranger.mjs";

const cache=new WeakMap();
const drumNames=[/bassd|bdrum|basstrom|sonydrum01|kikbazz/i,/snare|clap|skarpdrum/i,/hat|cymbal|sonydrum07/i];
const pitched=/bass|synth|synther|kling|c64|vibes|hollowping|string|flute|fluute|brass|piano|trumpet|accordion/i;

// Measure the sustained pitch at Amiga C-2. Sum energy across octaves so
// a strong second harmonic doesn't move the result to a different note.
export function analyse(data,loop,finetune=0){
    const n=Math.min(1800,data.length);
    let power=0,delta=0;
    for(let i=0;i<n;i++){
        power+=data[i]*data[i];
        if(i)delta+=(data[i]-data[i-1])**2;
    }
    const rms=Math.sqrt(power/n),bright=Math.sqrt(delta/(power||1));
    if(!loop.enabled)return {rms,bright};
    const size=Math.min(2048,Math.max(1024,loop.length));
    const block=Float64Array.from({length:size},(_,i)=>
        data[loop.start+i%loop.length]*(1-Math.cos(2*Math.PI*i/size)));
    const energy=Array(12).fill(0);
    for(let note=-24;note<36;note++){
        const w=2*Math.cos(2*Math.PI*261.626*2**((note-finetune/8)/12)/8287);
        let a=0,b=0;
        for(const x of block){const next=x+w*a-b;b=a;a=next;}
        energy[(note+24)%12]+=a*a+b*b-w*a*b;
    }
    const peak=Math.max(...energy);
    return {rms,bright,tuning:peak?energy[0]/peak:0};
}

export function classify(bank){
    if(cache.has(bank))return cache.get(bank);
    const pool=Array.from({length:6},()=>[]);
    for(const item of bank.sounds){
        const drum=item.type>=1&&item.type<=3;
        if(!drum && ![5,6,7,8,10].includes(item.type))continue;
        const src=item.sources.find(s=>s.volume>30 && s.size<=65534 && s.size>=32 &&
            (drum?s.length<=2 && drumNames[item.type-1].test(s.name):
             s.length>2 && s.start+s.length<=s.size && pitched.test(s.name) && !/maj|min|chord|dur|moll/i.test(s.name)));
        if(!src)continue;
        const sample=item.capture(src);
        const tone=analyse(sample.data,sample.loop,sample.finetune);
        if(!(tone.rms>.015)||(!drum && !(tone.tuning>=.75)))continue;
        const roles=drum?[item.type+1]:item.type===5?[1]:item.type===7?[5]:item.type===10?[0]:[0,5];
        for(const i of roles){
            if(pool[i].some(c=>c.name.toLowerCase()===src.name.toLowerCase()))continue;
            pool[i].push({name:src.name,item,src,...tone});
        }
    }
    cache.set(bank,pool);
    return pool;
}

function hash(text){
    let h=2166136261;
    for(const c of text)h=Math.imul(h^c.charCodeAt(0),16777619);
    h=Math.imul(h^(h>>>16),0x85ebca6b);
    return ((h^(h>>>13))>>>0)/4294967296;
}

export function selectKit(bank,score,style,bpm,seed,number,locked=[],smart=false,preferred=[]){
    const pool=classify(bank);
    const parts=score.parts||[score];
    const notes=parts.flatMap(p=>[...p.lead.values()].filter(n=>n!==null));
    const span=Math.max(...notes)-Math.min(...notes);
    const fast=Math.min(1,notes.length/parts.length/48*bpm/125);
    const busy=fast>.6 || span>16;
    const dark=style==="Ambient"||style==="Synthwave";
    const used=new Set(locked.filter(Boolean).map(c=>c.name));
    const kit=locked.slice();
    const choices=[];
    // #0 is the established reference. New High scores get distinct complete
    // sets instead of advancing all six sample lists by the same offset.
    const unique=smart && score.directed && number>0;
    for(const i of [1,0,5,2,3,4]){
        if(kit[i])continue;
        const target=[busy ? .32 : .55,.18,.23,.8,1.35,.28][i]*(dark ? .7 : 1);
        // Include dark, tuned synth loops that can carry a bass line.
        const candidates=smart && i===1 ? pool[1].concat(pool[0].filter(c=>/synth|c64|hollowping/i.test(c.name) && c.bright<.55 && c.tuning>.9)) : pool[i];
        const ranked=candidates.map(c=>{
            const length=c.src.size/8287;
            const duration=i>=2&&i<=4?Math.abs(length-(i===4?15:30)/bpm):0;
            const overlap=i===5?Math.max(0,.18-Math.abs(c.bright-kit[0].bright)):0;
            const fit=smart ? (i===1 && c.item.type===5 ? .09:0) -
                (i===4?Math.max(0,.12-c.rms)*2:0) -
                (i===0&&busy?Math.min(.25,c.src.start/12000):0) : 0;
            const weight=fit+(preferred[i]===c.name ? .25:0)+hash([seed,style,i,c.name].join("|"))*.52+
                (c.name===profiles[style].samples[i] ? (smart && i===1 ? .08 : .23) : 0)-
                Math.abs(c.bright-target)*.43-duration*.65-overlap*2;
            return {c,weight};
        }).sort((a,b)=>b.weight-a.weight);
        if(!ranked.length)throw Error("No tuned TR0 kit / select Classic");
        const start=unique?0:number%Math.min(5,ranked.length);
        if(unique)choices.push({role:i,ranked});
        const choice=ranked.slice(start).concat(ranked.slice(0,start)).find(({c})=>!used.has(c.name)).c;
        kit[i]=choice;
        used.add(choice.name);
    }
    if(!unique)return kit;
    const fixed=new Set(locked.filter(Boolean).map(c=>c.name));
    let sets=[{items:locked.slice(),weight:0}];
    const pattern=profiles[style].beat;
    for(const {role,ranked} of choices){
        const options=ranked.filter(({c})=>!fixed.has(c.name)).slice(0,16);
        for(const option of options){
            const {c}=option;
            if(role>=2 && role<=4){
                const gaps=[];
                for(let r=0;r<16;r++)if(pattern[r].toLowerCase()==="ksh"[role-2]){
                    const gap=(pattern.slice(r+1)+pattern).search(/[^.]/)+1;
                    gaps.push(gap);
                }
                const gap=gaps.length?Math.min(...gaps):2;
                const drum=c.item.capture(c.src);
                option.weight-=Math.min(1,tailRatio(drum.data,Math.round(8287*gap*15/bpm)))*.55;
            }else if(role===1){
                const hz=bassHz(c.item.capture(c.src));
                option.weight-=Math.max(0,55-hz)*.006+Math.max(0,hz-200)*.002;
            }
        }
        sets=sets.flatMap(({items,weight})=>options.filter(({c})=>!items.some(v=>v?.name===c.name))
            .map(({c,weight:w})=>{
                const next=items.slice();
                next[role]=c;
                const overlap=role===5?Math.max(0,.2-Math.abs(c.bright-next[0].bright)):0;
                return {items:next,weight:weight+w-2*overlap};
            })).sort((a,b)=>b.weight-a.weight).slice(0,64);
    }
    // Prefer musically good alternatives with more than one timbre changed.
    const selected=[kit];
    while(selected.length<=number && sets.length){
        const rank=entry=>{
            const distance=Math.min(...selected.map(other=>entry.items.filter((c,i)=>other[i].name!==c.name).length));
            return distance?entry.weight+distance*.16:-Infinity;
        };
        sets.sort((a,b)=>rank(b)-rank(a));
        if(!Number.isFinite(rank(sets[0])))break;
        selected.push(sets.shift().items);
    }
    return selected[number]||selected[number%selected.length];
}

export function kitWarnings(slots,instruments){
    const warnings=[];
    const measured=new Map();
    const roles=["Lead","Bass","Kick","Snare","Hat","Arp"];
    for(const [i,slot] of slots.entries()){
        if(!slot)continue;
        const inst=instruments[slot],sample=inst?.sample;
        if(!sample?.length)continue;
        if(!measured.has(slot))measured.set(slot,analyse(sample.data,sample.loop,inst.getFineTune()));
        const info=measured.get(slot);
        if(slots.indexOf(slot)!==i)warnings.push(roles[i]+" shares "+roles[slots.indexOf(slot)]);
        if((i<2||i===5) && info.tuning<.5)warnings.push(roles[i]+" check tuning");
        const level=info.rms*sample.volume/64;
        if(level<.012||level>.65)warnings.push(roles[i]+" check volume");
    }
    return warnings.length?" / "+warnings.join(", "):"";
}


export function alternateLead(bank,kit,seed,style){
    if(seed!==undefined){
        const target=style==="Ambient"||style==="Synthwave" ? .25:.48;
        const weight=c=>hash([seed,style,kit[0].name,c.name].join('|'))*.55+
            Math.min(.18,Math.abs(c.bright-kit[0].bright))-Math.abs(c.bright-target)*.38;
        return classify(bank)[0].filter(c=>!kit.some(k=>k.name===c.name))
            .sort((a,b)=>weight(b)-weight(a))[0];
    }
    return classify(bank)[0].filter(c=>!kit.some(k=>k.name===c.name))
        .sort((a,b)=>Math.abs(b.bright-kit[0].bright)-Math.abs(a.bright-kit[0].bright))[0];
}
