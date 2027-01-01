import {ask} from "./requester.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Midi from "../audio/midi.js";
import Audio from "../audio.js";
import Input from "./input.js";
import Settings from "../settings.js";
import {EVENT,SETTINGS,STEREOSEPARATION,classicDefaults,vuStyles,trackerUIs,vuKey} from "../enum.js";
import EventBus from "../eventBus.js";
import StateManager from "./stateManager.js";
import {changeNotes,markedRange} from "./classicBlocks.js";

const digits=Array.from({length:10},(_,i)=>(i+1)%10);
const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
const current=()=>Tracker.getCurrentPatternData()[Tracker.getCurrentPatternPos()][Editor.getCurrentTrack()];
const fx=note=>note.effect.toString(16).toUpperCase()+hex(note.param);
const macros=()=>SETTINGS.fxMacros;
const save=()=>Settings.saveSettings();

function insert(code){
    const note=current();
    const action=StateManager.createNoteUndo(Tracker.getCurrentPattern(),Editor.getCurrentTrack(),Tracker.getCurrentPatternPos(),note);
    note.effect=parseInt(code[0],16);
    note.param=parseInt(code.slice(1),16);
    action.data[0].to=note.duplicate();
    StateManager.registerEdit(action);
    EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
}

export function musicShortcut(e,status){
    if(SETTINGS.keyboardProfile!=="Triumph" && e.code==="Backslash" && !e.metaKey && !e.ctrlKey && !e.altKey){
        if(!e.repeat){
            cyclePads();
            status(SETTINGS.drumPad?SETTINGS.padPreview?". Preview":".. Play / Record":"Sample select");
        }
        return true;
    }
    if(SETTINGS.keyboardProfile!=="Triumph" && !e.metaKey && !Tracker.isPlaying() && /^Digit[0-9]$/.test(e.code)){
        const d=Number(e.code.at(-1));
        if(e.ctrlKey){
            SETTINGS.editStep=d;
            save();
            status("Step "+d);
            return true;
        }
        if(e.shiftKey || e.altKey){
            if(e.repeat) return true;
            if(e.shiftKey){
                macros()[d]=fx(current());
                SETTINGS.lastMacro=d;
                save();
                status("Stored "+macros()[d]);
            }else if(macros()[d]){
                insert(macros()[d]);
                status("FX "+macros()[d]);
            }else status("Empty macro");
            return true;
        }
    }
    if(e.altKey && !e.ctrlKey && !e.metaKey && ["KeyM","KeyI"].includes(e.code)){
        if(!e.repeat){
            if(e.code==="KeyM"){
                SETTINGS.classicClick=!SETTINGS.classicClick;
                if(!SETTINGS.classicClick) Tracker.stopClicks();
                save();
                status("Metro "+(SETTINGS.classicClick?"On":"Off"));
            }else{
                const id=SETTINGS.lastMacro??macros().findIndex(Boolean);
                SETTINGS.autoFX=SETTINGS.autoFX==null && macros()[id]?id:null;
                status(SETTINGS.autoFX!=null?"Auto FX "+macros()[id]:macros()[id]?"Auto FX off":"Store a macro first");
            }
        }
        return true;
    }
    if(e.altKey || e.ctrlKey || e.metaKey) return false;
    const digit=Number(e.code.at(-1));
    if(e.shiftKey && /^Digit[0-9]$/.test(e.code) && Tracker.isRecording() && !Tracker.isPlaying()){
        if(!e.repeat){
            const code=macros()[digit];
            if(code) insert(code);
            status(code?"FX "+code:"Empty macro / Edit Op.");
        }
        return true;
    }
    if(!SETTINGS.drumPad || !/^Numpad[0-9]$/.test(e.code)) return false;
    if(!e.repeat){
        const [slot,index]=SETTINGS.padMap[digit];
        if(!SETTINGS.padPreview && Tracker.isRecording() && Editor.getCurrentTrackPosition()!==0)
            Editor.setCurrentTrackPosition(0);
        Input.handleNoteOn(index,e.code,undefined,undefined,e.key,e.timeStamp,e.code,slot,SETTINGS.padPreview);
        status("Pad "+digit+" / SMP "+hex(slot));
    }
    return true;
}

