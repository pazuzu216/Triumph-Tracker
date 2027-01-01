import {requesterOpen} from "../ui/requester.js";
import EventBus from "../eventBus.js";
import {EVENT, SETTINGS, modNoteLimit} from "../enum.js";
import Input from "../ui/input.js";
import Tracker from "../tracker.js";

// A physical key belongs to its input and MIDI channel even if the octave
// changes before note-off. Share one listener per device across both UIs.
const inputs=new Map(),held=new Map();
let access,enabled=false,request=0;

function release(port,channel){
    for(const [owner,input] of held){
        if(!port || (port===input && (!channel || owner.startsWith('midi:'+port.id+':'+channel+':')))){
            Input.handleNoteOff(owner,false,true);
            held.delete(owner);
        }
    }
}

function receive(event){
    if(!enabled) return;
    const [status,pitch,velocity]=event.data;
    const type=status&240,ch=(status&15)+1;
    if(SETTINGS.midiChannel && SETTINGS.midiChannel!==ch) return;
    const input=event.currentTarget;
    const owner="midi:"+input.id+":"+ch+":"+pitch;
    if(type===128 || (type===144 && !velocity)){
        if(held.delete(owner)) Input.handleNoteOff(owner,SETTINGS.midi==="enabled");
        return;
    }
    if(type===176 && (pitch===120 || pitch===123)){ release(input,ch);return; }
    const classic=document.getElementById("classic");
    const visible=classic && !classic.hidden;
    if(requesterOpen() || document.hidden || (visible && (classic.querySelector("dialog[open]") ||
        document.activeElement?.matches("input,textarea,select")))) return;
    if(type===192 && !visible && ch===1) Tracker.setCurrentInstrumentIndex(pitch+1);
    if(type!==144) return;
    if(visible && SETTINGS.midiTransport && pitch>=24 && pitch<=26){
        classic.dispatchEvent(new CustomEvent("miditransport",{detail:["play","stop","record"][pitch-24]}));
        return;
    }
    const index=pitch-47+Input.getCurrentOctave()*12;
    if(visible && (index<13 || index>modNoteLimit())) return;
    const volume=SETTINGS.midi==="enabled"?(velocity+1)>>1:undefined;
    if(held.has(owner)) Input.handleNoteOff(owner,false,true);
    held.set(owner,input);
    Input.handleNoteOn(index,owner,undefined,volume,"",event.timeStamp,owner);
    EventBus.trigger(EVENT.midiIn);
}

function sync(){
    const ports=new Set(enabled?[...access.inputs.values()].filter(p=>p.state!=="disconnected"):[]);
    for(const port of inputs.keys()){
        if(ports.has(port)) continue;
        release(port);
        port.removeEventListener("midimessage",receive);
        inputs.delete(port);
    }
    for(const port of ports){
        if(inputs.has(port)) continue;
        port.addEventListener("midimessage",receive);
        inputs.set(port,true);
    }
    EventBus.trigger(EVENT.midiIn);
}

async function init(){
    const token=++request;
    if(!navigator.requestMIDIAccess) return "Web MIDI unavailable / use HTTPS or localhost";
    try{
        const result=await navigator.requestMIDIAccess({sysex:false});
        if(token!==request) return;
        if(access) access.removeEventListener("statechange",sync);
        access=result;
        enabled=true;
        access.addEventListener("statechange",sync);
        sync();
        return Midi.info();
    }catch(error){
        if(token===request) disable();
        return "MIDI unavailable / "+error.name;
    }
}

function disable(){
    request++;
    enabled=false;
    access?.removeEventListener("statechange",sync);
    sync();
    access=null;
}

window.addEventListener("blur",()=>release());
window.addEventListener("pagehide",()=>release());
const Midi={
    init,enable:init,disable,isEnabled:()=>enabled,
    info:()=>!enabled?"MIDI off":inputs.size?"MIDI / "+[...inputs.keys()].map(p=>p.name||p.id).join(", "):"MIDI on / connect a keyboard",
    channel:()=>SETTINGS.midiChannel,
    select(value){release(); SETTINGS.midiChannel=value;}
};
export default Midi;
