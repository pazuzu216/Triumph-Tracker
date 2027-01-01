import {ask} from "./requester.js";
import {composerPage} from "./composer.js";
import Tracker from "../tracker.js";
import Editor from "../editor.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS} from "../enum.js";
import Instrument from "../models/instrument.js";
import Note from "../models/note.js";
import ProTracker from "../fileformats/protracker.js";
import {renderFrame} from "../audio/renderFrame.js";
import {planSong} from "../audio/songWav.js";
import {resampleAudio,sampleLoop} from "../audio/sampleEdits.js";
import {change,changeNotes,polyPaste} from "./classicBlocks.js";
import {snapshot} from "./classicLibrary.js";

const numbers=(n,start=0)=>Array.from({length:n},(_,i)=>i+start);
const hex=n=>n.toString(16).toUpperCase().padStart(2,"0");
const slots=numbers(31,1),labels=slots.map(hex);
const active=()=>Tracker.getCurrentInstrumentIndex();
const song=()=>Tracker.getSong();
const pattern=()=>Tracker.getCurrentPatternData();
const changed=()=>EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
const blank=i=>!Tracker.getInstrument(i)?.sample.length && !Tracker.getInstrument(i)?.name;
function free(){
    // An empty slot referenced by another pattern must remain silent.
    const used=new Set();
    song().patterns.forEach(p=>p.forEach(row=>row.forEach(n=>used.add(n.instrument))));
    return slots.filter(i=>blank(i)&&!used.has(i));
}
const sampleField=(field,name,n)=>field(name,labels,hex(n));
const number=f=>parseInt(f.value,16);
const quantize=v=>Math.max(-128,Math.min(127,Math.round(v*128)))/128;
function instrument(name,data,options={}){
    const inst=Instrument();
    inst.name=name.slice(0,22);
    Object.assign(inst.sample,{originalSampleRate:8287},options,{data,length:data.length});
    inst.setFineTune(options.finetune||0);
    return inst;
}
function setSlot(i,inst){
    Tracker.setInstrument(i,inst);
    EventBus.trigger(EVENT.instrumentChange,i);
    EventBus.trigger(EVENT.instrumentNameChange,i);
}
function install(items,extra=()=>{},replaceAll=false,name="Install samples",extraData){
    // Cover replaces the entire song after confirmation. Keep all old
    // instruments in the same undo action as the old order and patterns.
    const available=replaceAll?slots:free();
    if(replaceAll&&items.length!==31)throw Error("Incomplete cover sample bank");
    if(available.length<items.length) throw Error("Need "+items.length+" free slots / "+available.length+" available");
    const targets=available.slice(0,items.length);
    const before=targets.map(i=>Tracker.getInstrument(i)||Instrument());
    change(false,true,on=>{
        targets.forEach((n,i)=>setSlot(n,on?items[i]:before[i]));
        extra(on,targets);
    },name,{retained:[before,items,extraData]});
    return "SMP "+targets.map(hex).join(" ")+" / Undo in Edit Op.";
}

