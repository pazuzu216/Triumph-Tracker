import {ensemble} from "./ensemble.mjs";
import {harmony} from "./arranger.mjs";
import {guide,leadState} from "./music.mjs";
import {arrange,periods} from "./composer.mjs";
import {shapePhrase} from "./arranger.mjs";

const forms={
    1:"V",2:"VC",4:"IVCO",8:"IVCVCBCO",16:"IIVVCVVCBBVCCVCO"
};
const names={I:"Intro",V:"Verse",C:"Chorus",B:"Bridge",O:"Outro"};
export const sections=["Auto",...Object.values(names)];

export function sequence(count,section="Auto",mode="Song"){
    if(!Number.isInteger(count)||count<1||count>100) throw Error("Unsupported pattern count");
    if(section!=="Auto")return Array(count).fill(section);
    if(mode==="Pattern")return ["Pattern"];
    if(mode==="Variation"||mode==="Rebuild CH")return [mode];
    if(mode==="Continue" && count===1)return ["Verse"];
    let form=forms[count]||({3:"VCO",5:"IVBCO",6:"IVCVCO",7:"IVCCBCO"})[count];
    if(!form)form="I"+"VCVCVVCBVCVCBVCVCCVBC".repeat(5).slice(0,count-4)+"BCO";
    return [...form].map((letter,i)=>mode==="Continue" && letter==="I"?"Verse":names[letter]);
}

// Read pitches rather than editor key codes, so imported MODs work too.
export function readMotif(pattern,channel){
    const lead=new Map(),tones=[];
    for(const [row,cells] of pattern.entries()){
        const n=cells[channel];
        if(n.period){
            const p=periods.reduce((a,b)=>Math.abs(n.period-a)<=Math.abs(n.period-b)?a:b);
            const pitch=periods.indexOf(p)-12;
            lead.set(row,pitch);
            tones.push((pitch+12)%12);
        }else if(n.effect===12 && !n.param)lead.set(row,null);
    }
    if(!tones.length)throw Error("No notes on source CH"+(channel+1)+" / select another");
    const major=[0,2,4,5,7,9,11];
    const candidates=Array.from({length:12},(_,i)=>major.map(d=>(d+i)%12).sort((a,b)=>a-b));
    const fit=scale=>tones.filter(p=>scale.includes(p)).length;
    const scale=candidates.sort((a,b)=>fit(b)-fit(a))[0];
    return {lead,extra:new Map(),chords:new Map(),scale};
}

function move(n,scale,steps){
    const dir=Math.sign(steps);
    for(let i=0;i<Math.abs(steps);i++){
        do{n+=dir;}while(!scale.includes((n%12+12)%12));
    }
    return n;
}

