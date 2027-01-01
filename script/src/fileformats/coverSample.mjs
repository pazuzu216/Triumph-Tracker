import {balance} from "./composerSound.mjs";
import {measure,sampleMidi} from "./coverNotes.mjs";

const rate=22050;
const hz=midi=>440*2**((midi-69)/12);
const c2=3546895/428;

function rms(data,start,end){
    let sum=0;
    for(let i=start;i<end;i++)sum+=data[i]**2;
    return Math.sqrt(sum/Math.max(1,end-start));
}

function similarity(data,start,end,lag){
    let xy=0,power=0;
    for(let i=start+lag;i<end;i++){
        const x=data[i],y=data[i-lag];
        xy+=x*y;power+=x*x+y*y;
    }
    return 2*xy/(power||1);
}

// Fit the period to the *recorded* note. Small tuning errors matter
// when a loop repeats many times. A chord, glissando or drum tail is
// a poor source even if the transcription gives it a single pitch.
function tone(data,start,end,midi,lead,alternate=false){
    const expected=rate/hz(midi);
    const level=rms(data,start,end);
    const before=rms(data,Math.max(0,start-880),start);
    if(level<.008||!alternate&&before>level*.22)return;
    if(lead){
        // Ignore a few isolated noisy samples before the true onset, but
        // keep the rise of a soft attack.
        const first=start;
        while(start+66<=end&&rms(data,start,start+66)<level*.17)start+=33;
        start=Math.max(first,start-66);
    }else while(start<end&&Math.abs(data[start])<level*.16)start++;
    const body=start+Math.round(rate*.032);
    if(end-body<Math.max(rate*.081,expected*5))return;
    const fit=lag=>similarity(data,body,end,lag);
    let best=0,lag;
    for(let n=Math.floor(expected*.967);n<=Math.ceil(expected*1.033);n++){
        const score=fit(n);
        if(score>best){best=score;lag=n}
    }
    if(best<(alternate?.68:.94))return;
    const a=fit(lag-1),b=fit(lag+1);
    const period=lag+.5*(a-b)/(a+b-2*best||1);
    if(Math.abs(period/expected-1)>.03)return;
    if(alternate&&(best<.94||before>level*.22)){
        // A previous note can ring across the attack of a new one.
        // Only accept an additional register when most of the sound
        // belongs to it and the isolated signal passes the clean test.
        const first=Math.max(0,start-880);
        const isolated=harmonics(data,first,end,period);
        let at=start-first;
        const signal=rms(isolated,at,isolated.length),floor=rms(isolated,0,at);
        if(signal<level*.65||floor>.32*signal)return;
        while(at+110<=isolated.length&&rms(isolated,at,at+110)<floor*2.2)at+=55;
        const clip=isolated.subarray(Math.max(0,at-66));
        for(let i=0;i<Math.min(clip.length,110);i++)clip[i]*=i/110;
        const note=tone(clip,0,clip.length,midi,true);
        if(note)note.score*=best;
        return note;
    }
    // A rounded row can end before the note does. Retain the ringing
    // partials only while the waveform still agrees with this pitch.
    if(lead){
        const limit=Math.min(data.length,end+Math.round(.025*rate));
        while(end+55<=limit&&similarity(data,end-lag-220,end+55,lag)>.96)end+=55;
    }
    return {data,start:Math.max(0,start-20),body,end,period,midi,score:best-.2*before/level};
}

// Average neighbouring cycles at the measured (fractional) period. This
// retains the changing partials of the recorded note, while unrelated
// pitches tend to cancel. Never borrow audio beyond the candidate note.
function harmonics(data,first,end,period,radius){
    const result=new Float32Array(end-first);
    radius??=Math.max(3,Math.min(10,Math.round(.019*rate/period)));
    const taps=[];
    for(let k=1-radius;k<radius;k++){
        const offset=k*period,j=Math.floor(offset);
        taps.push({j,f:offset-j,w:1+Math.cos(Math.PI*k/radius)});
    }
    for(let i=first;i<end;i++){
        let sum=0,weight=0;
        for(const {j,f,w} of taps){
            const p=i+j;
            if(p<first||p>=end-1)continue;
            sum+=w*(data[p]+f*(data[p+1]-data[p]));
            weight+=w;
        }
        result[i-first]=sum/(weight||1);
    }
    return result;
}