function blockPage({field,button,message,range,render}){
    const row=Tracker.getCurrentPatternPos(),ch=Editor.getCurrentTrack();
    const first=field("First row",numbers(64),range?.y??row);
    const last=field("Last row",numbers(64),range?.end??63);
    const left=field("First CH",[1,2,3,4],(range?.x??ch)+1);
    const right=field("Last CH",[1,2,3,4],(range?.right??ch)+1);
    let source,busy=false,revision=0;
    function stop(){
        revision++;
        source?.stop();
        source=null;
    }
    function area(){
        const a={first:+first.value,last:+last.value,left:left.value-1,right:right.value-1};
        if(a.first>a.last||a.left>a.right) throw Error("Check row and channel range");
        return a;
    }
    async function audition(mode){
        if(busy) return "Rendering / please wait";
        stop();
        const token=revision;
        const selection={...area(),position:Tracker.getCurrentSongPosition()};
        if(mode==="Step") selection.last=selection.first;
        if(mode!=="Mix"){selection.left=0;selection.right=3;}
        Audio.checkState();
        if(Tracker.isPlaying()) Tracker.stop();
        message("Rendering rows "+selection.first+"-"+selection.last);
        busy=true;
        try{
            const {channels,rate}=await render(renderFrame({buffer:snapshot(),selection,bpm:Tracker.getBPM(),
                speed:Tracker.getAmigaSpeed(),pt23Loops:SETTINGS.pt23Loops}));
            if(token!==revision) return;
            if(mode==="Mix"){
                const length=channels[0].length;
                if(Math.round(length*8287/rate/2)*2>65534) return "Over 65534 bytes / select fewer rows";
                const data=channels[0].map((v,i)=>(v+channels[1][i])/2);
                const mix=resampleAudio({length,data,loop:{enabled:false},originalSampleRate:rate},8287/rate);
                const pcm=mix.data.map(quantize);
                if(!pcm.some(Boolean)) return "Silent mix / check rows and channels";
                return install([instrument("Mix "+selection.first+"-"+selection.last,pcm)])+" / C-2";
            }
            const ctx=Audio.context;
            source=ctx.createBufferSource();
            source.buffer=ctx.createBuffer(2,channels[0].length,rate);
            channels.forEach((data,i)=>source.buffer.copyToChannel(data,i));
            source.loop=mode==="Loop";
            source.connect(ctx.destination);
            source.start();
            if(mode==="Step"){
                const next=(selection.first+1)%64;
                first.value=next;
                if(next>+last.value) last.value=next;
                Tracker.setCurrentPatternPos(next);
                return "Played row "+selection.first+" / Next "+next;
            }
            return "Loop "+selection.first+"-"+selection.last+" / Space stops";
        }finally{busy=false;}
    }
    button("Polyphonize Block",polyPaste);
    button("Loop Block",()=>audition("Loop"));
    button("Step Play",()=>audition("Step"));
    button("Stop",()=>{stop();return "Stopped";}).dataset.stopBlock="";
    button("Mix to SMP",()=>audition("Mix"));
    const start=field("Vol from",numbers(65).map(hex),"40"),end=field("Vol to",numbers(65).map(hex),"00");
    async function transform(direction){
        const a=area(),p=pattern();
        const rows=p.slice(a.first,a.last+1).map(r=>r.slice(a.left,a.right+1).map(n=>n.duplicate()));
        if(rows.length<2) return "Select at least two rows";
        const n=rows.length;
        const shift=direction*(+amount.value%n);
        if(direction && !shift) return "Choose a different shift";
        const count=rows.flat().filter(n=>n.effect||n.param).length;
        if(!direction && count && !await ask("Edit Op.", "Replace", "Replace "+count+" effects with Cxx?")) return "Cancelled";
        stop();
        const after=rows.map((r,i)=>direction?rows[(i-shift+n)%n]:r.map(note=>({...note,effect:12,
            param:Math.round(number(start)+(number(end)-number(start))*i/(n-1))})));
        const modified=changeNotes(rows,after,values=>{
            values.forEach((r,i)=>r.forEach((v,j)=>p[i+a.first][j+a.left].populate(v)));
            changed();
        },direction?"Rotate":"Volume ramp",{row:a.first,track:a.left});
        return modified?(direction?"Rotate":"Vol ramp")+" / "+n+" rows / Undo in Edit Op.":"No change";
    }
    button("Vol Ramp",()=>transform(0));
    const amount=field("Rotate by",numbers(63,1),1);
    button("Rotate up",()=>transform(-1));
    button("Rotate down",()=>transform(1));
    message("Loop / Step use all channels. Mix and edits use selected channels.");
    return stop;
}

