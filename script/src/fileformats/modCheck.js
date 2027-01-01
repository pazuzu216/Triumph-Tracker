import {modLayout} from "./modLayout.js";
import {ptAttackLength} from "../audio/ptOffset.js";
import {extendedPeriods,NOTEPERIOD} from "../enum.js";
const classicPeriods=new Set(Object.values(NOTEPERIOD).map(n=>n.period));
// Inspect a four-channel MOD produced by the editor. Preserve song order
// (including Bxx jumps), sample numbers, names and all referenced patterns.
export function inspectMod(buffer){
    const src=new Uint8Array(buffer), view=new DataView(buffer);
    const order=src.slice(952,952+src[950]), used=[...new Set(order)].sort((a,b)=>a-b);
    const count=Math.max(...src.subarray(952,1080))+1;
    const warnings=[], instruments=new Set(), effects=new Set();
    let notes=0,ram=0,offset=1084+1024*count;
    const head=src.slice(0,1084);
    head.fill(0,952,1080);
    head.set(order.map(n=>used.indexOf(n)),952);
    head.set(new TextEncoder().encode(used.length>64?"M!K!":"M.K."),1080);
    const parts=[head];
    for(const p of used){
        const start=1084+1024*p;
        parts.push(src.subarray(start,start+1024));
        for(let i=start;i<start+1024;i+=4){
            const period=view.getUint16(i)&4095, effect=src[i+2]&15;
            instruments.add((src[i]&240)|(src[i+2]>>4));
            if(period && (period<113 || period>856)) notes++;
            if(effect===8) effects.add("8xx");
            if(effect===14 && [8,15].includes(src[i+3]>>4)) effects.add("E"+(src[i+3]>>4).toString(16).toUpperCase()+"x");
        }
    }
    const unused=[];
    for(let n=1;n<=31;n++){
        const at=20+30*(n-1), size=view.getUint16(at+22)*2;
        const start=view.getUint16(at+26)*2, length=view.getUint16(at+28)*2;
        if(size>65534) warnings.push("Sample "+n+" > 64K");
        if(length>2 && start+length>size) warnings.push("Loop outside sample "+n);
        if(size && !instruments.has(n)){
            unused.push(n);
            head.fill(0,at+22,at+30);
            head[at+29]=1;
        }else if(size) parts.push(src.subarray(offset,offset+size));
        offset+=size;
        ram+=size;
    }
    if(notes) warnings.push(notes+" notes outside C-1 to B-3");
    if(effects.size) warnings.push("Player dependent FX "+[...effects].join(", "));
    if(buffer.byteLength>512*1024) warnings.push("Module exceeds 512 KiB");
    if(count>64) warnings.push("Extended pattern count");
    return {warnings,unused,ram,patterns:count-used.length,copy:new Blob(parts,{type:"audio/mod"})};
}

// Read external files before the strict MOD loader. Only unambiguous fixes
// go into the copy. Never invent missing patterns or sample payloads.
export function doctorMod(buffer){
    const layout=modLayout(buffer);
    const {count,length,channels,id}=layout;
    const bytes=new Uint8Array(layout.buffer.slice(0)), view=new DataView(bytes.buffer);
    let extended=0, invalid=0;
    const repairs=[],warnings=[...layout.warnings],sizes=[0],attackEnds=[0];
    if(channels!==4) warnings.push(channels+" channels / Advanced only");
    for(let n=1;n<=31;n++){
        const at=20+(n-1)*30, words=view.getUint16(at+22);
        sizes.push(words);
        let begin=view.getUint16(at+26), repeat=view.getUint16(at+28);
        if(repeat>1 && begin+repeat>words){
            const prefix="SMP "+n.toString(16).toUpperCase()+" / ";
            // Some early writers stored the start in bytes, but the length
            // in words. Only reinterpret a broken, word-aligned start.
            if(!(begin&1) && begin/2+repeat<=words){
                begin/=2;
                repairs.push(prefix+"convert byte loop start to words");
            }else if(begin>0 && words-begin>=2 && begin+repeat-words<=3){
                // Preserve a sustained sound when just the tail is missing.
                repeat=words-begin;
                repairs.push(prefix+"trim loop to sample end");
            }else{
                begin=0;
                repeat=1;
                repairs.push(prefix+"disable out-of-bounds loop");
            }
            view.setUint16(at+26,begin);
            view.setUint16(at+28,repeat);
        }
        attackEnds.push(ptAttackLength(words*2,{enabled:repeat>1,start:begin*2,length:repeat*2}));
        if(bytes[at+25]>64){
            repairs.push("SMP "+n.toString(16).toUpperCase()+" / volume "+bytes[at+25]+" to 64");
            bytes[at+25]=64;
        }
    }
    const counts=new Map();
    for(let p=0;p<count;p++){
        for(let cell=0;cell<64*channels;cell++){
            const at=1084+p*channels*256+cell*4;
            const slot=(bytes[at]&240)|(bytes[at+2]>>4), fx=bytes[at+2]&15, arg=bytes[at+3];
            const warn=(key,issue=true)=>{
                if(issue) invalid++;
                const entry=counts.get(key);
                if(entry) entry.n++;
                else counts.set(key,{n:1,where:"P"+p+" row "+Math.floor(cell/channels)+" CH "+(1+cell%channels)});
            };
            const period=view.getUint16(at)&4095;
            if(extendedPeriods[period]){
                extended++;
                warn("Extended "+extendedPeriods[period].name+" ("+period+")",false);
            }else if(period && !classicPeriods.has(period)) warn("Unknown period "+period);
            if(fx===8 || (fx===14 && [8,15].includes(arg>>4))) warn("Player dependent FX "+(fx===8?"8xx":"E"+(arg>>4).toString(16).toUpperCase()+"x"),false);
            if(slot>31) warn("Invalid sample number");
            else if(slot && !sizes[slot]) warn("Empty SMP "+slot.toString(16).toUpperCase());
            if(fx===11 && arg>=length) warn("Bxx outside song");
            if(fx===12 && arg>64) warn("Cxx above 40 hex");
            if(fx===13 && ((arg&15)>9 || (arg>>4)*10+(arg&15)>63)) warn("Invalid Dxx break");
            if(fx===9 && slot && arg && arg*256>=attackEnds[slot])
                warn(arg*256>=sizes[slot]*2?"9xx beyond sample":"9xx beyond loop end");
        }
    }
    for(const [key,{n,where}] of counts) warnings.push(key+" x"+n+" / first "+where);
    if(channels===4) warnings.push(...inspectMod(bytes.buffer).warnings.filter(w=>!w.startsWith("Player dependent")));
    const status=repairs.length?"REPAIR REQUIRED":invalid?"REVIEW":warnings.length?"EXTENDED / REVIEW":"CLASSIC";
    const summary=[id,channels+" CH",count+" patterns",sizes.filter(Boolean).length+" samples",
        extended+" extended notes",(invalid+repairs.length)+" issues",status].join(" / ");
    return {repairs,warnings,summary,status,buffer:bytes.buffer};
}
