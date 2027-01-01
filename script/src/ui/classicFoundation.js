import Tracker from "../tracker.js";
import Audio from "../audio.js";
import {NOTEPERIOD,OCTAVENOTES,fourthOctave,SETTINGS} from "../enum.js";
import Input from "./input.js";
import {ask,requesterOpen} from "./requester.js";
import {sampleTarget,loadSlot} from "./classicLibrary.js";
import {previewSource} from "../audio/sampleBuffer.js";
import {prompt,prepare,pitchHz,pitches} from "../audio/foundation.js";
import {installed,install,removeModel} from "../audio/foundationStore.js";

function randomSeed(){return crypto.getRandomValues(new Uint32Array(1))[0];}
const rate=(period,fine)=>Audio.getSampleRateForPeriod(Audio.getFineTuneForPeriod(period,fine));

export function generatorPage({body,button,field,message,exit,run}){
    let target,worker,controller,source,chosen,sample,closed=false;
    const controls=[];
    function input(name,value,min,max){
        const label=document.createElement("label"),el=document.createElement("input");
        el.className="compose-input";
        el.setAttribute("aria-label",name);
        el.value=value;
        if(min!=null)Object.assign(el,{type:"number",min,max});
        label.append(name,el);body.append(label);
        return el;
    }
    function stop(){
        if(source){source.stop();source=null;}
    }
    function play(period=428){
        stop();
        if(!sample)return;
        Audio.checkState();
        source=previewSource(Audio.context,sample,rate(period,sample.finetune));
        source.start();
    }
    function key({detail:e}){
        if(requesterOpen()||e.target.matches?.("input,select,textarea")||e.ctrlKey||e.metaKey||e.altKey)return;
        const i=Input.getNoteIndexForKeyEvent(e);
        if(i<=0)return;
        const n=OCTAVENOTES[(i-1)%12+1].name+Math.floor((i-1)/12);
        const note=NOTEPERIOD[n]||(SETTINGS.fourthOctave&&fourthOctave[n]);
        if(!note)return;
        e.preventDefault();e.stopImmediatePropagation();
        if(!e.repeat){held=e.code;play(note.period);}
    }
    let held;
    function release(e){if(held===e.code&&source?.loop)stop();}
    const text=input("Sound","Synth Bass, Warm, Punchy");
    text.parentElement.style.gridColumn="1/-1";text.style.width="76%";text.maxLength=200;
    const note=field("Note",pitches,"C2"),fx=field("FX",["Dry","Wet"],"Dry");
    const seed=input("Seed",randomSeed(),0,4294967295);
    const random=button("Random",()=>{seed.value=randomSeed();});
    const count=field("Count",[1,2,3,4],4);
    const generate=button("Generate",start);
    const cancel=button("Cancel",()=>{stop();finish();message("Cancelled");});
    const model=button("Download model",()=>setup());
    const folder=document.createElement("input");
    folder.type="file";folder.webkitdirectory=true;
    folder.onchange=run(()=>setup(Array.from(folder.files)));
    const local=button("Local package",()=>{folder.value="";folder.click();});
    const remove=button("Delete model",async()=>{
        if(await ask("Foundation","Delete","Remove local Foundation files?")&&!closed){
            await removeModel();ready();
        }
    });
    const variants=Array.from({length:4},(_,i)=>button((i+1)+"  ---",()=>choose(i)));
    const wave=document.createElement("canvas");
    wave.width=560;wave.height=82;body.append(wave);
    const info=document.createElement("output");
    info.style.gridColumn="1/-1";body.append(info);
    const root=field("At C-2",pitches,"C2"),tune=field("Tune",["Auto","Manual"],"Auto");
    const cents=input("Cents",0,-2400,2400),loop=field("Loop",["Off","Auto"],"Off");
    const vol=input("Volume",64,0,64),fine=input("Fine",0,-8,7);
    const name=input("Name","Synth Bass");name.maxLength=22;
    const dest=button("Target",retarget);
    button("Play",()=>play());
    button("Stop",stop);
    const use=button("Use sample",async()=>{
        if(!sample||!target.valid()||Tracker.inFTMode())return "Choose target again";
        const selected=target;
        if(await loadSlot(sample,{valid:()=>!closed&&selected===target&&selected.valid()}))exit();
    });
    button("Exit",exit);
    controls.push(text,note,fx,seed,random,count,generate,model,remove,local);
    note.onchange=()=>{root.value=note.value;};
    for(const el of [root,tune,cents,loop,vol,fine,name])el.onchange=run(refresh);
    function retarget(){
        target=sampleTarget();
        dest.textContent="Target "+target.slot.toString(16).toUpperCase().padStart(2,"0")+" "+target.name;
    }
    function ready(){
        model.textContent=installed()?"Check model":"Download model";
        message(!navigator.gpu?"WebGPU required":installed()?"Foundation installed":"Download model or select Local package");
    }
    function busy(on){
        for(const el of controls)el.disabled=on;
        cancel.disabled=!on;
    }
    function finish(){
        worker?.terminate();worker=null;
        controller?.abort();controller=null;
        busy(false);
    }
    async function setup(files){
        if(!navigator.gpu)return "WebGPU required";
        if(!navigator.storage?.getDirectory)return "Browser file storage required";
        const job=controller=new AbortController();
        busy(true);message("Checking Foundation package");
        try{
            await install(s=>{if(job===controller)message(s);},(all,left,network)=>
                !left||ask("Foundation",files?"Install":left<all?"Resume":"Download",
                    (files?"Local package":"Hugging Face / "+Math.ceil(network/1e6)+" MB download")+" / "+Math.ceil(all/1e6)+" MB installed"),
                job.signal,files);
            if(controller===job)ready();
        }catch(e){
            if(e.name==="QuotaExceededError")return "Storage full / free space and resume";
            throw e;
        }finally{if(controller===job)finish();}
    }
    const items=[];
    function choose(i){
        chosen=items[i];
        variants.forEach((b,j)=>b.ariaPressed=String(i===j));
        refresh();
    }
    function refresh(){
        stop();use.disabled=true;sample=null;
        const ctx=wave.getContext("2d");
        ctx.fillStyle="#101021";ctx.fillRect(0,0,560,82);info.textContent="";
        if(!chosen)return;
        const {hz,record}=prepare(chosen.audio,{name:name.value,rate:rate(428,0),target:pitchHz(root.value),
            auto:tune.value==="Auto",loop:loop.value==="Auto",cents:+cents.value,volume:+vol.value,finetune:+fine.value});
        sample=record;use.disabled=false;
        info.textContent=record.data.length+" bytes / "+(hz?hz.toFixed(2)+" Hz":"Tune by ear")+
            (loop.value==="Auto"?(record.loop.enabled?" / Loop":" / No safe loop"):"");
        ctx.fillStyle="#6eff9b";
        for(let x=0;x<560;x++){
            const data=record.data.slice(Math.floor(x*record.data.length/560),Math.ceil((x+1)*record.data.length/560));
            const top=Math.max(...data);
            ctx.fillRect(x,41-40*top,1,1+40*(top-Math.min(...data)));
        }
    }
    function start(){
        if(!navigator.gpu)return "WebGPU required";
        const manifest=installed();
        if(!manifest)return setup();
        if(!seed.value||!seed.checkValidity())return "Seed 0 to 4294967295";
        const phrase=prompt({text:text.value,note:note.value,fx:fx.value});
        if(!target.valid())return "Choose target again";
        items.length=0;chosen=null;
        variants.forEach((b,i)=>{b.disabled=true;b.textContent=(i+1)+"  ---";b.ariaPressed="false";});
        name.value=text.value.split(",")[0].trim().slice(0,22);
        if(/\b(noise|drum|kick|snare|hat|percussion|cymbal)\b/i.test(text.value))tune.value="Manual";
        refresh();
        const job=worker=new Worker(new URL("../audio/foundationWorker.js",import.meta.url),{type:"module"});
        busy(true);message("Opening Foundation");
        job.onerror=e=>{if(worker===job){finish();message(e.message||"WebGPU worker failed");}};
        job.onmessage=({data})=>{
            if(worker!==job)return;
            if(data.status)message(data.status);
            if(data.audio){
                const i=items.push(data)-1;
                variants[i].disabled=false;variants[i].textContent=(i+1)+"  Seed "+data.seed;
                if(!i)run(choose)(i);
            }
            if(data.done||data.error){finish();message(data.error||"Choose sample / Play on keyboard");}
        };
        job.postMessage({manifest,text:phrase,seed:+seed.value,count:+count.value});
    }
    const panel=body.closest("dialog");
    panel.addEventListener("samplekey",key);
    window.addEventListener("keyup",release,true);
    window.addEventListener("blur",stop);
    for(const b of variants)b.disabled=true;
    busy(false);retarget();refresh();ready();
    return ()=>{
        closed=true;finish();stop();
        panel.removeEventListener("samplekey",key);window.removeEventListener("keyup",release,true);
        window.removeEventListener("blur",stop);
    };
}
