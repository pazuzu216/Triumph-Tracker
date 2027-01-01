import Tracker from "../tracker.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS,KEYBOARDTABLE,NOTEPERIOD} from "../enum.js";
import {resampleAudio,sampleLoop,offset9xx} from "../audio/sampleEdits.js";
import {ptAttackLength} from "../audio/ptOffset.js";
import {pitch} from "../audio/foundation.js";
import {planSong} from "../audio/songWav.js";
import Instrument from "../models/instrument.js";
import {captureSample} from "./classicLibrary.js";
import {change} from "./classicBlocks.js";
import {ask} from "./requester.js";

const seq=(n,start=0)=>Array.from({length:n},(_,i)=>i+start);
const notes=Object.values(NOTEPERIOD);
const rate=(period,fine)=>Audio.getSampleRateForPeriod(Audio.getFineTuneForPeriod(period,fine));
const quiet=()=>sampleLoop(0,0);
const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
const rowTime=(bpm,speed)=>speed*(SETTINGS.vblank ? .02 : 2.5/bpm);
function available(song){
    const used=new Set();
    for(const pattern of song.patterns)if(pattern)for(const row of pattern)for(const n of row)used.add(n.instrument);
    return seq(31,1).filter(id=>{
        const inst=Tracker.getInstrument(id);
        return !used.has(id)&&!inst?.sample.length&&!inst?.name;
    });
}
function install(ui,sounds,label,rows,channel){
    ui.check();
    const changes=Object.entries(sounds).map(([id,s])=>{
        const inst=Instrument();
        inst.name=s.name.slice(0,22);
        Object.assign(inst.sample,{data:s.data,length:s.data.length,volume:s.volume,loop:{...s.loop},originalSampleRate:s.originalSampleRate});
        inst.setFineTune(s.finetune);
        return [+id,Tracker.getInstrument(+id),inst];
    });
    const before=rows&&ui.pattern.map(r=>r[channel].duplicate());
    const instrument=changes[0]?.[0];
    change(false,true,on=>{
        for(const [id,old,next] of changes){
            Tracker.setInstrument(id,on?next:old);
            EventBus.trigger(EVENT.instrumentChange,id);
            EventBus.trigger(EVENT.instrumentNameChange,id);
        }
        if(instrument)Tracker.setCurrentInstrumentIndex(on?instrument:ui.slot);
        if(rows){
            ui.pattern.forEach((line,i)=>line[channel].populate(on?rows[i][channel]:before[i]));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        }
    },label,{instrument,row:ui.row,track:channel,retained:[changes,before,rows]});
    ui.exit(label+(instrument?" / SMP "+hex(instrument):"")+" / Undo");
}
function resized(source,ratio){
    const next=resampleAudio(source,ratio);
    const data=next.data.map(x=>Math.max(-128,Math.min(127,Math.round(128*x)))/128);
    return {...source,data,length:data.length,loop:next.loop,originalSampleRate:next.originalSampleRate};
}
// A MOD loop must contain whole words. Search the actual PAL periods together
// with those lengths, keeping the original PCM whenever finetune is enough.
function tune(sample,period,measured,target,useLoop){
    const initialRate=rate(period,sample.finetune);
    const loop=sample.loop;
    const repeatable=useLoop&&!loop.start&&loop.length===sample.length&&sample.length<=512;
    // Frequencies above half the actual playback rate would fold down.
    const candidates=seq(16,-8).filter(fine=>2*target<rate(period,fine)).map(fine=>{
        const frequency=measured*rate(period,fine)/initialRate;
        return {fine,frequency,cents:1200*Math.log2(frequency/target)};
    });
    if(!candidates.length)throw Error("Target too high / choose a higher playback note");
    const best=candidates.reduce((x,y)=>Math.abs(x.cents)<Math.abs(y.cents)?x:y);
    if(Math.abs(best.cents)<=7)return {...best,sound:{...sample,finetune:best.fine}};
    let choice;
    for(let copies=1;copies<=(repeatable?16:1);copies++){
        const length=sample.length*copies;
        for(const {fine,frequency} of candidates){
            const ideal=length*frequency/target;
            const even=Math.floor(ideal/2)*2;
            for(const size of [even,even+2]){
                if(size<4||size>131070||copies>1&&size>65534)continue;
                const align=n=>2*Math.round(n*size/length/2);
                const span=loop.enabled?align(loop.start+loop.length*copies)-align(loop.start):0;
                if(loop.enabled&&span<4)continue;
                const result=frequency*(useLoop?loop.length*copies/span:length/size);
                const cents=1200*Math.log2(result/target);
                if(!choice||Math.abs(cents)<Math.abs(choice.cents))
                    choice={copies,size,fine,frequency:result,cents};
            }
        }
        if(choice&&Math.abs(choice.cents)<.5)break;
    }
    if(!choice)throw Error("Target outside MOD limits");
    const {copies,size,fine}=choice;
    const source=copies===1?sample:{...sample,length:sample.length*copies,
        data:Array.from({length:sample.length*copies},(_,i)=>sample.data[i%sample.length]),
        loop:sampleLoop(0,sample.length*copies)};
    const sound=resized(source,size/source.length);
    sound.finetune=fine;
    return {...choice,sound};
}
export function sampleWorkshop(ui,name){
    const {root,slot,button,field,add,run,playSample,halt,song,message}=ui;
    const sample=captureSample(),detail={};
    sample.length=sample.data.length;
    root.dispatchEvent(new CustomEvent("loopfinder",{detail}));
    const [a,b]=detail.range.map(v=>v&~1);
    if(b-a<4)throw Error("Select a longer sample");
    const part={...sample,data:sample.data.slice(a,b),length:b-a,loop:quiet()};
    if(sample.loop.enabled&&sample.loop.start>=a&&sample.loop.start+sample.loop.length<=b)
        part.loop={...sample.loop,start:sample.loop.start-a};
    const info=add("div");info.className="workshop-info";
    const controls=[];
    function choose(...args){const f=field(...args);controls.push(f);return f;}
    const note=choose("Note",notes.map(n=>n.name),"C-2");
    const period=()=>notes[note.selectedIndex].period;
    const hz=()=>rate(period(),sample.finetune);
    if(name==="Breakbeat")return breaks(ui,sample,a,b,info,note,period,hz);
    const fit=name==="Fit Rows";
    let calculate,reference,warning="";
    function play(s,loop=false){
        // Repeat one-shots for comparison, but never mask a saved loop.
        playSample(loop&&!s.loop.enabled?{...s,loop:sampleLoop(0,s.length)}:s,rate(period(),s.finetune));
    }
    if(fit){
        const bpm=choose("BPM",SETTINGS.vblank?[125]:seq(224,32),SETTINGS.vblank?125:Tracker.getBPM());
        const speed=choose("Speed",seq(SETTINGS.vblank?255:31,1),Tracker.getAmigaSpeed()||6);
        const rows=choose("Rows",seq(64,1),16);
        for(const n of [4,8,16,32,64])button(n+" rows",()=>{rows.value=n;update();});
        calculate=()=>{
            const seconds=+rows.value*rowTime(+bpm.value,+speed.value);
            const next=resized(part,seconds*hz()/part.length);
            info.textContent=part.length+" > "+next.length+" bytes / "+(next.length/hz()).toFixed(4)+" s / "+
                (12*Math.log2(part.length/next.length)).toFixed(2)+" st"+
                (next.loop.enabled&&next.loop.length<next.length?" / Repeat "+(next.loop.length/hz()).toFixed(4)+" s":"");
            return next;
        };
    }else{
        const target=choose("Target",["Nearest",...seq(96).map(i=>notes[i%12].name.slice(0,-1)+Math.floor(i/12))],"Nearest");
        const loop=sample.loop;
        const useLoop=loop.enabled&&((!a&&b===sample.length)||(a===loop.start&&b===loop.start+loop.length));
        let wave=useLoop?sample.data.slice(loop.start,loop.start+loop.length):part.data;
        if(useLoop&&wave.length<6000){
            const cycle=wave;
            wave=Array.from({length:6000},(_,i)=>cycle[i%cycle.length]);
        }
        calculate=()=>{
            const measured=pitch(wave,hz());
            if(!measured)throw Error("Unstable pitch / select a sustained note");
            const midi=69+12*Math.log2(measured/440),nearest=Math.round(midi);
            const goal=target.selectedIndex?target.selectedIndex+11:nearest;
            reference=440*2**((goal-69)/12);
            const result=tune(sample,period(),measured,reference,useLoop);
            const nearestName=notes[nearest%12].name.slice(0,-1)+(Math.floor(nearest/12)-1);
            warning=Math.abs(result.cents)>10?"Over 10 cents off target. ":"";
            info.textContent=measured.toFixed(2)+" Hz / "+nearestName+" / Target "+reference.toFixed(2)+
                " Hz / Result "+result.frequency.toFixed(2)+" Hz / "+result.cents.toFixed(1)+" cents / "+
                (result.size?"Resample "+result.size+" B / ":"")+"Fine "+result.fine;
            return result.sound;
        };
        button("Reference",()=>{
            calculate();const size=256;
            playSample({data:seq(size).map(i=>.35*Math.sin(i*2*Math.PI/size)),volume:48,loop:sampleLoop(0,size)},reference*size);
        });
    }
    const dest=choose("Dest",["New sample","Replace"],"New sample");
    function update(){
        halt();
        try{
            const s=calculate();
            message(warning+"SMP "+hex(slot)+(s.length>65534?" / Extended MOD":"")+" / "+(dest.selectedIndex?"Replace in whole song":"Free slots "+available(song).length));
        }catch(e){info.textContent=e.message;message("Check range and settings");}
    }
    controls.forEach(f=>f.onchange=update);
    button("Original",()=>play(fit?part:sample,fit));
    button(fit?"Preview":"Tuned",()=>play(calculate(),fit));
    button("Stop",halt);
    button("Use",async()=>{
        const next=calculate(),id=dest.selectedIndex?slot:available(song)[0];
        if(!id)throw Error("No free slots / choose Replace");
        if((warning||id===slot||next.length>65534)&&!await ask(name,"Use",warning+(id===slot?"Replace SMP "+hex(slot)+" throughout song? Existing 9xx stay unchanged. ":"")+(next.length>65534?"Use extended MOD size?":"")))return;
        install(ui,{[id]:next},name);
    });
    update();
}