export function macroPage({button,field,message}){
    let selected=1;
    const controls=digits.map(n=>button("Shift "+n,()=>{selected=n;refresh();}));
    const values=Array.from("0123456789ABCDEF");
    const selectors=["FX","High","Low"].map(label=>field(label,values,"0"));
    function set(code){selectors.forEach((s,i)=>s.value=code[i]);}
    function refresh(){
        digits.forEach((d,i)=>{
            controls[i].textContent="Shift "+d+" / "+(macros()[d]||"---");
            controls[i].ariaPressed=String(d===selected);
        });
        set(macros()[selected]||fx(current()));
        message((SETTINGS.keyboardProfile==="Triumph"?"Shift + digit inserts":"Shift stores / Alt inserts")+" FX / Current "+fx(current()));
    }
    button("Read row",()=>set(fx(current())));
    button("Store",()=>{SETTINGS.lastMacro=selected;macros()[selected]=selectors.map(s=>s.value).join("");save();refresh();});
    button("Clear",()=>{macros()[selected]="";
        if(SETTINGS.autoFX===selected) SETTINGS.autoFX=null;
        if(SETTINGS.lastMacro===selected) SETTINGS.lastMacro=null;
        save();refresh();});
    button("Insert FX",async ()=>{
        const code=selectors.map(s=>s.value).join("");
        if(fx(current())!=="000" && !await ask("Edit Op.", "Replace", "Replace "+fx(current())+" with "+code+"?")) return "Cancelled";
        insert(code);
        return "Inserted "+code+" / Undo in Edit Op.";
    });
    refresh();
}

export function cyclePads(reverse=false){
    const mode=SETTINGS.drumPad?(SETTINGS.padPreview?2:1):0;
    const next=(mode+(reverse?2:1))%3;
    SETTINGS.drumPad=next!==0;
    SETTINGS.padPreview=next===2;
    save();
}

export function padFields({field,button,message}){
    const names=Array.from({length:36},(_,i)=>["C-","C#","D-","D#","E-","F-","F#","G-","G#","A-","A#","B-"][i%12]+(1+Math.floor(i/12)));
    const pad=field("Pad",digits,1);
    const sample=field("SMP",Array.from({length:31},(_,i)=>hex(i+1)),"01");
    const note=field("Pitch",names,"C-2");
    const toggle=button("Drum Pad",()=>{cyclePads();refresh();});
    function refresh(){
        const [slot,index]=SETTINGS.padMap[+pad.value];
        sample.value=hex(slot);
        note.value=names[index-13];
        toggle.ariaPressed=String(SETTINGS.drumPad);
        toggle.textContent="Drum Pad "+(SETTINGS.drumPad?SETTINGS.padPreview?"Preview":"On":"Off");
        message("Numpad "+pad.value+" / "+hex(slot)+" "+(Tracker.getInstrument(slot)?.name||"Empty")+" / "+note.value);
    }
    pad.onchange=refresh;
    sample.onchange=note.onchange=()=>{
        SETTINGS.padMap[+pad.value]=[parseInt(sample.value,16),note.selectedIndex+13];
        save();
        refresh();
    };
    refresh();
}

