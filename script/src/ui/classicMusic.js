import {ask} from "./requester.js";
import Tracker from "../tracker.js";
import Instrument from "../models/instrument.js";
import EventBus from "../eventBus.js";
import Settings from "../settings.js";
import {EVENT,NOTEPERIOD,SETTINGS} from "../enum.js";
import {keys} from "./classicKeys.js";
import {change} from "./classicBlocks.js";

const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
const slots=Array.from({length:31},(_,i)=>i+1);
const notes=Object.values(NOTEPERIOD).filter(n=>n.period>=113 && n.period<=856).sort((a,b)=>b.period-a.period);

export function keyboardPage({field,button,message,show}){
    button("Performance",()=>show("Performance"));
    function toggle(name,key){
        const b=button(name,()=>{
            if(key==="multi" && !SETTINGS.useRoute && keys.channels.length<2) return "Select at least two channels";
            keys.visited=0;
            keys[key]=!keys[key];
            update();
        });
        function update(){
            b.ariaPressed=String(keys[key]);
            b.textContent=name+(keys[key]?" On":" Off");
        }
        update();
        return update;
    }
    const multi=toggle("Multi","multi");
    const routing=field("Route",["Cycle","Custom"],SETTINGS.useRoute?"Custom":"Cycle");
    routing.onchange=()=>{
        keys.visited=0;
        SETTINGS.useRoute=routing.value==="Custom";
        if(!SETTINGS.useRoute && keys.channels.length<2){keys.multi=false;multi();}
        Settings.saveSettings();
    };
    SETTINGS.multiRoute.forEach((next,i)=>{
        const f=field("CH "+(i+1)+" to",[1,2,3,4],next);
        f.onchange=()=>{SETTINGS.multiRoute[i]=+f.value;routing.value="Custom";routing.onchange();};
    });
    const splitRefresh=toggle("Split","split");
    button("All channels",()=>{
        routing.value="Cycle";
        routing.onchange();
        keys.channels=[0,1,2,3];
        channels.forEach(b=>b.ariaPressed="true");
    });
    button("Single keys",()=>{
        keys.reset();
        keyboardRefresh();
    });
    const channels=[0,1,2,3].map(i=>{
        const b=button("CH "+(i+1),()=>{
            if(SETTINGS.useRoute){routing.value="Cycle";routing.onchange();}
            if(keys.channels.includes(i)) keys.channels=keys.channels.filter(c=>c!==i);
            else keys.channels.push(i);
            keys.channels.sort();
            b.ariaPressed=String(keys.channels.includes(i));
            if(!SETTINGS.useRoute && keys.channels.length<2){keys.multi=false;multi();}
        });
        b.ariaPressed=String(keys.channels.includes(i));
        return b;
    });
    const fields=["Z - V","G - M","Q - R","5 - U+"].map((name,i)=>{
        const f=field(name,slots.map(hex),hex(keys.zones[i]));
        f.onchange=()=>keys.zones[i]=parseInt(f.value,16);
        return f;
    });
    function keyboardRefresh(){
        channels.forEach(b=>b.ariaPressed="true");
        fields.forEach((f,i)=>f.value=hex(keys.zones[i]));
        multi();
        splitRefresh();
    }
    message("Multi cycles selected channels / Split assigns sample numbers to four key ranges");
}

export function performancePage({field,button,message}){
    const names=notes.map(n=>n.name);
    for(let i=0;i<4;i++){
        const smp=field("Sample "+(i+1),slots.map(hex),hex(keys.zones[i]));
        smp.onchange=()=>keys.zones[i]=parseInt(smp.value,16);
        for(const [name,key] of [["From","splitPoints"],["Tone","splitTones"]]){
            const f=field(name+" "+(i+1),names,names[SETTINGS[key][i]-13]);
            f.onchange=()=>{
                const n=f.selectedIndex+13;
                if(key==="splitPoints" && (n<=SETTINGS[key][i-1] || n>=SETTINGS[key][i+1])){
                    f.value=names[SETTINGS[key][i]-13];
                    return message("Choose increasing split points");
                }
                SETTINGS[key][i]=n;
                Settings.saveSettings();
            };
        }
        if(i===0){
            const split=field("Split mode",["Off","Fixed","Custom"],keys.split?(SETTINGS.advancedSplit?"Custom":"Fixed"):"Off");
            split.onchange=()=>{
                keys.split=!!split.selectedIndex;
                SETTINGS.advancedSplit=split.selectedIndex===2;
                Settings.saveSettings();
            };
        }else if(i===1){
            const midi=field("MIDI keys",["Notes","Transport"],SETTINGS.midiTransport?"Transport":"Notes");
            midi.onchange=()=>{SETTINGS.midiTransport=!!midi.selectedIndex;Settings.saveSettings();};
        }else{
            const key=i===2?"repeatDelay":"repeatInterval";
            const times=[40,60,80,100,125,150,200,250,300,350,400,500,750,1000];
            const f=field(i===2?"Delay ms":"Repeat ms",times,SETTINGS[key]);
            f.onchange=()=>{SETTINGS[key]=+f.value;Settings.saveSettings();};
        }
    }
    message("Caps Lock = repeat / MIDI 24, 25, 26 = Play, Stop, Rec / Custom splits use From and Tone");
}

