import {periods} from "./composer.mjs";
import {combine,sampleAt} from "./composerSound.mjs";
import {harmony} from "./arranger.mjs";

const cell=(instrument=0,period=0,effect=0,param=0)=>({instrument,period,effect,param});
const cut=()=>cell(0,0,12,0);
const vol=v=>Math.min(64,Math.max(1,Math.round(v)));

// Process a private TR0 copy. Crossfade secondary voices at the loop end
// to the value they have at the start, without moving MOD loop boundaries.
export function texture(source,other,options){
    const {data,loop}=source;
    const end=loop.start+loop.length;
    const fade=loop.enabled?Math.min(256,Math.floor(loop.length/3)):0;
    function wet(i){
        let v=0;
        if(other && options.morph==="Blend")v+=sampleAt(other,i*2**(((other.finetune||0)-(source.finetune||0))/96))*.32;
        if(options.double==="On")v+=sampleAt(source,i*1.005)*.43;
        if(options.room==="Short"){
            for(const [delay,gain] of [[157,.24],[281,.16],[467,.11],[743,.07]])
                if(i>=delay)v+=sampleAt(source,i-delay)*gain;
        }
        return v;
    }
    let peak=1;
    const out=Array.from(data,(v,i)=>{
        const mix=fade && i>=end-fade && i<end?(i-end+fade+1)/fade:0;
        const value=v+wet(i)*(1-mix)+(mix?wet(loop.start)*mix:0);
        peak=Math.max(peak,Math.abs(value));
        return value;
    });
    return out.map(x=>Math.round(127*x/peak)/128);
}

// Loaded MODs have no reliable lead/bass/drum mapping. Work in sample
// space and match RMS before 8-bit quantization for a fair A/B comparison.
export function polishSample(sample,{body,room,double}){
    const dry=sample.data;
    const drive=body==="Warm" ? 1.65 : body==="Light" ? .95 : 0;
    const wet=room==="Short" || double==="On"
        ? texture(sample,null,{room,double}) : dry;
    let before=0,after=0,peak=0;
    const data=Array.from(wet,(value,i)=>{
        const x=drive ? Math.tanh(drive*value) : value;
        before+=dry[i]*dry[i];
        after+=x*x;
        peak=Math.max(peak,Math.abs(x));
        return x;
    });
    if(!after)return dry;
    const gain=Math.min(1/peak,Math.sqrt(before/after));
    return data.map(x=>Math.max(-128,Math.min(127,Math.round(x*gain*128)))/128);
}

