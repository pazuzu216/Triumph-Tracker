import {input as requestText} from "./requester.js";
import {zipSync,strToU8,strFromU8} from "fflate";
import {zipEntries} from "../fileformats/packedFile.js";
import {LhaReader,Uint8ArrayReader,Uint8ArrayWriter} from "@kirinsaninc/lhats";
import {readADF,createADF} from "../fileformats/amigaDisk.js";
import {encode8SVXsample} from "../audio/8svx.js";
import {saveFile} from "../filesystem.js";
import {renderFrame} from "../audio/renderFrame.js";
import Tracker from "../tracker.js";
import Instrument from "../models/instrument.js";
import {SETTINGS,EVENT} from "../enum.js";
import EventBus from "../eventBus.js";
import * as library from "./classicLibrary.js";
import {change} from "./classicBlocks.js";

export const slots=Array.from({length:31},(_,i)=>i+1);
const safe=name=>name.replace(/[^a-z0-9_.-]/gi,"_").slice(0,22)||"untitled";
export const title=()=>safe(Tracker.getSong().title);
function samples(){
    const files={};
    for(const i of slots){
        const instrument=Tracker.getInstrument(i);
        if(instrument?.sample.length){
            const file=String(i).padStart(2,"0")+"-"+safe(instrument.name)+".iff";
            files[file]=encode8SVXsample(instrument.sample,instrument.name);
        }
    }
    return files;
}
export function diskImage(include){
    const files={["mod."+title()]:new Uint8Array(library.snapshot()),...include?samples():{}};
    saveFile(new Blob([createADF(files)]),title()+".adf");
}
function zip(files,name){
    saveFile(new Blob([zipSync(files,{level:0})],{type:"application/zip"}),name+".zip");
}
export async function pack(project){
    const files=samples();
    if(!project && !Object.keys(files).length) throw Error("No samples in song");
    const records=slots.map(i=>Tracker.getInstrument(i)).filter(i=>i?.sample.length).map(i=>library.captureSample(i));
    files["samples.json"]=strToU8(JSON.stringify(records));
    if(project){
        const notes=await requestText("Save project", "Save", "Project notes","");
        if(notes===null) return;
        files["notes.txt"]=strToU8(notes);
        if(Tracker.getSong().patternNames?.some(Boolean))
            files["Triumph-names.json"]=strToU8(JSON.stringify({format:"Triumph-names-1",value:Tracker.getSong().patternNames}));
        files[title()+".mod"]=new Uint8Array(library.snapshot());
    }
    zip(files,title()+(project?"-project":"-samples"));
}
export async function stems({render,message}){
    const buffer=library.snapshot(), files={}, name=title();
    for(let i=0;i<4;i++){
        const job=renderFrame({buffer,stem:i,pt23Loops:SETTINGS.pt23Loops,...Tracker.getInitialTempo()},
            text=>message("CH "+(i+1)+" / "+text));
        const wav=await render(job);
        files[name+"-CH"+(i+1)+".wav"]=new Uint8Array(wav);
    }
    zip(files,name+"-stems");
    return "4 WAV files exported";
}

export async function archive(file){
    if(file.size>32*1024*1024) throw Error("Archive exceeds 32 MiB");
    const data=new Uint8Array(await file.arrayBuffer());
    if(/\.adf$/i.test(file.name)) return readADF(data);
    let budget=32*1024*1024, count=0;
    function check(size){
        if(++count>2048 || (budget-=size)<0) throw Error("Archive too large");
        return true;
    }
    if(/\.zip$/i.test(file.name))return zipEntries(data);
    const reader=new LhaReader(new Uint8ArrayReader(data)), entries=[];
    try{
        for(const item of await reader.getEntries()){
            if(item.directory) continue;
            check(item.uncompressedSize);
            entries.push({name:item.filename,bytes:await item.getData(new Uint8ArrayWriter())});
        }
    }finally{await reader.close();}
    return entries;
}
export function asFile({name,bytes}){
    return new File([bytes],name.split(/[\\/]/).pop());
}
export async function kit(entries){
    const manifest=entries.find(e=>e.name==="samples.json");
    const records=manifest?JSON.parse(strFromU8(manifest.bytes)):
        await Promise.all(entries.filter(e=>/\.(wav|iff|8svx|raw)$/i.test(e.name)).map(e=>library.decodeFile(asFile(e))));
    if(!manifest&&records.includes(null))return;
    if(!Array.isArray(records)||!records.length) throw Error("No kit samples found");
    const free=slots.filter(i=>!Tracker.getInstrument(i)?.sample.length && !Tracker.getInstrument(i)?.name);
    if(records.length>free.length) throw Error("Need "+records.length+" free slots");
    const instruments=records.map(record=>{
        const sound=library.validateSample(record);
        if(sound.data.length>131070 || sound.data.some(v=>Math.abs(v)>1)) throw Error("Invalid sample");
        const instrument=Instrument();
        instrument.name=sound.name;
        Object.assign(instrument.sample,sound,{length:sound.data.length});
        instrument.setFineTune(sound.finetune);
        return instrument;
    });
    const old=instruments.map((_,i)=>Tracker.getInstrument(free[i])||Instrument());
    change(old,instruments,values=>values.forEach((instrument,i)=>{
        Tracker.setInstrument(free[i],instrument);
        EventBus.trigger(EVENT.instrumentChange,free[i]);
        EventBus.trigger(EVENT.instrumentNameChange,free[i]);
    }),"Load sample pack");
    return instruments.length+" samples installed";
}