function mix(instrument,pitches,short,limit){
    const {sample}=instrument;
    if(!sample.length) throw Error("Choose a sample first");
    if(pitches.length<2) throw Error("Choose at least two notes");
    // Render one pass at C-2. Each voice advances at its PAL period ratio.
    const rates=pitches.map(note=>428/note.period);
    let length=Math.ceil(sample.length/(short?Math.max(...rates):Math.min(...rates))/2)*2;
    if(limit){
        if(limit<2 || limit%2 || limit>length) throw Error("Even byte length up to "+length);
        length=limit;
    }
    if(length>65534) throw Error("Chord exceeds 65534 bytes / use higher notes");
    const data=new Float32Array(length);
    for(const rate of rates){
        for(let i=0;i<length && i*rate<sample.length;i++){
            data[i]+=sample.data[Math.floor(i*rate)]/(SETTINGS.clipMix?1:2);
        }
    }
    const result=Instrument();
    result.name=("Chord "+instrument.name).slice(0,22);
    Object.assign(result.sample,{data:Array.from(data,v=>Math.max(-1,Math.min(127/128,v))),length,volume:sample.volume,originalSampleRate:8287});
    result.setFineTune(sample.finetune);
    return result;
}

export function chordPage({field,button,message,playPreview,stopPreview,body}){
    const names=notes.map(n=>n.name);
    const selectors=["C-2","E-2","G-2","---"].map((value,i)=>
        field("Note "+(i+1),i?["---",...names]:names,value));
    for(const [name,offsets] of Object.entries({Major:[0,4,7],Minor:[0,3,7],"Sus 4":[0,5,7],
        "Major 6":[0,4,7,9],"Minor 6":[0,3,7,9],"Major 7":[0,4,7,11],"Minor 7":[0,3,7,10],"Dom 7":[0,4,7,10]})){
        button(name,()=>{
            const root=selectors[0].selectedIndex;
            if(root+offsets.at(-1)>=names.length) return "Lower the root note";
            selectors.forEach((f,i)=>f.value=names[root+offsets[i]]||"---");
        });
    }
    const length=field("Length",["Longest","Shortest"],"Longest");
    const target=field("Destination",["New","Old"],"New");
    const label=document.createElement("label"),bytes=document.createElement("input");
    label.textContent="Bytes";
    bytes.type="number";
    bytes.placeholder="Auto";
    bytes.min=0;
    bytes.max=65534;
    bytes.step=2;
    bytes.setAttribute("aria-label","Chord bytes");
    label.append(bytes);
    body.append(label);
    const original=Tracker.getCurrentInstrument();
    const render=()=>mix(original,selectors.map(f=>notes[names.indexOf(f.value)]).filter(Boolean),length.value==="Shortest",bytes.checkValidity()?Number(bytes.value):-1);
    const preview=button("Listen",()=>{
        const chord=render();
        playPreview(chord.sample,preview);
        return chord.sample.length+" bytes / Play at C-2";
    });
    button("Stop",()=>{stopPreview();preview.ariaPressed="false";});
    button("Make chord",async ()=>{
        const slot=target.selectedIndex?Tracker.getCurrentInstrumentIndex():slots.find(i=>!Tracker.getInstrument(i)?.sample.length && !Tracker.getInstrument(i)?.name);
        if(!slot) throw Error("No empty sample slot");
        const chord=render();
        if(target.selectedIndex && !await ask("Make chord", "Replace", "Replace original sample "+hex(slot)+"?")) return;
        change(Tracker.getInstrument(slot)||Instrument(),chord,instrument=>{
            Tracker.setInstrument(slot,instrument);
            EventBus.trigger(EVENT.instrumentChange,slot);
            EventBus.trigger(EVENT.instrumentNameChange,slot);
        },"Chord",{instrument:slot});
        Tracker.setCurrentInstrumentIndex(slot);
        return "Made sample "+hex(slot)+" / Play at C-2 / "+chord.sample.length+" bytes";
    });
    message("Source "+hex(Tracker.getCurrentInstrumentIndex())+" / Old replaces source / Play at C-2");
}
