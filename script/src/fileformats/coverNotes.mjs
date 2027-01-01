import {median} from "../audio/coverEvents.js";
import {eventSlot,placeHit} from "./coverRhythm.mjs";
import {splitVoices} from "./coverChannels.mjs";

const rate=22050;
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const pc=n=>(n%12+12)%12;
const hz=m=>440*2**((m-69)/12);
const oscillators=Array.from({length:101},(_,m)=>2*Math.cos(8*Math.PI*hz(m)/rate));
const windows=new Map();

// Hann-windowed projections on the equal-tempered scale. Four-sample
// averaging removes much of the attack noise above the notes of interest.
export function measure(data,time,length,low,high){
    const first=Math.max(0,Math.round(time*rate));
    const size=Math.min(Math.floor(length*rate/4),Math.floor((data.length-first)/4));
    const tones=new Float32Array(101);
    if(size<32)return {tones,rms:0,body:0,high:0};
    if(!windows.has(size))windows.set(size,Float32Array.from({length:size},(_,i)=>1-Math.cos(2*Math.PI*i/size)));
    const window=windows.get(size),block=new Float32Array(size);
    let power=0,body=0,edge=0,last=0,front=0;
    for(let i=0,j=first;i<size;i++,j+=4){
        const x=(data[j]+data[j+1]+data[j+2]+data[j+3])*.25;
        power+=x*x;edge+=(x-last)**2;last=x;
        if(i<size*.25)front+=x*x;
        block[i]=x*window[i];
        body+=block[i]*x;
    }
    for(let m=low;m<=high;m++){
        const w=oscillators[m];
        let a=0,b=0;
        for(let i=0;i<size;i++){const c=block[i]+w*a-b;b=a;a=c}
        tones[m]=Math.sqrt(Math.max(0,a*a+b*b-w*a*b))*2/size;
    }
    return {tones,rms:Math.sqrt(power/size),body:Math.sqrt(body/size),high:Math.sqrt(edge/(power||1)),
        attack:Math.sqrt(4*front/(power||1))};
}

// Measure the actual loop in its C-2 register. A strong overtone must
// not turn a bass into a tenor. Include the instrument's finetune.
export function sampleMidi(sample){
    const {loop,data,finetune=0}=sample;
    if(!loop?.enabled||loop.length<3)return 60;
    const size=Math.min(6144,Math.max(2048,loop.length)),block=Float32Array.from({length:size},(_,i)=>
        data[loop.start+i%loop.length]*(1-Math.cos(2*Math.PI*i/size)));
    const tones=new Float32Array(109);
    for(let n=24;n<=107;n++){
        const w=2*Math.cos(2*Math.PI*hz(n-finetune/8)/8287);
        let a=0,b=0;
        for(const x of block){const c=x+w*a-b;b=a;a=c}
        tones[n]=Math.sqrt(Math.max(0,a*a+b*b-w*a*b));
    }
    let best=0,midi=60;
    for(let n=24;n<=84;n++){
        const fundamental=tones[n];
        const score=fundamental+.55*Math.min(fundamental*2,tones[n+12]+tones[n+19]+tones[n+24]);
        if(score>best){best=score;midi=n}
    }
    // Brass often has a stronger second harmonic than its fundamental.
    // The third partial is an odd multiple of the lower pitch. A genuine
    // high C with ordinary overtones will not have both of these peaks.
    if(midi>=36){
        const isolated=n=>tones[n]>1.3*Math.max(tones[n-1],tones[n+1]);
        const root=tones[midi-12],second=tones[midi],third=tones[midi+7];
        if(root>second*.12&&third>second*.2&&root+third>second*.62&&
            isolated(midi-12)&&isolated(midi+7))midi-=12;
    }
    return midi;
}

export function sampleNote(midi,c2){
    let n=Math.round(midi-c2+12);
    while(n<0)n+=12;
    while(n>35)n-=12;
    return n;
}

