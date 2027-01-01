import {ask, requesterOpen} from "./requester.js";
import {modNoteLimit, maxModOctave} from "../enum.js";
import {classicSystem} from "./classicSystem.js";
import {musicShortcut,memoryInfo} from "./classicSetup.js";
import {blockShortcut,ptEdit,change} from "./classicBlocks.js";
import {keys as performanceKeys} from "./classicKeys.js";
import {classicDisk} from "./classicDisk.js";
import {classicEffects} from "./classicEffects.js";
import {classicPanels} from "./classicPanels.js";
import {classicSampler} from "./classicSampler.js";
import {classicLatency} from "./classicLatency.js";
import {patternEditor,makeScopes} from "./classicPattern.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Audio from "../audio.js";
import {prepareSamples,getSampleBuffer} from "../audio/sampleBuffer.js";
import Input from "./input.js";
import UI from "./ui.js";
import EventBus from "../eventBus.js";
import {EVENT, PLAYTYPE, SETTINGS, STEREOSEPARATION} from "../enum.js";
import {loadDemo} from "./classicDemo.js";
import triumphLogo from "../../../skin/triumph.png";
import markup from "./classic.html?raw";
import bassoonLicense from "../../../license.txt?raw";
import "./classic.css";
import {musicianTools} from "./musicianTools.js";
import {christmasLogo} from "./classicChristmas.js";
import {profiles} from "./classicProfiles.js";
import State from "./stateManager.js";
import {classicHistory,textHistory} from "./classicHistory.js";
import {padKeys} from "./classicMap.js";

const decimal = n => String(n).padStart(2,"0");
const hex = n => decimal(n.toString(16).toUpperCase());
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));
const song = () => Tracker.getSong();
const slot = () => Tracker.getCurrentInstrumentIndex();
const sample = () => Tracker.getCurrentInstrument().sample;
const pos = () => Tracker.getCurrentSongPosition();
const row = () => Tracker.getCurrentPatternPos();

