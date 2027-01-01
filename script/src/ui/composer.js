import {coverPage} from "./cover.js";
import {ask,inform} from "./requester.js";
import {highInfo,highSong} from "../fileformats/highSong.mjs";
import {audioCheck,mixMoves,preferMix} from "../fileformats/audioCheck.mjs";
import {bassLine,progression} from "../fileformats/music.mjs";
import {polish,polishSample,texture} from "../fileformats/polish.mjs";
import {markSampleDataChanged} from "../audio/sampleBuffer.js";
import {change} from "./classicBlocks.js";
import {balance,enhance,soundReport,drumTails} from "../fileformats/composerSound.mjs";
import {openBank} from "./seedBank.js";
import {livePreview} from "../audio/livePreview.js";
import {clockText,timedRows,finishAt} from "../fileformats/songLength.mjs";
import {selectKit,kitWarnings,alternateLead} from "../fileformats/kits.mjs";
import {groups,hookPosition,extendSong,phrasePlan,riffABC,contextFor,fromSuffix} from "../fileformats/songPhrases.mjs";
import {chooseScore,kitVolume,review,variety} from "../fileformats/composerQuality.mjs";
import {planSong} from "../audio/songWav.js";
import Tracker from "../tracker.js";
import Audio from "../audio.js";
import Note from "../models/note.js";
import ProTracker from "../fileformats/protracker.js";
import EventBus from "../eventBus.js";
import {expression,arrangement,sequence,sections,songParts,readOrder,readMotif,layout} from "../fileformats/songArranger.mjs";
import {EVENT,SETTINGS} from "../enum.js";
import {renderFrame} from "../audio/renderFrame.js";
import {saveFile} from "../filesystem.js";
import {profiles,selectSound} from "../fileformats/arranger.mjs";
import {inspectMod,phrase,patchedMod,roles as aiRoles} from "../fileformats/modPolish.mjs";
import {generateTakes} from "../fileformats/polishTakes.mjs";
import {perform,defaults as fullPerformance,fields as performanceChoices,roleControl} from "../fileformats/polishPerformance.mjs";
import {parseScore} from "../fileformats/composer.mjs";
import {triumphBank} from "./triumphBank.js";

const styles=Object.keys(profiles);
const roles=["Lead","Bass","Kick","Snare","Hat","Arp"];
// File access is explicitly granted by the user and only retained for this page.
let model;

async function previewAudio(ctx,result){
    // dev.html can still be cached with an older renderer that returns a WAV
    // blob. Its iframe has been removed, so read the bytes in this document.
    if(typeof result?.arrayBuffer==="function" && result.size){
        const wav=await new Blob([result]).arrayBuffer();
        return ctx.decodeAudioData(wav);
    }
    const {channels,rate}=result||{};
    if(!channels?.[0]?.length || channels[1]?.length!==channels[0].length || !(rate>0))
        throw Error("Preview unavailable / reload Tracker and try again");
    const audio=ctx.createBuffer(2,channels[0].length,rate);
    audio.copyToChannel(channels[0],0);
    audio.copyToChannel(channels[1],1);
    return audio;
}

