import {sampleLoop} from "./sampleEdits.js";

const notes="C C# D D# E F F# G G# A A# B".split(" ");
export const pitches=Array.from({length:93},(_,i)=>notes[i%12]+Math.floor(i/12));
export function pitchHz(note){
    if(!pitches.includes(note))throw Error("Invalid pitch");
    return 440*2**((pitches.indexOf(note)-57)/12);
}
export function prompt({text,note,fx}){
    const i=pitches.indexOf(note);
    if(i<0||!["Dry","Wet"].includes(fx))throw Error("Invalid note or effect");
    const register=i<24?"Sub":i<36?"Low":i<60?"Medium":i<72?"High":"Top";
    const sound=text.split(",").map(x=>x.trim()).filter(x=>x&&!/^(one shot|dry|wet|(?:sub|low|medium|high|top) register|[a-g]#?\d)$/i.test(x));
    if(!sound.length)throw Error("Describe the sound");
    return ["One Shot",...sound,fx,register+" Register",note].join(", ");
}

// Normalized autocorrelation over consecutive windows. Reject unstable pitches.
export function pitch(a,rate){
    const hop=Math.min(Math.floor(rate*.12),Math.floor(a.length/4));
    if(hop<rate*.04)return;
    const found=[];
    for(let pos=hop;pos+hop<=a.length&&found.length<5;pos+=hop){
        let last=0,prev=0;
        for(let lag=1;lag<Math.min(hop/2,rate/30);lag++){
            let xy=0,xx=0,yy=0;
            for(let i=pos;i<pos+hop-lag;i+=3){
                const x=a[i],y=a[i+lag];
                xy+=x*y;xx+=x*x;yy+=y*y;
            }
            const v=xy/Math.sqrt(xx*yy||1);
            if(lag>=3&&lag-1>rate/2400&&last>.88&&last>=prev&&last>v){
                found.push(rate/(lag-1+.5*(prev-v)/(prev-2*last+v)));
                break;
            }
            prev=last;last=v;
        }
    }
    found.sort((a,b)=>a-b);
    const mid=found[found.length>>1];
    if(found.length>=2&&found.every(x=>Math.abs(x/mid-1)<.025))return mid;
}

function sustain(a,period){
    const end=(a.length*.8)&~1;
    let best=.002,loop=sampleLoop(0,0);
    for(let n=3;n*period<end*.55;n++){
        const start=(end-n*period+1)&~1;
        let error=0,power=0;
        for(let k=-32;k<32;k++){
            error+=(a[start+k]-a[end+k])**2;
            power+=a[end+k]**2;
        }
        if(power>64*8**2&&error/power<best){
            best=error/power;loop=sampleLoop(start,end);
        }
    }
    return loop;
}

export function prepare(stereo,{name,rate,target,auto=true,loop=false,volume=64,finetune=0,cents=0}){
    if(stereo.length!==180224||!stereo.every(Number.isFinite))throw Error("Invalid decoder output");
    const a=new Float32Array(88200),right=stereo.subarray(90112);
    let l=0,r=0,m=0;
    for(let i=0;i<a.length;i++){
        l+=stereo[i]**2;r+=right[i]**2;
        a[i]=(stereo[i]+right[i])/2;m+=a[i]**2;
    }
    if(m<.05*(l+r))a.set((l>=r?stereo:right).subarray(0,a.length));
    const dc=a.reduce((x,y)=>x+y,0)/a.length;
    let peak=0,end=a.length;
    for(let i=0;i<end;i++)peak=Math.max(peak,Math.abs(a[i]-=dc));
    if(peak<1e-6)throw Error("Silent sample");
    while(end>5292&&Math.abs(a[end-1])<peak*.001)end--;
    end=Math.min(a.length,end+2646);
    const hz=auto?pitch(a.subarray(0,end),44100):undefined;
    const step=44100/rate*(hz?target/hz:1)*2**(cents/1200);
    const size=Math.floor(end/step/2)*2;
    if(!(size>=4&&size<=65534))throw Error("Length outside PT 2.3D limits");
    // Same Hann-windowed sinc kernel as Cover, with a final 8 ms fade.
    const cutoff=Math.min(1,1/step),radius=8/cutoff,pcm=new Float32Array(size);
    peak=0;
    for(let i=0;i<size;i++){
        const x=i*step;
        let y=0,w=0;
        for(let j=Math.max(0,Math.ceil(x-radius));j<=Math.min(end-1,x+radius);j++){
            const d=Math.PI*(x-j),k=(d?Math.sin(d*cutoff)/(d*cutoff):1)*(1+Math.cos(d/radius));
            y+=k*a[j];w+=k;
        }
        pcm[i]=y/w*Math.min(1,(size-i-1)*step/353);
        peak=Math.max(peak,Math.abs(pcm[i]));
    }
    if(!(peak>1e-6))throw Error("No audible PCM");
    const bytes=Int8Array.from(pcm,x=>Math.round(x*120/peak));
    return {hz,record:{name:Array.from(name,c=>c.codePointAt(0)<=255?c:"?").slice(0,22).join(""),
        volume:Math.max(0,Math.min(64,volume|0)),finetune:Math.max(-8,Math.min(7,finetune|0)),
        loop:loop&&hz?sustain(bytes,44100/hz/step):sampleLoop(0,0),
        originalSampleRate:rate,data:Array.from(bytes,x=>x/128)}};
}
