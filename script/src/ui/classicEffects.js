import {effects,effectFor,notes,explainValue} from "./effectExamples.js";
import {exampleMod,exampleRows} from "./effectDemo.js";
import {renderFrame} from "../audio/renderFrame.js";
import Audio from "../audio.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";

export function classicEffects(root){
    const dialog=root.querySelector("#effects");
    const $=id=>dialog.querySelector("#fx-"+id);
    const list=$("list"),pattern=$("pattern"),status=$("status");
    const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
    let effect=effects[0],job,source,animation,revision=0;
    for (const item of effects) list.add(new Option(item.code+"  "+item.name,item.code));

    function stop(){
        revision++;
        job?.cancel();
        job=undefined;
        source?.stop();
        source=undefined;
        cancelAnimationFrame(animation);
        $("play").ariaPressed=$("plain").ariaPressed="false";
        $("stop").disabled=true;
        status.textContent="100 BPM / Speed 06";
        pattern.querySelector(".playing")?.classList.remove("playing");
        if (pattern.dataset.plain==="true") showRows(false);
    }
    function showRows(plain){
        pattern.dataset.plain=String(plain);
        pattern.replaceChildren();
        exampleRows(effect,plain).forEach(({key,fx,active,target},i)=>{
            const line=document.createElement("div");
            const number=target===undefined?"00 "+hex(i):"01 "+hex(target);
            const note=notes[key.toUpperCase()]?.[0] || "---";
            const sample=key==="-" || key!==key.toUpperCase()?"00":"01";
            line.textContent=number+"  "+note+" "+sample+" ";
            const code=document.createElement("span");
            code.textContent=fx;
            if (active && !plain) code.className="highlight";
            line.append(code);
            pattern.append(line);
        });
    }
    function select(item){
        stop();
        effect=item;
        list.value=item.code;
        const code=$("lookup").value;
        $("value").textContent=code.length===3?code+" = "+explainValue(code):"";
        $("description").textContent=item.description;
        showRows(false);
    }
    function open(){
        const note=Tracker.getCurrentPatternData()?.[Tracker.getCurrentPatternPos()]?.[Editor.getCurrentTrack()];
        const code=(note?.effect||0).toString(16).toUpperCase()+hex(note?.param||0);
        $("lookup").value=code==="000"?"":code;
        select(effectFor(code)||effects[0]);
        dialog.showModal();
        dialog.scrollTop=0;
        list.focus({preventScroll:true});
    }
    async function play(plain){
        stop();
        const token=revision;
        Audio.checkState();
        const ctx=Audio.context;
        showRows(plain);
        $(plain?"plain":"play").ariaPressed="true";
        $("stop").disabled=false;
        status.textContent="Preparing ...";
        let timeline;
        try {
            job=renderFrame({buffer:exampleMod(effect,plain),modern:true,pt23Loops:true,bpm:100,speed:6,
                onTimeline:steps=>{timeline=steps;}});
            const blob=await job.result;
            if (token!==revision) return;
            // Read in the live document after the render frame is gone.
            const buffer=await ctx.decodeAudioData(await new Blob([blob]).arrayBuffer());
            if (token!==revision) return;
            const node=ctx.createBufferSource();
            source=node;
            node.buffer=buffer;
            node.connect(ctx.destination);
            node.onended=()=>{if (source===node) stop();};
            const start=ctx.currentTime;
            node.start(start);
            status.textContent=plain?"Without FX":"With FX";
            let index=-1;
            function tick(){
                if (source!==node) return;
                const elapsed=ctx.currentTime-start;
                while (timeline[index+1]?.time<=elapsed){
                    const {position,row}=timeline[++index];
                    const visible=position?4+row-timeline[4].row:row;
                    pattern.querySelector(".playing")?.classList.remove("playing");
                    pattern.children[visible]?.classList.add("playing");
                }
                animation=requestAnimationFrame(tick);
            }
            tick();
        } catch(error){
            if (token!==revision) return;
            stop();
            status.textContent=error.message;
        }
    }
    list.onchange=()=>{
        $("lookup").value="";
        select(effects[list.selectedIndex]);
    };
    $("lookup").oninput=e=>{
        const input=e.target;
        input.value=input.value.toUpperCase().replace(/[^0-9A-F]/g,"");
        if (input.value) select(effectFor(input.value.padEnd(3,"0")));
        else $("value").textContent="";
    };
    for(const [id,delta] of [["prev",-1],["next",1]]) $(id).onclick=()=>{
        list.selectedIndex=(list.selectedIndex+delta+effects.length)%effects.length;
        list.onchange();
    };
    $("plain").onclick=()=>play(true);
    $("play").onclick=()=>play(false);
    $("stop").onclick=stop;
    $("close").onclick=()=>dialog.close();
    dialog.onclose=stop;
    return open;
}
