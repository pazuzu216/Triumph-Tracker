import {attackSpectrum} from "../audio/coverInput.js";
import {measure} from "./coverNotes.mjs";
import {eventSlot} from "./coverRhythm.mjs";
import {captureStroke,selectStrokes} from "./coverPercussion.mjs";

const rate=22050;
const pc=n=>(n%12+12)%12;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const quantile=(values,q)=>values.sort((a,b)=>a-b)[Math.floor((values.length-1)*q)]||0;

// Read local maxima rather than a single FFT bin. A detuned pair of
// oscillators can straddle two bins, especially in the upper octave.
function peaks(data,start,length){
    const spectrum=attackSpectrum(data,start,length),notes=new Float32Array(108);
    for(let j=6;j<390;j++){
        const a=spectrum[j-1],b=spectrum[j],c=spectrum[j+1];
        if(b<=a||b<c)continue;
        const hz=(j+.5*(c-a)/(2*b-a-c))*rate/2048;
        const m=Math.round(69+12*Math.log2(hz/440));
        notes[m]=Math.max(notes[m],2*Math.sqrt(b)/length);
    }
    return notes;
}

// The pulse tells us where to look, not which notes to play. Locate
// plucked attacks by the rise in treble energy relative to the sustain.
function transient(data,time){
    const start=Math.round((time-.05)*rate);
    let last=0,attack=0,at=time;
    for(let k=0;k<20;k++){
        const i=start+k*110;
        let energy=0;
        for(let j=i;j<i+110;j++)energy+=((data[j]||0)-(data[j-2]||0))**2;
        const level=Math.sqrt(energy/110);
        if(k>3&&level-last>attack){attack=level-last;at=i/rate}
        last=level;
    }
    return {attack,at};
}

function riffFrames(ticks,obs,pulse,shift){
    const {other,vocals}=obs.stems;
    const frames=[],step=pulse.step;
    const size=Math.min(2048,Math.floor(step*rate*.9));
    let index=0;
    for(let time=pulse.start;time+step<other.length/rate;time+=step){
        if(time<0)continue;
        while(ticks[index+1]?.time<=time+step*.51)index++;
        const tick=ticks[index];
        const root=tick.chord?pc(tick.chord.bass-shift):null;
        const pos=Math.round((time+step*.47)*rate-size*.5);
        const tones=peaks(other,pos,size),voice=peaks(vocals,pos,size);
        const {rms,tones:low}=measure(other,time,Math.min(.135,step),31,60);
        const fund=40+pc(root-40);
        const bass=root==null?0:Math.max(low[fund],low[fund-12]||0,.65*(low[fund+12]||0));
        const {attack,at}=transient(other,time);
        frames.push({time,index,root,tones,voice,bass,rms,at,attack,silent:tick.section==="silence"});
    }
    return frames;
}

// Track one foreground pitch through the changing balance of fundamental
// and octave. A line isolated as Vocals is supporting evidence here, never
// sufficient on its own to invent a note or replace a transcribed singer.
function leadLine(frames){
    const levels=frames.map(f=>f.rms);
    const reference=quantile(levels,.84);
    const prior=Array(108).fill(0);
    let path=[];
    for(const f of frames){
        const {tones:a,voice:v}=f;
        const costs=[];
        for(let m=58;m<=83;m++){
            const body=a[m],octave=a[m+12];
            const pair=Math.min(body,octave);
            const support=Math.min(body+octave+.025,Math.hypot(v[m],.6*v[m+12],.5*v[m-1],.5*v[m+1],.4*v[m+11],.4*v[m+13]));
            const power=Math.max(body,.87*octave)+.7*pair+.24*Math.min(body+octave,a[m+19])+1.12*support;
            costs[m]=(power-.34*prior[m])/Math.max(.015,reference)-.018*Math.max(0,m-71);
            prior[m]=prior[m]*.91+.09*power;
        }
        const candidates=[{pitch:null,score:0}];
        for(let m=58;m<=83;m++){
            if(!f.silent&&costs[m]>.09)candidates.push({pitch:m,score:costs[m]-.57});
        }
        for(const c of candidates){
            let best=-Infinity;
            for(const prev of path){
                const d=Math.abs(c.pitch-prev.pitch);
                const penalty=!d?0:(!c.pitch||!prev.pitch) ? .38 : .39+Math.min(.6,.036*d);
                const score=prev.value-penalty;
                if(score>best){best=score;c.prev=prev}
            }
            c.value=c.score+(path.length?best:0);
        }
        path=candidates;
    }
    let note=path.reduce((a,b)=>a.value>b.value?a:b);
    for(let i=frames.length-1;i>=0;i--){
        frames[i].pitch=note.pitch;
        frames[i].level=note.pitch?note.score+.57:0;
        note=note.prev;
    }
}

