import {profiles,harmony,inferChord} from "./arranger.mjs";
// Bounded YuE2 ABC dialect. Keep exact fractional row positions until quantization.
const pitch={C:0,D:2,E:4,F:5,G:7,A:9,B:11};
export const periods=[856,808,762,720,678,640,604,570,538,508,480,453,
    428,404,381,360,339,320,302,285,269,254,240,226,214,202,190,180,170,160,151,143,135,127,120,113];
const pc=n=>(n%12+12)%12;
function keySignature(key){
    const m=/^([A-G][#b]?)(m|min|maj)?$/i.exec(key);
    if(!m) throw Error("Unsupported key: "+key);
    const names=/^m(in)?$/i.test(m[2])?"Ab Eb Bb F C G D A E B F# C# G# D# A#":"Cb Gb Db Ab Eb Bb F C G D A E B F# C#";
    const n=names.split(" ").indexOf(m[1])-7;
    if(n<-7) throw Error("Unsupported key: "+key);
    return Object.fromEntries([...(n<0?"BEADGCF":"FCGDAEB").slice(0,Math.abs(n))].map(c=>[c,Math.sign(n)]));
}
export function parseScore(text,fromModel=false,rawVoices=false){
    if(!text || text.length>262144) throw Error("Invalid ABC size");
    const generated=fromModel||/^I:Triumph YuE2\s*$/m.test(text);
    const directed=generated && /^I:Triumph high /m.test(text);
    const voices={Vocal:[],Ins:[]};
    let key="",voice="Vocal", unit=2, signature={}, bpm=125, barLength=16;
    const meters=new Set();
    for(let line of text.split(/\r?\n/)){
        line=line.split("%")[0].trim();
        if(!line) continue;
        if(/^[A-Za-z]:/.test(line)){
            const val=line.slice(2).trim().split(/\s/)[0];
            switch(line[0]){
                case "M": {
                    const meter=line.slice(2).replace(/\s/g,"");
                    const time=/^(\d{1,2})\/(1|2|4|8|16|32)$/.exec(meter);
                    if(meter==="C"||meter==="C|") barLength=16;
                    else if(time && +time[1]>0) barLength=16*Number(time[1])/Number(time[2]);
                    else throw Error("Invalid ABC meter / "+meter);
                    if(barLength!==16) meters.add(meter);
                    break;
                }
                case "Q": bpm=Number(val.replace(/^1\/4=/,""))||125;break;
                case "L":
                    if(!/^1\/(1|2|4|8|16|32|64|128|256|512|1024)$/.test(val)) throw Error("Unsupported ABC length");
                    unit=16/Number(val.slice(2));break;
                case "K": key=val;signature=keySignature(val);break;
                case "V":
                    if(!Object.hasOwn(voices,val)) throw Error("Expected Vocal or Ins");
                    voice=val;break;
            }
            continue;
        }
        for(const part of line.replace(/\|\]$/,"|").split("|")){
            let s=part.trim();
            if(!s) continue;
            const bars=voices[voice];
            if(bars.length>=512) throw Error("Score too long");
            if(/^Z\d*$/.test(s)){
                const count=Number(s.slice(1)||1);
                if(count>512 || !count) throw Error("Invalid rest");
                for(let i=0;i<count;i++) bars.push([{time:0,tone:null,tie:false}]);
                continue;
            }
            let time=0;
            const bar=[],acc={};
            while(s){
                const m=/^(?:"([^"]*)"\s*)?([\^_=]{0,2})([a-gA-Gzx])([,']*)(\d*)(\/\d*)?(-?)/.exec(s);
                if(!m) throw Error("Unsupported ABC: "+s.slice(0,14));
                const [,symbol,alter,note,oct,num,den,tie]=m;
                const duration=unit*Number(num||1)/(den?Number(den.slice(1)||2):1);
                if(!(duration>0 && time+duration<=barLength*(rawVoices?1.25:1))) throw Error("Invalid ABC bar length");
                const letter=note.toUpperCase(), id=note+oct;
                if(alter) acc[id]=alter==="="?0:alter.length*(alter[0]==="^"?1:-1);
                const tone=note==="z"||note==="x"?null:pitch[letter]+(acc[id]??signature[letter]??0)
                    +12*((note===letter?0:1)+(oct.startsWith(",")?-1:1)*oct.length);
                const chord=harmony(symbol);
                bar.push({time:time*16/barLength,tone,tie:!!tie,chord});
                s=s.slice(m[0].length).trimStart();
                if(time+duration===time) throw Error("Invalid duration");
                time+=duration;
            }
            if(time!==barLength){
                if(!rawVoices||time<barLength*.75)throw Error("Incomplete ABC bar");
                // Quantize a slightly uneven model measure to the MOD grid.
                for(const note of bar)note.time*=barLength/time;
            }
            bars.push(bar);
        }
    }
    const {Vocal,Ins}=voices;
    if(Vocal.length && Ins.length && Vocal.length!==Ins.length) throw Error("Unequal ABC voices");
    const count=Math.max(Vocal.length,Ins.length);
    if(rawVoices){
        if(Vocal.length!==4||Ins.length!==4)throw Error("Expected four complete measures in both voices");
        const rows=line=>{
            const map=new Map();
            let held;
            line.forEach((bar,i)=>bar.forEach(e=>{
                if(held==null||held!==e.tone)map.set(i*16+e.time,e.tone);
                held=e.tie?e.tone:null;
            }));
            return map;
        };
        return {Vocal:rows(Vocal),Ins:rows(Ins)};
    }
    const first=Array.from({length:count},(_,i)=>i).find(i=>[Vocal,Ins].some(v=>v[i]?.some(e=>e.tone!==null)));
    if(first===undefined || count<4) throw Error("Need four bars with melody");
    // Prefer a consistent voice, unless a generated section hands the
    // melody to the other voice and leaves only a pickup in the first.
    let previousVoice="Vocal";
    function windowAt(start){
        const chords=new Map();
        let latest=-Infinity;
        const ties=new Set();
        function grid(bars){
            const rows=new Map();
            let tied=null;
            bars.slice(0,start+4).forEach((bar,i)=>{
                for(const e of bar){
                    const row=(i-start)*16+Math.min(15,Math.round(e.time));
                    if(e.chord){
                        if(row>0)chords.set(row,e.chord);
                        else if(row>=latest){latest=row;chords.set(0,e.chord);}
                    }
                    if(row===0 && tied!==null && tied===e.tone)ties.add(rows);
                    if(row>=0 && (tied===null || tied!==e.tone || !row)) rows.set(row,e.tone);
                    tied=e.tie?e.tone:null;
                }
            });
            return rows;
        }
        const a=grid(Vocal),b=grid(Ins);
        const hasNotes=v=>[...v.values()].some(t=>t!==null);
        const attacks=v=>[...v.values()].filter(t=>t!==null).length;
        const weight=v=>attacks(v)+new Set([...v.values()].filter(n=>n!=null)).size;
        const instrumental=generated && (weight(b)>weight(a) ||
            (!directed && weight(b)===weight(a) && previousVoice==="Ins"));
        const [primary,secondary]=instrumental?[b,a]:[a,b];
        previousVoice=instrumental?"Ins":"Vocal";
        const [lead,extra]=hasNotes(primary)?[primary,hasNotes(secondary)?secondary:new Map()]:[secondary,new Map()];
        const silent=!hasNotes(lead);
        const scale=Object.keys(pitch).map(n=>pc(pitch[n]+(signature[n]||0))).sort((a,b)=>a-b);
        return {lead,extra,chords,scale,bpm,key,silent,tied:ties.has(lead),voice:lead===a?"Vocal":"Ins",adapted:[...meters].join(", ")};
    }
    const start=generated && /^I:Triumph phrases /m.test(text)?0:Math.min(first,count-4);
    const main=windowAt(start);
    if(main.silent)throw Error("No notes after quantization");
    const parts=[main];
    for(let i=start+4;i+4<=count && parts.length<100;i+=4){
        const part=windowAt(i);
        if(part)parts.push(part);
    }
    const mapping=generated && /^I:Triumph phrases ([\d,]+)\s*$/m.exec(text);
    const phraseMap=mapping?mapping[1].split(",").slice(0,100).map(Number):undefined;
    const hook=generated?Number(text.match(/^I:Triumph hook (\d+)/m)?.[1]):NaN;
    return {...main,parts,generated,directed,phraseMap,hook:Number.isInteger(hook)?hook:undefined};
}


