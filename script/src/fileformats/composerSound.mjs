import {leadState} from "./music.mjs";
import {periods} from "./composer.mjs";

const clamp=v=>Math.max(1,Math.min(64,Math.round(v)));
const cut=()=>({instrument:0,period:0,effect:12,param:0});
function rms(data,start,length){
    let sum=0;
    for(let i=start;i<start+length;i++)sum+=data[i]**2;
    return Math.sqrt(sum/(length||1));
}

// Energy still present just before another drum cuts this sample off.
export function tailRatio(data,at){
    if(!data || at>=data.length || at<16)return 0;
    const n=Math.min(at,128);
    return rms(data,at-n,n)/Math.max(.0001,rms(data,0,Math.min(512,data.length)));
}

// A short Axx slide on the last free row avoids chopping through the loud
// part of a long drum. Keep the samples identical on the two sides of A/B.
export function drumTails(patterns,parts,slots,sample,bpm){
    let count=0;
    for(const [p,rows] of patterns.entries()){
        if(parts[p].locked || parts[p].override || (parts[p].mute&4))continue;
        let last;
        for(const [r,row] of rows.entries()){
            const n=row[2];
            if(!n)continue;
            if(!n.period){last=null;continue;}
            if(last && r-last.row>=2 && !rows[r-1][2]){
                const drum=last.sample;
                const at=Math.round((r-last.row)*15/bpm*3546895/last.period*2**((drum.finetune||0)/96));
                if(tailRatio(drum.data,at)>.2){
                    rows[r-1][2]={instrument:0,period:0,effect:10,param:Math.min(10,Math.max(1,Math.floor(last.volume/6)))};
                    count++;
                }
            }
            const role=slots.indexOf(n.instrument);
            const drum=role>=2 && role<=4?sample(role):null;
            last=drum && !drum.loop?.enabled && (n.effect===0 || n.effect===12)?
                {sample:drum,row:r,period:n.period,volume:n.effect===12?n.param:drum.volume}:null;
        }
    }
    return count;
}

// Estimate the sustained level separately from the transient. Only new
// instruments receive a new default volume, never the user's sample slots.
export function balance(data,loop,volume,role){
    const attack=rms(data,0,Math.min(data.length,1600));
    if(!attack)return volume;
    if(loop.enabled){
        const body=rms(data,loop.start,loop.length);
        const level=Math.max(.65*attack,.38*attack+.62*body);
        return clamp(64*[.24,.205,0,0,0,.116][role]/level);
    }
    const transient=rms(data,0,Math.min(360,data.length));
    const target=[0,0,.38,.34,.15][role];
    return target?clamp(64*target/Math.max(attack,.65*transient)):volume;
}

// Render a short one-shot at the instrument's native rate. Fold loop
// positions before interpolation and fade the tail to zero for Paula.
export function sampleAt(sample,x){
    const {data,loop}=sample;
    function at(i){
        if(loop.enabled && i>=loop.start+loop.length)i=loop.start+(i-loop.start)%loop.length;
        return data[i]||0;
    }
    const i=Math.floor(x);
    return at(i)+(at(i+1)-at(i))*(x-i);
}

export function combine(voices,length,target){
    const data=[];
    let peak=0;
    for(let i=0;i<length;i++){
        let v=0;
        for(const [sample,ratio,gain,delay=0] of voices)if(i>=delay)v+=sampleAt(sample,(i-delay)*ratio)*gain;
        v*=Math.min(1,(length-i-1)/Math.min(720,length/3));
        data.push(v);
        peak=Math.max(peak,Math.abs(v));
    }
    if(!peak)return;
    const gain=.96/peak;
    for(let i=0;i<data.length;i++)data[i]=Math.round(data[i]*gain*127)/128;
    return {data,volume:clamp(64*target/rms(data,0,Math.min(length,1600)))};
}

