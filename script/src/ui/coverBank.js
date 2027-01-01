import {ask,inform} from "./requester.js";
import {saveFile} from "../filesystem.js";
import {livePreview} from "../audio/livePreview.js";
import {clockText} from "../fileformats/songLength.mjs";
import {compareVersions} from "../audio/coverCompare.js";
import {coverChanges,passages,withPatterns} from "../fileformats/coverVersions.mjs";
import {clearSavedCover} from "../fileformats/coverPhrasing.mjs";
import Audio from "../audio.js";

// Separate from Song ABCs. Reading the list does not load every MOD and
// its PCM. Store a whole take atomically, or keep it playable in memory.
const ram=new Map();
async function db(action,id,entry,data){
    const db=await new Promise((resolve,reject)=>{
        const open=indexedDB.open("TriumphCoverBank",1);
        open.onupgradeneeded=()=>{
            open.result.createObjectStore("entries");
            open.result.createObjectStore("music");
        };
        open.onsuccess=()=>resolve(open.result);
        open.onerror=()=>reject(open.error);
    });
    try{
        return await new Promise((resolve,reject)=>{
            const read=action==="list"||action==="read";
            const tx=db.transaction(["entries","music"],read?"readonly":"readwrite");
            const entries=tx.objectStore("entries"),music=tx.objectStore("music");
            let req;
            if(action==="list")req=entries.getAll();
            else if(action==="read")req=music.get(id);
            else if(action==="delete"){entries.delete(id);music.delete(id)}
            else{
                entries.put(entry,id);
                if(data)music.put(data,id);
            }
            tx.oncomplete=()=>resolve(req?.result);
            tx.onabort=()=>reject(tx.error);
        });
    }finally{db.close()}
}

async function persist(entry,data){
    const payload=data||ram.get(entry.id)?.data;
    try{
        await db("save",entry.id,entry,payload);
        ram.delete(entry.id);
    }catch{
        ram.set(entry.id,{entry,data:payload});
    }
}

