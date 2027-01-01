import State from "./stateManager.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import EventBus from "../eventBus.js";
import {EVENT} from "../enum.js";

const hex=i=>i.toString(16).toUpperCase().padStart(2,"0");
const number=n=>String(n).padStart(2,"0");
function label(a){
    if(!a)return "";
    if(a.instrument)return a.name+" SMP "+hex(a.instrument);
    return a.name+(a.pattern!=null?" P"+number(a.pattern):"")+
        (a.row!=null?" R"+number(a.row):"")+(a.track!=null?" CH"+(a.track+1):"");
}

export function textHistory(field,target,apply,name,instrument){
    let before,object,slot;
    field.addEventListener("focus",()=>{
        object=target();slot=instrument?.();before=slot?object.name:object.title;
    });
    field.addEventListener("blur",()=>{
        const edited=object;
        if(edited&&edited===target())State.value(before,field.value,v=>apply(edited,v),name,{instrument:slot});
        object=null;
    });
}

export function classicHistory(root,status,sampler,stop){
    const $=s=>root.querySelector(s);
    const edit=$("#edit-ops"),undo=$("[data-do=undo]"),redo=$("[data-do=redo]");
    const open=document.createElement("button");
    open.textContent="History";open.id="open-history";
    undo.after(open);
    const panel=document.createElement("dialog");
    panel.id="edit-history";panel.className="operator";
    panel.innerHTML='<h2>Triumph / History</h2><select aria-label="Edit history" size="9"></select><div class="pair"><button>Undo</button><button>Redo</button><button>Go To</button><button>Exit</button></div><p></p>';
    root.append(panel);
    const list=panel.querySelector("select"),[back,next,go,exit]=panel.querySelectorAll("button");
    function update(){
        const {undo:u,redo:r}=State.getHistory();
        undo.disabled=back.disabled=!u.length;
        redo.disabled=next.disabled=!r.length;
        undo.title="Undo "+label(u.at(-1));redo.title="Redo "+label(r.at(-1));
        if(edit.open){
            $("#edit-target").textContent="Ch "+(Editor.getCurrentTrack()+1)+" / Pat "+number(Tracker.getCurrentPattern());
            const field=$("#instrument-name");
            if(document.activeElement!==field)field.value=Tracker.getCurrentInstrument().name;
        }
        if(edit.open)$("#edit-result").textContent=[u.length&&undo.title,r.length&&redo.title].filter(Boolean).join(" / ")||"History empty";
        if(!panel.open)return;
        const rows=[null,...u,...r.slice().reverse()];
        list.replaceChildren(...rows.map((a,i)=>{
            const text=(i===u.length?"> ":"  ")+String(i).padStart(4,"0")+"  "+(a?label(a):"Start of history")+(i>u.length?"  REDO":"");
            const option=new Option(text,i);
            if(i===u.length)option.className="current-step";
            if(i>u.length)option.style.color="#aaa";
            return option;
        }));
        list.selectedIndex=u.length;
        const {bytes,limit}=State.stats();
        panel.querySelector("p").textContent=u.length+"/"+limit+" steps  /  "+r.length+" redo  /  ~"+Math.ceil(bytes/1024)+"K";
    }
    State.subscribe(()=>{if(edit.open)update();});
    State.beforeMove=live=>{
        if(!live&&Tracker.isPlaying())stop();
        if(!live)sampler.stop();
    };
    State.afterMove=(a,forward)=>{
        const song=Tracker.getSong();
        if(!Tracker.isPlaying()&&!a.instrument&&!Tracker.inFTMode()&&!root.hidden){
            let pos=forward?a.afterPos??a.pos:a.pos;
            if(a.pattern!=null&&song.patternTable[pos]!==a.pattern)pos=song.patternTable.slice(0,song.length).indexOf(a.pattern);
            if(pos>=0&&pos<song.length)Tracker.setCurrentSongPosition(pos);
            Tracker.setCurrentPattern(song.patternTable[Tracker.getCurrentSongPosition()]);
            const row=forward?a.afterRow??a.row:a.row;
            if(row!=null)Tracker.setCurrentPatternPos(row);
            if(a.track!=null)Editor.setCurrentCursorPosition(a.track*6);
        }
        status((forward?"Redo ":"Undo ")+label(a));
    };
    open.onclick=()=>{panel.showModal();update();list.focus();};
    exit.onclick=()=>panel.close();
    back.onclick=()=>EventBus.trigger(EVENT.commandUndo);
    next.onclick=()=>EventBus.trigger(EVENT.commandRedo);
    go.onclick=()=>State.goTo(list.selectedIndex);
    list.ondblclick=go.onclick;
    edit.addEventListener("toggle",update);
    panel.onclose=()=>{list.replaceChildren();edit.close();};
    update();
}
