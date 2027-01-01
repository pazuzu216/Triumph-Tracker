import {attackSpectrum} from "../audio/coverInput.js";
import {periods} from "./composer.mjs";

const rate=22050,hop=44;
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));
const quantile=(values,q)=>values.sort((a,b)=>a-b)[Math.floor((values.length-1)*q)]||0;

// In a dense kit a low drum can ring under several higher attacks.
// Measure rises in independent bands, without requiring the entire
// stem to die away before the next stroke.
function attacks(data){
    const bands=[[],[],[],[],[]];
    let a=0,b=0,c=0,d=0;
    for(let i=0;i+hop<=data.length;i+=hop){
        let l=0,m=0,h=0,s=0,t=0;
        for(let j=i;j<i+hop;j++){
            const x=data[j];
            a+=.034*(x-a);b+=.1*(x-b);c+=.32*(x-c);d+=.76*(x-d);
            l+=a*a;m+=(b-a)**2;h+=(c-b)**2;s+=(d-c)**2;t+=(x-d)**2;
        }
        const power=[l,m,h,s,t];
        for(let k=0;k<5;k++)bands[k].push(Math.sqrt(power[k]/hop));
    }
    const scale=bands.map(band=>Math.max(.002,quantile(band.slice(),.99)));
    const peaks=[];
    for(let i=3;i<bands[0].length-3;i++){
        let score=0,contrast=0;
        for(let k=0;k<5;k++){
            const band=bands[k];
            const before=(band[i-3]+band[i-2]+band[i-1])/3;
            const after=(band[i]+band[i+1]+band[i+2])/3;
            const rise=(after-before)/scale[k];
            if(rise>0)score+=rise;
            if(rise>.09)contrast=Math.max(contrast,after/(before+.05*scale[k]));
        }
        if(score>=.28&&contrast>=1.28)peaks.push({score,i,contrast});
    }
    // Suppress neighbours of the strongest peak first. A succession
    // of small rises in a fill must not swallow the next downbeat.
    const used=new Uint8Array(bands[0].length),result=[];
    for(const {score,i,contrast} of peaks.sort((a,b)=>b.score-a.score)){
        if(used[i])continue;
        result.push({time:i*hop/rate,score,contrast});
        used.fill(1,Math.max(0,i-39),i+40);
    }
    return result.sort((a,b)=>a.time-b.time);
}

// This grid is only a confidence check for faint transients. It never
// schedules an attack where there is none, or changes the tracker clock.
function pulse(peaks,bpm){
    let best=0,step,phase;
    for(let k=-60;k<=60;k++){
        const w=2*Math.PI*(bpm+k/20)/15;
        let x=0,y=0;
        for(const p of peaks){x+=Math.cos(p.time*w);y+=Math.sin(p.time*w)}
        const power=Math.hypot(x,y)/peaks.length;
        if(power>best){best=power;step=w;phase=Math.atan2(y,x)}
    }
    if(best>.68)return {step:2*Math.PI/step,start:phase/step,alignment:time=>Math.cos(step*time-phase)};
}

const edges=[30,52,96,130,155,185,225,270,360,480,570,750,965,1350,2000,3150,4900,7600,10500];
function describe(data,hit,limit){
    const first=Math.round(hit.time*rate);
    const length=Math.min(1820,Math.round((limit-hit.time)*rate),data.length-first);
    if(length<1100)return;
    const spectrum=attackSpectrum(data,first,length);
    // Subtract the ringing part of the previous drum, band by band.
    // A bright tick over a fading kick must not retrigger the kick.
    const prev=first>=length?attackSpectrum(data,first-length,length):null;
    const shape=[];
    let j=3,total=0,strongest=0,frequency;
    for(const end of edges.slice(1)){
        let power=0,before=0;
        for(;j*rate/2048<end;j++){
            power+=spectrum[j];
            before+=prev?.[j]||0;
            if(spectrum[j]>strongest){
                strongest=spectrum[j];
                const l=spectrum[j-1],r=spectrum[j+1];
                frequency=(j+clamp((r-l)/(4*strongest-2*l-2*r||1),-.5,.5))*rate/2048;
            }
        }
        const rise=Math.max(0,Math.sqrt(power)-.85*Math.sqrt(before));
        total+=rise**2;
        shape.push(rise);
    }
    if(!total)return;
    const norm=Math.sqrt(total);
    for(let i=0;i<shape.length;i++)shape[i]/=norm;
    const low=Math.hypot(...shape.slice(0,2)),body=Math.hypot(...shape.slice(2,8));
    const high=Math.hypot(...shape.slice(-4));
    const resonant=frequency>125&&frequency<365&&body>.55&&strongest>.19*total;
    const kind=low>.5?"Kick":resonant?"Tom":high>.62?"Hat":"Snare";
    let energy=0,prior=0;
    for(let i=0;i<660;i++){
        energy+=data[first+i]**2;
        prior+=(data[first-i-100]||0)**2;
    }
    const level=Math.sqrt(Math.max(.1*energy,energy-.66*prior)/660);
    if(level<.006)return;
    shape.push(Math.min(1,hit.score*.36),Math.min(.85,5*level));
    return {...hit,kind,shape,frequency,level,limit,clean:energy/(energy+prior)};
}
const distance=(a,b)=>a.shape.reduce((sum,v,i)=>sum+(v-b.shape[i])**2,0);

