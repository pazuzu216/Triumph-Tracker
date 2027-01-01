import {ask} from "./requester.js";
import {keys} from "./classicKeys.js";
import Settings from "../settings.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import EventBus from "../eventBus.js";
import Note from "../models/note.js";
import StateManager,{notesDiffer} from "./stateManager.js";
import {EVENT,SETTINGS} from "../enum.js";

export function change(from,to,setValue,name="Edit",meta={}){
    const pos=Tracker.getCurrentSongPosition();
    setValue(to);
    StateManager.value(from,to,setValue,name,{pos,afterPos:Tracker.getCurrentSongPosition(),...meta});
}

export function changeNotes(from,to,setValue,name,meta){
    if(!notesDiffer(from,to))return false;
    change(from,to,setValue,name,meta);
    return true;
}

let clipboard, muteMask;
function clonePattern(){
    const song=Tracker.getSong(), pos=Tracker.getCurrentSongPosition();
    const index=song.patterns.length;
    if(index>=100) throw Error("No free pattern");
    const copy=Tracker.getCurrentPatternData().map(row=>row.map(note=>{
        const n=Note();
        n.populate(note.duplicate());
        return n;
    }));
    const old=song.patternTable[pos];
    change(old,index,n=>{
        if(n===index) song.patterns[index]=copy;
        else if(song.patterns.length===index+1) song.patterns.pop();
        Tracker.updatePatternTable(pos,n);
    },"Clone pattern",{retained:copy});
    return "Cloned to pattern "+index;
}

async function loop(){
    const sample=Tracker.getCurrentInstrument().sample;
    const {data,length}=sample;
    let best=Infinity,start,end;
    // Match amplitude and slope around even byte boundaries in the sustain.
    const tail=(length-2)&~1;
    if(tail<32) throw Error("Choose a longer sample");
    for(let a=(tail>>2)&~1;a<tail/2;a+=2){
        const b=tail;
        const score=Math.abs(data[a]-data[b])+Math.abs(data[a+1]-data[a]-data[b+1]+data[b]);
        if(score<best){best=score;start=a;end=b;}
    }
    if(!await ask("Sampler", "Use loop", "Use loop "+start+" to "+end+"?")) return "Cancelled";
    change({...sample.loop},{...sample.loop,enabled:true,start,length:end-start},value=>{
        Object.assign(sample.loop,value);
        EventBus.trigger(EVENT.samplePropertyChange,sample);
    },"Set loop",{instrument:Tracker.getCurrentInstrumentIndex()});
    return "Loop set / Undo to restore";
}

let mark,lastMark;
function remember({x,y,end,right}){
    lastMark={pattern:Tracker.getCurrentPatternData(),start:{x,y},finish:{y:end,x:right}};
}
export function rowEdit(op){
    const x=Editor.getCurrentTrack(),y=Tracker.getCurrentPatternPos();
    const pattern=Tracker.getCurrentPatternData();
    if(op==="Recall"){
        if(lastMark?.pattern!==pattern) return "No previous block in this pattern";
        mark=lastMark;
        return "Block recalled";
    }
    if(op==="Kill") return block("Clear",{x,right:x,y,end:63});
    const pull=op==="Pull",push=op==="Push";
    if(!y && !push) return "Already at top";
    const first=pull?y-1:y;
    const cells=pattern.slice(first,push||pull?64:first+1).map(r=>r[x]);
    const before=cells.map(({effect,param})=>({effect,param}));
    const above=pattern[y-1]?.[x];
    const after=push||pull?before.map((_,i)=>before[i+(push?-1:1)]||{effect:0,param:0}):
        [{effect:above.effect,param:Math.max(0,Math.min(255,above.param+op))}];
    changeNotes(before,after,values=>{
        values.forEach((v,i)=>Object.assign(cells[i],v));
        EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
    },"Row FX",{row:y,track:x});
    if(pull) Tracker.setCurrentPatternPos(first);
    return "FX / "+(push||pull?op:"Copied from above");
}
export function rowTools({button,root,message}){
    button("Polyphonize Block",polyPaste);
    for(const [label,op] of [["FX above",0],["FX +1",1],["FX -1",-1],["Push FX","Push"],["Pull FX","Pull"],["Recall block","Recall"],["Kill to end","Kill"]]){
        button(label,()=>{
            const result=rowEdit(op);
            root.querySelector(".roll").dispatchEvent(new Event("blockedit"));
            return result;
        });
    }
    const toggle=button("",()=>{SETTINGS.transDel=!SETTINGS.transDel;Settings.saveSettings();refresh();});
    function refresh(){toggle.textContent="TransDel "+(SETTINGS.transDel?"On":"Off");}
    refresh();
    message("TransDel clears out-of-range notes / Kill clears this track from cursor");
}
const point=()=>({y:Tracker.getCurrentPatternPos(),x:Editor.getCurrentTrack()});
export function markedRange(){
    if(!mark || mark.pattern!==Tracker.getCurrentPatternData()) return;
    const a=mark.start,b=mark.finish||point();
    return {y:Math.min(a.y,b.y),end:Math.max(a.y,b.y),x:Math.min(a.x,b.x),right:Math.max(a.x,b.x)};
}
export function markTo(y,x){
    mark={pattern:Tracker.getCurrentPatternData(),start:point(),finish:{y,x}};
}

