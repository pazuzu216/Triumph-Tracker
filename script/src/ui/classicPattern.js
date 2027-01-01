import {extendedPeriods} from "../enum.js";
import {markedRange,markTo} from "./classicBlocks.js";
import Tracker, {periodNoteTable} from "../tracker.js";
import Editor from "../editor.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS,trackerUIs} from "../enum.js";

const hex = n => n.toString(16).toUpperCase().padStart(2,"0");

export function patternEditor(roll) {
    const lines = [];
    let startY;
    roll.onwheel = e=>{
        e.preventDefault();
        if (!Tracker.isPlaying()) Tracker.moveCurrentPatternPos(Math.sign(e.deltaY));
    };
    roll.onpointerdown = e=>{
        const cell = e.target.closest("[data-channel]");
        const line = e.target.closest(".line");
        if (!cell || !line) return;
        const column = e.target.closest("i")?.dataset.column || 0;
        if(e.shiftKey && !Tracker.isPlaying()) markTo(+line.dataset.row,+cell.dataset.channel);
        Editor.setCurrentCursorPosition(Number(cell.dataset.channel)*6 + Number(column));
        if (!Tracker.isPlaying()) Tracker.setCurrentPatternPos(Number(line.dataset.row));
        startY = e.clientY;
        roll.setPointerCapture(e.pointerId);
    };
    roll.onpointermove = e=>{
        if (!roll.hasPointerCapture(e.pointerId) || Tracker.isPlaying()) return;
        const dy = e.clientY - startY;
        if (Math.abs(dy)>18) {
            Tracker.moveCurrentPatternPos(-Math.sign(dy));
            startY=e.clientY;
        }
    };
    function newLine(){
        const line = document.createElement("div");
        line.className = "line";
        const number = document.createElement("span");
        line.append(number);
        const tracks = Array.from({length:4},(_,channel)=>{
            const cell = document.createElement("div");
            cell.dataset.channel=channel;
            line.append(cell);
            return Array.from({length:6},(_,column)=>{
                const item=document.createElement("i");
                item.dataset.column=column;
                cell.append(item);
                return item;
            });
        });
        roll.append(line);
        lines.push({line,number,tracks});
    }
    return function render(){
        const data = Tracker.getCurrentPatternData();
        if (!data) return;
        const current = Tracker.getCurrentPatternPos();
        const height = Math.round(parseFloat(getComputedStyle(roll).lineHeight));
        // Read the viewport once before updating the rows. Reading clientHeight
        // between writes forces layout for every row during rapid entry.
        const marked=markedRange();
        const viewport = roll.clientHeight;
        const half = Math.ceil(viewport/height/2);
        while (lines.length < half*2+1) newLine();
        lines.forEach(({line,number,tracks},index)=>{
            const offset=index-half;
            const n = current+offset;
            const hidden = index > half*2 || n<0 || n>=64;
            if (hidden && line.hidden) return;
            if (line.hidden!==hidden) line.hidden=hidden;
            if (hidden) {
                line.className="line";
                delete line.dataset.row;
                for (const field of line.querySelectorAll("i[class]")) field.removeAttribute("class");
                return;
            }
            line.style.height=height+"px";
            line.style.top=Math.floor((viewport-height)/2 + offset*height)+"px";
            if (line.dataset.row!==String(n)) line.dataset.row=n;
            const style="line"+(n%4===0?" beat":"")+(offset===0?" active":"");
            if (line.className!==style) line.className=style;
            const rowLabel=String(n).padStart(2,"0");
            if (number.textContent !== rowLabel) number.textContent=rowLabel;
            tracks.forEach((fields,ch)=>{
                fields[0].parentNode.classList.toggle("marked",!!marked && n>=marked.y && n<=marked.end && ch>=marked.x && ch<=marked.right);
                const note = data[n][ch];
                let pitch = (periodNoteTable[note.period] || extendedPeriods[note.period])?.name || (note.period?"???":"---");
                if(SETTINGS.flatNotes && pitch[1]==="#") pitch=({C:"D",D:"E",F:"G",G:"A",A:"B"})[pitch[0]]+"b"+pitch.slice(2);
                const number=hex(note.instrument);
                const values = [pitch, SETTINGS.blankZero && number[0]==="0"?" ":number[0],number[1],note.effect.toString(16).toUpperCase(), ...hex(note.param)];
                fields.forEach((el,column)=>{
                    if (el.textContent!==values[column]) el.textContent=values[column];
                    const style = !column ? (note.period?"note":"") : column<3 ?
                        (note.instrument?"instrument":"") : (note.effect||note.param?"effect":"");
                    const cursor = offset===0 && Editor.getCurrentCursorPosition()===6*ch+column;
                    const name = cursor ? "cursor" : style;
                    if (el.className!==name) el.className=name;
                });
            });
        });
    };
}

// Skip DC. Shared, strictly increasing edges give even the lowest bars
// a real FFT bin without counting any frequency twice.
function spectrumEdges(count,bins){
    return Array.from({length:count+1},(_,i)=>Math.max(i+1,Math.round(bins**(i/count))));
}