export function composerPage({body,button,field,message,exit,run,install,free,instrument,changed}){
    const song=Tracker.getSong(),pos=Tracker.getCurrentSongPosition(),old=song.patternTable[pos];
    let abc,score,revision=0,source,task,job;
    let arrangementSide="A",lastReport="",mixCache;
    const panel=body.closest("dialog"),nav=panel.querySelector("nav"),footer=panel.querySelector("footer");
    const mode=field("Mode",["Pattern","Song","Continue","Variation","Rebuild CH","Cover"],"Song");
    const covering=()=>mode.value==="Cover";
    const method=field("Method",["Hook First","Full Songs"],"Hook First");
    const hooks=()=>mode.value==="Song" && method.value==="Hook First";
    const themes=input("Themes","number");
    themes.min=1;themes.max=20;themes.value=5;themes.required=true;
    const themeBox=labeled("Themes ",themes);
    themes.title="Generate 1-20 hooks, then choose Build Song";
    const key=field("Key",["Auto","C","Db","D","Eb","E","F","F#","G","Ab","A","Bb","B"],"Auto");
    const tonality=field("Tonality",["Major","Minor"],"Major");
    const chordsInput=input("Progression");
    chordsInput.placeholder="Auto / Am F C G";
    const creativity=field("Creativity",["Strict","Balanced","Creative","Experimental"],"Balanced");
    const bassMode=field("Bass motion",["Auto","Smooth","Bounce"],"Auto");
    const returns=field("Chorus",["Evolving","Fixed"],"Evolving");
    const musicFields={key,tonality,creativity,bassMode,returns,chordsInput};
    const musicSettings=()=>Object.fromEntries(Object.entries(musicFields).map(([k,v])=>[k,v.value]));
    function restoreMusic(settings={}){
        for(const [k,el] of Object.entries(musicFields))el.value=settings[k]??({key:"Auto",tonality:"Major",creativity:"Balanced",bassMode:"Auto",returns:"Evolving",chordsInput:""}[k]);
    }
    function musicKey(){
        if(key.value==="Auto")return "";
        const minor=tonality.value==="Minor";
        return (minor?({Db:"C#",Ab:"G#"})[key.value]||key.value:key.value)+(minor?"m":"");
    }
    method.onchange=()=>{stop();controls();};
    const count=input("Patterns","number");
    count.min=1;count.max=100;count.required=true;
    const duration=input("Length mm:ss");
    const songs=input("Songs","number");
    songs.min=1;songs.max=100;songs.value=1;songs.required=true;
    function labeled(text,child){
        const label=document.createElement("label");
        label.append(text,child);
        return label;
    }
    const quick=field("Quick",["-",1,2,4,8,16,32,64,100],"-");
    const lengthBox=labeled("Length ",duration);
    const patternBox=labeled("Patterns ",count);
    patternBox.append(quick);
    const songBox=labeled("Songs ",songs);
    let lastRows=64;
    function updateLength(){
        count.value=parts.length;
        duration.value=clockText(((parts.length-1)*64+lastRows)*15/+tempo.value);
        lengthBox.firstChild.data=mode.value==="Continue"?"+ Time ":"Length ";
        duration.title=lastRows+" rows in final pattern";
    }
    count.onchange=run(()=>{
        if(!count.checkValidity()||!count.value){updateLength();throw Error("Choose 1-100 patterns");}
        resetOrder();
    });
    quick.onchange=()=>{if(quick.value!=="-"){count.value=quick.value;quick.value="-";resetOrder();}};
    for(const el of [duration,count])el.onkeydown=e=>{if(e.key==="Enter")el.blur();};
    duration.onchange=run(()=>{
        let rows;
        try{rows=timedRows(duration.value,tempo.value);}catch(e){updateLength();throw e;}
        count.value=Math.ceil(rows/64);
        resetOrder();
        lastRows=(rows-1)%64+1;
        updateLength();
    });
    const phrases=field("Phrases",["Themes","Fresh"],"Themes");
    phrases.onchange=()=>{stop();message("Phrases / "+phrases.value+" on next Generate");};
    const section=field("Section",sections,"Auto");
    const melody=field("Source CH",[1,2,3,4],1);
    const engine=field("Continue with",["Local","YuE2"],"Local");
    const dynamics=field("Instruments",["Dynamic","Fixed"],"Dynamic");
    const sound=field("Sound",["Enhanced","Classic"],"Enhanced");
    const mix=field("Mix",["Balanced","Classic"],"Balanced");
    const harmony=field("Harmony",["Adaptive","Classic"],"Adaptive");
    const drums=field("Drum kit",["Layered","Classic"],"Layered");
    const chords=field("Chords",["Sampled","Classic"],"Sampled");
    const quality=field("Quality",["Standard","High"],"Standard");
    const polishFields={
        version:field("Version",["Original","Improved"],"Original"),
        groove:field("Groove",["Light","Straight"],"Light"),
        beat:field("Percussion",["Improve","Keep"],"Improve"),
        low:field("Bass line",["Improve","Keep"],"Improve"),
        voicing:field("Voicing",["Vary","Keep"],"Vary"),
        expression:field("Expression",["Detailed","Keep"],"Detailed"),
        energy:field("Energy",["Waves","Flat","Build"],"Waves"),
        ending:field("Ending",["Fade","Resolve","Loop"],"Fade"),
        morph:field("Morph",["Off","Blend"],"Off"),
        room:field("Room",["Off","Short"],"Off"),
        double:field("Double",["Off","On"],"Off")
    };
    let preferred=[];
    function polishVersion(v){
        polishFields.version.value=v;
        stop();
        message(v+" / Listen to compare, Use to insert");
    }
    for(const el of Object.values(polishFields))el.onchange=()=>polishVersion(el===polishFields.version?el.value:"Improved");
    const soundFields={sound,mix,harmony,drums,chords,quality,...polishFields};
    const enhanced=()=>sound.value==="Enhanced";
    const high=()=>enhanced() && quality.value==="High";
    function showSound(){
        for(const el of [mix,harmony,drums,chords,quality])el.disabled=!enhanced();
    }
    sound.onchange=run(()=>{showSound();controls();return refreshKit();});
    for(const el of [mix,harmony,drums,chords])el.onchange=stop;
    quality.onchange=()=>message(high()?"High Song / up to 3 tries per weak phrase · compare in Sounds":"Next Generate / Standard");
    const aiAppend=()=>mode.value==="Continue" && engine.value==="YuE2";
    const local=()=>!aiAppend() && ["Continue","Variation","Rebuild CH"].includes(mode.value);
    const origin=()=>mode.value==="Continue"?song.length-1:pos;
    const getPattern=i=>song.patterns[song.patternTable[i]];
    let parts=[],cursor=0;
    const position=field("Pos",[],0);
    const part=field("Part",sections.slice(1),"Verse");
    const left=button("Move <",()=>movePart(-1));
    const right=button("Move >",()=>movePart(1));
    const copy=button("Duplicate",()=>{
        parts.splice(cursor+1,0,{...parts[cursor]});
        selectPart(cursor+1);
    });
    const remove=button("Remove",()=>{
        parts.splice(cursor,1);
        selectPart(Math.min(cursor,parts.length-1));
    });
    const loop=button("Loop Pos",()=>prepare(false,true));
    const reset=button("Reset order",resetOrder);
    let expanded=false;
    const fx=button("Part FX",()=>{expanded=!expanded;showPart();});
    const clearFX=button("Reset FX",()=>{
        Object.assign(parts[cursor],{transpose:0,take:0,mute:0});
        selectPart(cursor);
    });
    const orderFile=document.createElement("input");
    orderFile.type="file";
    orderFile.accept=".json";
    orderFile.hidden=true;
    body.append(orderFile);
    const loadOrder=button("Load order",()=>{orderFile.value="";orderFile.click();});
    orderFile.onchange=run(async()=>{
        const file=orderFile.files[0];
        if(!file)return;
        if(file.size>16384)throw Error("Order file too large");
        const token=resetScore();
        const text=await file.text();
        if(token!==revision)return;
        parts=readOrder(text);
        const n=JSON.parse(text).lastRows;
        lastRows=Number.isInteger(n)&&n>0&&n<=64?n:64;
        selectPart(0);
    });
    const saveOrder=button("Save order",()=>{
        const text=JSON.stringify({format:"TriumphOrder/1",parts,lastRows},["lastRows","format","parts","index","section","repeat","take","transpose","mute"],2);
        saveFile(new Blob([text],{type:"application/json"}),"triumph-order.json");
    });
    const transpose=field("Transpose",Array.from({length:25},(_,i)=>i-12),0);
    const take=field("Take",[0,1,2,3],0);
    transpose.onchange=take.onchange=()=>{
        Object.assign(parts[cursor],{transpose:+transpose.value,take:+take.value});
        selectPart(cursor);
    };
    const mutes=[0,1,2,3].map(ch=>button("Mute CH"+(ch+1),()=>{
        parts[cursor].mute^=1<<ch;
        selectPart(cursor);
    }));
    let candidate;
    const lockPart=button("Lock Part",()=>{
        stop();
        const item=parts[cursor];
        item.locked=!item.locked;
        candidate=null;
        showPart();
    });
    const newPhrase=button("New Phrase",replacePhrase);
    const aButton=button("Listen A",()=>prepare(false,true));
    const bButton=button("Listen B",()=>prepare(false,true,false,candidate));
    const keep=button("Keep",()=>{
        stop();
        if(!candidate||parts[cursor].locked)return;
        Object.assign(parts[cursor],candidate);
        candidate=null;
        showPart();
        message("Kept POS "+cursor+" / Seed "+parts[cursor].takeSeed);
    });
    const discard=button("Cancel B",()=>{
        stop();candidate=null;showPart();message("Original kept");
    });
    async function replacePhrase(){
        if(!model)throw Error("Load model first");
        if(!seed.validity.valid)throw Error("Invalid seed");
        const item=parts[cursor];
        if(item.locked||!score?.generated)return;
        stop();
        const token=revision;
        candidate=null;
        const controller=job=new AbortController();
        controls();
        const progress=text=>{if(token===revision)message(text);};
        const index=parts[Math.max(0,cursor-1)].index;
        const next=(Number(seed.value||kitSeed||0)+Math.imul(cursor+1,0x9e3779b9)+(item.attempt||0))>>>0;
        let planner;
        try{
            const [{loadPlanner},{plan}]=await Promise.all([import("../audio/yueWebGPU.js"),import("../audio/yueTokens.js")]);
            planner=await loadPlanner(model,progress,controller.signal);
            const previous=parts[cursor-1]?.takeABC;
            const prefix=contextFor(previous||abc,Number(abc.match(/^I:Triumph hook (\d+)/m)?.[1]||0),previous?0:score.phraseMap?.[index]??index,item.section)
                .replace(/^Q:.*$/m,"Q:1/4="+tempo.value);
            const suffix=await plan(planner,[style.value,prompt.value,item.section,"new contrasting four bar melody"].join(", "),
                next,progress,controller.signal,completePhrase,prefix,creativity.value);
            if(token!==revision)return;
            item.attempt=(item.attempt||0)+1;
            const text=fromSuffix(abc,suffix);
            candidate={override:parseScore(text),takeABC:text,takeSeed:next};
            progress("B / POS "+cursor+" / Seed "+next+" / Listen A or B");
        }finally{
            planner?.close();
            if(job===controller){job=null;controls();}
        }
    }
    function showPart(){
        const item=parts[cursor];
        const editing=expanded && !local() && !count.disabled && score?.generated;
        for(const b of [newPhrase,lockPart,aButton,bButton,keep,discard]){
            b.style.display=editing?"":"none";
            b.disabled=!!job || (b===newPhrase && !!item.locked) || ([bButton,keep,discard].includes(b)&&!candidate);
        }
        lockPart.ariaPressed=String(!!item.locked);
        fx.ariaPressed=String(expanded);
        for(const el of [clearFX,transpose.parentElement,take.parentElement,...mutes])
            el.style.display=expanded&&!count.disabled?"":"none";
        transpose.value=item.transpose;
        take.value=item.take;
        mutes.forEach((b,ch)=>{
            b.ariaPressed=String(!!(item.mute & (1<<ch)));
            b.disabled=!enabled[ch];
        });
    }
    position.onchange=()=>selectPart(+position.value);
    part.onchange=()=>{
        parts[cursor].section=part.value;
        selectPart(cursor);
    };
    function movePart(offset){
        const target=cursor+offset;
        [parts[target],parts[cursor]]=[parts[cursor],parts[target]];
        selectPart(target);
    }
    function resetOrder(){
        lastRows=64;
        parts=songParts(sequence(+count.value,section.value,mode.value));
        selectPart(0);
    }
    function selectPart(index){
        stop();
        candidate=null;
        cursor=index;
        position.replaceChildren(...parts.map(({section,transpose,take,mute},i)=>
            new Option(String(i).padStart(2,"0")+" "+section+(transpose||take||mute?" *":""),i)));
        position.value=index;
        part.value=parts[index].section;
        left.disabled=index===0;
        right.disabled=index===parts.length-1;
        updateLength();
        copy.disabled=parts.length>=100;
        remove.disabled=parts.length===1;
        showPart();
        summary();
    }
    let variant=1;
    const style=field("Style",styles,styles[0]);
    const tempo=field("BPM",Array.from({length:224},(_,i)=>32+i),125);
    if(SETTINGS.vblank) tempo.disabled=true;
    function input(label,type="text"){
        const el=document.createElement("input");
        el.type=type;
        el.placeholder=label;
        el.setAttribute("aria-label",label);
        el.className="compose-input";
        el.autocomplete="off";
        body.append(el);
        return el;
    }
    const prompt=input("Describe your tune");
    prompt.maxLength=512;
    const chooser=document.createElement("input");
    chooser.type="file";
    chooser.accept=".gguf";
    chooser.hidden=true;
    body.append(chooser);
    const pickModel=button(model?"YuE2 Q8 / Change":"Load model",()=>{chooser.value="";chooser.click();});
    chooser.onchange=run(()=>{
        const file=chooser.files[0];
        if(!file) return;
        stop();
        if(file.size!==3810232064) throw Error("Choose YuE2-3B-Q8_0.gguf (3.81 GB)");
        model=file;
        pickModel.textContent="YuE2 Q8 / Change";
        controls();message("YuE2 selected / "+file.name);
    });
    const getModel=button("Get model",async ()=>{
        if(await ask("Composer", "Download", "Download YuE2-3B-Q8_0.gguf (3.81 GB) from Hugging Face? Then choose Load model. CC BY-NC 4.0 + creator terms in Help."))
            window.open("https://huggingface.co/Serveurperso/YuE2-GGUF/resolve/main/YuE2-3B-Q8_0.gguf?download=true","_blank","noopener,noreferrer");
    });
    const seed=input("Seed (blank = random)","number");
    seed.min="0";
    seed.max="4294967295";
    seed.title="Fixed seed / High Song retries weak phrases with repeatable seeds";
    let kitSeed;
    const enabled=[true,true,true,true];
    const channelButtons=["Melody","Bass","Drums","Arpeggio"].map((name,i)=>{
        const b=button("CH"+(i+1)+" "+name,()=>{stop();enabled[i]=!enabled[i];b.ariaPressed=String(enabled[i]);showPart();});
        b.ariaPressed="true";
        return b;
    });
    const current=free();
    const choices=Array.from({length:31},(_,i)=>i+1).filter(i=>Tracker.getInstrument(i)?.sample.length);
    const kitMode=field("Kit",["Auto","Classic"],"Auto");
    const kitNumber=field("Kit #",Array.from({length:15},(_,i)=>i),0);
    const pinned=roles.map(()=>null);
    let selectedKit;
    const nextKit=button("New Kit",async()=>{
        if(pick.every((el,i)=>el.selectedIndex||pinned[i]))return message("All samples fixed / unlock or select TR0");
        kitNumber.value=(+kitNumber.value+1)%15;
        kitMode.value="Auto";
        await refreshKit();
    });
    const locks=button("Locks",()=>{
        locks.ariaPressed=String(locks.ariaPressed!=="true");
        lockButtons.forEach(b=>b.style.display=locks.ariaPressed==="true"?"":"none");
    });
    locks.ariaPressed="false";
    const pick=roles.map(role=>{
        const labels=choices.map(n=>n.toString(16).padStart(2,"0")+" "+Tracker.getInstrument(n).name);
        const select=field(role,["TR0",...labels],"TR0");
        select.onchange=()=>{stop();showKit();};
        return select;
    });
    const lockButtons=roles.map((role,i)=>{
        const b=button("Lock "+role,async()=>{
            stop();
            if(pinned[i])pinned[i]=null;
            else if(pick[i].selectedIndex)pinned[i]={manual:true};
            else{
                const token=revision;
                const bank=await triumphBank();
                if(token!==revision)return;
                resolveKit(bank,getMotif());
                pinned[i]={...selectedKit[i],style:style.value};
            }
            pick[i].disabled=!!pinned[i];
            b.ariaPressed=String(!!pinned[i]);
            if(!pinned[i])await refreshKit();
            else showKit();
        });
        b.style.display="none";
        b.ariaPressed="false";
        return b;
    });
    function getMotif(){
        return local()?readMotif(getPattern(origin()),+melody.value-1):score;
    }
    function resolveKit(bank,motif,forcedSeed){
        const fixed=pinned.map(c=>c?.manual?null:c);
        if(kitMode.value==="Classic"){
            selectedKit=profiles[style.value].samples.map((name,i)=>fixed[i]||{name,bright:.4});
        }else{
            if(!motif)throw Error("Generate or Load ABC first");
            const value=seed.value===""?(kitSeed??=crypto.getRandomValues(new Uint32Array(1))[0]):Number(seed.value);
            selectedKit=selectKit(bank,motif,style.value,+tempo.value,forcedSeed??value,+kitNumber.value,fixed,enhanced(),enhanced()?preferred:[]);
        }
        showKit();
    }
    async function refreshKit(){
        stop();
        const token=revision;
        selectedKit=null;
        showKit();
        if(!score&&!local())return;
        const bank=await triumphBank();
        if(token!==revision)return;
        resolveKit(bank,getMotif());
        message("Kit "+kitNumber.value+" / "+pick.map(el=>el.selectedOptions[0].text.replace("TR0: ","")).join(" "));
    }
    function showKit(){
        kitNumber.disabled=kitMode.value==="Classic";
        pick.forEach((select,i)=>{
            const name=pinned[i]?.name||selectedKit?.[i]?.name||
                (kitMode.value==="Classic"?profiles[style.value].samples[i]:"Auto");
            select.options[0].text="TR0: "+name;
            select.title=select.selectedOptions[0].text;
        });
    }
    kitMode.onchange=kitNumber.onchange=run(refreshKit);
    function summary(){
        if(local())return message("Source POS "+origin()+" / CH"+melody.value+" · "+(mode.value==="Continue"?"append to song":"active position only"));
        const order=parts.map(({section},i)=>i===cursor?"["+section+"]":section[0]).join(" ");
        message(parts.length+" × 64 / "+order);
    }
    function setMode(){
        const returning=coverView.contains(mode)&&mainPage.dataset.mode===mode.value;
        stop();
        if(covering()){
            pickModel.disabled=getModel.disabled=false;
            message("Cover • Load Audio and both Q8_0 models");
            return;
        }
        // Cover has its own score and settings. A round trip must not
        // reset the pattern count, custom order, kit or enabled channels.
        if(returning){
            pickModel.disabled=getModel.disabled=local();
            orderTab.disabled=count.disabled;
            return summary();
        }
        const whole=mode.value==="Song",append=mode.value==="Continue";
        mainPage.dataset.mode=mode.value;
        mainPage.classList.toggle("local-mode",local());
        engine.parentElement.classList.toggle("style-line",local());
        count.disabled=!whole&&!append;
        for(const el of [patternBox,lengthBox,section.parentElement])el.style.display=count.disabled?"none":"";
        engine.parentElement.style.display=append?"":"none";
        dynamics.parentElement.style.display=whole?"":"none";
        phrases.parentElement.style.display=whole||aiAppend()?"":"none";
        songBox.hidden=!whole;
        melody.parentElement.hidden=!append&&!local();
        for(const el of [promptBox,seedBox,pickModel,getModel,load,save])el.hidden=local();
        orderTab.disabled=count.disabled;
        if(count.disabled && page===orderPage)switchPage(mainPage);
        expanded=false;
        for(const el of [position.parentElement,part.parentElement,left,right,copy,remove,loop,reset,fx,clearFX,loadOrder,saveOrder])
            el.style.display=count.disabled?"none":"";
        count.value=whole?"8":"1";
        section.value="Auto";
        resetOrder();
        melody.disabled=!local()&&!append;
        variant=1;
        for(const el of [prompt,pickModel,getModel,load]) el.disabled=local();
        generateButton.textContent=local()?"Arrange":"Generate";
        if((local()||append)&&!tempo.disabled)tempo.value=Tracker.getBPM();
        updateLength();
        channelButtons.forEach((b,i)=>{
            enabled[i]=mode.value!=="Rebuild CH"||i===1;
            b.ariaPressed=String(enabled[i]);
        });
        showPart();
        // Reuse the original instruments where the channel carries the same role.
        const original=getPattern(origin())||[];
        const ids=[0,1,2,3].map(ch=>[...new Set(original.map(row=>row?.[ch]?.instrument).filter(id=>choices.includes(id)))]);
        const drums=ids[2];
        const suggested=[ids[melody.value-1][0],ids[1][0],...Array.from({length:3},(_,i)=>drums[i]),ids[3][0]];
        selectedKit=null;
        pick.forEach((el,i)=>{if(!pinned[i])el.selectedIndex=local()?choices.indexOf(suggested[i])+1:0;});
        showKit();
        controls();
        summary();
    }
    function chooseMode(next){
        if(next==="Cover"&&bankPage?.busy){
            mode.value=mainPage.dataset.mode||"Song";
            return message("Wait for Seed Bank or stop the queue before using Cover");
        }
        mode.value=next;
        if(aiAppend()&&mainPage.dataset.mode!==next)engine.value="Local";
        try{localStorage.setItem("Triumph.composer.mode",mode.value);}catch{}
        setMode();
    }
    mode.onchange=()=>chooseMode(mode.value);
    engine.onchange=()=>{abc=score=null;setMode();};
    dynamics.onchange=stop;
    section.onchange=resetOrder;
    melody.onchange=()=>{
        if(aiAppend())abc=score=null;
        stop();
        const id=getPattern(origin())?.find(r=>choices.includes(r?.[melody.value-1]?.instrument))?.[melody.value-1]?.instrument;
        selectedKit=null;
        if(!pinned[0])pick[0].selectedIndex=choices.indexOf(id)+1;
        showKit();
        if(local())summary();
    };
    showKit();
    style.onchange=seed.onchange=run(refreshKit);
    for(const el of Object.values(musicFields))el.onchange=run(()=>{stop();progression(chordsInput.value);message("Music / Key and Creativity apply on Generate");});
    tempo.onchange=run(()=>{updateLength();return refreshKit();});
    function stop(){
        revision++;
        if(source && !source.pause && Audio.context.state==="suspended")Audio.context.resume();
        source?.stop();source=null;
        task?.cancel();task=null;
        job?.abort();
        job=null;
        controls();
    }
    function controls(){
        if(parts[cursor])showPart();
        const busy=!!job||!!bankPage?.busy;
        const many=mode.value==="Song"&&!hooks()&&Number(songs.value)>1;
        method.parentElement.hidden=mode.value!=="Song";
        songBox.hidden=mode.value!=="Song"||hooks();
        themeBox.hidden=!hooks();
        if(local()){
            const notes=getPattern(origin())?.filter(row=>row?.[+melody.value-1]?.period).length||0;
            modelStatus.textContent="POS "+String(origin()).padStart(3,"0")+" / Source CH"+melody.value+
                (notes?" / "+notes+(notes===1?" note":" notes"):" / No notes here");
            modelStatus.classList.toggle("ready",!!notes);
        }else{
            modelStatus.textContent=busy?"YuE2 working":model?"YuE2 selected":"No model";
            modelStatus.classList.toggle("ready",!busy&&!!model);
        }
        seed.disabled=busy||many;
        seed.hidden=many;
        random.hidden=!many;
        random.textContent="Random x "+songs.value;
        retry.disabled=busy||many||hooks();
        for(const sub of [mainPage,orderPage,soundPage,polishPage,modPage,aiPage,musicPage])sub.inert=busy;
        generateButton.disabled=busy;
        generateButton.textContent=local()?"Arrange":many?"Generate "+songs.value:"Generate";
        generateButton.classList.toggle("primary",!busy&&!score);
        listen.classList.toggle("primary",!busy&&!!score);
        bankButton.disabled=!!job;
        meter.hidden=!busy;
        if(!busy)meter.removeAttribute("value");
        if(busy)notice.classList.remove("expanded");
        for(const b of [listen,use,loop,check,nextKit]) b.disabled=(!score&&!local())||busy;
        listen.textContent="Listen";
        generateButton.hidden=page===modPage;
        if(page===aiPage){
            modelStatus.textContent=busy?"YuE2 working":model?"YuE2 selected":"Load model";
            generateButton.textContent="Generate";
            generateButton.hidden=aiLocal;
            if(aiSettings)aiSettings.chooseAI.textContent=model?"YuE2 / Change":"Load model";
            listen.disabled=busy;
            listen.textContent=aiLocal||aiResult||aiTake?"Listen":"Generate B";
            use.disabled=busy||!aiResult?.checked||!aiResult.edits.size;
        }
        if(page===modPage){
            listen.disabled=busy;
            listen.classList.toggle("primary",!busy);
            use.disabled=busy||!improvedMod;
        }
        const active=covering();
        coverSwitch.disabled=busy;
        coverSwitch.hidden=page!==mainPage||!coverBankView.hidden;
        coverSwitch.textContent=active?"< "+(mainPage.dataset.mode||"Song"):"Cover";
        nav.hidden=active;
        if(active===mainPage.contains(mode.parentElement)){
            const focused=document.activeElement===mode;
            coverView.hidden=!active;
            mainPage.hidden=active;
            (active?coverView:mainPage).prepend(mode.parentElement);
            if(focused)mode.focus({preventScroll:true});
            if(!active)cover.release();
            for(const tab of [musicTab,soundsTab,bankButton])tab.disabled=active;
            if(active)orderTab.disabled=true;
            body.scrollTop=0;
        }
        placeChannels();
        if(active){
            const state=cover.refresh(busy);
            generateButton.textContent=state.count>1?"Generate "+state.count:"Generate";
            bar.hidden=!coverBankView.hidden;
            listen.disabled=busy||!state.listen;
            use.disabled=busy||!state.use;
            bankButton.disabled=true;
            generateButton.classList.toggle("primary",!busy&&!state.use);
            listen.classList.toggle("primary",!busy&&state.use);
        }
        save.disabled=local()||!score||busy;
        arrangementPanel.hidden=mode.value!=="Song" || !enhanced() || !score?.generated;
        originalArrangement.ariaPressed=String(arrangementSide==="A");
        betterArrangement.ariaPressed=String(arrangementSide==="B");
    }
    function resetScore(){
        stop();
        return revision;
    }
    function accept(text,generated=false){
        const music=text.match(/^I:Triumph music (.+)$/m);
        if(!generated && music)restoreMusic(JSON.parse(decodeURIComponent(music[1])));
        const parsed=parseScore(text);
        const info=highInfo(text);
        arrangementSide=info?(info.arrangement==="A"?"A":"B"):/^I:Triumph arrangement B$/m.test(text)?"B":"A";
        lastReport="";
        mixCache=null;
        if(info && !generated){
            seed.value=info.seed;
            quality.value="High";
        }
        const end=Number(text.match(/^I:Triumph end (\d+)$/m)?.[1]);
        if(!generated && end>0 && end<=64)lastRows=end;
        const takes=[...text.matchAll(/^I:Triumph take (\d+) (\d+) (.+)$/gm)].map(([,i,s,encoded])=>{
            const takeABC=decodeURIComponent(encoded);
            return [+i,{takeABC,takeSeed:+s,override:parseScore(takeABC)}];
        });
        candidate=null;
        for(const item of parts){
            for(const k of ["override","takeABC","takeSeed","attempt","locked"])delete item[k];
        }
        for(const [i,take] of takes)if(parts[i])Object.assign(parts[i],take);
        abc=text.replace(/^I:Triumph (?:take|end) .+$/gm,"");score=parsed;
        selectedKit=null;
        showKit();
        if(!generated && !tempo.disabled && /^Q:/m.test(text) && parsed.bpm>=32 && parsed.bpm<=255) tempo.value=parsed.bpm;
        updateLength();
        if(kitMode.value==="Auto" && pick.some(el=>!el.selectedIndex)){
            const token=revision;
            triumphBank().then(bank=>{
                if(token===revision)resolveKit(bank,parsed);
            }).catch(error=>{if(token===revision)message(error.message);});
        }
        controls();
        message("Ready / "+(parts.length*64)+" rows · "+(parsed.adapted?parsed.adapted+" fitted to 16 rows/bar":parsed.lead.size+" melody events"));
    }
    function completePhrase(chunk){
        return /^V:\s*Ins\s*$/m.test(chunk)&&chunk.split(/^V:\s*Ins\s*$/m)[1].split("|").length>=5;
    }
    async function composeOne(planner,plan,startSeed,attempts,riff,controller,progress,theme=false,chosen=null){
        const labels=progression(chordsInput.value);
        const keyName=musicKey();
        if(high() && mode.value==="Song"){
            const ending=polishFields.version.value==="Improved"?polishFields.ending.value:"Fade";
            return highSong({parts,theme,chosen,seed:chosen?.seed??startSeed,mode:phrases.value,
                evolve:returns.value==="Evolving",labels,style:style.value,ending,tempo:tempo.value,signal:controller.signal,
                generate:({prefix,section,pos,attempt,total,seed:value,cue,chords})=>{
                    const tags=[style.value,prompt.value,keyName,"instrumental, 4/4",tempo.value+" BPM",
                        "early 1990s Amiga tracker, melodic lead, moving bass, sampled drums",section,cue].filter(Boolean).join(", ");
                    const header=keyName?"X:1\nT:\nM:4/4\nL:1/16\nQ:1/4="+tempo.value+"\nK:"+keyName+"\nV: Vocal\n"+
                        (chords.length?chords.map(c=>'"'+c+'"z16|').join("")+"\nV: Ins\n":'"'+keyName+'"z16|'):"";
                    const report=msg=>progress("YuE2 / "+section+" "+(theme?1:pos+1)+"/"+total+" · Try "+attempt+"/3 · "+msg);
                    report("composing");
                    return plan(planner,tags,value,report,controller.signal,completePhrase,prefix,creativity.value,header);
                }});
        }
        const startBar=theme?parts.indexOf(hookPosition(parts))*4:0;
        const cue=labels.length?Array.from({length:4},(_,i)=>'"'+labels[(i+startBar)%labels.length]+'"z16|').join("")+"\nV: Ins\n":'"'+keyName+'"z16|';
        const header=keyName?"X:1\nT:\nM:4/4\nL:1/16\nQ:1/4="+tempo.value+"\nK:"+keyName+"\nV: Vocal\n"+cue:"";
        const infer=plan;
        plan=(model,tags,value,report,signal,complete,prefix="")=>
            infer(model,tags,value,report,signal,complete,prefix,creativity.value,header);
        const tags=[style.value,prompt.value,keyName,labels.length?"chords "+labels.slice(0,16).join(" "):"",theme?"memorable four bar chorus hook":"","instrumental, 4/4",tempo.value+" BPM",
            "early 1990s Amiga tracker, four monophonic channels, clear lead over moving bass, broken chords, sampled drums",
            "short melodic hook, stepwise answer, syncopation, breathing space, strong cadence",
            parts.length>1?"four bar verse, contrasting chorus, returning hook, chord changes":"four bar call and response"]
            .filter(Boolean).join(", ");
        const long=!theme && (!!chosen || (mode.value==="Song" && parts.length>(high()?1:2))||(!!riff && parts.length>1));
        const target=theme?1:long?phrasePlan(parts,phrases.value,high()).sections.length:parts.length;
        const result=chosen?{abc:chosen.abc,seed:chosen.seed,attempts:1,notice:"Hook"}:await chooseScore((next,attempt)=>{
            const report=msg=>progress(msg+" · Try "+attempt+"/"+attempts);
            if(riff){
                const prefix=contextFor(riff,0,0,parts[0].section);
                return plan(planner,tags+", continue the melody",next,report,controller.signal,completePhrase,prefix)
                    .then(s=>{
                        try{return fromSuffix(riff,s).replace("I:Triumph YuE2\n","");}
                        catch{
                            return riff.split("V: Vocal")[0]+"V: Vocal\n"+s;
                        }
                    });
            }
            return plan(planner,tags,next,report,controller.signal,text=>{
                if(!/^V:\s*Ins\s*$/m.test(text) || !text.trimEnd().endsWith("|")) return false;
                try{return parseScore(text).parts.length>=Math.min(3,target);}catch{return false;}
            });
        },startSeed,controller.signal,target,attempts);
        controller.signal.throwIfAborted();
        const q="Q:1/4="+tempo.value;
        let text=/^Q:/m.test(result.abc)?result.abc.replace(/^Q:.*$/m,q):q+"\n"+result.abc;
        if(long){
            const extended=await extendSong(text,parts,phrases.value,result.seed,(prefix,name,next,i,total,direction)=>{
                const report=msg=>progress("YuE2 / "+name+" "+i+"/"+total+" "+msg.replace("YuE2 / ",""));
                report("continuing");
                return plan(planner,tags+", "+name+", new melodic phrase"+(direction?", "+direction:""),next,report,controller.signal,
                    completePhrase,prefix);
            },controller.signal,high(),!!chosen);
            controller.signal.throwIfAborted();
            text=extended.abc;
            result.notice=[result.notice,extended.notice].filter(Boolean).join(" ");
        }
        return {...result,text,long};
    }
    async function generate(retry,chosen=null){
        if(mode.value==="Continue")layout(song,pos,"Continue",parts,parts.map(p=>p.section));
        if(!local() && parts.some(p=>p.locked))throw Error("Unlock parts before full generation / use New Phrase");
        const token=resetScore();
        if(local()){
            if(retry)variant++;
            return prepare(false);
        }
        if(!model){switchPage(mainPage);pickModel.focus();throw Error("Select Load model / YuE2-3B-Q8_0.gguf");}
        if(!navigator.gpu) throw Error("WebGPU unavailable / use HTTPS or localhost");
        progression(chordsInput.value);
        if(!retry&&!seed.validity.valid)throw Error("Seed must be an integer from 0 to 4294967295");
        const random=retry||seed.value==="";
        const startSeed=random?crypto.getRandomValues(new Uint32Array(1))[0]:Number(seed.value);
        const attempts=random?3:1;
        const riff=aiAppend()?riffABC(readMotif(getPattern(origin()),+melody.value-1),tempo.value):null;
        const controller=job=new AbortController();
        controls();
        const started=Date.now();
        const progress=text=>{
            if(revision!==token)return;
            const elapsed=(Date.now()-started)/1000;
            const phase=text.match(/YuE2 \/ \w+ (\d+)\/(\d+)/);
            let eta="";
            if(phase){
                meter.max=+phase[2];meter.value=+phase[1]-1;
                if(meter.value>1)eta=" / ETA "+clockText(elapsed*(meter.max-meter.value)/meter.value);
            }
            message(clockText(elapsed)+" / "+text+eta);
        };
        let planner;
        try{
            progress("Opening YuE2 / WebGPU ...");
            const [{loadPlanner},{plan}]=await Promise.all([import("../audio/yueWebGPU.js"),import("../audio/yueTokens.js")]);
            planner=await loadPlanner(model,progress,controller.signal);
            const result=await composeOne(planner,plan,startSeed,attempts,riff,controller,progress,false,chosen);
            if(token!==revision)return;
            const {text,long}=result;
            if(random)seed.value=result.seed;
            accept(/^X:.*$/m.test(text)?text.replace(/^X:.*$/m,"$&\nI:Triumph YuE2"):"I:Triumph YuE2\n"+text,true);
            if(long)result.stats=variety(score);
            const ready="Ready / "+parts.length*64+" rows · "+result.stats.unique+"/"+result.stats.total+
                " distinct bars · Attempts "+result.attempts+" "+result.notice+" "+result.stats.reason;
            planner.close();planner=null;
            try{
                const info=await prepare(false,false,false,null,false,{score,parts,seed:result.seed,controller,progress});
                if(token===revision)message(ready+" / "+info.audio.text);
            }catch(err){if(token===revision)message(ready+" / Audio check unavailable: "+err.message);}
        }catch(error){
            if(token===revision) throw error;
        }finally{
            planner?.close();
            if(job===controller){job=null;controls();}
        }
    }
    const currentOrder=()=>parts;
    async function analyze(buffer,timing,patterns,instruments,motif,controller,progress){
        const blocks=[];
        let position=0;
        try{
            do{
                controller.signal.throwIfAborted();
                progress("Audio check / POS "+position);
                const render=renderFrame({buffer,...timing,analysis:{position},stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
                controller.signal.addEventListener("abort",render.cancel,{once:true});
                let result;
                try{result=await render.result;}
                finally{controller.signal.removeEventListener("abort",render.cancel);}
                blocks.push(...result.blocks);
                position=result.next;
            }while(position!=null);
            return audioCheck(blocks,patterns,instruments,motif);
        }catch(err){return {text:controller.signal.aborted?"Analysis stopped":"Audio unavailable / "+err.message};}
    }
    async function prepare(commit,loopPart=false,inspect=false,previewTake=null,fromPos=false,capture=false){
        if(!commit&&!inspect&&!capture) Audio.checkState();
        if(!capture)stop();
        const base=getPattern(origin());
        const parts=capture?.parts||currentOrder();
        const endRow=capture?.theme?64:lastRows;
        const motif=capture?capture.score:getMotif();
        if(!motif) throw Error("Generate or Load ABC first");
        const order=parts.map(p=>p.section);
        if(mode.value==="Continue" && song.length+order.length>128)throw Error("Song exceeds 128 positions");
        const token=revision;
        const active=[0,1,2,2,2,3].map(ch=>enabled[ch] && parts.some(p=>!(p.mute & (1<<ch))));
        if(!active.some(Boolean)) throw Error("Select a channel");
        const need=active.filter((v,i)=>v&&!pick[i].selectedIndex).length;
        if(need>current.length) throw Error("Need "+need+" free slots / choose existing samples");
        const items=[],bank=need?await triumphBank():null;
        if(token!==revision) return;
        if(need)resolveKit(bank,motif,capture?.seed);
        const balanced=enhanced() && mix.value==="Balanced";
        function level(data,settings,i,styleName){
            const v=kitVolume(data,settings.volume,i,styleName);
            return balanced?balance(data,settings.loop,v,i):v;
        }
        const slots=pick.map((select,i)=>{
            if(!active[i]) return 0;
            if(select.selectedIndex) return choices[select.selectedIndex-1];
            const selected=selectedKit[i];
            const {name,data,...settings}=selected.item?selected.item.capture(selected.src):selectSound(bank,selected.name);
            settings.volume=level(data,settings,i,selected.style||style.value);
            items.push(instrument(name,data,settings));
            return current[items.length-1];
        });
        const adaptive=enhanced() && harmony.value==="Adaptive";
        const settings=Object.fromEntries(Object.entries(polishFields).map(([k,v])=>[k,v.value]));
        const improved=enhanced() && motif.generated && settings.version==="Improved";
        const ending=!capture?.theme && improved && mode.value==="Song" && !parts.at(-1).locked?settings.ending:"Fade";
        settings.ending=ending;
        const side=capture?.side??(capture?(motif.directed?"B":"A"):arrangementSide);
        const directed=enhanced() && motif.generated && mode.value==="Song" && side==="B";
        const log=[];
        const music=motif.generated?{labels:progression(chordsInput.value),directed,log,
            fixed:returns.value==="Fixed",evolve:!motif.directed && enhanced() && returns.value==="Evolving"}:null;
        if(capture?.theme && music?.labels.length){
            const offset=4*capture.hookPos%music.labels.length;
            music.labels=music.labels.slice(offset).concat(music.labels.slice(0,offset));
        }
        const batch=arrangement(motif,slots,enabled,style.value,parts,local()?variant:0,loopPart,adaptive,ending,music);
        if(!local()&&(!capture || capture.compare))parts.forEach((item,i)=>{
            const replacement=(previewTake && cursor===i?previewTake:item).override;
            if(!replacement)return;
            // Render separately to avoid changing bass, ties or kit at adjacent positions.
            const isolated={...replacement,phraseMap:Array(100).fill(0)};
            batch[i]=arrangement(isolated,slots,enabled,style.value,parts,0,true,adaptive,ending,music)[i];
        });
        const finale=parts.findLastIndex(p=>p.section==="Chorus");
        if(mode.value==="Song" && dynamics.value==="Dynamic" && motif.generated && finale>0 &&
            active[0] && !(parts[finale].mute&1) && !pinned[0] && !pick[0].selectedIndex && items.length<current.length){
            const alt=alternateLead(bank,selectedKit,enhanced()?(capture?.seed??Number(seed.value||kitSeed||0)):undefined,style.value);
            if(alt){
                const {name,data,...settings}=alt.item.capture(alt.src);
                settings.volume=level(data,settings,0,style.value);
                const id=current[items.length];
                items.push(instrument(name,data,settings));
                parts.forEach((part,i)=>{
                    if(part.index===parts[finale].index)
                        for(const row of batch[i])if(row[0]?.instrument)row[0].instrument=id;
                });
            }
        }
        if(music && enabled[1])bassLine(batch,parts,enhanced()?bassMode.value:"Bounce",style.value,
            (items[current.indexOf(slots[1])]||Tracker.getInstrument(slots[1]))?.sample,
            directed && !pinned[1] && !pick[1].selectedIndex);
        let noSpace=false;
        if(enhanced() && motif.generated){
            const sample=i=>{
                if(!slots[i] || pinned[i] || pick[i].selectedIndex)return;
                return items[current.indexOf(slots[i])]?.sample;
            };
            const options={
                style:style.value,bpm:+tempo.value,mix:balanced,harmony:adaptive,directed,
                drums:drums.value==="Layered",chords:chords.value==="Sampled",sample,
                add(name,{data,volume},role){
                    if(!data?.length)return;
                    if(items.length>=current.length){noSpace=true;return;}
                    const id=current[items.length];
                    const parent=items[current.indexOf(slots[role])];
                    items.push(instrument(name,data,{volume,finetune:parent.getFineTune(),
                        loop:{enabled:false,start:0,length:2}}));
                    return id;
                }
            };
            enhance(batch,parts,slots,options);
            if(improved){
                const lead=sample(0);
                if(lead && (settings.morph==="Blend" || settings.room==="Short" || settings.double==="On")){
                    lead.data=texture(lead,sample(5),settings);
                    lead.volume=balance(lead.data,lead.loop,lead.volume,0);
                }
                polish(batch,parts,slots,{...options,settings,labels:music.labels,score:motif,enabled,lastRows:endRow,
                    add:(name,sound,role)=>sound && options.add(name,sound,role)});
            }
            if(directed && enabled[2] && drums.value==="Layered" && style.value!=="Ambient"){
                const softened=drumTails(batch,parts,slots,sample,+tempo.value);
                if(softened)log.push(softened+" drum tails softened");
            }
        }
        const patterns=batch.map((raw,i)=>{
            const original=mode.value==="Song"?getPattern(parts[i].index%song.length):base;
            return raw.map((row,y)=>row.map((cell,c)=>{
                const n=Note();
                if(!enabled[c])n.populate(original[y][c].duplicate());
                else if(cell){n.setPeriod(cell.period);Object.assign(n,cell);}
                return n;
            }));
        });
        // A single-channel edit must retain existing tempo commands.
        if(mode.value==="Rebuild CH" || mode.value==="Variation"){
            for(const [r,row] of base.entries())for(const [ch,n] of row.entries()){
                if(!enabled[ch] || n.effect!==15)continue;
                const cells=patterns[0][r];
                const free=cells.findIndex((cell,i)=>enabled[i] && !cell.effect && !cell.param && row[i].effect!==15);
                const target=(cells[ch].effect||cells[ch].param)&&free>=0?free:ch;
                Object.assign(cells[target],{effect:15,param:n.param});
            }
        }
        // A sustained sample can cross the boundary into the appended part.
        const available=enabled.map((on,ch)=>{
            const first=parts[0];
            const intro=first.section==="Intro" && (ch===2 || (ch===0&&enabled[3]) || (ch===1&&!first.repeat));
            if(on && mode.value==="Continue" && ((first.mute & (1<<ch))||intro)){
                Object.assign(patterns[0][0][ch],{effect:12,param:0});
                return false;
            }
            const cell=patterns[0][0][ch];
            return on && !cell.effect && !cell.param;
        });
        const timing=available.findIndex(Boolean);
        const speedChannel=available.findIndex((v,i)=>v && i!==timing);
        if(mode.value!=="Rebuild CH" && mode.value!=="Variation"){
            if(!SETTINGS.vblank && timing>=0) Object.assign(patterns[0][0][timing],{effect:15,param:Number(tempo.value)});
            if(speedChannel>=0) Object.assign(patterns[0][0][speedChannel],{effect:15,param:6});
        }
        const instruments=Tracker.getInstruments().slice();
        items.forEach((item,i)=>instruments[current[i]]=item);
        if(motif.generated && enabled[0])batch.forEach((rows,i)=>{
            const lead=rows.find(row=>row[0]?.instrument)?.[0].instrument;
            if(!lead)return;
            expression(rows,parts[i].section,instruments[lead].sample.volume,
                enabled[3] && !(parts[i].mute&8));
            rows.forEach((row,r)=>{
                for(const c of [0,3]){
                    const cell=patterns[i][r][c];
                    if(!row[c] || !enabled[c] || cell.effect===15)continue;
                    if(row[c].period)cell.setPeriod(row[c].period);
                    Object.assign(cell,row[c]);
                }
            });
        });
        finishAt(patterns.at(-1),endRow,enabled,ending==="Fade");
        if(ending==="Loop"){
            const end=patterns.at(-1)[endRow-1];
            const target=end.find((n,c)=>enabled[c] && n.effect===13)||
                end.find((n,c)=>enabled[c] && !n.effect && !n.param)||
                end.find((n,c)=>enabled[c] && n.effect!==15);
            if(target)Object.assign(target,{effect:11,param:0});
        }
        const initial=Tracker.getInitialTempo();
        let timingStart=mode.value==="Song"?{bpm:125,speed:6}:
            planSong(song,initial.bpm,initial.speed,undefined,true,mode.value==="Continue"?song.length:pos);
        const timeline={length:patterns.length,patterns,patternTable:patterns.map((_,i)=>i)};
        const seconds=planSong(timeline,timingStart.bpm,timingStart.speed,undefined,true).time;
        const encode=rendered=>{
            let buffer;
            const preview={instruments,song:{...song,length:rendered.length,patternTable:rendered.map((_,i)=>i),patterns:rendered}};
            ProTracker().write(file=>{buffer=file.buffer;},{internal:true,preview});
            return buffer;
        };
        let measured;
        if(directed && balanced){
            const raw=encode(patterns);
            const allowed=pick.map((el,i)=>!el.selectedIndex&&!pinned[i]&&enabled[[0,1,2,2,2,3][i]]);
            const key=JSON.stringify([allowed,parts.map(p=>[p.locked,!!p.override]),SETTINGS.stereoSeparation,SETTINGS.pt23Loops,SETTINGS.amigaFilter]);
            const bytes=new Uint8Array(raw);
            const apply=moves=>{
                for(const {pos,r,ch,volume} of moves)Object.assign(patterns[pos][r][ch],{effect:12,param:volume});
            };
            const same=mixCache?.key===key && bytes.length===mixCache.bytes.length && bytes.every((x,i)=>x===mixCache.bytes[i]);
            if(!same){
                const controller=capture?.controller||new AbortController();
                if(!capture){job=controller;controls();}
                try{
                    const progress=capture?.progress||message;
                    const before=await analyze(raw,timingStart,patterns,instruments,motif,controller,progress);
                    if(token!==revision || controller.signal.aborted)return;
                    const kicks=new Set([slots[2],...current.filter(n=>instruments[n]?.name==="TT Kick+Hat")]);
                    const moves=mixMoves(before,patterns,parts,slots,instruments,allowed,kicks);
                    let keep=false,after;
                    if(moves.length){
                        const undo=moves.map(({pos,r,ch})=>{
                            const cell=patterns[pos][r][ch],{effect,param}=cell;
                            return ()=>Object.assign(cell,{effect,param});
                        });
                        apply(moves);
                        after=await analyze(encode(patterns),timingStart,patterns,instruments,motif,controller,progress);
                        if(token!==revision || controller.signal.aborted)return;
                        keep=preferMix(before,after);
                        if(!keep)undo.forEach(restore=>restore());
                    }
                    measured=keep?after:before;
                    mixCache={key,bytes,audio:measured,moves:keep?moves:[],tested:moves.length};
                }finally{
                    if(job===controller){job=null;controls();}
                }
            }else{
                apply(mixCache.moves);
                measured=mixCache.audio;
            }
            log.unshift(mixCache.moves.length?"Mix: "+mixCache.moves.length+" levels adjusted":
                mixCache.tested?"Mix: original measured better":"Mix: unchanged");
        }
        const version=directed?"B Improved":"A Original";
        if(!capture || (capture.compare?side===arrangementSide:capture.score===score))lastReport=[version,...log,measured?.text].filter(Boolean).join(" / ");
        const report=inspect||commit||capture?(motif.directed?version+" / ":"")+review(patterns,motif,instruments,enabled,capture?capture.parts:parts)+kitWarnings(slots,instruments)+" / "+soundReport(patterns,instruments)+(noSpace?" / No spare slots":"")+" / "+clockText(seconds):"";
        if(inspect)message(report+" / Analyzing");
        if(commit){
            if(Tracker.getSong()!==song || old!==song.patternTable[pos] || free().join()!==current.join()) throw Error("Song changed / reopen Composer");
            const next=layout(song,pos,mode.value,patterns,order);
            const before={patterns:song.patterns,patternTable:song.patternTable,patternNames:song.patternNames,
                length:song.length,start:pos,row:Tracker.getCurrentPatternPos()};
            const action=mode.value==="Song"?"Replace the entire song order and patterns":
                mode.value==="Continue"?"Append at position "+next.start:"Replace position "+pos;
            if(!await ask("Composer", "Use", report+"\n"+action+" with "+order.length+" pattern(s) and "+items.length+" new sample(s)?")) return;
            if(Tracker.getSong()!==song||old!==song.patternTable[pos]||free().join()!==current.join())throw Error("Song changed / reopen Composer");
            install(items,on=>{
                const {start,row=0,...state}=on?next:before;
                Object.assign(song,state);
                Tracker.setCurrentSongPosition(start);
                Tracker.updatePatternTable(start,song.patternTable[start]);
                Tracker.setCurrentPatternPos(row);
                EventBus.trigger(EVENT.songPropertyChange,song);
                changed();
            },false,"Composer "+mode.value,[before,next]);
            exit();
            return;
        }
        const rendered=loopPart?[patterns[cursor]]:patterns;
        const buffer=encode(rendered);
        if(capture||inspect){
            if(capture?.compare){
                if(cursor)timingStart=planSong(timeline,timingStart.bpm,timingStart.speed,undefined,true,cursor);
                return {buffer,timingStart};
            }
            const controller=capture?.controller||new AbortController();
            if(inspect)job=controller;
            const audio=measured||await analyze(buffer,timingStart,patterns,instruments,motif,controller,capture?.progress||(()=>{}));
            if(inspect){
                if(job===controller)job=null;
                if(token===revision)message(report+" / "+audio.text);
                return;
            }
            controller.signal.throwIfAborted();
            const {masking,collision,...summary}=audio;
            return {buffer,seconds,report,timingStart,audio:summary};
        }
        if(!loopPart && (seconds>300||fromPos)){
            source=livePreview(buffer,timingStart,fromPos?cursor:0,message,()=>{source=null;message("Preview finished");});
            return;
        }
        message("Rendering "+rendered.length+" pattern(s) ...");
        const transitions=[];
        if(loopPart && cursor)timingStart=planSong({length:patterns.length,patterns,patternTable:patterns.map((_,i)=>i)},
            timingStart.bpm,timingStart.speed,undefined,true,cursor);
        task=renderFrame({buffer,rawPreview:true,stereo:SETTINGS.stereoSeparation,onTimeline:steps=>{
            for(const step of steps)if(transitions.at(-1)?.position!==step.position)transitions.push(step);
        },
            ...timingStart,pt23Loops:SETTINGS.pt23Loops});
        const result=await task.result;
        if(token!==revision) return;
        task=null;
        const ctx=Audio.context;
        const audio=await previewAudio(ctx,result);
        if(token!==revision) return;
        const node=source=ctx.createBufferSource();
        node.buffer=audio;
        node.loop=loopPart || ending==="Loop";
        node.connect(ctx.destination);
        node.onended=()=>{if(node===source){source=null;message("Preview finished");}};
        const start=ctx.currentTime;
        node.start();
        if(!loopPart && node.loop){message("Playing / Loop to start");return;}
        if(loopPart){
            message("Loop / "+position.selectedOptions[0].text+" · 64 rows");
            return;
        }
        function update(){
            if(node!==source)return;
            const elapsed=ctx.currentTime-start;
            while(transitions.length>1 && transitions[1].time<=elapsed)transitions.shift();
            const i=transitions[0]?.position||0;
            message("Playing / "+order.length*64+" rows · "+(i+1)+"/"+order.length+" "+order[i]);
            if(transitions.length>1)setTimeout(update,150);
        }
        update();
    }
    const generateButton=button("Generate",()=>{
        if(covering())return cover.generate();
        if(page===aiPage)return aiLocal?hearAI(true):runAI(false);
        if(mode.value==="Song"){
            if(hooks())return themes.checkValidity()?enterBank(true):themes.reportValidity();
            if(!songs.checkValidity())return songs.reportValidity();
            if(+songs.value>1)return enterBank(true);
        }
        return generate(false);
    });
    const retry=button("Retry",()=>generate(true));
    const listen=button("Listen",()=>covering()?cover.listen():page===aiPage?hearAI(true):page===modPage ? playMod(false) : prepare(false));
    const fromPos=button("From Pos",()=>prepare(false,false,false,null,true));
    const pause=button("Pause",async()=>{
        if(source?.pause)return source.pause();
        if(!source)return;
        if(Audio.context.state==="running"){await Audio.context.suspend();message("Paused");}
        else await Audio.context.resume();
    });
    const stopButton=button("Stop",()=>{
        if(bankPage?.busy){switchPage(bankView);bankPage.cancel();return;}
        stop();message("Stopped");
    });
    const file=document.createElement("input");
    file.type="file";file.accept=".abc";file.hidden=true;
    file.onchange=run(async()=>{
        const item=file.files[0];
        if(!item) return;
        if(parts.some(p=>p.locked))throw Error("Unlock parts before loading ABC");
        const token=resetScore();
        if(item.size>262144) throw Error("ABC too large");
        const text=await item.text();
        if(token===revision) accept(text);
    });
    body.append(file);
    const load=button("Load ABC",()=>{file.value="";file.click();});
    const save=button("Save ABC",()=>{
        if(!abc) throw Error("No score");
        const takes=parts.map((p,i)=>p.takeABC?"\nI:Triumph take "+i+" "+p.takeSeed+" "+encodeURIComponent(p.takeABC):"").join("");
        const info=highInfo(abc);
        let text=info?abc.replace(/^I:Triumph high .+$/m,()=>"I:Triumph high "+JSON.stringify({...info,arrangement:arrangementSide})):abc;
        if(!info && score.generated)text=text.replace(/^I:Triumph arrangement .+$/gm,"")+"\nI:Triumph arrangement "+arrangementSide;
        saveFile(new Blob([text.replace(/^I:Triumph music .+$/gm,"")+(score.generated?"\nI:Triumph music "+encodeURIComponent(JSON.stringify(musicSettings())):"")+takes+(lastRows===64?"":"\nI:Triumph end "+lastRows)],{type:"text/plain"}),"score.abc");
    });
    const check=button("Check",()=>prepare(false,false,true));
    const use=button("Use",()=>covering()?cover.use():page===aiPage?useAI():page===modPage ? playMod(true) : prepare(true));
    let bankPage;
    function enterBank(auto=false){
        if(!auto&&page===bankView)return;
        if(auto && !model){switchPage(mainPage);pickModel.focus();throw Error("Load model first / YuE2");}
        if(auto && !navigator.gpu)throw Error("WebGPU unavailable / use HTTPS or localhost");
        if(auto && parts.some(p=>p.locked))throw Error("Unlock parts in Order first");
        if(bankPage?.busy){switchPage(bankView);return;}
        if(auto){
            progression(chordsInput.value);
            if(hooks()&&!seed.validity.valid)throw Error("Invalid seed");
        }
        stop();
        bankPage?.dispose();
        switchPage(bankView);
        const previousKit=selectedKit;
        let kept=false;
        const order=parts.map(({section,index,repeat,transpose,take,mute})=>({section,index,repeat,transpose,take,mute}));
        const theme=auto && hooks();
        const settings={music:musicSettings(),theme,firstSeed:theme && seed.value!==""?Number(seed.value):null,preferred:preferred.slice(),soundOptions:Object.fromEntries(Object.entries(soundFields).map(([k,v])=>[k,v.value])),parts:order,lastRows,style:style.value,tempo:tempo.value,prompt:prompt.value,
            phrases:phrases.value,dynamics:dynamics.value,kit:kitMode.value,number:kitNumber.value,
            manual:pick.map(el=>el.selectedIndex?choices[el.selectedIndex-1]:0),
            enabled:enabled.slice(),pinned:pinned.map(v=>v?{name:v.name,manual:v.manual,style:v.style,bright:v.bright}:null)};
        bankPage=openBank({body:bankView,button:(name,fn)=>button(name,fn,bankView),message,settings,model,
            auto:auto?Number(theme?themes.value:songs.value):0,
            onBusy:()=>{
                controls();
                if(page!==bankView&&!bankPage?.busy)message("Queue finished / open Seed Bank");
            },onProgress:(done,total)=>{meter.max=total;meter.value=done;},
            covers(){
                if(bankPage?.busy)return message("Stop the Song queue before opening Cover");
                bankPage?.dispose();bankPage=null;
                switchPage(mainPage);chooseMode("Cover");
                return cover.openBank();
            },
            back:()=>switchPage(mainPage),
            validate(){
                if(mode.value!=="Song")throw Error("Choose Song in Composer first");
                if(!model)throw Error("Load model in Composer first");
                if(parts.some(p=>p.locked))throw Error("Unlock parts first");
                layout(song,pos,"Song",parts,parts.map(p=>p.section));
            },
            async make(planner,plan,value,controller,progress){
                const result=await composeOne(planner,plan,value,1,null,controller,progress,theme);
                controller.signal.throwIfAborted();
                let text=result.text.replace(/^I:Triumph YuE2\s*$/gm,"");
                if(theme && !high()){
                    const first=groups(text)[0];
                    if(!first)throw Error("No complete theme");
                    text=text.match(/^[XMLQTK]:.*$/gm).join("\n")+"\n"+first;
                }
                const abc="I:Triumph YuE2\n"+text;
                const previewOrder=theme?songParts(["Chorus"]):order;
                const info=await prepare(false,false,false,null,false,{score:parseScore(abc),seed:value,parts:previewOrder,theme,hookPos:order.indexOf(hookPosition(order)),controller,progress});
                controller.signal.throwIfAborted();
                return {...info,theme,abc,settings,rank:high()?result.rank:undefined,notice:result.notice,kitNames:selectedKit?.map(c=>c.name)};
            },
            close(){
                bankPage=null;
                switchPage(mainPage);
                if(!kept)selectedKit=previousKit;
                showKit();
            },
            build:entry=>generate(false,entry),
            async keep(entry){
                const s=entry.settings;
                if(s.manual.some(n=>n&&!choices.includes(n)))throw Error("Missing original samples / Save MOD instead");
                kept=true;
                pinned.fill(null);
                mode.value="Song";songs.value=1;method.value=entry.theme?"Hook First":"Full Songs";setMode();
                restoreMusic(s.music);
                parts=structuredClone(s.parts);lastRows=s.lastRows;
                style.value=s.style;tempo.value=SETTINGS.vblank?125:s.tempo;prompt.value=s.prompt;
                phrases.value=s.phrases;dynamics.value=s.dynamics;
                for(const [key,field] of Object.entries(soundFields))
                    field.value=s.soundOptions?.[key]??(key==="sound"?"Classic":field.options[0].value);
                preferred=s.preferred||[];
                showSound();
                seed.value=entry.seed;kitMode.value=s.kit;kitNumber.value=s.number;
                channelButtons.forEach((b,i)=>b.ariaPressed=String(enabled[i]=s.enabled[i]));
                pick.forEach((el,i)=>{
                    el.selectedIndex=choices.indexOf(s.manual[i])+1;
                    pinned[i]=s.pinned[i];
                    lockButtons[i].ariaPressed=String(el.disabled=!!pinned[i]);
                });
                selectPart(0);
                updateLength();
                if(!entry.theme)accept(entry.abc,true);
                message("Seed "+entry.seed+" / Listen or Use"+(s.manual.some(Boolean)||s.enabled.includes(false)?" / check local samples and channels":""));
            }
        });
    }
    const makeBox=className=>{
        const el=document.createElement("div");
        el.className=className;
        return el;
    };
    const musicPage=makeBox("composer-page"),mainPage=makeBox("composer-page"),orderPage=makeBox("composer-page"),
        soundPage=makeBox("composer-page"),polishPage=makeBox("composer-page"),modPage=makeBox("composer-page"),bankView=makeBox("composer-page bank-view");
    const aiPage=makeBox("composer-page");
    let aiResult,aiSettings,aiOriginal,aiTake,aiLocal=false;
    const performanceFields={},performancePresets=new Map();
    let beforePolish,comparisonKey;
    function performanceOptions(){
        return Object.fromEntries(Object.entries(performanceFields).map(([k,el])=>[k,el.value]));
    }
    function preparePolish(take){
        const {selected}=aiSettings;
        const {edits,warnings,used}=perform(song,selected,take,Tracker.getInstruments(),performanceOptions());
        const state=patchedMod(song,edits,n=>{const copy=Note();copy.populate(n.duplicate());return copy;});
        const count=[...edits.values()].reduce((sum,list)=>sum+list.length,0);
        let pitch=0,rhythm=0,added=0,levels=0;
        for(const [p,list] of edits)for(const edit of list){
            const cell=song.patterns[song.patternTable[p]][edit.r][edit.c];
            if(!cell.period&&edit.period)added++;
            else if(edit.period!==cell.period)pitch++;
            if(edit.effect===14)rhythm++;
            if(edit.effect===12)levels++;
        }
        const reportText=count+" edits · "+added+" new notes / "+pitch+" pitch / "+rhythm+" timing / "+levels+" volume · "+
            (take?(used.length?"YuE2 "+used.join("+"):"MOD controls only")+" / seed "+take.seed:"Local MOD")+
            (warnings.length?" · "+warnings.slice(0,2).join(" · "):"");
        return {state,buffer:modBytes(state),reportText,local:aiLocal,edits};
    }
    function polishSelection(event){
        aiSettings.availability();
        const previous=aiResult;
        const replay=event&&source&&page===aiPage;
        const comparing=source?.loop;
        stop();
        aiResult=null;
        if(aiLocal||aiTake||previous){
            try{aiResult=preparePolish(aiLocal?null:aiTake);}
            finally{controls();}
        }else controls();
        if(event&&aiResult&&previous){
            const name=event.target.getAttribute("aria-label");
            const cells=edits=>new Map([...edits].flatMap(([p,list])=>list.map(x=>[p*256+x.r*4+x.c,
                [x.period,x.instrument||0,x.effect||0,x.param||0].join("/")])));
            const a=cells(previous.edits),b=cells(aiResult.edits);
            const diff=[...new Set([...a.keys(),...b.keys()])].filter(k=>a.get(k)!==b.get(k));
            const count=diff.length;
            aiSettings.before.disabled=!count;
            comparisonKey=Math.min(...diff);
            beforePolish=count?previous:null;
            if(!count){
                aiResult=previous;
                controls();
                const reason=name==="Voicing"&&performanceFields.arp.value==="Off"?"enable Allow Arp Inversion for 0xy":
                    name==="Expression"&&performanceFields.melody.value==="Keep"?"Melody is set to Keep":"check roles, occupied effects and range";
                message(name+" / no change · "+reason);
                return;
            }
            aiResult.reportText=name+" changed "+count+(count===1?" cell":" cells")+" · "+aiResult.reportText;
            if(replay)return hearAI(true,comparing);
        }
        message(aiResult?aiResult.reportText+" · Listen B":"YuE2 / Generate uses these settings");
    }
    function modBytes(state){
        let bytes;
        ProTracker().write(file=>{bytes=file.buffer;},{internal:true,preview:{song:{...song,...state},instruments:Tracker.getInstruments()}});
        return bytes;
    }
    function openAI(localOnly=false){
        if(aiSettings&&aiLocal!==localOnly){
            beforePolish=null;
            aiSettings.before.disabled=true;
            performancePresets.set(aiLocal,performanceOptions());
            const preset=performancePresets.get(localOnly);
            for(const [k,el] of Object.entries(performanceFields))
                el.value=preset?.[k]??fullPerformance[k];
        }
        aiLocal=localOnly;
        if(aiSettings){
            switchPage(aiPage);
            aiSettings.availability();
            aiSettings.display();
            return;
        }
        if(!targets.length)throw Error("Load a MOD with samples first");
        stop();
        const timing=Tracker.getInitialTempo();
        const {rows,time}=planSong(song,timing.bpm,timing.speed,undefined,false,undefined,true);
        if(rows[0]?.pattern[0].length!==4)throw Error("AI Polish needs a four-channel MOD");
        const instruments=Tracker.getInstruments();
        const {parts:sections,guesses,grid:detected}=inspectMod(rows,instruments);
        aiPage.replaceChildren();
        aiOriginal=modBytes();
        aiResult=null;
        const title=makeBox("style-line mod-title");
        aiPage.classList.add("mod-performance");
        aiPage.append(title);
        const pick=(name,options,value,parent=aiPage)=>{
            const el=field(name,options,value);
            parent.append(el.parentElement);
            return el;
        };
        const kind=pick("Polish mode",["Full Polish",...aiRoles,"Arrangement"],"Full Polish");
        const strength=pick("Strength",["Light","Balanced","Creative"],"Balanced");
        const range=pick("Range",["Position","Interval","Whole song"],"Position");
        const positions=Array.from({length:song.length},(_,i)=>String(i));
        const first=pick("From",positions,pos),last=pick("To",positions,pos);
        const value=input("Polish seed","number");
        value.min=0;value.max=4294967295;value.placeholder="Random";
        aiPage.append(labeled("Seed ",value));
        const randomAI=button("Random",()=>{value.value=crypto.getRandomValues(new Uint32Array(1))[0];refresh();},aiPage);
        const chooseAI=button("Load model",()=>pickModel.click(),aiPage);
        const retryAI=button("New Take",()=>runAI(true),aiPage);
        const compare=makeBox("polish-compare");
        aiPage.append(compare);
        button("A Original",()=>hearAI(false),compare);
        button("B Improved",()=>hearAI(true),compare);
        const performance=makeBox("polish-fields");
        aiPage.append(performance);
        for(const [k,[name,...choices]] of Object.entries(performanceChoices)){
            const el=performanceFields[k]=k==="strength"?strength:pick(name,choices,fullPerformance[k],performance);
            el.onchange=run(polishSelection);
        }
        function availability(){
            const f=performanceFields;
            const gated=aiSettings.arpOnly&&f.arp.value==="Off";
            f.voicing.disabled=!aiSettings.harmony||gated;
            f.voicing.title=gated?"Enable Allow Arp Inversion to edit 0xy":f.voicing.disabled?"No editable Harmony":"";
            f.expression.disabled=f.melody.disabled||f.melody.value==="Keep";
            f.expression.title=f.melody.disabled?f.melody.title:f.expression.disabled?"Choose Develop or Rephrase":"";
        }
        const solo=pick("Solo",["Mix",...aiRoles],"Mix",performance);
        solo.onchange=run(()=>{const active=!!source;stop();if(active)return hearAI(!!aiResult);});
        const before=button("Before / After",()=>hearAI(true,true,true),compare);
        before.disabled=true;
        button("Reset",()=>{
            for(const [k,el] of Object.entries(performanceFields))el.value=fullPerformance[k];
            solo.value="Mix";
            beforePolish=null;
            before.disabled=true;
            polishSelection();
        },performance);
        button("Sample Polish",openMod,performance);
        const loopAB=button("Loop A/B",()=>hearAI(true,true),compare);
        loopAB.title="Play the original and improved passage alternately";
        const info=makeBox("style-line mod-title");
        aiPage.append(info);
        const analysis=document.createElement("details");
        analysis.className="style-line";
        analysis.innerHTML="<summary>Analysis</summary>";
        aiPage.append(analysis);
        const pulse=pick("Rows per beat",["Auto","4","8"],"Auto",analysis);
        const stats=makeBox("style-line");
        analysis.append(stats);
        const details=document.createElement("details"),summary=document.createElement("summary");
        summary.textContent="Roles / Locks";
        details.className="style-line";
        details.append(summary);
        aiPage.append(details);
        const locks=[1,2,3,4].map(n=>pick("CH"+n,["Open","Locked"],"Open",details));
        const roleLocks=aiRoles.map(role=>pick(role+" role",["Open","Locked"],"Open",details));
        const assignments=Object.entries(guesses).map(([i,v])=>[i,pick(Number(i).toString(16).toUpperCase().padStart(2,"0")+" "+(instruments[i]?.name||"Sample").slice(0,12),["Auto","Locked",...aiRoles],"Auto",details)]);
        for(const [i,el] of assignments)el.options[0].textContent="Auto / "+guesses[i];
        function display(){
            title.textContent=(aiLocal?"Polish / ":"AI Polish / ")+(song.title?.trim()||song.filename||"Current MOD");
            for(const el of [value.parentElement,randomAI,chooseAI,retryAI])el.hidden=aiLocal;

            if(aiResult&&aiResult.local===aiLocal){
                controls();
                message(aiResult.reportText+" · Listen B");
            }else{
                aiResult=null;
                controls();
                message(aiLocal?"Local MOD / B Improved previews your settings":aiTake?"YuE2 take ready / Listen B":"YuE2 / Generate a phrase · adjust B with the controls below");
            }
        }
        function refresh(){
            stop();
            aiTake=aiResult=beforePolish=null;
            before.disabled=true;
            first.parentElement.hidden=range.value==="Whole song";
            last.parentElement.hidden=range.value!=="Interval";
            const from=range.value==="Whole song"?0:+first.value;
            const to=range.value==="Whole song"?song.length-1:range.value==="Position"?from:+last.value;
            const locked=new Set(locks.flatMap((el,i)=>el.value==="Locked"?[i]:[]));
            const blocked=new Set(aiRoles.filter((_,i)=>roleLocks[i].value==="Locked"));
            const mapping=Object.fromEntries(assignments.map(([i,el])=>[i,el.value]));
            mapping.auto=new Set(assignments.filter(([,el])=>el.value==="Auto").map(([i])=>+i));
            for(const i of mapping.auto)mapping[i]=guesses[i];
            const grid=pulse.value==="Auto"?detected:+pulse.value;
            const selected=[...sections].filter(([p])=>p>=from&&p<=to).map(([p,s])=>[p,phrase(s,mapping,locked,kind.value,blocked,grid)]);
            const count=selected.reduce((n,[,s])=>n+s.pinned+s.events.length-s.targets.length,0);
            const included=selected.flatMap(([,s])=>s.targets.filter(e=>e.role!=="Harmony"||!e.baked).map(e=>e.role));
            const inversions=selected.reduce((n,[,s])=>n+s.inversions.length,0);
            const missing=[];
            const disable=(el,reason)=>{
                el.disabled=!!reason;
                el.title=reason||"";
            };
            const all=selected.flatMap(([,s])=>s.targets);
            for(const role of aiRoles){
                const el=performanceFields[roleControl[role]];
                disable(el,!included.includes(role)&&!(role==="Harmony"&&inversions)?"No editable "+role+" / check Roles, Locks and Range":"");
                if(el.disabled&&(kind.value==="Full Polish"||kind.value===role))missing.push(el.getAttribute("aria-label"));
            }
            disable(performanceFields.expression,performanceFields.melody.title);
            disable(performanceFields.arp,!inversions?"No complete unlocked arpeggio chains":"");
            disable(performanceFields.groove,selected.some(([,s])=>s.targets.some(e=>(e.r+grid-s.phase)%grid===grid/2&&e.speed>=3&&e.reset&&!e.echoes))?"":"No free offbeat effect");
            stats.textContent=grid+" rows per beat / "+Math.round(selected[0]?.[1].bpm||0)+" BPM · "+
                aiRoles.map(role=>role+" "+included.filter(r=>r===role).length).join(" / ")+" · "+
                all.reduce((n,e)=>n+(e.echoes?.length||0),0)+" linked echoes / "+inversions+" safe arpeggios · "+
                selected.reduce((n,[,s])=>n+s.pinned,0)+" slide rows protected";
            info.textContent=(selected[0]?.[1].description||"No playable rows")+" · "+count+" protected"+
                (missing.length?" · No editable notes for "+missing.join(", "):"");
            const start=rows.find(r=>r.position>=from&&r.position<=to)?.time;
            const final=rows.findLastIndex(r=>r.position>=from&&r.position<=to);
            const end=rows[final+1]?.time??time;
            const gates={};
            for(const [p,part] of sections)for(const e of part.events){
                const row=gates[p*64+e.r]??={};
                row[e.c]=mapping.auto.has(e.i)?(part.arps.some(a=>a.r===e.r&&a.c===e.c)?"Harmony":e.autoRole||mapping[e.i]):mapping[e.i];
            }
            aiSettings={selected,value,start,end,timing,chooseAI,display,before,rows,solo,gates,availability,
                arpOnly:inversions&&!included.includes("Harmony"),harmony:inversions||included.includes("Harmony")};
            availability();
            if(aiSettings.arpOnly)info.textContent+=" · Voicing requires Allow Arp Inversion";
            message(aiLocal?"B Improved previews MOD changes":"B Improved generates and plays a YuE2 take");
            controls();
        }
        aiPage.oninput=e=>{if(e.target!==strength&&!performance.contains(e.target))refresh();};
        switchPage(aiPage);
        refresh();
        display();
    }
    async function runAI(randomize){
        if(!model){
            message("Select YuE2 Q8, then press B Improved");
            pickModel.click();
            return;
        }
        if(!navigator.gpu)throw Error("WebGPU unavailable");
        const {selected,value}=aiSettings;
        if(!selected.some(([,s])=>s.targets.length||s.inversions.length))throw Error("No editable notes / check range, roles and locks");
        if(!selected.some(([,s])=>s.targets.some(e=>e.role==="Melody"||e.role==="Bass"))){
            stop();
            aiResult=preparePolish(null);
            controls();
            message("No editable melody or bass · "+aiResult.reportText);
            return;
        }
        if(!randomize&&aiTake&&value.value!==""&&+value.value===aiTake.seed)return polishSelection();
        const seedValue=randomize||value.value===""?crypto.getRandomValues(new Uint32Array(1))[0]:+value.value;
        if(!value.checkValidity())throw Error("Invalid seed");
        stop();
        const controller=job=new AbortController(),signal=controller.signal;
        controls();
        let planner;
        const report=text=>{if(!signal.aborted)message(text);};
        try{
            const [{loadPlanner},{plan}]=await Promise.all([import("../audio/yueWebGPU.js"),import("../audio/yueTokens.js")]);
            planner=await loadPlanner(model,report,signal);
            const take=await generateTakes(selected,seedValue,planner,plan,signal,report);
            signal.throwIfAborted();
            beforePolish=null;
            aiSettings.before.disabled=true;
            aiResult=preparePolish(take);
            aiTake=take;
            value.value=seedValue;
            report(aiResult.reportText+" · Listen B");
        }finally{
            planner?.close();
            if(job===controller){job=null;controls();}
        }
    }
    async function hearAI(improved,compare=false,previous=false){
        if(improved&&!aiResult){
            if(aiLocal||aiTake)polishSelection();
            else await runAI(false);
            if(!aiResult||page!==aiPage)return;
        }
        stop();
        const token=revision,{timing,rows,gates}=aiSettings;
        let {start,end}=aiSettings;
        if(start==null)throw Error("No playable position");
        const version=improved?"B Improved":"A Original";
        const ctx=Audio.context;
        const solo=aiSettings.solo.value==="Mix"?null:aiSettings.solo.value;
        const left=previous?beforePolish:aiSettings;
        if(!left)throw Error("Change one setting to compare");
        const key=previous?comparisonKey:aiResult?.edits.size?
            Math.min(...[...aiResult.edits].map(([p,list])=>p*256+list[0].r*4)):0;
        const focus=rows.find(r=>r.position===Math.floor(key/256)&&r.row===Math.floor(key%256/4));
        if((end-start>30||previous)&&focus){
            const offset=previous?2:4;
            start=Math.max(start,focus.time-offset);
            end=Math.min(end,start+(previous?8:24));
        }else end=Math.min(end,start+30);
        const id=[start,end,solo].join("/");
        async function render(cache){
            if(cache.rendered?.id===id)return cache.rendered;
            const buffer=cache.buffer||aiOriginal;
            message((cache===aiResult?"B Improved":"A Original")+" / Rendering");
            task=renderFrame({buffer,...timing,rawPreview:true,polishWindow:{start,end,solo,gates:solo?gates:null},
                stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
            const result=await task.result;
            if(token!==revision)return;
            task=null;
            const audio=await previewAudio(ctx,result);
            if(token!==revision)return;
            return cache.rendered={id,audio,peak:result.peak||1,check:result.check};
        }
        const a=await render(left);
        if(!a)return;
        const b=aiResult?await render(aiResult):a;
        if(!b)return;
        const factor=1/Math.max(a.peak,b.peak);
        const result=improved?b:a;
        const size=result.audio.length;
        const audio=ctx.createBuffer(2,compare?2*size:size,result.audio.sampleRate);
        for(const [i,side] of (compare?[a,b]:[result]).entries())for(let c=0;c<2;c++){
            const dest=audio.getChannelData(c),src=side.audio.getChannelData(c);
            for(let k=0;k<size;k++)dest[i*size+k]=src[k]*factor;
        }
        const node=source=ctx.createBufferSource();
        node.buffer=audio;
        node.connect(ctx.destination);
        node.onended=()=>{if(source===node)source=null;};
        node.loop=compare;
        const origin=ctx.currentTime;
        node.start(origin);
        if(compare){
            let playingB;
            const update=()=>{
                if(source!==node)return;
                const b=(ctx.currentTime-origin)%audio.duration>=audio.duration/2;
                if(playingB!==b)message(previous?(b?"After / ":"Before / ")+(b?aiResult:left).reportText:
                    b?"B Improved / "+aiResult.reportText:"A Original / Loop A/B");
                playingB=b;
                if(b&&!aiResult.checked){aiResult.checked=true;controls();}
                requestAnimationFrame(update);
            };
            update();
            return;
        }
        if(improved)aiResult.checked=true;
        controls();
        message(version+" / Playing · "+(improved?aiResult.reportText+" · ":"")+result.check);
    }
    async function useAI(){
        if(!aiResult?.checked||!aiResult.edits.size)throw Error("Listen to a changed B first");
        const bytes=new Uint8Array(aiOriginal),current=new Uint8Array(modBytes());
        if(Tracker.getSong()!==song||bytes.length!==current.length||bytes.some((b,i)=>b!==current[i]))throw Error("MOD changed / reopen AI Polish");
        if(!await ask("AI Polish", "Apply", aiResult.reportText+" · Apply with one Undo?"))return;
        const latest=new Uint8Array(modBytes());
        if(Tracker.getSong()!==song||bytes.length!==latest.length||bytes.some((b,i)=>b!==latest[i]))throw Error("MOD changed / reopen AI Polish");
        stop();
        change({patterns:song.patterns,patternTable:song.patternTable},aiResult.state,state=>{
            Object.assign(song,state);
            Tracker.updatePatternTable(pos,song.patternTable[pos]);
            EventBus.trigger(EVENT.songPropertyChange,song);
            changed();
        },"AI Polish");
        exit();
    }
    const referenced=new Set();
    for(const index of song.patternTable.slice(0,song.length)){
        for(const row of song.patterns[index]||[]) for(const note of row) if(note?.instrument)referenced.add(note.instrument);
    }
    const targets=choices.filter(i=>referenced.has(i));
    const modSlot=field("MOD sample",["All used",...targets.map(i=>i.toString(16).toUpperCase().padStart(2,"0")+" "+Tracker.getInstrument(i).name)],"All used");
    const modBody=field("Body",["Off","Light","Warm"],"Light");
    const modRoom=field("MOD room",["Off","Short"],"Off");
    const modDouble=field("MOD double",["Off","On"],"Off");
    let improvedMod=true;
    function selectMod(improved){
        improvedMod=improved;
        originalMod.ariaPressed=String(!improved);
        betterMod.ariaPressed=String(improved);
        stop();
    }
    function openMod(){
        if(!targets.length)return message("No samples in the current song / Load a MOD first");
        switchPage(modPage);
        selectMod(true);
        message("Current MOD / Compare A and B before Use / Undo in Edit Op.");
    }
    async function playMod(commit){
        stop();
        if(Tracker.getSong()!==song)throw Error("Song changed / reopen Composer");
        const slots=modSlot.selectedIndex ? [targets[modSlot.selectedIndex-1]] : targets;
        const instruments=Tracker.getInstruments().slice();
        const edits=[];
        if(improvedMod){
            for(const slot of slots){
                const inst=instruments[slot], sample=inst.sample;
                const data=polishSample(sample,{body:modBody.value,room:modRoom.value,double:modDouble.value});
                if(!data.some((v,i)=>v!==sample.data[i]))continue;
                edits.push({sample,before:sample.data,after:data});
                instruments[slot]={samples:[{...sample,data}]};
            }
            if(!edits.length)return message("No sample changes / try Warm, Room or Double");
        }
        if(commit){
            if(!edits.length || !await ask("Sample Polish", "Apply", "Apply Polish to "+edits.length+" sample(s) everywhere in the current MOD? Notes and effects stay unchanged. One Undo restores the samples."))return;
            change(false,true,on=>{
                for(const {sample,before,after} of edits){
                    sample.data=on?after:before;
                    markSampleDataChanged(sample);
                }
                EventBus.trigger(EVENT.instrumentChange,Tracker.getCurrentInstrumentIndex());
                changed();
            },"Sample Polish",{retained:edits.flatMap(e=>[e.before,e.after])});
            exit();
            return;
        }
        let buffer;
        ProTracker().write(file=>{buffer=file.buffer;},{internal:true,preview:{song,instruments}});
        const version=improvedMod?"B Improved":"A Original";
        source=livePreview(buffer,Tracker.getInitialTempo(),0,text=>message(version+" / "+text),()=>{
            source=null;
            message(version+" / Preview finished");
        });
    }
    const originalMod=button("A Original",()=>{selectMod(false);playMod(false);});
    const betterMod=button("B Improved",()=>{selectMod(true);playMod(false);});
    const modLabel=makeBox("style-line mod-title");
    modLabel.textContent="Polish MOD / "+(song.title?.trim()||song.filename||"Current MOD");
    modSlot.parentElement.className="style-line";
    const modFields=[modSlot,modBody,modRoom,modDouble];
    for(const el of modFields)el.onchange=()=>{selectMod(true);message("B Improved / Listen before Use");};
    modPage.append(modLabel,...modFields.map(el=>el.parentElement),button("Back to Sounds",()=>switchPage(soundPage)),originalMod,betterMod);
    originalMod.className=betterMod.className="style-line";
    async function hearArrangement(side){
        arrangementSide=side;
        controls();
        return prepare(false,false,false,null,true);
    }
    async function compareArrangement(){
        stop();
        Audio.checkState();
        const token=revision,ctx=Audio.context;
        const controller=job=new AbortController();
        controls();
        try{
            const clips=[];
            for(const side of ["A","B"]){
                message("Rendering "+side+" / POS "+cursor);
                const clip=await prepare(false,true,false,null,false,{side,score,parts,compare:true,controller});
                if(!clip || token!==revision)return;
                task=renderFrame({buffer:clip.buffer,...clip.timingStart,rawPreview:true,
                    polishWindow:{start:0,end:32},stereo:SETTINGS.stereoSeparation,pt23Loops:SETTINGS.pt23Loops});
                const result=await task.result;
                if(token!==revision)return;
                task=null;
                clips.push(result);
            }
            const size=clips[0].channels[0].length;
            if(!size || size!==clips[1].channels[0].length)throw Error("Check tempo / A and B length mismatch");
            const factor=1/Math.max(1,...clips.map(c=>c.peak||1));
            const audio=ctx.createBuffer(2,2*size,clips[0].rate);
            for(const [i,clip] of clips.entries())for(const ch of [0,1]){
                const dest=audio.getChannelData(ch),src=clip.channels[ch];
                for(let j=0;j<size;j++)dest[i*size+j]=src[j]*factor;
            }
            const node=source=ctx.createBufferSource(),start=ctx.currentTime;
            node.buffer=audio;node.loop=true;
            node.connect(ctx.destination);node.start(start);
            let last;
            function update(){
                if(node!==source)return;
                const side=(ctx.currentTime-start)%audio.duration<audio.duration/2?"A Original":"B Improved";
                if(last!==side)message("Loop A/B / POS "+cursor+" / "+side+" / Use "+arrangementSide);
                last=side;
                requestAnimationFrame(update);
            }
            update();
        }finally{
            if(job===controller){job=null;controls();}
        }
    }
    const arrangementPanel=makeBox("arrange-ab");
    arrangementPanel.setAttribute("role","group");
    arrangementPanel.setAttribute("aria-label","Compare arrangements");
    const originalArrangement=button("A Original",()=>hearArrangement("A"),arrangementPanel);
    const betterArrangement=button("B Improved",()=>hearArrangement("B"),arrangementPanel);
    button("Loop A/B",compareArrangement,arrangementPanel).title="Compare the position selected in Order";
    button("Report",async()=>{
        const info=highInfo(abc);
        const lines=info?.takes.map(t=>"P"+t.pos+" "+t.kind+" / "+t.tries+" tries"+
            (t.seed!=null?" / seed "+t.seed:"")+(t.rejected?.length?" / retried: "+t.rejected.join(", "):"")+
            (t.reasons?.length?" / check: "+t.reasons.join(", "):""))||[];
        await inform("Arrangement "+arrangementSide,[info?"High / seed "+info.seed+(info.rank!=null?" / phrase score "+info.rank+"/100":""):"Current YuE2 notes",
            lastReport||"Listen to check the arrangement",...lines].join("\n"));
    },arrangementPanel);
    const promptBox=labeled("Prompt ",prompt),seedBox=labeled("Seed ",seed);
    const modelStatus=makeBox("composer-model");
    const channelRow=makeBox("composer-channels");
    const channelLabel=document.createElement("span");
    channelLabel.textContent="Output CH";
    channelRow.append(channelLabel);
    songs.title="1 song or 2-100 random seeds";
    count.title="1-100 patterns";
    const random=document.createElement("span");
    seedBox.append(random);seed.placeholder="Random";
    promptBox.className="prompt-line";
    style.parentElement.className="style-line";
    position.size=6;
    position.parentElement.className="order-list";
    chordsInput.maxLength=2048;
    const chordBox=labeled("Chords ",chordsInput);
    chordBox.className="prompt-line";
    musicPage.append(key.parentElement,tonality.parentElement,creativity.parentElement,bassMode.parentElement,
        returns.parentElement,chordBox,button("Reset Music",()=>{stop();restoreMusic();}),button("Back to Compose",()=>switchPage(mainPage)));
    mainPage.classList.add("composer-main");
    mainPage.append(mode.parentElement,method.parentElement,themeBox,songBox,engine.parentElement,melody.parentElement,
        phrases.parentElement,style.parentElement,patternBox,lengthBox,promptBox,tempo.parentElement,
        seedBox,pickModel,getModel,load,save,retry,check,pause,modelStatus,channelRow);
    orderPage.append(position.parentElement,part.parentElement,section.parentElement,left,right,copy,remove,
        loop,fromPos,reset,fx,loadOrder,saveOrder,transpose.parentElement,take.parentElement,clearFX,...mutes,
        newPhrase,lockPart,aButton,bButton,keep,discard);
    dynamics.parentElement.className="instrument-mode";
    soundPage.append(kitMode.parentElement,kitNumber.parentElement,nextKit,locks,dynamics.parentElement,
        ...[sound,mix,harmony,drums,chords,quality].map(el=>el.parentElement),
        arrangementPanel,button("AI Polish",()=>openAI()),button("Sample Polish",openMod),button("Polish",()=>{
            if(!score?.generated || local() || !enhanced()){
                if(targets.length)return openAI(true);
                if(!enhanced())return message("Choose Sound Enhanced first");
                return message("Load a MOD or generate a song first");
            }
            switchPage(polishPage);
            message("Original or Improved / Resolve changes the final notes");
        }),
        button("Recall",async()=>{
            const profile=JSON.parse(localStorage.getItem("Triumph.composer.favorites")||"null");
            if(!profile)return message("Seed Bank > Favorite > Learn favorites");
            if(!enhanced() || kitMode.value!=="Auto")return message("Choose Sound Enhanced and Kit Auto");
            preferred=profile.names;
            if(profile.phrases)phrases.value=profile.phrases;
            if(profile.energy)polishFields.energy.value=profile.energy;
            await refreshKit();
            message("Favorites applied / "+phrases.value+" / "+polishFields.energy.value+" in Improved");
        }),
        button("Forget",async()=>{
            preferred=[];
            localStorage.removeItem("Triumph.composer.favorites");
            await refreshKit();
            message("Favorite weights cleared / current controls retained");
        }),...pick.map(el=>el.parentElement),...channelButtons,...lockButtons);
    polishPage.append(...Object.values(polishFields).map(el=>el.parentElement),
        ...["Original","Improved"].map(v=>button(v,()=>{
            polishVersion(v);
            if(score)return prepare(false);
        })),button("Back to Sounds",()=>switchPage(soundPage)),button("Polish MOD",openMod));
    const bar=makeBox("composer-bar"),meter=document.createElement("progress");
    meter.setAttribute("aria-label","Generation progress");
    bar.append(generateButton,listen,stopButton,use);
    body.replaceChildren(chooser,file,orderFile,mainPage,orderPage,soundPage,polishPage,modPage,aiPage,musicPage,bankView);
    footer.before(meter,bar);
    nav.replaceChildren();
    panel.classList.add("composer-open");
    let page,setupStatus="";
    const tab=(name,view)=>button(name,()=>switchPage(view),nav);
    const mainTab=tab("Compose",mainPage),musicTab=tab("Music",musicPage),orderTab=tab("Order",orderPage),soundsTab=tab("Sounds",soundPage);
    const bankButton=button("Seed Bank",()=>enterBank(),nav);
    const coverSwitch=button("Cover",()=>chooseMode(covering()?mainPage.dataset.mode||"Song":"Cover"),panel.querySelector("h2"));
    coverSwitch.className="composer-cover";
    const coverView=makeBox("composer-page cover-page");
    const coverBankView=makeBox("composer-page bank-view cover-bank");
    coverBankView.hidden=true;
    coverView.hidden=true;
    body.append(coverView);
    const cover=coverPage({view:coverView,bankView:coverBankView,controls,field,input,labeled,button,run,message,exit,instrument,install,changed,
        getPlanner:()=>model,pickPlanner:()=>pickModel.click(),downloadPlanner:()=>getModel.click(),
        stop,play:node=>{source=node;},analyze,
        async work(action){
            stop();
            const controller=job=new AbortController(),signal=controller.signal;
            controls();
            try{
                await action(signal,text=>{if(!signal.aborted)message(text);},controller);
            }catch(err){
                if(!signal.aborted)throw err;
            }finally{
                if(job===controller){job=null;controls();}
            }
        }
    });
    // Reuse the actual Sounds switches, including the choice of which
    // channel to rebuild. Never keep a second, divergent set of flags.
    function placeChannels(){
        const here=page===mainPage&&local();
        channelRow.hidden=!here;
        if(here===channelRow.contains(channelButtons[0]))return;
        if(here)channelRow.append(...channelButtons);
        else lockButtons[0].before(...channelButtons);
    }
    function switchPage(view){
        if(page===view)return;
        notice.classList.remove("expanded");
        if(page===bankView){
            bankPage?.stop();
            if(bankPage)message(setupStatus);
        }else if(view===bankView)setupStatus=notice.textContent;
        if(view===bankView && !job && !bankPage?.busy)stop();
        const leavingMod=page===modPage||page===aiPage;
        page=view;
        coverSwitch.hidden=view!==mainPage;
        placeChannels();
        if(leavingMod)stop();
        for(const [el,b] of [[mainPage,mainTab],[musicPage,musicTab],[orderPage,orderTab],[soundPage,soundsTab],[polishPage,null],[modPage,null],[aiPage,null],[bankView,bankButton]]){
            el.hidden=el!==view;
            if(b)b.ariaPressed=String(el===view || el===soundPage && (view===polishPage||view===aiPage||view===modPage));
        }
        bar.hidden=view===bankView;
        body.scrollTop=0;
        if(bankPage?.busy && view!==bankView)message("Queue running / open Seed Bank to listen");
    }
    songs.oninput=controls;
    songs.onchange=()=>{if(!songs.checkValidity())songs.value=1;controls();};
    try{
        const saved=localStorage.getItem("Triumph.composer.mode");
        if([...mode.options].some(o=>o.value===saved))mode.value=saved;
    }catch{}
    const back=footer.querySelector("button");
    const previousBack=back.onclick;
    const beforeUnload=e=>{
        if(job||bankPage?.busy){e.preventDefault();e.returnValue="";}
    };
    window.addEventListener("beforeunload",beforeUnload);
    const canClose=async ()=>!(job||bankPage?.busy)||await ask("Composer", "Stop & close", "Stop generation and close Composer? Completed songs stay in Seed Bank.");
    const cancelClose=async e=>{
        if(!job&&!bankPage?.busy)return;
        e.preventDefault();
        if(await canClose()&&panel.composerCanClose===canClose)panel.close();
    };
    panel.composerCanClose=canClose;
    panel.addEventListener("cancel",cancelClose);
    back.onclick=async()=>{if(await canClose()&&panel.composerCanClose===canClose)previousBack();};
    const notice=footer.querySelector("p");
    notice.tabIndex=0;
    notice.title="Show full status";
    notice.onclick=()=>notice.classList.toggle("expanded");
    notice.onkeydown=e=>{if(e.key==="Enter")notice.click();};
    switchPage(mainPage);
    setMode();
    if(!covering()&&!local())message(model?"YuE2 selected / Generate":"Load model for YuE2 or Load ABC");
    return ()=>{
        bankPage?.dispose();stop();cover.dispose();cover.release();nav.hidden=false;
        delete panel.composerCanClose;
        window.removeEventListener("beforeunload",beforeUnload);
        panel.removeEventListener("cancel",cancelClose);
        back.onclick=previousBack;
        notice.onclick=notice.onkeydown=null;
        notice.removeAttribute("tabindex");notice.removeAttribute("title");notice.classList.remove("expanded");
        panel.classList.remove("composer-open");bar.remove();meter.remove();coverSwitch.remove();
    };
}
