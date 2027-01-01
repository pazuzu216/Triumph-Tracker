// Each step is one sixteenth. One drum channel means no simultaneous hits.
// Bass uses root, octave, fifth and third. Each style has a turnaround and a fill.
const demo={
    samples:["synth","ST-14:gbass2","st-01:bassdrum3","st-01:popsnare2","st-01:hihat2","st-01:analogstring"],
    beat:"K.h.S.h.K.K.S.h.",turn:"K.h.S.K...h.S.h.",fill:"S.Ss",bass:"r..or.f.r..ot.f.",pulse:4
};
export const profiles={
    "Amiga Demoscene 1991":demo,
    Cracktro:{
        samples:["pmc.kling","ST-14:gbass2","DD-BassDrum2","st-02:snare9","sil.hihat2","ST-03:c64.sound8"],
        beat:"K.h.S.hK.Kh.S.h.",turn:"K.hhS.K.h...S.kh",fill:"SsSK",bass:"r.orf.or.rfof.to",pulse:2
    },
    "Classic Chiptune":{
        samples:["ST-03:c64.sound8","ST-14:gbass2","st-01:bassdrum2","st-01:snare1","st-01:closehihat","pmc.kling"],
        beat:"K.h.S.h.K.h.S.hh",turn:"K.h.S...Khh.S.h.",fill:"S.hS",bass:"r.o.f.o.r.o.t.f.",pulse:2
    },
    "Amiga Game Music":{
        samples:["vibes","ST-14:gbass2","ST-10:fFlightbdrum","ST-15:Buffsnare","ST-14:hihat6","st-01:strings6"],
        beat:"K..hS.h.Kh..S.h.",turn:"K.h.S..kK...S..h",fill:"SshK",bass:"r...f..or...t.f.",pulse:4
    },
    "Melodic Techno":{
        samples:["synthlead1","ST-14:gbass2","st-07:bassdrum-fz1","ST-10:snareacid","st-08:hihatt","0.syntherpeizer"],
        beat:"K.h.Ksh.K.h.Ksh.",turn:"K.h.Ksh.K.h...S.",fill:"KSSS",bass:"r.o.r.f.r.o.r.to",pulse:2
    },
    Synthwave:{
        samples:["0.syntherpeizer","kim.longbass","fin-bassdrum1","st-08:erasuresnare2","st-01:hihat1","junostring3"],
        beat:"K.h.S.h.K.h.S.h.",turn:"K.h.S...K.khS...",fill:"S.Sh",bass:"r.r.o.r.r.f.o.t.",pulse:4
    },
    Ambient:{
        samples:["kim.hollowping","kim.longbass","Sonydrum01","st-01:claps1","st-08:cymbaler","junostring3"],
        beat:"K...............",turn:"................",fill:"...h",bass:"r.......f.......",pulse:8
    },
    Custom:demo
};
export function selectSound(bank,name){
    for(const item of bank.sounds){
        const src=item.sources.find(s=>s.name===name && s.volume>30 && s.size<=65534);
        if(src) return item.capture(src);
    }
    throw Error("TR0 sample unavailable / "+name);
}

