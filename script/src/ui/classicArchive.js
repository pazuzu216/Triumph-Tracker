import {gunzipSync} from "fflate";
import catalogueUrl from "./modarchive.dat?url";
import ProTracker from "../fileformats/protracker.js";
import Audio from "../audio.js";
import Tracker from "../tracker.js";
import {renderFrame} from "../audio/renderFrame.js";
import {SETTINGS} from "../enum.js";

export function classicArchive(disk,actions){
    const panel=document.createElement("dialog");
    panel.id="net";
    panel.innerHTML='<h2>The Mod Archive / MOD</h2>'+
        '<form><input id="net-query" aria-label="Title, artist or ID" placeholder="Title, artist or ID" maxlength="80" autocomplete="off"><button>Search</button></form>'+
        '<select id="net-list" size="8" aria-label="Modules"></select>'+
        '<div class="net-nav"><button id="net-prev">Prev</button><output></output><button id="net-next">Next</button></div>'+
        '<div id="net-status" role="status"></div>'+
        '<div class="net-buttons"><button id="net-preview">Preview</button><button id="net-load">Load</button><button id="net-copy">Copy to DH0</button><button id="net-extract">Extract</button><button id="net-stop">Stop</button><button id="net-close">Done</button></div>';
    disk.append(panel);
    const $=id=>panel.querySelector("#net-"+id);
    const query=$("query"), list=$("list"), pageSize=50;
    const message=text=>$("status").textContent=text;
    let catalogue, matches=[], page=0, selected, bytes, request, render, source;
    function stop(){
        request?.abort();
        render?.cancel();
        source?.stop();
        request=render=source=null;
        $("stop").disabled=true;
        $("preview").ariaPressed="false";
    }
    function select(){
        stop();
        selected=matches[page*pageSize+list.selectedIndex];
        bytes=null;
        for(const key of ["preview","load","copy","extract"]) $(key).disabled=!selected;
        message(selected?"#"+selected[0]+" / "+selected[1]+" / "+(selected[2]||"Unknown artist"):"No matches");
    }
    function show(n){
        page=n;
        const start=n*pageSize;
        list.replaceChildren(...matches.slice(start,start+pageSize).map(([id,title,artist])=>
            new Option((title||"Untitled")+" / "+(artist||"?")+" / #"+id,id)));
        list.selectedIndex=matches.length?0:-1;
        $("prev").disabled=!n;
        $("next").disabled=start+pageSize>=matches.length;
        panel.querySelector("output").textContent=matches.length?
            (start+1)+"-"+Math.min(matches.length,start+pageSize)+" / "+matches.length:"0";
        select();
    }
    function search(){
        const text=query.value.trim().toLowerCase();
        if(/^#?[1-9]\d{0,8}$/.test(text)){
            const id=Number(text.replace("#",""));
            matches=[catalogue.find(row=>row[0]===id)||[id,"Direct ID",""]];
            if(!text.startsWith("#")) matches.push(...catalogue.filter(([key,title,artist])=>
                key!==id && (title.includes(text)||artist.includes(text))));
        }else{
            const words=text.split(/\s+/);
            matches=text?catalogue.filter(([,title,artist])=>{
                const name=(title+" "+artist).toLowerCase();
                return words.every(word=>name.includes(word));
            }):catalogue;
        }
        show(0);
    }
    async function preview(buffer,signal){
        if(Tracker.isPlaying()) Tracker.stop();
        message("Rendering first pattern ...");
        render=renderFrame({buffer,bpm:125,speed:6,pt23Loops:SETTINGS.pt23Loops,
            selection:{position:0,first:0,last:63,left:0,right:3}});
        const {channels,rate}=await render.result;
        if(signal.aborted) return;
        render=null;
        const ctx=Audio.context;
        const node=source=ctx.createBufferSource();
        node.buffer=ctx.createBuffer(2,channels[0].length,rate);
        channels.forEach((data,i)=>node.buffer.copyToChannel(data,i));
        node.connect(ctx.destination);
        node.onended=()=>{if(source===node){source=null;stop();message("Preview finished");}};
        node.start();
        $("preview").ariaPressed="true";
        message("Playing first pattern / "+selected[1]);
    }
    async function run(key){
        stop();
        const [id,title]=selected;
        const name=(title.replace(/[^\w .-]/g,"_").replace(/\.mod$/i,"").trim()||"MA")+"-"+id+".mod";
        request=new AbortController();
        const {signal}=request;
        $("stop").disabled=false;
        try{
            if(key==="preview") Audio.checkState();
            if(!bytes){
                if(!navigator.onLine) throw Error("Offline / connect to download this MOD");
                message("Downloading #"+id+" ...");
                const response=await fetch("https://api.modarchive.org/downloads.php?moduleid="+id,
                    {signal,credentials:"omit",referrerPolicy:"no-referrer"});
                if(!response.ok) throw Error("Download failed / "+response.status);
                const data=await response.arrayBuffer();
                if(signal.aborted) return;
                if(data.byteLength<1084) throw Error("No MOD available for #"+id);
                ProTracker().samples(data,true);
                bytes=data;
            }
            if(key==="preview") return await preview(bytes,signal);
            $("stop").disabled=true;
            await actions[key](bytes,name);
            if(signal.aborted) return;
            if(!disk.open) panel.close();
            else message(key==="copy"?"Saved to DH0: "+name:"Ready / "+name);
        }catch(error){
            if(signal.aborted) return;
            stop();
            message(error instanceof TypeError?"Download failed / check connection":error.message);
        }
    }
    for(const key of ["preview","load","copy","extract"]) $(key).onclick=()=>run(key);
    $("stop").onclick=()=>{stop();message("Stopped");};
    $("close").onclick=()=>panel.close();
    panel.onclose=()=>{stop();bytes=null;};
    panel.oncancel=stop;
    panel.querySelector("form").onsubmit=e=>{e.preventDefault();search();};
    query.oninput=search;
    list.onchange=select;
    $("prev").onclick=()=>show(page-1);
    $("next").onclick=()=>show(page+1);
    return async()=>{
        if(!catalogue){
            const response=await fetch(catalogueUrl);
            if(!response.ok) throw Error("Catalogue unavailable");
            catalogue=JSON.parse(new TextDecoder().decode(gunzipSync(new Uint8Array(await response.arrayBuffer()))));
        }
        if(!disk.open || panel.open) return;
        search();
        panel.showModal();
        query.focus();
        query.select();
    };
}