// Check the separated recording, in its original key, before extending
// either the range or the duration of a captured instrumental lead.
export function recordedPhrases({ticks,observations,shift=0,precise},center){
    const data=observations.melody;
    const floor=Math.max(.001,observations.levels.other.rms*.12);
    const notes=ticks.flatMap(t=>t.lead?[t.lead]:[]);
    const solo=n=>n?.voice==="instrument"&&!n.spare&&!n.continued&&!n.slide;
    const pitch=n=>60+n.pitch-shift;
    const rings=[];
    for(const [i,n] of notes.entries()){
        if(!solo(n))continue;
        const m=pitch(n);
        if(m<42||m>99)continue;
        if(m+shift>=center+12){
            // A weak high partial above a strong lower fundamental is
            // insufficient evidence for moving the entire phrase up.
            let high=0,low=0,total=0;
            const stop=Math.min(n.time+.36,ticks[n.end]?.time??data.length/rate);
            // Short windows tolerate the same relative pitch drift on
            // a high synth note as a longer window on a low note.
            for(let t=n.time;t+.04<=stop;t+=.035){
                const f=measure(data,t,.04,m-12,m);
                high+=f.tones[m];low+=f.tones[m-12];total+=f.rms;
            }
            n.upperVote=high>floor&&high>low*1.12?1:low>high*1.12?-1:0;
            if(n.upperVote>0&&m+shift>center+23)n.prominence=high/total;
        }
        const next=notes[i+1];
        if(!solo(next)||n.end!==next.index||next.time-n.time<.14||next.time-n.time>.72||
            ticks[next.index].answerSpace||notes[i+2]?.time-next.time<.16)continue;
        // Do not mistake the new note or its partials for a ringing
        // predecessor. Close pitches are unresolved in a short frame.
        const a=hz(m),b=hz(pitch(next));
        if(Math.abs(a-Math.max(1,Math.round(a/b))*b)<Math.max(33,a*.035))continue;
        const level=dt=>measure(data,next.time+dt,.075,m,m).tones[m];
        const body=Math.max(level(-.145),level(-.08));
        if(body<floor)continue;
        const early=level(.022),late=level(.095);
        const hold=Math.min(early,late);
        if(hold<Math.max(floor,body*.26)||hold>body*1.8)continue;
        const before=measure(data,n.time-.083,.075,m,m).tones[m];
        if(n.time>.09&&before>body*.85)continue;
        rings.push({i,n,gain:clamp((early+late)/(2*body),.35,1)});
    }
    // An isolated coincidence is often a chord tone. Require repeated
    // overlap within one connected passage, even for its first note.
    for(const [j,{i,n,gain}] of rings.entries()){
        const near=k=>rings[k]&&Math.abs(rings[k].i-i)<=4&&Math.abs(rings[k].n.time-n.time)<1.6;
        if([j-2,j-1,j+1,j+2].filter(near).length>=2)n.ring=gain;
    }
    if(!precise)return;
    // For overlapping runs a broadband transient can be due to a
    // different voice. Time the rise at the *incoming* pitch instead.
    const offsets=notes.map((n,i)=>{
        if(!solo(n)||!(n.ring||notes[i-1]?.ring))return;
        const m=pitch(n);
        if(m<48||m>96)return;
        const levels=Array.from({length:11},(_,j)=>measure(data,n.time-.035+j*.01,.05,m,m).tones[m]);
        const peak=Math.max(...levels);
        if(peak<floor*2||levels[0]>.42*peak)return;
        const rise=levels.findIndex(x=>x>levels[0]+.34*(peak-levels[0]));
        return (rise-1)*.01;
    });
    // Correct an entire regular figure or leave it alone. Scattered
    // EDx edits on just the clearest attacks would introduce jitter.
    for(let i=0;i<notes.length;){
        const start=i++;
        const span=notes[start].end-notes[start].index;
        if(!solo(notes[start])||span<2)continue;
        while(i<notes.length&&solo(notes[i])&&notes[i-1].end===notes[i].index&&
            notes[i].end-notes[i].index===span&&
            Math.abs(notes[i].time-notes[i-1].time-(ticks[notes[i].index].time-ticks[notes[i-1].index].time))<.018&&
            Math.abs(notes[i].time-ticks[notes[i].index].time)<.045)i++;
        const nearby=offsets.slice(start,i).filter(x=>x!=null);
        if(nearby.length<Math.max(3,(i-start)*.22))continue;
        const offset=median(nearby);
        if(offset<.03||nearby.filter(x=>Math.abs(x-offset)<=.02).length<nearby.length*.65)continue;
        const run=notes.slice(start,i);
        const delays=run.map(n=>{
            const t=ticks[n.index];
            return Math.round((n.time+offset-.01-t.time)*t.bpm/2.5);
        });
        if(delays.every((d,j)=>d>=run[j].delay&&d<=5&&d-run[j].delay<=4&&run[j].end>run[j].index+1))
            run.forEach((n,j)=>n.delay=delays[j]);
    }
}

function bassPitch(frame,chord,last,shift,weak,hit){
    const t=frame.tones;
    let best=0,midi;
    // A noisy low peak under a kick is insufficient. Look for a harmonic
    // series and use the recognized harmony only to resolve close calls.
    for(let m=28;m<=55;m++){
        const a=t[m],b=t[m+12],c=t[m+19],d=t[m+24];
        const support=.55*b+.85*c+.45*d;
        let merit=a*.55+Math.min(a*2,support)+.35*support;
        if(weak&&hit)merit=.18*Math.min(a,b+c+d)+.32*b+c+.86*d;
        if(weak&&!hit&&a<support*.13)merit*=.55;
        if(weak&&hit&&c+d<.5*b)merit*=.42;
        if(weak&&hit&&Math.min(c,d)<.12*Math.max(b,c,d))merit*=.65;
        if(pc(m+shift)===chord?.bass)merit*=1.12;
        if(m===last)merit*=1.055;
        if(merit>best){best=merit;midi=m}
    }
    if(!midi)return;
    const harmonic=t[midi+12]+t[midi+19]+t[midi+24];
    if(weak&&hit&&harmonic<frame.rms*.19)return;
    if(best<frame.rms*(weak?(hit?.29:.64):.46))return;
    return {midi,weight:best,harmonic};
}

function peak(data,from,to){
    let power=0;
    const first=Math.max(0,Math.round(from*rate)),last=Math.min(data.length,Math.round(to*rate));
    for(let i=first;i<last;i++)power+=data[i]*data[i];
    return Math.sqrt(power/Math.max(1,last-first));
}

function attack(data,start,seconds,step=.01){
    let before=peak(data,start-step,start),best=0,time=start;
    for(let i=0;i<Math.min(seconds*.85,.13);i+=step){
        const level=peak(data,start+i,start+i+step);
        const change=level-1.22*before;
        if(change>best){best=change;time=start+i}
        before=level;
    }
    // A slow attack reaching its peak several ticks late is not itself
    // a syncopation. Delay only after a genuinely quiet lead-in.
    if(time>start&&peak(data,start,time)>.2*peak(data,time,time+step))time=start;
    return {time,change:best};
}