export function percussionDetail(observations,bpm){
    const {stems,levels,hits,reliableHigh,side}=observations;
    const data=stems.drums,duration=data.length/rate;
    if(!bpm||!reliableHigh||side||duration<6||levels.drums.rms<Math.max(.012,levels.other.rms*.3)||
        hits.length<Math.max(24,2.5*duration))return;
    const peaks=attacks(data);
    if(peaks.length<hits.length*.85)return;
    const aligned=pulse(peaks,bpm);
    if(!aligned)return;
    const valid=peaks.filter(p=>{
        const phase=aligned.alignment(p.time);
        if(p.score>1)return phase>0||p.contrast>4;
        return phase>(p.contrast<1.65 ? .88 : .28);
    });
    const detailed=valid.map((h,i)=>describe(data,h,Math.min(duration,valid[i+1]?.time??duration))).filter(Boolean);
    // Demand recurring, distinct sounds and agreement with the original
    // detector. An isolated pitched pulse should stay on the normal path.
    const matched=hits.filter(h=>detailed.some(p=>Math.abs(p.time-h.time)<.04));
    if(matched.length<.84*hits.length)return;
    const families=new Set(detailed.filter(h=>detailed.some(p=>p!==h&&distance(h,p)<.045)).map(h=>h.kind));
    if(families.size<3)return;
    return {hits:detailed,step:aligned.step,start:aligned.start};
}

// Greedy medoids for percussion and chord attacks. Each new sample
// must improve on the zones already in use in earlier windows.
export function selectStrokes(hits,zones,limit,{cost,weight,minimum,covered=0}){
    if(limit<=0)return [];
    const chosen=[];
    const errors=hits.map(h=>Math.min(1,...zones.map(z=>cost(h,z))));
    const weights=hits.map(weight);
    const distances=hits.map((h,i)=>weights[i]&&hits.map(p=>cost(p,h)));
    while(chosen.length<limit){
        let best=-1,benefit=minimum;
        for(let i=0;i<hits.length;i++){
            if(!weights[i]||errors[i]<covered)continue;
            let gain=0;
            for(let j=0;j<hits.length;j++)gain+=Math.max(0,errors[j]-distances[i][j]);
            gain*=weights[i];
            if(gain>benefit){best=i;benefit=gain}
        }
        if(best<0)break;
        for(let i=0;i<hits.length;i++)errors[i]=Math.min(errors[i],distances[best][i]);
        chosen.push(hits[best]);
    }
    return chosen;
}

// One isolated stroke, with the next onset excluded even for fast rolls.
// Store at the PAL C-3 rate and fade the cut before 8-bit quantization.
export function captureStroke(data,hit,reference,i){
    const start=Math.max(0,Math.floor((hit.time-.008)*rate));
    const end=Math.floor(Math.min(hit.time+.23,hit.limit-.009)*rate);
    const step=rate*periods[24]/3546895;
    const length=Math.floor((end-start-2)/step)&~1;
    if(length<800)return;
    let dc=0,peak=0;
    const pcm=[];
    for(let k=0;k<length;k++){
        const x=start+k*step,j=Math.floor(x),a=x-j;
        const v=.25*((data[j-1]||0)*(1-a)+data[j]*(2-a)+data[j+1]*(1+a)+data[j+2]*a);
        dc+=.006*(v-dc);
        const y=(v-dc)*Math.min(1,k/6,(length-1-k)/Math.min(length*.22,290));
        peak=Math.max(peak,Math.abs(y));pcm.push(y);
    }
    if(peak<.015)return;
    const target=hit.kind==="Hat" ? .42 : .33;
    const volume=clamp(Math.round(64*peak*target/(Math.sqrt(hit.level*reference)*.95)),1,64);
    return {name:"REC "+hit.kind+" "+i,data:pcm.map(v=>Math.round(v*121/peak)/128),volume};
}

export function percussionKit(grid,previous,free,add){
    const hits=grid.percussion.filter(h=>h.time>=(grid.captureFrom||0));
    const zones=previous?.zones.slice()||[];
    if(!hits.length)return previous;
    const reference=previous?.reference||quantile(hits.map(h=>h.level),.9);
    const limit=Math.min(free,previous?16-zones.length:13);
    const weight=h=>h.clean*Math.min(1,h.contrast/3);
    for(const hit of selectStrokes(hits,zones,limit,{cost:distance,weight,minimum:.25,covered:.06})){
        const sample=captureStroke(grid.observations.stems.drums,hit,reference,zones.length+1);
        if(sample)zones.push({shape:hit.shape,kind:hit.kind,frequency:hit.frequency,level:hit.level,id:add(sample)});
    }
    if(!zones.length)return;
    for(const ticks of [grid.ticks,grid.classic.ticks])for(const t of ticks){
        const h=t.hit;
        if(!h?.shape)continue;
        const cost=z=>{
            const d=distance(h,z);
            if(h.kind!=="Tom")return d;
            return d+(z.kind!=="Tom" ? .45 : Math.min(.6,Math.abs(Math.log2(h.frequency/z.frequency))));
        };
        const zone=zones.reduce((a,b)=>cost(a)<cost(b)?a:b);
        const semitones=zone.kind==="Tom"&&h.kind==="Tom"?Math.round(12*Math.log2(h.frequency/zone.frequency)):0;
        t.stroke={id:zone.id,n:24+(Math.abs(semitones)<=4?semitones:0),gain:clamp(Math.sqrt(h.level/zone.level),.42,1.3)};
    }
    return {zones,reference};
}