// Detect a recurring, rhythmically articulated chord part that has
// monopolised the transcription. Keep genuinely moving figures intact.
function repeated(ticks){
    const notes=ticks.flatMap(t=>t.candidates||[]);
    let run=0,last;
    for(const note of notes){
        run=last?.pitch===note.pitch&&note.time-last.time<.48?run+1:1;
        if(run>=10)return true;
        last=note;
    }
    return false;
}

function foreground(frames){
    leadLine(frames);
    const line=[];
    for(const [i,f] of frames.entries()){
        if(!f.pitch)continue;
        const last=line.at(-1);
        if(last?.pitch===f.pitch&&last.end===i){
            last.level=Math.max(last.level,f.level);
            last.end++;
        }else line.push({pitch:f.pitch,start:i,end:i+1,level:f.level});
    }
    // A lone, static partial of the rhythm instrument isn't a solo.
    return line.filter(n=>n.end-n.start>=2&&line.some(p=>p!==n&&p.end-p.start>=2&&
        Math.abs(p.pitch-n.pitch)>=2&&pc(p.pitch-n.pitch)&&Math.max(n.start-p.end,p.start-n.end)<5));
}

function backing(frames,step,precise,ticks,rowAt){
    const strokes=[];
    const scale=quantile(frames.map(f=>f.attack),.8);
    for(const f of frames){
        if(!f.rhythm||f.silent||f.root==null||f.bass<.009||f.attack<Math.max(.002,scale*.21,f.rms*.115))continue;
        const prev=strokes.at(-1);
        if(prev&&f.at-prev.time<step*1.6&&f.attack<prev.attack*.64)continue;
        const {row,delay}=eventSlot(ticks,rowAt(f.at),f.at,precise);
        if(!ticks[row]||ticks[row].section==="silence"||prev?.row===row)continue;
        if(prev)prev.limit=Math.min(prev.limit,f.at);
        const shape=Array.from(f.tones.slice(41,80)),norm=Math.hypot(...shape);
        if(norm<.01)continue;
        strokes.push({time:f.at,row,delay,kind:"Riff",limit:Math.min(f.at+step*1.84,frames.at(-1).time+step),
            level:f.rms,root:f.root,attack:f.attack,shape:shape.map(x=>x/norm),solo:!!f.pitch});
    }
    return strokes;
}