// A sustained low tone can remain in Other while the separated bass
// contains little but leakage. A longer window resolves adjacent low
// pitches. Never infer a pedal from the chord label alone.
function pedalTones(ticks,{melody,levels}){
    const frames=ticks.map(row=>{
        const gap=15/row.bpm;
        if(row.section==="silence"||peak(melody,row.time,row.time+gap)<Math.max(.0005,levels.other.rms*.05))return;
        const {tones,rms}=measure(melody,row.time+gap/2-.16,.32,26,51);
        const frame={rms};
        let best=Math.max(.002,rms*.15,levels.other.rms*.1);
        for(let m=28;m<=48;m++){
            const power=tones[m];
            if(power<best||power<Math.max(tones[m-1],tones[m+1])||
                power<1.25*Math.max(tones[m-2],tones[m+2]))continue;
            best=power;
            frame.note={midi:m,weight:power,harmonic:0,pedal:true};
        }
        return frame;
    });
    // Require several consecutive observations. Bridge one masked frame
    // only when there is sound and the same pitch on either side.
    for(let i=1;i+1<frames.length;i++){
        const a=frames[i-1]?.note,b=frames[i],c=frames[i+1]?.note;
        if(a&&a.midi===c?.midi&&b?.rms>a.weight*.25&&!b.note)b.note=a;
    }
    for(let i=0;i<frames.length;){
        const note=frames[i]?.note;
        if(!note){i++;continue}
        let end=i+1;
        while(frames[end]?.note?.midi===note.midi)end++;
        if(end-i<3||(end-i)*15/ticks[i].bpm<.55)
            for(let j=i;j<end;j++)delete frames[j].note;
        i=end;
    }
    return frames;
}

function followBass(ticks,observations,shift,precise,faithful){
    const {bass,weakBass,levels}=observations;
    const pedals=faithful&&!observations.side?pedalTones(ticks,observations):null;
    let last,held;
    const floor=Math.max(.0006,(weakBass?levels.other.rms:levels.bass.rms)*(weakBass?.15:.06));
    for(const [i,row] of ticks.entries()){
        const gap=15/row.bpm;
        const frame=measure(bass,row.time+gap*.08,Math.min(.14,gap*.92),28,79);
        const hit=weakBass&&row.drum&&row.drum!==4;
        let note=frame.rms>floor&&row.section!=="silence"&&bassPitch(frame,row.chord,last?.midi,shift,weakBass,hit);
        const other=pedals?.[i];
        // Use different entry/exit levels so the two estimates don't
        // trade octaves every time a fading stem crosses the threshold.
        const threshold=last?.pedal ? .18 : .12;
        if(other&&!hit&&(weakBass||frame.rms<other.rms*threshold)){
            // A clear individual attack still wins over a quiet drone.
            const fundamental=note&&frame.tones[note.midi];
            if(other.note&&(!note||pc(note.midi)===pc(other.note.midi)||
                fundamental<Math.max(frame.rms*.76,other.note.weight*.65)))note=other.note;
            else if(!note||fundamental<frame.rms*(weakBass ? .42 : .76))note=null;
        }
        if(!note){
            if(held&&(!hit||last?.missing)){
                held.end=i;
                held=last=null;
            }else if(last)last.missing=true;
            continue;
        }
        const {time,change}=attack(bass,row.time,gap,.032);
        const onset=!note.pedal&&change>frame.rms*.35&&(!hit||!weakBass);
        const restarted=last&&!note.pedal&&!last.pedal&&(!faithful||onset||row.drum)&&(note.harmonic>last.harmonic*1.3&&note.weight>last.weight*1.06||
            !weakBass&&note.weight>last.weight*1.48);
        if(!last||note.midi!==last.midi||restarted||onset&&note.weight>last.weight*1.18){
            row.bass=pc(note.midi+shift);
            if(held)held.end=i;
            row.low=held={index:i,midi:note.midi+shift,level:note.weight,time:onset?time:row.time,
                delay:eventSlot(ticks,i,onset?time:row.time,precise).delay,end:ticks.length};
        }
        last=note;
    }
}

function pitchPower(frame,midi){
    const t=frame.tones;
    return (t[midi]||0)+.55*(t[midi+12]||0)+.26*(t[midi+19]||0);
}

// Some transcriptions follow an overtone (especially sung parts).
// Require agreement across several notes before moving an entire voice.
// An isolated bright vowel or a chord change must not flip the register.
function octaveVote(ticks,key,frames,level,shift){
    let lower=0,same=0,upper=0;
    let dominant=0,harmonics=0;
    const roots=new Set();
    for(const [i,tick] of ticks.entries()){
        const note=tick[key];
        if(!note)continue;
        const m=note.pitch+60-shift;
        let a=0,b=0,c=0,peak;
        for(let j=i;j<Math.min(note.end,i+4,frames.length);j++){
            const t=frames[j].tones;
            if(!peak||t[m]>peak[m])peak=t;
            a+=t[m-12]||0;
            b+=t[m]||0;
            c+=t[m+12]||0;
        }
        if(Math.max(a,b,c)<level*.34)continue;
        // A bright synth can be dominated by harmonic 2. Harmonics
        // 1 and 3 then peak an octave below and a fifth above the
        // predicted note. Require both peaks to track several pitches
        // before interpreting the whole voice in that lower register.
        if(key==="ins"&&m>=48&&m<=92&&peak?.[m]>level*.65&&peak[m]>1.5*peak[m+12]){
            dominant++;
            const isolated=(n,ratio)=>peak[n]>ratio*peak[m]&&peak[n]>1.3*Math.max(peak[n-1],peak[n+1]);
            if(isolated(m-12,.08)&&isolated(m+7,.07)){harmonics++;roots.add(pc(m))}
        }
        if(a>b*1.55&&a>c*1.35)lower++;
        else if(c>b*3.5&&c>a*2)upper++;
        else same++;
    }
    const threshold=key==="vocal"?1.1:2;
    if(roots.size>=3&&harmonics>=6&&harmonics>dominant*.62&&dominant*2>=lower+same+upper)return -12;
    if(lower>=4&&lower>threshold*(same+upper))return -12;
    if(upper>=5&&upper>2*(same+lower))return 12;
    return 0;
}