function breaks(ui,sample,a,b,info,note,period,hz){
    const {button,add,field,playSample,dialog,cleanup,slot,song,row,ch,pattern,preview,message,halt,run}=ui;
    const wave=add("canvas");wave.width=960;wave.height=72;wave.className="wide-list break-wave";
    const sens=field("Sensitivity",seq(10,1),5);
    const mode=field("Mode",["9xx","Separate"],"9xx");
    const channel=field("Channel",[1,2,3,4],ch+1);
    const hit=field("Slice",[],0);
    const keys=field("Keys",["01-24","25-48","49-64"],"01-24");
    let marks=[],index=0;
    const separate=()=>mode.selectedIndex===1;
    const limit=ptAttackLength(sample.length,sample.loop);
    const outside=start=>start>=limit||offset9xx(start,sample.length).byte>=limit;
    const loopWarning="9xx beyond loop end / use Separate";
    function offset(start){
        if(outside(start))throw Error(loopWarning);
        if(start>65280)throw Error("Beyond 9FF / use Separate");
        return offset9xx(start,sample.length);
    }
    function lostAttack(start){
        const snapped=offset9xx(start,sample.length).byte;
        if(snapped<=start)return false;
        const end=Math.min(b,start+Math.ceil(hz()*.015));
        let total=0,skipped=0;
        for(let i=start;i<end;i++){
            const energy=sample.data[i]**2;
            total+=energy;
            if(i<snapped)skipped+=energy;
        }
        return skipped>total*.15;
    }
    function requireHits(){
        if(!marks.length||!partHasAudio)throw Error("No hits / select audible material");
    }
    const partHasAudio=sample.data.slice(a,b).some(x=>x!==0);
    function draw(){
        const g=wave.getContext("2d"),scale=(b-a)/wave.width;
        g.clearRect(0,0,960,72);
        g.fillStyle="#ffe385";
        for(let x=0;x<960;x++){
            let level=0;
            for(let j=a+Math.floor(x*scale);j<a+(x+1)*scale&&j<b;j++)level=Math.max(level,Math.abs(sample.data[j]));
            g.fillRect(x,36-level*35,1,1+level*70);
        }
        marks.forEach((v,i)=>{g.fillStyle=i===index?"white":"#f65";g.fillRect((v-a)/scale,0,2,72);});
        hit.replaceChildren(...marks.map((v,i)=>new Option((i+1)+" / "+v,i)));
        hit.selectedIndex=index;
        if(!marks.length){
            info.textContent="No hits detected";
            message(partHasAudio?"Adjust sensitivity or add markers":"Silent selection");
            return;
        }
        const start=marks[index],off=offset9xx(start,sample.length);
        info.textContent=marks.length+" slices / "+start+" / "+(separate()?"Exact":off.code+" / "+(off.byte-start)+" bytes")+
            " / Free "+available(song).length;
        if(!separate()&&marks.some(outside))message(loopWarning);
        else message(!separate()&&marks.some(lostAttack)?"9xx cuts an attack / use Separate":"Z S X D ... / drag markers / click wave to add");
    }
    function detect(){
        // Compare short-time energy and high-frequency changes to a decaying envelope.
        const step=Math.max(2,Math.round(hz()*.0025)*2);
        let envelope=0;
        halt();marks=[];index=0;
        const gap=hz()*.045;
        for(let i=a;i<b&&marks.length<64;i+=step){
            let sum=0;
            for(let j=i;j<Math.min(i+step,b);j++){
                const x=sample.data[j],diff=x-(j>a?sample.data[j-1]:0);
                sum+=x*x+diff*diff;
            }
            const energy=Math.sqrt(sum/Math.min(step,b-i));
            if(energy>.01+envelope*(3.1-.19*sens.value)){
                let start=i;
                const limit=Math.min(i+step,b);
                while(start<limit&&Math.abs(sample.data[start])<.01)start++;
                if(start<limit&&(!marks.length||start-marks.at(-1)>=gap))marks.push(start&~1);
            }
            envelope=Math.max(energy,envelope*.87);
        }
        draw();
    }
    const x=e=>Math.max(a,Math.min(b-2,(a+(b-a)*(e.clientX-wave.getBoundingClientRect().left)/wave.clientWidth)&~1));
    function insert(v){
        if(!partHasAudio||marks.includes(v)||marks.length>=64||v<a||v>=b)return;
        marks.push(v);marks.sort((x,y)=>x-y);index=marks.indexOf(v);draw();
    }
    wave.onpointerdown=e=>{
        wave.setPointerCapture(e.pointerId);
        const v=x(e),i=marks.findIndex(n=>Math.abs(n-v)<(b-a)*7/wave.clientWidth);
        if(i<0)insert(v);else {index=i;draw();}
    };
    function move(v){
        if(!marks.length)return;
        marks[index]=Math.max((marks[index-1]??(a-2))+2,Math.min(v,(marks[index+1]??b)-2));draw();
    }
    wave.onpointermove=e=>{if(wave.hasPointerCapture(e.pointerId))move(x(e));};
    function slice(i){
        const start=marks[i],end=marks[i+1]??b;
        return {...sample,name:(i+1)+" "+sample.name,data:sample.data.slice(start,end),length:end-start,loop:quiet()};
    }
    function play(i){
        if(i<0||i>=marks.length)return;
        index=i;draw();
        if(separate())playSample(slice(i),hz());
        else{
            // Silence an earlier loop even when the new marker cannot play.
            halt();
            playSample(sample,hz(),offset(marks[i]).byte);
        }
    }
    hit.onchange=run(()=>play(hit.selectedIndex));
    mode.onchange=note.onchange=()=>{halt();draw();};
    dialog.workshopKey=e=>{
        if(e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
        const i=KEYBOARDTABLE.main[e.code]-1;
        if(i>=0&&i<24){e.preventDefault();run(()=>play(i+keys.selectedIndex*24))();}
    };
    cleanup(()=>delete dialog.workshopKey);
    button("Detect",detect);
    button("Add",()=>insert(marks.length?((marks[index]+(marks[index+1]??b))/2)&~1:a));
    button("Del",()=>{if(marks.length>1){marks.splice(index,1);index=Math.max(0,index-1);draw();}});
    button("-2",()=>move(marks[index]-2));
    button("+2",()=>move(marks[index]+2));
    button("Play",()=>play(index));
    button("Stop",halt);
    function bank(){
        requireHits();
        const ids=available(song);
        if(ids.length<marks.length)throw Error("Need "+marks.length+" free slots");
        return Object.fromEntries(marks.map((_,i)=>[ids[i],slice(i)]));
    }
    button("Split SMP",async()=>{
        const samples=bank();
        if(await ask("Breakbeat","Split","Install "+marks.length+" individual samples?"))install(ui,samples,"Split hits");
    });
    function build(){
        requireHits();
        const rows=pattern.map(line=>line.map(n=>n.duplicate())),samples=separate()?bank():{};
        const ids=Object.keys(samples);
        // Read the actual Fxx timing, including the old first CIA tick.
        const {bpm,speed}=Tracker.getInitialTempo();
        const timeline=planSong(song,bpm,speed).rows;
        const first=timeline.findIndex(s=>s.position===ui.pos&&s.row===row);
        if(first<0)throw Error("Start row unreachable");
        const grid=[];
        let end=0;
        for(let j=first;j<timeline.length;j++){
            const s=timeline[j];
            if(s.position!==ui.pos||s.row!==row+j-first)break;
            const time=s.time-timeline[first].time;
            const tick=s.duration/s.speed;
            end=time+s.duration*(s.delay+1)+s.adjustment;
            for(let delay=0;delay<(separate()?Math.min(16,s.speed):1);delay++)
                grid.push({y:s.row,delay,time:time+(delay?tick*delay+s.adjustment:0)});
        }
        const track=channel.value-1,offsets=new Set();
        let last=row,max=0;
        for(const [i,start] of marks.entries()){
            const t=(start-a)/hz();
            if(t>=end)throw Error("Beyond pattern / choose shorter range");
            const {y,delay,time}=grid.reduce((best,item)=>Math.abs(item.time-t)<Math.abs(best.time-t)?item:best);
            const n=rows[y][track];
            if(n.instrument||n.period||n.effect||n.param)throw Error("Collision at row "+y+" / choose empty track or edit markers");
            const step=separate()?0:offset(start).step;
            if(!separate()&&offsets.has(step))throw Error("Unreachable or shared offset / use Separate");
            offsets.add(step);
            Object.assign(n,{period:period(),instrument:separate()?+ids[i]:slot,
                effect:separate()?(delay?14:0):(step?9:0),param:separate()?(delay?208+delay:0):step});
            last=y;
            max=Math.max(max,Math.abs(time-t));
        }
        const advice=marks.some(lostAttack)?" / 9xx cuts an attack, try Separate":" / Separate for EDx";
        const text=marks.length+" hits / max timing error "+Math.round(max*1000)+" ms"+(separate()?"":advice);
        info.textContent=text;
        return {samples,rows,first:row,last:Math.min(63,last+3),track,text};
    }
    button("Rhythm",()=>preview(build()));
    button("Write",async()=>{
        const plan=build();
        const shared=Array.from(song.patternTable).slice(0,song.length).filter(id=>id===Tracker.getCurrentPattern()).length;
        if(await ask("Breakbeat","Write",plan.text+" / affects "+shared+" position(s). Write?"))
            install(ui,plan.samples,"Breakbeat",plan.rows,plan.track);
    });
    detect();
}
