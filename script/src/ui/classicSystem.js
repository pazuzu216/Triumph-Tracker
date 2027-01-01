import {ask} from "./requester.js";
import "./classicSystem.css";
import Tracker from "../tracker.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import Settings from "../settings.js";
import Instrument from "../models/instrument.js";
import {EVENT,SETTINGS} from "../enum.js";
import pointerSVG from "../../../skin/triumph-pointer.svg?raw";
import State from "./stateManager.js";
import Editor from "../editor.js";
import {change} from "./classicBlocks.js";

const pointers={};
for(const [state,color] of Object.entries({play:"#ff0",edit:"#0ef",rec:"#f03",disk:"#4f5"})){
    const icon=pointerSVG.replace("#d22",color).replace("#fca",state==="rec"?"#ff5":"#fff");
    pointers[state]='url("data:image/svg+xml,'+encodeURIComponent(icon)+'") 4 2';
}
function intro(root){
    const dialog=document.createElement("dialog");
    dialog.id="triumph-intro";
    dialog.innerHTML='<h2>Triumph Tracker 2.0</h2><div class="intro-scene"><button type="button" class="intro-logo"></button><p>GREETINGS FROM TRIUMPH  •  FOUR CHANNELS   •   A TRIBUTE TO THE AMIGA SCENE   •   MUSIC ENGINE AND EDITOR BASED ON BASSOONTRACKER BY STEFFEST   •   KEEP TRACKING!</p></div><div class="pair"><button autofocus>Music</button><button>Back</button></div>';
    dialog.querySelector(".intro-logo").append(root.querySelector(".brand img").cloneNode());
    root.append(dialog);
    for(const logo of root.querySelectorAll(".brand, .intro-logo")){
        logo.title="Open triumph.no";
        logo.setAttribute("aria-label",logo.title);
        logo.onclick=async e=>{
            if(e.detail && logo.matches(".brand"))logo.blur();
            if(await ask("Triumph","Open","Open triumph.no in a new tab?")){
                window.open("https://triumph.no/","_blank","noopener,noreferrer");
            }
        };
    }
    const [music,back]=dialog.querySelectorAll(".pair button");
    let timer,gain,beat;
    function stop(){
        clearInterval(timer);
        gain?.disconnect();
        gain=null;
        music.ariaPressed="false";
    }
    function start(){
        Audio.checkState();
        const ctx=Audio.context;
        gain=ctx.createGain();
        gain.gain.value=.035;
        gain.connect(ctx.destination);
        beat=0;
        function tick(){
            const time=ctx.currentTime;
            const base=[45,41,48,43][Math.floor(beat/8)%4];
            const notes=[base+12+[0,7,12,19,15,12,7,12][beat%8]];
            if(!(beat%2)) notes.push(base);
            for(const midi of notes){
                const osc=ctx.createOscillator(),env=ctx.createGain();
                osc.type=midi===base?"triangle":"square";
                osc.frequency.value=440*2**((midi-69)/12);
                env.gain.setValueAtTime(.001,time);
                env.gain.linearRampToValueAtTime(.8,time+.005);
                env.gain.exponentialRampToValueAtTime(.001,time+.17);
                osc.connect(env).connect(gain);
                osc.start(time);osc.stop(time+.18);
            }
            beat++;
        }
        tick();
        timer=setInterval(tick,135);
        music.ariaPressed="true";
    }
    music.onclick=()=>gain?stop():start();
    back.onclick=()=>dialog.close();
    dialog.onclose=stop;
    window.addEventListener("pagehide",stop);
    document.addEventListener("visibilitychange",()=>{if(document.hidden) stop();});
    root.querySelector("#intro-show").onclick=()=>{
        dialog.showModal();
        if(!Tracker.isPlaying()) start();
    };
}

