import {harmony,chordTone} from "./arranger.mjs";
import {periods} from "./composer.mjs";

export function progression(text){
    const labels=text.trim().split(/[\s,|]+/).filter(Boolean);
    if(labels.length>400 || labels.some(c=>!/^([A-G][#b]?)(?:m|maj|min|dim|aug|sus[24]?|7|m7|maj7|9)?$/.test(c)))
        throw Error("Check chords / example Am F C G");
    return labels;
}

// Select octave from the measured fundamental of a loop at Amiga C-2.
export function bassHz(sample){
    if(!sample?.loop?.enabled)return 130;
    const {start,length}=sample.loop;
    const hz=8287*2**((sample.finetune||0)/96);
    for(let lag=12;lag<256;lag++){
        let sum=0,power=0;
        for(let i=0;i<512;i++){
            const a=sample.data[start+i%length],b=sample.data[start+(i+lag)%length];
            sum+=a*b;power+=a*a+b*b;
        }
        if(power && sum*2/power>.97)return hz/lag;
    }
    return 130;
}

export function bassLine(batch,parts,mode,style,sample,protectLow=false){
    if(mode==="Bounce" || (mode==="Auto" && /Cracktro|Chiptune/.test(style)))return;
    const base=bassHz(sample);
    let last;
    for(const [i,rows] of batch.entries()){
        const bounce=mode==="Auto" && parts[i].section==="Chorus";
        for(const [,b] of rows){
            if(!b?.period || parts[i].locked)continue;
            const n=periods.indexOf(b.period);
            if(n<0)continue;
            function cost(v){
                const freq=base*428/periods[v];
                // Keep an automatic bass audible even when the sample
                // itself is tuned an octave lower than the tracker octave.
                if(protectLow && freq<45 && v+12<periods.length)return 1000-v;
                return Math.max(0,53-freq)*.75+Math.max(0,freq-200)*.1+
                    Math.abs(n-v)*(bounce?1:.17)+Math.abs(v-(last??n))*(bounce ? .25:1);
            }
            last=[n%12,n%12+12,n%12+24].sort((a,b)=>cost(a)-cost(b))[0];
            b.period=periods[last];
        }
    }
}

export function guide(phrase,options,pos,part,anchor){
    if(!options)return phrase;
    const {labels=[],evolve}=options;
    let {lead,chords}=phrase;
    if(labels.length){
        chords=new Map();
        for(let i=0;i<4;i++)chords.set(i*16,harmony(labels[(4*pos+i)%labels.length]));
    }
    // If YuE2 copied the entire refrain, leave space between statements
    // of the motif in the intro or outro. Keep the refrain itself intact.
    if(anchor && !part.locked && !part.override && ["Intro","Outro"].includes(part.section) &&
        anchor.lead.size && [...anchor.lead].every(([r,n])=>lead.get(r)===n)){
        lead=new Map(lead);
        const at=part.section==="Intro"?32:16;
        for(let i=at;i<at+16;i++)lead.delete(i);
        lead.set(at,null);
    }
    if(evolve && part.section==="Chorus" && part.repeat && !part.locked && !part.override){
        lead=new Map(lead);
        const ending=[...lead].filter(([r,p])=>r>=32 && p!=null);
        const event=ending.at(-2) || ending.at(-1);
        if(event){
            const [r,n]=event;
            const chord=[...chords].filter(([at])=>at<=r).sort((a,b)=>b[0]-a[0])[0]?.[1];
            const d=part.repeat%2?1:-1;
            const pitch=[1,2,3,4,5].map(v=>n+d*v).find(v=>chord?chordTone(v,chord):phrase.scale.includes((v+12)%12));
            if(pitch!=null)lead.set(r,pitch);
            if(r%4 && r<62 && !lead.has(r+1) && !lead.has(r+2))lead.set(r+2,null);
        }
    }
    return {...phrase,chords,lead,extra:labels.length?new Map():phrase.extra,lockedHarmony:!!labels.length};
}

// Follow sustained notes, cuts and actual rest events instead of attacks only.
export function leadState(rows,initial=false){
    let active=initial;
    return rows.map(([n])=>{
        if(n?.period)active=true;
        if(n?.effect===12 && !n.param)active=false;
        const sounding=active;
        if(n?.effect===14 && n.param>>4===12)active=false;
        return sounding;
    });
}