export function harmony(symbol){
    const match=/^([A-G])([#b]?)([^/]*)/.exec(symbol||"");
    if(!match)return null;
    const [,note,acc,kind]=match;
    const root=("C D EF G A B".indexOf(note)+(acc==="#"?1:acc==="b"?-1:0)+12)%12;
    const third=/sus2/.test(kind)?2:/sus/.test(kind)?5:/^(m(?!aj)|dim|-|ø)/.test(kind)?3:4;
    const fifth=/dim|b5|ø/.test(kind)?6:/aug|#5|\+/.test(kind)?8:7;
    const seventh=/maj7|M7/.test(kind)?11:/7|9|11|13/.test(kind)?10:0;
    return {root,third,fifth,seventh,fx:third*16+fifth};
}

// For scores without chord labels, fit a diatonic triad to each bar.
export function inferChord(lead,start,scale,length=16){
    const tones=[];
    for(let row=start;row<start+length;row++){
        const n=lead.get(row);
        if(n!=null) tones.push((n%12+12)%12);
    }
    if(!tones.length)return null;
    const degrees=scale.concat(scale.map(n=>n+12));
    let best=-1,result;
    for(let i=0;i<7;i++){
        const root=degrees[i],third=degrees[i+2]-root,fifth=degrees[i+4]-root;
        const chord=[root,degrees[i+2]%12,degrees[i+4]%12];
        const score=tones.filter(n=>chord.includes(n)).length*4+(root===tones[0]?3:0);
        if(score>best){best=score;result={root,third,fifth,fx:third*16+fifth};}
    }
    return result;
}

export function chordTone(n,chord){
    const interval=((n-chord.root)%12+12)%12;
    return [0,chord.third,chord.fifth,chord.seventh].includes(interval);
}

// Work only with the model's phrase. Preserve rests, downbeats and changes
// written by the model, and let repeated offbeats answer the main motif.
export function shapePhrase(source,section,adaptive=false){
    const {scale}=source;
    const lead=new Map(source.lead),chords=new Map(source.chords);
    const drone=new Set([...chords.values()].map(c=>c.root+":"+c.fx)).size<=1;
    let chord,previous,run=0;
    for(let r=0;r<64;r++){
        chord=chords.get(r)||chord;
        if(r%16===0 && (!chord || drone)){
            const inferred=inferChord(lead,r,scale);
            const strong=[0,4,8,12].map(offset=>lead.get(r+offset)).filter(n=>n!=null);
            const fit=c=>strong.filter(n=>chordTone(n,c)).length;
            if(inferred && (!chord || (r>0 && fit(inferred)>=fit(chord)+2))){
                chord=inferred;
                chords.set(r,chord);
            }
        }
        if(!lead.has(r))continue;
        const n=lead.get(r);
        run=n===previous?run+1:1;
        previous=n;
        if(n===null || !chord || r%4===0)continue;
        const echo=r>=40 && lead.get(r-32)===n && r%8===6;
        if(!(run>=3 && run%2===1) && !echo)continue;
        const dir=(section==="Chorus" || r%16<8)?1:-1;
        const offsets=[1,2,3,4].flatMap(d=>[dir*d,-dir*d]);
        const next=offsets.map(d=>n+d).find(v=>chordTone(v,chord));
        if(next!==undefined)lead.set(r,next);
    }
    // On a literal repeat of a busy bar, sustain one downbeat instead of
    // retriggering it. Keep changes of harmony and explicit rests intact.
    for(let start=16;start<64;start+=16){
        const steps=Array.from({length:16},(_,i)=>start+i);
        if(!steps.every(r=>source.lead.get(r)===source.lead.get(r-16)))continue;
        if(steps.filter(r=>source.lead.get(r)!=null).length<8)continue;
        const repeat=steps.find(r=>r%4===2 && !chords.has(r) && lead.get(r)!=null &&
            lead.get(r)===lead.get(r-2) && !lead.has(r-1));
        if(repeat!==undefined)lead.delete(repeat);
    }
    // Resolve a sustained clash before a chord change. Only fill an
    // unmarked half-bar when two or more melody notes support the move.
    if(adaptive){
        let current;
        for(let r=0;r<64;r++){
            current=chords.get(r)||current;
            if(!current || r%16!==8 || !chords.has(r+8))continue;
            const notes=[...lead].filter(([at,n])=>at>=r && at<r+8 && n!=null).map(([,n])=>n);
            if(new Set(notes).size<2 || [...chords.keys()].some(at=>at>=r && at<r+8))continue;
            const next=chords.get(r+8);
            const candidates=[next,inferChord(lead,r,scale,8)].filter(Boolean);
            const fit=c=>notes.filter(n=>chordTone(n,c)).length;
            const best=candidates.sort((a,b)=>fit(b)-fit(a))[0];
            if(fit(best)>=fit(current)+2 && fit(best)*3>=notes.length*2)chords.set(r,best);
        }
    }
    return {...source,lead,chords,section};
}