export function patternPage({button,field,message,more}){
    const marked=markedRange();
    const range=field("Scope",marked?["Block","Track","Pattern"]:["Track","Pattern"],marked?"Block":"Track");
    const channels=[1,2,3,4],ch=Editor.getCurrentTrack();
    const from=field("Swap CH",channels,ch+1),to=field("With CH",channels,(ch+1)%4+1);
    async function transform(op){
        const pattern=Tracker.getCurrentPatternData();
        const area=range.value==="Block"?marked:{x:range.value==="Track"?ch:0,right:range.value==="Track"?ch:3,y:0,end:63};
        const {y,end}=area;
        const columns=op==="Swap"?[from.value-1,to.value-1]:
            Array.from({length:area.right-area.x+1},(_,i)=>area.x+i);
        if(new Set(columns).size!==columns.length) return "Choose two different channels";
        const rows=pattern.slice(y,end+1).map(row=>columns.map(c=>row[c].duplicate()));
        const occupied=row=>row.some(n=>n.period||n.instrument||n.effect||n.param);
        const discarded=rows.filter((row,i)=>occupied(row) &&
            ((op==="Expand" && i*2>=rows.length)||(op==="Shrink" && i%2)));
        if(discarded.length && !await ask("Edit Op.", "Continue", op+" discards "+discarded.length+" occupied rows. Continue?")) return "Cancelled";
        const after=rows.map((row,i)=>{
            if(op==="Swap") return [row[1],row[0]];
            if(op==="Reverse") return rows[rows.length-1-i];
            const src=op==="Expand"?i/2:i*2;
            return rows[src]||row.map(()=>({}));
        });
        const changed=changeNotes(rows,after,items=>{
            items.forEach((row,i)=>row.forEach((n,j)=>pattern[y+i][columns[j]].populate(n)));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },op,{row:range.value==="Block"?y:Tracker.getCurrentPatternPos(),track:columns[0]});
        return changed?op+" / Rows "+y+"-"+end+" / Undo in Edit Op.":"No change";
    }
    button("Swap tracks",()=>transform("Swap"));
    for(const op of ["Expand","Shrink","Reverse"]) button(op,()=>transform(op));
    button("Copy FX",()=>{
        fxBuffer=Tracker.getCurrentPatternData().map(r=>({effect:r[ch].effect,param:r[ch].param}));
        return "64 FX copied from CH "+(ch+1);
    });
    const target=field("FX to CH",channels,(ch+1)%4+1);
    button("Paste FX",async ()=>{
        if(!fxBuffer) return "Copy FX first";
        const pattern=Tracker.getCurrentPatternData(),col=target.value-1;
        if(!await ask("Edit Op.", "Replace", "Replace all 64 effects on CH "+target.value+"?")) return "Cancelled";
        const changed=changeNotes(pattern.map(r=>({effect:r[col].effect,param:r[col].param})),fxBuffer,values=>{
            values.forEach((fx,i)=>Object.assign(pattern[i][col],fx));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },"Paste FX",{track:col});
        return changed?"Pasted FX / CH "+target.value:"No change";
    });
    button("More >",()=>more("Block",marked));
    message("Track = CH "+(ch+1)+" / Swap uses selected rows / Copy FX uses full track");
}
let fxBuffer;

export function memoryInfo(){
    const song=Tracker.getSong();
    const count=1+Math.max(0,...song.patternTable.slice(0,128));
    const samples=Tracker.getInstruments().slice(1,32).reduce((sum,i)=>{
        const n=i?.sample?.length||0;
        return sum+n+(n&1);
    },0);
    const size=1084+count*1024+samples;
    return {size,samples,free:SETTINGS.chipKiB*1024-size};
}

