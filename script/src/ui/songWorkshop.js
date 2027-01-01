import Tracker from "../tracker.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT} from "../enum.js";
import Note from "../models/note.js";
import {renderFrame} from "../audio/renderFrame.js";
import {planSong} from "../audio/songWav.js";
import State from "./stateManager.js";
import {change} from "./classicBlocks.js";
import {ask} from "./requester.js";

const seq=n=>Array.from({length:n},(_,i)=>i);
const pad=n=>String(n).padStart(3,"0");
const jump=n=>"B"+n.toString(16).toUpperCase().padStart(2,"0");

function windowFor(song,a,b){
    const {bpm,speed}=Tracker.getInitialTempo();
    const {rows,time}=planSong(song,bpm,speed);
    const first=rows.findIndex(s=>s.position===a.pos&&s.row===a.row);
    const last=rows.findIndex((s,i)=>i>=first&&s.position===b.pos&&s.row===b.row);
    if(first<0||last<0)throw Error("Unreachable A-B / check jumps, order and stops");
    return {start:rows[first].time,end:rows[last+1]?.time??time};
}

// A separate Web Audio voice keeps the tracker cursor free for editing.
// Render the lead-in too, so a sustained note at A keeps its phase and effects.
function startAB(ui,a,b){
    const {root,song,status,options,exit}=ui;
    const initial=windowFor(song,a,b);
    Audio.checkState();
    const ctx=Audio.context;
    let job,source,pending,timer,closed=false,revision=0;
    const handlers=[];
    function stop(){
        if(closed)return;
        closed=true;clearTimeout(timer);unsubscribe();
        for(const [event,id] of handlers)EventBus.off(event,id);
        job?.cancel();source?.stop();pending?.stop();
        delete root.stopAB;delete root.abLabel;
    }
    async function render(interval){
        const id=++revision;
        try{
            job?.cancel();
            job=renderFrame({...options(),...Tracker.getInitialTempo(),polishWindow:interval||windowFor(song,a,b)});
            const {channels,rate}=await job.result;
            if(closed||id!==revision)return;
            const voice=ctx.createBufferSource();
            voice.buffer=ctx.createBuffer(2,channels[0].length,rate);
            channels.forEach((data,i)=>voice.buffer.copyToChannel(data,i));
            voice.loop=true;
            voice.connect(ctx.destination);
            const now=ctx.currentTime+.01;
            if(pending&&pending.origin<=now){
                source=pending;pending=null;
            }
            if(source){
                const length=source.buffer.duration;
                voice.origin=source.origin+Math.ceil((now-source.origin)/length)*length;
                pending?.stop();
                source.stop(voice.origin);
                pending=voice;
            }else{
                voice.origin=now;source=voice;
            }
            voice.start(voice.origin);
        }catch(e){
            if(!closed&&id===revision){stop();status(e.message);}
        }
    }
    const unsubscribe=State.subscribe(()=>{
        clearTimeout(timer);
        timer=setTimeout(()=>render(),35);
    });
    for(const event of [EVENT.songLoaded,EVENT.patternTableChange,EVENT.playingChange])
        handlers.push([event,EventBus.on(event,()=>{if(event!==EVENT.playingChange||Tracker.isPlaying())stop();})]);
    root.stopAB=stop;
    root.abLabel="Loop "+pad(a.pos)+"/"+a.row+" - "+pad(b.pos)+"/"+b.row;
    exit(root.abLabel);
    if(!Tracker.isRecording())Tracker.toggleRecord();
    render(initial);
}

function orderPlan(song,op,start,end,dest,times){
    if(start>end)throw Error("Check From / To");
    const ids=seq(song.length),group=ids.slice(start,end+1);
    if(op==="Move"){
        if(dest>=start&&dest<=end+1)throw Error("Move outside selection");
        ids.splice(start,group.length);
        if(dest>end)dest-=group.length;
    }
    const inserted=Array.from({length:op==="Repeat"?times:1},()=>group).flat();
    if(ids.length+inserted.length>128)throw Error("Over 128 positions");
    ids.splice(dest,0,...inserted);
    const map=[];
    ids.forEach((old,i)=>{
        if(op==="Move"||i<dest||i>=dest+inserted.length)map[old]=i;
    });
    const table=song.patternTable.slice(),patterns=song.patterns.slice(),names=song.patternNames?.slice()||[];
    const copies=new Map(),report=[];
    ids.forEach((old,i)=>{
        let pat=song.patternTable[old];
        if(op==="Clone"&&i>=dest&&i<dest+group.length){
            if(!copies.has(pat)){
                const free=seq(100).find(n=>!patterns[n]&&!names[n]&&!song.patternTable.includes(n));
                if(free==null)throw Error("No free pattern");
                copies.set(pat,free);patterns[free]=patterns[pat];names[free]=names[pat]||"";
            }
            pat=copies.get(pat);
        }
        table[i]=pat;
    });
    for(const id of new Set(Array.from(table).slice(0,ids.length))){
        const pattern=patterns[id];
        if(!pattern)throw Error("Missing pattern "+id);
        const clone=Array.from(copies.values()).includes(id);
        const jumps=pattern.some(line=>line.some(n=>n.effect===11));
        if(!clone&&!jumps)continue;
        patterns[id]=pattern.map((line,r)=>line.map((note,c)=>{
            const n=Note();n.populate(note.duplicate());
            if(n.effect===11){
                const target=map[n.param];
                if(target==null)throw Error("Invalid "+jump(n.param)+" in pattern "+id);
                if(target!==n.param){
                    report.push("Pat "+id+" row "+r+" CH"+(c+1)+" "+jump(n.param)+" > "+jump(target));
                    n.param=target;
                }
            }
            return n;
        }));
    }
    return {table,patterns,names,length:ids.length,pos:dest,row:0,report};
}

