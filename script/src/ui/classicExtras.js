import {ask} from "./requester.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Input from "./input.js";
import {keys as performanceKeys} from "./classicKeys.js";
import Settings from "../settings.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS,classicDefaults,STEREOSEPARATION} from "../enum.js";
import {saveFile} from "../filesystem.js";
import {change} from "./classicBlocks.js";
import * as library from "./classicLibrary.js";
import Note from "../models/note.js";

import Midi from "../audio/midi.js";

const range=n=>Array.from({length:n},(_,i)=>i);
const json=(name,data)=>saveFile(new Blob([JSON.stringify(data)],{type:"application/json"}),name);
function upload({body,button,run},label,fn){
    const input=document.createElement("input");
    input.type="file";
    input.hidden=true;
    input.setAttribute("aria-label",label);
    body.append(input);
    input.onchange=run(async()=>{
        const f=input.files[0];
        if(!f) return;
        if(f.size>1024*1024) throw Error("File too large");
        const data=await f.arrayBuffer();
        if(input.isConnected) return fn(data);
    });
    button(label,()=>{input.value="";input.click();});
}
function decode(data,format){
    const record=JSON.parse(new TextDecoder().decode(data));
    if(record?.format!==format) throw Error("Wrong file type");
    return record.value;
}
function system(ui){
    const {root,field,button,message}=ui;
    function apply(){
        root.dispatchEvent(new Event("classicsetup"));
        Settings.saveSettings();
    }
    for(const [label,key] of [["Spectrum","classicSpectrum"],["Pointer FX","classicPointer"],["Disk LED","diskLight"],["Disk sound","diskSound"],["Pixel grid","classicPixels"]]){
        const f=field(label,["Off","On"],SETTINGS[key]?"On":"Off");
        f.onchange=()=>{SETTINGS[key]=!!f.selectedIndex;apply();};
    }
    const keys=[...Object.keys(classicDefaults()),"classicVU","classicPalette","amigaKeys","pt23Loops","stereoSeparation","midi"];
    button("Save Config",()=>json("Triumph-config.json",{format:"Triumph-config-1",value:{
        ...Object.fromEntries(keys.map(k=>[k,SETTINGS[k]])),octave:Input.getCurrentOctave(),
        channels:performanceKeys.channels,zones:performanceKeys.zones,multi:performanceKeys.multi,split:performanceKeys.split
    }}));
    upload(ui,"Load Config",async data=>{
        const value=decode(data,"Triumph-config-1");
        const cfg=Object.fromEntries(keys.map(k=>[k,value[k]]));
        const {channels,zones,multi,split,octave}=value;
        if(!Array.isArray(channels)||!channels.every(n=>Number.isInteger(n)&&n>=0&&n<4)||
            new Set(channels).size!==channels.length||typeof multi!=="boolean"||typeof split!=="boolean"||
            (multi && !cfg.useRoute && channels.length<2)||(!(cfg.fourthOctave===true && octave===4) && ![1,2,3].includes(octave))||
            !Array.isArray(zones)||zones.length!==4||!zones.every(n=>Number.isInteger(n)&&n>=1&&n<=31)||
            !["track","scope","off"].includes(cfg.classicVU)||!Object.values(STEREOSEPARATION).includes(cfg.stereoSeparation)||
            !["enabled","enabled-note","disabled"].includes(cfg.midi)||
            ["classicPalette","amigaKeys","pt23Loops"].some(k=>typeof cfg[k]!=="boolean")) throw Error("Invalid Classic config");
        if(!await ask("Edit Op.", "Restore", "Restore Classic preferences including macros and pads? MIDI may request permission.")) return;
        Midi.disable();
        Settings.set(cfg);
        Input.setCurrentOctave(octave);
        Object.assign(performanceKeys,{channels,zones,multi,split,visited:0});
        if(SETTINGS.midi!=="disabled"){
            await Midi.enable();
            if(!Midi.isEnabled()) SETTINGS.midi="disabled";
        }
        apply();
        if(ui.body.closest("dialog").open) root.querySelector('#classic-tools nav button[aria-pressed="true"]')?.click();
        return "Config loaded / "+Midi.info();
    });
    message("Classic config / settings, macros, pads and colors");
}
const inkNames=["Metal","Light","Shade","Notes","Digits","Cursor","Pattern","Scopes"];
function palette({body,button,message,root}){
    const paint=on=>{
        SETTINGS.classicPaint=on;
        root.dispatchEvent(new Event("classicsetup"));
        Settings.saveSettings();
        message(on?"Custom palette active":"Using Setup colors");
    };
    const fields=inkNames.map((name,i)=>{
        const label=document.createElement("label"),color=document.createElement("input");
        label.textContent=name;
        color.type="color";
        color.setAttribute("aria-label",name);
        color.value=SETTINGS.classicInk[i];
        color.oninput=()=>{SETTINGS.classicInk[i]=color.value;paint(true);};
        label.append(color);
        body.append(label);
        return color;
    });
    button("Use palette",()=>paint(true));
    button("Setup colors",()=>paint(false));
    button("Reset RGB",()=>{
        SETTINGS.classicInk=classicDefaults().classicInk;
        fields.forEach((f,i)=>f.value=SETTINGS.classicInk[i]);
        paint(false);
    });
    message("Select any color to activate the custom palette");
}
function names(ui){
    const {root,body,button,message,field}=ui;
    const song=Tracker.getSong();
    const index=field("Pattern",range(100),Tracker.getCurrentPattern());
    const input=document.createElement("input");
    input.maxLength=32;
    input.placeholder="Pattern name";
    input.setAttribute("aria-label","Pattern name");
    const log=document.createElement("pre");
    body.append(input,log);
    function refresh(){
        input.value=song.patternNames?.[index.value]||"";
        log.textContent=range(100).filter(i=>song.patternNames?.[i]).map(i=>String(i).padStart(2,"0")+"  "+song.patternNames[i]).join("\n")||"No pattern names";
    }
    function set(next){
        change(song.patternNames||[],next,value=>{
            song.patternNames=value;
            root.dispatchEvent(new Event("patternnames"));
            EventBus.trigger(EVENT.songPropertyChange,song);
        },"Pattern names");
        refresh();
        return "Stored / Save module to DH0 or export names";
    }
    index.onchange=refresh;
    button("Set name",()=>{
        const next=[...song.patternNames||[]];
        next[+index.value]=input.value.trim();
        return set(next);
    });
    button("Save mod!",()=>{
        const bytes=new Uint8Array(1600).fill(32);
        (song.patternNames||[]).forEach((name,i)=>{
            if(!name) return;
            const text=name.replace(/[^\x20-\x7e\xa0-\xff]/g,"?").slice(0,16);
            for(let j=0;j<text.length;j++) bytes[i*16+j]=text.charCodeAt(j);
        });
        saveFile(new Blob([bytes],{type:"application/octet-stream"}),"mod!"+(song.filename||song.title||"untitled").replace(/^mod\.|\.mod$/gi,""));
        return "Amiga names / 16 bytes / PT shows 15 characters";
    });
    upload(ui,"Load mod!",async data=>{
        if(data.byteLength!==1600) throw Error("Expected 100 x 16 bytes");
        const bytes=new Uint8Array(data);
        const next=range(100).map(i=>String.fromCharCode(...bytes.subarray(i*16,i*16+16)).split("\0")[0].trimEnd());
        if(await ask("Edit Op.", "Replace", "Replace pattern names?")) return set(next);
    });
    button("Save names",()=>json("Triumph-names.json",{format:"Triumph-names-1",value:song.patternNames||[]}));
    upload(ui,"Load names",async data=>{
        const next=decode(data,"Triumph-names-1");
        if(!library.validNames(next)) throw Error("Invalid pattern names");
        if(await ask("Edit Op.", "Replace", "Replace pattern names?")) return set(next);
    });
    refresh();
    message("Names follow pattern numbers / MOD stays unchanged");
}
function files(ui){
    const {field,button,message}=ui;
    const ch=field("Track",[1,2,3,4],Editor.getCurrentTrack()+1);
    const mode=field("Mode",["Direct","Buffer"],"Direct");
    function cells(width){
        return Tracker.getCurrentPatternData().flatMap(row=>width===1?[row[ch.value-1]]:row.slice(0,4));
    }
    for(const [name,width,ext] of [["Track",1,"trk"],["Pattern",4,"pat"]]){
        button("Save "+name,()=>{
            const view=new DataView(new ArrayBuffer(width*256));
            let source=cells(width);
            if(mode.selectedIndex){
                const {track,pattern}=Editor.getPasteData();
                const tracks=width===1?[track]:pattern;
                if(tracks?.length!==width || tracks.some(t=>t?.length!==64)) return "Empty or incompatible buffer";
                source=Array.from({length:64},(_,i)=>tracks.map(t=>t[i])).flat();
            }
            source.forEach(({instrument:i,period:p,effect:f,param:v},n)=>{
                view.setUint32(4*n,((i&16)<<24)|(p<<16)|((i&15)<<12)|(f<<8)|v);
            });
            saveFile(new Blob([view.buffer]),name.toLowerCase()+"-"+(width===1?ch.value:Tracker.getCurrentPattern())+"."+ext);
        });
        upload(ui,"Load "+name,async data=>{
            if(data.byteLength!==width*256) throw Error("Expected "+width*256+" bytes");
            const view=new DataView(data);
            const rows=range(width*64).map(n=>{
                const word=view.getUint32(n*4),note=Note();
                if(word>>>29) throw Error("Invalid instrument");
                note.instrument=(word>>>24&16)|(word>>>12&15);
                note.setPeriod(word>>>16&4095);
                note.effect=word>>>8&15;
                note.param=word&255;
                return note.duplicate();
            });
            if(mode.selectedIndex){
                const buffer=Editor.getPasteData();
                if(width===1) buffer.track=rows;
                else buffer.pattern=Array.from({length:4},(_,ch)=>rows.filter((_,i)=>i%4===ch));
                return name+" buffer ready / Paste in Edit Op.";
            }
            if(!await ask("Edit Op.", "Replace", "Replace "+(width===1?"channel "+ch.value:"all channels")+" in the current pattern?")) return;
            const target=cells(width);
            change(target.map(n=>n.duplicate()),rows,values=>{
                target.forEach((cell,i)=>cell.populate(values[i]));
                EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
            },"Import track");
            return name+" loaded / Undo in Edit Op.";
        });
    }
    message("Raw MOD cells / Track 256 bytes / Pattern 1024 bytes / no samples");
}
async function presets(ui,browse=false){
    const {button,field,message,body,exit,playPreview,stopPreview}=ui;
    const select=document.createElement("select");
    select.setAttribute("aria-label","Preset list");
    select.size=6;
    body.append(select);
    const keys=await library.list("Samples");
    let entries=await library.read("Recovery","presets")||[];
    if(!select.isConnected) return;
    const dirs=["",...new Set(keys.filter(Array.isArray).map(k=>k[0]))];
    const disks=range(255).map(i=>"ST-"+(i+1).toString(16).toUpperCase().padStart(2,"0"));
    const filters=browse?[1,2,3].map(i=>field("ST filter "+i,["All",...disks],"All")):[];
    const dir=browse?null:field("Drawer",dirs.map(d=>"DH0:"+d),"DH0:");
    const disk=browse?null:field("Disk",disks,"ST-01");
    const sounds=keys.filter(k=>typeof k==="string"||k.length===2);
    const path=k=>[k].flat().join("/");
    const id=k=>JSON.stringify(k);
    const available=new Set(sounds.map(id));
    let matches,shown=entries;
    const sizes=new Map();
    function refresh(i=0){
        const selected=filters.filter(f=>f.selectedIndex).map(f=>f.value);
        shown=matches??(selected.length?entries.filter(e=>selected.includes(e.disk)):entries);
        select.replaceChildren(...shown.map(({disk,key},n)=>new Option(disk+"  "+path(key)+
            (!available.has(id(key))?" [missing]":sizes.has(id(key))?" / "+sizes.get(id(key))+" B":""),n)));
        select.selectedIndex=Math.min(i,shown.length-1);
        message((browse?"PLST":"PSET-ED")+" / "+shown.length+" presets / references to DH0 samples");
    }
    async function update(next,i){
        if(next.length>4096) throw Error("Max 4096 presets");
        await library.write("Recovery","presets",next,true);
        entries=next;
        refresh(i);
    }
    if(browse){
        button("Reload Sample",async()=>{
            const clean=s=>s.trim().toLowerCase().replace(/^st-[\da-f]{2}:/,"").replace(/\.(raw|iff|8svx|wav)$/,"");
            const name=clean(Tracker.getCurrentInstrument().name);
            if(!name) return "Name the sample first";
            const found=[];
            for(const key of sounds){
                if(!select.isConnected) return;
                if(clean([key].flat().at(-1))===name || clean((await library.read("Samples",key))?.name||"")===name)
                    found.push({key,disk:entries.find(e=>id(e.key)===id(key))?.disk||"DH0:"});
            }
            matches=found;
            refresh();
            return found.length+" matches / choose Load slot";
        });
        filters.forEach(f=>f.onchange=()=>{matches=null;refresh();});
        button("Clear filters",()=>{matches=null;filters.forEach(f=>f.selectedIndex=0);refresh();});
    }else{
        button("Add path",()=>{
            const files=sounds.filter(k=>(Array.isArray(k)?k[0]:"")===dirs[dir.selectedIndex]);
            const known=new Set(entries.map(e=>e.disk+id(e.key)));
            const add=files.filter(k=>!known.has(disk.value+id(k))).map(key=>({disk:disk.value,key}));
            if(!add.length) return "No new samples in drawer";
            return update([...entries,...add],entries.length);
        });
        button("Remove",()=>{
            const i=select.selectedIndex;
            if(i>=0) return update(entries.filter((_,n)=>n!==i),i);
        });
        if(SETTINGS.trackerUI.startsWith("Soundtracker"))button("Sort A-Z",async()=>{
            const compare=new Intl.Collator(undefined,{numeric:true,sensitivity:"base"}).compare;
            const name=e=>[e.key].flat().at(-1);
            const sorted=[...entries].sort((a,b)=>compare(name(a),name(b))||compare(a.disk,b.disk));
            const current=entries[Number(ui.root.dataset.preset)||0];
            const selected=entries[select.selectedIndex];
            await update(sorted,Math.max(0,sorted.indexOf(selected)));
            ui.root.dataset.preset=String(Math.max(0,sorted.indexOf(current)));
        });
        button("Drop disk",async ()=>{
            if(await ask("Edit Op.", "Remove", "Remove "+disk.value+" entries from list only?")) return update(entries.filter(e=>e.disk!==disk.value));
        });
    }
    async function get(){
        const entry=shown[select.selectedIndex];
        const sound=entry && await library.read("Samples",entry.key);
        if(!sound) throw Error("Missing DH0 sample / add the original file");
        if(!select.isConnected||entry!==shown[select.selectedIndex]) throw new DOMException("Cancelled","AbortError");
        return sound;
    }
    const listen=button("Listen",async()=>playPreview(await get(),listen));
    button("Stop",stopPreview);
    button("Load slot",async()=>{
        if(await library.loadSlot(await get())) exit();
    }).dataset.loadSlot="";
    if(browse){
        const soundTracker=SETTINGS.trackerUI.startsWith("Soundtracker");
        refresh(soundTracker?Number(ui.root.dataset.preset)||0:0);
        if(soundTracker)select.onchange=()=>{
            const index=entries.indexOf(shown[select.selectedIndex]);
            if(index>=0)ui.root.dataset.preset=String(index);
        };
        select.ondblclick=()=>body.querySelector("[data-load-slot]").click();
        const unique=[...new Map(entries.map(e=>[id(e.key),e.key])).values()];
        for(let i=0;i<unique.length;i+=16){
            if(!select.isConnected || !select.closest("dialog")?.open) return;
            const batch=unique.slice(i,i+16), lengths=await library.sampleLengths(batch);
            lengths.forEach((n,j)=>{if(n!=null) sizes.set(id(batch[j]),n);});
        }
        if(select.isConnected){
            const scroll=select.scrollTop;
            refresh(Math.max(0,select.selectedIndex));
            select.scrollTop=scroll;
        }
        return;
    }
    button("Save PLST",()=>json("Triumph-presets.json",{format:"Triumph-presets-1",value:entries}));
    upload(ui,"Load PLST",async data=>{
        const next=decode(data,"Triumph-presets-1");
        if(!library.validPresets(next)) throw Error("Invalid preset list");
        if(await ask("Edit Op.", "Replace", "Replace preset list? DH0 files stay unchanged.")) return update(next);
    });
    refresh();
}
export const extraPages={System:system,Palette:palette,Names:names,Files:files,Presets:presets,PLST:ui=>presets(ui,true)};