export function classicSystem(root,{newSong,stop,status}){
    intro(root);
    const clear=document.createElement("dialog");
    clear.id="classic-clear";
    clear.innerHTML='<h2>Clear</h2><button id="clear-all">Clear All</button><button id="clear-song">Clear Song</button><button id="clear-samples">Clear Samples</button><button id="clear-cancel">Cancel</button>';
    root.append(clear);
    clear.onclick=async e=>{
        if(!e.target.matches("button")) return;
        const id=e.target.id;
        if(id==="clear-cancel") return clear.close();
        const samples=id==="clear-samples",keep=id==="clear-song";
        if(!await ask("Clear", "Clear", samples?"Reset all 31 samples? Notes stay.":keep?"Discard the song and keep the samples?":"Discard the song and all samples?")) return;
        clear.close();
        const before=Array.from({length:31},(_,i)=>Tracker.getInstrument(i+1));
        function bank(values){
            values.forEach((inst,i)=>Tracker.setInstrument(i+1,inst));
            EventBus.trigger(EVENT.instrumentChange,Tracker.getCurrentInstrumentIndex());
            EventBus.trigger(EVENT.instrumentNameChange,Tracker.getCurrentInstrumentIndex());
        }
        if(samples){
            change(before,before.map(()=>Instrument()),bank,"Clear samples");
            status("Samples cleared / Undo in Edit Op.");
        }else{
            const snapshot=()=>({song:Tracker.getSong(),pos:Tracker.getCurrentSongPosition(),
                row:Tracker.getCurrentPatternPos(),slot:Tracker.getCurrentInstrumentIndex(),
                cursor:Editor.getCurrentCursorPosition(),...Tracker.getInitialTempo()});
            const old=snapshot();
            newSong(true);
            if(keep) bank(before);
            State.value(old,snapshot(),state=>{
                Tracker.restoreSession(state);
                Editor.setCurrentCursorPosition(state.cursor);
            },keep?"Clear song":"Clear all",{pos:old.pos,afterPos:0,retained:[old.song,before]});
        }
    };
    const scope=root.querySelector(".scope-title");
    function layout(){
        const scale=Math.floor(Math.min(innerWidth/320,innerHeight/256));
        root.classList.toggle("pixel-grid",SETTINGS.classicPixels&&scale>=2);
        root.style.setProperty("--scale",String(Math.max(1,scale)));
        scope.textContent=SETTINGS.classicSpectrum?"Spectrum":"Quadrascope";
        root.classList.toggle("custom-ink",SETTINGS.classicPaint);
        const props=["--metal","--shine","--dark","--notes","--digits-ink","--cursor-ink","--paper"];
        props.forEach((k,i)=>{
            if(SETTINGS.classicPaint) root.style.setProperty(k,SETTINGS.classicInk[i]);
            else root.style.removeProperty(k);
        });
    }
    scope.onclick=()=>{
        SETTINGS.classicSpectrum=!SETTINGS.classicSpectrum;
        layout();
        Settings.saveSettings();
    };
    window.addEventListener("resize",layout);
    root.addEventListener("classicsetup",layout);
    layout();

    let timer,state,busy=false;
    root.addEventListener("diskactivity",()=>{
        busy=true;
        root.classList.toggle("disk-busy",SETTINGS.diskLight);
        clearTimeout(timer);
        timer=setTimeout(()=>{busy=false;root.classList.remove("disk-busy");},360);
        if(!SETTINGS.diskSound) return;
        Audio.checkState();
        const ctx=Audio.context;
        for(const delay of [0,.046,.11]){
            const osc=ctx.createOscillator(),env=ctx.createGain(),t=ctx.currentTime+delay;
            osc.type="sawtooth";
            osc.frequency.setValueAtTime(265,t);
            osc.frequency.exponentialRampToValueAtTime(64,t+.034);
            env.gain.setValueAtTime(.045,t);
            env.gain.exponentialRampToValueAtTime(.001,t+.037);
            osc.connect(env).connect(ctx.destination);
            osc.start(t);osc.stop(t+.04);
        }
    });
    for(const [name,other] of [["play","pattern"],["pattern","play"],["disk","save"],["load","disk"]]){
        const button=root.querySelector('[data-do="'+name+'"]');
        button.oncontextmenu=e=>{
            e.preventDefault();
            root.querySelector('[data-do="'+other+'"]').click();
        };
    }
    return {
        clear(){stop();clear.showModal();clear.querySelector("#clear-cancel").focus();},
        pointer(mode){
            const next=SETTINGS.classicPointer?(busy?"disk":mode):"idle";
            if(next===state) return;
            state=next;
            if(pointers[state]) root.style.setProperty("--amiga-pointer",pointers[state]);
            else root.style.removeProperty("--amiga-pointer");
        }
    };
}