// Visit unique pattern data, including patterns no longer in the order list.
function references(id,scope="Song",range){
    const result=[];
    song().patterns.forEach((p,index)=>{
        if(scope!=="Song" && p!==pattern()) return;
        p.forEach((row,y)=>row.forEach((note,x)=>{
            if(note.instrument!==id) return;
            if(scope==="Track" && x!==Editor.getCurrentTrack()) return;
            if(scope==="Block" && (x<range.x||x>range.right||y<range.y||y>range.end)) return;
            result.push({index,x,y,note});
        }));
    });
    return result;
}
function report(body){
    const pre=document.createElement("pre");
    body.append(pre);
    return text=>pre.textContent=text;
}
function findPage({body,field,button,message,range,root,exit}){
    const show=report(body);
    const from=sampleField(field,"Find SMP",active()),to=sampleField(field,"Replace by",active()%31+1);
    const scope=field("Search",["Track","Pattern","Song",...range?["Block"]:[]],"Pattern");
    const matches=()=>references(number(from),scope.value,range);
    let index=0,selected;
    function info(){
        index=0;selected=null;
        const hits=matches(),groups=new Map();
        for(const h of hits){
            if(!groups.has(h.index)) groups.set(h.index,new Set());
            groups.get(h.index).add(h.x+1);
        }
        show("SMP "+from.value+" / "+hits.length+" references\n"+Array.from(groups,([p,c])=>"Pattern "+p+" / CH "+[...c].join(" ")).join("\n"));
        message("Explicit sample numbers / repeated patterns counted once");
    }
    from.onchange=scope.onchange=info;
    button("Sample Info",info);
    button("Find next",()=>{
        const hits=matches();
        if(!hits.length) return "No matches";
        const h=selected=hits[index++%hits.length];
        return "Pattern "+h.index+" / Row "+h.y+" / CH "+(h.x+1);
    });
    button("Go to",()=>{
        const h=selected||matches()[0];
        if(!h) return "No matches";
        const pos=numbers(song().length).find(i=>song().patternTable[i]===h.index);
        if(pos===undefined) return "Pattern outside song order";
        exit();
        root.querySelector("#positions").close();
        if(!root.querySelector("#sampler").hidden) root.querySelector("[data-smp=exit]").click();
        if(h.index!==Tracker.getCurrentPattern()) Tracker.setCurrentSongPosition(pos);
        Tracker.setCurrentPatternPos(h.y);
        Editor.setCurrentCursorPosition(h.x*6);
    });
    button("Replace",async ()=>{
        const hits=matches(),a=number(from),b=number(to);
        if(!hits.length||a===b) return "Check matches and sample numbers";
        if(!await ask("Edit Op.", "Replace", "Change "+hits.length+" references from "+hex(a)+" to "+hex(b)+"?")) return;
        change(a,b,id=>{hits.forEach(h=>h.note.instrument=id);changed();},"Replace sample references");
        info();
        return hits.length+" replaced / Undo in Edit Op.";
    });
    info();
}

