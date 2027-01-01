import {SETTINGS,EVENT,classicDefaults} from "../enum.js";
import Settings from "../settings.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import EventBus from "../eventBus.js";
import {change} from "./classicBlocks.js";

const hex=i=>i.toString(16).padStart(2,"0").toUpperCase();
const slots=Array.from({length:31},(_,i)=>hex(i+1));

export function ptPage({button,field,message,root}){
    function choice(label,key,options,values=[false,true]){
        const select=field(label,options,options[Math.max(0,values.indexOf(SETTINGS[key]))]);
        select.onchange=()=>{
            SETTINGS[key]=values[select.selectedIndex];
            if(key==="autoFX" && SETTINGS.autoFX!=null) SETTINGS.lastMacro=SETTINGS.autoFX;
            if(key==="vblank" && Tracker.isPlaying()) Tracker.stop();
            if(key==="classicClick" && !SETTINGS.classicClick) Tracker.stopClicks();
            Settings.saveSettings();
            root.dispatchEvent(new Event("classicsetup"));
            if(key==="metroChannel" && SETTINGS.metroChannel && !Tracker.getInstrument(31)?.sample.length)
                message("Load sample 1F for the channel metronome");
        };
    }
    choice("Record","recordSong",["PATT","SONG"]);
    choice("Sample","sampleZero",["Current","00"]);
    choice("Transpose","transposeSample",["All","Sample"]);
    const ids=SETTINGS.fxMacros.map((_,i)=>i).filter(i=>SETTINGS.fxMacros[i]);
    choice("Auto FX","autoFX",["Off",...ids.map(i=>i+" / "+SETTINGS.fxMacros[i])],[null,...ids]);
    choice("Timing","vblank",["CIA","VBlank"]);
    choice("Filter","amigaFilter",["Off","On"]);
    choice("Notes","flatNotes",["Sharp","Flat"]);
    choice("BlankZero","blankZero",["Off","On"]);
    choice("Metro","classicClick",["Off","On"]);
    choice("Metro CH","metroChannel",["Click","1","2","3","4"],[0,1,2,3,4]);
    const rows=Array.from({length:64},(_,i)=>i+1);
    choice("Metro rows","metroRows",rows,rows);
    const scope=field("Scope",["Track","Pattern"],"Track");
    const a=Tracker.getCurrentInstrumentIndex();
    const to=field("Swap with",slots,hex(a===31?1:a+1));
    function modify(remove){
        if(Tracker.isPlaying()) return "Stop playback first";
        const b=parseInt(to.value,16), pattern=Tracker.getCurrentPatternData(), cells=[];
        if(!remove && a===b) return "Choose a different sample";
        for(const row of pattern) row.forEach((note,ch)=>{
            if(!scope.selectedIndex && ch!==Editor.getCurrentTrack()) return;
            if(note.instrument===a || (!remove && note.instrument===b)) cells.push(note);
        });
        if(!cells.length) return "No matching notes";
        const before=cells.map(n=>n.duplicate());
        const after=before.map(n=>remove?{}:{...n,instrument:n.instrument===a?b:a});
        change(before,after,values=>{
            cells.forEach((n,i)=>n.populate(values[i]));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },"Edit cells");
        return cells.length+" cells changed / Undo in Edit Op.";
    }
    button("Exchange "+hex(a),()=>modify(false));
    button("Delete "+hex(a),()=>modify(true));
    message("Metro CH uses SMP 1F / Auto FX uses stored macros / Delete clears cells");
}

export function copperPage({button,field,root,message}){
    const target=field("Colors",["VU","Spectrum"],"VU");
    const key=()=>target.selectedIndex?"spectrumColors":"vuColors";
    const inputs=Array.from({length:5},(_,i)=>{
        const label=document.createElement("label"), input=document.createElement("input");
        input.type="color";
        label.textContent="Color "+(i+1);
        label.append(input);
        target.parentElement.parentElement.append(label);
        input.oninput=()=>apply(inputs.map(el=>el.value));
        return input;
    });
    function refresh(){inputs.forEach((el,i)=>el.value=SETTINGS[key()][i]);}
    function apply(colors){
        SETTINGS[key()]=colors;
        if(!target.selectedIndex) SETTINGS.vuStyle="Custom";
        refresh();
        Settings.saveSettings();
        root.dispatchEvent(new Event("classicsetup"));
    }
    target.onchange=refresh;
    button("Spread",()=>{
        const colors=SETTINGS[key()];
        const rgb=c=>c.slice(1).match(/../g).map(s=>parseInt(s,16));
        const a=rgb(colors[0]), b=rgb(colors[4]);
        apply(colors.map((_,i)=>"#"+a.map((v,j)=>hex(Math.round(v+(b[j]-v)*i/4))).join("")));
    });
    for(const [label,n] of [["Rotate <",1],["Rotate >",-1]]) button(label,()=>{
        const c=SETTINGS[key()];
        apply([...c.slice(n),...c.slice(0,n)]);
    });
    button("Reset colors",()=>apply(classicDefaults()[key()]));
    refresh();
    message("1 = bottom / 5 = top / Spread blends the two end colors");
}
