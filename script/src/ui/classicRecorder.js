import {ask} from "./requester.js";
import workletURL from "../audio/recorderWorklet.js?url&no-inline";
import Audio from "../audio.js";
import Tracker from "../tracker.js";
import Instrument from "../models/instrument.js";
import {EVENT,NOTEPERIOD} from "../enum.js";
import EventBus from "../eventBus.js";
import {resampleAudio} from "../audio/sampleEdits.js";
import {change} from "./classicBlocks.js";

let moduleReady;


export function recorderPage({body,button,field,message,exit,stopPreview,playPreview}){
    const rates=Object.fromEntries(Object.values(NOTEPERIOD).map(({name,period})=>
        [name,Math.round(Audio.getSampleRateForPeriod(period))]));
    const slot=Tracker.getCurrentInstrumentIndex();
    const number=slot.toString(16).padStart(2,"0").toUpperCase();
    const meter=document.createElement("meter");
    meter.setAttribute("aria-label","Input level");
    meter.max=1;
    body.append(meter);
    const pitch=field("Note",Object.keys(rates),"C-2");
    let monitoring=false;
    const monitor=button("Monitor",()=>start(true));
    const record=button("Start REC",()=>start(false));
    const stop=button("Stop REC",()=>finish());
    const listen=button("Listen",()=>playPreview(take,listen,0,take.originalSampleRate));
    const use=button("Use SMP "+number,install);
    const cancel=button("Discard",()=>{take=null;cancelRecording();ready();});
    let take,stream,node,input,data,used,token=0;
    function ready(){
        meter.value=0;
        monitor.disabled=record.disabled=pitch.disabled=false;
        stop.disabled=true;
        listen.disabled=use.disabled=!take;
        cancel.disabled=!take;
        const rate=rates[pitch.value];
        message(take?"Take / "+take.length+" bytes / "+take.originalSampleRate+" Hz":
            "Mono 8 bit / "+rate+" Hz / max "+(65534/rate).toFixed(1)+" s / input off");
    }
    pitch.onchange=()=>{stopPreview();take=null;ready();};
    function cancelRecording(){
        token++;
        stopPreview();
        if(node){
            node.port.onmessage=null;
            node.port.close();
            node.disconnect();
        }
        input?.disconnect();
        stream?.getTracks().forEach(t=>t.stop());
        input=node=stream=null;
        data=null;
    }
    function finish(){
        if(!stream) return;
        if(monitoring){cancelRecording();ready();return;}
        const rate=rates[pitch.value], sourceRate=Audio.context.sampleRate;
        const pcm=data.subarray(0,used);
        cancelRecording();
        ready();
        if(pcm.length<sourceRate/rate*2) return message("Recording too short");
        const converted=resampleAudio({data:pcm,length:pcm.length,loop:{enabled:false},originalSampleRate:sourceRate},rate/sourceRate);
        const audio=converted.data.map(v=>Math.max(-128,Math.min(127,Math.round(v*128)))/128);
        take=Object.assign(Instrument().sample,{length:audio.length,data:audio,originalSampleRate:rate});
        ready();
    }
    async function start(preview){
        if(stream && monitoring && !preview){
            monitoring=false;
            record.disabled=true;
            return;
        }
        monitoring=preview;
        const ctx=Audio.context;
        if(!navigator.mediaDevices?.getUserMedia || !ctx.audioWorklet) return "Recording unavailable / use HTTPS or localhost";
        if(take && !await ask("Recorder", "Discard", "Discard previous take?")) return;
        cancelRecording();
        take=null;
        const id=token;
        Audio.checkState();
        monitor.disabled=record.disabled=listen.disabled=use.disabled=pitch.disabled=true;
        cancel.disabled=false;
        message("Requesting audio input...");
        try{
            moduleReady??=ctx.audioWorklet.addModule(workletURL).catch(e=>{moduleReady=null;throw e;});
            await moduleReady;
            if(id!==token) return;
            const mic=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:false,
                noiseSuppression:false,autoGainControl:false}});
            if(id!==token){mic.getTracks().forEach(t=>t.stop());return;}
            stream=mic;
            input=ctx.createMediaStreamSource(stream);
            node=new AudioWorkletNode(ctx,"triumph-capture",{channelCount:1,channelCountMode:"explicit"});
            used=0;
            data=new Float32Array(Math.floor(65534*ctx.sampleRate/rates[pitch.value]));
            node.port.onmessage=({data:chunk})=>{
                if(id!==token) return;
                if(monitoring){
                    let peak=0;
                    for(const v of chunk) peak=Math.max(peak,Math.abs(v));
                    meter.value=peak;
                    meter.style.setProperty("--scale",100/Math.max(.001,peak)+"%");
                    message("Monitor / "+Math.round(peak*100)+"%"+(peak>=.99?" CLIP":""));
                    return;
                }
                const part=chunk.subarray(0,data.length-used);
                data.set(part,used);
                used+=part.length;
                if(used===data.length){finish();return;}
                if(used%2048===0){
                    let peak=0;
                    for(let i=used-2048;i<used;i++) peak=Math.max(peak,Math.abs(data[i]));
                    meter.value=peak;
                    meter.style.setProperty("--scale",100/Math.max(.001,meter.value)+"%");
                    message("REC / "+(used/ctx.sampleRate).toFixed(1)+" s / "+Math.round(peak*100)+"%"+(peak>=.99?" CLIP":""));
                }
            };
            node.onprocessorerror=()=>{if(id===token){cancelRecording();ready();message("Recording interrupted");}};
            stream.getAudioTracks()[0].onended=()=>{if(id===token) finish();};
            input.connect(node).connect(ctx.destination);
            stop.disabled=false;
            record.disabled=!monitoring;
        }catch(e){
            if(id!==token) return;
            cancelRecording();
            ready();
            message("Input unavailable / "+e.name);
        }
    }
    async function install(){
        if(!take || stream || slot!==Tracker.getCurrentInstrumentIndex()) return;
        const before=Tracker.getInstrument(slot);
        if((before.name||before.sample.length) && !await ask("Recorder", "Replace", "Replace sample "+number+" with recording?")) return;
        const after=Instrument();
        after.name="Recorded "+pitch.value;
        after.samples[0]=after.sample=take;
        change(before,after,instrument=>{
            Tracker.setInstrument(slot,instrument);
            EventBus.trigger(EVENT.instrumentChange,slot);
            EventBus.trigger(EVENT.instrumentNameChange,slot);
        },"Record sample",{instrument:slot});
        exit();
    }
    function hidden(){
        if(document.hidden){
            if(stream) finish();
            else {cancelRecording();ready();}
        }
    }
    ready();
    document.addEventListener("visibilitychange",hidden);
    window.addEventListener("pagehide",cancelRecording);
    return ()=>{
        document.removeEventListener("visibilitychange",hidden);
        window.removeEventListener("pagehide",cancelRecording);
        cancelRecording();
    };
}
