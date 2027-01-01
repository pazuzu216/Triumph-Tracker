import {measure} from "./coverNotes.mjs";
import {median} from "../audio/coverEvents.js";
import {periods} from "./composer.mjs";
import {attackSpectrum} from "../audio/coverInput.js";

const rate=22050;
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const quantile=(xs,q)=>xs.slice().sort((a,b)=>a-b)[Math.floor((xs.length-1)*q)]||0;

// A fast sequencer can be audible as a moving filter even when the
// transcription reports only every second note. Look for a phase-locked
// train of attacks, independently of the beat grid and note durations.
function pulse(data){
    const hop=110,flux=[];
    let last=0;
    for(let j=2;j+hop<=data.length;j+=hop){
        let power=0;
        for(let i=j;i<j+hop;i++)power+=(data[i]-2*data[i-1]+data[i-2])**2;
        const level=Math.sqrt(power);
        flux.push(Math.max(0,level-last));
        last=level;
    }
    const limit=quantile(flux,.98);
    if(!limit)return;
    const peaks=[];
    for(let i=0;i<flux.length;i++)if(flux[i]>limit*.02)
        peaks.push({time:(i+.5)*hop/rate,value:Math.min(limit,flux[i])});
    function strength(hz){
        let x=0,y=0,sum=0;
        for(const {time,value} of peaks){
            const a=time*hz*2*Math.PI;
            x+=value*Math.cos(a);y+=value*Math.sin(a);sum+=value;
        }
        return {hz,phase:Math.atan2(y,x)/(2*Math.PI),power:Math.hypot(x,y)/(sum||1)};
    }
    let best={power:0};
    // One attack per speed-6 row at 128–248 BPM. Refine between the
    // coarse search bins before projecting the phase across the window.
    for(let n=425;n<=825;n++){
        const v=strength(n/50);
        if(v.power>best.power)best=v;
    }
    const mid=best.hz;
    for(let i=-10;i<=10;i++){
        const v=strength(mid+i/1000);
        if(v.power>best.power)best=v;
    }
    return best;
}

const dot=(a,b)=>a.shape.reduce((sum,v,n)=>sum+v*b.shape[n],0);
export function sequenceAnalysis(obs,info){
    if(!obs?.weakBass||obs.side||info.vocal||obs.levels.vocals.rms>obs.levels.other.rms*.12)return;
    const data=obs.melody;
    const duration=data.length/rate;
    if(duration<3||info.ins<duration*2||obs.hits.length>duration*.45)return;
    const p=pulse(data);
    if(!p||p.power<.18)return;
    const {hz,phase}=p,step=1/hz;
    const frames=[];
    for(let k=0;k*step<duration;k++){
        const onset=(k+phase)*step-.008;
        if(onset<-.35*step||onset+step>duration)continue;
        const time=Math.max(0,onset);
        const m=measure(data,time,step,32,100);
        const scale=Math.hypot(...m.tones)||1;
        const shape=m.tones.map(v=>v/scale);
        frames.push({...m,shape,time});
    }
    // Require a repeated pitch figure, not just a regular tremolo or
    // a fast drum roll. The filter must also move between repetitions.
    const floor=obs.levels.other.rms*.14;
    const voiced=frames.filter(f=>f.body>floor);
    if(voiced.length<frames.length*.65)return;
    const repeats=Array.from({length:Math.min(17,Math.floor(frames.length/3)+1)},(_,d)=>
        median(frames.slice(d).map((f,j)=>dot(f,frames[j]))));
    const best=Math.max(...repeats.slice(3));
    if(best<.73||best<median(repeats.slice(1))+.12)return;
    const cycle=repeats.findIndex((x,i)=>i>=3&&x>=best-.025);
    const brightness=[];
    for(let i=0;i+cycle<=frames.length;i+=cycle)
        brightness.push(median(frames.slice(i,i+cycle).map(f=>f.high)));
    if(quantile(brightness,.85)<quantile(brightness,.15)*1.45)return;
    const same=(i,j)=>frames[j]?dot(frames[i],frames[j]):0;
    for(const [i,f] of frames.entries()){
        f.match=Math.max(same(i,i-cycle),same(i,i+cycle));
        f.active=f.body>floor&&f.match>.48;
    }
    // Keep the attack of a new chord, but stop following the sequencer
    // if a different instrument takes over at the end of the passage.
    const active=frames.map((_,i)=>frames.slice(Math.max(0,i-cycle),i+cycle+1).filter(n=>n.active).length);
    for(const [i,f] of frames.entries())f.active=f.body>floor&&active[i]>=cycle*.85;
    const notes=frames.filter(f=>f.active);
    if(notes.length<frames.length*.6)return;
    return {step,cycle,notes,bpm:Math.round(hz*15)};
}

