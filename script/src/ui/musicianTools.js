import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {SETTINGS,EVENT,NOTEPERIOD,fourthOctave} from "../enum.js";
import Instrument from "../models/instrument.js";
import Note from "../models/note.js";
import {ask,input} from "./requester.js";
import {change,markedRange} from "./classicBlocks.js";
import * as lib from "./classicLibrary.js";
import {triumphBank} from "./triumphBank.js";
import {renderFrame} from "../audio/renderFrame.js";
import {previewSource} from "../audio/sampleBuffer.js";
import {ptOffset} from "../audio/ptOffset.js";
import {loopChoices,forgetNotes,recent} from "./musicianData.js";
import "./musicianTools.css";
import {sampleWorkshop} from "./sampleWorkshop.js";
import {songWorkshop} from "./songWorkshop.js";

const seq=(n,start=0)=>Array.from({length:n},(_,i)=>start+i);
const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
const full=n=>!!(n.period||n.instrument||n.effect||n.param);
const names=["Hot Swap","Keep Last","Riff Library","Channel Doctor","Loop Finder"];
const categories=["Bass","Drums","Melody","Chords","Arpeggio","Fill","Other"];
const periods=()=>[...new Set(Object.values({...NOTEPERIOD,...SETTINGS.fourthOctave?fourthOctave:{}}).map(n=>n.period).filter(p=>p<=856&&p>=(SETTINGS.fourthOctave?56:113)))].sort((a,b)=>b-a);