export function makeScopes(container,meters){
    const fftSize=1024;
    const mixBands=new Uint8Array(32), noiseBands=new Uint8Array(24);
    const mixEdges=spectrumEdges(mixBands.length,fftSize/2);
    const noiseEdges=spectrumEdges(noiseBands.length,fftSize/2);
    const scopeEdges=spectrumEdges(16,fftSize/2);

    let held;
    function restore(){
        if(!held) return;
        const previous=held;
        held=null;
        const buttons=container.querySelectorAll("button");
        previous.forEach((muted,i)=>{
            if((buttons[i].ariaPressed==="true")!==muted) buttons[i].click();
        });
    }
    window.addEventListener("blur",restore);
    window.addEventListener("pointerup",restore,true);
    EventBus.on(EVENT.songLoaded,()=>{held=null;});
    const channels = Array.from({length:4},(_,i)=>{
        const button = document.createElement("button");

        button.innerHTML='<b>'+(i+1)+'</b><canvas width="128" height="64"></canvas>';
        button.setAttribute("aria-label","Mute channel "+(i+1));
        button.title="Mute channel "+(i+1);
        button.onclick=()=>EventBus.trigger(EVENT.trackScopeClick,i);
        button.oncontextmenu=e=>e.preventDefault();
        button.onpointerdown=e=>{
            if(e.button!==2 || held) return;
            e.preventDefault();
            button.setPointerCapture(e.pointerId);
            const buttons=[...container.querySelectorAll("button")];
            held=buttons.map(b=>b.ariaPressed==="true");
            buttons.forEach((b,c)=>{if(held[c]!== (c!==i)) b.click();});
        };
        button.onlostpointercapture=restore;
        container.append(button);
        const ctx = button.querySelector("canvas").getContext("2d");
        const bar=meters.children[i];
        let level=0;
        const analyser = Audio.context.createAnalyser();
        analyser.fftSize=fftSize;
        Audio.filterChains[i].output().connect(analyser);
        const buffer = new Float32Array(analyser.fftSize);
        const bins=new Uint8Array(analyser.frequencyBinCount);
        let copper,colors;
        EventBus.on(EVENT.trackStateChange,state=>{
            if (state.track===i) {
                button.ariaPressed=String(!!state.mute);
                button.querySelector("b").textContent=state.mute?"M":String(i+1);
            }
        });
        return (decay,mix)=>{
            analyser.getFloatTimeDomainData(buffer);
            if (!meters.hidden){
                let peak=0;
                for (const value of buffer) peak=Math.max(peak,Math.abs(value));
                level=button.ariaPressed==="true" ? 0 : Math.max(level-decay,Math.min(1,Math.sqrt(peak)*1.4));
                // Clip a fixed gradient so a quiet note only exposes the lower colors.
                const height=SETTINGS.vuStyle==="LED"?Math.round(level*24)/24:level;
                const percent=Math.round(height*1000)/10;
                if (bar.dataset.level!==String(percent)){
                    bar.dataset.level=percent;
                    bar.style.clipPath="inset("+(100-percent)+"% 0 0)";
                }
            }
            if(mix){
                if(button.ariaPressed!=="true"){
                    analyser.getByteFrequencyData(bins);
                    const edges=mix===noiseBands?noiseEdges:mixEdges;
                    for(let b=0;b<mix.length;b++){
                        for(let j=edges[b];j<edges[b+1];j++)mix[b]=Math.max(mix[b],bins[j]);
                    }
                }
                return;
            }
            ctx.fillStyle="#000";
            ctx.fillRect(0,0,128,64);
            if(SETTINGS.classicSpectrum){
                if(button.ariaPressed==="true") return;
                analyser.getByteFrequencyData(bins);
                if(colors!==SETTINGS.spectrumColors){
                    colors=SETTINGS.spectrumColors;
                    copper=ctx.createLinearGradient(0,64,0,0);
                    colors.forEach((color,i)=>copper.addColorStop(i/4,color));
                }
                ctx.fillStyle=copper;
                for(let band=0;band<16;band++){
                    let value=0;
                    for(let k=scopeEdges[band];k<scopeEdges[band+1];k++) value=Math.max(value,bins[k]);
                    const h=Math.round(value*64/255);
                    ctx.fillRect(band*8,64-h,7,h);
                }
                return;
            }
            ctx.fillStyle=button.ariaPressed==="true" ? "#665f22" : SETTINGS.classicPaint?SETTINGS.classicInk[7]:SETTINGS.classicPalette?"#ed45ff":"#ffef33";
            let last=32;
            for(let x=0;x<128;x++){
                const v=buffer[x*6];
                const y=Math.round(31-Math.min(1,Math.max(-1,v*2))*29);
                if (x===0) last=y;
                ctx.fillRect(x,Math.min(y,last),1,Math.abs(y-last)+2);
                last=y;
            }
        };
    });
    let last=0,gradient,gradientProfile;
    return spectrum=>{
        const bands=SETTINGS.trackerUI===trackerUIs[2]?noiseBands:mixBands;
        const now=Audio.context.currentTime;
        if(spectrum)bands.fill(0);
        channels.forEach(draw=>draw((now-last)*2,spectrum?bands:null));
        if(spectrum){
            const ctx=spectrum.getContext("2d");
            const doc=SETTINGS.trackerUI===trackerUIs[1];
            const width=doc?14:18, inset=doc?0:8;
            if(gradientProfile!==SETTINGS.trackerUI){
                gradientProfile=SETTINGS.trackerUI;
                gradient=ctx.createLinearGradient(0,96,0,0);
                const palette=doc?["#2060dd","#00eeff","#ffee55","#ff5522"]:["#008300","#3eff14","#ff0","#f42"];
                palette.forEach((c,i)=>gradient.addColorStop(i/3,c));
            }
            ctx.fillStyle=doc?"#101020":"#505050";ctx.fillRect(0,0,448,96);
            bands.forEach((v,i)=>{
                ctx.fillStyle=doc?"#000":"#333";ctx.fillRect(inset+i*width,0,2,96);
                ctx.fillStyle=gradient;ctx.fillRect(inset+i*width+2,96,width-2,-Math.round(v*96/255));
            });
        }
        last=now;
    };
}