// Separation can send part of an instrumental solo to Vocals. A quiet
// fundamental can also alternate with a loud octave in the same phrase.
// Check the transcribed attacks in short windows before moving or dropping
// them. The octave here is evidence only, never a per-note pitch change.
function instrumentGuide(ticks,data,level,shift,octave,spare){
    const guide=new Map();
    const sources=spare?[data,spare]:[data];
    let run=[],until=0;
    function finish(){
        // A stray chord an octave below isn't enough. Require two such
        // notes nearby, or a clear match in the unused vocal stem.
        if(run.length>=3)for(const [k,n] of run.entries()){
            const nearby=run.slice(Math.max(0,k-3),k+4).filter(v=>v.recovered);
            if(nearby.length>=2||nearby.some(v=>v.spare))guide.set(n.index,n);
        }
        run=[];
    }
    for(const [i,row] of ticks.entries()){
        if(row.vocal)until=Math.max(until,row.vocal.end);
        if(i<until||row.section==="silence"){
            if(run.length)finish();
            continue;
        }
        const note=row.ins;
        if(!note)continue;
        if(run.length&&run.at(-1).end<i-1)finish();
        const m=note.pitch+60-shift+octave;
        const length=(ticks[note.end]?.time??data.length/rate)-note.time;
        let direct=0,best=0,stem;
        for(const source of sources){
            // Center the first window near the attack. A short passing
            // tone can already be gone at the next full tracker row.
            for(let dt=-.045;dt<Math.min(.2,length-.05);dt+=.085){
                const frame=measure(source,note.time+dt,Math.min(.115,length-dt),Math.max(32,m-12),Math.min(100,m));
                const tones=frame.tones;
                if(source===data)direct=Math.max(direct,tones[m]||0);
                // The upper octave is already part of pitchPower and can
                // simply be a bright overtone of the accompaniment.
                const power=Math.max(tones[m]||0,tones[m-12]||0);
                if(power>Math.max(best,.0005,level*.12,frame.rms*.3)){
                    best=power;
                    stem=source;
                }
            }
        }
        if(!best){finish();continue}
        run.push({index:i,end:note.end,level:best,spare:stem!==data,recovered:best>2*direct});
    }
    finish();
    return guide;
}

// Match a returning instrumental figure against earlier parts of this
// recording. Only change register if the earlier octave is also present
// in this performance. A real octave lift must survive the comparison.
function returningFigures(ticks,frames,level,shift,octave,context){
    if(!context)return [];
    const {history,start,from}=context;
    const notes=[];
    let singing=0;
    for(const [index,t] of ticks.entries()){
        if(t.vocal)singing=t.vocal.end;
        const note=t.ins;
        if(!note||index<singing||t.section==="silence"||start+note.time<from)continue;
        notes.push({index,note,time:start+note.time,pitch:note.pitch+octave});
    }
    const ranges=[];
    for(let i=0;i+8<=notes.length;i++){
        let length=0,delta=0;
        for(const phrase of history){
            for(let j=0;j+Math.max(8,length+1)<=phrase.length;j++){
                const diff=phrase[j].pitch-notes[i].pitch;
                if(Math.abs(diff)!==12)continue;
                let n=1;
                while(i+n<notes.length&&j+n<phrase.length){
                    const a=notes[i+n],b=phrase[j+n];
                    const gap=a.time-notes[i+n-1].time;
                    if(b.pitch-a.pitch!==diff||gap>1||
                        Math.abs(gap-(b.time-phrase[j+n-1].time))>Math.max(.105,gap*.25))break;
                    n++;
                }
                if(n>length){length=n;delta=diff}
            }
        }
        if(length<8)continue;
        const group=notes.slice(i,i+length);
        const pitches=new Set();
        let hits=0,current=0,previous=0;
        for(const {index,note,pitch} of group){
            const m=60+pitch-shift;
            let a=0,b=0;
            for(let j=index;j<Math.min(frames.length,index+4,note.end);j++){
                a=Math.max(a,frames[j].tones[m]||0);
                b=Math.max(b,frames[j].tones[m+delta]||0);
            }
            if(b>Math.max(.001,level*.14,.7*a)){hits++;pitches.add(pc(pitch))}
            current+=a;
            previous+=b;
        }
        if(pitches.size>=3&&hits>=length*.65&&previous>current*(delta>0?1.6:1)){
            for(const n of group){
                n.pitch+=delta;
                n.note.pitch+=delta;
            }
            ranges.push({from:group[0].time,to:group.at(-1).time,delta});
        }
        i+=length-1;
    }
    history.push(notes.map(({time,pitch})=>({time,pitch})));
    return ranges;
}

// A loud passage can set the floor too high for the quieter music
// in the same analysis window. Follow sustained changes of level only.
// Do not normalize isolated peaks, sections marked silent or the noise
// floor between notes. A lower reference alone never creates a note.
function quietPassages(ticks,frames,level){
    const audible=i=>frames[i]&&ticks[i].section!=="silence"&&frames[i].body>=Math.max(.001,level*.018);
    for(let i=0;i<frames.length;){
        if(!audible(i)||frames[i].body>=level*.36){i++;continue}
        const start=i++;
        while(audible(i)&&frames[i].body<level*.36)i++;
        if(i-start<3||ticks[i-1].time-ticks[start].time<.4)continue;
        for(let k=start;k<i;k++){
            const nearby=frames.slice(Math.max(start,k-3),Math.min(i,k+4));
            frames[k].local=median(nearby.map(f=>f.body));
        }
    }
}

