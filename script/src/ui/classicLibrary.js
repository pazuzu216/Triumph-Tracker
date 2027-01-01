import {ask} from "./requester.js";
import {modChannels,signature,oldLayout} from "../fileformats/modLayout.js";
import Settings from "../settings.js";
import ProTracker from "../fileformats/protracker.js";
import {BinaryStream} from "../filesystem.js";
import Tracker from "../tracker.js";
import Instrument from "../models/instrument.js";
import {change} from "./classicBlocks.js";
import Sample from "../models/sample.js";
import EventBus from "../eventBus.js";
import {EVENT, SETTINGS, STEREOSEPARATION} from "../enum.js";
import Audio from "../audio.js";
import {decodeSample} from "../audio/detectSampleType.js";
import Editor from "../editor.js";
import Input from "./input.js";

const folders = ["Modules","Samples"];
let connection;
function database() {
    if (!connection) connection = new Promise((resolve,reject)=>{
        const request = indexedDB.open("TriumphEvolution",1);
        request.onupgradeneeded = ()=>{
            for (const name of [...folders,"Recovery"]) request.result.createObjectStore(name);
        };
        request.onsuccess = ()=>resolve(request.result);
        request.onerror = ()=>reject(request.error);
    }).catch(error=>{connection=undefined; throw error;});
    return connection;
}

// A request can succeed even if the transaction later aborts (e.g. quota).
async function transaction(names, mode, run) {
    const db = await database();
    return new Promise((resolve,reject)=>{
        const tx = db.transaction(names,mode);
        let failure;
        tx.onabort = ()=>reject(failure || tx.error || new Error("Disk operation aborted"));
        // Follow-up writes run outside the initial try block. If put/add
        // throws synchronously, roll back and keep the original disk error.
        function after(request,fn){
            request.onsuccess=()=>{
                try{fn(request.result)}
                catch(error){failure=error;tx.abort()}
            };
        }
        try {
            const requests = run(name=>tx.objectStore(name),after);
            tx.oncomplete = ()=>resolve(requests.map(r=>r.result));
        } catch (error) {
            tx.abort();
            reject(error);
        }
    });
}
async function access(folder,mode,operation) {
    const [value] = await transaction(folder,mode,store=>[operation(store(folder))]);
    return value;
}
// Read lengths in small transactions so a long PLST never retains the entire bank.
export async function sampleLengths(keys){
    const sizes=[];
    await transaction("Samples","readonly",store=>keys.map((key,i)=>{
        const request=store("Samples").get(key);
        request.onsuccess=()=>{sizes[i]=request.result?.data?.length;};
        return request;
    }));
    return sizes;
}
// Read the file and its metadata from the same committed version.
export function readSong(folder,name){
    const recovery=folder==="Recovery";
    return transaction(recovery?["Recovery"]:["Modules","Recovery"],"readonly",store=>[
        store(folder).get(name),store("Recovery").get(recovery?"position":"names:"+name)
    ]);
}
export async function toggleFavorite(key){
    const id=JSON.stringify(key);
    let result;
    await transaction(["Recovery","Samples"],"readwrite",(store,after)=>{
        const meta=store("Recovery"),exists=store("Samples").getKey(key),favorites=meta.get("favorites");
        after(favorites,list=>{
            if(exists.result===undefined)throw Error("Sample unavailable");
            const set=new Set(list);
            if(!set.delete(id))set.add(id);
            result=[...set];
            meta.put(result,"favorites");
        });
        return [favorites];
    });
    return result;
}
export const list = folder=>access(folder,"readonly",s=>s.getAllKeys());
export const read = (folder,name)=>access(folder,"readonly",s=>s.get(name));
export const remove = (folder,name)=>folder==="Modules"?
    transaction(["Modules","Recovery"],"readwrite",store=>[
        store("Modules").delete(name),store("Recovery").delete("history:"+name),store("Recovery").delete("names:"+name)
    ]):access(folder,"readwrite",s=>s.delete(name));
