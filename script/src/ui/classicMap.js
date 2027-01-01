import {SETTINGS,trackerUIs} from "../enum.js";
import {requesterOpen} from "./requester.js";

export const padKeys=["NumpadDivide","NumpadMultiply","NumpadSubtract","NumpadAdd","Numpad7","Numpad8","Numpad9","NumpadDecimal","Numpad4","Numpad5","Numpad6","Numpad1","Numpad2","Numpad3"];
const rows=[
    "Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 Delete",
    "Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace",
    "Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight",
    "ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter",
    "ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight",
    "Insert AltLeft Space Backslash ControlRight NumpadDivide NumpadMultiply NumpadSubtract NumpadAdd",
    "Numpad7 Numpad8 Numpad9 Numpad4 Numpad5 Numpad6 Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal NumpadEnter"
];
const labels={NumpadDivide:"N/",NumpadMultiply:"N*",NumpadSubtract:"N-",NumpadAdd:"N+",Escape:"Esc",Backquote:"~",Backspace:"Back",ControlLeft:"Ctrl",ControlRight:"R Ctrl",ShiftLeft:"Shift",ShiftRight:"R Shift",AltLeft:"Alt",BracketLeft:"[",BracketRight:"]",Comma:",",Period:".",Slash:"/",Semicolon:";",Quote:"'",Minus:"-",Equal:"=",Backslash:"\\",NumpadDecimal:"N.",NumpadEnter:"N Ent"};
const piano="ZSXDCVGBHNJMQ2W3ER5T6Y7UI9O0P".split("");
const notes="C C# D D# E F F# G G# A A# B".split(" ");
function describe(code,modifier){
    const [,,noise,star]=trackerUIs,profile=SETTINGS.keyboardProfile;
    const pad=SETTINGS.amigaKeys && [noise,star].includes(profile);
    const f=Number(code.slice(1)),digit=/^Digit/.test(code);
    const am=SETTINGS.amigaKeys,rc=profile==="Triumph";
    if(!modifier && /^Numpad/.test(code)){
        if(pad&&code==="NumpadDecimal")return "Mode";
        if(SETTINGS.drumPad&&/^Numpad[0-9]$/.test(code))return "Pad "+code.at(-1);
        if(!am||SETTINGS.drumPad)return "";
        if(code==="Numpad0")return "00";
        if(code==="NumpadEnter")return "Bank";
        return (padKeys.indexOf(code)+1).toString(16).padStart(2,"0");
    }
    if(modifier==="Shift"){
        if(am&&!SETTINGS.drumPad&&code==="Numpad0")return "0F";
        if(pad&&!SETTINGS.drumPad&&code==="NumpadDecimal")return "08";
        if(am&&profile===noise&&f>=6&&f<=9)return "Mute "+(f-5);
        if(am&&profile===noise&&[1,2].includes(f))return f===1?"SMP -":"SMP +";
        if(f>=6)return "Store";
        if(digit)return rc?"FX":"Save FX";
        return {Tab:"Prev",Delete:"Clear",Enter:"Insert",Backspace:"Pull"}[code];
    }
    if(modifier==="Ctrl+Shift"&&code==="KeyZ")return "Redo";
    if(modifier==="Ctrl"){
        if(digit&&!rc)return "Step";
        if(f>=6&&am)return "Record";
        return {KeyZ:"Undo",KeyY:"Redo",KeyB:"Mark",KeyC:"Copy",KeyV:"Paste",KeyX:"Cut",KeyS:"Save",KeyO:"Disk",Enter:"FX ↓",Backspace:"FX ↑"}[code];
    }
    if(modifier==="Alt"){
        if(digit&&!rc)return "FX";
        if(f>=6&&am)return "Play";
        return {KeyD:"Disk",KeyS:"Sample",KeyE:"Edit Op",KeyZ:"Mute 1",KeyX:"Mute 2",KeyC:"Mute 3",KeyV:"Mute 4",KeyM:"Metro",KeyG:"FX"}[code];
    }
    if(f>=6)return ["00","16","32","48","63"][f-6];
    if(f>0&&f<=(SETTINGS.fourthOctave?4:3))return "Oct "+f;
    if(/^(Key|Digit)/.test(code)){
        const index=piano.indexOf(code.at(-1));
        if(index>=0)return notes[index%12]+(1+Math.floor(index/12));
    }
    return {Escape:"Close",Tab:"Next",Insert:"Edit Op",Space:"Stop / Edit",ControlRight:"Pattern",ShiftRight:am?"Record":"Shift",
        Enter:profile===star?"Insert":rc?"Play":"Step",Backspace:profile===star?"Pull":"Back",Delete:profile===noise?"SMP/Del":"Delete",
        Backslash:rc?"":"Pad",Comma:"C2",Period:"D2",Slash:"E2",KeyL:"C#2",Semicolon:"D#2",BracketLeft:"F3",Equal:"F#3",BracketRight:"G3"}[code];
}
export function installMap(root){
    const map=document.createElement("dialog");
    map.id="key-map";map.setAttribute("aria-label","Keyboard map");
    map.innerHTML="<h2></h2><section></section><p></p><form method=dialog><output>Try a key</output><button>Close</button></form>";
    root.append(map);
    const keys=new Map();
    for(const row of rows){
        const line=document.createElement("div");
        for(const code of row.split(" ")){
            const key=document.createElement("button");
            key.innerHTML="<b></b><small></small>";
            key.firstChild.textContent=labels[code]||code.replace(/^(Key|Digit)/,"").replace("Numpad","N");
            key.onclick=()=>{
                const mod=({ShiftLeft:"Shift",ControlLeft:"Ctrl",AltLeft:"Alt"})[code];
                if(mod){
                    selected=selected===mod?"":mod;
                    draw(selected);
                }
                preview(code);
            };
            if(code==="Space")key.style.flex=4;
            keys.set(code,key);line.append(key);
        }
        map.querySelector("section").append(line);
    }
    let selected="";
    function draw(mod=""){
        map.querySelector("h2").textContent=SETTINGS.keyboardProfile+" / "+(SETTINGS.followTrackerUI?"Auto":"Locked")+" / "+(mod||"F1 notes");
        for(const [code,key] of keys){
            const text=describe(code,mod)||"";
            key.lastChild.textContent=text;
            key.classList.toggle("mapped",!!text);
        }
        map.querySelector("p").textContent="Preview only / Insert opens Edit Op. / Edit Op. X C V = cut copy paste track, Shift = pattern. "+
            ([trackerUIs[2],trackerUIs[3]].includes(SETTINGS.keyboardProfile)?"Num . mode / Shift+. 08 / Num Enter+. 18. ":"")+
            (SETTINGS.keyboardProfile===trackerUIs[3]?"Enter inserts and Backspace removes in Edit.":"");
    }
    function preview(code){
        const key=keys.get(code);
        map.querySelector("output").textContent=(key?.firstChild.textContent||code)+" / "+(key?.lastChild.textContent||"—");
    }
    map.addEventListener("toggle",()=>draw());
    root.querySelector("#open-key-map").onclick=()=>{draw();map.showModal();};
    root.addEventListener("classicsetup",()=>draw());
    draw();
    for(const type of ["keydown","keyup"])window.addEventListener(type,e=>{
        if(!map.open||requesterOpen())return;
        if(e.code==="Escape"||e.code==="Tab"||
            (e.target.closest?.("form") && ["Space","Enter"].includes(e.code))){e.stopImmediatePropagation();return;}
        e.preventDefault();e.stopImmediatePropagation();
        draw(e.ctrlKey||e.metaKey?(e.shiftKey?"Ctrl+Shift":"Ctrl"):e.altKey?"Alt":e.shiftKey?"Shift":"");
        keys.get(e.code)?.classList.toggle("pressed",type==="keydown");
        if(type==="keydown")preview(e.code);
    },true);
    map.onclose=()=>{selected="";for(const el of keys.values())el.classList.remove("pressed");};
}