// Find a stable sustain after the attack. Keep whole cycles in an even
// number of bytes, and blend across a matching period before the loop.
// The recorded instrument and the fallback share the same C-2 pitch.
function sustain({data,body,end,period},center,lead){
    const target=c2/hz(center);
    const fade=Math.round(Math.max(period,rate*(lead?.019:.009)));
    let best;
    // A near-perfect seam early in a synth attack can freeze the filter
    // before it opens. Keep the evolving portion and loop the late body.
    const max=Math.min(lead?512:32,Math.floor((end-body-fade)/period),Math.round(rate*(lead?.39:.095)/period));
    const earliest=lead?end-Math.min(.018*rate,.12*(end-body)):body;
    for(let cycles=Math.max(2,Math.ceil(max*(lead?.6:.48)));cycles<=max;cycles++){
        const length=Math.round(cycles*target/2)*2;
        const error=Math.abs(length/(cycles*target)-1);
        if(error>.003)continue;
        const span=cycles*period,offset=Math.round(span);
        for(let b=end;b>=Math.max(earliest,body+fade+offset);b-=110){
            let diff=0,power=0,x=0,y=0;
            for(let i=b-fade;i<b;i++){
                const a=data[i],v=data[i-offset];
                diff+=(a-v)**2;
                power+=a*a+v*v;
            }
            if(!power||diff>(lead?1.18:.22)*power)continue;
            const score=diff/power+error*30+(lead?.36:.1)*(1-cycles/max)+(lead?2:.08)*(end-b)/(end-body);
            if(best&&score>=best.score)continue;
            // Check the fundamental itself so that a strong overtone
            // cannot silently become the new root of the instrument.
            let energy=0;
            for(let i=0;i<offset;i++){
                const phase=i*2*Math.PI/period,v=data[b-offset+i];
                x+=v*Math.cos(phase);y+=v*Math.sin(phase);energy+=v*v;
            }
            if(x*x+y*y<energy*offset*.06||energy<.000016*offset)continue;
            best={length,step:span/length,fade,end:b,score};
        }
    }
    return best;
}

// Bound swells in a long sustain without lifting the noise before its
// attack. Apply gain before looping so both sides of the splice match.
function softenPeaks(data,start,end,riff){
    const span=Math.round(.026*rate);
    const power=new Float64Array(end-start+1);
    for(let i=start;i<end;i++)power[i-start+1]=power[i-start]+data[i]*data[i];
    const mean=power.at(-1)/(end-start);
    const out=data.slice(start,end);
    for(let i=0;i<out.length;i++){
        const a=Math.max(0,i-span),b=Math.min(out.length,i+span);
        const local=(power[b]-power[a])/(b-a);
        if(local>mean||riff&&i>span&&local>mean*.1)out[i]*=Math.cbrt(mean/local);
    }
    return out;
}

// A short orchestral loop can repeat an entire swell several times a
// second at the top of the keyboard. Interpolate between adjacent cycles
// at equal phase to slow the swell without changing pitch or the attack.
function stretchLoop(sample,center,midi){
    const {data,loop}=sample,{start,length}=loop;
    const cycles=Math.round(length*hz(center)/c2);
    const factor=Math.min(8,Math.floor((65534-start)/length),Math.ceil(.9*hz(midi)/cycles));
    if(factor<2||cycles<4)return;
    const period=length/cycles;
    const body=data.slice(start);
    function at(x){
        x=(x+length)%length;
        const j=Math.floor(x);
        return body[j]+(body[(j+1)%length]-body[j])*(x-j);
    }
    loop.length=length*factor;
    for(let i=0;i<loop.length;i++){
        const lag=i*(1-1/factor)/period,whole=Math.floor(lag);
        const x=i-whole*period,mix=.5-.5*Math.cos(Math.PI*(lag-whole));
        data[start+i]=Math.round(((1-mix)*at(x)+mix*at(x-period))*128)/128;
    }
}

// Windowed sinc resampling keeps upper partials from folding into the
// bass when moving the captured note into the kit's playback register.
function capture(note,loop,role,center){
    const {data,start}=note;
    const {step,fade,length,end}=loop;
    const size=Math.floor((end-start)/step)&~1;
    if(size>131070||size<=length)return;
    const cutoff=Math.min(1,1/step),radius=Math.ceil(5/cutoff);
    const body=!role&&end-start>rate*.3&&softenPeaks(data,start,end,note.riff);
    function read(x){
        let y=0,weight=0;
        for(let i=Math.max(body?start:0,Math.ceil(x-radius));i<=Math.min(end-1,x+radius);i++){
            const d=Math.PI*(x-i),k=(d?Math.sin(d*cutoff)/(d*cutoff):1)*(1+Math.cos(d/radius));
            y+=k*(body?body[i-start]:data[i]);weight+=k;
        }
        return y/weight;
    }
    const pcm=[];
    let peak=0;
    for(let i=0;i<size;i++){
        const x=end-(size-i)*step;
        const mix=Math.max(0,1-(end-x)/fade);
        let y=read(x);
        if(mix)y+=(role?mix:.5-.5*Math.cos(Math.PI*mix))*(read(x-length*step)-y);
        y*=Math.min(1,i/8);
        peak=Math.max(peak,Math.abs(y));
        pcm.push(y);
    }
    if(!peak)return;
    const sample={name:role?"REC Bass":"REC Lead",finetune:0,loop:{enabled:true,start:size-length,length},
        data:pcm.map(x=>Math.round(120*x/peak)/128)};
    if(note.ensemble||note.riff)stretchLoop(sample,center,note.midi);
    if(sampleMidi(sample)!==center)return;
    sample.volume=balance(sample.data,sample.loop,48,role);
    if(note.riff)sample.volume=Math.min(64,Math.round(sample.volume*1.16));
    return sample;
}