// A long soft entrance may be the only transcribed note in a window.
// Check its actual pitch in short frames (also for high, detuned strings).
// A single peak or a different note from the chord is not sufficient.
function quietNote(data,start,stop,midi,level,ratio=.2){
    if(midi<33||midi>100)return 0;
    const end=Math.min(start+.85,stop);
    let run=0,best=0,confirmed=0;
    for(let t=start;t+.05<=end;t+=.04){
        const {tones,rms}=measure(data,t,.05,midi-1,Math.min(100,midi+1));
        const power=tones[midi];
        if(power>Math.max(.0008,level*.14,rms*ratio,1.25*tones[midi-1],1.25*(tones[midi+1]||0))){
            run++;
            confirmed=Math.max(confirmed,run);
            best=Math.max(best,power);
        }else run=0;
    }
    return confirmed>=2?best:0;
}

// Keep a sustained pitch or a connected line. A few isolated partials
// in quiet strings should not become a series of loud solo attacks.
function quietLine(ticks,key,frames,data,level,shift,octave,guide){
    let group=[];
    function finish(){
        const moving=new Set(group.map(n=>n.pitch)).size>=3;
        for(const n of group)if(moving||n.held)guide.set(n.index,n);
        group=[];
    }
    for(const [i,t] of ticks.entries()){
        const note=t[key];
        if(!note)continue;
        const local=frames[i].local;
        if(!local||guide.has(i)){finish();continue}
        if(group.length&&i>group.at(-1).end)finish();
        const pitch=note.pitch+60-shift+octave;
        const stop=ticks[note.end]?.time??data.length/rate;
        const direct=quietNote(data,note.time,stop,pitch,local);
        // At the top of the transcriber's range a doubled line may be
        // clearer one octave down. Only use that evidence inside a run.
        const power=direct||(pitch>95&&quietNote(data,note.time,stop,pitch-12,local,.42));
        if(!power){finish();continue}
        group.push({index:i,end:note.end,pitch,level:power,held:!!direct&&stop-note.time>=.4,
            soft:clamp(Math.sqrt(local/level)*.7,.15,.45)});
    }
    finish();
}

// A chord or an orchestral swell can dominate the broadband RMS. Look
// for a distinct peak at SheetSage's own pitch over consecutive notes.
// Require a moving line. No interpolated pitches or notes across rests.
function maskedLine(ticks,frames,data,level,shift,octave,guide){
    let group=[],singing=0;
    function finish(){
        if(group.length>=3&&new Set(group.map(n=>n.pitch)).size>=2){
            for(const n of group)if(!guide.has(n.index))guide.set(n.index,n);
        }
        group=[];
    }
    for(const [index,t] of ticks.entries()){
        if(t.vocal)singing=t.vocal.end;
        if(index<singing||t.section==="silence"){finish();continue}
        if(!t.ins)continue;
        if(group.length&&group.at(-1).end<index-4)finish();
        const {pitch,end,time}=t.ins,m=pitch+60+octave-shift;
        let strength=0;
        function listen({tones,rms}){
            const peak=k=>tones[k]>1.24*Math.max(tones[k-1],tones[k+1])?tones[k]:0;
            const direct=peak(m),lower=peak(m-12);
            if(direct>Math.max(.001,level*.08,rms*.1))strength=Math.max(strength,direct);
            // In a doubled part the lower voice can carry the attack.
            // Require both octaves, or a prominent isolated fundamental.
            if(lower>Math.max(.002,level*.13,rms*.18)&&(tones[m]>rms*.045||lower>rms*.33))
                strength=Math.max(strength,lower);
        }
        for(let j=index;j<Math.min(frames.length,index+5,end);j++)listen(frames[j]);
        // A soft onset between tracker rows may peak in neither frame.
        const length=(ticks[end]?.time??data.length/rate)-time;
        for(let dt=0;!strength&&dt<Math.min(.28,length-.065);dt+=.04)
            listen(measure(data,time+dt,Math.min(.08,length-dt),Math.max(32,m-13),Math.min(100,m+1)));
        if(!strength)continue;
        group.push({index,pitch,end,level:strength});
    }
    finish();
}

// Tracker rows are too far apart to distinguish vibrato from a changing
// chord. Track the phase of the fundamental every 16 ms instead. Require
// a clear periodic pitch excursion, not merely fluctuating loudness.
function vibrato(data,midi,start,stop){
    if(stop-start<.7||midi<44||midi>91)return;
    const first=Math.max(0,Math.round((start+.06)*rate));
    const last=Math.min(data.length,Math.round(stop*rate));
    const size=1024,hop=352,w=2*Math.PI*hz(midi)/rate;
    const cos=Math.cos(4*w),sin=Math.sin(4*w),pitch=[];
    const window=Float32Array.from({length:size/4},(_,i)=>1-Math.cos(8*Math.PI*i/size));
    let previous,valid=0;
    for(let j=first;j+size<=last;j+=hop){
        let a=0,b=0,power=0;
        for(let k=0;k<size;k+=4){
            const at=j+k;
            const x=.25*(data[at]+data[at+1]+data[at+2]+data[at+3])*window[k>>2];
            const v=x+2*cos*a-b;
            b=a;a=v;power+=x*x;
        }
        const re=a-b*cos,im=b*sin;
        const phase=re*re+im*im>power*size*.009?Math.atan2(im,re):undefined;
        if(phase!=null&&previous!=null){
            const d=phase-previous-w*hop;
            const delta=Math.atan2(Math.sin(d),Math.cos(d))/(w*hop);
            const ok=Math.abs(delta)<.05;
            if(ok)valid++;
            pitch.push(ok?1200*Math.log2(1+delta):0);
        }else if(j!==first)pitch.push(0);
        previous=phase;
    }
    const n=pitch.length;
    if(n<32||valid<n*.82)return;
    const center=median(pitch);
    let energy=0;
    for(let i=0;i<n;i++){pitch[i]-=center;energy+=pitch[i]**2}
    let best=0,frequency;
    for(let f=3.75;f<=7.5;f+=.125){
        if(n*hop*f<rate*2.5)continue;
        let x=0,y=0;
        for(let i=0;i<n;i++){
            const angle=i*2*Math.PI*f*hop/rate;
            x+=pitch[i]*Math.cos(angle);
            y+=pitch[i]*Math.sin(angle);
        }
        if(x*x+y*y>best){best=x*x+y*y;frequency=f}
    }
    const cents=2*Math.sqrt(best)/n;
    if(cents>=13&&cents<=65&&2*best>.56*n*energy)return {frequency,cents};
}