// Existing root samples keep string keys. [drawer] marks an empty or
// populated drawer and [drawer, filename] cannot collide with a root key.
export const sampleKey=(drawer,name)=>drawer ? [drawer,name] : name;
export const validDrawer=name=>typeof name==="string" && name.length<=32 && !!name.trim() &&
    name.trim()===name && !/[\\/:]/.test(name) && name!=="." && name!=="..";

export function createDrawer(name){
    if (!validDrawer(name)) throw new Error("Use 1-32 characters without /, : or backslash.");
    return access("Samples","readwrite",s=>s.add(true,[name]));
}

// Check and change within one transaction, including when another tab is open.
function modifySamples(checkRequest,change){
    return transaction("Samples","readwrite",(store,after)=>{
        const samples=store("Samples");
        after(checkRequest(samples),result=>change(samples,result));
        return [];
    });
}
export function deleteDrawer(name){
    const range=IDBKeyRange.bound([name],[name,[]]);
    return modifySamples(s=>s.count(range),(s,count)=>{
        if (count>1) throw new Error("Move or delete the samples first.");
        s.delete([name]);
    });
}
function withDestination(key,change){
    if (!Array.isArray(key)) return access("Samples","readwrite",change);
    return modifySamples(s=>s.get([key[0]]),(s,exists)=>{
        if (!exists) throw new Error("Drawer missing. Reopen Samples.");
        change(s);
    });
}
export function write(folder,key,value,overwrite=false){
    const save=s=>overwrite?s.put(value,key):s.add(value,key);
    return folder==="Samples" ? withDestination(key,save) : access(folder,"readwrite",save);
}
export function rename(folder,from,to){
    return transaction([folder,"Recovery"],"readwrite",(store,after)=>{
        const disk=store(folder),meta=store("Recovery");
        if(folder==="Samples"&&Array.isArray(to)){
            after(disk.get([to[0]]),exists=>{
                if(!exists)throw Error("Drawer missing. Reopen Samples.");
            });
        }
        const read=disk.get(from);
        after(read,value=>{
            if(!value)throw Error("File unavailable.");
            disk.add(value,to);
            disk.delete(from);
            function update(key,map,destination=key){
                after(meta.get(key),list=>{
                    if(destination!==key) meta.delete(key);
                    if(list) meta.put(map(list),destination);
                    else if(destination!==key) meta.delete(destination);
                });
            }
            if(folder==="Modules"){
                for(const prefix of ["history:","names:"]) update(prefix+from,v=>v,prefix+to);
                update("recent",list=>[...new Set(list.map(n=>n===from?to:n))]);
            }else{
                const id=JSON.stringify(from);
                update("favorites",list=>[...new Set(list.map(k=>k===id?JSON.stringify(to):k))]);
                update("presets",list=>list.map(e=>JSON.stringify(e.key)===id?{...e,key:to}:e));
            }
        });
        return [read];
    });
}

export function moveSample(from,to){
    return rename("Samples",from,to);
}

export async function decodeFile(file){
    const sample=Sample();
    sample.name=file.name.replace(/\.[^.]+$/, "");
    if(await decodeSample(new BinaryStream(await file.arrayBuffer(),true),sample,file.name)===false)return null;
    if (!sample.length) throw new Error("Empty sample");
    if (sample.length>65534) throw new Error("Too long. Use Import SMP to trim.");
    return captureSample({name:sample.name,sample});
}
export async function addFile(drawer,file){
    const sound=await decodeFile(file);
    if(!sound)return false;
    await write("Samples",sampleKey(drawer,file.name),sound);
    return true;
}

// Update the live file and its previous versions in the same transaction.
export function saveModule(name,bytes,overwrite=false){
    const names=[...(Tracker.getSong()?.patternNames||[])];
    return transaction(["Modules","Recovery"],"readwrite",(store,after)=>{
        const disk=store("Modules"), recovery=store("Recovery"), key="history:"+name;
        updateRecent(recovery,after,name);
        const oldNames=recovery.get("names:"+name);
        recovery.put(names,"names:"+name);
        const previous=disk.get(name), versions=recovery.get(key), saves=recovery.get("saves");
        after(versions,list=>{
            if (previous.result) recovery.put([{time:Date.now(),bytes:previous.result,names:oldNames.result},
                ...(list||[])].slice(0,10),key);
            else recovery.delete(key);
        });
        after(saves,count=>recovery.put((count||0)+1,"saves"));
        return [overwrite?disk.put(bytes,name):disk.add(bytes,name),saves];
    }).then(([,count])=> (count||0)+1);
}

