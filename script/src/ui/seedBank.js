import {ask} from "./requester.js";
import {seedRank,favorites} from "../fileformats/composerQuality.mjs";
import {livePreview} from "../audio/livePreview.js";
import {saveFile} from "../filesystem.js";
import {clockText} from "../fileformats/songLength.mjs";

// Keep unsaved results accessible even when the browser refuses storage.
const memory=new Map();
async function store(action,entry){
    const db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open("TriumphSeedBank",1);
        req.onupgradeneeded=()=>req.result.createObjectStore("songs",{keyPath:"id"});
        req.onsuccess=()=>resolve(req.result);
        req.onerror=()=>reject(req.error);
    });
    try{
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction("songs",action==="getAll"?"readonly":"readwrite");
            const songs=tx.objectStore("songs");
            const req=action==="getAll"?songs.getAll():songs[action](entry);
            tx.oncomplete=()=>resolve(req.result);
            tx.onabort=()=>reject(tx.error);
        });
    }finally{db.close();}
}
export function openBank({body,button,message,settings,model,validate,make,close,keep,build,auto,onBusy,onProgress,back,covers}){
    body.replaceChildren();
    const filter=document.createElement("select");
    filter.setAttribute("aria-label","Show songs");
    for(const name of ["All songs","Last batch","Favorites","Ranked","Themes"])filter.add(new Option(name,name));
    body.append(filter);
    const progress=document.createElement("div"),detail=document.createElement("div");
    const list=document.createElement("select");
    list.size=6;list.setAttribute("aria-label","Seed Bank");
    progress.className=detail.className="bank-status";
    body.append(progress,list,detail);
    let entries=[],visible=[],controller,player,playing,disposed=false,autoplay=false,waiting=false;
    let loading=!!auto;
    function cancelQueue(){
        loading=false;controller?.abort();
        if(!controller)onBusy();
    }
    const selected=()=>visible[list.selectedIndex];
    const announce=text=>{if(!disposed)message(text);};
    const rank=e=>{if(e.abc && e.rank===undefined)e.rank=seedRank(e.abc);return e.rank;};
    const title=e=>(e.favorite?"* ":"")+e.seed+" / "+(e.theme?"Theme ":"")+(e===playing?"PLAYING":e.state)+(e.seconds?" "+clockText(e.seconds):"")+(filter.value==="Ranked" && rank(e)!=null?" / "+rank(e)+"/100":"")+(e.audio?.overall!=null?" / Audio "+e.audio.overall:"")+(memory.has(e.id)?" RAM":"")+(/repetitive|Similar |Same rhythm|check tuning|same rhythm|local variations/i.test(e.report+" "+e.notice)?" !":"");
    function show(){
        const e=selected();
        detail.textContent=e?[e.settings?.style,e.settings?.prompt,e.audio?.text,e.notice,e.report,e.error].filter(Boolean).join(" / "):entries.length?"No matching songs":"Generate themes or choose Full Songs with Songs > 1";
        const bytes=entries.reduce((s,x)=>s+(x.buffer?.byteLength||0)+(x.abc?.length||0),0);
        list.title=entries.length+" entries";
        size.textContent="Bank "+(bytes/1048576).toFixed(2)+" MB / MOD + ABC";
        for(const b of [play,pick,save,fav])b.disabled=!e?.buffer;
        remove.disabled=!e||!!controller;
        pick.textContent=e?.theme?"Build Song":"Keep";
        pick.disabled ||= !!controller;
        cancel.disabled=!controller;
    }
    function refresh(){
        const id=selected()?.id;
        visible=entries.filter(e=>filter.value==="Themes"?e.theme:filter.value==="Favorites"?e.favorite:filter.value==="Last batch"?e.created===entries[0]?.created:true);
        if(filter.value==="Ranked")visible.sort((a,b)=>(rank(b)??-1)-(rank(a)??-1));
        list.replaceChildren(...visible.map((e,i)=>new Option((i+1)+"  "+title(e),e.id)));
        if(id)list.value=id;
        if(list.selectedIndex<0&&entries.length)list.selectedIndex=0;
        show();
    }
    function stop(){
        autoplay=waiting=false;
        player?.stop();player=null;playing=null;
        refresh();
    }
    function listen(i,all=false){
        stop();
        const e=visible[i];
        if(!e?.buffer)return;
        autoplay=all;list.selectedIndex=i;playing=e;refresh();
        announce("Seed "+e.seed+" / loading");
        player=livePreview(e.buffer,e.timingStart,0,text=>announce(e.seed+" / "+text),()=>{
            player=playing=null;refresh();
            if(autoplay)advance(visible.indexOf(e)+1);
            else announce("Finished / "+e.seed);
        });
    }
    function advance(from){
        const next=visible.findIndex((e,i)=>i>=from && (e.buffer||["WORK","WAIT"].includes(e.state)));
        if(next>=0 && !visible[next].buffer){waiting=true;announce("Waiting for next song");return;}
        if(next>=0)listen(next,true);
        else if(controller){waiting=true;announce("Waiting for next song");}
        else {stop();announce("Finished");}
    }
    function skip(step){
        for(let n=1;n<=visible.length;n++){
            const i=(list.selectedIndex+n*step+visible.length)%visible.length;
            if(visible[i].buffer)return listen(i);
        }
    }
    filter.onchange=()=>{stop();refresh();};
    list.onchange=()=>{stop();show();};
    list.ondblclick=()=>listen(list.selectedIndex);
    button("Prev",()=>skip(-1));
    const play=button("Listen",()=>listen(list.selectedIndex));
    button("Next",()=>skip(1));
    button("Play All",()=>{stop();advance(0);});
    button("Pause",()=>player?.pause());
    button("Stop audio",()=>{stop();announce("Stopped");});
    const cancel=button("Stop queue",cancelQueue);
    const pick=button("Keep",async()=>{
        const e=selected();
        if(e.theme && !model)return announce("Load model in Compose first");
        stop();await keep(e);leave();
        if(e.theme)return build(e);
    });
    const save=button("Save MOD",()=>{
        const e=selected();
        saveFile(new Blob([e.buffer],{type:"application/octet-stream"}),"Triumph-"+e.seed+".mod");
    });
    const fav=button("Favorite",async()=>{
        const e=selected();e.favorite=!e.favorite;await persist(e);refresh();
    });
    const remove=button("Delete",async()=>{
        const e=selected();
        if(!await ask("Seed Bank", "Delete", "Delete "+e.seed+" from Seed Bank?"))return;
        stop();
        try{await store("delete",e.id);}catch(err){if(!memory.has(e.id))throw err;}
        memory.delete(e.id);entries=entries.filter(x=>x!==e);refresh();
    });
    function dispose(){disposed=true;stop();controller?.abort();}
    function leave(){dispose();close();}
    button("Learn favorites",()=>{
        const profile=favorites(entries);
        if(!profile)return announce("Mark a favorite first");
        localStorage.setItem("Triumph.composer.favorites",JSON.stringify(profile));
        announce("Learned from "+profile.count+" / Sounds > Recall");
    });
    if(covers)button("Covers",covers);
    button("Back to setup",back);
    const size=document.createElement("div");size.className="bank-status";body.append(size);show();
    async function persist(e){
        try{await store("put",e);memory.delete(e.id);}
        catch{memory.set(e.id,e);announce("Storage unavailable / RAM only / Save MOD");}
    }
    async function start(){
        validate();
        filter.value="Last batch";
        stop();
        const used=new Set(entries.map(e=>e.seed)),queue=[];
        const started=Date.now();
        while(queue.length<auto){
            const seed=settings.firstSeed!=null?(settings.firstSeed+Math.imul(queue.length,0x9e3779b9))>>>0:crypto.getRandomValues(new Uint32Array(1))[0];
            if(settings.firstSeed==null && used.has(seed))continue;
            used.add(seed);queue.push({id:started+"-"+seed,created:started,ordinal:queue.length,seed,theme:settings.theme,state:"WAIT"});
        }
        entries=[...queue,...entries];
        const running=controller=new AbortController();
        refresh();list.selectedIndex=0;show();onBusy();
        let planner;
        try{
            const [{loadPlanner},{plan}]=await Promise.all([import("../audio/yueWebGPU.js"),import("../audio/yueTokens.js")]);
            const report=text=>{progress.textContent=text;};
            planner=await loadPlanner(model,report,running.signal);
            for(const [i,e] of queue.entries()){
                running.signal.throwIfAborted();
                e.state="WORK";refresh();onProgress(i,queue.length);
                const average=i?(Date.now()-started)/1000/i:0;
                const update=text=>{
                    const elapsed=(Date.now()-started)/1000;
                    report((i+1)+"/"+queue.length+" / "+clockText(elapsed)+(i?" / ETA "+clockText(Math.max(0,average*queue.length-elapsed)):"")+" / "+text);
                };
                try{
                    const result=await make(planner,plan,e.seed,running,update);
                    Object.assign(e,result,{state:"READY"});
                    await persist(e);
                }catch(error){
                    running.signal.throwIfAborted();
                    e.state="ERROR";e.error=error.message;
                }
                refresh();
                if(!disposed&&waiting&&e.buffer&&visible.includes(e))listen(visible.indexOf(e),true);
            }
        }finally{
            planner?.close();
            controller=null;loading=false;
            if(!disposed)onBusy();
            for(const e of queue)if(["WAIT","WORK"].includes(e.state))e.state="STOP";
            progress.textContent=queue.filter(e=>e.buffer).length+"/"+queue.length+" ready / "+clockText((Date.now()-started)/1000);
            if(waiting)stop();
            refresh();
        }
    }
    if(auto)queueMicrotask(()=>{if(!disposed)onBusy();});
    progress.textContent=settings.theme?"Select Theme / 4 bars":"Seed Bank / "+settings.parts.length+" patterns / "+settings.tempo+" BPM";
    announce(settings.theme?"Listen now / Build Song after queue ends or Stop queue":
        settings.soundOptions?.quality==="High" && settings.soundOptions?.sound==="Enhanced"?"High / up to 3 tries per weak phrase":"One attempt per seed / ! = check quality");
    store("getAll").catch(()=>{announce("Storage unavailable / RAM only");return [];}).then(saved=>{
        if(disposed)return;
        entries=[...new Map([...saved.map(e=>[e.id,e]),...memory]).values()]
            .sort((a,b)=>b.created-a.created||a.ordinal-b.ordinal);
        refresh();
        if(loading)start().catch(err=>{
            loading=false;
            if(!disposed){onBusy();if(err.name!=="AbortError")announce(err.message);}
        });
    });
    return {dispose,stop,get busy(){return loading||!!controller;},cancel:cancelQueue};

}