export function block(op,{y,x,end,right}){
    const pattern=Tracker.getCurrentPatternData();
    const paste=["Paste","Mix","FX"].includes(op);
    if(paste && !clipboard) throw Error("Copy a block first");
    const h=paste?clipboard.length:end-y+1, w=paste?clipboard[0].length:right-x+1;
    if(h<1||w<1||y+h>64||x+w>4) throw Error("Block outside pattern");
    if(!paste) remember({x,y,end,right});
    const saved=pattern.slice(y,y+h).map(r=>r.slice(x,x+w).map(n=>n.duplicate()));
    if(op==="Up" || op==="Down"){
        const {changed,skipped}=Editor.transposeMod(op==="Up"?1:-1,true,{x,y,end,right});
        return changed+" shifted / "+skipped+" skipped";
    }
    if(op==="Insert" || op==="Delete"){
        const before=pattern.slice(y).map(r=>r.slice(x,x+w).map(n=>n.duplicate()));
        const after=before.map((_,i)=>before[i+(op==="Insert"?-h:h)]||Array.from({length:w},()=>({})));
        changeNotes(before,after,rows=>{
            rows.forEach((r,i)=>r.forEach((n,j)=>pattern[y+i][x+j].populate(n)));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },op+" rows",{row:y,track:x});
        mark=null;
        return op+" / "+h+" rows";
    }
    if(op==="Copy" || op==="Cut") clipboard=saved;
    if(op!=="Copy"){
        const result=saved.map((row,i)=>row.map((n,j)=>{
            if(!paste) return {};
            const src=clipboard[i][j];
            if(op==="Mix" && (n.period||n.instrument||n.effect||n.param)) return n;
            if(op==="FX") return {...n,effect:src.effect,param:src.param};
            return src;
        }));
        changeNotes(saved,result,cells=>{
            cells.forEach((r,i)=>r.forEach((n,j)=>pattern[i+y][x+j].populate(n)));
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },op+" block",{row:y,track:x});
    }
    mark=null;
    return op+" / "+h+" rows / "+w+" channels";
}

export function polyPaste(){
    if(clipboard?.[0].length!==1) return "Copy one channel first";
    const {y,x}=point(), pattern=Tracker.getCurrentPatternData();
    const route=keys.channels;
    if(!SETTINGS.useRoute && !route.length) return "Select Multi channels";
    let channel=SETTINGS.useRoute || route.includes(x)?x:route[0];
    const cells=clipboard.slice(0,64-y).map((_,i)=>{
        const cell=pattern[y+i][channel];
        channel=SETTINGS.useRoute?SETTINGS.multiRoute[channel]-1:route[(route.indexOf(channel)+1)%route.length];
        return cell;
    });
    const before=cells.map(c=>c.duplicate());
    changeNotes(before,before.map((n,i)=>{
        const [src]=clipboard[i];
        return src.period || src.instrument?src:{...n,effect:src.effect,param:src.param};
    }),rows=>{
        rows.forEach((n,i)=>cells[i].populate(n));
        EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
    },"Poly paste",{row:y,track:x});
    return "Poly / "+cells.length+" rows";
}

export function ptEdit(e){
    const {x,y}=point();
    if(e.code==="Delete"){
        const cell=Tracker.getCurrentPatternData()[y][x], old=cell.duplicate();
        changeNotes(old,e.shiftKey?{}:e.altKey?{...old,effect:0,param:0}:{effect:old.effect,param:old.param},v=>{
            cell.populate(v);
            EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
        },"Delete",{row:y,track:x,live:true});
        Tracker.setCurrentPatternPos((y+SETTINGS.editStep)%64);
        return true;
    }
    if((e.shiftKey||e.altKey) && ["Enter","Backspace"].includes(e.code)){
        const del=e.code==="Backspace",row=del?y-1:y;
        if(row>=0){
            block(del?"Delete":"Insert",{x:e.altKey?0:x,right:e.altKey?3:x,y:row,end:row});
            Tracker.setCurrentPatternPos(row);
        }
        return true;
    }
    return false;
}