// Scale degrees relative to the drone. Retain explicit chord changes in the input.
const motion={Intro:[0,0,-2,-1],Verse:[0,-2,2,-1],Chorus:[2,-1,0,-2],Bridge:[3,1,-2,-1],Outro:[-2,-1,0,0]};
function develop(score,section,index,variation,fullSong){
    const {lead,scale}=score;
    const chords=new Map(score.chords);
    const base=chords.values().next().value;
    const degrees=motion[section];
    const reharmonize=fullSong && degrees && base && scale.includes(base.root)
        && [...chords.values()].every(c=>c.root===base.root && c.fx===base.fx && c.seventh===base.seventh);
    if(reharmonize){
        chords.clear();
        degrees.forEach((degree,i)=>{
            const root=(move(base.root,scale,degree)+12)%12;
            const third=move(root,scale,2)-root,fifth=move(root,scale,4)-root;
            chords.set(16*i,degree===0?base:{root,third,fifth,fx:16*third+fifth});
        });
    }
    const notes=new Map();
    const shift=(variation+index)%3;
    // Bring back the same hook in each chorus, with a different ending.
    for(const [row,n] of lead){
        if(n===null){notes.set(row,null);continue;}
        let step=0;
        if(section==="Chorus")step=row%8===0?0:2;
        if(section==="Bridge")step=-2;
        if(section==="Intro"||section==="Outro")step=-7;
        if(reharmonize)step=degrees[row>>4]+(section==="Chorus"?7:0);
        if((variation||index||section==="Variation") && section!=="Rebuild CH"){
            if(row>=48 && row%4!==0)step+=shift===1?-1:1;
            if(section==="Verse" && row%8===4)step+=shift-1;
            if(section==="Variation" || variation && section==="Verse"){
                if(row%8===0 || row%4===2)step+=([2,-2,1])[shift];
            }
        }
        // Answer a repeated two-bar motif with a changed ending.
        if(fullSong && degrees && row>=40 && section!=="Chorus" &&
            lead.get(row-32)===n && row%8!==0)step+=section==="Bridge"?-2:1;
        notes.set(row,move(n,scale,step));
    }
    // A sparse melody may have no notes on the selected subdivisions.
    if(variation && [...lead].every(([r,n])=>notes.get(r)===n)){
        const [r,n]=[...lead].find(([,p])=>p!==null);
        notes.set(r,move(n,scale,shift===1?-2:2));
    }
    const extra=new Map(score.extra);
    if(reharmonize)for(const [row,n] of extra)if(n!==null)extra.set(row,move(n,scale,degrees[row>>4]));
    return {...score,lead:notes,extra,chords};
}

// Keep the source phrase and its variation attached when moving or copying a part.
export function songParts(form){
    const used={};
    return form.map((section,index)=>{
        const repeat=used[section]||0;
        used[section]=repeat+1;
        return {section,index,repeat,transpose:0,take:0,mute:0};
    });
}

export function readOrder(text){
    const {format,parts}=JSON.parse(text)??{};
    const valid=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
    if(format!=="TriumphOrder/1" || !Array.isArray(parts) || !valid(parts.length,1,100))
        throw Error("Choose a Triumph order with 1–100 parts");
    return parts.map((entry,i)=>{
        const {section,index,repeat,transpose,take,mute}=entry??{};
        if(!sections.slice(1).includes(section)||!valid(index,0,99)||!valid(repeat,0,99)||
            !valid(transpose,-12,12)||!valid(take,0,3)||!valid(mute,0,15))
            throw Error("Invalid order at POS "+i);
        return {section,index,repeat,transpose,take,mute};
    });
}

