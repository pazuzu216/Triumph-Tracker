import {renderFrame} from "./renderFrame.js";
import {SETTINGS} from "../enum.js";

// Dedicated clock: pausing a preview never suspends the editor.
export function livePreview(buffer,timing,from,progress,ended){
    const ctx=new AudioContext();
    let stopped=false;
    const task=renderFrame({buffer,...timing,from,liveContext:ctx,stereo:SETTINGS.stereoSeparation,
        pt23Loops:SETTINGS.pt23Loops},progress);
    function stop(){
        if(stopped)return;
        stopped=true;
        task.cancel();
        ctx.close();
    }
    ctx.resume().catch(e=>{if(!stopped){stop();progress(e.message);}});
    task.result.then(()=>{
        if(!stopped){stop();ended();}
    },e=>{if(!stopped){stop();progress(e.message);}});
    return {stop,pause:async()=>{
        if(stopped)return;
        if(ctx.state==="running"){await ctx.suspend();progress("Paused");}
        else {await ctx.resume();progress("Playing / resumed");}
    }};
}