export function blockShortcut(e,status){
    const range=markedRange();
    if(Tracker.isRecording() && !e.shiftKey && !e.metaKey){
        const op=e.altKey?({Quote:0,Equal:1,Minus:-1})[e.code]:
            e.ctrlKey?({Enter:"Push",Backspace:"Pull",KeyK:"Kill",KeyN:"Recall"})[e.code]:undefined;
        if(op!==undefined){
            if(!e.repeat) status(rowEdit(op));
            return true;
        }
    }
    if(range && e.code==="Escape"){remember(range);mark=null;return true;}
    if(!(e.ctrlKey||e.metaKey)||e.altKey) return false;
    if(e.code==="KeyB"){
        if(!e.repeat){
            if(range && !mark.finish) mark.finish=point();
            else mark={pattern:Tracker.getCurrentPatternData(),start:point()};
            status(mark.finish?"Block marked":"Mark / move then Ctrl+B");
        }
        return true;
    }
    if(range && ["KeyL","KeyH"].includes(e.code)){
        if(!e.repeat) status(block(e.code==="KeyH"?"Up":"Down",range));
        return true;
    }
    const op=({KeyC:"Copy",KeyX:"Cut",KeyV:e.shiftKey?"Mix":"Paste",KeyJ:"Mix"})[e.code];
    if(!op || (["Copy","Cut"].includes(op)?!range:!clipboard)) return false;
    if(!e.repeat) try{status(block(op,["Copy","Cut"].includes(op)?range:point()));}catch(error){status(error.message);}
    return true;
}

export function editPage({field,button,root,more,show}){
    const track=Editor.getCurrentTrack(), row=Tracker.getCurrentPatternPos();
    const range=n=>Array.from({length:n},(_,i)=>i);
    const m=markedRange();
    const first=field("From row",range(64),m?.y??row), last=field("To row",range(64),m?.end??row);
    const left=field("From CH",[1,2,3,4],(m?.x??track)+1), right=field("To CH",[1,2,3,4],(m?.right??track)+1);
    for(const op of ["Copy","Paste","Clear","Cut","Mix","FX","Up","Down","Insert","Delete"]) button(op+" block",()=>{
        const result=block(op,{y:+first.value,end:+last.value,x:left.value-1,right:right.value-1});
        root.querySelector(".roll").dispatchEvent(new Event("blockedit"));
        return result;
    });
    const music=name=>root.dispatchEvent(new CustomEvent("musician",{detail:{name,range:{y:+first.value,end:+last.value,x:left.value-1,right:right.value-1}}}));
    button("Keep Last",()=>music("Keep Last"));
    button("Riffs",()=>music("Riff Library"));
    button("Row tools",()=>show("Rows"));
    button("Clone pattern",clonePattern);
    button("Composer",()=>more("Composer"));
    if(!Tracker.inFTMode())button("Generate SMP",()=>root.dispatchEvent(new Event("samplegenerate")));
    for(const [label,key,values,initial] of [["Edit step","editStep",[0,1,2,3,4,5,6,7,8,9,16],1],
        ["Rec grid","recordGrid",[0,1,2,4,8,16],0]]){
        const select=field(label,values,SETTINGS[key]??initial);
        select.onchange=()=>{SETTINGS[key]=+select.value;Settings.saveSettings();};
    }
    for(const [name,key] of [["Metronome","classicClick"],["Count in","countIn"]]){
        const b=button(name,()=>{SETTINGS[key]=!SETTINGS[key];update();Settings.saveSettings();});
        function update(){b.ariaPressed=String(!!SETTINGS[key]);b.textContent=name+(SETTINGS[key]?" On":" Off");}
        update();
    }
    const solo=button(muteMask?"Unsolo":"Solo CH "+(track+1),()=>{
        const channels=[...root.querySelectorAll(".channels button")];
        const old=channels.map(b=>b.ariaPressed==="true");
        const next=muteMask||old.map((_,i)=>i!==track);
        muteMask=muteMask?null:old;
        channels.forEach((b,i)=>{if(old[i]!==next[i]) b.click();});
        solo.textContent=muteMask?"Unsolo":"Solo CH "+(track+1);
    });
    button("Suggest loop",loop);
    button("More >",()=>{
        if(+last.value<+first.value || +right.value<+left.value) return "Check row and channel range";
        more("Block",{y:+first.value,end:+last.value,x:left.value-1,right:right.value-1});
    });
}
