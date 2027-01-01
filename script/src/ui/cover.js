import {ask} from "./requester.js";
import {decodeCover,coverModel} from "../audio/coverInput.js";
import {joinCover,coverPatterns} from "../fileformats/cover.mjs";
import {scanTimeline,scoreWindows} from "../fileformats/coverTimeline.mjs";
import {separate} from "../audio/coverSeparate.js";
import {coverCompare,compareVersions} from "../audio/coverCompare.js";
import {observeRecording} from "../fileformats/coverRhythm.mjs";
import {coverSounds,matchTimbre,heldChords} from "../fileformats/coverSound.mjs";
import {sampleMidi} from "../fileformats/coverNotes.mjs";
import {coverCheck,coverGates} from "../fileformats/coverCheck.mjs";
import {coverBank} from "./coverBank.js";
import {coverChanges,coverSeeds,coverDraw,coverEdits,selectCover,melodyMask,passages,leadProfile,differentLead} from "../fileformats/coverVersions.mjs";
import {coverABC,arrangeCover,copyCover,NoAccompaniment} from "../fileformats/coverArrange.mjs";
import {coverCreativity,defaultCreativity} from "../fileformats/coverCreativity.mjs";
import {profiles} from "../fileformats/arranger.mjs";
import {clockText} from "../fileformats/songLength.mjs";
import {layout} from "../fileformats/songArranger.mjs";
import {kitVolume} from "../fileformats/composerQuality.mjs";
import {selectKit} from "../fileformats/kits.mjs";
import {balance} from "../fileformats/composerSound.mjs";
import {livePreview} from "../audio/livePreview.js";
import {triumphBank} from "./triumphBank.js";
import {saveFile} from "../filesystem.js";
import Tracker from "../tracker.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS} from "../enum.js";
import Instrument from "../models/instrument.js";
import {bassLine} from "../fileformats/music.mjs";
import Note from "../models/note.js";
import ProTracker from "../fileformats/protracker.js";

// Like the Composer planner, remember only the selected Files across
// dialog opens. Decoded audio and model tensors belong to the session.
const files={};
const timing={bpm:125,speed:6};
const keys=["C","C#","D","Eb","E","F","F#","G","Ab","A","Bb","B"];
function readTime(s){
    const m=/^(?:(\d+):([0-5]?\d(?:\.\d+)?)|(\d+(?:\.\d+)?))$/.exec(s.trim());
    if(!m)throw Error("Use mm:ss or seconds");
    return m[3]?+m[3]:+m[1]*60+Number(m[2]);
}

async function prepare(windows,style,kit,seed,instrument,name,melody,sampleMode,keepLead){
    const bank=await triumphBank();
    const {grid}=windows.find(w=>w.grid.ticks.some(t=>t.lead))||windows[0];
    const chosen=selectKit(bank,grid,style,grid.ticks[0].bpm,seed,kit,[],true);
    if(grid.observations&&!kit)matchTimbre(grid,bank,chosen);
    const samples=chosen.map(({item,src},i)=>{
        const sample=item.capture(src);
        const {data,loop,volume}=sample;
        sample.volume=balance(data,loop,kitVolume(data,volume,i,style),i);
        return sample;
    });
    let sounds;
    if(grid.observations){
        const tones=!kit&&sampleMode==="Original + TR0";
        for(const part of windows)sounds=coverSounds(part.grid,bank,samples,sampleMode!=="TR0 only",sounds,tones,keepLead);
    }else{
        sounds={tuning:samples.map(sampleMidi)};
        if(grid.faithful&&!melody){
            sounds.chords={};
            for(const part of windows)heldChords(part.grid.ticks,samples,sounds.chords);
        }
    }
    const items=samples.map(({name,data,...settings})=>instrument(name,data,settings));
    const recorded=samples.filter(s=>s.name.startsWith("REC ")&&!/^REC (Seq|Sweep|Tom|Kick|Snare|Hat|Riff) \d+$/.test(s.name)).map(s=>s.name.slice(4));
    if(sounds.percussion)recorded.push("Drums ×"+sounds.percussion.zones.length);
    if(sounds.riff)recorded.push("Riff ×"+sounds.riff.length);
    if(sounds.sequence){
        const [body,filter]=sounds.sequence.zones;
        recorded.unshift("Seq ×"+body.length,"Sweep ×"+filter.length);
    }
    while(items.length<31)items.push(Instrument());
    const base=joinCover(windows);
    if(sounds.percussion)base.sourceHits=windows.flatMap(({grid,start})=>grid.observations.hits
        .filter(h=>h.time>=grid.captureFrom).map(h=>({time:start+h.time})));
    return {...build(base,style,name,melody,{sounds,items,recorded}),base};
}