export function arrangement(score,slots,enabled,style,form,baseVariation=0,isolated=false,adaptive=false,ending="Fade",music){
    const parts=typeof form[0]==="string"?songParts(form):form;
    const sources=score.parts||[score];
    const sourceIndex=index=>score.phraseMap?.[index]??index;
    const themes=new Map();
    for(const {section,index} of parts){
        const source=sources[sourceIndex(index)];
        if(source&&!source.silent&&!themes.has(section))themes.set(section,source);
    }
    const phrases=sources.filter(s=>!s.silent);
    const patterns=parts.map(({section,index,repeat,transpose=0,take=0,mute=0},pos)=>{
        const variation=baseVariation+take;
        const motif=section==="Chorus"?1:section==="Bridge"?2:0;
        const fixed=score.directed && music?.fixed && section==="Chorus" && !parts[pos].locked && !parts[pos].override;
        const part=(fixed && sources[score.hook]) || sources[sourceIndex(index)] || themes.get(section) || phrases[motif%phrases.length] || score;
        if(part.silent)return Array.from({length:64},(_,r)=>enabled.map(on=>
            on && !r?{period:0,instrument:0,effect:12,param:0}:null));
        // A supplied YuE2 phrase already contains the pitches for its chords.
        // Develop missing sections and explicit Takes only.
        const current=score.generated && sources[sourceIndex(index)] && !variation ? part :
            develop(part,section,index,variation,form.length>1);
        if(!enabled[0] && section==="Rebuild CH") current.lead=part.lead;
        const shaped=score.generated?shapePhrase(current,section,adaptive):current;
        // The model already wrote the response. Preserve its melody on both sides of A/B.
        if(score.directed)shaped.lead=current.lead;
        const phrase=guide(shaped,music,pos,parts[pos],score.parts?.[score.hook]);
        const directed=music?.directed && !parts[pos].locked && !parts[pos].override;
        if(directed){
            phrase.directed=true;
            const next=parts[pos+1];
            const change=next && (music.labels?.length?harmony(music.labels[(4*pos+4)%music.labels.length]):
                sources[sourceIndex(next.index)]?.chords.get(0));
            if(change)phrase.nextRoot=(change.root+(next.transpose||0)-transpose+12*3)%12;
        }
        const rows=arrange(phrase,slots,enabled,style);
        if(score.generated)backing(rows,phrase,slots,enabled,style,repeat);
        const clear=(row,ch)=>{if(enabled[ch])rows[row][ch]=null;};
        const cut=(row,ch)=>{if(enabled[ch])rows[row][ch]={period:0,instrument:0,effect:12,param:0};};
        // Keep a repeated verse light, build into each approaching chorus.
        if(!directed && form.length>1 && section==="Verse" && parts[parts.findLastIndex(p=>p.index===index)+1]?.section!=="Chorus"){
            for(let r=58;r<64;r++)clear(r,2);
            if(enabled[2])rows[60][2]={instrument:slots[3],period:periods[12],effect:12,param:32};
        }
        let extraPlaying=false;
        for(let r=0;r<64;r++){
            if(phrase.extra.has(r))extraPlaying=phrase.extra.get(r)!==null;
            if(section==="Intro"){
                if(r<16 && enabled[0] && enabled[3])clear(r,0);
                if(r<32)clear(r,2);
                if(!repeat && r<16)clear(r,1);
            }
            if(section==="Bridge"){
                if(r%4!==0)clear(r,2);
                if(r<32 && !extraPlaying)clear(r,3);
                if(r%8!==0)clear(r,1);
            }
            if(!directed && section==="Chorus" && r%8===3 && enabled[2]){
                rows[r][2]={instrument:slots[4],period:periods[14],effect:12,param:22};
            }
            if(section==="Verse" && !repeat && r>=32 && r<48 && enabled[0] && !extraPlaying){
                clear(r,3);
                if(r===32)cut(r,3);
            }
            if(section==="Outro" && (pos!==parts.length-1 || ending==="Fade")){
                if(r>=32)clear(r,2);
                // Let the last chord land before fading out. A tied or
                // resting lead keeps its original articulation on row 48.
                if(r>48 || (r===48 && !score.generated)){
                    for(let ch=0;ch<4;ch++){
                        if(!enabled[ch])continue;
                        if(r===63)cut(r,ch);
                        else rows[r][ch]={period:0,instrument:0,effect:10,param:1};
                    }
                }
            }
        }
        if(directed)ensemble(rows,phrase,parts,pos,slots,enabled,style,music.log);
        else if(variation||repeat){
            const offset=(variation+repeat)%4;
            // Alter each accompaniment independently, even when melody is locked.
            if(enabled[2] && section!=="Intro" && section!=="Bridge"){
                const row=9+offset*2;
                rows[row][2]={instrument:slots[3],period:periods[10+offset],effect:12,param:30};
            }
            if(enabled[1]){
                for(let i=0;i<rows.length;i++){
                    const bass=rows[i][1];
                    if(!bass?.period || i%16===0 || (i+offset)%3)continue;
                    const n=periods.indexOf(bass.period);
                    bass.period=periods[n<12?n+12:n-12];
                }
            }
            if(enabled[3]){
                const accent=rows.find((r,i)=>i>=16&&r[3]?.period&&(!score.generated||r[3].param&&r[3].effect===0));
                if(accent){
                    const n=periods.indexOf(accent[3].period);
                    accent[3].period=periods[n>=12?n-12:n+12];
                }
            }
        }
        if(section==="Bridge" && phrase.extra.get(0)==null)cut(0,3);
        if(section==="Intro" && pos){
            if(enabled[3])cut(0,0);
            if(!repeat)cut(0,1);
            cut(0,2);
        }
        if(section==="Outro" && (pos!==parts.length-1 || ending==="Fade"))cut(32,2);
        for(let ch=0;ch<4;ch++){
            if(!enabled[ch])continue;
            if(mute & (1<<ch)){
                for(let r=0;r<64;r++)clear(r,ch);
                if(pos)cut(0,ch);
            }else if(transpose && ch!==2){
                let last;
                for(const row of rows){
                    const cell=row[ch];
                    if(!cell?.period)continue;
                    let pitch=periods.indexOf(cell.period)+transpose;
                    if(pitch<0)pitch+=12;
                    if(pitch>=periods.length)pitch-=12;
                    cell.period=periods[pitch];
                    if(cell.effect===3 && last)cell.param=Math.ceil(Math.abs(cell.period-last)/5);
                    last=cell.period;
                }
            }
        }
        // A held note may have different 0xy commands on subsequent rows.
        let root;
        for(const row of rows){
            const cell=row[3];
            if(!cell)continue;
            if(cell.period)root=cell;
            if(cell.effect===12 && !cell.param)root=null;
            if(root && !cell.effect && cell.param){
                const top=Math.max(cell.param>>4,cell.param&15);
                let pitch=periods.indexOf(root.period);
                while(pitch+top>=periods.length)pitch-=12;
                root.period=periods[pitch];
            }
        }
        return rows;
    });
    if(score.generated){
        connect(patterns,parts,sources,sourceIndex,isolated);
        patterns.forEach((rows,i)=>{
            const {section,repeat,index,mute}=parts[i];
            if(music?.directed && !parts[i].locked && !parts[i].override)return;
            if(style==="Ambient" || !["Verse","Chorus"].includes(section))return;
            const on=c=>enabled[c] && !(mute&(1<<c));
            const phase=(index+repeat)%4;
            for(let bar=0;bar<4;bar++){
                const r=bar*16+[7,11,5,9][(phase+bar)%4];
                if(rows[r][0]?.period||rows[r+1][0]?.period)continue;
                if(on(2) && !rows[r][2])rows[r][2]={instrument:slots[2],period:periods[12],effect:12,param:28};
                const bass=rows[bar*16][1];
                if(on(1) && bass?.period && !rows[r][1] && !rows[r+1][1])
                    rows[r][1]={...bass,effect:12,param:32};
            }
            if(on(3)&&on(0)&&section==="Verse"&&!repeat&&!rows.slice(33,48).some(row=>row[3])){
                const notes=rows.slice(16,32).map(row=>row[0]).filter(n=>n?.period).slice(-2);
                notes.forEach((n,j)=>{
                    const at=37+6*j;
                    if(leadState(rows).slice(at,at+2).some(Boolean))return;
                    rows[at][3]={instrument:slots[5],period:n.period,effect:12,param:23};
                    rows[at+2][3]=cutNote();
                });
            }
            if(on(2)&&section==="Chorus"){
                const r=57+phase%3*2;
                if(!rows[r][2])rows[r][2]={instrument:slots[3],period:periods[11+phase],effect:12,param:26+phase*5};
            }
        });
    }
    return patterns;
}