export function polish(patterns,parts,slots,options){
    const {sample,add,bpm,enabled,settings:o,score,lastRows}=options;
    const snare=sample(3),hat=sample(4);
    const cache=new Map();
    function derive(name,role,create){
        if(!cache.has(name))cache.set(name,add(name,create(),role));
        return cache.get(name);
    }
    const on=(p,c)=>enabled[c] && !(parts[p].mute & (1<<c)) && !parts[p].locked;
    for(const [p,rows] of patterns.entries()){
        const part=parts[p],next=parts[p+1];
        if(part.locked)continue;
        const force=o.energy==="Build" ? (p+1)/patterns.length :
            o.energy==="Waves" ? (part.section==="Chorus"?1:part.section==="Bridge" ? .2:.54) : .75;
        const lift=next && next.section!==part.section && ["Chorus","Bridge"].includes(next.section);
        if(!options.labels?.length && on(p,1) && o.low==="Improve" && lift && on(p+1,1)){
            const target=patterns[p+1][0][1];
            if(target?.period && !rows[63][1]){
                const root=periods.indexOf(target.period)%12;
                rows[63][1]=cell(slots[1],periods[(root+11)%12],12,vol((sample(1)?.volume||40)*.7));
            }
        }
        if(!options.directed && on(p,2) && o.beat==="Improve" && snare && lift){
            for(const r of [59,61,62]){
                if(!rows[r][2])rows[r][2]=cell(slots[3],periods[r-49],12,vol(snare.volume*(r-54)/10));
            }
            rows[63][2]=cut();
        }
        // Change the voicing of generated chords on returns. Keep both
        // authored extra notes and the pitch set of the triad unchanged.
        if(on(p,3) && o.voicing==="Vary" && part.repeat%2){
            for(let r=4;r<64;r+=8){
                const arp=rows[r][3];
                if(!arp?.period || arp.effect || ![0x37,0x47].includes(arp.param))continue;
                const third=arp.param>>4,original=arp.param;
                let newRoot=periods.indexOf(arp.period)+third;
                if(newRoot+12-third>35)newRoot-=12;
                arp.period=periods[newRoot];
                for(let j=r;j<64;j++){
                    const chord=rows[j][3];
                    if(!chord || chord.effect || chord.param!==original || (j>r && chord.period))break;
                    chord.param=(7-third)*16+12-third;
                }
            }
        }
        let held=0,previous;
        for(let r=0;r<64;r++){
            const [lead,bass,hit]=rows[r];
            if(on(p,0) && o.expression==="Detailed"){
                if(lead?.period || lead?.effect===12 && !lead.param)held=0;
                else held++;
                if(lead?.effect===4){
                    const speed=part.section==="Bridge"?3:part.section==="Chorus"?5:4;
                    lead.param=speed*16+Math.min(4,1+Math.floor(held/4));
                }
                // Shorten an upbeat before the next attack, never a slide.
                if(r%8===5 && !lead && rows[r-1][0]?.period && rows[r+1]?.[0]?.instrument)
                    rows[r][0]=cell(0,0,14,0xc4);
                if(r%16===15 && !lead && rows[r-1][0]?.period && rows[r+1]?.[0]?.instrument)
                    rows[r][0]=cell(0,0,10,2);
            }
            if(on(p,1) && o.low==="Improve" && bass){
                if(bass.period){
                    const delta=Math.abs(periods.indexOf(previous)-periods.indexOf(bass.period));
                    if(!bass.effect && !bass.param && r%8===6 && delta>0 && delta<=3 && !rows[r+1][1]){
                        bass.instrument=0;
                        bass.effect=3;
                        bass.param=Math.ceil(Math.abs(bass.period-previous)/5);
                    }else if(sample(1) && !bass.effect && !bass.param && r%4){
                        bass.effect=12;bass.param=vol(sample(1).volume*(r%8===6 ? .82:.91));
                    }
                    previous=bass.period;
                }else if(bass.effect===12 && !bass.param)previous=undefined;
            }
            if(!on(p,2) || !hit?.period)continue;
            if(hit.instrument===slots[4] && force<.5 && r%8!==2){
                rows[r][2]=null;
                continue;
            }
            if(o.beat==="Improve" && snare && hat && hit.instrument===slots[3] &&
                hit.period===periods[12] && !hit.effect && r<62 && !rows[r+1][2] &&
                rows[r+2][2]?.instrument===slots[4] && rows[r+2][2].period===periods[12]){
                const delay=Math.round(8287*(30+(o.groove==="Light"?2.5:0))/bpm);
                if(snare.length>delay){
                    const id=derive("TT Snare+Hat",3,()=>combine([[snare,1,snare.volume],
                        [hat,2**((hat.finetune-snare.finetune)/96),hat.volume*.68,delay]],
                        Math.min(16384,Math.max(snare.length,delay+hat.length)+1)&~1,.33));
                    if(id){hit.instrument=id;rows[r+2][2]=null;}
                }
            }
            if(hit.effect===12 && hit.param && o.energy!=="Flat")hit.param=vol(hit.param*(.65+force*.45));
            if(o.groove==="Light" && r%4===2 && hit.instrument===slots[4] && hat && hit.effect===12){
                // ED1 occupies the effect column. Keep accents in the sample header.
                const id=derive("TT Late Hat",4,()=>({data:hat.data.slice(),volume:vol(hat.volume*.7)}));
                if(id){hit.instrument=id;hit.effect=14;hit.param=0xd1;}
            }
        }
    }
    if(o.ending==="Fade")return;
    const p=patterns.length-1,rows=patterns[p];
    if(parts[p].locked)return;
    const locked=options.labels?.length;
    const tonic=locked?harmony(options.labels[(4*p+Math.floor((lastRows-1)/16))%locked]):harmony(score.key)||[...score.chords.values()][0]||harmony("C");
    const root=(tonic.root+(parts[p].transpose||0)+12)%12;
    const at=Math.max(locked?Math.floor((lastRows-1)/16)*16:0,lastRows-Math.min(12,Math.max(4,Math.floor(lastRows/4))));
    if(o.ending==="Resolve"){
        for(let c=0;c<4;c++){
            if(!on(p,c))continue;
            for(let r=at;r<lastRows;r++)rows[r][c]=null;
            rows[at][c]=[cell(slots[0],periods[root+12]),cell(slots[1],periods[root]),
                cell(slots[2],periods[12]),cell(slots[5],periods[root+12],0,tonic.fx)][c];
            if(lastRows-at>2)rows[lastRows-1][c]=cut();
        }
    }else{
        const first=patterns[0].find(row=>row[1]?.period)?.[1];
        const target=first?periods.indexOf(first.period)%12:root;
        if(!locked && on(p,1) && lastRows>=4)rows[lastRows-3][1]=cell(slots[1],periods[(target+7)%12]);
        for(let c=0;c<4;c++)if(on(p,c) && !patterns[0][0][c]?.period)
            rows[lastRows-1][c]=cut();
    }
}