function updateRecent(meta,after,name){
    after(meta.get("recent"),list=>meta.put([name,...(list||[]).filter(n=>n!==name)].slice(0,10),"recent"));
}
export async function remember(name){
    await transaction("Recovery","readwrite",(store,after)=>{
        updateRecent(store("Recovery"),after,name);
        return [];
    });
}

export function snapshot(){
    let bytes;
    ProTracker().write(file=>{bytes=file.buffer;},{internal:true});
    return bytes;
}

export function captureSample({name,sample}=Tracker.getCurrentInstrument()){
    const {volume,finetune,loop,originalSampleRate,length,data} = sample;
    if (!length) throw new Error("Empty sample");
    return {name,volume,finetune,loop:{...loop},originalSampleRate,data:Array.from(data.slice(0,length))};
}
export function sampleTarget(){
    const song=Tracker.getSong(),slot=Tracker.getCurrentInstrumentIndex(),inst=Tracker.getInstrument(slot);
    const sample=inst.sample,data=sample.data,revision=sample.dataRevision;
    const metadata=()=>JSON.stringify([inst.name,sample.volume,sample.finetune,sample.length,sample.loop]);
    const original=metadata();
    return {slot,name:inst.name,valid:()=>Tracker.getSong()===song&&Tracker.getCurrentInstrumentIndex()===slot&&
        Tracker.getInstrument(slot)===inst&&inst.sample===sample&&sample.data===data&&
        sample.dataRevision===revision&&metadata()===original};
}
export async function loadSlot(sound,target,confirmation){
    if(target&&!target.valid())throw Error("Select target again");
    const i=Tracker.getCurrentInstrumentIndex(),old=Tracker.getInstrument(i);
    if((confirmation||old.sample.length||old.name)&&!await ask("Disk Op.", "Replace", confirmation||"Replace current sample?")) return false;
    if(target&&!target.valid())throw Error("Select target again");
    if(Tracker.getCurrentInstrumentIndex()!==i||Tracker.getInstrument(i)!==old)return false;
    const inst=Instrument();
    change(old,inst,value=>{
        Tracker.setInstrument(i,value);
        if(value===inst && !inst.sample.length) installSample(sound);
        else {
            EventBus.trigger(EVENT.instrumentChange,i);
            EventBus.trigger(EVENT.instrumentNameChange,i);
        }
    },confirmation?"Hot Swap":"Load sample",{instrument:i});
    return true;
}

function installSample(record){
    const instrument = Tracker.getCurrentInstrument();
    const sample = Object.assign(Sample(),record,{length:record.data.length});
    instrument.name = record.name;
    instrument.samples[Math.max(0,instrument.sampleIndex)] = instrument.sample = sample;
    instrument.setFineTune(sample.finetune);
    const slot = Tracker.getCurrentInstrumentIndex();
    EventBus.trigger(EVENT.instrumentChange,slot);
    EventBus.trigger(EVENT.instrumentNameChange,slot);
}