// A filter sweep moves independently of the fundamental. Split the
// two with a zero-phase low pass and its complementary high pass so a
// resonant peak doesn't pull the underlying arpeggio out of tune.
function bands(data){
    const low=new Float32Array(data.length),high=new Float32Array(data.length);
    const radius=38;
    const taps=Array.from({length:2*radius+1},(_,i)=>{
        const x=(i-radius)*Math.PI;
        return (x?Math.sin(2*425*x/rate)/x:2*425/rate)*(.5+.5*Math.cos(x/radius));
    });
    for(let i=0;i<data.length;i++){
        let y=0;
        for(let j=Math.max(0,radius-i);j<Math.min(taps.length,data.length-i+radius);j++)
            y+=data[i+j-radius]*taps[j];
        low[i]=y;high[i]=data[i]-y;
    }
    return [low,high];
}

function layer(data,sequence,upper){
    const {notes,step}=sequence;
    let prev;
    const frames=notes.map(f=>{
        const start=Math.round(f.time*rate),length=Math.floor(step*rate);
        const spectrum=attackSpectrum(data,start,length);
        const shape=new Float32Array(121);
        let sum=0,power=0,edge=0;
        for(let i=start;i<start+length;i++)sum+=data[i]**2;
        // Sum each partial across its semitone, including off-pitch
        // resonances between keys. Retain the actual sample tuning.
        for(let k=5;k<600;k++){
            const freq=k*rate/2048;
            const m=69+12*Math.log2(freq/440);
            if(m<30||m>=120)continue;
            const n=Math.floor(m);
            shape[n]+=(1-m+n)*spectrum[k];
            shape[n+1]+=(m-n)*spectrum[k];
            power+=spectrum[k];edge+=spectrum[k]*freq;
        }
        const high=edge/(power||1)/1000;
        const normalized=shape.map(v=>v/(power||1));
        const clarity=Math.max(...normalized);
        const change=normalized.map((v,m)=>Math.max(.18*v,v-.82*(prev?.[m]||0)));
        const scale=Math.hypot(...change)||1;
        prev=normalized;
        return {time:f.time,match:f.match,rms:Math.sqrt(sum/length),high,upper,clarity,
            shape:change.map(v=>v/scale)};
    });
    if(upper)return frames;
    // Nearby repetitions can expose a partially masked fundamental.
    // Keep the resonance independent, even when the pitches repeat.
    return frames.map((f,i)=>{
        const peers=[i-sequence.cycle,i+sequence.cycle].map(j=>frames[j])
            .filter(p=>p&&Math.abs(Math.abs(p.time-f.time)-step*sequence.cycle)<step*.5&&dot(f,p)>.35);
        const shape=f.shape.map((v,n)=>v+.55*peers.reduce((s,p)=>s+p.shape[n],0));
        const norm=Math.hypot(...shape)||1;
        return {...f,shape:shape.map(v=>v/norm)};
    });
}

// Match both the overtones and the opening of the filter. A nearby
// key can share the same sample with a small change of playback rate.
function match(frame,zone){
    let cost=Infinity,shift=0;
    const low=zone.upper?59:30,end=zone.upper?120:85;
    for(let d=-6;d<=4;d++){
        let sim=0;
        for(let m=Math.max(low,low+d);m<=Math.min(end,end+d);m++)sim+=frame.shape[m]*zone.shape[m-d];
        const brightness=Math.log2((frame.high+.01)/(zone.high+.01))-d/12;
        const value=1-sim+.28*brightness**2+.008*Math.abs(d);
        if(value<cost){cost=value;shift=d}
    }
    return {cost,shift};
}

function key(frame,upper){
    let midi=60,best=0;
    const at=n=>(frame.shape[n]||0)+(frame.shape[n+1]||0)*.5;
    for(let m=upper?63:33;m<=(upper?112:79);m++){
        const score=at(m)+Math.min(at(m),.64*(at(m+12)+at(m+19)+.55*at(m+24)));
        if(score>best){best=score;midi=m}
    }
    return midi;
}