export function musicianTools(root,stop,status){
    const dialog=document.createElement("dialog");
    dialog.id="musician-tools";
    dialog.className="operator";
    dialog.innerHTML='<h2>Musician Tools</h2><section></section><footer><p role="status"></p><button>Back</button></footer>';
    root.append(dialog);
    const body=dialog.querySelector("section"),back=dialog.querySelector("footer button");
    const tools=document.createElement("button");
    tools.className="music-link";
    tools.textContent="Tools";
    root.querySelector("#edit-ops h2").prepend(tools);
    tools.onclick=()=>open({});
    root.addEventListener("musician",e=>open(e.detail));
    EventBus.on(EVENT.songLoaded,forgetNotes);
    let closePage=()=>{},parent;
    dialog.onclose=()=>{if(!dialog.open){closePage();closePage=()=>{};dialog.onmusicianstop=null;parent=null;body.replaceChildren();}};
    back.onclick=()=>parent?open({}):dialog.close();
    dialog.oncancel=e=>{if(parent){e.preventDefault();open({});}};
    function open(opts){
        if(Tracker.inFTMode())return status("Four channel MOD only");
        stop();
        closePage();
        if(!dialog.open)dialog.showModal();
        body.replaceChildren();
        parent=opts.parent;
        const name=opts.name;
        dialog.querySelector("h2").textContent=name||"Musician Tools";
        dialog.dataset.page=name||"Menu";
        let alive=true,job,voice,gain,revision=0,debounce;
        const song=Tracker.getSong(),pos=Tracker.getCurrentSongPosition(),row=Tracker.getCurrentPatternPos(),ch=Editor.getCurrentTrack();
        const pattern=Tracker.getCurrentPatternData(),target=lib.sampleTarget(),slot=target.slot;
        const range=opts.range||markedRange();
        const valid=()=>alive&&dialog.open&&song===Tracker.getSong()&&pattern===Tracker.getCurrentPatternData()&&pos===Tracker.getCurrentSongPosition()&&target.valid();
        function check(){if(!valid())throw Error("Song or target changed / reopen tool");}
        const message=t=>{if(alive)dialog.querySelector("p").textContent=t;};
        const run=fn=>async()=>{try{if(alive)await fn();}catch(e){if(e.name!=="AbortError")message(e.message);}};
        function add(tag,text){
            const el=document.createElement(tag);
            if(text)el.textContent=text;
            body.append(el);
            return el;
        }
        function button(label,fn){
            const b=add("button",label);
            b.onclick=run(fn);
            return b;
        }
        function field(title,values,value){
            const label=add("label",title),select=document.createElement("select");
            label.append(select);
            select.setAttribute("aria-label",title);
            values.forEach(v=>select.add(new Option(v,v)));
            select.value=value;
            return select;
        }
        function list(title){
            const el=add("select");
            el.size=5;el.setAttribute("aria-label",title);
            el.className="wide-list";
            return el;
        }
        function halt(){
            revision++;job?.cancel();job=null;
            voice?.stop();voice=null;gain=null;
        }
        closePage=()=>{alive=false;clearTimeout(debounce);halt();};
        dialog.onmusicianstop=halt;
        function exit(text){
            dialog.close();
            for(const d of [...root.querySelectorAll("dialog[open]")].reverse())d.close();
            status(text);
        }
        const options=()=>({buffer:lib.snapshot(),speed:Tracker.getAmigaSpeed(),bpm:Tracker.getBPM(),
            stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
        function sound(data,loop=true,align=false){
            const ctx=Audio.context;
            const node=ctx.createBufferSource(),amp=ctx.createGain();
            node.buffer=ctx.createBuffer(2,data.channels[0].length,data.rate);
            data.channels.forEach((v,i)=>node.buffer.copyToChannel(v,i));
            node.loop=loop;
            node.connect(amp).connect(ctx.destination);
            const now=ctx.currentTime;
            const offset=align&&voice?(now-voice.origin)%node.buffer.duration:0;
            if(voice){
                if(gain){
                    gain.gain.cancelScheduledValues(now);
                    gain.gain.setTargetAtTime(0,now,.004);
                    voice.stop(now+.025);
                    amp.gain.setValueAtTime(0,now);
                    amp.gain.linearRampToValueAtTime(1,now+.015);
                }else voice.stop();
            }
            node.origin=now-offset;
            node.start(now,offset);
            voice=node;gain=amp;
        }
        async function preview({position=pos,first=range?.y??0,last=range?.end??63,rows,samples,solo,loop=true,align=false,cache,key}={}){
            check();Audio.checkState();
            const id=++revision;
            job?.cancel();
            let data=cache?.get(key);
            if(!data){
                job=renderFrame({...options(),selection:{position,first:0,last,left:solo??0,right:solo??3},audition:{first,rows,samples}});
                data=await job.result;
                if(id!==revision)return;
                job=null;cache?.set(key,data);
            }
            check();sound(data,loop,align);
        }
        const ui={root,opts,song,pos,row,ch,slot,pattern,range,button,add,field,list,message,run,check,exit,halt,preview,
            options,sound,status,dialog,
            playSample(sample,rate,offset=0){
                halt();Audio.checkState();
                voice=previewSource(Audio.context,sample,rate);
                voice.start(0,offset/Audio.context.sampleRate);
            },
            cleanup(fn){const prev=closePage;closePage=()=>{fn();prev();};}
        };
        message("Choose a tool");
        const extra=["Fit Rows","Tune Assist","Breakbeat","Loop A-B","Song Arranger"];
        if(!name){
            [...names,...extra].forEach(n=>button(n,()=>open({name:n,parent:true})));
            return;
        }
        if(extra.includes(name))return run(()=>extra.indexOf(name)<3?sampleWorkshop(ui,name):songWorkshop(ui,name))();
        if(name==="Hot Swap")return run(hot)();
        if(name==="Loop Finder")return run(loops)();
        if(name==="Channel Doctor")return run(doctor)();
        run(()=>phrases(ui,name==="Keep Last"))();

        async function hot(){
            const source=field("Source",["DH0","Favorites","TR0","MOD"],opts.source||"DH0");
            const filter=add("input");filter.placeholder="Find sample";filter.setAttribute("aria-label","Find sound");
            const select=list("Swap samples"),info=add("div");info.className="wide-list";
            const cache=new Map();
            let items=[],visible=[],candidate,load=0,choice=0,auditioning=false;
            function pick(){
                const i=++choice;
                clearTimeout(debounce);revision++;job?.cancel();cache.delete("B");candidate=null;
                info.textContent="Loading...";
                use.disabled=true;
                const item=visible[select.selectedIndex];
                if(!item){halt();auditioning=false;info.textContent="No samples";return;}
                debounce=setTimeout(run(async()=>{
                    const s=await item.get();
                    if(i!==choice||!alive)return;
                    candidate=s;use.disabled=false;
                    info.textContent=s.name+" / "+s.data.length+" B / Vol "+s.volume+" / Fine "+s.finetune+(s.loop.enabled?" / Loop "+s.loop.start+"+"+s.loop.length:" / No loop");
                    let unsafe=false,used=false;
                    for(let x=0;x<4;x++){
                        let current=0;
                        const memory={};
                        for(let p=0;p<song.length;p++)for(const line of song.patterns[song.patternTable[p]]||[]){
                            const n=line[x];current=n.instrument||current;
                            // 900 can reuse a step from another slot. Follow the
                            // channel, substituting the candidate only for this slot.
                            const sample=current===slot?s:Tracker.getInstrument(current)?.sample;
                            const attack=ptOffset(memory,n,sample);
                            if(current===slot){
                                if(p===pos)used=true;
                                const retrigger=n.effect===14 && n.param>0x90 && n.param<0xa0;
                                if(attack?.oneWord && n.effect!==3 && n.effect!==5)unsafe=true;
                                if(!n.period && memory.oneWord && (n.effect===9 || retrigger))unsafe=true;
                            }
                        }
                    }
                    message(unsafe?"Warning / 9xx outside sample":!used?"Slot absent here / Listen plays single note":"SMP "+hex(slot)+" / Use replaces across song");
                    if(auditioning)await compare(true);
                }),95);
            }
            function show(){
                visible=items.filter(i=>i.name.toLowerCase().includes(filter.value.toLowerCase()));
                select.replaceChildren(...visible.map((i,n)=>new Option(i.name,n)));
                select.selectedIndex=Math.max(0,visible.findIndex(i=>opts.key&&i.key===opts.key));
                pick();
            }
            async function refresh(){
                const id=++load;
                halt();choice++;candidate=null;items=[];select.replaceChildren();filter.value="";
                auditioning=false;
                let rows;
                if(source.value===opts.source&&opts.items)rows=opts.items;
                else if(source.value==="TR0")rows=(await triumphBank()).sounds.map(i=>({name:i.sources[0].name,get:()=>i.capture(i.sources[0])}));
                else if(source.value==="MOD")rows=seq(31,1).filter(n=>Tracker.getInstrument(n)?.sample.length).map(n=>({
                    name:hex(n)+" "+Tracker.getInstrument(n).name,get:()=>lib.captureSample(Tracker.getInstrument(n))}));
                else{
                    const fav=source.value==="Favorites"?await lib.read("Recovery","favorites")||[]:null;
                    rows=(await lib.list("Samples")).filter(k=>!Array.isArray(k)||k.length===2).filter(k=>!fav||fav.includes(JSON.stringify(k)))
                        .map(k=>({name:[k].flat().join("/"),key:JSON.stringify(k),get:()=>lib.read("Samples",k)}));
                }
                if(!alive||id!==load)return;
                items=rows;show();
                if(opts.index>=0&&rows===opts.items){select.selectedIndex=opts.index;pick();}
            }
            async function compare(b){
                if(b&&!candidate)return message("Select a sound first");
                auditioning=b;
                await preview({samples:b?{[slot]:candidate}:null,align:true,cache,key:b?"B":"A"});
            }
            dialog.onmusicianstop=()=>{auditioning=false;halt();};
            source.onchange=run(refresh);filter.oninput=show;select.onchange=pick;
            button("A Original",()=>compare(false));button("B / Loop",()=>compare(true));
            button("Listen",()=>{
                if(!candidate)return;
                halt();auditioning=false;Audio.checkState();
                voice=previewSource(Audio.context,{...candidate,length:candidate.data.length},8287,false);voice.start();
            });
            button("Stop",()=>{auditioning=false;halt();});
            const use=button("Use SMP "+hex(slot),async()=>{
                check();if(!candidate)return;
                halt();auditioning=false;
                if(await lib.loadSlot(candidate,target,"Replace SMP "+hex(slot)+" across the entire song?"))exit("Sample replaced / Undo");
            });
            use.disabled=true;message("Choose B to follow selection");
            await refresh();
        }
        function loops(){
            const sample=Tracker.getInstrument(slot).sample,detail={};
            root.dispatchEvent(new CustomEvent("loopfinder",{detail}));
            const hits=loopChoices(sample,...detail.range);
            const listBox=list("Loop candidates");
            listBox.add(new Option("Original / "+(sample.loop.enabled?sample.loop.start+" + "+sample.loop.length:"No loop"),0));
            hits.forEach(({loop,value},i)=>listBox.add(new Option("ABC"[i]+" / "+loop.start+" + "+loop.length+" / "+(value<.02?"Excellent":value<.09?"Good":"Fair"),i+1)));
            listBox.selectedIndex=hits.length?1:0;
            const tone=field("Pitch",["C-1","C-2","C-3"],"C-2");
            const chosen=()=>hits[listBox.selectedIndex-1]?.loop||sample.loop;
            const wave=add("canvas");wave.className="wide-list";wave.width=960;wave.height=60;
            function draw(){
                const ctx=wave.getContext("2d"),[start,end]=detail.range,loop=chosen();
                const scale=(end-start)/wave.width;
                ctx.clearRect(0,0,wave.width,wave.height);
                if(!scale)return;
                if(loop.enabled){
                    ctx.fillStyle="#383877";
                    ctx.fillRect((loop.start-start)/scale,0,loop.length/scale,wave.height);
                }
                ctx.fillStyle="#ffe385";
                for(let x=0;x<wave.width;x++){
                    let low=1,high=-1;
                    for(let i=start+Math.floor(x*scale);i<start+(x+1)*scale&&i<end;i++){
                        low=Math.min(low,sample.data[i]);high=Math.max(high,sample.data[i]);
                    }
                    ctx.fillRect(x,30-high*29,1,1+(high-low)*29);
                }
            }
            draw();
            let repeat;
            function play(only){
                halt();check();
                if(!sample.length)return;
                const loop=chosen();
                if(only&&!loop.enabled)return message("No loop");
                repeat=only;Audio.checkState();
                const rate=Audio.getSampleRateForPeriod(Audio.getFineTuneForPeriod([856,428,214][tone.selectedIndex],sample.finetune));
                voice=previewSource(Audio.context,{...sample,loop},rate,true,!only);
                voice.start(0,only?loop.start/Audio.context.sampleRate:0);
            }
            tone.onchange=listBox.onchange=run(()=>{draw();use.disabled=!listBox.selectedIndex;if(voice)play(repeat);});
            button("Play",()=>play(false));button("Loop",()=>play(true));button("Stop",halt);
            const use=button("Use",()=>{
                check();if(!listBox.selectedIndex)return;
                detail.use(chosen());dialog.close();status("Loop set / Sampler Undo");
            });
            use.disabled=!hits.length;
            message(hits.length?"Start + length in bytes / compare with Original":"No reliable loop found");
        }
        function doctor(){
            const scope=field("Scan",["Pattern","Song"],"Pattern");
            const results=list("Channel findings");
            let findings=[];
            async function scan(){
                halt();const id=revision;
                findings=[];results.replaceChildren();
                const all=scope.value==="Song",snapshot=options();
                const position=all?0:pos;
                let cursor=0;
                do{
                    message(all?"Checking song / row "+cursor:"Checking POS "+position);
                    job=renderFrame({...snapshot,analysis:{position,doctor:true,cursor},
                        selection:all?undefined:{position,first:0,last:63,left:0,right:3}});
                    const {next,triggers}=await job.result;
                    if(id!==revision)return;
                    const last=[];
                    for(const e of triggers){
                        const prev=last[e.track];last[e.track]=e;
                        if(e.preRoll)continue;
                        const n=song.patterns[song.patternTable[e.pos]][e.row][e.track];
                        const prior=prev&&song.patterns[song.patternTable[prev.pos]][prev.row][e.track];
                        if(!e.length)e.reason="Empty sample";
                        else if(e.oneWord || e.offset>=e.length)e.reason="Offset outside";
                        else if(prev&&e.before>.025&&![n,prior].some(cell=>cell.effect===14&&[9,12,13].includes(cell.param>>4))){
                            const ms=Math.round((e.time-prev.time)*1000);
                            if(ms<85)e.reason="Short? "+ms+" ms";
                            else if(ms<350&&prev.slot!==e.slot)e.reason="Cut? "+hex(prev.slot)+" > "+hex(e.slot);
                        }
                        if(e.reason)findings.push(e);
                    }
                    cursor=next;
                }while(cursor!=null);
                results.replaceChildren(...findings.map((e,i)=>new Option("Pos "+e.pos+" Pat "+song.patternTable[e.pos]+" Row "+e.row+" CH"+(e.track+1)+" "+e.reason,i)));
                results.selectedIndex=0;describe();
            }
            function describe(){
                const e=findings[results.selectedIndex];
                if(!e)return message("No findings");
                const empty=seq(4).filter(x=>song.patterns[song.patternTable[e.pos]].slice(Math.max(0,e.row-1),e.row+2).every(r=>!full(r[x]))).map(x=>x+1);
                message(findings.length+" findings / ? = possible / Nearby empty cells CH "+(empty.join(",")||"none"));
            }
            const listen=solo=>{
                const e=findings[results.selectedIndex];
                if(e)return preview({position:e.pos,first:Math.max(0,e.row-8),last:Math.min(63,e.row+8),solo:solo?e.track:undefined});
            };
            results.onchange=describe;
            button("Scan",scan);button("Listen",()=>listen(false));button("Solo",()=>listen(true));button("Stop",halt);
            button("Go To",()=>{
                const e=findings[results.selectedIndex];if(!e)return;
                check();exit(e.reason);
                if(!root.querySelector("#sampler").hidden)root.querySelector("[data-smp=exit]").click();
                Tracker.setCurrentSongPosition(e.pos);Tracker.setCurrentPatternPos(e.row);Editor.setCurrentCursorPosition(e.track*6);
            });
            message("Read only / choose Pattern or Song");
        }
    }
}

function capture(rows,withSounds){
    const samples={};
    if(withSounds)for(const n of rows.flat()){
        if(!n.instrument||samples[n.instrument])continue;
        const inst=Tracker.getInstrument(n.instrument);
        if(inst?.sample?.length)samples[n.instrument]=lib.captureSample(inst);
    }
    return {version:1,rows,samples,bpm:Tracker.getBPM(),speed:Tracker.getAmigaSpeed()};
}
function same(a,b){
    return a&&a.volume===b.volume&&a.finetune===b.finetune&&a.loop.enabled===b.loop.enabled&&
        (!a.loop.enabled||a.loop.start===b.loop.start&&a.loop.length===b.loop.length)&&
        (a.length??a.data.length)===b.data.length&&b.data.every((v,i)=>Math.round(v*128)===Math.round(a.data[i]*128));
}

async function phrases(ui,keep){
    const {song,pos,row,ch,range,pattern,check,field,list,add,button,preview,message,run,exit,halt}=ui;
    const slots=seq(31,1);
    let current=null,keys=[],mapping={},library,search,favorites,grid,length,width;
    if(keep){
        length=field("Rows",[16,32,64],32);
        grid=field("Grid",["Off",1,2,4,8,16],SETTINGS.recordGrid||"Off");
        width=field("Voices",[1,2,3,4],1);
    }else{
        search=add("input");search.placeholder="Find riff or category";search.setAttribute("aria-label","Find riff");
        favorites=field("Show",["All","Favorites",...categories],"All");
        library=list("Saved riffs");
    }
    const start=field("Start row",seq(64),row);
    const channel=field("First CH",seq(4,1),ch+1);
    const mode=field("Paste",["Mix","Replace"],"Mix");
    const shift=field("Transpose",seq(25,-12),0);
    const category=field("Category",categories,"Other");
    const sounds=field("Sounds",["Include","Notes only"],"Include");
    const map=add("div");map.className="riff-map wide-list";
    function take(){
        const {rows,count,lost}=recent(song,+length.value,+grid.value||1,+width.value);
        message(count+" notes / "+lost+" collisions / choose more voices if needed");
        if(!count)throw Error("Play notes outside Edit or Record first");
        if(lost)throw Error(lost+" collisions / adjust grid or voices");
        return capture(rows,false);
    }
    function fromBlock(){
        const {y,end,x,right}=range||{x:ch,right:ch,y:row,end:63};
        if(y>end||x>right)throw Error("Check block");
        const rows=pattern.slice(y,end+1).map(r=>r.slice(x,right+1).map(n=>n.duplicate()));
        for(let c=x;c<=right;c++){
            const first=rows.map(r=>r[c-x]).find(n=>n.instrument||n.period);
            if(!first||first.instrument)continue;
            for(let j=y-1;j>=0&&!first.instrument;j--)first.instrument=pattern[j][c].instrument;
            if(!first.instrument)throw Error("Include the first instrument on CH "+(c+1));
        }
        return capture(rows,false);
    }
    button(keep?"Save Riff":"Save Block",async()=>{
        check();const block=keep?take():fromBlock();
        const riff=capture(block.rows,sounds.value==="Include");
        if(!riff.rows.flat().some(full))throw Error("Block is empty");
        const name=(await input("Riffs","Save","Riff name",""))?.trim();
        if(!name)return;
        await lib.write("Recovery","riff:"+name,{...riff,category:category.value});
        if(!keep){search.value="";favorites.value="All";await refresh("riff:"+name);}
        message("Saved "+name);
    });
    function assign(){
        mapping={};map.replaceChildren();
        if(!current)return;
        for(const id of new Set(current.rows.flat().map(n=>n.instrument).filter(Boolean))){
            const s=current.samples[id];
            const f=field(hex(id)+" "+(s?.name||"Notes"),[...s?["Auto"]:[],...slots.map(hex)],s?"Auto":hex(id));
            mapping[id]=f;map.append(f.parentElement);
        }
        message(current.rows.length+" rows / "+current.bpm+" BPM / Speed "+current.speed+" / plays at song tempo");
    }
    async function refresh(selected){
        keys=await lib.riffKeys();
        const rows=await Promise.all(keys.map(k=>lib.read("Recovery",k)));
        function filter(){
            library.replaceChildren();
            rows.forEach((r,i)=>{
                const name=keys[i].slice(5);
                if(favorites.value==="Favorites"&&!r.favorite||favorites.selectedIndex>1&&favorites.value!==r.category)return;
                if((name+" "+r.category).toLowerCase().includes(search.value.toLowerCase()))
                    library.add(new Option((r.favorite?"* ":"")+name+" / "+r.category,i));
            });
            library.selectedIndex=0;
            if(selected&&keys.includes(selected))library.value=keys.indexOf(selected);
            library.onchange();
        }
        library.onchange=()=>{halt();current=library.value===""?null:rows[+library.value];assign();if(!current)message("Mark a block with Ctrl+B or use current track from cursor");};
        search.oninput=favorites.onchange=()=>{selected=null;filter();};
        filter();
    }
    function build(){
        check();
        const riff=keep?take():current;
        if(!riff)throw Error("Choose a riff");
        const y=+start.value,x=channel.value-1,last=y+riff.rows.length-1;
        if(last>63||x+riff.rows[0].length>4)throw Error("Need "+riff.rows.length+" rows and "+riff.rows[0].length+" channels");
        const samples={},assigned={},used=new Set();
        for(const p of song.patterns)if(p)for(const line of p)for(const n of line)used.add(n.instrument);
        for(const [id,f] of Object.entries(mapping))if(f.value!=="Auto"){
            const slot=parseInt(f.value,16);
            if(!Tracker.getInstrument(slot)?.sample.length)throw Error("Choose a sound for "+hex(+id));
            assigned[id]=slot;used.add(slot);
        }
        const rows=pattern.map(r=>r.map(n=>n.duplicate())),notes=periods();
        let conflicts=0,writes=0;
        riff.rows.forEach((line,j)=>line.forEach((source,k)=>{
            if(!full(source))return;
            if(full(rows[y+j][x+k])){
                conflicts++;
                if(mode.value==="Mix")return;
            }
            const n={...source};
            if(n.period&&+shift.value){
                const index=notes.indexOf(n.period);
                if(index<0||!notes[index+Number(shift.value)])throw Error("Pitch out of range");
                const pitch=Note();pitch.setPeriod(notes[index+Number(shift.value)]);
                n.period=pitch.period;n.note=pitch.index;
            }
            const id=n.instrument,s=riff.samples[id];
            if(s&&!assigned[id]){
                let slot=slots.find(i=>same(samples[i]||Tracker.getInstrument(i)?.sample,s));
                if(!slot){
                    slot=slots.find(i=>!used.has(i)&&!Tracker.getInstrument(i)?.sample.length&&!Tracker.getInstrument(i)?.name);
                    if(!slot)throw Error("No free slot / map instruments");
                    samples[slot]=s;used.add(slot);
                }
                assigned[id]=slot;
            }
            if(id)n.instrument=assigned[id]||id;
            rows[y+j][x+k]=n;writes++;
        }));
        if(!writes)throw Error("No cells to paste / "+conflicts+" occupied");
        const text=writes+" cells / "+conflicts+(mode.value==="Mix"?" skipped":" replaced")+" / "+Object.keys(samples).length+" new sounds";
        message(text);
        return {rows,samples,first:y,last,conflicts,text};
    }
    button("Listen",()=>preview(build()));
    button("Solo",()=>{
        const b=build(),left=channel.value-1,w=keep?+width.value:current.rows[0].length;
        b.rows=b.rows.map(line=>line.map((n,i)=>i>=left&&i<left+w?n:{}));
        return preview(b);
    });
    button("Stop",halt);
    button("Use",async()=>{
        const b=build();halt();
        const old=song.patternTable[pos],shared=song.patternTable.slice(0,song.length).filter(i=>i===old).length>1;
        let dest=old;
        if(shared){
            const unique=await ask("Shared pattern","Unlink","Make this position unique? No keeps shared pattern.");
            if(unique){
                dest=song.patterns.length;
                if(dest>=100)throw Error("No free pattern");
            }
        }
        if(!await ask("Edit Op.","Use",b.text+(shared&&dest===old?" / changes all shared positions":"")+"?"))return;
        check();
        const before=pattern.map(line=>line.map(n=>n.duplicate()));
        const bank=Object.entries(b.samples).map(([id,s])=>{
            const inst=Instrument();
            inst.name=s.name;Object.assign(inst.sample,s,{length:s.data.length,loop:{...s.loop},data:s.data.slice()});
            inst.setFineTune(s.finetune);
            return [+id,Tracker.getInstrument(+id),inst];
        });
        change(false,true,on=>{
            for(const [id,prev,next] of bank){
                Tracker.setInstrument(id,on?next:prev);
                EventBus.trigger(EVENT.instrumentChange,id);
                EventBus.trigger(EVENT.instrumentNameChange,id);
            }
            if(dest!==old){
                if(on)song.patterns[dest]=b.rows.map(line=>line.map(cell=>{const n=Note();n.populate(cell);return n;}));
                else if(dest===song.patterns.length-1)song.patterns.pop();
                else delete song.patterns[dest];
                Tracker.updatePatternTable(pos,on?dest:old);
            }else (on?b.rows:before).forEach((line,j)=>line.forEach((cell,k)=>pattern[j][k].populate(cell)));
            EventBus.trigger(EVENT.patternChange,on?dest:old);
        },keep?"Keep Last":"Paste riff",{row:b.first,track:+channel.value-1,retained:[bank,b.rows,before]});
        exit(b.text+" / Undo");
    });
    if(keep){
        const update=run(()=>{halt();const block=take();start.value=Math.min(+start.value,64-block.rows.length);});
        width.onchange=grid.onchange=length.onchange=update;
        button("Clear",()=>{halt();forgetNotes();message("Cleared");});
        await update();
    }else{
        const key=()=>keys[library.value];
        button("Favorite",async()=>{
            if(!current)return;
            await lib.write("Recovery",key(),{...current,favorite:!current.favorite},true);
            await refresh(key());
        });
        button("Rename",async()=>{
            if(!current)return;
            const next=(await input("Riffs","Rename","Name",key().slice(5)))?.trim();
            if(!next||"riff:"+next===key())return;
            await lib.renameRiff(key(),"riff:"+next);await refresh("riff:"+next);
        });
        button("Delete",async()=>{
            if(current&&await ask("Riffs","Delete","Delete "+key().slice(5)+"?")){
                await lib.remove("Recovery",key());await refresh();
            }
        });
        await refresh();
    }
}