function encode(buffer){
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(binary);
}
export function validNames(next){
    return Array.isArray(next)&&next.length<=100&&next.every(v=>v==null||typeof v==="string"&&v.length<=32);
}
export function validPresets(next){
    return Array.isArray(next)&&next.length<=4096&&next.every(e=>typeof e?.disk==="string"&&/^ST-[0-9A-F]{2}$/.test(e.disk)&&
        (typeof e.key==="string" || Array.isArray(e.key)&&e.key.length===2&&e.key.every(k=>typeof k==="string")));
}
export async function addPresetDisk(disk,records){
    if(!records.length) throw Error("No supported samples on disk");
    const additions=records.map(([name])=>({disk,key:[disk,name]}));
    await transaction(["Samples","Recovery"],"readwrite",(store,after)=>{
        const meta=store("Recovery"),samples=store("Samples");
        after(meta.get("presets"),list=>{
            const next=(list||[]).concat(additions);
            if(!validPresets(next))throw Error("Too many presets");
            meta.put(next,"presets");
        });
        samples.add(true,[disk]);
        for(const [name,sample] of records)samples.add(sample,[disk,name]);
        return [];
    });
}
export const riffKeys=()=>access("Recovery","readonly",s=>s.getAllKeys(IDBKeyRange.bound("riff:","riff;",false,true)));
export function renameRiff(from,to){
    return transaction(["Recovery"],"readwrite",(store,after)=>{
        const s=store("Recovery");
        after(s.get(from),riff=>{
            if(!riff)throw Error("Riff unavailable.");
            s.add(riff,to);
            s.delete(from);
        });
        return [];
    });
}
function validateRiff([key,r]){
    check(typeof key==="string"&&key.startsWith("riff:")&&key.length>5&&r.version===1&&
        typeof r.category==="string"&&Array.isArray(r.rows)&&integer(r.rows.length,1,64));
    const width=r.rows[0].length;
    check(integer(width,1,4)&&r.rows.every(row=>Array.isArray(row)&&row.length===width&&row.every(n=>
        integer(n.instrument??0,0,31)&&integer(n.period??0,0,4095)&&integer(n.effect??0,0,15)&&integer(n.param??0,0,255))));
    for(const [id,s] of Object.entries(r.samples)){
        check(integer(+id,1,31)&&String(+id)===id&&s.data.length<=131070);
        r.samples[id]=validateSample(s);
    }
}
function sampleIds(keys){
    return new Set(keys.filter(k=>typeof k==="string"||k.length===2).map(k=>JSON.stringify(k)));
}
export async function backup(){
    // Freeze metadata and sample data in the same view, even across tabs.
    const [mods,bytes,samples,sounds,presets,nameKeys,names,keys,riffs,favorites,recent] =
        await transaction([...folders,"Recovery"],"readonly",store=>{
            const meta=store("Recovery");
            const group=prefix=>{
                const range=IDBKeyRange.bound(prefix+":",prefix+";",false,true);
                return [meta.getAllKeys(range),meta.getAll(range)];
            };
            return [...folders.flatMap(folder=>[store(folder).getAllKeys(),store(folder).getAll()]),
                meta.get("presets"),...group("names"),...group("riff"),meta.get("favorites"),meta.get("recent")];
        });
    const titles=new Map(nameKeys.map((key,i)=>[key,names[i]]));
    const ids=sampleIds(samples);
    const archive = {
        format:samples.some(Array.isArray)?"Triumph-2":"Triumph-1", stereo:SETTINGS.stereoSeparation, octave:Input.getCurrentOctave(),
        pt23Loops:SETTINGS.pt23Loops, fourthOctave:SETTINGS.fourthOctave,
        patternNames:mods.map(name=>titles.get("names:"+name)||[]),
        presets:presets||[],
        favorites:(favorites||[]).filter(id=>ids.has(id)),
        recent:(recent||[]).filter(name=>mods.includes(name)),
        Riffs:keys.map((key,i)=>[key,riffs[i]]),
        Modules:mods.map((key,i)=>[key,encode(bytes[i])]),
        Samples:samples.map((key,i)=>[key,sounds[i]])
    };
    return new Blob([JSON.stringify(archive)],{type:"application/json"});
}