// One attack only. No phrase or loop is stored in the instrument.
// Play the untransposed note at the PAL DMA rate of its own tracker key.
function capture(data,f,step,index,upper){
    const midi=key(f,upper),note=12+midi%12+(upper&&midi%12<=2?12:0);
    const stride=rate*periods[note]/3546895;
    const length=Math.floor(step*rate/stride)&~1;
    const first=Math.round(f.time*rate);
    const pcm=[];
    let peak=0,power=0;
    for(let i=0;i<length;i++){
        const x=first+i*stride,j=Math.floor(x),a=x-j;
        const value=.25*((data[j-1]||0)*(1-a)+data[j]*(2-a)+data[j+1]*(1+a)+(data[j+2]||0)*a);
        const y=value*Math.min(1,i/10,(length-1-i)/20);
        peak=Math.max(peak,Math.abs(y));
        pcm.push(y);
    }
    for(let i=0;i<length;i++){
        pcm[i]=Math.round(pcm[i]*122/peak)/128;
        power+=pcm[i]**2;
    }
    const name=(upper?"REC Sweep ":"REC Seq ")+(index+1);
    return {sample:{name,data:pcm,volume:36},note,midi,level:Math.sqrt(power/length),shape:f.shape,high:f.high,upper};
}

// Select reusable attacks by how much each new sample improves the fit
// across the passage. The same layers can serve subsequent windows.
function palette(data,frames,step,from,upper,limit){
    const voices=frames.filter(f=>f.time>=from);
    const level=quantile(voices.map(f=>f.rms),.8);
    const candidates=voices.filter(f=>f.match>.58&&f.rms>Math.max(.0005,level*.34)&&f.clarity>(upper?.21:.09));
    if(candidates.length<3)return;
    const choices=candidates.map(f=>({f,errors:voices.map(v=>match(v,f).cost)}));
    const error=voices.map(()=>1);
    const zones=[];
    while(zones.length<limit){
        let best,benefit=0;
        for(const c of choices){
            let gain=0;
            for(let i=0;i<error.length;i++)gain+=Math.max(0,error[i]-c.errors[i])*voices[i].rms/level;
            gain*=.65+c.f.clarity;
            if(gain>benefit){benefit=gain;best=c}
        }
        if(benefit<.12)break;
        for(let i=0;i<voices.length;i++)error[i]=Math.min(error[i],best.errors[i]);
        zones.push(capture(data,best.f,step,zones.length,upper));
    }
    return zones;
}

function play(f,zones,transpose,side,level){
    let best;
    for(const zone of zones){
        const pick=match(f,zone);
        if(!best||pick.cost<best.cost)best={...pick,zone};
    }
    const {zone,shift}=best;
    const n=zone.note+shift+transpose;
    const midi=zone.midi+shift+transpose;
    const gain=.165*64*f.rms/(level*zone.level);
    const levels=[1-side,1+side].map(v=>clamp(Math.round(v*gain),0,64));
    return {id:zone.id,n,midi,levels};
}

export function sampleSequence(grid,previous,slots,add){
    if(!grid.sequence)return;
    const {step,notes}=grid.sequence;
    const {melody,pan}=grid.observations;
    const data=bands(melody);
    const layers=data.map((v,i)=>layer(v,grid.sequence,!!i));
    let bank=previous;
    if(!bank){
        const limit=Math.min(8,Math.floor(slots/2));
        const zones=layers.map((frames,i)=>palette(data[i],frames,step,grid.captureFrom||0,!!i,limit));
        if(zones.some(list=>!list||list.length<2))return;
        bank={zones,level:quantile(notes.map(f=>f.rms),.8)};
        for(const z of zones.flat())z.id=add(z.sample);
    }
    // Round the start once. Rounding every attack independently would
    // occasionally insert a lone backing row at fractional BPM.
    const first=Math.round((notes[0].time-grid.ticks[0].time)*grid.sequence.bpm/15);
    const positions=notes.map(f=>first+Math.round((f.time-notes[0].time)/step));
    for(const [index,f] of notes.entries()){
        const i=positions[index];
        if(!grid.ticks[i])continue;
        const center=Math.round((f.time+step/2)*100);
        const side=pan?median(Array.from(pan.slice(Math.max(0,center-3),center+4))):0;
        const seq=layers.map((a,j)=>play(a[index],bank.zones[j],grid.shift,side,bank.level));
        for(const ticks of [grid.ticks,grid.classic.ticks]){
            // Short holes are rests in the sequence. Leave longer
            // interruptions and following instruments to the normal score.
            const next=positions[index+1]??(ticks.length-i<=3?ticks.length:i+1);
            const end=next-i<=grid.sequence.cycle?next:i+1;
            for(let row=i;row<end&&row<ticks.length;row++){
                const tick=ticks[row];
                tick.sequence=row===i?seq:[];
                for(const k of ["ins","lead","borrow","reply","reserved","hit","drum","low","bass","arp","backing"])delete tick[k];
            }
            const t=ticks[i];
            t.ins=t.lead={index:i,time:t.time,pitch:seq[0].midi-60,end:i+1,voice:"instrument",gain:1};
        }
    }
    return bank;
}
