import {parseScore} from "./composer.mjs";

const pc=n=>(n%12+12)%12;
const names="C Db D Eb E F F# G Ab A Bb B".split(" ");

// Estimate the register at C-2, ignoring the transient. Unpitched samples
// and ambiguous autocorrelations are left at tracker pitch.
export function sampleRegister(sample){
    if(!sample?.data?.length)return null;
    const {data,loop}=sample,cyclic=loop?.enabled&&loop.length>1;
    const start=cyclic?loop.start:Math.floor(data.length*.18);
    const length=cyclic?loop.length:data.length-start;
    const read=i=>data[start+(cyclic?i%length:i)];
    let best=0,lag=0;
    for(let d=10;d<=Math.min(220,cyclic?256:length/3);d++){
        let power=0,cross=0;
        const n=cyclic?512:Math.min(512,length-d);
        for(let k=0;k<n;k++){
            const a=read(k),b=read(k+d);
            power+=a*a+b*b;
            cross+=a*b;
        }
        const corr=power?2*cross/power:0;
        if(corr>best){best=corr;lag=d;}
        if(best>.9&&corr<best-.01)break;
    }
    if(best<.8||!lag)return null;
    return 8287/lag*2**((sample.finetune||0)/96);
}

export function analyseParts(parts,instruments,guesses){
    const register={},arps={},occurrences={},ranges={};
    for(const part of parts.values()){
        for(const a of part.arps)arps[a.i]=(arps[a.i]||0)+1;
        for(const e of part.events){
            occurrences[e.i]=(occurrences[e.i]||0)+1;
            if(e.pitch>=-12)(ranges[e.i]??=[]).push(e.pitch);
        }
    }
    for(const [i,role] of Object.entries(guesses)){
        if(role!=="Locked"&&role!=="Drums"&&arps[i]>=3&&arps[i]>=occurrences[i]*.5)guesses[i]="Harmony";
        if(guesses[i]==="Drums"||role==="Locked")continue;
        const hz=sampleRegister(instruments[i]?.sample);
        if(hz)register[i]=Math.round(12*Math.log2(hz/130.81));
        if(guesses[i]==="Bass"&&hz>250&&!/bass/i.test(instruments[i]?.name||""))guesses[i]="Melody";
    }
    const split=new Set(Object.keys(ranges).filter(i=>register[i]!=null&&["Melody","Bass"].includes(guesses[i])&&
        ranges[i].some(n=>n+register[i]<=-5)&&ranges[i].some(n=>n+register[i]>=9)).map(Number));
    // Link only concrete quieter re-attacks of the identical period.
    // Learn repeat delays from recurring groups to avoid treating an
    // isolated volume command as an echo.
    const recent=new Map(),links=[],delays=new Map(),timeline=[];
    let time=0;
    for(const [p,part] of parts){
        for(const e of part.events){
            const cell=part.pattern[e.r][e.c];
            const sample=instruments[e.i]?.sample;
            const key=e.i+"/"+cell.period;
            e.offset=register[e.i]||0;
            e.p=p;
            const hzFactor=2**((sample?.finetune||0)/96);
            e.length=sample&&!sample.loop?.enabled?Math.max(1,Math.round(sample.length*cell.period/(3546895*hzFactor*e.time))):64;
            // A single pitched sample can cover both registers. Only split
            // it when both a low line and a high line actually occur.
            if(split.has(e.i)){
                if(e.pitch+e.offset<=-5)e.autoRole="Bass";
                if(e.pitch+e.offset>=9)e.autoRole="Melody";
            }
            const at=time+e.r;
            const last=recent.get(key);
            const vol=cell.effect===12?cell.param:sample?.volume;
            if(cell.effect===12&&vol&&last&&at>last.at&&at-last.at<=12&&vol<last.volume&&
               guesses[e.i]!=="Drums"&&cell.instrument&&e.pitch>=-12){
                const tag=[e.i,last.event.c,e.c,at-last.at,vol].join("/");
                delays.set(tag,(delays.get(tag)||0)+1);
                links.push({tag,head:last.event,tail:e});
            }else if(vol)recent.set(key,{event:e,at,volume:vol});
            timeline.push(e);
        }
        time+=64;
    }
    for(const {tag,head,tail} of links){
        tail.echo=true;
        if(delays.get(tag)<2||head.p!==tail.p||head.dependent||tail.dependent||!head.safe){
            head.safe=false;
            continue;
        }
        (head.echoes??=[]).push({r:tail.r,c:tail.c});
    }
    // Infer the pulse from the backbeat. A half-time reading needs
    // repeated evidence and a plausible resulting tempo.
    const snare=timeline.filter(e=>/snare|clap/i.test(instruments[e.i]?.name||""));
    let half=0,straight=0;
    for(let i=1;i<snare.length;i++)if(snare[i].p===snare[i-1].p){
        const distance=snare[i].r-snare[i-1].r;
        if(distance===16)half++;
        if(distance===8)straight++;
    }
    return half>=2&&half>straight?8:4;
}