function pickTone(grid,role,center,anchor,direction){
    const {ticks,observations,shift=0,captureFrom=0}=grid;
    if(role&&observations.weakBass)return;
    const data=role?observations.stems.bass:observations.melody;
    const candidates=[];
    for(const t of ticks){
        const n=role?t.low:t.lead;
        if(!n||n.vocal||n.voice==="answer"||n.continued||n.slide||n.time<captureFrom)continue;
        const midi=(role?n.midi:60+n.pitch)-shift;
        if(!(midi>=28&&midi<=89))continue;
        if(direction&&(midi-anchor)*direction<6)continue;
        const start=Math.max(0,Math.round(n.time*rate));
        const last=ticks[n.end];
        const stop=(role?last?.time:last?.lead?.time??last?.time)??data.length/rate;
        const end=Math.min(data.length,Math.floor(rate*Math.min(n.time+(role?.32:.68),stop-(role?.009:.004))));
        if(end-start<rate*.12)continue;
        const note=tone(data,start,end,midi,!role,!!direction);
        if(note)candidates.push(note);
    }
    for(const note of candidates.sort((a,b)=>b.score-a.score).slice(0,4)){
        for(const long of (role?[false]:[true,false])){
            const loop=sustain(note,center,long);
            const sample=loop&&capture(note,loop,role,center);
            if(sample)return {sample,midi:note.midi,note};
        }
    }
}

export function extractTone(grid,role,center,ensemble=false){
    return pickTone(grid,role,center)?.sample||
        (role&&ensemble&&grid.observations.weakBass?ensembleBass(grid,center):undefined);
}

// In orchestral recordings even a prominent bass section often remains
// in Other. Follow its first two partials with a triangular moving window.
// The higher partials can include the melody two octaves above the bass.
function ensembleBass({ticks,observations,shift=0,captureFrom=0},center){
    const data=observations.melody,candidates=[];
    for(const {low:n} of ticks){
        if(!n||n.time<captureFrom||n.continued)continue;
        const midi=n.midi-shift;
        const stop=Math.min(ticks[n.end]?.time??data.length/rate,n.time+.34);
        if(midi<33||midi>50||stop-n.time<.3)continue;
        const before=measure(data,n.time-.11,.11,midi,midi).tones[midi];
        const body=measure(data,n.time+.055,.19,midi-2,midi+2);
        const peak=body.tones[midi];
        if(peak>Math.max(.01,4*before,body.rms*.38,1.7*body.tones[midi-2],1.7*body.tones[midi+2]))
            candidates.push({start:Math.max(0,Math.floor((n.time-.05)*rate)),end:Math.floor(stop*rate),
                time:n.time,midi,score:peak/(before+.005)});
    }
    for(const {start,end,time,midi} of candidates.sort((a,b)=>b.score-a.score).slice(0,3)){
        const clip=new Float32Array(end-start);
        const radius=Math.round(rate*.032);
        for(const h of [1,2]){
            const w=2*Math.PI*hz(midi)*h/rate;
            const x=new Float64Array(clip.length),y=new Float64Array(clip.length);
            for(let j=0;j<clip.length;j++){
                x[j]=data[start+j]*Math.cos(w*j);
                y[j]=data[start+j]*Math.sin(w*j);
            }
            for(const v of [x,y]){
                for(let j=1;j<v.length;j++)v[j]+=v[j-1];
                for(let j=v.length-1;j>=0;j--)v[j]=(v[j]-(v[j-radius]||0))/radius;
            }
            let a=0,b=0;
            for(let j=clip.length-1;j>=0;j--){
                a+=x[j]-(x[j+radius]||0);b+=y[j]-(y[j+radius]||0);
                clip[j]+=2*(a*Math.cos(w*j)+b*Math.sin(w*j))/radius;
            }
        }
        const note=tone(clip,Math.round(time*rate)-start,clip.length-radius,midi,false);
        if(!note)continue;
        const loop=sustain(note,center,false);
        const sample=loop&&capture(note,loop,1,center);
        if(sample)return sample;
    }
}