export function layout(song,pos,mode,patterns,form){
    const replace=mode==="Song",append=mode==="Continue";
    const start=replace?0:append?song.length:pos;
    const length=replace||append?start+patterns.length:song.length;
    if(length>128)throw Error("Song exceeds 128 positions");
    const bank=replace?[]:song.patterns.slice();
    const table=replace?Array(128).fill(0):Array.from(song.patternTable);
    const labels=replace?[]:(song.patternNames||[]).slice();
    const occupied=new Set(table);
    patterns.forEach((pattern,i)=>{
        let id=bank.length;
        if(!replace){
            const hole=bank.findIndex((p,n)=>!p&&!occupied.has(n));
            if(hole>=0)id=hole;
            while(occupied.has(id))id++;
        }
        if(id>=100)throw Error("Not enough free patterns (100 max)");
        occupied.add(id);
        bank[id]=pattern;
        table[start+i]=id;
        labels[id]=form[i]+" "+(i+1);
    });
    return {start,patterns:bank,patternTable:table,length,patternNames:labels};
}

function cutNote(){
    return {period:0,instrument:0,effect:12,param:0};
}

// Vary the accompaniment around the actual attacks, leaving authored voices alone.
function backing(rows,phrase,slots,enabled,style,repeat){
    const {lead,chords,section}=phrase;
    const chorus=section==="Chorus",quiet=style==="Ambient";
    const attack=r=>lead.get(r)!=null;
    let pitch,previousArp;
    for(let r=0;r<64;r++){
        const step=r%16,row=rows[r];
        if(lead.has(r))pitch=lead.get(r);
        const busy=[0,1,2,3].filter(d=>attack(r+d)).length>=2;
        if(!phrase.directed && enabled[2]&&!quiet && r<58){
            // Make room on dense beats, put ghost notes into the gaps.
            if(step%4===2 && row[2]?.instrument===slots[4] && attack(r) && busy && !chorus)row[2]=null;
            if(!row[2] && step%8===7 && !attack(r) && !attack(r+1) && !attack(r-1))
                row[2]={instrument:slots[3],period:periods[11],effect:12,param:20};
            if(step===11 && attack(r) && !row[2] && (chorus||repeat))
                row[2]={instrument:slots[2],period:periods[12],effect:12,param:27};
        }
        if(!phrase.directed && enabled[1] && !quiet && !chords.has(r) && step!==0 && !chords.has(r+2)){
            const kick=row[2]?.instrument===slots[2];
            if(row[1]?.period && !kick && step%4!==0 &&
                ((!chorus && busy) || (step===6 && repeat%2)))row[1]=cutNote();
            if(kick && chorus && !row[1] && step%4!==0){
                const root=rows.slice(0,r).reverse().find(a=>a[1]?.period)?.[1];
                if(root)row[1]={...root};
            }
        }
        const arp=row[3];
        if(!enabled[3] || !arp?.period || arp.effect || !arp.param)continue;
        let end=r+1;
        while(end<64 && !rows[end][3]?.period && rows[end][3]?.effect===0 && rows[end][3].param)end++;
        const root=periods.indexOf(arp.period),third=arp.param>>4,fifth=arp.param&15;
        const candidates=[[root,third,fifth]];
        if(third>0 && third<fifth && fifth<12){
            candidates.push([root+third,fifth-third,12-third],[root+fifth,12-fifth,12+third-fifth]);
        }
        const melody=rows.slice(r,end).map(a=>a[0]?.period).filter(Boolean).map(p=>periods.indexOf(p));
        let best=Infinity;
        for(const [base,x,y] of candidates){
            for(let n=base%12;n+y<36;n+=12){
                const cost=Math.abs(n-(previousArp??15))+.4*Math.abs(n-15)+
                    melody.filter(m=>[n,n+x,n+y].some(t=>Math.abs(t-m)<=1)).length*3;
                if(cost>=best)continue;
                best=cost;
                arp.period=periods[n];
                for(let j=r;j<end;j++)rows[j][3].param=x*16+y;
            }
        }
        previousArp=periods.indexOf(arp.period);
        if(busy && end-r>=2 && (!chorus || step%8===4)){
            const stop=r+Math.floor((end-r)/2);
            rows[stop][3]=cutNote();
            for(let j=stop+1;j<end;j++)rows[j][3]=null;
        }else if(pitch==null && end-r>=4 && !quiet && step%8===4 &&
            ![1,2,3].some(d=>attack(r+d))){
            // Short chord-tone answer instead of another sustained arpeggio.
            for(let d=0;d<4;d++)rows[r+d][3]=d%2?cutNote():
                {instrument:slots[5],period:periods[previousArp+(d?arp.param>>4:arp.param&15)],effect:12,param:26};
        }
    }
}

