import {input as requestText, ask, inform} from "./requester.js";
import {modLayout,signature} from "../fileformats/modLayout.js";
import {unpackFileData} from "../fileformats/packedFile.js";
import {classicTools} from "./classicTools.js";
import {renderFrame} from "../audio/renderFrame.js";
import {classicArchive} from "./classicArchive.js";
import {classicExtract} from "./classicExtract.js";
import * as library from "./classicLibrary.js";
import Audio from "../audio.js";
import {SAMPLETYPE, FILETYPE, SETTINGS, STEREOSEPARATION} from "../enum.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Detector from "../fileformats/detect.js";
import {BinaryStream, saveFile} from "../filesystem.js";
import {isPacked,packPP20,unpackPP20} from "../fileformats/pp20.js";
import Instrument from "../models/instrument.js";
import EventBus from "../eventBus.js";
import {EVENT} from "../enum.js";
import {sampleBlob} from "./sampleExport.js";

export function classicDisk(root, status, emptySong) {
    const dialog = document.createElement("dialog");
    dialog.id = "classic-disk";
    dialog.innerHTML = `<div class="disk-body"><div class="disk-library">
        <h2>Disk Op. &nbsp; DH0:<span id="folder"></span></h2>
        <div class="pair"><button id="modules">Modules</button><button id="samples">Samples</button></div>
        <div id="sample-library">
            <div class="drawer-row">
                <select id="drawer" aria-label="Sample drawer"></select>
                <button id="new-drawer">New dir</button><button id="del-drawer">Del dir</button>
            </div>
            <div class="drawer-row">
                <input id="find-smp" type="search" placeholder="Find sample" aria-label="Find sample">
                <button id="add-files" title="Add files to this drawer without changing the song">Add files</button>
                <button id="hot-swap">Hot Swap</button>
                <button id="auto-listen" aria-pressed="false" title="Listen on selection">Auto</button>
            </div>
        </div>
        <select id="files" aria-label="Local files" size="5"></select>
        <div id="module-fields">
            <select id="load-bank" aria-label="Load samples"><option>All samples</option><option>NoSamples / Empty</option><option>NoSamples / Keep bank</option></select>
            <label>Module<input id="mod-name" aria-label="Module filename"></label>
        </div>
        <div id="sample-fields">
            <div class="drawer-row" id="move-row" hidden>
                <select id="target-dir" aria-label="Move sample to"></select>
                <button id="move-ok">Move here</button><button id="move-cancel">Cancel</button>
            </div>
            <label><span id="slot-name"></span><input id="smp-name" aria-label="Sample filename"></label>
        </div>
        <div class="pair"><button id="local-load">Load</button><button id="local-save">Save</button>
            <button id="extract-local" title="Browse instruments in the selected MOD">Extract</button><button id="listen">Listen</button><button id="move-smp">Move</button><button id="erase">Delete</button>
            <button id="rename-file" title="Edit filename above, then click Rename">Rename</button><button id="pack-pp">Pack PP20</button></div>
        </div><div class="disk-device">
        <h2>Device</h2>
        <div id="mod-device" class="pair"><button id="open-mod">Import MOD</button><button id="save-mod">Export MOD</button>
            <button id="amiga-mod" title="Export as mod.name for ProTracker 2.3D">Amiga MOD</button></div>
        <div id="wav-device" class="pair">
            <select id="wav-mix" aria-label="Song stereo mix"><option value="amiga">Amiga stereo</option>
                <option value="modern">Modern stereo</option></select>
            <select id="song-format" aria-label="Song format">
                <option value="wav">WAV</option><option value="flac">FLAC</option>
                <option value="m4a">M4A</option><option value="mp3">MP3</option>
            </select>
            <button id="save-wav" title="Render the whole song in stereo">Export WAV</button>
        </div>
        <div id="smp-device" class="pair"><button id="open-smp">Import SMP</button><button id="save-smp">Export SMP</button>
            <select id="format" aria-label="Sample format"><option>IFF</option><option>RAW</option><option>WAV 8</option><option>WAV 16</option></select></div>
        <div class="pair"><button id="triumph-bank">TR0: Triumph</button><button id="mod-archive">Mod Archive</button></div>
        <button id="extract-file">Samples from MOD...</button>
        <div class="pair"><button id="backup">Backup</button><button id="restore">Restore</button>
            <button id="recover" title="Open the last automatic snapshot">Recover</button></div>
        </div></div>
        <div class="disk-footer"><p id="disk-status" role="status"></p>
        <button id="exit-disk">Close</button></div>`;
    root.append(dialog);
    const $ = selector => dialog.querySelector(selector);
    const formats = [SAMPLETYPE.IFF_8SVX,SAMPLETYPE.RAW_8BIT,SAMPLETYPE.RIFF_8BIT,SAMPLETYPE.RIFF_16BIT];
    const ext = () => ["iff","raw","wav","wav"][$("#format").selectedIndex];
    const files = $("#files");
    const directories=$("#drawer"), search=$("#find-smp"), target=$("#target-dir");
    let drawer="", names=[];
    const key=name=>isSample()?library.sampleKey(drawer,name):name;
    const path=()=>folder+(isSample() && drawer?"/"+drawer:"");
    let folder, preview, revision=0, listing=0;
    const isSample = ()=>folder==="Samples";
    const field = ()=>$(isSample()?"#smp-name":"#mod-name");
    const message = text=>$("#disk-status").textContent=text;
    const extract=classicExtract(dialog,playPreview,stopPreview,({destination,name})=>{
        drawer=destination;
        change("Samples",name,"Copied "+name).catch(report);
    });
    function stopPreview(){
        revision++;
        preview?.stop();
        preview=undefined;
        $("#listen").ariaPressed=$("#mod-listen").ariaPressed="false";
    }
    const songFormat=$("#song-format");
    const exportLabel=()=>$("#save-wav").textContent="Export "+songFormat.value.toUpperCase();
    songFormat.onchange=exportLabel;
    let renderer;
    function cancelRender(){
        renderer?.cancel();
        renderer=null;
        exportLabel();
        songFormat.disabled=$("#wav-mix").disabled=false;
    }
    dialog.onclose=()=>{stopPreview();cancelRender();};
    library.enableRecovery(status,emptySong);
    function report(error){
        (dialog.open?message:status)(error.name==="QuotaExceededError" ? "Disk full. Use Export to keep a copy." :
            error.name==="ConstraintError" ? "Name in use. Try again." :
            error.message || "Local disk unavailable. Use Export.");
    }
    function action(id,fn){
        $(id).onclick=async()=>{
            stopPreview();
            try { await fn(); } catch(error){ report(error); }
        };
    }
    function selection(){
        stopPreview();
        for (const id of ["#local-load","#listen","#erase","#rename-file","#extract-local"]) $(id).disabled=!files.value;
        $("#move-row").hidden=true;
        $("#move-smp").disabled=!files.value || directories.length<2;
        if (files.value) field().value=files.value;
    }
    function display(selected="",notice=""){
        const query=isSample()?search.value.trim().toLowerCase():"";
        files.replaceChildren();
        for (const name of names) if (name.toLowerCase().includes(query)) files.add(new Option(name,name));
        files.value=selected;
        selection();
        message(notice || (files.length ? files.length+(files.length===1?" file":" files")+" on local disk" :
            query ? "No matching samples." : isSample() ? "Empty drawer. Save here or import a file." :
                "Empty DH0. Use Import MOD for a file on your device."));
    }
    async function refresh(selected="",notice=""){
        const current=folder;
        names=[];
        files.replaceChildren();
        selection();
        const token=++listing;
        message("Reading DH0: ...");
        const keys=await library.list(current);
        if (current!==folder || token!==listing) return;
        if (isSample()){
            directories.replaceChildren(new Option("Samples/",""));
            for (const k of keys) if (Array.isArray(k) && k.length===1) directories.add(new Option(k[0]+"/",k[0]));
            directories.value=drawer;
            drawer=directories.value;
            if (!drawer) directories.value="";
            names=drawer ? keys.filter(k=>Array.isArray(k) && k.length===2 && k[0]===drawer).map(k=>k[1])
                : keys.filter(k=>typeof k==="string");
            $("#del-drawer").disabled=!drawer || !!names.length;
            if (selected) search.value="";
            names.sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
        } else names=keys;
        display(selected,notice);
    }
    function browse(name,notice){
        drawer=name;
        search.value="";
        return refresh("",notice);
    }
    search.oninput=()=>display(files.value);
    directories.onchange=()=>browse(directories.value).catch(report);
    action("#new-drawer",async()=>{
        const name=(await requestText("Disk Op.", "Create", "New drawer in DH0:Samples"))?.trim();
        if (!name) return;
        await library.createDrawer(name);
        await browse(name);
    });
    action("#del-drawer",async()=>{
        if (!drawer || !await ask("Disk Op.", "Delete", "Delete empty drawer "+drawer+"?")) return;
        await library.deleteDrawer(drawer);
        await browse("");
    });
    action("#move-smp",()=>{
        target.replaceChildren(...Array.from(directories.options).filter(o=>o.value!==drawer)
            .map(o=>new Option(o.text,o.value)));
        $("#move-row").hidden=false;
        target.focus();
    });
    action("#move-cancel",()=>$("#move-row").hidden=true);
    action("#move-ok",async()=>{
        const name=files.value, destination=target.value;
        await library.moveSample(key(name),library.sampleKey(destination,name));
        await refresh("","Moved "+name+" to Samples/"+destination);
    });
    action("#add-files",()=>{
        const picker=document.createElement("input");
        picker.type="file";
        picker.multiple=true;
        picker.accept=".raw,.sample,.iff,.8svx,.wav,.pp";
        const destination=drawer;
        picker.onchange=async()=>{
            $("#add-files").disabled=$("#restore").disabled=$("#backup").disabled=true;
            let added=0,skipped=0,reason="";
            for (const file of picker.files){
                if (isSample() && destination===drawer) message("Adding "+(added+skipped+1)+"/"+picker.files.length+" "+file.name);
                try {
                    if(await library.addFile(destination,await unpackFile(file)))added++;
                    else skipped++;
                } catch(error){
                    skipped++;
                    reason=file.name+" - "+(error.name==="ConstraintError"?"Name in use":error.message);
                }
            }
            $("#add-files").disabled=$("#restore").disabled=$("#backup").disabled=false;
            if (isSample() && destination===drawer){
                search.value="";
                await refresh("","Added "+added+(skipped?" / Skipped "+skipped+". "+reason:"")).catch(report);
            }
        };
        picker.click();
    });
    action("#hot-swap",()=>{
        stopPreview();
        root.dispatchEvent(new CustomEvent("musician",{detail:{name:"Hot Swap",source:"DH0",key:JSON.stringify(key(files.value))}}));
    });
    action("#auto-listen",()=>{
        const toggle=$("#auto-listen");
        toggle.ariaPressed=String(toggle.ariaPressed!=="true");
        if (toggle.ariaPressed==="true" && files.value) return listen();
    });
    function change(next,selected,notice){
        if (renderer) cancelRender();
        folder=next;
        $("#extract-local").hidden=isSample();
        search.value="";
        $("#sample-library").hidden=$("#move-smp").hidden=!isSample();
        $("#folder").textContent=folder;
        $("#samples").setAttribute("aria-pressed",isSample());
        $("#modules").setAttribute("aria-pressed",!isSample());
        $("#listen").hidden=$("#sample-fields").hidden=$("#smp-device").hidden=!isSample();
        $("#module-fields").hidden=$("#mod-device").hidden=$("#wav-device").hidden=isSample();
        $("#local-save").disabled=isSample() && $("#save-smp").disabled;
        return refresh(selected,notice);
    }
    function open(next="Modules") {
        $("#load-bank").selectedIndex=0;
        const song = Tracker.getSong();
        $("#mod-name").value = song.filename || (song.title.trim() || "untitled")+".mod";
        $("#smp-name").value = Tracker.getCurrentInstrument().name || "sample";
        $("#slot-name").textContent = "Sample "+Tracker.getCurrentInstrumentIndex().toString(16).padStart(2,"0").toUpperCase();
        $("#save-smp").disabled = !Tracker.getCurrentInstrument().sample.length;
        $("#wav-mix").value=SETTINGS.stereoSeparation===STEREOSEPARATION.FULL?"amiga":"modern";
        change(next).catch(report);
        dialog.showModal();
        $("#exit-disk").focus({preventScroll:true});
        dialog.scrollTop=0;
    }
    files.onchange=()=>{
        selection();
        if (isSample() && files.value && $("#auto-listen").ariaPressed==="true") listen().catch(report);
    };
    files.onkeydown=e=>{
        if (!isSample() || !files.value) return;
        if (e.code==="Space" || e.code==="Enter"){
            e.preventDefault();
            if (!e.repeat) $(e.code==="Space"?"#listen":"#local-load").click();
        }
    };
    files.ondblclick=()=>$("#local-load").click();
    action("#modules",()=>change("Modules"));
    action("#samples",()=>change("Samples"));
    action("#local-save",async()=>{
        let name=field().value.trim();
        if (!name) return message("Enter a filename.");
        if (!isSample() && !/^mod\.|\.mod$/i.test(name)) name+=".mod";
        const current=folder, destination=key(name), location=path();
        const data=isSample()?library.captureSample():library.snapshot();
        const exists=await library.read(current,destination)!==undefined;
        if (exists && !await ask("Disk Op.", "Overwrite", "Overwrite DH0:"+location+"/"+name+"?")) return;
        if(current==="Modules"){
            const count=await library.saveModule(name,data,exists);
            if(count%20===0) await inform("Disk Op.", "20 saves since the last reminder. Back up DH0: via Disk Op.");
        }else await library.write(current,destination,data,exists);
        root.dispatchEvent(new Event("diskactivity"));
        if (location===path()) await refresh(name,"Saved "+name);
    });
    action("#rename-file",async()=>{
        let name=field().value.trim();
        if(!isSample() && name && !/^mod\.|\.mod$/i.test(name)) name+=".mod";
        const old=files.value,current=folder;
        if(!name || old===name) return message("Change the filename above first.");
        await library.rename(current,key(old),key(name));
        if(current==="Modules" && Tracker.getSong().filename===old) Tracker.getSong().filename=name;
        await refresh(name,"Renamed "+old);
    });
    action("#pack-pp",async()=>{
        const sample=isSample(),name=field().value.trim()||"untitled";
        const blob=sample?await sampleBlob(Tracker.getCurrentInstrument(),SAMPLETYPE.RAW_8BIT):new Blob([library.snapshot()]);
        if(!blob) return;
        const packed=packPP20(await blob.arrayBuffer());
        saveFile(new Blob([packed],{type:"application/octet-stream"}),name+(sample?".raw":/^mod\.|\.mod$/i.test(name)?"":".mod")+".pp");
        message("PP20 / "+blob.size+" to "+packed.length+" bytes");
    });
    async function loadSong(bytes,name,mode){
        const bank=mode===2?Tracker.getInstruments().slice():null;
        if(!await Tracker.processFile(bytes,name,"")) return false;
        if(mode){
            for(let i=1;i<=31;i++){
                const inst=bank?.[i]||Instrument();
                if(!bank) inst.name=Tracker.getInstrument(i)?.name||"";
                Tracker.setInstrument(i,inst);
            }
            const slot=Tracker.getCurrentInstrumentIndex();
            EventBus.trigger(EVENT.instrumentChange,slot);
            EventBus.trigger(EVENT.instrumentNameChange,slot);
        }
        return true;
    }
    action("#erase",async()=>{
        const name=files.value;
        if (await ask("Disk Op.", "Delete", "Delete "+name+" from DH0:?")){
            await library.remove(folder,key(name));
            await refresh("","Deleted "+name);
        }
    });
    async function load(current,name){
        const [record,meta]=current==="Samples"?[await library.read(current,key(name))]:await library.readSong(current,name);
        if (!record) return message(current==="Recovery"?"No recovery copy yet.":"File unavailable.");
        if (current==="Samples"){
            if(!await library.loadSlot(record,library.sampleTarget()))return;
            dialog.close();
        } else {
            if (!await ask("Disk Op.", "Load", "Replace the current song? Save any changes first.")) return;
            dialog.close();
            if (!await loadSong(record,current==="Recovery"?"Recovered.mod":name,current==="Modules"?$("#load-bank").selectedIndex:0)) return;
            const loaded=Tracker.getSong();
            loaded.patternNames=(current==="Modules"?meta:meta?.patternNames)||[];
            if(current==="Modules") await library.remember(name);
        }
        root.dispatchEvent(new Event("diskactivity"));
        status("Loaded "+name);
    }
    action("#local-load",()=>load(folder,files.value));
    action("#extract-local",async()=>{
        const name=files.value;
        const buffer=await library.read("Modules",name);
        if (!buffer) return message("Module unavailable.");
        await extract(buffer,name,drawer);
    });
    action("#mod-archive",classicArchive(dialog,{
        extract:(bytes,name)=>extract(bytes,name,drawer),
        async copy(bytes,name){
            if(await library.read("Modules",name)) throw new Error("Already on DH0: "+name);
            await library.write("Modules",name,bytes);
            await library.remember(name);
            root.dispatchEvent(new Event("diskactivity"));
            await change("Modules",name,"Saved "+name);
        },
        load:(bytes,name)=>importFile(new File([bytes],name),FILETYPE.module)
    }));
    action("#triumph-bank",async()=>{
        const button=$("#triumph-bank");
        button.disabled=true;
        button.textContent="Loading...";
        try {await extract(null,"Triumph",drawer);}
        finally {button.disabled=false;button.textContent="TR0: Triumph";}
    });
    action("#extract-file",()=>{
        const input=document.createElement("input");
        input.type="file";
        input.onchange=async()=>{
            const file=input.files[0];
            if (!file) return;
            try { await extract(await file.arrayBuffer(),file.name,drawer); }
            catch(error){report(error);}
        };
        input.click();
    });
    action("#recover",()=>load("Recovery","latest"));
    action("#listen",listen);
    async function listen(){
        const token=revision;
        Audio.checkState();
        const sound=await library.read(folder,key(files.value));
        if (token!==revision || !dialog.open) return;
        if (!sound) return message("Sample unavailable.");
        message(sound.data.length+" bytes / Vol "+sound.volume+" / Fine "+sound.finetune+
            (sound.loop.enabled?" / Loop "+sound.loop.start+" + "+sound.loop.length:""));
        playPreview(sound,$("#listen"));
    }
    function playPreview(sound,button,pitch=0,recordRate=0){
        stopPreview();
        Audio.checkState();
        const ctx=Audio.context;
        const source=ctx.createBufferSource();
        source.buffer=ctx.createBuffer(1,sound.data.length,recordRate||8287);
        source.buffer.getChannelData(0).set(sound.data);
        source.playbackRate.value=2**(sound.finetune/96+pitch/12);
        if (sound.loop.enabled) {
            source.loop=true;
            source.loopStart=sound.loop.start/8287;
            source.loopEnd=(sound.loop.start+sound.loop.length)/8287;
        }
        const gain=ctx.createGain();
        gain.gain.value=sound.volume/64;
        source.connect(gain).connect(ctx.destination);
        preview=source;
        button.ariaPressed="true";
        source.onended=()=>{
            if (source===preview){
                preview=undefined;
                button.ariaPressed="false";
            }
        };
        source.start();
        if(!recordRate) source.stop(ctx.currentTime+2);
    }
    action("#backup",async()=>{saveFile(await library.backup(),"Triumph-DH0.json");await library.write("Recovery","saves",0,true);});
    action("#restore",()=>{
        const input=document.createElement("input");
        input.type="file";
        input.accept=".json";
        input.onchange=async()=>{
            try {
                if (await library.restore(input.files[0])) await browse("","Library restored.");
            } catch(error){report(error);}
        };
        input.click();
    });
    async function unpackFile(file){
        if(!isPacked(new Uint8Array(await file.slice(0,4).arrayBuffer()))) return file;
        const bytes=unpackPP20(new Uint8Array(await file.arrayBuffer()));
        return new File([bytes],file.name.replace(/\.pp$/i,""));
    }
    async function importFile(file, expected) {
        if (!file) return;
        file=await unpackFile(file);
        let bytes=await file.arrayBuffer(),name=file.name;
        let type = Detector.detect(new BinaryStream(bytes,true),name);
        const archive=type.name==="ZIP" || type.name==="GZIP";
        if(archive){
            ({data:bytes,name}=await unpackFileData(bytes,name,type.name));
            type=Detector.detect(new BinaryStream(bytes,true),name);
            if(!type.isMod && !type.isSample)throw Error("Choose a MOD or sample from the archive.");
        }
        if(type.name==="UNSUPPORTED" && (/^mod\.|\.mod$/i.test(name)||signature(bytes)==="FLT8")){
            return await inform("Disk Op.", signature(bytes)==="FLT8"?"FLT8 / paired patterns unsupported":"Unknown or damaged MOD. See MOD Doctor.");
        }
        const layout=type.name==="PROTRACKER" ? modLayout(bytes) : null;
        if(layout){
            try{type.loader().validate(new BinaryStream(layout.buffer,true));}
            catch(error){throw Error(error.message+" / MOD Doctor");}
        }
        const modFromSample = expected === FILETYPE.sample && type.name === "PROTRACKER";
        if (expected === FILETYPE.module && type.name !== "PROTRACKER") return await inform("Disk Op.", "Choose a MOD file.");
        if (expected === FILETYPE.sample && !modFromSample && type.type !== FILETYPE.sample) return await inform("Disk Op.", "Choose a sample file.");
        const info=layout ? [...layout.warnings, ...(layout.channels===4?[]:[layout.channels+" channels / opens in Advanced"])].join("\n") : "";
        if (type.isMod && !await ask("Disk Op.", "Load", (info?info+"\n":"")+(modFromSample
            ? name+" is a MOD. Load the whole song instead of a sample? Unsaved changes to the current song will be lost."
            : (archive?name+"\n":"")+"Replace the current song? Save any changes first."))) return;
        if (type.isSample && Tracker.getCurrentInstrument().sample.length &&
            !await ask("Disk Op.", "Replace", "Replace the sample in the current slot?")) return;
        const mode=dialog.open && !isSample() && type.name==="PROTRACKER"?$("#load-bank").selectedIndex:0;
        // Keep Disk Op. available if the RAW/trim requester is cancelled.
        if (!type.isSample) dialog.close();
        const loaded = await loadSong(bytes,name,mode);
        if(!loaded)return;
        if(type.isSample)dialog.close();
        root.dispatchEvent(new Event("diskactivity"));
        status("Loaded "+file.name);
    }
    function pick(type){
        const input = document.createElement("input");
        input.type="file";
        input.onchange=()=>importFile(input.files[0],type).catch(report);
        input.click();
    }
    $("#open-mod").onclick=()=>pick(FILETYPE.module);
    $("#open-smp").onclick=()=>pick(FILETYPE.sample);
    $("#exit-disk").onclick=()=>dialog.close();
    $("#amiga-mod").onclick=async()=>{
        const stem=$("#mod-name").value.trim().replace(/^mod\.|\.mod$/gi,"")
            .replace(/[^a-zA-Z0-9._ -]/g,"_").slice(0,26).trim();
        if(await Editor.save("mod."+(stem || "untitled"),"local"))dialog.close();
    };
    action("#save-wav",async()=>{
        const format=songFormat.value, label=format.toUpperCase();
        if (renderer){
            cancelRender();
            return message(label+" export cancelled.");
        }
        const name=$("#mod-name").value.trim().replace(/^mod\.|\.(mod|wav|flac|mp3|m4a)$/gi,"") || "untitled";
        const options={format,pt23Loops:SETTINGS.pt23Loops,buffer:library.snapshot(),modern:$("#wav-mix").value==="modern",
            ...Tracker.getInitialTempo()};
        $("#save-wav").textContent="Cancel "+label;
        songFormat.disabled=$("#wav-mix").disabled=true;
        message("Preparing "+label+" ...");
        const active=()=>renderer===job && dialog.open;
        const job=renderFrame(options,text=>{if (active()) message(text);});
        renderer=job;
        try {
            const blob=await job.result;
            if (!active()) return;
            const filename=name+"."+format;
            saveFile(blob,filename);
            const quality=format==="m4a"?"AAC 192 kbps":format==="mp3"?"192 kbps":"16 bit";
            message("Exported "+filename+" / 44.1 kHz / "+quality);
        } catch(error){
            if (active()) report(error);
        } finally {
            if (renderer===job) cancelRender();
        }
    });
    $("#save-mod").onclick=async()=>{
        const name = $("#mod-name").value.trim() || "untitled";
        if(!await Editor.save(/^mod\.|\.mod$/i.test(name) ? name : name+".mod","local"))return;
        dialog.close();
        root.dispatchEvent(new Event("diskactivity"));
    };
    $("#save-smp").onclick=async ()=>{
        const name = $("#smp-name").value.trim().replace(/\.(iff|8svx|raw|wav)$/i,"") || "sample";
        try {
            const blob = await sampleBlob(Tracker.getCurrentInstrument(),formats[$("#format").selectedIndex]);
            if (!blob) return;
            saveFile(blob,name+"."+ext());
            root.dispatchEvent(new Event("diskactivity"));
            dialog.close();
        } catch (error) { await inform("Disk Op.", error.message); }
    };
    const {setup,show}=classicTools(root,{dialog,status,importFile,playPreview,stopPreview,refresh});
    window.launchQueue?.setConsumer(async ({files})=>{
        if(files?.length) try{ await importFile(await files[0].getFile(),FILETYPE.module); }catch(e){report(e);}
    });
    return {open,setup,show,loadMod:()=>pick(FILETYPE.module),load:()=>pick(FILETYPE.sample),importFile};
}