export function voiceMap(part,events,role){
    const map=new Map();
    for(const e of events){
        if(e.role!==role||e.echo||e.pitch< -12||part.arps.some(a=>a.c===e.c&&a.r===e.r))continue;
        let end=Math.min(64,e.r+e.length);
        for(let r=e.r+1;r<end;r++){
            const cell=part.pattern[r][e.c];
            if(cell.period||cell.effect===12&&!cell.param||cell.effect===14&&(cell.param>>4)===12){end=r;break;}
        }
        if(!map.has(e.r)||map.get(e.r)==null)map.set(e.r,e.pitch+e.offset);
        if(end<64&&!map.has(end))map.set(end,null);
    }
    return map;
}

function abcPitch(p){
    if(p==null)return "z";
    const key=["=C","^C","=D","^D","=E","=F","^F","=G","^G","=A","^A","=B"][pc(p)];
    const oct=Math.floor(p/12);
    return oct<0?key+",".repeat(-oct):oct>0?key.toLowerCase()+"'".repeat(oct-1):key;
}
function chordName(tones){
    if(!tones)return "";
    for(const root of tones){
        if(!tones.includes(pc(root+7)))continue;
        for(const third of [3,4])if(tones.includes(pc(root+third)))
            return '"'+names[root]+(third===3?"m":"")+'"';
    }
    return "";
}
function encode(part,voice,withChords){
    const width=part.grid*4;
    let out="",pitch=null,previous="";
    const sharp=new Set();
    for(let r=0;r<64;){
        if(voice.has(r))pitch=voice.get(r);
        const chord=withChords?chordName(part.harmony[r]):"";
        if(r%width===0){sharp.clear();previous="";}
        let end=r+1;
        while(end%width&&!voice.has(end))end++;
        const duration=(end-r)*4/part.grid;
        let token=abcPitch(pitch);
        const letter=token.slice(1);
        if(token[0]==="^")sharp.add(letter);
        if(token[0]==="="&&!sharp.delete(letter))token=letter;
        out+=(previous!==chord?chord:"")+token+
            (duration===1?"":Number.isInteger(duration)?duration:(end-r===1?"":end-r)+"/");
        if(chord)previous=chord;
        if(pitch!=null&&end<64&&!voice.has(end))out+="-";
        if(end%width===0)out+="|";
        r=end;
    }
    return out;
}

// One model block is four measures. At eight rows per beat two MOD
// positions share a block. Never write the context padding to the MOD.
export function sourceBlock(group){
    const first=group[0][1],wide=first.grid===8;
    const sections=wide&&group.length===1?[first,first]:group.map(([,s])=>s);
    const lead=sections.map(s=>encode(s,s.melody,true)).join("");
    const bass=sections.map(s=>encode(s,s.bass,false)).join("");
    const header="X:1\nT:\nM:4/4\nL:1/16\nQ:1/4="+Math.round(first.bpm)+"\nK:C\n";
    const abc=header+"V: Vocal\n"+lead+"\nV: Ins\n"+bass+"\n";
    const hasMelody=sections.some(s=>[...s.melody.values()].some(n=>n!=null));
    const opening=hasMelody?"V: Vocal\n":"V: Vocal\nZ4|\nV: Ins\n";
    return {abc,header,opening,lead,bass,prefix:abc+"% variation\n"+opening,wide};
}

export function decodeAnswer(block,suffix,index){
    const text=block.header+block.opening+suffix.trim();
    const voices=parseScore(text,true,true);
    const size=block.wide?32:64,start=index*size;
    const extract=notes=>new Map([...notes].filter(([r])=>r>=start&&r<start+size)
        .map(([r,n])=>[Math.min(63,Math.round((r-start)*64/size)),n]));
    return {lead:extract(voices.Vocal),extra:extract(voices.Ins),separate:true};
}