function connect(patterns,parts,sources,sourceIndex,isolated){
    const unique=i=>parts.filter(p=>p.index===i).length===1;
    for(let pos=0;pos<patterns.length;pos++){
        const rows=patterns[pos],next=patterns[pos+1],index=parts[pos].index;
        for(let r=14;r<64;r+=16){
            const bass=rows[r][1],target=r===62?next?.[0][1]:rows[r+2][1];
            if(!bass?.period||!target?.period || (r===62&&!unique(index)))continue;
            const n=periods.indexOf(bass.period),dest=periods.indexOf(target.period);
            if(Math.abs(n-dest)<10 || Math.abs(n-dest)===12)continue;
            const before=periods.indexOf(rows.slice(0,r).findLast(row=>row[1]?.period)?.[1].period);
            const targets=r===62 && !unique(parts[pos+1].index)?[dest]:[dest%12,dest%12+12];
            let best=Infinity;
            for(const from of [n%12,n%12+12])for(const to of targets){
                const cost=3*Math.abs(to-from)+Math.abs(from-(before<0?n:before))+Math.abs(to-dest)*.25;
                if(cost>=best)continue;
                best=cost;
                bass.period=periods[from];
                target.period=periods[to];
            }
        }
        if(!pos || isolated || !unique(index) || !unique(parts[pos-1].index))continue;
        const src=sourceIndex(index),prev=sourceIndex(parts[pos-1].index);
        if(src!==prev+1 || !sources[src]?.tied || sources[src].voice!==sources[prev]?.voice)continue;
        const first=rows[0][0];
        const prior=patterns[pos-1].map(row=>row[0]);
        const last=prior.findLast(c=>c?.period || (c?.effect===12&&!c.param));
        const sounding=prior.findLast(c=>c?.instrument || (c?.effect===12&&!c.param));
        if(first?.period && first.period===last?.period && first.instrument===sounding?.instrument)
            rows[0][0]=null;
    }
}

