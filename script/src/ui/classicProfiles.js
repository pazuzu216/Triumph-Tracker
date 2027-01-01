import {read} from "./classicLibrary.js";
import Settings from "../settings.js";
import {SETTINGS,trackerUIs,EVENT,PLAYTYPE} from "../enum.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import EventBus from "../eventBus.js";

import {keys} from "./classicKeys.js";
import {cyclePads} from "./classicSetup.js";
import {block} from "./classicBlocks.js";

import {installMap} from "./classicMap.js";
import "./classicProfiles.css";

const [,sound,noise,star]=trackerUIs;
const layouts={
    [sound]:"play stop setup pattern record disk edit plst more",
    [noise]:"play stop channels pattern new setup edit plst pset patRec disk midi songRec sampler pad",
    [star]:"play stop channels pattern new setup edit plst macros patRec disk midi songRec sampler pad"
};
const labels={
    loadMod:"Load MOD",patRec:"PattRec",songRec:"SongRec",midi:"MIDI",
    macros:"Macros",generate:"Gen SMP",quant:"Quant",pad:"Pad"
};

export function profiles(root,actions,disk,status){
    const find=s=>root.querySelector(s);
    const deck=document.createElement("div");
    deck.className="deck";
    const machine=find(".machine"),channels=find(".channels"),brand=find(".brand"),plate=find(".plate");
    const rack=document.createElement("div");
    rack.className="rack";
    const strip=document.createElement("div");
    strip.className="deck-strip";
    const menu=document.createElement("div");
    menu.className="deck-menu";
    const spectrum=document.createElement("canvas");
    spectrum.width=448;spectrum.height=96;spectrum.className="nt-spectrum";
    deck.append(rack,spectrum);
    const toolbar=document.createElement("div");
    toolbar.className="deck-tools";
    const names=find(".names");
    names.before(toolbar);
    const files=document.createElement("div");
    files.className="star-files";
    toolbar.append(menu,files);
    const rowNumber=document.createElement("output");
    rowNumber.className="deck-row";
    rowNumber.title="Pattern row";
    const panelName=document.createElement("span");
    panelName.className="deck-name";
    plate.append(panelName);
    machine.after(deck);
    find(".info").before(strip);
    const fine=find('[data-step="fine"]');
    const preset=document.createElement("div");
    preset.className="preset-access";
    preset.innerHTML='<button>Preset</button><output>----</output><button aria-label="Next preset">+</button><button aria-label="Previous preset">−</button>';
    const [openPreset,nextPreset,prevPreset]=preset.querySelectorAll("button");
    openPreset.onclick=()=>actions.plst();
    async function updatePreset(delta=0){
        if(SETTINGS.trackerUI!==sound)return;
        try{
            const entries=await read("Recovery","presets")||[];
            const n=Math.max(0,Math.min(entries.length-1,(Number(root.dataset.preset)||0)+delta));
            root.dataset.preset=String(n);
            preset.querySelector("output").textContent=String(entries.length?n+1:0).padStart(4,"0");
            preset.title=entries[n]?[entries[n].disk,...[entries[n].key].flat()].join("/"):"Empty preset list";
            nextPreset.disabled=n>=entries.length-1;
            prevPreset.disabled=!n;
            if(delta)status(preset.title);
        }catch{preset.querySelector("output").textContent="----";}
    }
    nextPreset.onclick=()=>updatePreset(1);
    prevPreset.onclick=()=>updatePreset(-1);
    find("#classic-tools").addEventListener("close",()=>updatePreset());
    fine.after(preset);
    const samplerTools=find("#sampler .sample-tools");
    for(const [name,fn] of [["Resample >",()=>find('[data-smp=tools]').click()],["Chord >",()=>disk.show("Chord")]]){
        const b=document.createElement("button");
        b.textContent=name;b.className="star-sample";b.onclick=fn;
        samplerTools.append(b);
    }
    const roles=["Melody","Accompany","Bass","Percussions"];
    channels.querySelectorAll("button").forEach((el,i)=>{
        const label=document.createElement("span");
        label.textContent=roles[i];el.append(label);
    });
    const hint=document.createElement("div");
    hint.hidden=true;
    hint.className="insert-tip";
    hint.textContent="Enter  Insert row   /   Backspace  Pull up   /   Ctrl Z  Undo";
    find(".roll").before(hint);
    let poly=null,lastProfile;
    function endPoly(){
        if(poly===null)return;
        keys.multi=poly;keys.visited=0;poly=null;
    }
    EventBus.on(EVENT.songLoaded,()=>{poly=null;});
    function pad(){
        if(poly!==null) endPoly();
        else if(SETTINGS.keyboardProfile===star && SETTINGS.drumPad && !SETTINGS.padPreview){
            if(!SETTINGS.useRoute && keys.channels.length<2)return status("Select two Multi channels");
            cyclePads(true);
            poly=keys.multi;keys.multi=true;keys.visited=0;
        }else if([star,noise].includes(SETTINGS.keyboardProfile)){
            // Original order is preview, write, then sample selection.
            cyclePads(true);
        }else cyclePads();
        status(mode());
    }
    const mode=()=>poly!==null?"... Poly":SETTINGS.drumPad?SETTINGS.padPreview?". Preview":".. Write":"Pad Off";
    const extra={
        loadMod:disk.loadMod,patRec:()=>actions.record(undefined,false),songRec:()=>actions.record(undefined,true),
        pad,midi:()=>{disk.setup();find('[aria-label="MIDI"]').focus();},
        macros:()=>disk.show("Macros"),
        generate:()=>{actions.stop();root.dispatchEvent(new Event("samplegenerate"));},
        quant:()=>step(1)
    };
    function step(delta){
        const list=[0,1,2,3,4,5,6,7,8,9,16];
        SETTINGS.editStep=list[(list.indexOf(SETTINGS.editStep)+list.length+delta)%list.length];
        Settings.saveSettings();
    }
    const more=document.createElement("button");
    more.dataset.deck="more";
    function showTools(open){
        const starPanel=SETTINGS.trackerUI===star;
        toolbar.hidden=!starPanel&&!open;
        files.hidden=!starPanel||open;
        menu.hidden=!open;
        spectrum.hidden=starPanel||open;
        more.textContent=open?"Back":"More";
        more.ariaExpanded=String(open);
    }
    more.onclick=()=>showTools(menu.hidden);
    const controls={channels,more};
    for(const [id,fn] of Object.entries(extra)){
        const b=document.createElement("button");
        controls[id]=b;b.textContent=labels[id];b.dataset.deck=id;
        b.onclick=()=>{b.blur();fn();};
        if(id==="quant")b.oncontextmenu=e=>{e.preventDefault();step(-1);};
    }
    // Park original nodes at anchors so listeners, focus targets and menus stay unique.
    const parked=[];
    function place(el,target){
        if(el.parentNode){
            const anchor=document.createComment("slot");
            el.before(anchor);parked.push(()=>anchor.replaceWith(el));
        }
        target.append(el);
    }
    const sample=find('[data-step="sample"] span');
    const load=find('[data-do="load"]'),save=find('[data-do="export"]');
    function layout(){
        const ui=SETTINGS.trackerUI;
        if(lastProfile!==SETTINGS.keyboardProfile || SETTINGS.drumPad)endPoly();
        lastProfile=SETTINGS.keyboardProfile;
        root.dataset.keyProfile=lastProfile;
        if(root.dataset.trackerUi===ui)return;
        for(const restore of parked.splice(0)) restore();
        controls.quant.remove();
        rack.replaceChildren();menu.replaceChildren();strip.replaceChildren();
        root.dataset.trackerUi=ui;
        const active=!!layouts[ui];
        machine.hidden=active;deck.hidden=strip.hidden=toolbar.hidden=!active;
        spectrum.hidden=false;
        panelName.hidden=!active;
        panelName.textContent="Triumph Tracker";panelName.title=panelName.textContent;
        find('[data-do="pos"]').textContent=ui===sound?"Position":"Pos";
        preset.hidden=ui!==sound;
        updatePreset();

        sample.textContent=ui===sound?"Sound":"Sample";
        load.textContent=active?"Load SMP":"Load";
        save.textContent=active?"Save MOD":"Save";
        if(!active)return;
        place(find(".info"),toolbar);
        strip.append(rowNumber);
        if(ui!==sound)names.append(controls.quant);
        const ids=layouts[ui].split(" ");
        for(const id of ids)place(controls[id]||find('[data-do="'+id+'"]'),rack);
        const tools=ui===sound?["sampler","editop","pset","new","loadMod","export","load","help","keys"]:
            ui===noise?["editop","help","keys","loadMod","export","load"]:["editop","pset","generate","help","keys"];
        for(const id of tools){
            if(!ids.includes(id))place(controls[id]||find('[data-do="'+id+'"]'),menu);
        }
        if(ui===star){
            for(const id of ["loadMod","load","export","save"])place(controls[id]||find('[data-do="'+id+'"]'),files);
        }
        place(brand,ui===sound?deck:ui===star?files:strip);
        place(plate,ui===sound?deck:strip);
        if(ui===sound) {
            place(channels,strip);
            place(fine,find(".info"));
        }
        if(ui!==sound)place(more,strip);
        more.title=ui===star?"Edit Op., preset editor, sample generator, help and keys":
            ui===sound?"Sampler, Edit Op., file shortcuts, tempo and keys":"Edit Op., file shortcuts, tempo and keys";
        place(toolbar,deck);
        showTools(false);
    }
    root.addEventListener("classicsetup",layout);
    layout();
    installMap(root);
    function tick(editing,playing,message){
        if(!deck.hidden&&SETTINGS.trackerUI!==star){
            const title=message||"Triumph Tracker";
            if(panelName.textContent!==title){
                panelName.textContent=title;
                panelName.title=title;
            }
        }
        const showHint=lastProfile===star&&SETTINGS.trackerUI!==star&&editing&&!playing&&find("#sampler").hidden;
        if(hint.hidden===showHint)hint.hidden=!showHint;
        if(deck.hidden)return;
        const row=String(Tracker.getCurrentPatternPos()).padStart(2,"0");
        if(rowNumber.textContent!==row)rowNumber.textContent=row;
        const label=mode();
        if(controls.pad.textContent!==label)controls.pad.textContent=label;
        const quant="Quant "+SETTINGS.editStep;
        if(controls.quant.textContent!==quant)controls.quant.textContent=quant;
        for(const [id,song] of [["patRec",false],["songRec",true]]){
            const pressed=String(editing&&playing&&(Tracker.getPlayType()!==PLAYTYPE.pattern)===song);
            if(controls[id].ariaPressed!==pressed)controls[id].ariaPressed=pressed;
        }
    }
    function shortcut(e,bank){
        const profile=SETTINGS.keyboardProfile;
        if(e.metaKey||e.altKey||e.ctrlKey)return false;
        const idle=!Tracker.isPlaying(),edit=Tracker.isRecording();
        const run=fn=>{if(!e.repeat)fn();return true;};
        if(e.code==="Insert"&&idle&&!e.shiftKey)return run(actions.editop);
        if(profile===star && idle&&edit&&!e.shiftKey&&["Enter","Backspace"].includes(e.code)){
            const x=Editor.getCurrentTrack(),y=Tracker.getCurrentPatternPos();
            return run(()=>status(block(e.code==="Enter"?"Insert":"Delete",{x,right:x,y,end:y})));
        }
        if(profile===noise && !e.shiftKey &&idle&&!edit&&e.code==="Delete")return run(actions.sampler);
        if(!SETTINGS.amigaKeys||![noise,star].includes(profile))return false;
        if(e.code==="NumpadDecimal"&&!e.shiftKey&&!bank)return run(pad);
        if(e.code==="Backslash"&&!e.shiftKey)return run(pad);
        if(profile===noise&&e.shiftKey){
            if(/^F[6-9]$/.test(e.code))return run(()=>EventBus.trigger(EVENT.trackScopeClick,+e.code[1]-6));
            if(idle&&/^F[12]$/.test(e.code))return run(()=>{
                const {changed}=Editor.transposeMod(e.code==="F1"?-1:1,false,null,true);
                status(changed+" shifted / Undo");
            });
        }
        return false;
    }
    return {tick,shortcut,get spectrum(){
        return !spectrum.hidden && (SETTINGS.trackerUI===sound||SETTINGS.trackerUI===noise)?spectrum:null;
    }};
}