export function songWorkshop(ui,name){
    const {song,field,button,row,pos,root,message,check,add,exit,dialog}=ui;
    const positions=seq(song.length);
    if(name==="Loop A-B"){
        const ap=field("Start POS",positions,pos),ar=field("Start row",seq(64),ui.range?.y??row);
        const bp=field("End POS",positions,pos),br=field("End row",seq(64),ui.range?.end??63);
        const saved=root.abPoints;
        if(saved?.song===song&&saved.order===song.patternTable.slice(0,song.length).join()){
            if(saved.a){ap.value=saved.a.pos;ar.value=saved.a.row;}
            if(saved.b){bp.value=saved.b.pos;br.value=saved.b.row;}
        }
        const points=()=>({song,order:song.patternTable.slice(0,song.length).join(),
            a:{pos:+ap.value,row:+ar.value},b:{pos:+bp.value,row:+br.value}});
        for(const k of ["a","b"])button("Set "+k.toUpperCase(),()=>{
            const p=points();p[k]={pos,row};
            if(k==="a")delete p.b;
            root.abPoints=p;exit(k.toUpperCase()+" "+pad(pos)+" / "+row);
        });
        button("Loop",()=>{
            check();const p=points();root.abPoints=p;
            startAB(ui,p.a,p.b);
        });
        message("Set A or B at cursor / Loop includes both rows / Space stops");
        return;
    }
    const from=field("From",positions,pos),to=field("To",positions,pos);
    const dest=field("Before POS",seq(song.length+1),song.length);
    const count=field("Repeats",seq(127).map(i=>i+1),2);
    const list=ui.list("Order preview"),info=add("div");info.className="workshop-info";
    let plan,operation,job,revision=0;
    function stop(){revision++;job?.cancel();ui.halt();}
    dialog.onmusicianstop=stop;ui.cleanup(stop);
    function show(s){
        list.replaceChildren(...seq(s.length).map(i=>{
            const p=s.table[i];
            return new Option(pad(i)+"   Pat "+p+"   "+(s.names[p]||""),i);
        }));
        list.selectedIndex=s.pos;
        info.textContent=s.report?.join("\n")||"No jump changes";
    }
    const before={table:song.patternTable.slice(),patterns:song.patterns.slice(),names:song.patternNames?.slice()||[],length:song.length,pos,row};
    function reset(){stop();plan=null;show(before);message("Select range and insertion point / last + 1 appends");}
    for(const control of [from,to,dest,count])control.onchange=reset;
    for(const op of ["Copy","Move","Repeat","Clone"])button(op,()=>{
        reset();check();
        plan=orderPlan(song,op,+from.value,+to.value,+dest.value,+count.value);
        operation=op;show(plan);
        message(op+" / "+plan.length+" POS / "+plan.report.length+" jump edits");
    });
    button("Listen",async()=>{
        stop();check();Audio.checkState();
        const id=revision;
        const order=plan||before;
        const s={...song,patternTable:order.table,patterns:order.patterns,length:order.length};
        const {bpm,speed}=Tracker.getInitialTempo();
        const {rows,time}=planSong(s,bpm,speed);
        const start=rows.find(r=>r.position===list.selectedIndex)?.time;
        if(start==null)throw Error("Unreachable position");
        job=renderFrame({...ui.options(),bpm,speed,audition:{order},polishWindow:{start,end:Math.min(start+30,time)}});
        const audio=await job.result;
        if(id===revision)ui.sound(audio,false);
    });
    button("Stop",stop);
    button("Use",async()=>{
        if(!plan)throw Error("Select Copy, Move, Repeat or Clone");
        stop();check();
        if(!await ask(name,"Use",operation+" / "+plan.length+" positions / "+plan.report.length+" jump changes?"))return;
        check();
        change(before,plan,s=>{
            song.patternTable=s.table.slice();song.length=s.length;song.patterns=s.patterns.slice();
            song.patternNames=s.names.slice();
            Tracker.setCurrentSongPosition(s.pos);Tracker.updatePatternTable(s.pos,s.table[s.pos]);
            Tracker.setCurrentPatternPos(s.row);
            EventBus.trigger(EVENT.songPropertyChange,song);
            EventBus.trigger(EVENT.patternChange,s.table[s.pos]);
        },operation+" positions",{row,afterRow:plan.row,retained:plan.patterns.filter((p,i)=>p!==before.patterns[i])});
        exit(operation+" / Undo");
    });
    reset();
}