function bankPage({button,field,message,root,playPreview,stopPreview,exit}){
    if(!Tracker.inFTMode())for(const name of ["Fit Rows","Tune Assist","Breakbeat"])
        button(name,()=>root.dispatchEvent(new CustomEvent("musician",{detail:{name}})));
    if(!Tracker.inFTMode())button("Generate SMP",()=>root.dispatchEvent(new Event("samplegenerate")));
    const src=sampleField(field,"Source",active()),dst=sampleField(field,"With SMP",active()%31+1);
    const keep=field("Keep song",["Yes","No"],"Yes");
    button("Swap SMP",async ()=>{
        const a=number(src),b=number(dst);
        if(a===b) return "Choose two different slots";
        const left=Tracker.getInstrument(a),right=Tracker.getInstrument(b);
        const refs=keep.value==="Yes"?[...references(a),...references(b)].map(({note})=>[note,note.instrument]):[];
        if(!await ask("Edit Op.", "Swap", "Swap "+hex(a)+" and "+hex(b)+" / update "+refs.length+" references?")) return;
        change(false,true,on=>{
            setSlot(a,on?right:left);
            setSlot(b,on?left:right);
            for(const [n,id] of refs) n.instrument=on?(id===a?b:a):id;
            changed();
        },"Swap samples",{instrument:a,retained:[left,right]});
        return "Swapped / Undo in Edit Op.";
    });
    const parts=field("Parts",[4,8,16],4),part=field("Slice",numbers(4,1),1);
    parts.onchange=()=>{
        part.replaceChildren(...numbers(+parts.value,1).map(n=>new Option(n,n)));
        message("Need "+parts.value+" free slots / "+free().length+" available");
    };
    function slice(i){
        const original=Tracker.getInstrument(number(src)),s=original.sample;
        const edge=k=>2*Math.floor(k*s.length/(2*parts.value));
        const data=Array.from(s.data.slice(edge(i),edge(i+1)));
        if(data.length<2) throw Error("Sample too short");
        return instrument(hex(i+1)+" "+original.name,data,{volume:s.volume,finetune:s.finetune,originalSampleRate:s.originalSampleRate});
    }
    const listen=button("Hear slice",()=>playPreview(slice(part.selectedIndex).sample,listen));
    button("Split SMP",()=>install(numbers(+parts.value).map(slice)));
    const wave=field("Wave",["Sine","Square","Triangle","Saw","Noise"],"Sine");
    const period=field("Bytes",[16,32,64,128,256,512,1024,4096],32);
    let generated;
    wave.onchange=period.onchange=()=>{stopPreview();generated=null;};
    function synth(){
        if(generated) return generated;
        const length=+period.value;
        const data=numbers(length).map(i=>{
            const x=i/length;
            const v=wave.value==="Sine"?Math.sin(2*Math.PI*x):wave.value==="Square"?(x<.5?1:-1):
                wave.value==="Triangle"?1-4*Math.abs(x-.5):wave.value==="Saw"?x*2-1:Math.random()*2-1;
            return quantize(v*.85);
        });
        generated=instrument(wave.value+" "+length,data,{loop:sampleLoop(0,length)});
        return generated;
    }
    const preview=button("Hear wave",()=>playPreview(synth().sample,preview));
    button("Make wave",()=>{
        const result=install([synth()]);
        generated=null;
        return result;
    });
    button("Stop",stopPreview);
    button("Kill SMP",async ()=>{
        const i=number(src),old=Tracker.getInstrument(i);
        if(!await ask("Edit Op.", "Clear", "Clear sample "+src.value+" and all its settings? Pattern numbers stay.")) return;
        change(old,Instrument(),value=>setSlot(i,value),"Clear sample",{instrument:i});
        return "Sample cleared / Undo in Edit Op.";
    });
    if(!root.querySelector("#sampler").hidden){
        const speed=field("Mod speed",numbers(255,1),64);
        function process(swap){
            const detail={swap,speed:+speed.value};
            Tracker.setCurrentInstrumentIndex(number(src));
            root.dispatchEvent(new CustomEvent("sampleprocess",{detail}));
            if(detail.error) return detail.error;
            stopPreview();
            return (swap?"Buffer swapped":"Modulated")+" / Undo audio in Sampler";
        }
        button("Swap Buffer",()=>process(true));
        button("Modulate",()=>process(false));
    }
    if(!root.querySelector("#sampler").hidden) button("Draw wave",()=>{
        if(!Tracker.getInstrument(number(src)).sample.length) return "Choose a non-empty source";
        Tracker.setCurrentInstrumentIndex(number(src));
        exit();
        root.dispatchEvent(new Event("drawsample"));
    });
    message("Split / Make wave use free slots ("+free().length+") / Draw in Sampler");
}