function followVoice(ticks,key,frames,data,level,shift,precise,stable,spare,context){
    const octave=octaveVote(ticks,key,frames,level,shift);
    const vocal=key==="vocal",pending=[];
    const ranges=returningFigures(ticks,frames,level,shift,octave,context);
    const guide=vocal?new Map():instrumentGuide(ticks,data,level,shift,octave,spare);
    if(!vocal)maskedLine(ticks,frames,data,level,shift,octave,guide);
    if(frames.some(f=>f.local))quietLine(ticks,key,frames,data,level,shift,octave,guide);
    for(const [i,row] of ticks.entries()){
        const note=row[key];
        if(!note)continue;
        delete row[key];
        note.pitch+=octave;
        const midi=note.pitch+60-shift;
        const power=i=>frames[i]?pitchPower(frames[i],midi):0;
        const anchor=guide.get(i);
        let at=i;
        if(stable&&!anchor){
            const quality=j=>(power(j)+.35*Math.max(0,power(j)-power(j-1))+.52*power(j+1)+
                .82*(frames[j].tones[midi+12]||0))/(1+.52*Math.abs(j-i));
            for(const j of [i+1,i-1,i+2,i-2]){
                if(guide.has(j)||guide.has(i+Math.sign(j-i)))continue;
                if(frames[j]&&quality(j)>quality(at)*1.12&&power(j)>level*.35)at=j;
            }
        }
        const frame=frames[at],next=frames[at+1],p=power(at);
        const extended=note.end>i+1;
        const evidence=anchor?.level??Math.max(p,extended?power(at+1):0);
        if(!anchor){
            if(frame.rms<Math.max(.0004,level*.045)&&(!extended||!next||next.rms<level*.045))continue;
            if(evidence<Math.max(.0003,level*(vocal?.08:.21))&&midi>=32&&midi<99)continue;
            // In a polyphonic passage a quiet chord tone is not a new solo.
            if(!vocal&&evidence<.33*frame.rms&&evidence<level*.58)continue;
        }
        const gap=15/ticks[at].bpm;
        const onset=attack(anchor?.spare?spare:data,ticks[at].time,gap);
        const change=onset.change>frame.rms*.28||frame.high>1.16*frames[at-1]?.high;
        const sourceTime=stable?(onset.change>frame.rms*.45?onset.time:ticks[at].time):note.time;
        const slot=eventSlot(ticks,at,sourceTime,precise);
        const rowIndex=slot.row;
        const previous=pending.at(-1);
        const end=clamp(note.end+at-i,rowIndex+1,ticks.length);
        // Two predictions can converge on the same attack. Don't replay the
        // front of the sample on the very next row for a changing overtone.
        const adjacent=previous&&rowIndex-previous.index<=1;
        const newAttack=adjacent?onset.change>frame.rms*.55:!!anchor||change||p>power(at-1)*1.38;
        if(previous&&previous.pitch===note.pitch&&previous.end>=rowIndex&&!newAttack){
            previous.end=Math.max(previous.end,end);
            continue;
        }
        const item={...note,end,index:rowIndex,delay:slot.delay,time:sourceTime,level:evidence,candidates:row.candidates,
            legato:!change&&!anchor,spare:anchor?.spare};
        if(anchor?.soft)item.soft=anchor.soft;
        if(previous&&previous.index===rowIndex){
            if(previous.level>evidence)continue;
            pending.pop();
        }
        pending.push(item);
    }
    // Moving an attack to the audio peak can leave its old end in the
    // middle of a phrase. Work in song rows, including across pattern 63/00.
    pending.sort((a,b)=>a.index-b.index||a.level-b.level);
    for(const [k,n] of pending.entries()){
        const f0=n.pitch+60-shift;
        const next=pending[k+1];
        const limit=next?.index??ticks.length;
        n.predictedEnd=n.end;
        n.end=Math.min(n.end,limit);
        if(n.end<=n.index)continue;
        // Extending the tail must not turn a separate attack into portamento.
        const connected=n.end===limit;
        // Follow audible tails only. A held note can continue into the next
        // section, but never over a rest, an incoming note or a silent stem.
        const maxEnd=Math.min(limit,n.end+Math.ceil(ticks[n.index].bpm/30));
        while(n.end<maxEnd&&ticks[n.end].section!=="silence"){
            const frame=frames[n.end],power=pitchPower(frame,f0);
            if(frame.body<Math.max(.0005,level*.09))break;
            const ringing=power>Math.max(frame.rms*.25,level*.12,n.level*.1);
            // During a glide the dominant pitch may already have left the
            // previous semitone. Keep the join only when the next tone is
            // present and there is no intervening break in the audio.
            const joining=next&&n.end+1===limit&&Math.abs(n.pitch-next.pitch)<=3&&
                pitchPower(frame,next.pitch+60-shift)>Math.max(frame.rms*.34,level*.18);
            if(!ringing&&!joining)break;
            n.end++;
        }
        for(let j=n.index;j<n.end;j++){
            // Ignore spill from a neighbouring attack at the edge of a rest.
            const body=n.spare?Math.max(frames[j].body,peak(spare,ticks[j].time,ticks[j].time+.09)):frames[j].body;
            if(j>n.index&&(body<Math.max(.0004,(frames[j].local||level)*.075)||ticks[j].section==="silence")){n.end=j;break}
        }
        if(connected&&next&&n.end===limit&&Math.abs(n.pitch-next.pitch)<=3&&
            !next.delay&&next.pitch!==n.pitch&&frames[limit-1].rms>level*.25&&next.legato)next.slide=true;
        // A fading vowel or held synth should fall with the recording.
        // Use the sustained body rather than the initial attack as reference.
        if(n.end-n.index>=4&&n.end<limit){
            const body=frames.slice(n.index,n.end).map(f=>f.rms);
            const ref=median(body.slice(0,Math.ceil(body.length/2)));
            let j=body.length;
            while(j>1&&body[j-1]<ref*.8)j--;
            if(body.at(-1)<ref*.55)n.fade=Math.min(6,body.length-j);
        }
        n.vibrato=vibrato(n.spare?spare:data,f0,n.time,ticks[n.end]?.time??data.length/rate);
        ticks[n.index][key]=n;
    }
    return {octave,ranges};
}