const timing={bpm:125,speed:6};
export function coverBank({body,button,message,use,repeat,back,cancel}){
    let entries=[],visible=[],playing,player,preview,disposed=false,waiting=false;
    let busy=false,batch,loaded,change=-1,positions;
    const box=()=>{
        const el=document.createElement("div");
        el.className="bank-status";
        body.append(el);
        return el;
    };
    const progress=box();
    const filter=document.createElement("select");
    filter.setAttribute("aria-label","Show covers");
    for(const name of ["All covers","Last batch","Favorites","Ranked"])filter.add(new Option(name,name));
    const list=document.createElement("select");
    list.size=6;list.setAttribute("aria-label","Cover Seed Bank");
    const channels=document.createElement("select"),abMode=document.createElement("select");
    channels.setAttribute("aria-label","Bank channels");
    abMode.setAttribute("aria-label","Bank A/B");
    for(const name of ["Dynamic","Classic"])channels.add(new Option(name,name));
    for(const name of ["Faithful","Channels","Seeds","Backing","Lead"])abMode.add(new Option("A/B "+name,name));
    abMode.title="Seeds compares with the previous ready seed in this batch. Backing omits melody. Lead compares an older take with its clearer version.";
    const lead=document.createElement("select"),position=document.createElement("select");
    lead.setAttribute("aria-label","Bank lead");
    lead.add(new Option("Clear lead","Clear"));
    lead.add(new Option("As saved","Saved"));
    lead.title="Older covers • Clear lead reduces chopped notes and competing arpeggios. Listen, Use and Save MOD follow this choice. The stored take stays intact.";
    position.setAttribute("aria-label","Bank POS");
    position.title="Start Listen or Listen A/B at this position. Save MOD and Use keep the whole song.";
    const options=document.createElement("span");
    options.className="cover-options";
    options.append(filter,channels,lead,abMode,position);
    body.append(options,list);
    const detail=box(),report=text=>{if(!disposed)message(text)};
    const selected=()=>visible[list.selectedIndex];
    const ready=e=>e?.state==="READY";
    const classic=e=>e?.classic&&channels.value==="Classic";
    const comparing=e=>e?.classic&&abMode.value==="Channels";
    const older=e=>ready(e)&&!e.clearPhrasing;
    const comparingLead=e=>older(e)&&abMode.value==="Lead";
    const pairMode=()=>abMode.value==="Seeds"||abMode.value==="Backing";
    function previous(e){
        if(!ready(e))return;
        const other=entries.filter(x=>x!==e&&x.batch===e.batch&&ready(x));
        return other.findLast(x=>x.index<e.index)||other.at(-1);
    }
    const layout=e=>classic(e)?e.classic:e;
    const changes=e=>comparing(e)?e.channelChanges:layout(e)?.changes;
    async function music(e,compare=false){
        const take=ram.get(e.id)?.data||await db("read",e.id);
        if(!take)throw Error("Missing Cover MOD");
        const clear=older(e)&&(lead.value==="Clear"||compare&&comparingLead(e));
        const render=(buffer,reference)=>clear?clearSavedCover(buffer,reference,e.settings.lead==="YuE2"):buffer;
        const alternate=e.classic&&(classic(e)||compare&&comparing(e));
        const saved=alternate?withPatterns(take.buffer,take.classic):take.buffer;
        const reference=alternate?take.classicReference:take.reference;
        const melody=alternate?take.classicMelody:take.melody;
        // A restored CH1 attack may have been inside a held note when the
        // old mask was written. Never leak it into A/B Backing.
        return {saved,reference,buffer:render(saved,reference),
            melody:clear&&melody?melody.map(bits=>bits|1):melody,
            dynamic:compare&&comparing(e)&&render(take.buffer,take.reference)};
    }
    function description(e){
        if(!ready(e))return e?.error||e?.state||"No covers";
        const s=e.settings,view=layout(e);
        return [s.name+" • "+s.quality+" • "+s.style+" • Kit "+s.kit,
            s.range+(s.range==="Excerpt"?" "+s.start+" to "+s.end:"")+" • "+s.key+" • "+s.bpm+" BPM • "+s.timing+" • "+s.drums+(s.drumTrack==="Off"?" • Drums off":""),
            "Seed "+e.seed+" • "+(e.direction?e.direction+" • ":"")+"Arrangement "+e.rank+"/100 • "+e.summary,
            (older(e)?"As saved • ":"")+"Changed POS "+view.patterns.join(" ")+" • Bass / Drums / Comp "+view.counts.join("/"),
            e.notice,view.check.text,e.classic?"Dynamic • "+e.audio:e.audio,
            ram.has(e.id)?"RAM only • Save MOD before leaving the app":""].filter(Boolean).join("\n");
    }
    function refresh(){
        const id=selected()?.id;
        visible=entries.filter(e=>filter.value==="Favorites"?e.favorite:filter.value==="Last batch"?e.batch===batch:true);
        if(filter.value==="Ranked")visible.sort((a,b)=>(b.rank??-1)-(a.rank??-1));
        const scroll=list.scrollTop;
        list.replaceChildren(...visible.map(e=>new Option((e.favorite?"* ":"")+e.seed+"  "+
            (playing===e?"PLAYING":e.state)+"  "+(ready(e)?e.rank+"/100  "+clockText(e.check.elapsed)+"  ":"")+
            (e.direction?e.direction+"  ":"")+(ram.has(e.id)?"RAM! ":"")+(e.notice?e.notice+"  ":"")+e.settings.name,e.id)));
        if(id)list.value=id;
        if(list.selectedIndex<0&&visible.length)list.selectedIndex=Math.max(0,visible.findIndex(ready));
        list.scrollTop=scroll;
        const e=selected();
        const view=layout(e);
        const prior=previous(e);
        channels.hidden=!e?.classic;
        lead.hidden=!older(e);
        if(positions!==view?.check?.positions){
            positions=view?.check?.positions;
            const last=position.selectedIndex;
            position.replaceChildren(...(positions||[]).map(({mod},i)=>new Option("POS "+i+" "+clockText(mod),i)));
            if(last>0&&last<position.length)position.selectedIndex=last;
        }
        position.hidden=!(positions?.length>1);
        abMode.hidden=!e?.classic&&!prior&&!older(e);
        abMode.options[1].disabled=!e?.classic;
        abMode.options[2].disabled=!prior;
        abMode.options[3].disabled=!prior||!e.hasMelodyMask||!prior.hasMelodyMask;
        abMode.options[4].disabled=!older(e);
        if(ready(e)&&abMode.selectedOptions[0]?.disabled)abMode.value="Faithful";
        detail.textContent=ready(e)?[
            ram.has(e.id)?"RAM only • Save MOD before leaving the app":e.notice,
            e.settings.quality+" • "+e.summary,
            (older(e)?"As saved • ":"")+"Changed POS "+(view.patterns.join(" ")||"none")+" • Bass / Drums / Comp "+view.counts.join("/")
        ].filter(Boolean).join("\n"):description(e);
        detail.title=description(e);
        for(const el of [listen,ab,save,fav,inspect])el.disabled=!ready(e);
        jump.disabled=pairMode()?!prior:!comparingLead(e)&&!changes(e)?.length;
        jump.title=comparingLead(e)?"Loop the next lead or chord correction":pairMode()?"Loop the two seeds around their next difference":comparing(e)?"Loop Classic and Dynamic around the next changed passage":
            "Loop Faithful and this take around the next changed passage";
        pick.disabled=again.disabled=busy||!ready(e);
        remove.disabled=busy||!e;
        stopQueue.disabled=!busy;
        setup.disabled=busy;
        fav.textContent=e?.favorite?"Unstar":"Favorite";
    }
    function stop(){
        waiting=false;
        preview?.abort();preview=null;
        player?.stop();player=null;
        playing=null;
        refresh();
    }
    async function hear(e,all=false,compare=false,next=false){
        stop();
        if(!ready(e))return;
        const current=preview=new AbortController();
        list.value=e.id;
        playing=e;refresh();
        report("Seed "+e.seed+" • Loading");
        try{
            const {buffer,reference,saved,dynamic,melody}=await music(e,compare);
            if(current.signal.aborted)return;
            const pos=all?0:+position.value;
            if(compare){
                Audio.checkState();
                const both=comparing(e);
                const prior=pairMode()&&previous(e);
                let label=both?"A Classic → B Dynamic":"A Faithful → B "+e.seed;
                let points=changes(e)||[],ref=reference,mask;
                if(comparingLead(e)||both){
                    const diff=coverChanges(both?buffer:saved,both?dynamic:buffer,{channels:true});
                    ref=diff.reference;
                    points=passages(diff.changes);
                    if(!both){
                        label="A As saved → B Clear lead";
                        if(!points.length){stop();return report("No lead corrections for this take")}
                    }
                }else if(prior){
                    const prev=await music(prior);
                    if(current.signal.aborted)return;
                    const diff=coverChanges(prev.buffer,buffer,{channels:true});
                    ref=diff.reference;
                    points=passages(diff.changes);
                    if(abMode.value==="Backing")mask=[prev.melody,melody];
                    label="A "+prior.seed+" → B "+e.seed+(mask?" • Backing":"");
                }else if(older(e)&&lead.value==="Clear"){
                    points=passages(coverChanges(withPatterns(buffer,reference),buffer,{channels:true}).changes);
                }
                if(next&&points.length){
                    change=change<0?Math.max(0,points.findIndex(p=>p.row>=pos*64)):(change+1)%points.length;
                    if(positions?.length)position.value=points[change].row>>6;
                }
                const at=next&&points.length?Math.max(0,points[change].time-1.2):positions?.[pos]?.mod||0;
                report("Rendering A/B • "+clockText(at));
                const node=await compareVersions(Audio.context,dynamic||buffer,ref,at,e.check.elapsed,current.signal,mask);
                if(current.signal.aborted)return;
                player=node;
                node.start();
                report(label+" • "+at.toFixed(1)+" s • Loop");
            }else{
                player=livePreview(buffer,timing,pos,text=>report(e.seed+" • "+text),()=>{
                    if(preview!==current)return;
                    playing=player=null;refresh();
                    if(all)advance(visible.indexOf(e)+1);
                    else report("Finished • "+e.seed);
                });
            }
        }catch(err){
            if(!current.signal.aborted){stop();report(err.message)}
        }
    }
    function advance(from){
        const next=visible.slice(from).find(e=>ready(e)||e.state==="WORK"||e.state==="WAIT");
        if(ready(next))return hear(next,true);
        if(next&&busy){waiting=true;report("Waiting for next cover");return}
        stop();report("Finished");
    }
    function skip(direction){
        for(let i=1;i<=visible.length;i++){
            const e=visible[(list.selectedIndex+i*direction+visible.length)%visible.length];
            if(ready(e)){change=-1;return hear(e)}
        }
    }
    function compare(next){
        const e=selected();
        if(!ready(e))return;
        return hear(e,false,true,next);
    }
    list.onchange=filter.onchange=channels.onchange=abMode.onchange=lead.onchange=position.onchange=()=>{
        change=-1;stop();
        const e=selected();
        if(ready(e))report(pairMode()?"Listen A/B • "+abMode.value+" • A "+previous(e).seed+" → B "+e.seed:
            comparingLead(e)?"Listen A/B • A As saved → B Clear lead":comparing(e)?"Listen A/B • A Classic → B Dynamic":
            "Listen A/B • A Faithful → B "+e.seed+(e.classic?" • "+channels.value:""));
    };
    list.ondblclick=()=>hear(selected());
    button("Prev",()=>skip(-1));
    const listen=button("Listen",()=>hear(selected()));
    button("Next",()=>skip(1));
    button("Play All",()=>{stop();position.value="0";advance(0)});
    const ab=button("Listen A/B",()=>compare(false));
    const jump=button("Next change",()=>compare(true));
    button("Stop audio",stop);
    const stopQueue=button("Stop queue",()=>{
        stopQueue.disabled=true;
        progress.textContent="Stopping queue…";
        cancel();
    });
    const save=button("Save MOD",async()=>{
        const e=selected(),{buffer}=await music(e);
        saveFile(new Blob([buffer],{type:"application/octet-stream"}),"Cover-"+e.seed+(classic(e)?"-Classic":"")+
            (older(e)&&lead.value==="Clear"?"-Clear":"")+".mod");
    });
    const fav=button("Favorite",async()=>{
        const e=selected();
        e.favorite=!e.favorite;
        await persist(e);refresh();
    });
    const inspect=button("Report",()=>inform("Cover • "+selected().seed,description(selected())));
    const remove=button("Delete",async()=>{
        const e=selected();
        if(!await ask("Cover Seed Bank","Delete","Delete version "+e.seed+" from this device?"))return;
        stop();
        if(ready(e)){
            try{await db("delete",e.id)}catch(err){if(!ram.get(e.id)?.data)throw err}
            ram.delete(e.id);
        }
        entries=entries.filter(v=>v!==e);refresh();
    });
    const pick=button("Use",async()=>{
        const e=selected();
        stop();
        const {buffer}=await music(e);
        if(!disposed)await use(e,buffer);
    });
    const again=button("Use seed",()=>{
        const e=selected();
        stop();back();repeat({...e,settings:{...e.settings,channels:e.classic?channels.value:"Classic"}});
    });
    const setup=button("Back to Cover",()=>{stop();back()});
    refresh();
    async function load(){
        if(!loaded)loaded=db("list").catch(()=>[]).then(saved=>{
            entries=[...new Map([...saved,...Array.from(ram.values(),v=>v.entry)].map(e=>[e.id,e])).values()];
            entries.sort((a,b)=>b.created-a.created||a.index-b.index);
            batch=entries[0]?.batch;
        });
        await loaded;
        refresh();
    }
    function total(){
        const bytes=entries.reduce((n,e)=>n+(e.size||0),0);
        const count=entries.filter(ready).length;
        return count+(count===1?" cover":" covers")+" • "+(bytes/1048576).toFixed(1)+" MB";
    }
    async function start(seeds,settings){
        await load();
        const created=Date.now();
        batch=crypto.randomUUID();
        const queue=seeds.map((seed,index)=>({seed,index,batch,id:batch+"-"+index,created,settings,state:"WAIT"}));
        entries=queue.concat(entries);
        busy=true;
        change=-1;
        filter.value="Last batch";
        channels.value=settings.channels||"Dynamic";
        abMode.value="Faithful";
        progress.textContent="Opening YuE2";
        refresh();
        list.selectedIndex=0;
        refresh();
        return queue;
    }
    async function readyTake(e,meta,payload){
        const size=Object.values(payload).reduce((n,b)=>n+(b?.byteLength||0),0);
        Object.assign(e,meta,{state:"READY",clearPhrasing:true,size,hasMelodyMask:!!payload.melody});
        await persist(e,payload);
        if(disposed)return;
        refresh();
        if(waiting&&visible.includes(e))hear(e,true);
    }
    function finish(queue){
        busy=false;
        for(const e of queue)if(e.state==="WAIT"||e.state==="WORK")e.state="STOP";
        progress.textContent=queue.filter(ready).length+"/"+queue.length+" ready • "+total();
        if(waiting)stop();
        refresh();
    }
    return {start,readyTake,finish,refresh,
        update(text){progress.textContent=text},
        async open(){
            await load();
            if(!busy)progress.textContent="Cover Seed Bank • "+total();
            refresh();
        },
        stop,dispose(){disposed=true;stop()},
        inRam:e=>ram.has(e.id)};
}