function songPage({field,body,button,message,root,exit,run}){
    for(const name of ["Loop A-B","Song Arranger"])
        button(name,()=>root.dispatchEvent(new CustomEvent("musician",{detail:{name}})));
    button("Channel Doctor",()=>root.dispatchEvent(new CustomEvent("musician",{detail:{name:"Channel Doctor"}})));
    const show=report(body);
    const s=song();
    function usage(){
        const positions=numbers(s.length).map(i=>s.patternTable[i]);
        const used=[...new Set(positions)].sort((a,b)=>a-b);
        const unused=numbers(100).filter(p=>!used.includes(p));
        const filled=unused.filter(p=>s.patterns[p]?.some(r=>r.some(n=>n.instrument||n.period||n.effect||n.param)));
        show(["Pattern / Positions",...used.map(p=>p+" / "+positions.flatMap((v,i)=>v===p?[i]:[]).join(", ")),
            "Unused with data / "+(filled.join(" ")||"none"),"Free / "+unused.filter(p=>!filled.includes(p)).join(" ")].join("\n"));
    }
    button("Pattern Usage",usage);
    function duration(){
        const seconds=Math.round(planSong(s,125,6,undefined,true).time);
        return "Song time "+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0")+" / one MOD pass at 125 BPM / speed 6";
    }
    button("Song Time",duration);
    button("Song Message",()=>{
        body.replaceChildren();
        const list=document.createElement("div");
        list.className="song-message";
        const names=slots.map(i=>Tracker.getInstrument(i).name||"");
        const inputs=names.map((name,i)=>{
            const label=document.createElement("label"),input=document.createElement("input");
            label.textContent=hex(i+1);
            input.maxLength=22;
            input.value=name;
            input.setAttribute("aria-label","Name "+hex(i+1));
            label.append(input);
            list.append(label);
            return input;
        });
        body.append(list);
        button("Apply names",()=>{
            const next=inputs.map(f=>f.value);
            if(next.some((name,i)=>name!==names[i] && /[^\x20-\x7e]/.test(name))) return "Use printable ASCII for MOD names";
            change(slots.map(i=>Tracker.getInstrument(i).name),next,values=>{
                slots.forEach((i,j)=>Tracker.getInstrument(i).name=values[j]);
                EventBus.trigger(EVENT.instrumentNameChange,active());
            },"Sample names");
            return "Names saved / Undo in Edit Op.";
        });
        message("31 sample names / 22 characters each / Apply before leaving");
    });
    const picker=document.createElement("input");
    picker.type="file";
    picker.hidden=true;
    body.append(picker);
    button("Open MOD",()=>{picker.value="";picker.click();});
    const index=field("Pattern",[],0),copy=field("Samples",["Keep slots","Import"],"Keep slots");
    let file,version=0;
    picker.onchange=run(async()=>{
        const input=picker.files[0];
        if(!input) return;
        const token=++version;
        file=null;
        index.replaceChildren();
        if(input.size>8*1024*1024) throw Error("File exceeds 8 MiB");
        const buffer=await input.arrayBuffer();
        if(token!==version || !picker.isConnected) return;
        const sounds=ProTracker().samples(buffer,true);
        const count=1+Math.max(...new Uint8Array(buffer,952,128));
        index.replaceChildren(...numbers(count).map(n=>new Option(n,n)));
        file={sounds,view:new DataView(buffer)};
        show(input.name+" / "+count+" patterns\nLoad replaces the pattern at this position only. Import copies referenced samples to free slots.");
    });
    button("Load Pattern",async ()=>{
        if(!file) return "Open a four-channel MOD first";
        const pos=Tracker.getCurrentSongPosition(),old=s.patternTable[pos],target=s.patterns.length;
        if(target>=100) return "No room for another pattern";
        const ids=new Set();
        const rows=numbers(64).map(y=>numbers(4).map(x=>{
            const word=file.view.getUint32(1084+1024*index.value+y*16+x*4);
            const note=Note();
            note.setPeriod((word>>>16)&4095);
            note.instrument=(word>>>24&240)|(word>>>12&15);
            if(note.instrument>31) throw Error("Invalid sample reference");
            if(note.instrument) ids.add(note.instrument);
            note.effect=word>>>8&15;
            note.param=word&255;
            return note;
        }));
        const imports=copy.value==="Import"?[...ids]:[];
        const samples=imports.map(id=>{
            const src=file.sounds.find(item=>item.number===hex(id));
            if(!src) throw Error("Empty source SMP "+hex(id)+" / choose Keep slots");
            const {name,data,...settings}=src.capture();
            return instrument(name,data,settings);
        });
        if(samples.length>free().length) return "Need "+samples.length+" free slots";
        if(!await ask("Edit Op.", "Import", "Use new pattern "+target+" at position "+pos+" and import "+samples.length+" samples?")) return;
        const mapping=free();
        for(const n of rows.flat()){
            const i=imports.indexOf(n.instrument);
            if(i>=0) n.instrument=mapping[i];
        }
        install(samples,on=>{
            if(on) s.patterns[target]=rows;
            else if(s.patterns.length===target+1) s.patterns.pop();
            Tracker.updatePatternTable(pos,on?target:old);
            changed();
        });
        exit();
        root.querySelector("#positions").close();
    });
    usage();
    try{message(duration());}catch(e){message(e.message);}
}

export const morePages={Block:blockPage,Find:findPage,Bank:bankPage,Song:songPage,Composer:ctx=>composerPage({...ctx,install,free,instrument,changed})};