// Only generated ABC may be shortened or repeated. Returned text must itself
// pass strict import so Save ABC and a later Load ABC reproduce the same result.
export function recoverScore(text){
    if(!text || text.length>262144) throw Error("No usable score / Retry");
    const header=[],parts={Vocal:[],Ins:[]};
    let voice="Vocal";
    for(let line of text.split(/\r?\n/)){
        line=line.split("%")[0].trim();
        if(!line) continue;
        if(/^V:/.test(line)){
            const id=line.slice(2).trim().split(/\s/)[0];
            if(!Object.hasOwn(parts,id)) break;
            voice=id;
        }else if(/^[MLKQ]:/.test(line)){
            if(parts.Vocal.length||parts.Ins.length)break;
            header.push(line);
        }else if(!/^[A-Za-z]:/.test(line)){
            for(const bar of line.split("|")){
                const part=parts[voice];
                if(part.length>=16)break;
                const s=bar.trim();
                if(/^Z\d+$/.test(s)){
                    for(let i=0;i<Math.min(16,+s.slice(1));i++)part.push("Z");
                }else if(s && s!=="]")part.push(s);
            }
        }
    }
    // Keep matching bars in both voices. Never invent pitches for missing notes.
    for(let count=Math.min(16,Math.max(parts.Vocal.length,parts.Ins.length));count>0;count--){
        for(const names of [["Vocal","Ins"],["Ins"],["Vocal"]]){
            if(names.some(name=>parts[name].length<count))continue;
            const lines=header.slice();
            for(const name of names){
                const bars=parts[name].slice(0,count);
                while(bars.length<4)bars.push(bars[bars.length%count]);
                lines.push("V: "+name,bars.join("|")+"|");
            }
            const abc=lines.join("\n")+"\n";
            try{
                parseScore(abc);
                return {abc,notice:count<4?"Repeated "+count+" bar(s)":"Recovered complete bars"};
            }catch{ /* Try a shorter complete prefix. */ }
        }
    }
    throw Error("No complete melody bar / Retry");
}

