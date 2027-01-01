import {textHistory} from "./classicHistory.js";
import {ask} from "./requester.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import EventBus from "../eventBus.js";
import Settings from "../settings.js";
import {EVENT,SETTINGS,vuKey} from "../enum.js";

export function classicPanels(root, {stop,insert,remove,orderEdit}) {
    const $ = selector=>root.querySelector(selector);
    const sequence=$("#sequence");
    const positions=$("#positions");
    const edit=$("#edit-ops");
    const name=$("#instrument-name");
    const result=$("#edit-result");
    const number=n=>String(n).padStart(2,"0");
    for (const [i,button] of edit.querySelectorAll("[data-shift]").entries()){
        const whole=i%2===1;
        const amount=Number(button.dataset.shift);
        button.setAttribute("aria-label","Transpose "+(whole?"pattern":"track")+" by "+amount);
        button.onclick=()=>{
            const {changed,skipped}=Editor.transposeMod(amount,whole);
            result.textContent=changed+" shifted"+(skipped?" / "+skipped+" out of range":"");
        };
    }

    function updateSequence(rebuild=true){
        const song=Tracker.getSong();
        const position=Tracker.getCurrentSongPosition();
        const pattern=song.patternTable[position];
        if (rebuild){
            sequence.replaceChildren();
            for (let i=0;i<song.length;i++){
                sequence.add(new Option("Pos "+String(i).padStart(3,"0")+"    Pattern "+number(song.patternTable[i])+"  "+(song.patternNames?.[song.patternTable[i]]||""),i));
            }
            sequence.selectedIndex=position;
        }
        $("#prev-pattern").disabled=pattern===0;
        $("#next-pattern").disabled=pattern===99;
        $("#add-position").disabled=song.length>=128;
        $("#drop-position").disabled=song.length<=1;
    }
    root.addEventListener("patternnames",()=>{if(positions.open) updateSequence();});
    sequence.onchange=()=>{
        if (sequence.selectedIndex<0) return;
        Tracker.setCurrentSongPosition(sequence.selectedIndex);
        Tracker.setCurrentPatternPos(0);
        updateSequence(false);
    };
    sequence.ondblclick=()=>positions.close();
    for (const [id,delta] of [["prev-pattern",-1],["next-pattern",1]]){
        $("#"+id).onclick=()=>{
            orderEdit("Pattern",()=>Tracker.updatePatternTable(sequence.selectedIndex,Tracker.getCurrentPattern()+delta));
            updateSequence();
        };
    }
    $("#add-position").onclick=()=>{insert();updateSequence();};
    $("#drop-position").onclick=()=>{remove();updateSequence();};

    function updatePaste(){
        const data=Editor.getPasteData();
        $('[data-op="pasteTrack"]').disabled=data.track?.length!==64;
        $('[data-op="pastePattern"]').disabled=data.pattern?.length!==4 ||
            data.pattern.some(track=>track.length!==64);
    }
    for (const button of edit.querySelectorAll("[data-op]")){
        const op=button.dataset.op;
        const target=op.endsWith("Track")?"track":"pattern";
        button.setAttribute("aria-label",button.textContent+" "+target);
        button.onclick=async ()=>{
            if (op.startsWith("clear") && !await ask("Edit Op.", "Clear", "Clear this "+target+"?")) return;
            if(op.startsWith("cut")){
                const suffix=op.slice(3);
                Editor["copy"+suffix]();
                Editor["clear"+suffix]();
            }else Editor[op]();
            updatePaste();
            result.textContent=target+" "+({Cut:"cut",Copy:"copied",Paste:"pasted",Clear:"cleared"})[button.textContent];
        };
    }
    textHistory(name,()=>Tracker.getCurrentInstrument(),(inst,v)=>{
        inst.name=inst.sample.name=v;name.value=v;
        EventBus.trigger(EVENT.instrumentNameChange,inst.instrumentIndex);
    },"Sample name",()=>Tracker.getCurrentInstrumentIndex());
    name.oninput=()=>{
        const instrument=Tracker.getCurrentInstrument();
        instrument.name=instrument.sample.name=name.value;
        EventBus.trigger(EVENT.instrumentNameChange,Tracker.getCurrentInstrumentIndex());
    };
    const loops=$("#pt-loops");
    function updateLoops(){
        loops.ariaPressed=String(SETTINGS.pt23Loops);
        loops.textContent="PT 2.3D loops / E8 + EF / "+(SETTINGS.pt23Loops?"On":"Off");
    }
    loops.onclick=()=>{
        SETTINGS.pt23Loops=!SETTINGS.pt23Loops;
        updateLoops();
        result.textContent=SETTINGS.pt23Loops?"Loop FX on / Playback + export":"Loop FX off";
        Settings.saveSettings();
    };
    const meters=$(".meters");
    const modes=["track","scope","off"];
    function appearance(){
        const mode=SETTINGS[vuKey()];
        meters.hidden=mode==="off";
        meters.dataset.style=SETTINGS.vuStyle;
        meters.style.setProperty("--custom-vu",SETTINGS.vuColors.join(","));
        $(mode==="scope"?".channels":".roll").append(meters);
        $("#toggle-vu").textContent="VU "+mode;
        root.classList.toggle("pt-colors",SETTINGS.classicPalette);
        $("#palette").ariaPressed=String(SETTINGS.classicPalette);
        $("#palette").textContent="Colors / "+(SETTINGS.classicPalette?"ProTracker":"Triumph");
        $("#amiga-keys").ariaPressed=String(SETTINGS.amigaKeys);
        $("#amiga-keys").textContent="Amiga keys / "+(SETTINGS.amigaKeys?"On":"Off");
    }
    root.addEventListener("classicsetup",()=>{appearance();updateLoops();});
    appearance();
    $("#toggle-vu").onclick=()=>{
        const key=vuKey(), options=key==="classicVU"?modes:["track","off"];
        SETTINGS[key]=options[(options.indexOf(SETTINGS[key])+1)%options.length];
        appearance();
        Settings.saveSettings();
    };
    for(const [id,key] of [["#palette","classicPalette"],["#amiga-keys","amigaKeys"]]){
        $(id).onclick=()=>{
            SETTINGS[key]=!SETTINGS[key];
            appearance();
            Settings.saveSettings();
        };
    }
    return {
        pos(){
            stop();
            updateSequence();
            positions.showModal();
        },
        editop(){
            stop();
            name.value=Tracker.getCurrentInstrument().name;
            $("#edit-target").textContent="Ch "+(Editor.getCurrentTrack()+1)+" / Pat "+number(Tracker.getCurrentPattern());
            result.textContent="X C V / Track     Shift + X C V / Pattern";
            updatePaste();
            updateLoops();
            edit.showModal();
        }
    };
}
