import Audio from "../audio.js";
import Tracker from "../tracker.js";
import Input from "./input.js";
import {sampleLead} from "../audio/sampleEdits.js";

const ms=n=>Number.isFinite(n) && n>=0 ? Math.round(n)+" ms" : "unknown";

export function classicLatency(dialog){
    const $=id=>dialog.querySelector("#audio-"+id);
    const panel=$("latency"),button=$("test"),result=$("result");
    let preview,timer;
    function refresh(){
        const s=Input.keyStats,ctx=Audio.context;
        $("timing").textContent="Last key to sample start request: "+ms(s.last)+
            ". Peak: "+(s.starts ? ms(s.max) : "unknown")+".";
        $("counts").textContent=[
            "Note presses   "+s.attempts,
            "Source starts  "+s.starts,
            "No start       "+(s.attempts-s.starts),
            "Empty sample   "+s.empty,
            "50 ms or more  "+s.slow,
            "Auto releases  "+s.forced,
            "Late clock     "+s.expired
        ].join("\n");
        $("device").textContent=ctx.state+" / "+ctx.sampleRate+" Hz. Browser buffer: "+
            ms(ctx.baseLatency*1000)+". Output estimate: "+ms(ctx.outputLatency*1000)+".";
    }
    function stop(){
        clearInterval(timer);
        if (preview){
            preview.source.stop();
            preview.volume.disconnect(preview.tap);
            preview=null;
        }
    }
    function test(event){
        stop();
        const instrument=Tracker.getCurrentInstrument(), sample=instrument?.sample;
        if (!sample?.length) {result.textContent="Select a non-empty sample first.";return;}
        if (Tracker.isPlaying()) {result.textContent="Stop playback first.";return;}
        Audio.checkState();
        const ctx=Audio.context;
        // Use the same live path as a key. Tap only this voice so other sounds
        // cannot trigger the meter. The test never enters a note in the song.
        const voice=instrument.play(undefined,428);
        const request=performance.now()-event.timeStamp;
        const tap=ctx.createAnalyser();
        tap.fftSize=2048;
        voice.volume.connect(tap);
        preview={source:voice.source,volume:voice.volume,tap};
        const lead=sampleLead(sample);
        const silence=lead.silent ? "silent sample" : "lead "+ms(1000*lead.frames/voice.sampleRate);
        const data=new Float32Array(tap.fftSize);
        const label="C-2 / "+silence+" / request "+ms(request);
        result.textContent=label+" / listening…";
        const finish=ctx.currentTime+Math.min(2.1,lead.frames/voice.sampleRate+0.25);
        voice.source.stop(finish);
        timer=setInterval(()=>{
            tap.getFloatTimeDomainData(data);
            const elapsed=performance.now()-event.timeStamp;
            const signal=data.some(x=>Math.abs(x)>0.00001);
            if (!signal && elapsed<2200) return;
            clearInterval(timer);
            result.textContent=label+(signal ? " / signal seen by "+ms(elapsed) : " / no signal within 2.2 s");
            refresh();
        },5);
    }
    button.onclick=test;
    $("reset").onclick=()=>{stop(); Input.resetKeyStats(); result.textContent="Counters reset.";refresh();};
    panel.ontoggle=()=>{if (panel.open) refresh(); else stop();};
    dialog.addEventListener("close",stop);
    return {
        open(){
            refresh();
            result.textContent="";
            dialog.showModal();
        },
        keyDown(e){
            if (!dialog.open || !panel.open || e.code!=="KeyZ" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
            e.preventDefault();
            if (!e.repeat) test(e);
        }
    };
}