function accompaniment(ticks,frames,level,shift,dynamic,faithful){
    // Follow contiguous evidence for a chord. An individual frame can be
    // masked by the lead, but a new chord, silence or an answer ends it.
    let until=0,lead;
    const backing=ticks.map((row,i)=>{
        if(row.lead)lead=row.lead;
        if(row.reply)until=row.reply.end;
        const frame=frames[i],c=row.chord;
        if(!c||row.section==="silence"||i<until||row.answerSpace||frame.body<Math.max(.0005,(frame.local||level)*.12))return null;
        const melody=lead&&i<lead.end?pc(lead.pitch):null;
        const supported=c.tones.filter(k=>{
            if(k===melody)return false;
            const base=48+pc(k-shift);
            if(frame.local){
                const {tones}=frame;
                return [base,base+12,base+24].some(m=>tones[m]>
                    Math.max(.001,frame.local*.22,frame.rms*.28,1.15*tones[m-1],1.15*tones[m+1]));
            }
            return Math.max(frame.tones[base],frame.tones[base+12],frame.tones[base+24])>Math.max(.002,level*.24,frame.rms*.24);
        });
        // Quiet, repeating arpeggios can be hidden by a louder sustained
        // lead. Look below the solo and discard its nearby harmonics.
        const quiet=[];
        if(dynamic&&melody!=null&&!frame.local){
            const m=60+lead.pitch-shift;
            for(const k of c.tones){
                const base=48+pc(k-shift);
                if(k!==melody&&[base,base+12,base+24].some(n=>
                    ![0,12,19,24].some(d=>Math.abs(n-m-d)<=1)&&
                    frame.tones[n]>Math.max(.0015,level*.09,frame.rms*.105)))quiet.push(k);
            }
        }
        return {symbol:c.symbol,count:supported.length,supported,quiet,exposed:!frame.local&&melody==null&&frame.rms>=level*.4};
    });
    if(dynamic)for(let i=1;i<backing.length;i++){
        const a=backing[i-1],b=backing[i];
        if(!a||!b||a.symbol!==b.symbol||!a.quiet.length||!b.quiet.length)continue;
        if(new Set([...a.quiet,...b.quiet]).size>=2||a.quiet.some(k=>b.quiet.includes(k))&&
            ticks[i-1].step%4===0){
            a.count=Math.max(a.count,1);
            b.count=Math.max(b.count,1);
        }
    }
    const heard=b=>b&&(b.count||b.exposed);
    for(let i=0;i<ticks.length;){
        const first=backing[i];
        if(!heard(first)){i++;continue}
        let end=i+1;
        while(end<ticks.length&&backing[end]?.symbol===first.symbol){
            if(!heard(backing[end])&&!(heard(backing[end+1])&&backing[end+1].symbol===first.symbol))break;
            end++;
        }
        // Do not start a one-row backing stab under a sounding melody.
        if(end-i===1&&!first.exposed){i=end;continue}
        if(faithful){
            // A chord label describes harmony, not a request to strum
            // every beat. Rearticulate only after a clear rise in the
            // backing. Preserve gaps, real chord changes and replies.
            for(let j=i;j<end;){
                let stop=j+1;
                while(stop<end){
                    if(stop-j>=2&&!ticks[stop].lead&&frames[stop].body>2*frames[stop-1].body&&
                        frames[stop].body>level*.5&&backing[stop].supported.length)break;
                    stop++;
                }
                const c=ticks[j].chord,span=backing.slice(j,stop);
                const triad=c.fifth===7&&[3,4].includes(c.third)&&
                    span.filter(b=>b.supported.length>=2).length>=span.length*.5;
                // If only one voice is audible, let that note sound on
                // its own instead of inventing the other two pitches.
                const votes=new Map();
                for(const b of span)for(const k of b.supported.length?b.supported:b.quiet)
                    votes.set(k,(votes.get(k)||0)+1);
                const tone=[...votes].sort((a,b)=>b[1]-a[1])[0]?.[0]??c.root;
                ticks[j].backing={triad,tone,index:j,end:stop,attack:j!==i,gain:span.some(b=>b.exposed)?1:.72};
                if(frames[j].local){
                    const base=48+pc(tone-shift);
                    const pitches=[base,base+12,base+24].map(m=>{
                        const energy=span.reduce((v,_,k)=>v+frames[j+k].tones[m],0);
                        return {m,energy};
                    });
                    const strongest=pitches.sort((a,b)=>b.energy-a.energy)[0].m;
                    ticks[j].backing.tone=strongest+shift-60;
                    ticks[j].backing.soft=Math.sqrt(frames[j].local/level);
                }
                // In a doubled orchestral line the melody can hide the
                // chord's third. Check for the two lower voices directly
                // before offering an open fifth to the ensemble sampler.
                if(c.fifth===7&&stop-j>=3){
                    const root=48+pc(c.root-shift);
                    const present=m=>{
                        let count=0;
                        for(let k=j;k<stop;k++){
                            const {tones,rms}=frames[k];
                            if(tones[m]>Math.max(.002,rms*.12,tones[m-1],tones[m+1]))count++;
                        }
                        return count>=Math.max(2,(stop-j)*.3);
                    };
                    if(present(root)&&(present(root+7)||present(root+19))){
                        // Keep a strong lower section audible under the
                        // solo. Use the quieter of the two voices so a
                        // single loud melody harmonic cannot drive both.
                        const support=span.map((_,k)=>{
                            const {tones,rms}=frames[j+k];
                            return Math.min(tones[root],Math.max(tones[root+7],tones[root+19]))/(rms||1);
                        });
                        ticks[j].backing.lower=root+shift-60;
                        ticks[j].backing.strength=clamp(3*median(support),0,1);
                    }
                }
                ticks[j].arp=c;
                j=stop;
            }
            i=end;
            continue;
        }
        for(let j=i;j<end;){
            const row=ticks[j],c=row.chord;
            // Keep longer passages on the pulse after an off-beat entry.
            const span=4-row.step%4;
            let stop=Math.min(end,j+(end-j>4&&span>1?span:4));
            if(stop===end-1&&stop-j>2)stop--;
            const support=backing.slice(j,stop);
            const triad=c.fifth===7&&[3,4].includes(c.third)&&
                support.filter(b=>b.count>=2).length>=Math.ceil(support.length/2);
            row.backing={triad,end:stop};
            row.arp=c;
            j=stop;
        }
        i=end;
    }
}