export function enhance(patterns,parts,slots,options){
    const {sample,add,style,bpm,mix,harmony,drums,chords}=options;
    const derived=new Map();
    function render(name,voices,length,target,source){
        if(!derived.has(name)){
            const sound=combine(voices,length,target);
            derived.set(name,sound && add(name,sound,source));
        }
        return derived.get(name);
    }
    const kick=sample(2),hat=sample(4),arp=sample(5);
    const subtle=style==="Ambient";
    const chip=style==="Classic Chiptune"||style==="Cracktro";
    const gap=15/bpm;
    let sustained=false;
    for(const [p,rows] of patterns.entries()){
        const sounding=leadState(rows,sustained);
        sustained=sounding.at(-1);
        const {section,repeat}=parts[p];
        const chorus=section==="Chorus";
        for(let r=0;r<64;r++){
            const [lead,bass,hit,a]=rows[r];
            if(mix && hit?.period && hit.effect===12){
                const role=slots.indexOf(hit.instrument);
                const s=sample(role);
                if(s && role>=2 && role<=4){
                    const scale=role===4?hit.param/38:hit.param/64;
                    hit.param=clamp(s.volume*scale);
                }
            }
            const down=hit?.period && hit.instrument===slots[2] && r%4===0;
            if(mix && down && bass?.period && sample(1) && !bass.effect && !bass.param){
                bass.effect=12;
                bass.param=clamp(sample(1).volume*.8);
                const next=rows[r+1]?.[1];
                if(!next && r+1<64)rows[r+1][1]={instrument:0,period:0,effect:12,param:sample(1).volume};
            }
            if(drums && down && !subtle && kick && hat && !hit.effect && (chorus||r%16===0)){
                const ratio=2**(((hat.finetune||0)-(kick.finetune||0))/96);
                const id=render("TT Kick+Hat",[[kick,1,kick.volume],[hat,ratio,hat.volume*.65]],
                    Math.min(16384,Math.max(kick.length,hat.length)+1)&~1,.35,2);
                if(id)hit.instrument=id;
            }
            if(harmony && lead?.period && !rows[r+1]?.[0] && !rows[r+2]?.[0] &&
                r<60 && r%4===0 && section!=="Outro"){
                rows[r+2][0]={instrument:0,period:0,effect:4,param:subtle?0x21:0x32};
            }
            // Touch only runs of generated 0xy commands. Keep authored voices,
            // explicit cuts, tempo slots and existing answers intact.
            if(!a?.period || a.effect || !a.param || a.instrument!==slots[5])continue;
            let end=r+1;
            while(end<64 && rows[end][3]?.effect===0 && rows[end][3].param && !rows[end][3].period)end++;
            const n=end-r;
            const x=a.param>>4,y=a.param&15;
            const busy=rows.slice(r,end).some(row=>row[0]?.period);
            const beat=r%16;
            const thin=harmony && !chip && !chorus;
            const strike=chords && arp && !chip && beat===0 && (chorus || r%32===0) &&
                ((x===3||x===4)&&y===7);
            if(strike){
                const id=render(x===3?"TT Minor":"TT Major",[[arp,1,1],[arp,2**(x/12),.79],[arp,2**(y/12),.72]],
                    Math.round(8287*gap*2)*2,.15,5);
                if(id){
                    a.instrument=id;a.param=0;
                    for(let j=r+1;j<end;j++)rows[j][3]=null;
                    if(n>1)rows[end-1][3]=cut();
                    continue;
                }
            }
            if(!thin || beat===0 || n<2)continue;
            if(!sounding.slice(r,end).some(Boolean) && beat>=8 && n>=4 && !subtle){
                // Answer in chord tones, approaching the preceding melody.
                const prev=rows.slice(0,r).findLast(row=>row[0]?.period)?.[0];
                const root=periods.indexOf(a.period);
                const near=prev?periods.indexOf(prev.period):root+x;
                const tones=[root,root+x,root+y].sort((u,v)=>Math.abs(u-near)-Math.abs(v-near));
                for(let j=0;j<n;j++)rows[r+j][3]=j===0||j===2?
                    {instrument:slots[5],period:periods[tones[(j/2+(repeat||0))%2]],effect:12,param:clamp((arp?.volume||32)*.78)}:
                    j===1||j===3?cut():null;
            }else if(busy || beat===4){
                const stop=busy && beat===4?r:r+Math.floor(n/2);
                rows[stop][3]=cut();
                for(let j=stop+1;j<end;j++)rows[j][3]=null;
            }
        }
    }
}

export function soundReport(patterns,instruments){
    let arps=0;
    const levels=[0,0,0,0],cache=new Map();
    for(const rows of patterns)for(const row of rows)row.forEach((cell,ch)=>{
        if(ch===3 && cell.effect===0 && cell.param)arps++;
        const s=instruments[cell.instrument]?.sample;
        if(!s?.length || !cell.period)return;
        if(!cache.has(s))cache.set(s,rms(s.data,0,Math.min(s.length,1600)));
        const level=cache.get(s)*(cell.effect===12?cell.param:s.volume)/64;
        levels[ch]=Math.max(levels[ch],level);
    });
    const warn=levels.flatMap((v,i)=>v && v<Math.max(...levels)*.2?["CH"+(i+1)+" low attack"]:[]);
    return "Arp "+Math.round(arps*100/(patterns.length*64))+"%"+(warn.length?" / "+warn.join(", "):"");
}