export function mountClassic() {
    const root = document.createElement("main");
    root.id = "classic";
    root.innerHTML = markup;
    root.querySelector(".brand img").src = triumphLogo;
    const back = document.createElement("button");
    back.id = "classic-return";
    back.textContent = "◀ Classic";
    document.body.append(root,back);
    christmasLogo(root.querySelector(".brand"));
    const $ = selector => root.querySelector(selector);
    const action = id => $('[data-do="'+id+'"]');
    const dialog = $("#classic-help");
    const latency = classicLatency(dialog);
    $("#bassoon-license").textContent = bassoonLicense;
    $("#audio-credits").ontoggle=async e=>{
        if (e.target.open) $("#audio-licenses").textContent=(await import("./audioCredits.js")).default;
    };
    const title = $("#song-title");
    const slots = $("#sample-slot");
    const keys = $(".keys");
    const roll = $(".roll");
    let panel = false, dirty = true;
    roll.addEventListener("blockedit",()=>{dirty=true;});
    let hint = "", expires = 0;
    function status(message) {
        hint = message;
        expires = performance.now()+3000;
    }
    function compatible() {
        return !Tracker.inFTMode() && Tracker.getTrackCount() === 4;
    }
    const sampler=classicSampler(root,status);
    let cancelPreparation;
    function prepareSong(){
        delete root.abPoints;
        cancelPreparation?.();
        if (compatible() && song()){
            cancelPreparation=prepareSamples(Audio.context,Tracker.getInstruments(),Tracker.getCurrentInstrument());
        }
    }
    EventBus.on(EVENT.songLoaded,prepareSong);
    EventBus.on(EVENT.songLoaded,()=>{
        // A drop confirmation restores focus to the previous song's field.
        // End that edit before the next keystroke can change the new song.
        if(document.activeElement===title)title.blur();
        performanceKeys.reset();
    });
    EventBus.on(EVENT.instrumentChange,()=>{
        const current=Tracker.getCurrentInstrument()?.sample;
        if (compatible() && current?.length) getSampleBuffer(Audio.context,current);
    });
    prepareSong();
    function refreshView() {
        const modal = !!UI.getModalElement();
        const hidden = modal || !song() || panel || !compatible();
        UI.canvasCovered=!hidden;
        performanceKeys.active=!hidden && !sampler.active();
        if (root.hidden !== hidden) {
            dirty = true;
            root.hidden = hidden;
        }
        const hideBack = !hidden || modal || !song();
        if (back.hidden !== hideBack) back.hidden = hideBack;
    }
    async function showClassic(){
        if (!compatible()) {
            if (!await ask("Classic", "New song", "Classic uses four MOD channels. Start a new song and discard the current one?")) return;
            newSong();
        }
        Input.clearFocusElement();
        panel = false;
        EventBus.trigger(EVENT.showView,"main");
        refreshView();
    }
    back.onclick = showClassic;
    EventBus.on(EVENT.showView,view => {
        if (view.startsWith("diskop") || view === "sample" || view === "options") panel = true;
        if (["main","topmain","bottommain"].includes(view)) panel = false;
        refreshView();
    });
    let countIn;
    function cancelCount(){
        if(countIn){clearTimeout(countIn);countIn=undefined;Tracker.stopClicks();}
    }
    function stop() {
        if(root.stopAB){root.stopAB();status("Loop stopped");}
        cancelCount();
        sampler.stop();
        if (Tracker.isRecording()) Tracker.toggleRecord();
        else Tracker.stop();
    }
    function emptySong() {
        return !song().filename && song().title === "new song" && song().length === 1 &&
            !Tracker.getInstruments().some(i=>i?.sample.length) &&
            !song().patterns.some(p=>p?.some(r=>r.some(n=>n.period || n.instrument || n.effect || n.param)));
    }
    async function canReplace() {
        return emptySong() || await ask("Classic", "Load demo", "Discard this song? Save any changes first.");
    }
    function newSong(keepHistory=false) {
        sampler.close();
        stop();
        Tracker.new(keepHistory);
        if (Tracker.getTrackCount() !== 4) Tracker.setTrackCount(4);
        Editor.setCurrentCursorPosition(0);
        dirty = true;
    }
    function transport(pattern,startRow) {
        root.stopAB?.();
        cancelCount();
        sampler.close();
        if (Tracker.isRecording()) Tracker.toggleRecord();
        if (pattern) Tracker.playPattern(startRow);
        else Tracker.playSong(startRow);
    }
    function orderState(){
        const s=song();
        return {table:s.patternTable.slice(),patterns:s.patterns.slice(),length:s.length,pos:pos(),row:Tracker.getCurrentPatternPos()};
    }
    function restoreOrder(state){
        const s=song();
        s.patternTable=state.table.slice();s.patterns=state.patterns.slice();s.length=state.length;
        Tracker.setCurrentSongPosition(state.pos);
        Tracker.updatePatternTable(state.pos,state.table[state.pos]);
        Tracker.setCurrentPatternPos(state.row);
        EventBus.trigger(EVENT.songPropertyChange,s);
    }
    function orderEdit(name,fn){
        const before=orderState();
        fn();
        const after=orderState();
        if(before.length!==after.length||before.table.some((v,i)=>v!==after.table[i]))
            State.value(before,after,restoreOrder,name,{pos:before.pos,afterPos:after.pos});
    }
    function insert(){
        if (song().length >= 128) return;
        stop();
        const index = pos()+1;
        const next = song().patterns.findIndex(p => !p);
        const pattern = next < 0 ? song().patterns.length : next;
        if (pattern >= 100) return status("100 patterns in use");
        orderEdit("Insert POS",()=>{
            Editor.addToPatternTable(index,pattern);
            Tracker.setCurrentSongPosition(index);
            Tracker.setCurrentPatternPos(0);
        });
    }
    function remove(){
        if (song().length <= 1) return;
        stop();
        orderEdit("Delete POS",()=>{
            Editor.removeFromPatternTable(pos());
            Tracker.setCurrentPattern(song().patternTable[pos()]);
        });
    }
    const disk = classicDisk(root,status,emptySong);
    const system=classicSystem(root,{newSong,stop,status});
    const actions = {
        ...classicPanels(root,{stop,insert,remove,orderEdit}),
        play:()=>transport(false), pattern:()=>transport(true), stop,
        record:(startRow,recordSong=SETTINGS.recordSong)=>{
            root.stopAB?.();
            sampler.close();
            if (startRow===undefined && Tracker.isRecording() && Tracker.isPlaying()) return stop();
            if(countIn) return stop();
            const begin=()=>{
                countIn=undefined;
                if (!Tracker.isRecording()) Tracker.toggleRecord();
                Editor.setCurrentCursorPosition(Editor.getCurrentTrack()*6);
                if(recordSong) Tracker.playSong(startRow);
                else Tracker.playPattern(startRow);
            };
            if(!SETTINGS.countIn) return begin();
            stop();
            Audio.checkState();
            const beat=60/Tracker.getBPM();
            for(let i=0;i<4;i++) Tracker.beat(Audio.context.currentTime+beat*i,!i);
            status("Count in / 4 beats");
            countIn=setTimeout(begin,4000*beat);
        },
        edit:()=>{sampler.close();Tracker.toggleRecord();}, insert, remove,
        new:system.clear,
        plst:()=>{stop();root.dispatchEvent(new Event("presetlist"));},
        pset:()=>{stop();$("#preset-tools").click();},
        demo:async()=>{
            if (!await canReplace()) return;
            dialog.close();
            newSong();
            loadDemo();
            prepareSong();
            transport(false);
        },
        stereo:()=>Audio.setStereoSeparation(SETTINGS.stereoSeparation === STEREOSEPARATION.FULL ?
            STEREOSEPARATION.BALANCED : STEREOSEPARATION.FULL),
        setup:disk.setup,
        disk:disk.open, export:disk.open, load:disk.load, loadEmpty:disk.load, save:()=>disk.open('Samples'),
        sampler:()=>{stop();sampler.open();},
        wave:()=>actions.sampler(),
        undo:()=>{EventBus.trigger(EVENT.commandUndo);$("#edit-ops").close();},
        redo:()=>{EventBus.trigger(EVENT.commandRedo);$("#edit-ops").close();},
        octave:()=>Input.setCurrentOctave(Input.getCurrentOctave()%maxModOctave()+1),
        keys:()=>{keys.hidden=!keys.hidden; dirty=true;},
        effects:classicEffects(root),help:latency.open,close:()=>dialog.close()
    };
    const ptKeys=()=>SETTINGS.keyboardProfile!=="Triumph";
    for(const id of ["play","pattern","record"]){
        const b=$('[data-do="'+id+'"]'),legacy=b.oncontextmenu;
        b.oncontextmenu=e=>{
            if(!ptKeys()) return legacy?.(e);
            e.preventDefault();
            const row=Tracker.getCurrentPatternPos();
            if(id==="record") actions.record(row);
            else transport(id==="pattern",row);
        };
    }
    let stepTimer;
    function ptShortcut(e){
        if(!ptKeys() || e.metaKey || e.ctrlKey || Tracker.isPlaying()) return false;
        if(e.altKey && /^Numpad[0-9]$/.test(e.code)){
            if(!e.repeat) root.dispatchEvent(new CustomEvent("tunepad",{detail:+e.code.at(-1)}));
            return true;
        }
        if((e.shiftKey || e.altKey) && ["ArrowLeft","ArrowRight"].includes(e.code)){
            const delta=e.code==="ArrowRight"?1:-1,index=pos();
            if(e.altKey){
                const old=song().patternTable[index];
                orderEdit("Pattern",()=>Tracker.updatePatternTable(index,clamp(old+delta,0,99)));
            }else Tracker.setCurrentSongPosition(clamp(index+delta,0,song().length-1));
            return true;
        }
        if(Tracker.isRecording()) return ptEdit(e);
        if(e.shiftKey || e.altKey || !["Enter","Backspace"].includes(e.code)) return false;
        const row=Tracker.getCurrentPatternPos();
        clearTimeout(stepTimer);
        Audio.checkState();
        Audio.enable();
        Tracker.playPatternStep(row,Audio.context.currentTime,Tracker.getCurrentPatternData(),pos());
        const {tickTime,ticksPerStep}=Tracker.getProperties();
        stepTimer=setTimeout(()=>Tracker.stop(),tickTime*ticksPerStep*1000);
        Tracker.setCurrentPatternPos((row+(e.code==="Enter"?1:63))%64);
        return true;
    }
    root.addEventListener("miditransport",e=>{
        if(!requesterOpen() && !root.hidden && !root.querySelector("dialog[open]")) actions[e.detail]();
    });
    root.addEventListener("click",e=>{
        const button = e.target.closest("[data-do]");
        if (button) {
            if(button.dataset.do!=="record") cancelCount();
            if(button.dataset.do!=="demo")button.blur();
            if (sampler.active() && !["keys","octave"].includes(button.dataset.do)) sampler.stop();
            actions[button.dataset.do]();
            dirty = true;
        }
    });
    for (const type of ["cut","copy","paste"]) root.addEventListener(type,e=>e.stopPropagation());
    root.ondragover = e => e.preventDefault();
    root.ondrop = e => {e.preventDefault(); if(requesterOpen())return; disk.importFile(e.dataTransfer.files[0]).catch(e=>status(e.message));};
    textHistory(title,song,(s,v)=>{s.title=v;title.value=v;EventBus.trigger(EVENT.songPropertyChange,s);},"Song title");
    title.oninput = () => {
        song().title = title.value;
        EventBus.trigger(EVENT.songPropertyChange,song());
    };
    for (let i=1;i<=31;i++) slots.add(new Option(hex(i),i));
    slots.onchange = () => { SETTINGS.sampleZero=false; Tracker.setCurrentInstrumentIndex(Number(slots.value)); slots.blur(); };
    title.onkeydown = e => {
        if (e.key === "Escape" || e.key === "Enter") title.blur();
    };
    for (const field of [title,slots]) {
        for (const type of ["keydown","keyup","paste","cut","copy"]) field.addEventListener(type,e=>e.stopPropagation());
    }

    function setLoop(start,length){
        const end=sample().length & ~1;
        if (end<4) return status("Sample too short");
        start=clamp(start & ~1,0,end-4);
        length=clamp(length & ~1,2,end-start);
        const loop={enabled:length>2,start:length>2?start:0,length,type:1};

        Object.assign(sample().loop,loop);
        EventBus.trigger(EVENT.instrumentChange,slot());
    }
    const controls = {
        repeat:[()=>sample().loop.enabled?sample().loop.start:0,0,131070,n=>{
            if (!sample().loop.enabled && !n) return;
            setLoop(n,sample().loop.enabled?sample().loop.length:sample().length);
        },2],
        loop:[()=>sample().loop.enabled?sample().loop.length:2,2,131070,
            n=>setLoop(sample().loop.enabled?sample().loop.start:0,n),2],
        sample:[slot,1,31,n=>{SETTINGS.sampleZero=false;Tracker.setCurrentInstrumentIndex(n);}],
        position:[pos,0,127,n=>Tracker.setCurrentSongPosition(Math.min(n,song().length-1),true)],
        pattern:[()=>Tracker.getCurrentPattern(),0,99,n=>Tracker.updatePatternTable(pos(),n)],
        length:[()=>song().length,1,128,n=>{
            while (n > song().length) Editor.addToPatternTable();
            while (n < song().length) Editor.removeFromPatternTable();
        }],
        bpm:[()=>Tracker.getBPM(),32,255,n=>SETTINGS.vblank?status("PAL 50 Hz / select CIA for BPM"):Tracker.setBPM(n)],
        speed:[()=>Tracker.getAmigaSpeed(),1,255,n=>Tracker.setAmigaSpeed(Math.min(n,SETTINGS.vblank?255:31))],
        volume:[()=>sample().volume,0,64,n=>{sample().volume=n;}],
        fine:[()=>sample().finetune,-8,7,n=>Tracker.getCurrentInstrument().setFineTune(n)]
    };
    function numeric(el,id,min,max,write){
        const radix=["bytes","volume","repeat","loop"].includes(id)?16:10;
        el.title="Click to enter "+(radix===16?"hex":"decimal")+(id==="bytes"?" bytes / extend only":" / Right click to reset");
        const apply=n=>{
            write(clamp(n,min,max));
            if(id==="volume") EventBus.trigger(EVENT.instrumentChange,slot());
            dirty=true;
        };
        if(id!=="bytes") el.oncontextmenu=e=>{e.preventDefault();apply(0);};
        el.onclick=()=>{
            const input=document.createElement("input");
            input.className="register-entry";
            input.setAttribute("aria-label","Set "+id);
            input.value=el.textContent;
            input.maxLength=5;
            el.hidden=true;
            el.after(input);
            input.focus();
            input.select();
            input.onblur=()=>{input.remove();el.hidden=false;};
            input.onkeydown=e=>{
                e.stopPropagation();
                if(e.key==="Escape") input.blur();
                if(e.key!=="Enter") return;
                const text=input.value.trim();
                if(!(radix===16?/^[a-f0-9]+$/i:/^[0-9]+$/).test(text)) return status("Invalid number");
                input.blur();
                apply(parseInt(text,radix));
            };
        };
    }
    numeric($("#bytes"),"bytes",0,131070,n=>sampler.extend(n&~1));
    const outputs = {};
    for (const el of root.querySelectorAll("[data-step]")) {
        const id = el.dataset.step;
        const [read,min,max,apply,step=1] = controls[id];
        let gesture;
        function begin(){
            if(["sample","position"].includes(id))return;
            const index=slot(),inst=Tracker.getCurrentInstrument(),s=inst.sample;
            const order=id==="pattern"||id==="length",loop=id==="loop"||id==="repeat";
            const tempo=id==="speed"||id==="bpm";
            const get=order?orderState:loop?()=>({...s.loop}):tempo?()=>Tracker.getInitialTempo()[id]:read;
            const before=get();
            gesture=()=>{
                const after=get();
                if(order){
                    if(before.length!==after.length||before.table.some((v,i)=>v!==after.table[i]))
                        State.value(before,after,restoreOrder,id==="length"?"Length "+before.length+" > "+after.length:"POS "+before.pos+" PAT "+before.table[before.pos]+" > "+after.table[after.pos],{pos:before.pos,afterPos:after.pos});
                    return;
                }
                if(loop&&before.start===after.start&&before.length===after.length&&before.enabled===after.enabled)return;
                State.value(before,after,v=>{
                    if(tempo)return apply(v);
                    if(loop)s.loop={...v};
                    else if(id==="fine")inst.setFineTune(v);
                    else s.volume=v;
                    EventBus.trigger(EVENT.instrumentChange,index);
                },id[0].toUpperCase()+id.slice(1)+(loop?"":" "+(id==="volume"?hex(before)+" > "+hex(after):before+" > "+after)),tempo?{}:{instrument:index});
            };
        }
        function finish(){gesture?.();gesture=null;}
        function write(value){
            const single=!gesture;
            if(single)begin();
            apply(value);
            if(single)finish();
        }
        outputs[id] = document.createElement("output");
        if (id==="repeat" || id==="loop") outputs[id].id=id;
        el.append(outputs[id]);
        if(id==="sample"){
            outputs[id].title="Toggle Sample 00";
            outputs[id].onclick=()=>{SETTINGS.sampleZero=!SETTINGS.sampleZero;};
        }else if(id!=="fine") numeric(outputs[id],id,min,max,write);
        for (const delta of [1,-1]) {
            const button = document.createElement("button");
            button.className = delta < 0 ? "down" : "up";
            button.setAttribute("aria-label",(delta < 0 ? "Decrease " : "Increase ")+id);
            button.oncontextmenu=e=>{
                e.preventDefault();
                const jump={sample:10,position:10,pattern:10,bpm:10,volume:16,loop:256,repeat:256,fine:4,speed:4}[id]||1;
                write(clamp(read()+delta*jump,min,max));
                if(id==="volume"||id==="fine") EventBus.trigger(EVENT.instrumentChange,slot());
                dirty=true;
            };
            function change(){
                button.blur();
                write(clamp(read()+delta*step,min,max));
                if (id==="volume" || id==="fine") EventBus.trigger(EVENT.instrumentChange,slot());
                dirty = true;
            }
            let delay,repeat;
            function cancel(){
                clearTimeout(delay);
                clearInterval(repeat);
                finish();
            }
            button.onpointerdown = e=>{
                if (e.button!==0) return;
                button.setPointerCapture(e.pointerId);
                begin();change();
                delay=setTimeout(()=>{repeat=setInterval(change,85);},350);
            };
            button.onlostpointercapture=cancel;
            button.onclick=e=>{if (e.detail===0) change();};
            el.append(button);
        }
    }
    const names = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    keys.hidden = !matchMedia("(pointer: coarse)").matches;
    function makeKeys(){
        keys.replaceChildren();
        const digits = Editor.getCurrentTrackPosition() !== 0;
        const labels = digits ? [..."0123456789ABCDEF"] : names;
        labels.forEach((label,i)=>{
            const button = document.createElement("button");
            button.textContent = label;
            if (label.includes("#")) button.className = "sharp";
            button.onpointerdown = e => {
                e.preventDefault();
                button.setPointerCapture(e.pointerId);
                const index = digits ? -1 : Input.getCurrentOctave()*12+i+1;
                Input.handleNoteOn(index,label,undefined,undefined,label,e.timeStamp,"pointer:"+e.pointerId);
            };
            keys.append(button);
        });
        const del = document.createElement("button");
        del.textContent = "Del";
        del.onclick = () => {
            if(ptKeys() && Tracker.isRecording() && !Tracker.isPlaying() && !sampler.active()) ptEdit({code:"Delete"});
            else window.dispatchEvent(new KeyboardEvent("keydown",{code:"Delete"}));
        };
        keys.append(del);
    }
    // Lost capture can target the document if the keyboard was rebuilt mid-touch.
    for (const type of ["pointerup","pointercancel","lostpointercapture"]){
        document.addEventListener(type,e=>Input.handleNoteOff("pointer:"+e.pointerId),true);
    }
    makeKeys();
    let digits = false;
    const bookmarks = [0,16,32,48,63];
    // Semitone offsets for the remaining physical keys on the Amiga keyboard.
    const extraNotes = {KeyL:13,Semicolon:15,Slash:16,Digit0:27,KeyP:28,
        BracketLeft:29,Equal:30,BracketRight:31};
    let shiftTap=false;
    roll.addEventListener("pointerdown",e=>{
        if(e.shiftKey){shiftTap=false;dirty=true;}
    });
    // The PC pad lacks the two Amiga bracket keys. Decimal and Enter+0
    // complete the second bank, Shift+0 selects 0F in the first.
    let bank=false;
    window.addEventListener("blur",()=>{shiftTap=bank=false;});
    window.addEventListener("keyup",e=>{
        if(requesterOpen()){shiftTap=bank=false;return;}
        if(e.code==="NumpadEnter") bank=false;
        if (e.code==="ShiftRight" && shiftTap){
            shiftTap=false;
            if (!root.hidden && !root.querySelector("dialog[open]") && !sampler.active() &&
                !UI.getModalElement() && !e.target.closest?.("input,select,textarea,[contenteditable]")) actions.record();
        }
    },true);
    window.addEventListener("keydown", e=>{
        if(requesterOpen()){shiftTap=bank=false;return;}
        if (!e.repeat) shiftTap=false;
        if(e.target.matches?.(".brand") && (e.code==="Enter" || e.code==="Space")){
            e.stopImmediatePropagation();
            if(e.repeat)e.preventDefault();
            return;
        }
        if (e.target.id==="self-pos" || e.target.id==="pt-pos" || e.target.classList?.contains("register-entry") || UI.getModalElement() || e.target === title || e.target === slots) return;
        if (root.hidden) {
            if (e.code === "Escape" && !back.hidden && compatible()) {
                e.preventDefault(); e.stopImmediatePropagation(); showClassic();
            }
            return;
        }
        if(!e.altKey && (e.ctrlKey||e.metaKey) && ["KeyZ","KeyY"].includes(e.code) &&
            !e.target.closest("input,textarea,[contenteditable]") && !root.querySelector("dialog[open]:not(#edit-ops):not(#edit-history)")){
            e.preventDefault();e.stopImmediatePropagation();
            if(!e.repeat)EventBus.trigger(e.code==="KeyY"||e.shiftKey?EVENT.commandRedo:EVENT.commandUndo);
            return;
        }
        if (root.querySelector("dialog[open]")) {
            if($("#key-map").open)return;
            if($("#musician-tools").open){
                $("#musician-tools").workshopKey?.(e);
                if(e.code==="Space"&&!e.target.matches("input,textarea")){
                    e.preventDefault();
                    $("#musician-tools").onmusicianstop?.();
                }
                e.stopImmediatePropagation();
                return;
            }
            if($("#edit-ops").open && !$("#classic-tools").open && !e.target.closest?.("input,textarea,select,[contenteditable]") &&
                !e.ctrlKey&&!e.altKey&&!e.metaKey){
                const op=({KeyC:"copy",KeyX:"cut",KeyV:"paste"})[e.code];
                if(op){
                    e.preventDefault();e.stopImmediatePropagation();
                    if(!e.repeat)$('[data-op="'+op+(e.shiftKey?"Pattern":"Track")+'"]').click();
                    return;
                }
            }
            const generator=root.querySelector('#classic-tools[open][data-page="Foundation"]');
            if(generator)generator.dispatchEvent(new CustomEvent("samplekey",{detail:e}));
            latency.keyDown(e);
            e.stopImmediatePropagation();
            return;
        }
        if (e.getModifierState("AltGraph") || (e.ctrlKey && e.altKey)){
            e.stopImmediatePropagation();
            return;
        }
        if(root.stopAB && e.code==="Space"){
            e.preventDefault();e.stopImmediatePropagation();stop();return;
        }
        if(!sampler.active() && e.code==="CapsLock"){
            if(!e.repeat) SETTINGS.keyRepeat=!SETTINGS.keyRepeat;
            status("Key repeat "+(SETTINGS.keyRepeat?"On":"Off"));
            e.stopImmediatePropagation();
            return;
        }
        if(!sampler.active() && profile.shortcut(e,bank)){
            e.preventDefault();e.stopImmediatePropagation();dirty=true;return;
        }
        if(!SETTINGS.drumPad && SETTINGS.amigaKeys && !sampler.active() && !e.altKey && !e.ctrlKey && !e.metaKey &&
            (padKeys.includes(e.code)||e.code==="NumpadEnter"||e.code==="Numpad0")){
            e.preventDefault();e.stopImmediatePropagation();
            if(e.repeat) return;
            if(e.code==="NumpadEnter") bank=true;
            const num=e.code==="NumpadEnter"?16:e.code==="Numpad0"?(bank?31:e.shiftKey?15:0):
                padKeys.indexOf(e.code)+1+(bank?16:0);
            SETTINGS.sampleZero=!num;
            if(num) Tracker.setCurrentInstrumentIndex(num);
            return status("Sample "+hex(num));
        }
        if (sampler.shortcut(e)) {e.stopImmediatePropagation();return;}
        if(!sampler.active() && (ptShortcut(e) || musicShortcut(e,status) || (!Tracker.isPlaying() && blockShortcut(e,status)))){
            e.preventDefault();
            e.stopImmediatePropagation();
            dirty=true;
            return;
        }
        const bookmark = /^F([6-9]|10)$/.exec(e.code);
        if (SETTINGS.amigaKeys && !sampler.active() && !e.metaKey){
            if (e.code==="ShiftRight" && !e.altKey && !e.ctrlKey && !e.repeat) shiftTap=true;
            if (!e.shiftKey && bookmark && (e.altKey || e.ctrlKey)){
                e.preventDefault(); e.stopImmediatePropagation();
                if (!e.repeat){
                    const start=bookmarks[Number(bookmark[1])-6];
                    if (e.ctrlKey) actions.record(start);
                    else transport(true,start);
                }
                return;
            }
            if (e.ctrlKey && !e.shiftKey && ["ArrowLeft","ArrowRight"].includes(e.code)){
                e.preventDefault(); e.stopImmediatePropagation();
                SETTINGS.sampleZero=false;
                Tracker.setCurrentInstrumentIndex(clamp(slot()+(e.code==="ArrowLeft"?1:-1),1,31));
                return;
            }
        }
        if (bookmark && !e.ctrlKey && !e.metaKey && !e.altKey){
            e.preventDefault(); e.stopImmediatePropagation();
            const index=Number(bookmark[1])-6;
            if (e.shiftKey) bookmarks[index]=row();
            else if (!Tracker.isPlaying()) Tracker.setCurrentPatternPos(bookmarks[index]);
            return;
        }
        const offset=extraNotes[e.code];
        if (offset!==undefined && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
            Editor.getCurrentTrackPosition()===0 && Input.getCurrentOctave()*12+offset<modNoteLimit()){
            e.preventDefault(); e.stopImmediatePropagation();
            if (!e.repeat){
                const index=Input.getCurrentOctave()*12+offset+1;
                Input.physicalNote(index,e.code,e.key,e.timeStamp);
            }
            return;
        }
        let command;
        if (e.altKey && !e.ctrlKey && !e.metaKey){
            const channel=["KeyZ","KeyX","KeyC","KeyV"].indexOf(e.code);
            if (channel>=0){
                e.preventDefault(); e.stopImmediatePropagation();
                if (!e.repeat) EventBus.trigger(EVENT.trackScopeClick,channel);
                return;
            }
            command={KeyD:"disk",KeyS:"sampler",KeyE:"editop",KeyG:"effects"}[e.code];
        }
        else if (e.code === "ControlRight") command="pattern";
        else if (e.ctrlKey || e.metaKey) command = {KeyO:"disk",KeyS:sampler.active()?"save":"export"}[e.code];
        else command = {Space:Tracker.isPlaying()||root.stopAB?"stop":"edit",Escape:"stop",
            Enter:Tracker.isPlaying()?"stop":"play"}[e.code];
        if (command) {
            if(countIn) cancelCount();
            e.preventDefault(); e.stopImmediatePropagation();
            if (!e.repeat) actions[command]();
        }
    },true);
    for (const event of [EVENT.songLoaded,EVENT.patternChange,EVENT.patternPosChange,EVENT.cursorPositionChange,
        EVENT.patternTableChange,EVENT.songPositionChange,EVENT.recordingChange,EVENT.commandUndo,EVENT.commandRedo]) {
        EventBus.on(event,()=>{dirty=true;});
    }
    function updateSlots(){
        for (let i=1;i<=31;i++) {
            const name = Tracker.getInstrument(i)?.name || "----------------------";
            slots.options[i-1].text = hex(i)+"  "+name;
        }
        slots.value = String(slot());
    }
    for (const event of [EVENT.songLoaded,EVENT.instrumentChange,EVENT.instrumentNameChange]) EventBus.on(event,updateSlots);
    updateSlots();
    const scopes = makeScopes($(".channels"),$(".meters"));
    const profile=profiles(root,actions,disk,status);
    classicHistory(root,status,sampler,stop);
    musicianTools(root,stop,status);
    let started=0;
    EventBus.on(EVENT.playingChange,playing=>{
        clearTimeout(stepTimer);
        if (playing) started=Audio.context.currentTime;
    });
    EventBus.on(EVENT.songLoaded,()=>{$("#elapsed").textContent="00:00";});
    function updateSize(){
        if(!song()?.patternTable) return;
        const {size,free}=memoryInfo();
        $("#tune-size").textContent=String(size);
        const display=$("#chip-free");
        display.hidden=!SETTINGS.chipKiB;
        display.textContent=(free<0?"Over ":"Free ")+(free<0?Math.ceil(-free/1024):Math.floor(free/1024))+"K";
        display.title="Chip RAM estimate / MOD only / "+free+" bytes remaining";
        display.style.color=free<0?"#80111b":"";
    }
    for (const event of [EVENT.songLoaded,EVENT.patternTableChange,EVENT.instrumentChange,EVENT.samplePropertyChange]){
        EventBus.on(event,updateSize);
    }
    let timing=SETTINGS.vblank,filter=SETTINGS.amigaFilter;
    if(filter && compatible()) Audio.setAmigaLowPassFilter(true,Audio.context.currentTime);
    root.addEventListener("classicsetup",()=>{
        if(!SETTINGS.fourthOctave && Input.getCurrentOctave()===4) Input.setCurrentOctave(3);
        dirty=true;
        if(timing!==SETTINGS.vblank){
            timing=SETTINGS.vblank;
            if(timing) Tracker.setBPM(125,{effect:15});
            else Tracker.setBPM(Tracker.getInitialTempo().bpm);
            if(!timing && (Tracker.getAmigaSpeed()>31 || Tracker.getInitialTempo().speed>31)) Tracker.setAmigaSpeed(6);

        }
        if(filter!==SETTINGS.amigaFilter){
            filter=SETTINGS.amigaFilter;
            Audio.setAmigaLowPassFilter(filter,Audio.context.currentTime);
        }
        updateSize();
    });
    updateSize();
    const drawPattern = patternEditor(roll);
    new ResizeObserver(()=>{dirty=true;}).observe(roll);
    function setText(el,str){ if(el.textContent!==str) el.textContent=str; }
    function formatRegister(id,value){
        if (id==="repeat" || id==="loop") return hex(value).padStart(4,"0");
        if (id==="bpm" && SETTINGS.vblank) return "PAL";
        if (id==="sample" && SETTINGS.sampleZero) return "00";
        if (id==="fine") return String(value);
        if (id==="sample" || id==="volume") return hex(value);
        return String(value).padStart(id==="speed"?2:id==="bpm"?3:4,"0");
    }
    function tick(now){
        requestAnimationFrame(tick);
        refreshView();
        if (root.hidden) return;
        if (dirty && !sampler.active()) {
            drawPattern();
            dirty = false;
        }
        if (digits !== (Editor.getCurrentTrackPosition() !== 0)) {digits=!digits; makeKeys();}
        if (document.activeElement !== title && title.value !== song().title) title.value=song().title;
        for (const [id,[read]] of Object.entries(controls)) {
            setText(outputs[id],formatRegister(id,read()));
        }
        setText($("#bytes"),hex(sample().length).padStart(4,"0"));
        setText(action("octave"),"Oct "+Input.getCurrentOctave());
        setText(action("stereo"),SETTINGS.stereoSeparation===STEREOSEPARATION.FULL?"Amiga":SETTINGS.stereoSeparation===STEREOSEPARATION.NONE?"Mono":"Phones");
        const playing = Tracker.isPlaying(), editing = Tracker.isRecording();
        const pattern = Tracker.getPlayType() === PLAYTYPE.pattern;
        if (playing){
            const seconds=Math.floor(Audio.context.currentTime-started);
            setText($("#elapsed"),decimal(Math.floor(seconds/60))+":"+decimal(seconds%60));
        }
        for (const [id,on] of Object.entries({edit:editing&&!playing,record:playing&&editing,play:playing&&!pattern,pattern:playing&&pattern&&!editing,keys:!keys.hidden})) {
            const b = action(id);
            if (b.ariaPressed!==String(on)) b.ariaPressed=String(on);
        }
        const mode = editing ? playing ? "rec" : "edit" : playing ? "play" : "idle";
        const indicator = $("#mode");
        setText(indicator,mode);
        if (indicator.className !== mode) indicator.className=mode;
        root.classList.toggle("recording",editing);
        system.pointer(mode);
        setText($("#key-state"),(SETTINGS.classicClick?"M":"-")+(performanceKeys.split?"S":"-")+(performanceKeys.multi?"M":"-")+" "+SETTINGS.editStep);
        setText($("#macro-state"),SETTINGS.autoFX==null?"":"I"+SETTINGS.autoFX);
        const modes=(SETTINGS.autoFX!=null && SETTINGS.fxMacros[SETTINGS.autoFX]?"FX "+SETTINGS.fxMacros[SETTINGS.autoFX]+" ":"")+(SETTINGS.drumPad?(SETTINGS.padPreview?". Pad ":".. Pad "):"")+(performanceKeys.multi?"Multi ":"")+(performanceKeys.split?"Split ":"");
        const insertKeys=root.dataset.trackerUi.startsWith("Star")&&root.dataset.keyProfile.startsWith("Star")&&editing&&!playing;
        setText($("#status"),now<expires ? hint : root.abLabel || (insertKeys?"Enter + / BS - / Ctrl Z undo":modes+"Row "+decimal(row())+" / Ch "+(Editor.getCurrentTrack()+1)));
        profile.tick(editing,playing,now<expires?hint:root.abLabel||"");
        scopes(profile.spectrum);
    }
    tick(0);
}