// Refine SheetSage2's own voices before assigning channels. Only source
// observations are kept here, so changing key or timing is repeatable.
export function refineNotes(ticks,observations,shift,precise,stable,rowAt,context,faithful){
    const {stems,levels,hits}=observations;
    for(const h of hits){
        const {row,delay}=eventSlot(ticks,rowAt(h.time),h.time,precise);
        if(ticks[row]&&ticks[row].section!=="silence")placeHit(ticks[row],h,delay);
    }
    const frames=data=>ticks.map(t=>measure(data,t.time,Math.min(.12,15/t.bpm),32,100));
    const other=frames(observations.melody);
    if(faithful)quietPassages(ticks,other,levels.other.rms);
    const spare=levels.vocals.rms>levels.other.rms*.06?stems.vocals:null;
    const voice=spare&&ticks.some(t=>t.vocal);
    const {octave:insOctave,ranges}=followVoice(ticks,"ins",other,observations.melody,levels.other.rms,shift,precise,stable,spare,context);
    const singing=voice?frames(stems.vocals):other;
    if(faithful&&voice)quietPassages(ticks,singing,levels.vocals.rms);
    const {octave:vocalOctave}=followVoice(ticks,"vocal",singing,voice?stems.vocals:observations.melody,
        voice?levels.vocals.rms:levels.other.rms,shift,precise,stable);
    let vocalUntil=0;
    for(const [i,row] of ticks.entries()){
        if(row.vocal){row.lead=row.vocal;vocalUntil=row.vocal.end}
        if(row.ins){
            if(i>=vocalUntil)row.lead=row.ins;
            else if(row.vocal?.pitch!==row.ins.pitch)row.reply=row.ins;
        }
    }
    followBass(ticks,observations,shift,precise,faithful);
    accompaniment(ticks,other,levels.other.rms,shift,false,faithful);
    const {dynamic,extra}=splitVoices(ticks,other,levels.other.rms,shift,insOctave,voice?singing:null);
    accompaniment(dynamic,other,levels.other.rms,shift,true,faithful);
    gains(ticks);
    gains(dynamic);
    const voiced=dynamic.filter(t=>t.lead);
    const high=median(voiced.map(t=>(t.lead.vocal?singing:other)[t.lead.index].high));
    const length=median(voiced.map(t=>(t.lead.end-t.lead.index)*15/t.bpm));
    return {dynamic,extra,timbre:{high,length,insOctave,vocalOctave,ranges}};
}

function gains(ticks){
    for(const key of ["lead","low","reply"]){
        const notes=ticks.flatMap(t=>t[key]?[t[key]]:[]);
        const center=median(notes.filter(n=>!n.soft).map(n=>n.level))||1;
        let last;
        for(const n of notes){
            const gain=clamp(Math.sqrt(n.level/center),.56,1.15);
            // The dominant harmonic can change faster than perceived volume.
            // Limit sudden gain jumps only inside an uninterrupted phrase.
            n.gain=n.soft??(!last?.soft&&last?.end>=n.index?clamp(gain,last.gain*.78,last.gain*1.28):gain);
            last=n;
        }
    }
}