export function setupPage({root,field,button,message,extras}){
    const refresh=(persist=true)=>{
        root.dispatchEvent(new Event("classicsetup"));
        const {size,samples,free}=memoryInfo();
        message("MOD "+size+" B / Samples "+samples+" B"+(SETTINGS.chipKiB?
            " / "+Math.abs(free)+" B "+(free<0?"over":"free")+" (MOD only)":""));
        if(persist) save();
    };
    function select(label,key,values,labels=values){
        const f=field(label,labels,labels[values.indexOf(SETTINGS[key])]);
        if(key==="keyboardProfile") f.parentElement.className="keyboard-profile";
        f.onchange=()=>{
            SETTINGS[key]=values[f.selectedIndex];
            if(key==="stereoSeparation") Audio.setStereoSeparation(SETTINGS[key]);
            refresh();
        };
    }
    select("Chip RAM","chipKiB",[0,512,1024,2048],["Off","512K","1M","2M"]);
    select("Stereo","stereoSeparation",[STEREOSEPARATION.FULL,STEREOSEPARATION.BALANCED,STEREOSEPARATION.NONE],["Amiga","Phones","Mono"]);
    const vu=field("VU",["track","scope","off"],SETTINGS[vuKey()]);
    function syncVU(){
        vu.options[1].disabled=vuKey()!=="classicVU";
        vu.value=SETTINGS[vuKey()];
    }
    vu.onchange=()=>{SETTINGS[vuKey()]=vu.value;refresh();};
    syncVU();
    select("Colors","classicPalette",[false,true],["Triumph","PT"]);
    const style=field("VU Style",vuStyles,SETTINGS.vuStyle);
    style.parentElement.className="vu-style";
    const palette=document.createElement("div");
    palette.className="vu-palette";
    palette.setAttribute("role","group");
    palette.setAttribute("aria-label","Custom VU colors, low to high");
    function preview(){
        palette.hidden=style.value!=="Custom";
        palette.style.setProperty("--strip",SETTINGS.vuColors.join(","));
    }
    for(const [i,color] of SETTINGS.vuColors.entries()){
        const input=document.createElement("input");
        input.type="color";
        input.value=color;
        input.setAttribute("aria-label","VU color "+(i+1));
        input.title=["Bottom","25%","Middle","75%","Top"][i];
        input.oninput=()=>{
            SETTINGS.vuColors[i]=input.value;
            preview();
            root.querySelector(".meters").style.setProperty("--custom-vu",SETTINGS.vuColors.join(","));
        };
        input.onchange=save;
        palette.append(input);
    }
    style.onchange=()=>{
        SETTINGS.vuStyle=style.value;
        preview();
        refresh();
        if(!palette.hidden) message("Custom VU / Select colors from bottom (left) to top (right)");
    };
    preview();
    style.parentElement.after(palette);
    const skin=field("Tracker UI",trackerUIs,SETTINGS.trackerUI);
    const keys=field("Keyboard Profile",[...trackerUIs,"Triumph"],SETTINGS.keyboardProfile);
    for(const el of [skin,keys]) el.parentElement.className="keyboard-profile";
    const follow=button("Follow tracker UI",()=>setKeys(true,skin.value));
    const lock=button("Lock ProTracker keys",()=>setKeys(false,trackerUIs[0]));
    function syncKeys(){
        follow.ariaPressed=String(SETTINGS.followTrackerUI);
        lock.ariaPressed=String(!SETTINGS.followTrackerUI && keys.value===trackerUIs[0]);
    }
    function setKeys(auto,name){
        SETTINGS.trackerUI=skin.value;
        syncVU();
        SETTINGS.followTrackerUI=auto;
        SETTINGS.keyboardProfile=keys.value=name;
        syncKeys();
        refresh();
        message("Keys / "+name+(auto?" / Auto":" / Locked"));
    }
    syncKeys();
    skin.onchange=()=>setKeys(SETTINGS.followTrackerUI,SETTINGS.followTrackerUI?skin.value:keys.value);
    keys.onchange=()=>setKeys(false,keys.value);
    button("Key Map",()=>root.querySelector("#key-map").showModal());
    select("4th octave","fourthOctave",[false,true],["Off","On"]);
    select("Edit step","editStep",[0,1,2,3,4,5,6,7,8,9,16]);
    select("Rec grid","recordGrid",[0,1,2,4,8,16]);
    for(const [label,key] of [["Amiga keys","amigaKeys"],["PT loops","pt23Loops"],["Metronome","classicClick"],["Count in","countIn"]])
        select(label,key,[false,true],["Off","On"]);
    const midi=field("MIDI",["Off","Note","Velocity"],SETTINGS.midi==="enabled"?"Velocity":SETTINGS.midi==="enabled-note"?"Note":"Off");
    const channel=field("MIDI CH",["All",...Array.from({length:16},(_,i)=>i+1)],Midi.channel()||"All");
    channel.onchange=()=>{Midi.select(channel.selectedIndex);save();message(Midi.info());};
    async function connect(){
        if(midi.value==="Off"){
            SETTINGS.midi="disabled";
            Midi.disable();
        }else{
            Audio.checkState();
            message("Connecting MIDI...");
            const result=await Midi.enable();
            if(!result) return;
            SETTINGS.midi=Midi.isEnabled()?(midi.value==="Velocity"?"enabled":"enabled-note"):"disabled";
            if(!Midi.isEnabled()) midi.value="Off";
            if(midi.isConnected) message(result);
        }
        save();
    }
    midi.onchange=()=>{connect();if(midi.value==="Off") message("MIDI off");};
    button("System",()=>extras("System"));
    button("Palette",()=>extras("Palette"));
    button("MIDI status",()=>Midi.info());
    button("Defaults",async ()=>{
        if(!await ask("Edit Op.", "Restore", "Restore Classic defaults? Keep macro codes and pad assignments.")) return;
        const {fxMacros,padMap,...defaults}=classicDefaults();
        Object.assign(SETTINGS,defaults,{keyRepeat:false,sampleZero:false,autoFX:null});
        Object.assign(SETTINGS,{classicVU:"track",classicPalette:false,amigaKeys:true,pt23Loops:false});
        Midi.disable();
        Midi.select(0);
        SETTINGS.midi="disabled";
        Audio.setStereoSeparation(STEREOSEPARATION.BALANCED);
        refresh();
        root.querySelector('#classic-tools nav button[aria-pressed="true"]').click();
    });
    refresh(false);
}
