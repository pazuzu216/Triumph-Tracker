import {SETTINGS} from "../enum.js";
// Run an offline render with its own instance of the tracker and audio graph.
export function renderFrame(options,progress=()=>{}){
    const frame=document.createElement("iframe");
    frame.hidden=true;
    frame.dataset.wavRenderer="";
    // An older installed worker may still serve its own copy of dev.html.
    frame.src=new URL(location.pathname.endsWith("/latest.html")?"latest.html":"dev.html",location.href);
    let cancel;
    const result=new Promise((resolve,reject)=>{
        cancel=()=>{
            frame.remove();
            reject(new DOMException("Render cancelled","AbortError"));
        };
        frame.onload=()=>{
            const render=frame.contentWindow?.renderSong;
            if (!render) return reject(new Error("Audio renderer unavailable."));
            resolve(render({vblank:SETTINGS.vblank,amigaFilter:SETTINGS.amigaFilter,...options},progress));
        };
        document.body.append(frame);
    });
    return {result:result.finally(()=>frame.remove()),cancel};
}