const integer = (v,min,max)=>Number.isInteger(v) && v>=min && v<=max;
function check(ok){
    if (!ok) throw new Error("Invalid Triumph backup");
}
export function validateSample(s){
    const {data,loop} = s;
    // Old MODs can carry a stale start offset on a zero/one-word no-loop marker.
    // It is never played and must not make the whole disk unrestorable.
    const unused=loop.enabled===false && loop.length<=2;
    check(typeof s.name==="string" && integer(s.volume,0,64) && integer(s.finetune,-8,7) &&
        Array.isArray(data) && data.length && data.every(Number.isFinite) &&
        Number.isFinite(s.originalSampleRate) && typeof loop.enabled==="boolean" &&
        integer(loop.start,0,unused?131070:data.length) && integer(loop.length,0,Math.max(2,data.length)) &&
        (!loop.enabled || (loop.length>0 && loop.start+loop.length<=data.length)));
    return {name:s.name,volume:s.volume,finetune:s.finetune,originalSampleRate:s.originalSampleRate,
        data,loop:{enabled:loop.enabled,start:unused&&loop.start>data.length?0:loop.start,length:loop.length,type:loop.type,
            ...(unused && !loop.length && loop.modZeroLength===true?{modZeroLength:true}:{})}};
}

export async function restore(file){
    const archive = JSON.parse(await file.text());
    check(["Triumph-1","Triumph-2"].includes(archive.format) && Object.values(STEREOSEPARATION).includes(archive.stereo)
        && (archive.fourthOctave===undefined || typeof archive.fourthOctave==="boolean")
        && integer(archive.octave,1,archive.fourthOctave?4:3) && (archive.pt23Loops===undefined || typeof archive.pt23Loops==="boolean"));
    const drawers=new Set(), used=new Set();
    for (const folder of folders) {
        check(Array.isArray(archive[folder]));
        for (const entry of archive[folder]) {
            check(Array.isArray(entry));
            const key=entry[0];
            if (folder==="Samples" && Array.isArray(key)){
                check(archive.format==="Triumph-2" && validDrawer(key[0]));
                if (key.length===1){
                    check(entry[1]===true);
                    drawers.add(key[0]);
                    continue;
                }
                check(key.length===2 && typeof key[1]==="string" && key[1].trim());
                used.add(key[0]);
            } else check(typeof key==="string" && key.trim());
            if (folder==="Samples") entry[1]=validateSample(entry[1]);
            else {
                const bytes = Uint8Array.from(atob(entry[1]),c=>c.charCodeAt(0)).buffer;
                const stream = new BinaryStream(bytes,true);
                // Mod Archive copies valid 15-instrument files byte for byte.
                const channels=modChannels(signature(bytes));
                check(channels===4 || (!channels && oldLayout(bytes)));
                ProTracker().validate(stream);
                entry[1]=bytes;
            }
        }
    }
    for (const name of used) check(drawers.has(name));
    if(archive.patternNames!==undefined) check(Array.isArray(archive.patternNames)&&archive.patternNames.length===archive.Modules.length&&archive.patternNames.every(validNames));
    if(archive.presets!==undefined) check(validPresets(archive.presets));
    if(archive.favorites!==undefined){
        const ids=sampleIds(archive.Samples.map(([key])=>key));
        check(Array.isArray(archive.favorites) && archive.favorites.every(id=>ids.has(id)));
    }
    if(archive.recent!==undefined){
        const names=new Set(archive.Modules.map(([key])=>key));
        check(Array.isArray(archive.recent) && archive.recent.length<=10 && archive.recent.every(name=>names.has(name)));
    }
    if(archive.Riffs!==undefined){
        check(Array.isArray(archive.Riffs));
        archive.Riffs.forEach(validateRiff);
    }
    if (!await ask("Disk Op.", "Restore", "Replace all saved Modules, Samples"+(archive.Riffs?", Riffs":"")+" and Classic settings with this backup?")) return false;
    await transaction([...folders,"Recovery"],"readwrite",store=>{
        const recovery=store("Recovery");
        recovery.delete(IDBKeyRange.bound("history:","history;",false,true));
        recovery.delete(IDBKeyRange.bound("names:","names;",false,true));
        if(archive.Riffs){
            recovery.delete(IDBKeyRange.bound("riff:","riff;",false,true));
            for(const [key,riff] of archive.Riffs)recovery.add(riff,key);
        }
        recovery.put(archive.presets||[],"presets");
        archive.Modules.forEach(([name],i)=>recovery.put(archive.patternNames?.[i]||[],"names:"+name));
        recovery.put(archive.favorites||[],"favorites");
        recovery.put(archive.recent||[],"recent");
        recovery.delete("saves");
        for (const folder of folders) {
            store(folder).clear();
            for (const [key,value] of archive[folder]) store(folder).add(value,key);
        }
        return [];
    });
    Audio.setStereoSeparation(archive.stereo);
    SETTINGS.fourthOctave=archive.fourthOctave??false;
    Input.setCurrentOctave(archive.octave);
    SETTINGS.pt23Loops=archive.pt23Loops??false;
    Settings.saveSettings();
    return true;
}