export function expression(rows,section,volume,echo){
    const idle=c=>!c || (!c.effect&&!c.param&&!c.period&&!c.instrument);
    for(let r=0;r<64;r++){
        const n=rows[r][0];
        if(!n?.instrument || !n.period || n.effect || n.param)continue;
        const weight=section==="Chorus" ? 1.08 : section==="Verse" ? .89 : 1;
        const level=Math.min(64,Math.max(1,Math.round(volume*weight*(r%4===0 ? 1 : r%2 ? .7 : .84))));
        n.effect=12;n.param=level;
        if(r%16===14 && idle(rows[r+1][0]) && section==="Verse"){
            n.effect=14;n.param=0xd1;
        }else if(r%8===6 && idle(rows[r+1][0]) && rows[r+2]?.[0]?.instrument){
            rows[r+1][0]={instrument:0,period:0,effect:14,param:0xc3};
        }
        if(r+4>=64 || !echo || r%8!==0 || section==="Outro")continue;
        // Require an explicit cut before borrowing CH4 for an echo.
        const previous=rows.slice(0,r+1).findLast(row=>row[3])?.[3];
        if(previous?.effect===12 && !previous.param &&
           rows.slice(r+1,r+5).every(row=>idle(row[3])&&!row[0]?.period)){
            rows[r+3][3]={...n,effect:12,param:Math.max(1,Math.round(level*.32))};
            rows[r+4][3]=cutNote();
        }
    }
}
