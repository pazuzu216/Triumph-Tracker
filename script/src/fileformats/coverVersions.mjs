import {coverDirection,NoAccompaniment} from "./coverArrange.mjs";
import {coverCreativity,defaultCreativity} from "./coverCreativity.mjs";

// Only an explicit YuE2 lead can change CH1 within one layout. Preserve
// replies and borrowed channels even when the theme itself varies.
export function coverChanges(reference,buffer,{channels=false,ticks,varyLead=false}={}){
    const a=new DataView(reference),b=new DataView(buffer);
    const size=1024*a.getUint8(950);
    if(a.byteLength!==b.byteLength||size!==1024*b.getUint8(950))throw Error("Cover layout changed");
    const changes=[],counts=[0,0,0],patterns=new Set();
    let time=0,bpm=125;
    for(let r=0;r<size/16;r++){
        const offset=1084+16*r;
        const tick=ticks?.[r];
        const protectedMask=(varyLead&&tick?.lead?.voice!=="answer"?0:1)|
            (tick?.answerSpace||tick?.reply?8:0)|(tick?.reserved||0);
        const first=2.5/bpm;
        for(let ch=0;ch<4;ch++){
            const p=offset+4*ch;
            const cell=b.getUint32(p);
            if((cell&0xf00)===0xf00&&(cell&255)>=32)bpm=cell&255;
            if(cell!==a.getUint32(p)){
                if(!channels&&(protectedMask&(1<<ch)))throw Error("Cover melody changed");
                if(changes.at(-1)?.row!==r)changes.push({row:r,time});
                if(ch)counts[ch-1]++;
                patterns.add(r>>6);
            }
        }
        time+=first+12.5/bpm;
    }
    // Store only pattern data for the reference. Reuse the take's own
    // samples for instant A/B even after a restart.
    return {counts,patterns:[...patterns],changes,reference:reference.slice(1084,1084+size)};
}

export function withPatterns(buffer,reference){
    const result=buffer.slice(0);
    new Uint8Array(result,1084,reference.byteLength).set(new Uint8Array(reference));
    return result;
}

export function passages(changes){
    const out=[];
    for(const point of changes){
        const last=out.at(-1);
        if(!last||(point.row>>6)!==(last.row>>6)||point.time-last.time>=1.5)out.push(point);
    }
    return out;
}

// One byte per row is enough to remember lead, reply and borrowed
// channels. Rebuild the gates from each MOD's own note onsets on playback.
export function melodyMask(gates){
    return Uint8Array.from(gates,row=>Object.keys(row).reduce((mask,ch)=>
        row[ch]==="Melody"?mask|(1<<ch):mask,0));
}

export function backingGates(buffer,mask){
    const data=new DataView(buffer);
    return Array.from(mask,(bits,i)=>{
        const row={};
        for(let ch=0;ch<4;ch++)if(data.getUint16(1084+16*i+4*ch)&4095)
            row[ch]=bits&(1<<ch)?"Melody":"Backing";
        return row;
    });
}

const roll=()=>crypto.getRandomValues(new Uint32Array(1))[0];

// Prefer the least represented direction among fresh random seeds. The
// selected number still fully determines the take when used on its own.
export function coverDraw(random=roll){
    const used=new Set(),counts=new Map();
    return ()=>{
        let best;
        for(let i=0;i<24;i++){
            const seed=random();
            if(used.has(seed))continue;
            const direction=coverDirection(seed);
            const count=counts.get(direction)||0;
            if(!best||count<best.count)best={seed,direction,count};
            if(!count)break;
        }
        if(!best)throw Error("Could not draw a fresh seed");
        used.add(best.seed);
        counts.set(best.direction,best.count+1);
        return best.seed;
    };
}

export function coverSeeds(count,value,random=roll){
    if(!Number.isInteger(count)||count<1||count>100)throw Error("Choose 1-100 versions");
    if(count===1&&value!==""){
        const n=Number(value);
        if(!Number.isInteger(n)||n<0||n>0xffffffff)throw Error("Check YuE2 seed");
        return [n];
    }
    const seeds=new Set();
    while(seeds.size<count)seeds.add(random());
    return [...seeds];
}

// Compare the actual exported accompaniment. Count a note onset, removal,
// pitch, instrument or chord inversion once. Ignore mix, EDx, releases and
// repeated 0xy effects on rows without a new note.
export function coverEdits(reference,buffer){
    const a=new DataView(reference),b=new DataView(buffer);
    const changes=new Map();
    function note(value){
        if(!(value&0x0fff0000))return 0;
        return (value&0xfffff000)|((value&0xf00)?0:value&255);
    }
    const cells=256*a.getUint8(950);
    for(let i=0;i<cells;i++){
        if(!(i%4))continue;
        const p=1084+4*i;
        const next=note(b.getUint32(p));
        if(next!==note(a.getUint32(p)))changes.set(i,next);
    }
    return changes;
}

export function differentCover(edits,seen,rows,creativity=defaultCreativity){
    const minimum=Math.max(2,Math.min(24,Math.ceil(rows*coverCreativity[creativity].backing/5)));
    if(edits.size<minimum)return false;
    for(const other of seen){
        let distance=other.size;
        for(const [cell,value] of edits){
            if(!other.has(cell))distance++;
            else if(other.get(cell)===value)distance--;
        }
        if(distance<Math.max(minimum,.5*Math.max(edits.size,other.size)))return false;
    }
    return true;
}

// Measure how long pitches differ in the exported lead. A single
// sustained note may dominate a bar. Volume, vibrato, delays and
// reattacks alone do not count as new melody.
export function leadProfile(buffer,rows){
    const data=new DataView(buffer);
    const profile=new Uint16Array(rows);
    let period=0;
    for(let i=0;i<rows;i++){
        const cell=data.getUint32(1084+i*16);
        period=((cell>>>16)&4095)||period;
        if((cell&4095)===0xc00)period=0;
        profile[i]=period;
    }
    return profile;
}

export function differentLead(profile,others,minimum=.18){
    return others.every(other=>{
        let changed=0,sounding=0;
        for(let i=0;i<profile.length;i++){
            if(!profile[i]||!other[i])continue;
            sounding++;
            if(profile[i]!==other[i])changed++;
        }
        return changed>=Math.max(2,Math.ceil(sounding*minimum));
    });
}

// Only musical rejections can be retried. A cancellation, storage error
// or lost GPU must propagate. An explicitly chosen seed is never changed.
export async function selectCover(entry,draw,seen,rows,signal,make){
    const limit=draw?3:1;
    for(let attempt=1;attempt<=limit;attempt++){
        signal.throwIfAborted();
        if(attempt>1)entry.seed=draw();
        try{
            const take=await make(attempt);
            signal.throwIfAborted();
            if(!take.edits.size)throw new NoAccompaniment("No new YuE2 notes in the exported MOD");
            if(draw&&!differentCover(take.edits,seen,rows,entry.settings?.creativity))
                throw new NoAccompaniment("Too few distinct changes in the accompaniment");
            return {...take,attempt};
        }catch(err){
            signal.throwIfAborted();
            if(!(err instanceof NoAccompaniment)||attempt===limit)throw err;
        }
    }
}