export function enableRecovery(status,emptySong){
    let timer,deadline,worker,busy=false,revision=0;
    let background=typeof Worker!=="undefined";
    function cancel(){
        clearTimeout(timer);
        timer=deadline=undefined;
        busy=false;
        revision++;
    }
    function failed(){status("Recovery failed - export MOD");}
    let pendingPosition;
    function capturePosition(){
        return {patternNames:[...(Tracker.getSong().patternNames||[])],pos:Tracker.getCurrentSongPosition(),row:Tracker.getCurrentPatternPos(),
            cursor:structuredClone(Editor.getCurrentCursorPosition()),slot:Tracker.getCurrentInstrumentIndex()};
    }
    function store(buffer,position=capturePosition()){
        transaction(["Recovery"],"readwrite",store=>[
            store("Recovery").put(buffer,"latest"),store("Recovery").put(position,"position")
        ]).catch(failed);
    }
    function fallback(event){
        event?.preventDefault();
        worker?.terminate();
        worker=undefined;
        background=false;
        if (busy) save(true);
    }
    function save(flush=false){
        if (!timer && !busy) return;
        cancel();
        if (Tracker.inFTMode() || Tracker.getTrackCount()!==4 || !Tracker.getSong() || emptySong()) return;
        // When leaving the page there may be no further worker messages.
        if (flush || !background){
            try { store(snapshot()); } catch { failed(); }
            return;
        }
        busy=true;
        try {
            if (!worker){
                worker=new Worker(new URL("./recoveryWorker.js",import.meta.url),{type:"module"});
                worker.onmessage=({data})=>{
                    if (data.id!==revision) return;
                    busy=false;
                    store(data.buffer,pendingPosition);
                };
                worker.onerror=worker.onmessageerror=fallback;
            }
            const {buffer,offset,samples,tail}=ProTracker().write(null,{internal:true,deferPCM:true});
            // Never transfer a live sample. Double precision preserves rounding
            // for normalized/edited samples near an 8-bit quantization boundary.
            const pcm=samples.filter(s=>s?.length).map(({data,length})=>{
                const copy=new Float64Array(length);
                copy.set(data.length===length ? data : data.slice(0,length));
                return {data:copy,length};
            });
            pendingPosition=capturePosition();
            worker.postMessage({id:revision,buffer,offset,tail,samples:pcm},[buffer,...pcm.map(s=>s.data.buffer)]);
        } catch { fallback(); }
    }
    function schedule(){
        // Prefer a gap in playing, but keep a checkpoint during long sessions.
        const now=performance.now();
        deadline??=now+5000;
        if (timer && now>=deadline) return;
        clearTimeout(timer);
        timer=setTimeout(save,Math.min(1500,Math.max(0,deadline-now)));
    }
    EventBus.on(EVENT.songLoaded,cancel);
    for (const event of [EVENT.songPropertyChange,EVENT.patternChange,EVENT.patternTableChange,
        EVENT.instrumentChange,EVENT.instrumentNameChange,EVENT.samplePropertyChange,EVENT.commandUndo,EVENT.commandRedo]){
        EventBus.on(event,schedule);
    }
    EventBus.on(EVENT.pianoNoteOn,()=>{if (timer) schedule();});
    document.addEventListener("visibilitychange",()=>{if (document.hidden) save(true);});
    window.addEventListener("pagehide",()=>save(true));
}