// The room and the rest of an ensemble rarely stop before a brass
// entrance. Look for a new harmonic series across several melody notes,
// then isolate one attack from the recording, including its changing
// partials. Keep the normal tuning, sustain and loop checks.
function ensembleTone({ticks,observations,shift=0,captureFrom=0,riff},center){
    const data=observations.melody,candidates=[];
    for(const {lead:n} of ticks){
        if(!n||n.voice!=="instrument"||n.slide||n.spare||n.continued||n.time<captureFrom)continue;
        const midi=60+n.pitch-shift;
        if(midi<52||midi>81)continue;
        const next=ticks[n.end];
        const stop=Math.min(next?.lead?.time??next?.time??data.length/rate,n.time+.54)-.01;
        if(stop-n.time<.32)continue;
        const before=measure(data,n.time-.085,.08,midi,midi+19);
        const frames=[.02,.10,.18,.26].map(dt=>measure(data,n.time+dt,.075,midi,midi+19));
        const energy=({tones})=>Math.hypot(tones[midi],tones[midi+12],tones[midi+19]);
        const clear=frames.filter(f=>energy(f)>Math.max(.012,f.rms*.53)&&
            f.tones[midi]>.24*f.rms&&f.tones[midi+12]>.14*f.rms&&(riff||f.tones[midi+19]>.09*f.rms));
        if(clear.length<2)continue;
        const level=Math.max(...clear.map(energy));
        if(energy(before)>(riff ? .84 : .48)*level)continue;
        candidates.push({midi,time:n.time,stop,score:clear.length*level/(level+energy(before))});
    }
    if(new Set(candidates.map(c=>c.midi)).size<(riff?2:3))return;
    for(const c of candidates.sort((a,b)=>b.score-a.score).slice(0,6)){
        const period=rate/hz(c.midi),first=Math.max(0,Math.round((c.time-.05)*rate));
        const end=Math.min(data.length,Math.floor(c.stop*rate));
        const clip=harmonics(data,first,end,period,Math.round(.035*rate/period));
        const start=Math.max(0,Math.round(c.time*rate)-first);
        if(rms(clip,start,clip.length)<.38*rms(data,first+start,end))continue;
        const note=tone(clip,start,clip.length,c.midi,true,!!riff);
        if(!note)continue;
        note.ensemble=!riff;
        note.riff=!!riff;
        // The ensemble may move on before the model's nominal end.
        // Keep the attack and stop at the last usable sustained body.
        for(;note.end-note.body>rate*.20;note.end-=Math.round(rate*.025)){
            const loop=sustain(note,center,true);
            const sample=loop&&capture(note,loop,0,center);
            if(sample)return {sample,midi:c.midi,note};
        }
    }
}

// Bound the set to one sample per register from the same passage.
// Across key changes each sample uses the same calibrated C-2 pitch.
export function leadTones(grid,center,extend=false){
    const main=pickTone(grid,0,center)||(grid.faithful&&extend&&ensembleTone(grid,center));
    if(!main)return [];
    const tones=[main];
    for(const direction of [-1,1]){
        const extra=pickTone(grid,0,center,main.midi,direction);
        if(!extra)continue;
        extra.sample.name+=direction<0?" Low":" High";
        tones.push(extra);
    }
    if(extend&&center<=72){
        // Keep the original recording for this second resampling pass,
        // not the already quantised MOD waveform. Install the result in
        // the kit only when a verified high phrase would otherwise fold.
        const top=tones.reduce((a,b)=>b.midi>a.midi?b:a);
        const loop=sustain(top.note,center+12,true);
        const sample=loop&&capture(top.note,loop,0,center+12);
        if(sample){
            sample.name="REC Lead Upper";
            top.upper=sample;
        }
    }
    return tones.map(({sample,midi,upper,note})=>({sample,midi,upper,ensemble:note.ensemble}));
}

// A separate, non-looping release plays only the late body of this
// register. No new attack and no audio from the overlapping instrument.
export function leadRelease(sample,midi,center){
    const {data,loop}=sample;
    const speed=c2*2**((midi-center)/12);
    const size=Math.min(16384,Math.round(speed*.235))&~1;
    const tail=Array.from({length:size},(_,i)=>{
        const body=data[loop.start+i%loop.length];
        const envelope=Math.min(1,i/(speed*.009))*(.5+.5*Math.cos(Math.PI*i/(size-1)));
        return Math.round(body*envelope*128)/128;
    });
    return {name:sample.name.replace("Lead","Tail"),volume:Math.max(1,Math.round(.69*sample.volume)),
        data:tail,finetune:0,loop:{enabled:false,start:0,length:2}};
}
