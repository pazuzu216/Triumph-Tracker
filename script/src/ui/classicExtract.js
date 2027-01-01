import {triumphBank} from "./triumphBank.js";
import ProTracker from "../fileformats/protracker.js";
import * as library from "./classicLibrary.js";

const types=["All types","Bass Drums","Snares & Claps","Hi-Hats & Cymbals","Percussion",
    "Bass","Synth & Leads","Strings & Pads","Piano & Keys","Guitars","Brass & Winds",
    "Vocals","Sound Effects","Chords & Hits","Drum Loops","Miscellaneous"];
const disks=types.map((name,i)=>i?"TR-"+String(i).padStart(2,"0")+"  "+name:name);

export function classicExtract(disk,preview,stopPreview,showSaved){
    const dialog=document.createElement("dialog");
    dialog.id="extract";
    dialog.setAttribute("aria-labelledby","extract-title");
    dialog.innerHTML=`<h2 id="extract-title">Samples from MOD</h2>
        <div id="bank-filter" hidden>
            <select id="bank-type" aria-label="Instrument type"></select>
            <div class="pair"><select id="bank-artist" aria-label="Musician"></select>
                <select id="bank-song" aria-label="Source module"></select></div>
            <input type="search" id="bank-search" placeholder="Find sample, ST-01, song..." aria-label="Search Triumph">
        </div>
        <select id="mod-sounds" aria-label="MOD instruments" size="7"></select>
        <select id="bank-source" aria-label="Instrument version" hidden></select>
        <div class="pair"><button id="mod-listen">Listen</button>
            <button id="mod-auto" aria-pressed="false">Auto</button>
            <button id="mod-stop">Stop</button></div>
        <p id="mod-info"></p>
        <label>DH0:Samples<select id="mod-drawer" aria-label="Destination drawer"></select></label>
        <label>Save as<input id="extract-name" aria-label="Library filename"></label>
        <p id="extract-status" role="status"></p>
        <div class="pair"><button id="bank-load" hidden>Load slot</button><button id="copy-sound">Copy to DH0</button><button id="extract-close">Done</button></div>`;
    disk.append(dialog);
    const $=selector=>dialog.querySelector(selector);
    const list=$("#mod-sounds"), drawer=$("#mod-drawer"), field=$("#extract-name");
    const auto=$("#mod-auto"), copy=$("#copy-sound");
    const message=text=>$("#extract-status").textContent=text;
    const type=$("#bank-type");
    disks.forEach((label,i)=>type.add(new Option(label,String(i))));
    const artist=$("#bank-artist"),song=$("#bank-song"),find=$("#bank-search");
    const versions=$("#bank-source"),load=$("#bank-load");
    let sounds=[],sound,saved,bank;
    function chooseSong(){
        song.replaceChildren(new Option("All modules",""));
        bank.songs.forEach(({title,author},i)=>{
            if(!artist.value || artist.value===author) song.add(new Option(title,i));
        });
        filter();
    }
    function filter(){
        stopPreview();
        const query=find.value.trim().toLowerCase();
        const counts=disks.map(()=>0);
        const selected=Number(type.value);
        sounds=[];
        for(const item of bank.sounds){
            const sources=item.sources.filter(s=>
                (!artist.value || bank.songs[s.song].author===artist.value) &&
                (!song.value || s.song===Number(song.value)) && s.search.includes(query));
            if(!sources.length) continue;
            counts[0]++;
            counts[item.type]++;
            if(!selected || selected===item.type) sounds.push({...item,sources});
        }
        disks.forEach((label,i)=>type.options[i].text=label+" ("+counts[i]+")");
        list.replaceChildren(...sounds.map(({sources},i)=>
            new Option(sources[0].name+" / "+sources[0].size+" B"+(sources.length>1?" / x"+sources.length:""),i)));
        $("#extract-title").textContent="TR0: Triumph / "+sounds.length+" sounds";
        list.selectedIndex=sounds.length?0:-1;
        select();
    }
    artist.onchange=chooseSong;
    type.onchange=song.onchange=find.oninput=filter;
    versions.onchange=()=>select(true);
    load.onclick=async()=>{
        stopPreview();
        if(sound && await library.loadSlot(sound)){
            saved=null;
            dialog.close();
            disk.close();
        }
    };
    function play(){
        stopPreview();
        if(!sound) return;
        try {preview(sound,$("#mod-listen"));}
        catch(error){message(error.message);}
    }
    function select(keepVersion=false){
        stopPreview();
        const item=sounds[list.selectedIndex];
        copy.disabled=load.disabled=$("#mod-listen").disabled=versions.disabled=!item;
        if(bank && !keepVersion) versions.replaceChildren(...(item?.sources||[]).map((s,i)=>new Option(s.label,i)));
        if(!item){
            sound=undefined;
            field.value=$("#mod-info").textContent="";
            return message("No matches");
        }
        sound=item.capture(item.sources?.[versions.selectedIndex]);
        field.value=bank?sound.name:item.name;
        $("#mod-info").textContent=sound.data.length+" bytes / Vol "+sound.volume+" / Fine "+sound.finetune+
            (sound.loop.enabled?" / Loop "+sound.loop.start+" + "+sound.loop.length:" / No loop");
        message(bank?disks[item.type]+" / Load slot or copy":"Choose a drawer and copy the selected sound.");
        if (auto.ariaPressed==="true") play();
    }
    list.onchange=()=>select();
    list.ondblclick=play;
    list.onkeydown=e=>{
        if (e.code!=="Space" && e.code!=="Enter") return;
        e.preventDefault();
        if (!e.repeat) play();
    };
    $("#mod-listen").onclick=play;
    $("#mod-stop").onclick=stopPreview;
    auto.onclick=()=>{
        auto.ariaPressed=String(auto.ariaPressed!=="true");
        if (auto.ariaPressed==="true") play();
        else stopPreview();
    };
    copy.onclick=async()=>{
        const name=field.value.trim(),destination=drawer.value;
        if (!name) return message("Enter a filename.");
        const record=sound;
        copy.disabled=load.disabled=$("#extract-close").disabled=true;
        for(const control of [type,artist,song,find,list,versions]) control.disabled=true;
        try {
            await library.write("Samples",library.sampleKey(destination,name),record);
            saved={destination,name};
            message("Copied to DH0:Samples/"+(destination?destination+"/":"")+name);
        } catch(error){
            message(error.name==="ConstraintError"?"Name in use. Change Save as.":
                error.name==="QuotaExceededError"?"Disk full.":error.message);
        } finally {
            for(const control of [type,artist,song,find,list,versions,copy,load,$("#extract-close")]) control.disabled=false;
        }
    };
    const swap=document.createElement("button");
    swap.textContent="Hot Swap";
    swap.onclick=()=>{
        stopPreview();
        disk.closest("#classic").dispatchEvent(new CustomEvent("musician",{detail:{
            name:"Hot Swap",source:bank?"TR0":"MOD",items:sounds.map((item,i)=>({
                name:list.options[i].textContent,get:()=>item.capture(item.sources?.[i===list.selectedIndex?versions.selectedIndex:0])
            })),index:list.selectedIndex
        }}));
    };
    copy.before(swap);
    $("#extract-close").onclick=()=>dialog.close();
    dialog.oncancel=e=>{if ($("#extract-close").disabled) e.preventDefault();};
    dialog.onclose=()=>{
        stopPreview();
        sounds=[];
        sound=undefined;
        if (saved) showSaved(saved);
    };
    return async(buffer,filename,current)=>{
        const catalogue=buffer===null?await triumphBank():null;
        const entries=catalogue?[]:ProTracker().samples(buffer);
        const keys=await library.list("Samples");
        if (!disk.open || dialog.open) return;
        bank=catalogue;
        $("#bank-filter").hidden=load.hidden=versions.hidden=!bank;
        saved=undefined;
        sounds=entries;
        $("#extract-title").textContent="Samples / "+filename;
        drawer.replaceChildren(new Option("Samples/",""));
        for (const key of keys) if (Array.isArray(key) && key.length===1)
            drawer.add(new Option(key[0]+"/",key[0]));
        drawer.value=current;
        if (!drawer.value) drawer.value="";
        dialog.showModal();
        if(bank){
            type.value="0";
            find.value="";
            const authors=new Set(bank.songs.map(s=>s.author));
            artist.replaceChildren(new Option("All musicians",""),...Array.from(authors,a=>new Option(a,a)));
            chooseSong();
        }else{
            list.replaceChildren(...sounds.map(item=>new Option(item.number+"  "+item.name,item.number)));
            list.selectedIndex=0;
            select();
        }
        list.focus();
    };
}