export function arrange({lead,extra,chords,scale,section,lockedHarmony,directed},slots,enabled,style){
    const preset=profiles[style]||profiles.Custom;
    const rows=Array.from({length:64},()=>Array(4).fill(null));
    const put=(r,c,i,p,effect=0,param=0)=>{
        if(enabled[c]) rows[r][c]={instrument:slots[i],period:periods[p],effect,param};
    };
    const fx=(r,c,effect,param)=>{
        if(enabled[c]) rows[r][c]={period:0,instrument:0,effect,param};
    };
    // Transpose a whole voice together. Fold only outliers beyond the three MOD octaves.
    function register(events){
        const notes=[...events.values()].filter(n=>n!==null);
        const lo=Math.min(...notes),hi=Math.max(...notes);
        let shift=12;
        if(hi+shift>35) shift-=12*Math.ceil((hi+shift-35)/12);
        if(lo+shift<0) shift+=12*Math.ceil((-lo-shift)/12);
        return n=>n+shift>=0 && n+shift<36?n+shift:12+pc(n);
    }
    const pitchLead=register(lead),pitchExtra=register(extra);
    let chord,arp=true,lastLead,held=0,arpStart=0;
    for(let r=0;r<64;r++){
        const step=r%16,bar=r>>4;
        if(lead.has(r)){
            const n=lead.get(r);
            if(n===null){fx(r,0,12,0);lastLead=undefined;}
            else{
                const p=pitchLead(n);
                const distance=Math.abs(p-lastLead);
                // Slide to a nearby pitch on selected offbeats, without retriggering.
                const glide=section ? held>=1 && !lead.has(r+1) && step>=4 && step%2===0 : step%8===6;
                if(distance>0 && distance<=3 && glide && enabled[0]){
                    rows[r][0]={instrument:0,period:periods[p],effect:3,
                        param:Math.ceil(Math.abs(periods[p]-periods[lastLead])/5)};
                }else put(r,0,0,p);
                lastLead=p;held=0;
            }
        }else if(lastLead!==undefined && ++held>=2){
            if(step===15 && bar===3) fx(r,0,10,0x03);
            else if(section && step===15 && lead.get(r+1)===null)fx(r,0,10,0x02);
            else if(!section || held>=3)fx(r,0,4,style==="Ambient"?0x22:section?0x32:0x34);
        }
        const change=chords.has(r)||(!chords.size && step===0);
        if(change) chord=chords.get(r)||inferChord(lead,r,scale)||chord;
        if(chord){
            const b=change?"r":step===14&&bar%2?"o":preset.bass[step];
            const offset={r:0,f:chord.fifth,o:12,t:chord.third}[b];
            if(offset!==undefined)put(r,1,1,chord.root+offset);
            // Approach the next root from the previous chord, a scale step away.
            const next=chords.get(r+2);
            if(!lockedHarmony && section && step%8===6 && next && next.root!==chord.root && style!=="Ambient"){
                const target=next.root+12;
                const dir=(next.root-chord.root+12)%12<=6?1:-1;
                const passing=[1,2,3].map(d=>target-dir*d).find(n=>scale.includes(n%12));
                if(passing!==undefined)put(r,1,1,passing>18?passing-12:passing);
            }
        }
        // A short break before the last fill leaves room for the turnaround.
        let hit=(bar===1?preset.turn:preset.beat)[step];
        if(!directed && bar===3 && step>=12)hit=preset.fill[step-12];
        if(!directed && bar===3 && step>=10 && step<12)hit=".";
        if(!directed && section && style!=="Ambient"){
            if(step===15 && bar===1 && hit==="." && !lead.has(r))hit="s";
            if(step===7 && bar===2 && section==="Chorus" && hit===".")hit="k";
            if(hit==="h" && lead.has(r) && lead.has(r+1) && step%4!==2)hit=".";
        }
        if(hit!=="."){
            const instrument={K:2,k:2,S:3,s:3,h:4}[hit];
            let volume=hit==="h"?(step%4===2?29:19):hit==="s"||hit==="k"?24:0;
            if(section && hit==="h")volume+=section==="Chorus"?3:bar%2?-3:0;
            const roll=!directed && section && bar===3 && step>=12 && instrument===3;
            put(r,2,instrument,roll?10+(step-12):12,volume?12:0,volume);
        }
        if(extra.has(r)){
            const n=extra.get(r);
            arp=n===null;
            if(!arp)put(r,3,5,pitchExtra(n));
            else fx(r,3,12,0);
        }
        if(arp && chord){
            const trigger=change || step%preset.pulse===0 || extra.has(r);
            if(trigger)arpStart=r;
            const color=chord.seventh && (arpStart%8>=4);
            // First inversion on alternating bars; keep the highest note inside B-3.
            const invert=!color && bar%2 && arpStart%16>=8;
            const param=color?chord.third*16+chord.seventh:
                invert?(chord.fifth-chord.third)*16+12-chord.third:chord.fx;
            if(trigger)put(r,3,5,12+chord.root+(invert?chord.third:0),0,param);
            else fx(r,3,0,param);
        }
    }
    return rows;
}