function build(grid,style,name,melody,palette,reference,clock){
    const {sounds,items,recorded}=palette;
    const raw=coverPatterns(grid,melody,sounds,reference?.raw,clock);
    if(!grid.observations)bassLine(raw,grid.parts,"Smooth",style,items[1].sample,true);
    const patterns=raw.map(pattern=>pattern.map(row=>row.map(cell=>{
        const note=Note();
        note.setPeriod(cell.period);
        return Object.assign(note,cell);
    })));
    const song=layout({},0,"Song",patterns,grid.parts.map(p=>p.section));
    Object.assign(song,{title:name.slice(0,20),modTail:undefined,modRestartByte:127,typeId:"M.K."});
    const instruments=[null,...items];
    let buffer;
    ProTracker().write(file=>{buffer=file.buffer;},{internal:true,preview:{song,instruments}});
    const built={buffer,song,instruments,items,raw,tuning:sounds.tuning,palette,recorded};
    if(grid.classic){
        built.classic=build(grid.classic,style,name,melody,palette,reference?.classic,raw);
        const diff=coverChanges(built.classic.buffer,buffer,{channels:true});
        built.channelChanges=passages(diff.changes);
        built.classicPatterns=diff.reference;
    }
    return built;
}

export function coverPage({view,bankView,controls,field,input,labeled,button,run,message,exit,instrument,install,changed,
    getPlanner,pickPlanner,downloadPlanner,work,stop,play,analyze}){
    const song=Tracker.getSong(),models={};
    let clip,scan,result,selection,queueJob,previous;
    const method=field("Cover method",["Faithful","YuE2 Arrange"],"Faithful");
    const leadMode=field("Lead",["YuE2","Original"],"YuE2");
    leadMode.setAttribute("aria-label","Cover lead");
    leadMode.title="YuE2 varies the theme as well as the backing. Original locks the transcribed melody.";
    const creativity=field("Creativity",Object.keys(coverCreativity),defaultCreativity);
    creativity.setAttribute("aria-label","Cover creativity");
    creativity.title="How far YuE2 can vary the lead and backing. Lead Original always keeps the melody.";
    for(const option of creativity.options)option.title=coverCreativity[option.value].hint;
    const quality=field("Cover quality",["High","Standard","Max"],"High");
    const high=()=>quality.value!=="Standard";
    const channels=field("Channels",["Dynamic","Classic"],"Dynamic");
    channels.title="Dynamic follows whole phrases. Classic uses the original channel assignments.";
    const active=take=>channels.value==="Classic"&&take?.classic||take;
    let change=-1;
    channels.onchange=()=>{
        stop();change=-1;
        message(channels.value+" channels"+(result?" • "+active(result).check.text:""));
    };
    quality.options[2].title="YuE2 • Compare 3 candidates per phrase for each generated part";
    const timingMode=field("Timing",["Precise","Rows"],"Precise");
    const drums=field("Drums",["Auto","Off"],"Auto");
    drums.setAttribute("aria-label","Cover drums");
    drums.title="Auto follows detected percussion. Off leaves the channel free for melodic replies.";
    const sampleMode=field("Cover samples",["Original + TR0","Drums + TR0","TR0 only"],"Original + TR0");
    sampleMode.title="Kit 0 can sample the lead, bass and drums. Faithful High can separate repeated riffs, tuned percussion, synth sequences and filter sweeps.";
    const range=field("Range",["Full Song","Excerpt"],"Full Song");
    const start=input("From mm:ss"),end=input("To mm:ss");
    const from=labeled("From ",start),to=labeled("To ",end);
    const bpm=input("Cover BPM","number"),down=input("Downbeat seconds","number");
    bpm.min=32;bpm.max=255;bpm.placeholder="Auto";
    down.min=0;down.step=.01;down.placeholder="Auto";
    const key=field("Target key",["Original",...keys],"Original");
    key.title="Transpose melody and chords together, keeping major or minor";
    const style=field("Cover style",Object.keys(profiles),Object.keys(profiles)[0]);
    const kit=field("TR0 kit",Array.from({length:15},(_,i)=>i),0);
    kit.options[0].textContent="0 Auto";
    kit.title="Kit 0 can sample lead and bass with Original + TR0. Numbered kits keep their instruments.";
    const versions=input("Versions","number");
    versions.value=1;versions.required=true;versions.min=1;versions.max=100;
    const countBox=labeled("Versions ",versions);
    const seed=input("Cover seed","number");
    seed.placeholder="Random";seed.min=0;seed.max=4294967295;
    const seedBox=labeled("YuE2 seed ",seed);
    const roll=button("Random",()=>{
        seed.value=coverSeeds(1,"")[0];
        seed.onchange();
    });
    const random=document.createElement("span");
    seedBox.append(random);
    const multi=()=>arrange()&&Number(versions.value)>1;
    const seedBank=button("Seed Bank",()=>openBank());
    seedBank.className="style-line cover-bank-button";
    const bank=coverBank({body:bankView,button:(name,fn)=>button(name,fn,bankView),message,
        cancel:()=>queueJob?.abort(),
        back(){
            bankView.hidden=true;
            bankView.remove();
            view.hidden=false;
            view.parentElement.scrollTop=0;
            controls();
            message("Cover • Generate or open Seed Bank");
        },
        repeat(e){
            method.value="YuE2 Arrange";
            versions.value=1;
            seed.value=e.seed;
            const s=e.settings;
            leadMode.value=s.lead||"Original";
            creativity.value=s.creativity||defaultCreativity;
            channels.value=s.channels||"Classic";
            quality.value=s.quality;
            if(selection&&!!selection.observations!==high())reset();
            style.value=s.style;
            kit.value=s.kit;
            sampleMode.value=s.drums||"Original + TR0";
            drums.value=s.drumTrack||"Auto";
            timingMode.value=s.timing;
            if(clip?.name===s.name){
                if(range.value!==s.range||s.range==="Excerpt"&&(start.value!==s.start||end.value!==s.end)){
                    reset();
                    range.value=s.range;start.value=s.start;end.value=s.end;
                }
                bpm.value=s.bpmInput;down.value=s.down;
                key.value=s.key;
            }
            result=null;
            controls();
            message("Seed "+e.seed+" • "+(clip?.name===s.name?"Generate":"Load "+s.name+" and choose Use seed again"));
        },
        async use(e,buffer){
            validateEditor();
            const decoded=ProTracker().preview(buffer);
            const song=layout({},0,"Song",decoded.patterns,e.sections);
            Object.assign(song,{title:decoded.title,modTail:undefined,modRestartByte:decoded.modRestartByte,typeId:decoded.typeId});
            await use({song,items:decoded.instruments.slice(1)});
        }
    });
    async function openBank(){
        if(!queueJob)stop();
        view.after(bankView);
        view.hidden=true;
        bankView.hidden=false;
        view.parentElement.scrollTop=0;
        controls();
        await bank.open();
        if(!queueJob)message("Cover Seed Bank • Select a version for Listen or Listen A/B");
    }
    const info=document.createElement("div"),status=document.createElement("div");
    info.className=status.className="cover-status";
    info.setAttribute("role","status");
    const planner=button("Load YuE2",pickPlanner),getPlannerButton=button("Get YuE2",downloadPlanner);
    function fileButton(title,accept,multiple,load){
        const picker=document.createElement("input");
        picker.hidden=true;picker.type="file";picker.accept=accept;picker.multiple=multiple;
        view.append(picker);
        picker.onchange=run(()=>picker.files.length&&load([...picker.files]));
        return button(title,()=>{picker.value="";picker.click()});
    }
    const audio=fileButton("Load Audio","audio/*,.wav,.mp3,.m4a,.flac,.ogg",false,([file])=>work(async(signal,report)=>{
        report("Reading "+file.name);
        const decoded=await decodeCover(file);
        signal.throwIfAborted();
        clip=decoded;previous=null;start.value="00:00";
        end.value=clockText(Math.floor(clip.duration))+"."+String(Math.floor(clip.duration*1000)%1000).padStart(3,"0");
        range.value="Full Song";
        reset();
        report("Audio ready • "+(ready()?"Analyze or Generate":"Load Models"));
    }));
    const weights=fileButton("Load Models",".gguf,.onnx,application/octet-stream",true,list=>work(async(signal,report)=>{
        for(const file of list){
            report("Checking "+file.name);
            const model=await coverModel(file);
            signal.throwIfAborted();
            models[model.id]=model;
            files[model.id]=file;
        }
        report(ready()?"Models ready • "+(clip?"Analyze or Generate":"Load Audio"):needs());
    }));
    function download(title,name){
        return button("Get "+title,async()=>{
            if(await ask("Cover","Download","Download "+name+" from Hugging Face? M-A-P • CC BY-NC 4.0. Select both files in Load Models."))
                window.open("https://huggingface.co/Serveurperso/YuE2-GGUF/resolve/main/"+name+"?download=true","_blank","noopener,noreferrer");
        });
    }
    const getMert=download("MERT","MERT-v2-FullSong-Q8_0.gguf");
    const getSheet=download("SheetSage2","SheetSage2-Q8_0.gguf");
    const getDemucs=button("Get HTDemucs",async()=>{
        if(await ask("Cover High","Download","Download htdemucs.onnx (166 MiB) from Ghilda on Hugging Face? HTDemucs by Meta • MIT. Choose it in Load Models."))
            window.open("https://huggingface.co/Ghilda/htdemucs-onnx/resolve/main/htdemucs.onnx?download=true","_blank","noopener,noreferrer");
    });
    const analyzeButton=button("Analyze",()=>work(recognize));
    const original=button("Original",()=>listen("original"));
    const melody=button("Melody",()=>listen("melody"));
    const mod=button("Cover MOD",()=>listen("cover"));
    const saveABC=button("Save ABC",()=>saveFile(new Blob([coverABC(result?.score||result?.base||joinCover(makeWindows()),title())],{type:"text/plain"}),title()+".abc"));
    const saveMOD=button("Save MOD",()=>saveFile(new Blob([active(result).buffer],{type:"application/octet-stream"}),title()+".mod"));
    const title=()=>clip.name.replace(/\.[^.]*$/,"").replace(/[^\x20-\x7e]/g,"_").slice(0,20)||"Cover";
    const ready=()=>files.mert2&&files.sheetsage2&&(!high()||files.htdemucs);
    const needs=()=>files.mert2&&files.sheetsage2?"High needs htdemucs.onnx • Get HTDemucs or choose Standard":
        "Load Models • select MERT and SheetSage2 Q8_0"+(high()?" and htdemucs.onnx":"");
    const part=field("A/B part",["Mix","Melody","Bass","Drums","Channels"],"Mix");
    const position=field("A/B POS",[0],0);
    const compare=button("Listen A/B",()=>comparePart(false));
    const jump=button("Next change",()=>comparePart(true));
    const comparePart=next=>work(async(signal,report)=>{
        validateEditor();
        Audio.checkState();
        if(part.value==="Channels"&&result.classic){
            const list=result.channelChanges;
            if(next)change=(change+1)%list.length;
            const at=next?Math.max(0,list[change].time-1.2):result.check.positions[+position.value].mod;
            if(next)position.value=list[change].row>>6;
            report("Rendering channels • "+at.toFixed(1)+" s");
            const node=await compareVersions(Audio.context,result.buffer,result.classicPatterns,at,result.check.elapsed,signal);
            signal.throwIfAborted();
            play(node);node.start();
            report("A Classic → B Dynamic • "+at.toFixed(1)+" s • "+(list.length?"Loop":"Identical"));
            return;
        }
        report("Rendering A/B • POS "+position.value);
        const {output,description,seconds}=await coverCompare(Audio.context,clip,selection,active(result),+position.value,part.value,signal);
        signal.throwIfAborted();
        const node=Audio.context.createBufferSource();
        node.buffer=output;
        node.loop=true;
        node.connect(Audio.context.destination);
        play(node);node.start();
        report("A Original → B MOD • "+description+" • "+seconds.toFixed(1)+" s each • Loop");
    });
    sampleMode.parentElement.className=seedBox.className="style-line";
    from.className=to.className="style-line";
    const downloads=document.createElement("div");
    downloads.className="cover-downloads";
    downloads.append(getMert,getSheet,getDemucs);
    const arrange=()=>method.value==="YuE2 Arrange";
    const keepLead=()=>!arrange()||leadMode.value==="Original";
    method.parentElement.className=style.parentElement.className=creativity.parentElement.className="style-line";
    view.append(method.parentElement,quality.parentElement,creativity.parentElement,leadMode.parentElement,countBox,
        info,audio,weights,analyzeButton,original,downloads,status,
        range.parentElement,timingMode.parentElement,channels.parentElement,drums.parentElement,sampleMode.parentElement,from,to,
        style.parentElement,kit.parentElement,key.parentElement,labeled("BPM ",bpm),labeled("Beat 1 s ",down),saveABC,saveMOD,
        seedBox,roll,planner,getPlannerButton,seedBank,melody,mod,part.parentElement,position.parentElement,compare,jump);
    versions.oninput=controls;
    versions.onchange=()=>{stop();message(multi()?"Different random seeds • Listen while the queue runs":"Blank seed = random")};
    part.onchange=position.onchange=()=>{change=-1;stop();controls()};
    function reset(keepTiming=false){
        scan=selection=result=null;
        if(!keepTiming){bpm.value=down.value="";key.value="Original"}
        bpm.placeholder=down.placeholder="Auto";
    }
    quality.onchange=()=>{
        if(selection&&!!selection.observations!==high())reset();
        result=null;stop();
        message(quality.value==="Max"?"Max • 3 YuE2 candidates per phrase":ready()?"Analyze or Generate":needs());
    };
    creativity.onchange=()=>{
        result=null;stop();
        message(creativity.value+" • "+(leadMode.value==="Original"?"Backing only • Original lead":coverCreativity[creativity.value].hint));
    };
    for(const el of [range,start,end]){
        el.onchange=()=>{
            reset(el===end||el===range&&selection?.start===0&&Number(start.value.replace(":",""))===0);
            stop();message(ready()?"Analyze or Generate":needs());
        };
    }
    for(const el of [style,kit,bpm,down,key,method,leadMode,seed,timingMode,sampleMode,drums]){
        el.onchange=()=>{
            if(!arrange()&&quality.value==="Max")quality.value="High";
            result=null;stop();message("Settings changed • Generate to refresh the MOD");
        };
    }
    function refresh(busy){
        view.inert=busy;
        from.hidden=to.hidden=range.value!=="Excerpt";
        quality.options[2].disabled=quality.options[2].hidden=!arrange();
        creativity.parentElement.hidden=leadMode.parentElement.hidden=planner.hidden=getPlannerButton.hidden=seedBox.hidden=countBox.hidden=roll.hidden=!arrange();
        seed.hidden=roll.disabled=multi();
        random.hidden=!multi();
        random.textContent="Random × "+versions.value;
        planner.textContent=getPlanner()?"YuE2 / Change":"Load YuE2";
        info.textContent=clip?clip.name+" • "+clockText(clip.duration):"Load a recording • WAV, MP3, FLAC or M4A";
        if(scan)info.textContent+=" • "+(result?.base?.tempo||scan.bpm||"?")+" BPM • "+scan.meter.join("/")+" • "+(scan.key||"?")+
            " • Vocal "+scan.vocal+" / Ins "+scan.ins;
        status.textContent=(files.mert2?"MERT OK":"MERT 902 MB")+" / "+(files.sheetsage2?"SheetSage2 OK":"SheetSage2 106 MB")+
            (high()?(files.htdemucs?" / HTDemucs OK":" / HTDemucs 166 MiB"):"")+
            (result?" • "+result.song.length+" patterns"+(high()?" • REC "+(result.recorded.join(", ")||"none"):""):" • Local WebGPU");
        getMert.hidden=!!files.mert2;
        getSheet.hidden=!!files.sheetsage2;
        getDemucs.hidden=!high()||!!files.htdemucs;
        downloads.hidden=!!ready();
        melody.className=mod.className="style-line";
        channels.parentElement.hidden=timingMode.parentElement.hidden=sampleMode.parentElement.hidden=!high();
        jump.hidden=!result?.classic||part.value!=="Channels";
        compare.classList.toggle("style-line",jump.hidden);
        jump.disabled=!result?.channelChanges?.length;
        part.parentElement.hidden=position.parentElement.hidden=compare.hidden=!result;
        part.disabled=!high();
        if(!high())part.value="Mix";
        if(result&&position.options.length!==result.check.positions.length){
            position.replaceChildren(...result.check.positions.map((_,i)=>new Option(String(i),String(i))));
        }
        original.disabled=!clip;
        analyzeButton.disabled=!clip;
        melody.disabled=!scan||!(scan.vocal+scan.ins);
        key.disabled=!scan?.key;
        saveABC.disabled=!scan;
        mod.disabled=saveMOD.disabled=!result;
        return {listen:!!clip,use:!!result,count:multi()?+versions.value:1};
    }
    function excerpt(){
        if(!clip)throw Error("Load Audio first");
        if(range.value==="Full Song")return {pcm:clip.mono,start:0,duration:clip.duration};
        const a=readTime(start.value),b=readTime(end.value);
        if(a>=b||b>clip.duration+0.001||b-a<.05)throw Error("Check From / To inside recording");
        return {pcm:clip.mono.subarray(Math.round(a*24000),Math.round(b*24000)),start:a,duration:b-a};
    }
    async function recognize(signal,report){
        const selected=excerpt();
        if(!ready())throw Error(needs());
        const {transcribe}=await import("../audio/coverTranscribe.js");
        for(const [id,file] of Object.entries(files)){
            if(models[id]||id==="htdemucs"&&!high())continue;
            report("Checking "+file.name);
            const model=await coverModel(file);
            signal.throwIfAborted();
            models[id]=model;
        }
        selection=await scanTimeline(clip,selected,high(),async(part,status)=>{
            let observations;
            if(high()){
                const stems=await separate(clip.audio,part,models.htdemucs,status,signal);
                signal.throwIfAborted();
                observations=observeRecording(stems,clip.audio,part.start);
            }
            const events=await transcribe(part.pcm,models,status,signal,undefined,true);
            signal.throwIfAborted();
            return {events,observations};
        },signal,report,previous);
        previous=selection;
        scan=selection.info;result=null;
        bpm.placeholder=String(scan.bpm||"Set BPM");
        down.placeholder=String(scan.downbeat.toFixed(2));
        report(scan.bpm?"Score ready • Melody or Generate":"Set BPM, then Generate");
    }
    function makeWindows(){
        if(!selection)throw Error("Analyze first");
        if(!bpm.checkValidity()||!down.checkValidity())throw Error("Check BPM or first downbeat");
        return scoreWindows(selection,{faithful:!arrange(),precise:timingMode.value==="Precise",drums:drums.value!=="Off",
            sequence:!arrange()&&high()&&kit.value==="0"&&sampleMode.value==="Original + TR0",
            recordDrums:!arrange()&&high()&&sampleMode.value!=="TR0 only"&&drums.value!=="Off",
            style:style.value,key:key.value==="Original"?null:key.value,
            bpm:bpm.value?+bpm.value:null,downbeat:down.value?+down.value:null});
    }
    function validateEditor(){
        if(Tracker.inFTMode()||Tracker.getTrackCount()!==4||Tracker.getPatternLength()!==64)
            throw Error("Open a four-channel MOD project first");
        if(SETTINGS.vblank)throw Error("Select CIA timing for Cover tempo changes");
    }
    async function check(grid,built,controller,report){
        const audio=await analyze(built.buffer,timing,built.song.patterns,built.instruments,grid,controller,report);
        controller.signal.throwIfAborted();
        function measure(take,score){
            const observations=drums.value==="Off"?undefined:grid.sourceHits?{hits:grid.sourceHits}:selection.observations;
            take.check=coverCheck({...score,observations},take.raw,take.tuning,selection.events,selection.duration);
            take.gates=coverGates(score,take.raw);
        }
        measure(built,grid);
        if(grid.classic)measure(built.classic,grid.classic);
        return audio;
    }
    function generate(){
        return work(async(signal,report,controller)=>{
            change=-1;
            validateEditor();
            if(arrange()&&!getPlanner())throw Error("Load YuE2 for Arrange, or choose Faithful");
            if(arrange()&&!versions.checkValidity())throw Error("Choose 1-100 versions");
            if(arrange()&&!multi()&&!seed.checkValidity())throw Error("Check YuE2 seed");
            if(!scan)await recognize(signal,report);
            signal.throwIfAborted();
            const original=await prepare(makeWindows(),style.value,+kit.value,42,instrument,title(),false,sampleMode.value,keepLead());
            const {base}=original;
            signal.throwIfAborted();
            if(!arrange()){
                const audio=await check(base,original,controller,report);
                result=original;
                report("Cover ready • "+active(result).check.text+(audio.peak==null?" • "+audio.text:
                    audio.peak>1?" • Check peak":audio.peak===0?" • Silent":""));
                return;
            }
            const draw=multi()?coverDraw():undefined;
            const seeds=coverSeeds(+versions.value,seed.value,draw);
            if(!multi())seed.value=seeds[0];
            const varyLead=leadMode.value==="YuE2";
            const leads=varyLead?[leadProfile(active(original).buffer,base.ticks.length)]:[];
            const settings={name:clip.name,style:style.value,quality:quality.value,kit:+kit.value,key:key.value,lead:leadMode.value,creativity:creativity.value,
                range:range.value,start:start.value,end:end.value,bpm:base.tempo,bpmInput:bpm.value,down:down.value,
                timing:timingMode.value,drums:sampleMode.value,drumTrack:drums.value,channels:high()?channels.value:"Classic"};
            let queue,engine;
            queueJob=controller;
            try{
                queue=await bank.start(seeds,settings);
                signal.throwIfAborted();
                if(multi())await openBank();
                const update=text=>{
                    if(signal.aborted)return;
                    bank.update(text);
                    if(bankView.hidden)report(text);
                };
                update("Opening YuE2");
                const [{loadPlanner},{plan}]=await Promise.all([import("../audio/yueWebGPU.js"),import("../audio/yueTokens.js")]);
                signal.throwIfAborted();
                engine=await loadPlanner(getPlanner(),update,signal);
                const started=Date.now(),seen=[];
                for(const entry of queue){
                    signal.throwIfAborted();
                    entry.state="WORK";bank.refresh();
                    const i=entry.index;
                    const average=i?(Date.now()-started)/i:0;
                    const finish=started+average*queue.length;
                    let round=1;
                    const progress=text=>{
                        const eta=i?" • ETA "+clockText(Math.max(0,finish-Date.now())/1000):"";
                        update((i+1)+"/"+queue.length+" • Seed "+entry.seed+(round>1?" • Retry "+(round-1)+"/2":"")+eta+" • "+text);
                    };
                    try{
                        const {grid,stats,built,edits,lead}=await selectCover(entry,draw,seen,base.ticks.length,signal,async attempt=>{
                            round=attempt;
                            if(round>1)bank.refresh();
                            const grid=copyCover(base);
                            const stats=await arrangeCover(grid,style.value,entry.seed,engine,plan,signal,progress,quality.value,varyLead,settings.creativity);
                            signal.throwIfAborted();
                            const built=build(grid,style.value,title(),false,original.palette,original);
                            const edits=coverEdits(active(original).buffer,active(built).buffer);
                            const lead=varyLead&&leadProfile(active(built).buffer,grid.ticks.length);
                            if(lead&&!differentLead(lead,leads,draw?coverCreativity[settings.creativity].minLead:0))
                                throw new NoAccompaniment("Too little melodic variation in the exported MOD. Try another seed");
                            return {grid,stats,built,edits,lead};
                        });
                        const audio=await check(grid,built,controller,progress);
                        const {reference,counts,patterns,changes}=coverChanges(original.buffer,built.buffer,grid);
                        const notice=round>1?"New seed after "+(round-1)+(round===2?" retry":" retries"):
                            edits.size<Math.max(3,grid.parts.length*2)?"Few changes":"";
                        const summary=settings.creativity+" • "+(lead?stats.leadRows+" lead rows • ":"Original lead • ")+stats.changes+" bass edits • "+stats.accepted+"/"+stats.phrases+" phrases • "+stats.attempts+" tries";
                        const other=built.classic&&coverChanges(original.classic.buffer,built.classic.buffer,grid.classic);
                        await bank.readyTake(entry,{check:built.check,sections:grid.parts.map(p=>p.section),
                            rank:stats.rank,direction:stats.direction,summary,notice,patterns,counts,changes:passages(changes),audio:audio.text,
                            channelChanges:built.channelChanges,classic:other&&{counts:other.counts,patterns:other.patterns,
                                changes:passages(other.changes),check:built.classic.check}},
                            {buffer:built.buffer,reference,classic:built.classicPatterns,classicReference:other?.reference,
                                melody:melodyMask(built.gates),classicMelody:built.classic&&melodyMask(built.classic.gates)});
                        signal.throwIfAborted();
                        seen.push(edits);
                        if(lead){leads.push(lead);built.score=grid}
                        if(!multi()||queue.find(e=>e.state==="READY")===entry)result=built;
                        if(!multi())report("Seed "+entry.seed+" • "+stats.direction+" • "+summary+" • Arrangement "+stats.rank+"/100 • "+active(built).check.text+
                            (notice?" • "+notice:"")+(bank.inRam(entry)?" • RAM only / Save MOD":""));
                    }catch(err){
                        signal.throwIfAborted();
                        entry.state="ERROR";entry.error=err.message;
                        bank.refresh();
                        if(!multi()||/GPU disconnected|device lost/i.test(err.message))throw err;
                    }
                }
                if(multi())report("Cover Seed Bank • "+queue.filter(e=>e.state==="READY").length+"/"+queue.length+" ready");
            }finally{
                engine?.close();
                if(queue)bank.finish(queue);
                queueJob=null;
                if(signal.aborted&&bankView.isConnected)message("Queue stopped • Finished versions kept");
            }
        });
    }
    async function listen(which=result?"cover":"original"){
        stop();Audio.checkState();
        if(which==="original"){
            const {start,duration}=excerpt();
            const node=Audio.context.createBufferSource();
            node.buffer=clip.audio;
            node.connect(Audio.context.destination);
            play(node);node.start(0,start,duration);
            return message("Original • "+clip.name);
        }
        validateEditor();
        if(which==="melody")return work(async(signal,report)=>{
            const built=active(result?.score?build(result.score,style.value,title(),true,result.palette):
                await prepare(makeWindows(),style.value,+kit.value,42,instrument,title(),true,sampleMode.value,keepLead()));
            signal.throwIfAborted();
            play(livePreview(built.buffer,timing,0,message,()=>message("Melody finished")));
            report("Melody • "+(high()?channels.value:"Classic"));
        });
        if(!result)throw Error("Generate first");
        play(livePreview(active(result).buffer,timing,0,message,()=>message("Cover finished")));
        message("Cover MOD • "+result.song.length+" patterns");
    }
    async function use(take=active(result)){
        stop();validateEditor();
        if(!take)throw Error("Generate first");
        if(!await ask("Cover","Use","Replace the song and all samples with "+take.song.length+" cover patterns? Undo is available in Edit Op."))return;
        if(Tracker.getSong()!==song)throw Error("Song changed • reopen Composer");
        installCover(song,take.song,take.items,install,changed);
        exit();
    }
    function release(){
        delete models.mert2;
        delete models.sheetsage2;
        delete models.htdemucs;
    }
    return {refresh,listen,generate,use,release,openBank,dispose:()=>bank.dispose()};
}

// Keep the undo action independent of the recording and model buffers.
function installCover(song,next,items,install,changed){
    const before=Object.fromEntries(Object.keys(next).map(key=>[key,song[key]]));
    before.start=Tracker.getCurrentSongPosition();
    const row=Tracker.getCurrentPatternPos(),tempo=Tracker.getInitialTempo();
    install(items,on=>{
        const {start,...state}=on?next:before;
        Object.assign(song,state);
        Tracker.setBPM(on?125:tempo.bpm);
        Tracker.setAmigaSpeed(on?6:tempo.speed);
        Tracker.setCurrentSongPosition(start);
        Tracker.updatePatternTable(start,song.patternTable[start]);
        Tracker.setCurrentPatternPos(on?0:row);
        EventBus.trigger(EVENT.songPropertyChange,song);
        changed();
    },true,"Cover",[before,next]);
}