export function separateRiff(ticks,analysis,obs,pulse,shift,precise,rowAt,continuation){
    if(!obs.weakBass||(!continuation&&!repeated(ticks)))return;
    const frames=riffFrames(ticks,obs,pulse,shift);
    if(frames.length<30)return;
    // Leave sustained chords alone when the band stops playing.
    for(const f of frames)f.rhythm=pulse.hits.some(h=>h.time>=f.time-pulse.step*2&&h.time<f.time+pulse.step*2);
    const line=foreground(frames),strokes=backing(frames,pulse.step,precise,ticks,rowAt);
    if(strokes.length<20||line.length<3||new Set(strokes.map(s=>s.root)).size<2)return;
    if(!strokes.some(s=>s.limit-s.time>.1&&s.level>.025))return;
    const notes=ticks.flatMap(t=>t.ins?[t.ins]:[]);
    // Preserve fast, varied transcribed solos. A repeated chord pitch
    // or a gap leaves the foreground available for the spectral line.
    const moving=frames.map(f=>{
        const nearby=notes.filter(n=>Math.abs(n.time-f.time)<1.1);
        const variety=new Set(nearby.map(n=>pc(n.pitch))).size;
        return variety>=4||variety>=3&&continuation;
    });
    const leads=[];
    for(const n of line){
        const f=frames[n.start];
        if(moving[n.start])continue;
        const {row,delay}=eventSlot(ticks,rowAt(f.time),f.time,precise);
        const stop=frames[n.end]?.time??frames.at(-1).time+pulse.step;
        const end=Math.max(row+1,rowAt(stop));
        leads.push({pitch:n.pitch-60+shift,index:row,end,time:f.time,delay,level:n.level,
            gain:clamp(Math.sqrt(n.level),.72,1.12),voice:"instrument",vocal:false,channel:0});
    }
    if(leads.length<2&&!continuation)return;
    for(const target of [ticks,analysis.dynamic]){
        for(const [i,t] of target.entries()){
            const j=clamp(Math.round((t.time-frames[0].time)/pulse.step),0,frames.length-1);
            if(!moving[j]&&!continuation&&frames[j].rhythm&&t.lead){
                const repeated=notes.filter(n=>n.pitch===t.lead.pitch&&Math.abs(n.time-t.time)<1.1).length>=3;
                if(repeated||leads.some(n=>i>=n.index-1&&i<n.end))t.lead=null;
            }
            if(t.low&&frames[j].rhythm&&frames[j].root!=null){
                // The low stem here is the chord part. Avoid alternating
                // the octave of its pedal as different partials ring out.
                t.low=null;t.bass=null;
            }
        }
        for(const n of leads){
            if(continuation&&target.slice(Math.max(0,n.index-2),n.end).some(t=>t.lead))continue;
            target[n.index].lead={...n};
        }
        let low,lead;
        for(const t of target)if(t.lead){
            if(lead&&lead.end>t.lead.index)lead.end=t.lead.index;
            lead=t.lead;
        }
        for(const [i,f] of frames.entries()){
            if(!f.rhythm||f.silent||f.root==null||f.bass<.014)continue;
            const midi=40+pc(f.root-40)+shift;
            if(low?.midi===midi&&(i-low.frame<2||f.bass<(frames[i-1]?.bass||0)*1.36)){
                if(low.frame+4>i)low.end=Math.max(low.end,f.index+1);
                continue;
            }
            const {row,delay}=eventSlot(ticks,rowAt(f.time),f.time,precise);
            if(!target[row]||target[row].section==="silence")continue;
            if(low)low.end=Math.min(low.end,row);
            target[row].bass=pc(midi);
            low=target[row].low={index:row,end:row+2,time:f.time,delay,midi,frame:i,level:f.bass,gain:.72};
        }
    }
    return strokes;
}

function distance(a,b){
    const gap=pc(a.root-b.root+6)-6;
    let similarity=0;
    for(let m=0;m<a.shape.length;m++)similarity+=a.shape[m]*(b.shape[m-gap]||0);
    return 1-similarity+Math.abs(gap)*.08;
}

// Sample only individual chord attacks. Reuse them at the measured
// rhythm, with a small change of Paula rate for a new chord root.
export function riffKit(grid,previous,free,add){
    const zones=previous?.slice()||[];
    const voices=grid.riff.filter(v=>v.time>=(grid.captureFrom||0));
    const limit=Math.min(free,previous?7-zones.length:5);
    const reference=quantile(voices.map(v=>v.level),.86);
    function weight(c){
        if(c.limit-c.time<=.1||c.level<=.025)return 0;
        return Math.min(1,4*c.attack/c.level)*(c.solo ? .25 : 1)*Math.min(1,5*(c.limit-c.time));
    }
    for(const c of selectStrokes(voices,zones,limit,{cost:distance,weight,minimum:.7})){
        const sample=captureStroke(grid.observations.stems.other,c,reference,zones.length+1);
        if(!sample)continue;
        sample.volume=clamp(Math.round(sample.volume*.59),1,64);
        zones.push({id:add(sample),root:c.root,shape:c.shape,level:c.level});
    }
    if(!zones.length)return previous;
    for(const v of voices){
        const zone=zones.reduce((a,b)=>distance(v,a)<distance(v,b)?a:b);
        const n=clamp(24+pc(v.root-zone.root+6)-6+grid.shift,0,35);
        for(const target of [grid.ticks,grid.classic.ticks]){
            const t=target[v.row];
            t.stab={id:zone.id,n,delay:v.delay,gain:clamp(Math.sqrt(v.level/zone.level),.5,1.18)};
        }
    }
    return zones;
}
