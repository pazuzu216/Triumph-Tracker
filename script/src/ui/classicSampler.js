import {ask} from "./requester.js";
import Settings from "../settings.js";
import Editor from "../editor.js";
import StateManager from "./stateManager.js";
import Tracker from "../tracker.js";
import Audio from "../audio.js";
import EventBus from "../eventBus.js";
import {EVENT,SETTINGS,NOTEPERIOD} from "../enum.js";
import {previewSource,markSampleDataChanged} from "../audio/sampleBuffer.js";
import {editAudio,sampleLoop,sampleLead,sampleFX,resampleAudio,offset9xx} from "../audio/sampleEdits.js";
import {ptAttackLength} from "../audio/ptOffset.js";
import "./classicSampler.css";

const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const hex=n=>n.toString(16).padStart(4,"0").toUpperCase();

export function classicSampler(root,status){
    const panel=root.querySelector("#sampler");
    const roll=root.querySelector(".roll");
    const $=selector=>panel.querySelector(selector);
    const canvas=$("canvas"), ctx=canvas.getContext("2d");
    const pan=$("#sample-pan"), head=$(".playhead");
    const left=$("#loop-in"), right=$("#loop-out"), band=$(".loop-band");
    const buttons=Object.fromEntries(Array.from(panel.querySelectorAll("[data-smp]"),b=>[b.dataset.smp,b]));
    let operation;
    const pages=[...panel.querySelectorAll(".sample-tools")];
    const pitch=$("#pitch-shift"),frequency=$("#ref-hz");
    const tuneNote=$("#tune-note"),level=$("#tune-level"),selfPos=$("#self-pos");
    for(const {name,period} of Object.values(NOTEPERIOD)) tuneNote.add(new Option(name,Audio.getSampleRateForPeriod(period)/32));
    tuneNote.selectedIndex=12;
    for(let i=0;i<=64;i++){
        level.add(new Option(hex(i).slice(-2),i));
        $("#self-mod").add(new Option(i||"Off",i));
    }
    level.value=16;
    tuneNote.onchange=()=>{if(tone) tone.frequency.value=+tuneNote.value;};
    level.onchange=()=>{if(tone) toneGain.gain.value=level.value/256;};
    selfPos.oninput=()=>position.value=selfPos.value;
    let toneGain,tone,seam=false,pencil=false;
    for(let i=-12;i<=12;i++) if(i) pitch.add(new Option((i>0?"+":"")+i+" st",i));
    pitch.value="12";
    for(const hz of [4000,6000,8000,8287,11025,16000,16574,22050,32000,44100])
        pitch.add(new Option(hz+" Hz","hz"+hz));
    const ratio=()=>pitch.value.startsWith("hz")?
        Number(pitch.value.slice(2))/(sample.originalSampleRate||8287):2**(-Number(pitch.value)/12);
    pitch.onchange=()=>{pitch.blur();draw();};
    frequency.onchange=()=>{frequency.blur();if(tone) tone.frequency.value=+frequency.value;};
    for(const id of ["#amp-from","#amp-to"]){
        for(let i=0;i<=200;i++) $(id).add(new Option(i,i));
        $(id).value="100";
    }
    for(const id of ["#mix-a","#mix-b","#mix-dest"]){
        for(let i=1;i<=31;i++) $(id).add(new Option(hex(i).slice(-2),i));
    }
    const position=$("#pt-pos");
    position.oncontextmenu=e=>{e.preventDefault();position.value="0000";};
    selfPos.onkeydown=position.onkeydown=e=>{
        e.stopPropagation();
        if(e.key==="Enter" || e.key==="Escape") e.target.blur();
    };
    function page(index){
        if(index===5) selfPos.value=position.value;
        if(index===3){
            const slot=Tracker.getCurrentInstrumentIndex();
            $("#mix-a").value=slot;
            $("#mix-b").value=slot===31?1:slot+1;
            const free=Tracker.getInstruments().findIndex((s,i)=>i>0 && i<=31 && !s?.sample.length);
            $("#mix-dest").value=free>0?free:slot;
        }
        stop();
        seam=false;
        pages.forEach((p,i)=>p.hidden=index!==i);
        pencil=false;
        buttons.bank.textContent="Bank";
        buttons.tools.textContent=["Tools >","Loop >","Vol >","PT >","More >","Main >"][index];
        draw();
    }
    function tune(pt=false){
        if(tone) return stopTone();
        Audio.checkState();
        const ctx=Audio.context,gain=ctx.createGain();
        toneGain=gain;
        gain.gain.value=pt?level.value/256:.06;
        tone=ctx.createOscillator();
        tone.frequency.value=pt?+tuneNote.value:+frequency.value;
        tone.connect(gain).connect(ctx.destination);
        tone.start();
        buttons.tuneNote.ariaPressed=buttons.tone.ariaPressed="true";
    }
    function stopTone(){
        if(tone){tone.stop();tone=null;}
        buttons.tuneNote.ariaPressed=buttons.tone.ariaPressed="false";
    }
    window.addEventListener("blur",stopTone);
    function showSeam(w,h,loop){
        const side=Math.min(64,loop.length);
        ctx.fillStyle="#050515";
        ctx.fillRect(0,0,w,h);
        ctx.fillStyle="#525276";
        ctx.fillRect(0,h/2,w,1);
        ctx.fillStyle="#46ee97";
        ctx.fillRect(w/2,0,1,h);
        ctx.font="16px monospace";
        ctx.fillText("END "+hex(loop.start+loop.length),6,18);
        ctx.fillText("START "+hex(loop.start),w/2+6,18);
        ctx.beginPath();
        for(let i=-side;i<side;i++){
            const index=loop.start+(i<0?loop.length+i:i);
            ctx.lineTo((i+side+.5)*w/(2*side),h*(.5-.41*sample.data[index]));
        }
        ctx.strokeStyle="#ffeb3f";
        ctx.stroke();
        left.hidden=right.hidden=band.hidden=head.hidden=true;
    }
    let sample,history,clipboard=[],start=0,end=0,offset=0,span=0,drag,preview;
    const active=()=>!panel.hidden;
    const percent=n=>(n-offset)*100/Math.max(1,span);
    const point=e=>{
        const rect=canvas.getBoundingClientRect();
        return clamp(Math.round(offset+span*(e.clientX-rect.left)/rect.width),0,sample.length);
    };
    function showAll(){
        offset=0;
        span=sample.length;
    }
    function updateLead(){
        const lead=sampleLead(sample);
        const rate=Audio.getSampleRateForPeriod(Audio.getFineTuneForPeriod(428,sample.finetune));
        const output=$("#sample-lead");
        output.textContent=!sample.length ? "Empty" : lead.silent ? "Silent" :
            "Lead "+Math.round(1000*lead.frames/rate)+" ms";
        output.title=lead.frames+" silent frames at the start. Time shown at C-2.";
        buttons.silence.disabled=!lead.removable;
    }
    function refresh(force=false){
        if (!active() && !force) return;
        const current=Tracker.getCurrentInstrument()?.sample;
        if (!current) return close();
        if (sample!==current || history?.revision!==current.dataRevision || history?.data!==current.data){
            stop();
            sample=current;
            selfPos.value=position.value="0000";
            seam=false;
            history={revision:sample.dataRevision,data:sample.data};
            start=end=0;
            drag=null;
            showAll();
        }
        updateLead();
        draw();
    }
    function draw(){
        if (!sample || !active()) return;
        const w=canvas.clientWidth,h=canvas.clientHeight;
        if (!w || !h) return;
        if (canvas.width!==w || canvas.height!==h){canvas.width=w;canvas.height=h;}
        ctx.fillStyle="#050515";
        ctx.fillRect(0,0,w,h);
        ctx.fillStyle="#33337e";
        ctx.fillRect(percent(start)*w/100,0,(percent(end)-percent(start))*w/100,h);
        ctx.fillStyle="#30305a";
        for(let i=1;i<16;i++) ctx.fillRect(Math.round(i*w/16),0,1,h);
        for(let i=1;i<8;i++) ctx.fillRect(0,Math.round(i*h/8),w,1);
        ctx.fillStyle="#8181b5";
        ctx.fillRect(0,h>>1,w,1);
        // Draw the whole min/max envelope of each pixel, including short transients.
        const y=v=>Math.round(h*(.5-.46*v));
        ctx.fillStyle="#ffeb3f";
        const waveform=drag?.ink||sample.data;
        let last=y(waveform[offset]||0);
        for (let x=0;x<w && span;x++){
            const a=offset+Math.floor(x*span/w);
            const b=offset+Math.floor((x+1)*span/w);
            let low=waveform[a],high=low;
            for (let i=a+1;i<b;i++){
                low=Math.min(low,waveform[i]);
                high=Math.max(high,waveform[i]);
            }
            const top=Math.min(last,y(high));
            ctx.fillRect(x,top,1,Math.max(last,y(low))-top+1);
            last=y(waveform[Math.max(a,b-1)]);
        }
        if (start===end && span){
            ctx.fillStyle="white";
            ctx.fillRect(Math.min(w-1,percent(start)*w/100),0,1,h);
        }
        const loop=drag?.loop || sample.loop;
        const l=percent(loop.start),r=percent(loop.start+loop.length);
        left.hidden=!loop.enabled || l<0 || l>100;
        right.hidden=!loop.enabled || r<0 || r>100;
        left.style.left=l+"%";
        right.style.left=r+"%";
        band.hidden=!loop.enabled;
        band.style.left=clamp(l,0,100)+"%";
        band.style.width=(clamp(r,0,100)-clamp(l,0,100))+"%";
        $("#range-start").textContent=hex(start);
        $("#range-end").textContent=hex(end);
        $("#range-size").textContent=hex(end-start);
        $("#zoom-factor").textContent=(span ? Math.round(sample.length/span*10)/10 : 1)+"x";
        pan.max=sample.length-span;
        pan.value=offset;
        pan.disabled=span===sample.length;
        pan.style.setProperty("--thumb","max(25px,"+(span?span*100/sample.length:100)+"%)");
        $("#empty-sample").hidden=!!sample.length;
        for (const id of ["play","all","reverse","normalize"]) buttons[id].disabled=!span;
        for (const id of ["cut","copy","trim","range"]) buttons[id].disabled=start===end;
        buttons.paste.disabled=!clipboard.length;
        buttons.loop.disabled=((end&~1)-(start&~1))<4;
        buttons.unloop.disabled=!sample.loop.enabled;
        buttons.selfMode.textContent=buttons.mixMode.textContent=SETTINGS.clipMix?"Mix C":"Mix H";
        buttons.ptRange.disabled=start===end;
        buttons.moreUndo.disabled=buttons.ptUndo.disabled=buttons.volUndo.disabled=buttons.undo.disabled=!StateManager.canUndo();
        buttons.moreRedo.disabled=buttons.ptRedo.disabled=buttons.volRedo.disabled=!StateManager.canRedo();
        buttons.amplify.disabled=buttons.display.disabled=buttons.visible.disabled=!span;
        buttons.redo.disabled=!StateManager.canRedo();
        buttons.zoom.disabled=span<=4;
        buttons.out.disabled=buttons.show.disabled=span===sample.length;
        if(!loop.enabled) seam=false;
        buttons.join.ariaPressed=String(seam);
        if(seam){
            showSeam(w,h,loop);
            pan.disabled=true;
        }
        if(!pages[1].hidden){
            const size=Math.round(sample.length*ratio()/2)*2;
            $("#res-size").textContent=size>131070?"Too big":size+" B";
            $("#res-size").title="From "+(sample.originalSampleRate||8287)+" Hz to "+Math.round((sample.originalSampleRate||8287)*ratio())+" Hz";
            buttons.resample.disabled=size<2||size>131070;
            for(const id of ["echo","mix","fadein","fadeout","boost","filter","crossfade","audition","fxall"]) buttons[id].disabled=!sample.length;
            buttons.playfx.disabled=start===end;
            buttons.fxundo.disabled=buttons.undo.disabled;
            buttons.fxredo.disabled=buttons.redo.disabled;
        }
        if(!pages[2].hidden){
            const off=offset9xx(start,sample.length);
            const limit=ptAttackLength(sample.length,loop);
            const outside=off.byte>=limit || start>=limit && limit<sample.length;
            $("#offset-code").textContent=outside?"---":off.code;
            $("#offset-byte").textContent="$"+hex(off.byte);
            buttons.prev9.disabled=!off.step;
            buttons.next9.disabled=off.step===255||off.byte+256>=limit;
            buttons.hear9.disabled=outside;
            buttons.put9.disabled=!off.step||outside;
            buttons.leftminus.disabled=!loop.enabled||loop.start<2;
            buttons.rightplus.disabled=!loop.enabled||loop.start+loop.length+2>sample.length;
            buttons.leftplus.disabled=buttons.rightminus.disabled=!loop.enabled||loop.length<=4;
            buttons.use.disabled=buttons.loop.disabled;
            buttons.join.disabled=buttons.blend.disabled=buttons.listenloop.disabled=!loop.enabled;
            buttons.loopundo.disabled=buttons.undo.disabled;
            buttons.loopredo.disabled=buttons.redo.disabled;
        }
    }
    function zoom(size,center){
        span=clamp(Math.round(size),Math.min(4,sample.length),sample.length);
        offset=clamp(Math.round(center-span/2),0,sample.length-span);
        draw();
    }
    pan.oninput=()=>{offset=Number(pan.value);draw();};
    canvas.onwheel=e=>{
        e.preventDefault();
        if(seam) return;
        zoom(e.deltaY>0?span*2:span/2,point(e));
    };
    const view=$(".wave-view");
    root.addEventListener("drawsample",()=>{
        if(!active() || !sample.length) return;
        page(0);
        pencil=true;
        buttons.bank.textContent="Done";
        status("Draw wave / Done to exit");
    });
    function stroke(e){
        const rect=canvas.getBoundingClientRect();
        const at=clamp(point(e),offset,offset+span-1);
        const value=clamp(Math.round((.5-(e.clientY-rect.top)/rect.height)*128/.46),-128,127);
        const n=Math.abs(at-drag.anchor);
        for(let i=0;i<=n;i++){
            drag.ink[at+Math.sign(drag.anchor-at)*i]=Math.round(value+((drag.value??value)-value)*i/(n||1))/128;
        }
        drag.anchor=at;
        drag.value=value;
    }
    view.onpointerdown=e=>{
        if (drag || seam || !sample.length || e.button!==0) return;
        e.preventDefault();
        view.setPointerCapture(e.pointerId);
        const anchor=point(e);
        const marker=e.target.closest(".marker");
        drag={id:e.pointerId,anchor,marker};
        if(pencil){stop();drag.marker=null;drag.anchor=Math.min(anchor,offset+span-1);drag.ink=Array.from(sample.data);stroke(e);}
        else if (marker) drag.loop={...sample.loop};
        else {start=end=anchor;selfPos.value=position.value=hex(anchor);}
        draw();
    };
    view.onpointermove=e=>{
        if (drag?.id!==e.pointerId) return;
        const at=point(e);
        if(drag.ink) stroke(e);
        else if (drag.marker){
            const a=sample.loop.start,b=a+sample.loop.length;
            const delta=at-drag.anchor;
            drag.loop=drag.marker===left ? sampleLoop(clamp(a+delta,0,b-4),b)
                : sampleLoop(a,clamp(b+delta,a+4,sample.length));
        } else {
            start=Math.min(drag.anchor,at);
            end=Math.max(drag.anchor,at);
        }
        draw();
    };
    view.onpointerup=e=>{
        if (drag?.id!==e.pointerId) return;
        view.onpointermove(e);
        const {loop,ink}=drag;
        drag=null;
        if(ink) return commit({...snapshot(),data:ink},"Draw");
        if (loop) changeLoop(loop);
    };
    view.onlostpointercapture=()=>{drag=null;draw();};

    function snapshot(){
        return {data:sample.data,originalSampleRate:sample.originalSampleRate,loop:{...sample.loop},start,end,offset,span};
    }
    function apply(state){
        stop();
        const changed=sample.data!==state.data;
        sample.data=state.data;
        if(state.originalSampleRate!==undefined) sample.originalSampleRate=state.originalSampleRate;
        sample.length=sample.data.length;
        sample.loop={...state.loop};
        if (changed) markSampleDataChanged(sample);
        history.data=sample.data;
        history.revision=sample.dataRevision;
        start=state.start;
        end=state.end;
        if (state.span!==undefined) {offset=state.offset;span=state.span;}
        else if (span>sample.length || !span || offset+span>sample.length || start<offset || end>offset+span) showAll();
        EventBus.trigger(EVENT.instrumentChange,Tracker.getCurrentInstrumentIndex());
        draw();
    }
    StateManager.subscribe(draw);
    function commit(state,name=operation||"Sample edit"){
        const before=snapshot(),instrument=Tracker.getCurrentInstrumentIndex();
        apply(state);
        if(before.data===sample.data && before.loop.enabled===sample.loop.enabled &&
            before.loop.start===sample.loop.start && before.loop.length===sample.loop.length &&
            before.originalSampleRate===sample.originalSampleRate)return;
        StateManager.value(before,snapshot(),s=>{
            refresh(true);
            apply(s);
        },name,{instrument});
        draw();
    }
    root.addEventListener("loopfinder",e=>{
        const current=Tracker.getCurrentInstrument().sample;
        if(active())stop();
        const range=active()&&sample===current&&end>start?[start,end]:[0,current.length];
        Object.assign(e.detail,{range,use:loop=>{
            if(current!==Tracker.getCurrentInstrument().sample)throw Error("Select sample again");
            refresh(true);
            changeLoop(loop);
        }});
    });
    function changeLoop(loop){
        if (loop.enabled===sample.loop.enabled && loop.start===sample.loop.start && loop.length===sample.loop.length) return;
        commit({...snapshot(),loop},"Loop");
    }
    root.addEventListener("sampleprocess",({detail})=>{
        if(!active() || !sample) return;
        if(detail.swap){
            if(!clipboard.length) return detail.error="Copy a sample range first";
            if(clipboard.length>131070) return detail.error="Buffer exceeds MOD limit";
            const data=clipboard;
            clipboard=Array.from(sample.data);
            commit({data,loop:sampleLoop(0,0),start:0,end:data.length,span:data.length,offset:0});
        }else{
            if(!sample.length || !detail.speed) return detail.error="Choose a sample and modulation speed";
            // Variable read rate in 1/2048 steps, with a 64-phase sine LFO.
            let pos=0;
            const data=Array.from({length:sample.length},(_,i)=>{
                const value=sample.data[Math.min(sample.length-1,Math.floor(pos/2048))];
                const phase=Math.floor((i+1)*detail.speed/4096)%64;
                pos+=2048+Math.trunc(63.99*Math.sin(phase*Math.PI/32));
                return value;
            });
            commit({...snapshot(),data});
        }
    });
    async function edit(action){
        if (action==="cut" && end-start===sample.length && !await ask("Sampler", "Cut", "Cut the entire sample?")) return;
        if (action==="cut" || action==="copy") clipboard=Array.from(sample.data.slice(start,end));
        if (action==="copy"){status("Range copied");draw();return;}
        const state=editAudio(sample,action,start,end,clipboard);
        if (!state) return status("Silent range");
        commit(state);
    }

    function stop(keepTone=false){
        if(!keepTone) stopTone();
        buttons.listenloop.ariaPressed="false";
        if (preview){
            preview.source.stop();
            preview=null;
        }
        head.hidden=true;
        buttons.play.ariaPressed=buttons.range.ariaPressed="false";
    }
    function play(range,mode="normal"){
        stop(true);
        if(!sample.length) return;
        Audio.checkState();
        const context=Audio.context;
        const rate=Audio.getSampleRateForPeriod(Audio.getFineTuneForPeriod(428,sample.finetune));
        const source=previewSource(context,sample,rate,!range,mode!=="loop");
        const loop=sample.loop;
        const first=mode==="display"?offset:mode==="offset"?offset9xx(start,sample.length).byte:mode==="loop"?loop.start:range?start:0;
        buttons.listenloop.ariaPressed=String(mode==="loop");
        const time=context.currentTime;
        preview={source,mode};
        source.onended=()=>{if (preview?.source===source) stop(true);};
        if (range) source.start(time,first/context.sampleRate,(mode==="display"?span:end-first)/context.sampleRate);
        else source.start(time,first/context.sampleRate);
        buttons[range?"range":"play"].ariaPressed="true";
        function tick(){
            if (preview?.source!==source) return;
            let cursor=first+(context.currentTime-time)*rate;
            const firstEnd=source.buffer.length>sample.data.length ? sample.data.length : loop.start+loop.length;
            if (source.loop && cursor>=firstEnd) cursor=loop.start+(cursor-firstEnd)%loop.length;
            head.hidden=seam || cursor<offset || cursor>offset+span;
            head.style.left=percent(cursor)+"%";
            requestAnimationFrame(tick);
        }
        tick();
    }
    function close(){
        page(0);
        panel.hidden=true;
        roll.hidden=false;
        drag=null;
        root.querySelector('[data-do="sampler"]').ariaPressed="false";
    }
    function open(){
        if (active()) return close();
        roll.hidden=true;
        panel.hidden=false;
        root.querySelector('[data-do="sampler"]').ariaPressed="true";
        refresh();
        panel.scrollIntoView({block:"nearest"});
    }
    function adjustLoop(leftDelta,rightDelta){
        const {start:a,length}=sample.loop;
        const resume=preview?.mode==="loop";
        changeLoop(sampleLoop(a+leftDelta,a+length+rightDelta));
        if(resume) play(false,"loop");
    }
    function jump(step){
        seam=false;
        const limit=ptAttackLength(sample.length,sample.loop);
        const target=Math.min(offset9xx(start,sample.length).byte+step*256,offset9xx(limit,limit).byte);
        start=end=target;
        zoom(span,target);
    }
    async function putOffset(){
        const {step,code}=offset9xx(start,sample.length);
        if(!step) return status("900 reuses previous offset");
        if(Tracker.isPlaying()) return status("Stop playback first");
        const ch=Editor.getCurrentTrack(),row=Tracker.getCurrentPatternPos();
        const note=Tracker.getCurrentPatternData()[row][ch];
        const pattern=Tracker.getCurrentPattern();
        if(!await ask("Sampler", "Write", "Write "+code+" to pattern "+pattern+", row "+row+", CH "+(ch+1)+"?"+
            (note.effect||note.param?" Replace existing effect.":"")+
            (!note.period?" No note on this row.":"")+
            (note.instrument && note.instrument!==Tracker.getCurrentInstrumentIndex()?" Different instrument.":""))) return;
        const action=StateManager.createNoteUndo(pattern,ch,row,note);
        note.effect=9;
        note.param=step;
        action.data[0].to=note.duplicate();
        StateManager.registerEdit(action);
        EventBus.trigger(EVENT.patternChange,pattern);
        close();
        status("Set "+code+" / Ctrl+Z to undo");
    }
    async function resample(){
        const next=resampleAudio(sample,ratio());
        if(!await ask("Sampler", "Resample", "Resample "+(sample.originalSampleRate||8287)+" Hz to "+next.originalSampleRate+
            " Hz? Entire sound from "+sample.length+" to "+next.data.length+
            " bytes. Existing 9xx commands stay unchanged."+(next.data.length>65534?" Extended MOD size.":""))) return;
        commit(next);
        status(next.data.length+" bytes / "+next.originalSampleRate+" Hz");
    }
    function extend(length){
        refresh(true);
        if(length<=sample.length) return status("Extend only / use Trim to shorten");
        const data=Array.from({length},(_,i)=>i<sample.length?sample.data[i]:0);
        commit({...snapshot(),data,offset:0,span:length});
        status("Extended / Undo in Sampler");
    }
    function amplify(){
        const a=+$("#amp-from").value,b=+$("#amp-to").value;
        const first=start===end?0:start,last=start===end?sample.length:end;
        const data=Array.from(sample.data);
        for(let i=first;i<last;i++){
            const gain=a+(b-a)*(i-first)/Math.max(1,last-first-1);
            data[i]=clamp(Math.round(data[i]*gain*1.28),-128,127)/128;
        }
        commit({...snapshot(),data});
    }
    async function combine(){
        const a=Tracker.getInstrument(+$("#mix-a").value)?.sample;
        const b=Tracker.getInstrument(+$("#mix-b").value)?.sample;
        if(Tracker.isPlaying()) return status("Stop playback first");
        if(!a?.length || !b?.length) return status("Select two non-empty samples");
        const dest=+$("#mix-dest").value;
        if(Tracker.getInstrument(dest)?.sample.length && !await ask("Sampler", "Replace", "Replace sample "+hex(dest)+"?")) return;
        const length=Math.max(a.length,b.length);
        if(length>131070) return status("Mix exceeds MOD limit");
        const data=Array.from({length},(_,i)=>clamp(Math.round(((a.data[i]||0)+(b.data[i]||0))*(SETTINGS.clipMix?128:64)),-128,127)/128);
        Tracker.setCurrentInstrumentIndex(dest);
        refresh();
        commit({data,originalSampleRate:0,loop:sampleLoop(0,0),start:0,end:length,span:length,offset:0});
        status("Mixed into "+hex(dest));
    }
    function bytePos(){
        if(!/^[0-9a-f]{1,5}$/i.test(position.value)) throw Error("Enter hex POS");
        return parseInt(position.value,16);
    }
    function byteScale(factor){
        const length=Math.floor(sample.length*factor)&~1;
        if(length<2 || length>131070) throw Error("Outside MOD sample limits");
        const data=Array.from({length},(_,i)=>sample.data[Math.floor(i/factor)]);
        const loop=sample.loop;
        commit({data,loop:loop.enabled?sampleLoop(loop.start*factor,Math.min(length,(loop.start+loop.length)*factor)):sampleLoop(0,0),
            start:0,end:length,offset:0,span:length});
    }
    function selfMix(){
        const shift=bytePos(),speed=+$("#self-mod").value;
        if(shift>=sample.length) throw Error("POS outside sample");
        const data=Array.from(sample.data);
        let pos=0;
        for(let i=shift;i<data.length;i++){
            const second=sample.data[Math.floor(pos/2048)]||0;
            data[i]=clamp(Math.trunc((data[i]+second)*(SETTINGS.clipMix?128:64)),-128,127)/128;
            const phase=Math.floor((i-shift+1)*speed/4096)%64;
            pos+=2048+Math.trunc(63.99*Math.sin(phase*Math.PI/32));
        }
        commit({...snapshot(),data});
    }
    function edge(at){
        start=end=at;
        offset=at?sample.length-span:0;
        position.value=selfPos.value=hex(at);
        draw();
    }
    const commands={
        tuneNote:()=>tune(true),ptUp:()=>byteScale(.5),ptDown:()=>byteScale(2),
        beg:()=>edge(0),end:()=>edge(sample.length),selfMix,selfMode:()=>commands.mixMode(),
        moreUndo:()=>commands.undo(),moreRedo:()=>commands.redo(),morePlay:()=>play(false),moreStop:stop,
        moreBack:()=>page(4),moreMain:()=>page(0),moreExit:close,
        cutBeg:()=>{
            const n=bytePos();
            if(!n || n>=sample.length) return status("POS must be inside sample");
            commit(editAudio(sample,"trim",n,sample.length,[]));
            position.value="0000";
        },
        ptEcho:()=>commit(sampleFX(sample,"ptEcho",start,end,[],{pos:bytePos(),clipMix:SETTINGS.clipMix})),
        ptBoost:()=>commit(sampleFX(sample,"ptBoost",start,end)),
        ptFade:()=>commit(sampleFX(sample,"ptFade",start,end)),
        mixMode:()=>{
            SETTINGS.clipMix=!SETTINGS.clipMix;
            Settings.saveSettings();
            draw();
            status(SETTINGS.clipMix?"Clip / Mix, PT Echo, Chord":"Halve / Mix, PT Echo, Chord");
        },
        posMinus:()=>{position.value=hex(clamp(bytePos()-1,0,sample.length));},
        posPlus:()=>{position.value=hex(clamp(bytePos()+1,0,sample.length));},
        posZero:()=>{position.value="0000";},ptExit:close,
        ptUndo:()=>commands.undo(),ptRedo:()=>commands.redo(),ptBack:()=>page(0),
        ptPlay:()=>play(false),ptStop:stop,ptAll:()=>commands.all(),ptRange:()=>play(true),ptVol:()=>page(3),ptFX:()=>page(1),
        display:()=>play(true,"display"),visible:()=>{start=offset;end=offset+span;draw();},
        volumeStop:stop,whole:()=>commands.all(),amplify,combine,volBack:()=>page(0),
        volUndo:()=>commands.undo(),volRedo:()=>commands.redo(),volExit:close,
        bank:()=>{
            stop();
            if(pencil){pencil=false;buttons.bank.textContent="Bank";return;}
            root.dispatchEvent(new Event("samplebank"));
        },
        capture:()=>{stop();root.dispatchEvent(new Event("samplecapture"));},
        tools:()=>page((pages.findIndex(p=>!p.hidden)+1)%pages.length),
        main:()=>page(0),return:()=>page(0),effects:()=>page(1),seams:()=>page(2),
        tone:tune,audition:()=>play(false),halt:stop,playfx:()=>play(true),fxall:()=>commands.all(),
        resample,
        fxundo:()=>commands.undo(),fxredo:()=>commands.redo(),
        loopundo:()=>commands.undo(),loopredo:()=>commands.redo(),
        assist:()=>root.dispatchEvent(new CustomEvent("musician",{detail:{name:"Tune Assist"}})),
        finder:()=>root.dispatchEvent(new CustomEvent("musician",{detail:{name:"Loop Finder"}})),
        join:()=>{seam=!seam;draw();},listenloop:()=>play(false,"loop"),loopstop:stop,
        leftminus:()=>adjustLoop(-2,0),leftplus:()=>adjustLoop(2,0),
        rightminus:()=>adjustLoop(0,-2),rightplus:()=>adjustLoop(0,2),
        prev9:()=>jump(-1),next9:()=>jump(1),hear9:()=>play(false,"offset"),put9:putOffset,
        full:()=>{seam=false;commands.show();},use:()=>commands.loop(),
        blend:()=>commit(sampleFX(sample,"crossfade",sample.loop.start,sample.loop.start+sample.loop.length)),

        silence:()=>{
            const {removable}=sampleLead(sample);
            if (!removable) return;
            commit(editAudio(sample,"trim",removable,sample.length,[]));
            status("Trimmed "+removable+" bytes");
        },
        all:()=>{start=0;end=sample.length;draw();},
        play:()=>play(false),range:()=>play(true),stop,exit:close,
        zoom:()=>{
            const marked=end>start && end-start<span;
            zoom(marked?end-start:span/2,marked?(start+end)/2:offset+span/2);
        },
        out:()=>zoom(span*2,offset+span/2),
        show:()=>{showAll();draw();},
        loop:()=>changeLoop(sampleLoop(start,end)),
        unloop:()=>changeLoop(sampleLoop(0,0)),
        undo:()=>EventBus.trigger(EVENT.commandUndo),
        redo:()=>EventBus.trigger(EVENT.commandRedo)
    };
    for (const [id,button] of Object.entries(buttons)){
        button.onclick=async()=>{
            if (drag) return;
            try {
                operation=button.textContent.trim();
                if (commands[id]) await commands[id]();
                else if(["echo","mix","fadein","fadeout","boost","filter","crossfade"].includes(id))
                    commit(sampleFX(sample,id,start,end,clipboard,SETTINGS));
                else await edit(id);
            } catch(error){status(error.message);}
            operation=null;
            if(document.activeElement===button)button.blur();
        };
    }
    function shortcut(e){
        if (!active()) return false;
        if(SETTINGS.amigaKeys && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && ["F3","F4","F5"].includes(e.code)){
            e.preventDefault();
            if(!e.repeat) buttons[{F3:"cut",F4:"copy",F5:"paste"}[e.code]].click();
            return true;
        }
        if((e.target===pitch || e.target===frequency || pages[5].contains(e.target) && e.target.tagName==="SELECT") && !["Space","Escape"].includes(e.code)) return true;
        if (e.target===pan && e.code.startsWith("Arrow")) return true;
        const id=e.ctrlKey || e.metaKey ? {KeyA:"all",KeyC:"copy",KeyV:"paste",KeyX:"cut",
            KeyZ:e.shiftKey?"redo":"undo",KeyY:"redo"}[e.code] :
            {Escape:"exit",Space:preview||tone?"stop":end>start?"range":"play",Delete:"cut"}[e.code];
        if (!id) return false;
        e.preventDefault();
        if (!e.repeat) buttons[id].click();
        return true;
    }
    for (const event of [EVENT.instrumentChange,EVENT.songLoaded,EVENT.samplePropertyChange]){
        EventBus.on(event,()=>{
            if (active()){
                const keepTone=event===EVENT.instrumentChange && sample===Tracker.getCurrentInstrument()?.sample;
                stop(keepTone);
                refresh();
            }
        });
    }
    new ResizeObserver(draw).observe(canvas);
    return {active,open,close,stop,shortcut,changeLoop,extend};
}
