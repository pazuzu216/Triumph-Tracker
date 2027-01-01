import {watchRequests, requests} from "./requester.mjs";
import {palModule} from "./pal.mjs";
import {test, before, after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {chromium} from "playwright";
import {preview} from "vite";

let server, browser;
before(async()=>{
    server = await preview({build:{outDir:process.env.COMPOSER_BUILD||"server"},preview:{open:false,port:0}});
    browser = await chromium.launch({args:["--disable-gpu","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream"]});
});
after(async()=>{
    await browser?.close();
    server?.httpServer.close();
});

async function setup(t, touch=false) {
    const context = await browser.newContext({hasTouch:touch,viewport:touch ?
        {width:390,height:760} : {width:1152,height:720}});
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(30000);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await watchRequests(page);
    t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});
    await page.goto(server.resolvedUrls.local[0]);
    await page.waitForSelector("#classic");
    return page;
}
async function download(page,selector){
    const pending=page.waitForEvent("download");
    await page.click(selector);
    return readFileSync(await (await pending).path());
}

test("Keyboard and touch trigger immediately and release looped MOD voices",async t=>{
    const p=await setup(t,true);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    await p.selectOption("#sample-slot","3");
    await p.evaluate(()=>{
        const proto=AudioBufferSourceNode.prototype;
        const start=proto.start;
        window.voices=[];
        proto.start=function(time,...args){
            const voice={delay:time-this.context.currentTime,loop:this.loop,ended:false};
            window.voices.push(voice);
            this.addEventListener("ended",()=>voice.ended=true);
            return start.call(this,time,...args);
        };
    });
    await p.keyboard.down("z");
    await p.waitForFunction(()=>window.voices.length===1);
    await p.keyboard.up("z");
    await p.keyboard.press("Space");
    await p.keyboard.press("z");
    await p.tap(".keys button:first-child");
    await p.waitForFunction(()=>window.voices.length===3 && window.voices.every(v=>v.ended));
    assert.ok(await p.evaluate(()=>window.voices.every(v=>v.loop && v.delay<=0.001)));
    await p.click("[data-do=help]");
    assert.match(await p.textContent("#audio-timing"),/request: \d+ ms/);
});

async function loopPiano(t){
    const p=await setup(t,true);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    await p.selectOption("#sample-slot","3");
    await p.keyboard.press("F1");
    await p.evaluate(()=>{
        const proto=AudioBufferSourceNode.prototype, start=proto.start;
        window.attacks=[];
        proto.start=function(time,...args){
            if (this.loop && this.buffer?.length===64){
                const hit={rate:this.playbackRate.value,delay:time-this.context.currentTime,ended:false};
                window.attacks.push(hit);
                this.addEventListener("ended",()=>hit.ended=true);
            }
            return start.call(this,time,...args);
        };
    });
    return p;
}

test("A held physical key keeps its original octave, even across a lost keyup",async t=>{
    const p=await loopPiano(t);
    const k=p.keyboard;
    await k.down("z");
    await k.down("z"); // autorepeat
    await k.press("F2");
    await k.down("x");
    await k.up("z");
    await k.press("F1");
    await k.press("z");
    assert.equal(await p.evaluate(()=>attacks.length),3);
    await p.waitForFunction(()=>attacks[0].ended && attacks[2].ended);
    assert.equal(await p.evaluate(()=>attacks[1].ended),false);
    await p.evaluate(()=>window.dispatchEvent(new Event("blur")));
    await p.waitForFunction(()=>attacks[1].ended);
    await k.up("x");
    await k.down("z");
    await p.evaluate(()=>window.dispatchEvent(new Event("blur")));
    await p.waitForFunction(()=>attacks[3].ended);
    await k.up("z");
    await k.press("z");
    await p.waitForFunction(()=>attacks.length===5 && attacks.every(a=>a.ended));
});

test("Two keys with the same pitch and touch own independent voices",async t=>{
    const p=await loopPiano(t);
    const k=p.keyboard;
    await k.down("q");
    await k.down(",");
    assert.equal(await p.evaluate(()=>attacks.length),2);
    assert.ok(await p.evaluate(()=>attacks[0].rate===attacks[1].rate));
    await k.up(",");
    await p.waitForFunction(()=>attacks[1].ended);
    assert.equal(await p.evaluate(()=>attacks[0].ended),false);
    await k.up("q");
    await k.down("z");
    await p.tap(".keys button:first-child");
    await p.waitForFunction(()=>attacks.length===4 && attacks[3].ended);
    assert.equal(await p.evaluate(()=>attacks[2].ended),false);
    await k.up("z");
    await p.waitForFunction(()=>attacks.every(a=>a.ended));
});

test("1000 live strikes across chords, repeats, octaves, playback and Record",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    await p.evaluate(()=>{
        const proto=AudioBufferSourceNode.prototype,start=proto.start;
        let stamp;
        const run=window.run={times:[],scheduled:[],recording:false};
        window.sounding=new Set();
        window.addEventListener("keydown",e=>{stamp=e.timeStamp;},true);
        proto.start=function(time,...args){
            if (this.buffer && time===0){
                run.times.push(performance.now()-stamp);
                sounding.add(this);
                this.addEventListener("ended",()=>sounding.delete(this),{once:true});
            }else if (run.recording && this.buffer){
                run.scheduled.push(time-this.context.currentTime);
            }
            return start.call(this,time,...args);
        };
    });
    const k=p.keyboard;
    const chord=["z","x","c","q",","];
    for (const mode of ["idle","edit","play","record"]){
        // Record can schedule the first batch before click() returns.
        await p.evaluate(recording=>{run.recording=recording;},mode==="record");
        if (mode!=="idle") await p.click("[data-do="+mode+"]");
        const count=await p.evaluate(()=>run.times.length);
        for(let batch=0;batch<5;batch++){
            await p.selectOption("#sample-slot",String((batch+2)%4+1));
            // End each batch with a held note while 49 other notes are cycled.
            await k.press("F1");
            await k.down("s");
            for(let i=0;i<9;i++){
                for(const name of chord) await k.down(name);
                await k.press(i%2 ? "F1" : "F2");
                for(const name of chord) await k.up(name);
            }
            for(let i=0;i<4;i++) await k.press("x");
            await k.up("s");
        }
        assert.equal(await p.evaluate(()=>run.times.length),count+250,mode);
        await p.waitForFunction(()=>sounding.size===0);
        if (mode!=="idle") await k.press("Space");
    }
    const {times,scheduled}=await p.evaluate(()=>run);
    assert.equal(times.length,1000);
    assert.ok(scheduled.length>0,"No scheduled notes observed during Record");
    const ahead=Math.max(...scheduled);
    t.diagnostic("Record scheduled "+scheduled.length+" notes, maximum lookahead "+ahead.toFixed(3)+" s");
    assert.ok(ahead<0.5,"Record must use short scheduling batches");
    times.sort((a,b)=>a-b);
    t.diagnostic("Key event to source.start in ms, median / p95 / max = "+[times[499],times[949],times[999]].map(n=>n.toFixed(1)).join(" / "));
    await p.click("[data-do=help]");
    assert.match(await p.textContent("#audio-counts"),/Note presses\s+1000\s+Source starts\s+1000\s+No start\s+0/);
});

test("A selected sample is preloaded and its first strike resumes suspended audio",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        window.built=[];
        const original=BaseAudioContext.prototype.createBuffer;
        BaseAudioContext.prototype.createBuffer=function(...args){
            window.context=this;
            window.built.push(args[1]);
            return original.apply(this,args);
        };
    });
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    // The last instrument has not yet been played by the demo.
    await p.waitForFunction(()=>built.includes(3900));
    await p.selectOption("#sample-slot","4");
    await p.evaluate(async()=>{window.built=[];await context.suspend();});
    await p.keyboard.press("z");
    await p.waitForFunction(()=>context.state==="running");
    assert.equal(await p.evaluate(()=>built.includes(3900)),false);
});

test("Classic keyboard edits two positions and round trips a module via Disk Op",async t=>{
    const p=await setup(t);
    assert.ok(await p.locator(".brand img").evaluate(img=>img.complete && img.naturalWidth>0));
    assert.equal(await p.locator(".channels canvas").count(),4);
    assert.equal(await p.locator(".keys").isVisible(),false);
    await p.fill("#song-title","NORD");
    await p.keyboard.press("Enter");
    for (const k of ["F1","Space","z","Tab","q","Space"]) await p.keyboard.press(k);
    await p.click("[data-do=insert]");
    await p.selectOption("#sample-slot","31");
    for (const k of ["Space","x","Space","Control+s"]) await p.keyboard.press(k);
    const data=await download(p,"#save-mod");
    assert.equal(data.toString("ascii",0,4),"NORD");
    assert.equal(data[950],2);
    assert.deepEqual([...data.subarray(952,954)],[0,1]);
    assert.equal(data.readUInt16BE(1084)&4095,856);
    assert.equal(data.readUInt16BE(1084+16+4)&4095,428);
    assert.equal(data.readUInt16BE(1084+1024+4)&4095,762);
    assert.equal(data[1084+1024+4]>>4,1);
    assert.equal(data[1084+1024+6]>>4,15);
    await p.click("[data-do=new]");
    await p.click("#clear-all");
    await p.click("[data-do=disk]");
    const choosing=p.waitForEvent("filechooser");
    await p.click("#open-mod");
    await (await choosing).setFiles({name:"mod.nord",mimeType:"application/octet-stream",buffer:data});
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="NORD");
    await p.click('[aria-label="Increase position"]');
    await p.waitForFunction(()=>document.querySelector(".active .note")?.textContent==="D-1");
});

test("Fourth octave MOD preserves imported periods and renders tuned portamento across B-3",async t=>{
    const p=await setup(t);
    const mod=palModule();
    mod.fill(0,1084,1084+2048);
    mod[44]=1;
    function cell(row,period,sample,effect,param){
        mod.writeUInt32BE((period<<16)|(sample<<12)|(effect<<8)|param,1084+16*row);
    }
    cell(0,120,1,0,0);
    cell(1,107,1,3,2);
    cell(2,0,0,3,0);
    cell(3,101,1,3,2);
    cell(4,90,1,5,0);
    cell(5,0,0,5,0);
    cell(6,127,1,3,4);
    cell(7,0,0,3,0);
    cell(9,90,1,0,0);
    cell(10,0,0,13,0);
    await p.click("[data-do=disk]");
    const choosing=p.waitForEvent("filechooser");
    await p.click("#open-mod");
    await (await choosing).setFiles({name:"high.mod",mimeType:"application/octet-stream",buffer:mod});
    await p.waitForSelector('.line[data-row="1"] :text-is("C-4")');
    for(const [r,label] of [[3,"C#4"],[4,"D#4"]])
        assert.equal(await p.textContent('.line[data-row="'+r+'"] .note'),label);
    const saved=await moreMod(p);
    assert.deepEqual(saved.subarray(1084),mod.subarray(1084));
    const periods=await p.evaluate(async bytes=>{
        const frame=document.createElement("iframe");
        frame.hidden=true;
        frame.dataset.wavRenderer="";
        frame.src="dev.html";
        await new Promise(resolve=>{frame.onload=resolve;document.body.append(frame);});
        const {channels,rate}=await frame.contentWindow.renderSong({
            buffer:new Uint8Array(bytes).buffer,bpm:125,speed:6,rawPreview:true
        },()=>{});
        const signal=channels[0];
        // PAL clock, one sine cycle per 64 sample bytes.
        return [2,3,5,8,9].map(row=>{
            const crossings=[];
            for(let i=Math.round((row*.12+.055)*rate);i<(row*.12+.115)*rate;i++)
                if(signal[i-1]<0 && signal[i]>=0) crossings.push(i);
            return Math.round(3546895*(crossings.at(-1)-crossings[0])/(64*rate*(crossings.length-1)));
        });
    },[...saved]);
    assert.deepEqual(periods,[106,100,89,126,89]);
});

test("Fourth octave editing is opt-in for physical keys, touch and MIDI",async t=>{
    const p=await setup(t,true);
    const option='[aria-label="4th octave"]';
    await p.evaluate(()=>{
        navigator.requestMIDIAccess=async()=>{
            window.device=Object.assign(new EventTarget(),{id:"oct",state:"connected",name:"Test MIDI"});
            return Object.assign(new EventTarget(),{inputs:new Map([["oct",device]])});
        };
    });
    await p.click("[data-do=setup]");
    assert.equal(await p.inputValue(option),"Off");
    await p.selectOption(option,"On");
    await p.selectOption('[aria-label="MIDI"]',"Note");
    await p.waitForSelector("#classic-tools p:text('Test MIDI')");
    await p.keyboard.press("Escape");
    await p.keyboard.press("F3");
    await p.click("[data-do=edit]");
    await p.keyboard.press("q");
    await p.tap("[data-do=octave]");
    await p.waitForSelector('[data-do=octave]:text-is("Oct 4")');
    await p.tap(".keys button:nth-child(2)");
    await p.evaluate(()=>{for(const status of [144,128])
        device.dispatchEvent(Object.assign(new Event("midimessage"),{data:new Uint8Array([status,51,100])}));});
    await p.keyboard.press("Space");
    const mod=await moreMod(p);
    assert.deepEqual([0,1,2].map(r=>mod.readUInt16BE(1084+16*r)&4095),[107,101,90]);
    await p.click("[data-do=editop]");
    await p.click('[aria-label="Transpose track by 1"]');
    await p.keyboard.press("Escape");
    const up=await moreMod(p);
    assert.deepEqual([0,1,2].map(r=>up.readUInt16BE(1084+16*r)&4095),[101,95,85]);
    await p.click("[data-do=setup]");
    await p.selectOption(option,"Off");
    await p.keyboard.press("Escape");
    await p.waitForSelector('[data-do=octave]:text-is("Oct 3")');
});

test("Large line metrics cannot shift touch targets to adjacent rows",async t=>{
    const p=await setup(t,true);
    await p.addStyleTag({content:"#classic .line i{line-height:4em}"});
    const cells=await p.locator(".line.active [data-channel] i:first-child").evaluateAll(items=>items.map(item=>{
        const r=item.getBoundingClientRect(),row=item.closest(".line").getBoundingClientRect();
        const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return {inside:r.top>=row.top && r.bottom<=row.bottom,hit:hit===item};
    }));
    assert.deepEqual(cells,Array(4).fill({inside:true,hit:true}));
});

test("Touch selects a channel, edits a note, deletes it and saves",async t=>{
    const p=await setup(t,true);
    assert.ok(await p.locator(".keys").isVisible());
    await p.tap(".line.active [data-channel='2'] i:first-child");
    await p.tap("[data-do=edit]");
    await p.tap(".keys button:first-child");
    await p.waitForSelector(".line .note");
    await p.tap(".line .note");
    await p.tap(".keys button:last-child");
    await p.waitForSelector(".line .note",{state:"detached"});
    await p.tap(".keys button:first-child");
    await p.tap("[data-do=disk]");
    const data=await download(p,"#save-mod");
    assert.ok(data.readUInt16BE(1084+16+8)&4095);
});

test("Demo, song and pattern transport, sample export, sampler and direct Classic Setup",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.waitForSelector('[data-do=play][aria-pressed=true]');
    await p.waitForFunction(()=>Number(document.querySelector(".line.active").dataset.row)>1);
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>document.querySelector("#mode").textContent==="idle");
    await p.click("[data-do=pattern]");
    await p.waitForSelector('[data-do=pattern][aria-pressed=true]');
    await p.click("[data-do=stop]");
    await p.selectOption("#sample-slot","3");
    await p.click("[data-do=save]");
    const bytes=await download(p,"#save-smp");
    assert.equal(bytes.toString("ascii",8,12),"8SVX");
    assert.equal(bytes.readUInt32BE(24),64);
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=exit]");
    assert.equal(await p.locator("[data-do=advanced]").count(),0);
    for(const width of [1152,390]){
        await p.setViewportSize({width,height:720});
        await p.click("[data-do=setup]");
        await p.waitForSelector('#classic-tools[data-page="Setup"]');
        assert.ok(await p.isVisible("#classic"));
        assert.ok(await p.isHidden("#classic-return"));
        assert.ok(await p.isHidden("#edit-ops"));
        await p.selectOption('#classic-tools [aria-label="Stereo"]',"Mono");
        if(width===1152) await p.click(tool("Back"));
        else await p.keyboard.press("Escape");
        await p.waitForSelector("#classic-tools",{state:"hidden"});
        assert.equal(await p.locator("#classic dialog[open]").count(),0);
        assert.equal(await p.inputValue("#song-title"),"Copper Skyline");
        assert.equal(await p.inputValue("#sample-slot"),"3");
        await p.click("[data-do=editop]");
        await p.waitForSelector('[data-do=stereo]:text-is("Mono")');
        await p.keyboard.press("Escape");
    }
});

test("Classic console keeps the logo, scopes and song fields separate",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>document.fonts.ready);
    for (const [width,height] of [[320,568],[390,760],[768,1024],[1120,740],[1440,900]]) {
        await p.setViewportSize({width,height});
        const failures = await p.evaluate(()=>{
            const rect = selector=>document.querySelector(selector).getBoundingClientRect();
            const problems = [];
            if (rect(".brand").bottom > rect(".channels").top) problems.push("logo overlaps scopes");
            if (rect(".registers").bottom > rect(".names").top+1) problems.push("fields overlap");
            if (rect(".plate").bottom > rect(".names").top+1) problems.push("label overlaps song");
            for (const el of document.querySelectorAll(".console *, .info *, .names label, .names button")) {
                if (el.clientWidth && (el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+2))
                    problems.push(el.innerText);
            }
            return problems;
        });
        assert.deepEqual(failures,[],String(width));
    }
});

async function saved(p,name){
    await p.click("#local-save");
    await p.waitForFunction(n=>document.querySelector("#disk-status").textContent==="Saved "+n,name);
}

test("DH0 keeps samples across reload with finetune, level, loop and name",async t=>{
    let p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.selectOption("#sample-slot","3");
    await p.click('[aria-label="Decrease fine"]');
    await p.click("[data-do=save]");
    await saved(p,"Pulse bass");
    const context=p.context();
    await p.close();
    p=await context.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(server.resolvedUrls.local[0]);
    await p.selectOption("#sample-slot","7");
    await p.click("[data-do=save]");
    await p.selectOption("#files","Pulse bass");
    await p.click("#listen");
    assert.equal(await p.textContent("#bytes"),"0000");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0040");
    assert.equal(await p.textContent("#loop"),"0040");
    assert.equal(await p.textContent("[data-step=fine] output"),"-1");
    assert.equal(await p.textContent("[data-step=volume] output"),"22");
    assert.match(await p.textContent("#sample-slot option:checked"),/Pulse bass/i);
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    assert.deepEqual([...bytes.subarray(224,230)],[15,34,0,0,0,32]);
});

test("Backup restores both drawers atomically and a saved MOD opens after reload",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=save]");
    await saved(p,"Sub kick");
    await p.click("#modules");
    await saved(p,"Copper Skyline.mod");
    const backup=await download(p,"#backup");
    const restore=async buffer=>{
        const chooser=p.waitForEvent("filechooser");
        await p.click("#restore");
        await (await chooser).setFiles({name:"DH0.json",mimeType:"application/json",buffer});
    };
    const bad=JSON.parse(backup);
    bad.Modules=[];
    bad.Samples[0][1].volume=70;
    await restore(Buffer.from(JSON.stringify(bad)));
    await p.waitForSelector("#disk-status:text('Invalid Triumph backup')");
    assert.equal(JSON.parse(await download(p,"#backup")).Modules.length,1);
    await p.click("#erase");
    await p.waitForSelector("#disk-status:text('Deleted')");
    await restore(backup);
    await p.waitForSelector("#disk-status:text('Library restored')");
    await p.reload();
    await p.click("[data-do=disk]");
    await p.selectOption("#files","Copper Skyline.mod");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Copper Skyline");
    await p.click("[data-do=save]");
    await p.selectOption("#files","Sub kick");
});

test("Automatic recovery leaves a manual save untouched",async t=>{
    const p=await setup(t);
    await p.fill("#song-title","Manual");
    await p.click("[data-do=disk]");
    await saved(p,"Manual.mod");
    await p.click("#exit-disk");
    await p.fill("#song-title","Draft");
    await p.evaluate(async()=>{
        const db=await new Promise(resolve=>{indexedDB.open("TriumphEvolution").onsuccess=e=>resolve(e.target.result);});
        for (let i=0;i<40;i++) {
            const data=await new Promise(resolve=>{
                db.transaction("Recovery").objectStore("Recovery").get("latest").onsuccess=e=>resolve(e.target.result);
            });
            if (data && new TextDecoder().decode(data.slice(0,5))==="Draft") {
                db.close();
                return;
            }
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw new Error("No draft saved");
    });
    await p.reload();
    await p.click("[data-do=disk]");
    await p.click("#recover");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Draft");
    await p.click("[data-do=disk]");
    await p.selectOption("#files","Manual.mod");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Manual");
});

async function recoveryBytes(p,title){
    return Buffer.from(await p.evaluate(async title=>{
        const db=await new Promise(resolve=>{indexedDB.open("TriumphEvolution").onsuccess=e=>resolve(e.target.result);});
        try {
            for (let i=0;i<65;i++){
                const bytes=await new Promise(resolve=>{
                    db.transaction("Recovery").objectStore("Recovery").get("latest").onsuccess=e=>resolve(e.target.result);
                });
                if (bytes && new TextDecoder().decode(bytes.slice(0,title.length))===title)
                    return Array.from(new Uint8Array(bytes));
                await new Promise(resolve=>setTimeout(resolve,100));
            }
            throw new Error("Missing recovery snapshot for "+title);
        } finally {db.close();}
    },title));
}

test("Background recovery matches a manual MOD after edits, including page hide and blocked workers",async t=>{
    const p=await setup(t);
    const worker=p.waitForEvent("worker",{predicate:w=>w.url().includes("recoveryWorker")});
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=normalize]");
    await p.click("[data-smp=exit]");
    await p.fill("#song-title","Worker");
    await p.click("[data-do=disk]");
    const exported=await download(p,"#save-mod");
    await worker;
    const saved=await recoveryBytes(p,"Worker");
    assert.ok(saved.equals(exported));
    await p.fill("#song-title","Hidden");
    await p.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
    const hidden=await recoveryBytes(p,"Hidden");
    assert.ok(hidden.subarray(20).equals(exported.subarray(20)));
    await p.reload();
    await p.waitForSelector("#classic");
    await p.evaluate(()=>{window.Worker=class {constructor(){throw new Error("No workers");}};});
    await p.fill("#song-title","Fallback");
    const fallback=await recoveryBytes(p,"Fallback");
    assert.ok(fallback.length>=2108);
});

test("Quota failure keeps the last save and still allows export",async t=>{
    const p=await setup(t);
    await p.fill("#song-title","First");
    await p.click("[data-do=disk]");
    await saved(p,"First.mod");
    await p.click("#exit-disk");
    await p.fill("#song-title","Second");
    await p.click("[data-do=disk]");
    await p.fill("#mod-name","First.mod");
    await p.evaluate(()=>{
        IDBObjectStore.prototype.put=()=>{throw new DOMException("Full","QuotaExceededError");};
    });
    await p.click("#local-save");
    await p.waitForSelector("#disk-status:text('Disk full')");
    const data=await download(p,"#save-mod");
    assert.equal(data.toString("ascii",0,6),"Second");
    await p.click("[data-do=disk]");
    await p.selectOption("#files","First.mod");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="First");
});

test("Triumph logo uses seasonal sprites, respects reduced motion and preserves layout",async t=>{
    const p=await setup(t);
    const logo=p.locator(".brand"),canvas=logo.locator(".christmas-logo");
    const bounds=await logo.boundingBox();
    async function date(value){
        await p.clock.setFixedTime(new Date(value+"T12:00:00Z"));
        await p.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    }
    await date("2026-11-30");
    assert.equal(await canvas.count(),0);
    await date("2026-12-01");
    await canvas.waitFor();
    const still=await canvas.evaluate(el=>el.toDataURL());
    await p.waitForFunction(data=>document.querySelector(".christmas-logo").toDataURL()!==data,still);
    await p.emulateMedia({reducedMotion:"reduce"});
    await p.waitForTimeout(1100);
    assert.equal(await canvas.evaluate(el=>el.toDataURL()),still);
    assert.equal(await canvas.evaluate(el=>getComputedStyle(el).pointerEvents),"none");
    assert.deepEqual(await logo.boundingBox(),bounds);
    await date("2027-01-01");
    assert.equal(await canvas.count(),1);
    await date("2027-01-06");
    assert.equal(await canvas.count(),1);
    await date("2027-01-07");
    assert.equal(await canvas.count(),0);
    assert.deepEqual(await logo.boundingBox(),bounds);
});

test("Triumph logo asks before opening the site and keeps the tracker in place",async t=>{
    const p=await setup(t);
    await requests(p);
    const context=p.context(),original=p.url();
    await context.route("https://triumph.no/**",route=>route.fulfill({contentType:"text/html",body:"OK"}));
    const box=p.locator("#pt-requester[open]");
    await p.click(".brand img");
    assert.match(await box.innerText(),/triumph\.no/i);
    assert.equal(await p.evaluate(()=>document.activeElement.dataset.answer),"cancel");
    await p.keyboard.press("Escape");
    await box.waitFor({state:"detached"});
    assert.equal(context.pages().length,1);
    await p.click("[data-do=help]");
    await p.click("#intro-show");
    await p.click(".intro-logo");
    await box.locator("[data-answer=cancel]").click();
    assert.ok(await p.isVisible("#triumph-intro"));
    await p.click("#triumph-intro button:text-is('Back')");
    await p.keyboard.press("Escape");
    assert.equal(context.pages().length,1);
    await p.focus(".brand");
    await p.keyboard.press("Enter");
    await box.waitFor();
    const pending=context.waitForEvent("page",{timeout:5000});
    await box.locator("[data-answer=accept]").click();
    const tab=await pending;
    await tab.waitForURL("https://triumph.no/",{timeout:5000});
    assert.equal(await tab.evaluate(()=>window.opener),null);
    assert.equal(p.url(),original);
    assert.equal(context.pages().length,2);
});

test("Tracker requester traps keys, protects Clear and restores focus",async t=>{
    const p=await setup(t);
    await requests(p);
    await p.fill("#song-title","Keep this");
    await p.click("[data-do=new]");
    await p.click("#clear-all");
    const box=p.locator("#pt-requester[open]");
    const focus=()=>p.evaluate(()=>document.activeElement.dataset.answer||document.activeElement.id);
    assert.equal(await focus(),"cancel");
    await p.keyboard.press("Tab");
    assert.equal(await focus(),"accept");
    await p.keyboard.press("ArrowRight");
    assert.equal(await focus(),"cancel");
    await p.keyboard.press("Enter");
    assert.equal(await focus(),"clear-all");
    assert.equal(await p.inputValue("#song-title"),"Keep this");
    await p.click("#clear-all");
    await p.keyboard.press("Escape");
    await box.waitFor({state:"detached"});
    assert.ok(await p.isVisible("#classic-clear"));
    await p.click("#clear-all");
    await p.keyboard.press("ArrowLeft");
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>document.querySelector("#song-title").value!=="Keep this");
});

test("Tracker requester on touch accepts text and keeps file warnings inside Disk Op.",async t=>{
    const p=await setup(t,true);
    await requests(p);
    await p.tap("[data-do=save]");
    await p.tap("#new-drawer");
    const box=p.locator("#pt-requester[open]");
    await box.waitFor();
    await p.keyboard.type("Kick z 01");
    assert.equal(await box.locator("input").inputValue(),"Kick z 01");
    await p.keyboard.press("Escape");
    assert.ok(await p.isVisible("#classic-disk"));
    await p.tap("#new-drawer");
    await p.keyboard.type("Kick 01");
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>document.querySelector("#drawer").value==="Kick 01");
    const choosing=p.waitForEvent("filechooser");
    await p.tap("#open-smp");
    await (await choosing).setFiles({name:"long.raw",mimeType:"application/octet-stream",buffer:Buffer.alloc(66000,3)});
    await box.waitFor();
    assert.match(await box.innerText(),/65534/);
    assert.ok(await box.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().right<=innerWidth));
    await box.locator("[data-answer=cancel]").tap();
    assert.ok(await p.isVisible("#classic-disk"));
    assert.ok(await p.isDisabled("#save-smp"));
    await p.tap("#modules");
    const choose=p.waitForEvent("filechooser");
    await p.tap("#open-mod");
    await (await choose).setFiles({name:"bad.mod",mimeType:"application/octet-stream",buffer:Buffer.alloc(12)});
    assert.equal(await box.getAttribute("data-kind"),"message");
    await box.locator("[data-answer=accept]").tap();
    assert.ok(await p.isVisible("#classic-disk"));
});

test("Tracker requester cancels extended MOD export and retries without touching the sample",async t=>{
    const p=await setup(t);
    const bytes=Buffer.concat([palModule(),Buffer.alloc(65536,17)]);
    bytes.writeUInt16BE(32800,42);
    const choosing=p.waitForEvent("filechooser");
    await p.click("[data-do=load]");
    await (await choosing).setFiles({name:"extended.mod",mimeType:"application/octet-stream",buffer:bytes});
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="PAL check");
    await requests(p);
    await p.click("[data-do=disk]");
    const box=p.locator("#pt-requester[open]");
    const downloads=[];
    p.on("download",d=>downloads.push(d.suggestedFilename()));
    await p.click("#save-mod");
    assert.match(await box.innerText(),/extended players/);
    await p.keyboard.press("Escape");
    assert.ok(await p.isVisible("#classic-disk"));
    assert.deepEqual(downloads,[]);
    await p.click("#amiga-mod");
    const out=await download(p,"#pt-requester [data-answer=accept]");
    assert.equal(out.readUInt16BE(42),32800);
    assert.deepEqual(out.subarray(1084),bytes.subarray(1084));
    assert.equal(downloads.length,1);
});

test("Load recognizes a MOD in the sample picker and asks before replacing the song",async t=>{
    const p=await setup(t);
    await p.fill("#song-title","Keep me");
    await requests(p);
    for(const accept of [false,true]){
        const choosing=p.waitForEvent("filechooser");
        await p.click("[data-do=load]");
        await (await choosing).setFiles({name:"_TEST.MOD",mimeType:"application/octet-stream",buffer:palModule()});
        const d=p.locator("#pt-requester[open]");
        assert.equal(await d.getAttribute("data-kind"),"confirm");
        assert.match(await d.innerText(),/_TEST\.MOD is a MOD/);
        if(accept)await d.locator("[data-answer=accept]").click();
        else await p.keyboard.press("Escape");
        if(accept) await p.waitForFunction(()=>document.querySelector("#song-title").value==="PAL check");
        else assert.equal(await p.inputValue("#song-title"),"Keep me");
    }
});

test("Cancelling replacement of a sample or module leaves the open song intact",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=disk]");
    const original=await download(p,"#save-mod");
    await requests(p);
    for (const [id,name,buffer] of [["#open-smp","cancel.raw",Buffer.alloc(1024,1)],["#open-mod","cancel.mod",Buffer.from(original)]]){
        await p.click("[data-do=disk]");
        if(id==="#open-smp") await p.click("#samples");
        else buffer.write("Discard me");
        const choosing=p.waitForEvent("filechooser");
        await p.click(id);
        await (await choosing).setFiles({name,mimeType:"application/octet-stream",buffer});
        await p.click("#pt-requester [data-answer=cancel]");
        await p.click("#exit-disk");
        await p.click("[data-do=disk]");
        assert.deepEqual(await download(p,"#save-mod"),original);
    }
});

test("Amiga keyboard positions, bookmarks, channel toggles and mod. export",async t=>{
    const p=await setup(t);
    await p.keyboard.press("F8");
    await p.waitForSelector('.line.active[data-row="32"]');
    await p.keyboard.press("Shift+F7");
    await p.keyboard.press("F10");
    await p.waitForSelector('.line.active[data-row="63"]');
    await p.keyboard.press("F7");
    await p.waitForSelector('.line.active[data-row="32"]');
    await p.keyboard.press("Alt+z");
    await p.waitForSelector('.channels button:first-child[aria-pressed="true"]');
    for (const key of ["F6","F1","Space","z","l","Semicolon","Slash","0","p","BracketLeft","Equal","BracketRight","Space","Alt+d"])
        await p.keyboard.press(key);
    await p.fill("#mod-name","Triumph.mod");
    const next=p.waitForEvent("download");
    await p.click("#amiga-mod");
    const file=await next;
    assert.equal(file.suggestedFilename(),"mod.Triumph");
    const data=readFileSync(await file.path());
    assert.deepEqual(Array.from({length:9},(_,i)=>data.readUInt16BE(1084+i*16)&4095),
        [856,404,360,339,180,170,160,151,143]);
});

test("PLST inserts, reuses and removes positions without changing shared patterns",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=pos]");
    await p.selectOption("#sequence","1");
    await p.click("#add-position");
    assert.equal(await p.inputValue("#sequence"),"2");
    await p.click("#prev-pattern");
    assert.match(await p.textContent("#sequence option:checked"),/Pattern 01/);
    await p.selectOption("#sequence","0");
    await p.click("#drop-position");
    await p.keyboard.press("Escape");
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    assert.equal(bytes[950],2);
    assert.deepEqual([...bytes.subarray(952,954)],[1,1]);
    assert.ok(bytes.readUInt16BE(2108)&4095);
});

test("Edit Op. clipboard, sample name, loop controls and VU modes",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.selectOption("#sample-slot","3");
    await p.click('[aria-label="Increase repeat"]');
    await p.click('[aria-label="Decrease loop"]');
    await p.click("[data-do=editop]");
    await p.fill("#instrument-name","Pulse 2");
    await p.waitForSelector(".roll .meters");
    await p.click("#toggle-vu");
    await p.waitForSelector(".channels .meters");
    await p.click("#toggle-vu");
    await p.waitForSelector(".meters",{state:"hidden"});
    await p.click("#toggle-vu");
    await p.waitForSelector(".roll .meters");
    await p.click('[data-op=copyPattern]');
    await p.click('[data-op=clearPattern]');
    await p.click('[data-op=pastePattern]');
    await p.click("#edit-ops form button");
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    assert.equal(bytes.toString("ascii",80,87),"Pulse 2");
    assert.deepEqual([...bytes.subarray(106,110)],[0,1,0,30]);
    assert.equal(bytes.readUInt16BE(1084)&4095,428);
    assert.equal(bytes.readUInt16BE(1092)&4095,428);
    assert.equal(await p.textContent("#tune-size"),String(bytes.length));
});

test("Classic meters, colors, shortcuts and top panels survive a reload",async t=>{
    const p=await setup(t);
    const key=s=>p.keyboard.press(s);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.waitForSelector(".roll .meters i:not([data-level='0'])[data-level]");
    await key("Space");
    await key("Alt+e");
    await p.waitForSelector("#edit-ops[open]");
    assert.equal(await p.textContent("#toggle-vu"),"VU track");
    await p.click("#palette");
    assert.equal(await p.getAttribute("#amiga-keys","aria-pressed"),"true");
    await p.click("#toggle-vu");
    await key("Escape");
    await p.reload();
    await p.waitForSelector("#classic.pt-colors .channels .meters");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await key("Control+ArrowLeft");
    await p.waitForFunction(()=>document.querySelector("#sample-slot").value==="2");
    await key("Control+ArrowRight");
    await p.waitForFunction(()=>document.querySelector("#sample-slot").value==="1");
    await key("ShiftRight+F7");
    assert.equal(await p.getAttribute("[data-do=record]","aria-pressed"),"false");
    await key("ShiftRight");
    await p.waitForSelector("[data-do=record][aria-pressed=true]");
    await key("Space");
    for (const [combo,mode,start] of [["Alt+F8","pattern",32],["Control+F9","record",48]]){
        await key(combo);
        await p.waitForSelector("[data-do="+mode+"][aria-pressed=true]");
        await p.waitForFunction(n=>Number(document.querySelector(".line.active").dataset.row)>=n,start);
        await key("Space");
    }
    for(const combo of ["Alt+d","Alt+e"]){
        await key(combo);
        await p.waitForSelector("#classic dialog[open]");
        assert.ok(await p.evaluate(()=>document.querySelector("dialog[open]").getBoundingClientRect().bottom<=
            document.querySelector(".roll").getBoundingClientRect().top+1));
        await key("Escape");
    }
});

test("Transpose is undoable and preserves commands, other tracks and out-of-range pitches",async t=>{
    const p=await setup(t);
    const file=palModule();
    file.writeUInt32BE((113<<16)|0x1a02,1088);
    file.writeUInt32BE((856<<16)|0x2c10,1092);
    await openForWav(p,file);
    await p.click("#exit-disk");
    async function edit(selector){
        await p.keyboard.press("Alt+e");
        await p.click("#edit-ops "+selector);
        if(await p.isVisible("#edit-ops")) await p.keyboard.press("Escape");
        await p.click("[data-do=disk]");
        return download(p,"#save-mod");
    }
    const up=await edit('[aria-label="Transpose track by 1"]');
    const expected=Buffer.from(file);
    expected.writeUInt16BE(404,1084);
    expected.writeUInt16BE(302,1084+8*16);
    assert.deepEqual(up,expected);
    assert.deepEqual(await edit("[data-do=undo]"),file);
    assert.deepEqual(await edit("[data-do=redo]"),expected);
    const down=await edit('[aria-label="Transpose pattern by -12"]');
    expected.writeUInt16BE(808,1084);
    expected.writeUInt16BE(604,1084+8*16);
    expected.writeUInt16BE(226,1088);
    assert.deepEqual(down,expected);
});

test("Touch piano fits below the pattern in landscape",async t=>{
    const p=await setup(t,true);
    for (const [width,height] of [[844,390],[568,320],[390,844]]){
        await p.setViewportSize({width,height});
        await p.keyboard.press("F8");
        await p.waitForSelector('.line.active[data-row="32"]');
        assert.ok(await p.evaluate(()=>{
            const keys=document.querySelector(".keys").getBoundingClientRect();
            const row=document.querySelector(".line.active").getBoundingClientRect();
            return keys.height>=44 && keys.bottom<=innerHeight+1 && keys.top>=row.bottom;
        }));
    }
});

test("Record writes the played pitch while the current pattern advances",async t=>{
    const p=await setup(t);
    await p.keyboard.press("F1");
    await p.click("[data-do=record]");
    await p.waitForFunction(()=>document.querySelector("#mode").textContent==="rec" &&
        Number(document.querySelector(".line.active").dataset.row)>1);
    await p.keyboard.press("z");
    await p.keyboard.press("Space");
    await p.waitForFunction(()=>document.querySelector("#mode").textContent==="idle");
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    const notes=Array.from({length:64},(_,i)=>bytes.readUInt16BE(1084+16*i)&4095);
    assert.equal(notes.filter(n=>n).length,1);
    assert.ok(notes.indexOf(856)>0);
});

test("Audio latency isolates delayed onset and Trim silence preserves loops, contents and undo",async t=>{
    const p=await setup(t,true);
    const mod=palModule(), offset=1084+2048;
    mod[offset]=32;
    const delayed=Buffer.concat([mod.subarray(0,offset),Buffer.alloc(4144),mod.subarray(offset)]);
    delayed.writeUInt16BE((4144+64)/2,42);
    delayed.writeUInt16BE(4144/2,46);
    await openForWav(p,delayed);
    assert.ok((await download(p,"#save-mod")).equals(delayed));
    await p.click("[data-do=edit]");
    await p.click("[data-do=help]");
    await p.click("#audio-latency summary");
    await p.click("#audio-reset");
    await p.keyboard.press("z");
    await p.waitForFunction(()=>document.querySelector("#audio-result").textContent.includes("signal seen"));
    const result=await p.textContent("#audio-result");
    assert.match(result,/lead 500 ms/);
    assert.ok(Number(result.match(/seen by (\d+)/)[1])>=400);
    await p.keyboard.press("Escape");
    await p.click("[data-do=sampler]");
    assert.equal(await p.textContent("#sample-lead"),"Lead 500 ms");
    await p.tap("[data-smp=silence]");
    assert.equal(await p.textContent("#sample-lead"),"Lead 0 ms");
    assert.ok(await p.isDisabled("[data-smp=silence]"));
    await p.tap("[data-smp=undo]");
    assert.equal(await p.textContent("#sample-lead"),"Lead 500 ms");
    await p.tap("[data-smp=redo]");
    await p.tap("[data-smp=exit]");
    await p.click("[data-do=disk]");
    assert.ok((await download(p,"#save-mod")).equals(mod));
});

async function dragWave(p,from,to,selector="#sampler canvas"){
    await p.waitForSelector("[data-smp=play]:enabled");
    const box=await p.locator("#sampler canvas").boundingBox();
    const target=await p.locator(selector).boundingBox();
    const x=target.x+target.width*from, y=target.y+target.height/2;
    await p.mouse.move(x,y);
    await p.mouse.down();
    await p.mouse.move(x+box.width*(to-from),y,{steps:6});
    await p.mouse.up();
}

test("Sampler zoom, loop handles, preview, undo and reload from DH0",async t=>{
    const p=await setup(t);
    const tool=id=>p.click("[data-smp="+id+"]");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=sampler]");
    await p.selectOption("#sample-slot","3");
    await dragWave(p,.25,.75);
    assert.equal(await p.textContent("#range-size"),"0020");
    await tool("zoom");
    assert.equal(await p.textContent("#zoom-factor"),"2x");
    await tool("show");
    await tool("loop");
    await dragWave(p,.5,.375,"#loop-in");
    await dragWave(p,.5,.625,"#loop-out");
    await p.waitForFunction(()=>document.querySelector("#repeat").textContent==="0008" &&
        document.querySelector("#loop").textContent==="0030");
    await tool("play");
    await p.waitForSelector("#sampler .playhead");
    await p.keyboard.press("Space");
    await p.waitForSelector("#sampler .playhead",{state:"hidden"});
    await tool("trim");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0020");
    await p.keyboard.press("Control+z");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0040");
    await p.keyboard.press("Control+s");
    await saved(p,"Pulse bass");
    await p.reload();
    await p.click("[data-do=sampler]");
    await p.click("[data-do=save]");
    await p.selectOption("#files","Pulse bass");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#loop").textContent==="0030");
    assert.equal(await p.textContent("#repeat"),"0008");
    await p.click("[data-do=save]");
    const iff=await download(p,"#save-smp");
    assert.equal(iff.readUInt32BE(20),8);
    assert.equal(iff.readUInt32BE(24),48);
});

test("Sampler cuts, copies between slots, pastes, reverses and normalizes PCM",async t=>{
    const p=await setup(t);
    const tool=id=>p.click("[data-smp="+id+"]");
    await p.click("[data-do=sampler]");
    const chooser=p.waitForEvent("filechooser");
    await p.click("#empty-sample");
    await (await chooser).setFiles({name:"quiet.raw",mimeType:"application/octet-stream",
        buffer:Buffer.from([0,0,4,8,16,32,0,0])});
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0008");
    await dragWave(p,.75,.25);
    await tool("cut");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0004");
    await tool("undo");
    await tool("redo");
    await p.selectOption("#sample-slot","2");
    await tool("paste");
    await tool("reverse");
    await tool("normalize");
    await p.keyboard.press("Escape");
    await p.waitForSelector(".roll");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.deepEqual([...mod.subarray(-8)],[0,0,0,0,127,64,32,16]);
});

test("Sampler on touch screens supports selection, looping and exit",async t=>{
    const p=await setup(t,true);
    await p.tap("[data-do=help]");
    await p.tap("[data-do=demo]");
    await p.tap("[data-do=sampler]");
    await p.waitForSelector("[data-smp=play]:enabled");
    const box=await p.locator("#sampler canvas").boundingBox();
    const session=await p.context().newCDPSession(p);
    // Simulate a continuous drag. A single instantaneous jump can cause
    // Chromium to suppress the click following the synthetic swipe.
    for (const [type,fraction] of [["touchStart",.15],["touchMove",.4],["touchMove",.65],["touchMove",.8],["touchEnd",0]]){
        await p.waitForTimeout(85);
        await session.send("Input.dispatchTouchEvent",{type,touchPoints:fraction?[{
            x:box.x+box.width*fraction,y:box.y+box.height/2
        }]:[]});
    }
    await p.waitForSelector("[data-smp=loop]:enabled");
    await p.tap("[data-smp=loop]");
    await p.waitForSelector("#loop-in");
    await p.tap("[data-smp=unloop]");
    await p.waitForSelector("#loop-in",{state:"hidden"});
    await p.tap("[data-smp=exit]");
    await p.waitForSelector(".roll");
});

async function newDrawer(p,name){
    await requests(p,"accept",name);
    await p.click("#new-drawer");
    await p.waitForFunction(n=>document.querySelector("#drawer").value===n,name);
}

test("Sample drawers import, filter, audition and move without changing the song",async t=>{
    const p=await setup(t,true);
    await p.click("[data-do=save]");
    await newDrawer(p,"Drums");
    const raw=name=>({name,mimeType:"application/octet-stream",buffer:Buffer.alloc(16574,1)});
    const chooser=p.waitForEvent("filechooser");
    await p.click("#add-files");
    await (await chooser).setFiles([raw("Kick.raw"),raw("Rim.raw"),raw("Kick.raw"),raw("bad.iff")]);
    await p.waitForSelector("#disk-status:text('Added 2 / Skipped 2')");
    assert.equal(await p.isDisabled("#del-drawer"),true);
    await p.fill("#find-smp","kIc");
    assert.deepEqual(await p.locator("#files option").allTextContents(),["Kick.raw"]);
    await p.click("#auto-listen");
    await p.selectOption("#files","Kick.raw");
    await p.waitForSelector("#listen[aria-pressed=true]");
    assert.equal(await p.textContent("#bytes"),"0000");
    await p.click("#move-smp");
    await p.click("#move-ok");
    await p.waitForSelector("#disk-status:text('Moved Kick.raw')");
    await p.selectOption("#drawer","");
    await p.selectOption("#files","Kick.raw");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="40BE");
    await p.click("[data-do=save]");
    await p.selectOption("#drawer","Drums");
    await p.waitForSelector("#files option[value='Rim.raw']",{state:"attached"});
    await p.fill("#smp-name","Kick.raw");
    await saved(p,"Kick.raw");
    await p.click("#move-smp");
    await p.click("#move-ok");
    await p.waitForSelector("#disk-status:text('Name in use')");
    const archive=JSON.parse(await download(p,"#backup"));
    assert.deepEqual(archive.Samples.map(([key])=>key),["Kick.raw",["Drums"],["Drums","Kick.raw"],["Drums","Rim.raw"]]);
});

test("DH0 restores populated and empty drawers and rejects orphan samples",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=save]");
    await newDrawer(p,"Bass");
    await saved(p,"Sub kick");
    await newDrawer(p,"Leads");
    const backup=await download(p,"#backup");
    await p.click("#del-drawer");
    await p.waitForFunction(()=>document.querySelector("#drawer").length===2);
    const restore=async buffer=>{
        const pending=p.waitForEvent("filechooser");
        await p.click("#restore");
        await (await pending).setFiles({name:"DH0.json",mimeType:"application/json",buffer});
    };
    const bad=JSON.parse(backup);
    bad.Samples.shift();
    await restore(Buffer.from(JSON.stringify(bad)));
    await p.waitForSelector("#disk-status:text('Invalid Triumph backup')");
    await restore(backup);
    await p.waitForSelector("#disk-status:text('Library restored')");
    await p.reload();
    await p.click("[data-do=save]");
    await p.selectOption("#drawer","Leads");
    await p.waitForSelector("#del-drawer:enabled");
    await p.selectOption("#drawer","Bass");
    await p.selectOption("#files","Sub kick");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0834");
});

async function browseMod(p,buffer){
    const choosing=p.waitForEvent("filechooser");
    await p.click("#extract-file");
    await (await choosing).setFiles({name:"mod.amiga",mimeType:"application/octet-stream",buffer});
}

test("Extract a ProTracker instrument during playback without altering the active MOD",async t=>{
    const p=await setup(t);
    const source=readFileSync("tests/fixtures/mod.amiga");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=disk]");
    const before=await download(p,"#save-mod");
    await p.click("[data-do=save]");
    await newDrawer(p,"Bass");
    await browseMod(p,source);
    await p.waitForSelector("#extract[open]");
    assert.deepEqual(await p.locator("#mod-sounds option").allTextContents(),["01  Sine","02  Fine bass"]);
    await p.click("#mod-auto");
    await p.focus("#mod-sounds");
    await p.keyboard.press("ArrowDown");
    await p.waitForSelector("#mod-listen[aria-pressed=true]");
    assert.match(await p.textContent("#mod-info"),/64 bytes .*Vol 32 .*Fine -3 .*Loop 0 . 64/);
    await p.click("#mod-stop");
    assert.equal(await p.getAttribute("#mod-listen","aria-pressed"),"false");
    await p.click("#copy-sound");
    await p.waitForSelector("#extract-status:text('Copied to DH0:Samples/Bass/Fine bass')");
    await p.selectOption("#mod-sounds","01");
    await p.fill("#extract-name","Fine bass");
    await p.click("#copy-sound");
    await p.waitForSelector("#extract-status:text('Name in use')");
    await p.click("#extract-close");
    await p.waitForSelector("#disk-status:text('Copied Fine bass')");
    const archive=JSON.parse(await download(p,"#backup"));
    const [key,sound]=archive.Samples[1];
    assert.deepEqual(key,["Bass","Fine bass"]);
    assert.equal(sound.volume,32);
    assert.equal(sound.finetune,-3);
    assert.equal(sound.loop.enabled,true);
    assert.equal(sound.loop.length,64);
    assert.deepEqual(Buffer.from(sound.data.map(n=>n*128)),source.subarray(-64));
    assert.equal(await p.getAttribute("[data-do=play]","aria-pressed"),"true");
    await p.click("#modules");
    assert.deepEqual(await download(p,"#save-mod"),before);
});

test("Extract from a DH0 module into an empty library on touch screens",async t=>{
    const p=await setup(t,true);
    await p.tap("[data-do=help]");
    await p.tap("[data-do=demo]");
    await p.tap("[data-do=disk]");
    await saved(p,"Copper Skyline.mod");
    await p.tap("#extract-local");
    await p.selectOption("#mod-sounds","03");
    await p.fill("#extract-name","New bass");
    await p.tap("#copy-sound");
    await p.waitForSelector("#extract-status:text('Copied')");
    await p.tap("#extract-close");
    await p.waitForSelector("#disk-status:text('Copied New bass')");
    assert.equal(await p.inputValue("#files"),"New bass");
    await p.tap("#local-load");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0040");
});

test("Extract rejects truncated or unsupported modules without storing samples",async t=>{
    const p=await setup(t);
    await p.click("[data-do=disk]");
    const source=readFileSync("tests/fixtures/mod.amiga");
    await browseMod(p,source.subarray(0,-1));
    await p.waitForSelector("#disk-status:text('Truncated')");
    source.write("8CHN",1080);
    await browseMod(p,source);
    await p.waitForSelector("#disk-status:text('four-channel')");
    assert.deepEqual(JSON.parse(await download(p,"#backup")).Samples,[]);
});

async function openForWav(p,buffer){
    await p.click("[data-do=disk]");
    const choosing=p.waitForEvent("filechooser");
    await p.click("#open-mod");
    await (await choosing).setFiles({name:"mod.pal",mimeType:"application/octet-stream",buffer});
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="PAL check");
    await p.click("[data-do=disk]");
}

// F96 starts with one tick at 125 BPM before switching to 150 BPM.
const palTempoOffset=2.5/125-2.5/150;

function checkWav(data,seconds){
    assert.equal(data.toString("ascii",0,4),"RIFF");
    assert.equal(data.readUInt32LE(4),data.length-8);
    assert.equal(data.toString("ascii",8,12),"WAVE");
    assert.equal(data.readUInt16LE(20),1);
    assert.equal(data.readUInt16LE(22),2);
    assert.equal(data.readUInt32LE(24),44100);
    assert.equal(data.readUInt16LE(34),16);
    assert.equal(data.readUInt32LE(40),data.length-44);
    assert.equal(data.length,44+Math.round(seconds*44100)*4);
}

test("WAV includes both patterns, tempo changes and separate Amiga and modern stereo mixes",async t=>{
    const p=await setup(t);
    const source=palModule();
    await openForWav(p,source);
    const stereo=JSON.parse(await download(p,"#backup")).stereo;
    for (const mix of ["amiga","modern"]){
        await p.selectOption("#wav-mix",mix);
        const wav=await download(p,"#save-wav");
        checkWav(wav,8+palTempoOffset);
        for (const from of [0,2,7]){
            let l=0,r=0;
            for (let i=44+from*44100*4;i<44+(from+1)*44100*4;i+=4){
                l+=wav.readInt16LE(i)**2;
                r+=wav.readInt16LE(i+2)**2;
            }
            assert.ok(l>1e9);
            if (mix==="amiga") assert.equal(r,0);
            else assert.ok(r>l*.05 && r<l);
        }
    }
    assert.equal(await p.locator("iframe[data-wav-renderer]").count(),0);
    assert.equal(JSON.parse(await download(p,"#backup")).stereo,stereo);
    assert.deepEqual(await download(p,"#save-mod"),source);
});

test("WAV follows finite loops, delays, speed changes and stops at a song restart",async t=>{
    const p=await setup(t,true);
    const source=palModule();
    function fx(row,effect,param){
        const offset=1084+row*16+6;
        source[offset]=effect;
        source[offset+1]=param;
    }
    fx(0,14,0x60);
    fx(1,14,0x62);
    fx(2,14,0xe1);
    fx(3,15,3);
    fx(4,11,0);
    await openForWav(p,source);
    // 3 passes of rows 0-1, 2 passes of row 2 and 2 half-speed-duration rows.
    checkWav(await download(p,"#save-wav"),.9+palTempoOffset);
});

test("MOD export retains legacy restart and zero loop words alongside edits",async t=>{
    const p=await setup(t);
    for (const restart of [120,0]){
        const mod=palModule();
        mod[951]=restart;
        mod.writeUInt16BE(0,78); // populated instrument without a loop
        mod.writeUInt16BE(0,108); // unused slot
        await openForWav(p,mod);
        assert.deepEqual(await download(p,"#save-mod"),mod);
        await p.fill("#song-title","PAL edits");
        await p.keyboard.press("Enter");
        await p.click("[data-do=disk]");
        mod.write("PAL edits");
        assert.deepEqual(await download(p,"#save-mod"),mod);
    }
});

test("Amiga volume slides, tremolo, fixed stereo and note cuts follow MOD ticks",async t=>{
    const p=await setup(t);
    const mod=palModule();
    const rows=[0xc20,0xea8,0xeb8,0xa02,0x800,0x8ff,0xe72,0x74f,0x700,0x000,0xec2,0xc20,0xec0,
        0x1a0f,0x1a0c,0x2a02,0x1c08,0xf00];
    rows.forEach((fx,i)=>mod.writeUInt32BE((i?0:(428<<16)|0x1000)|fx,1084+i*16));
    await openForWav(p,mod);
    await p.selectOption("#wav-mix","amiga");
    const wav=await download(p,"#save-wav");
    checkWav(wav,(rows.length-1)*.12);
    function rms(row,tick,side=0){
        // Measure the middle 16 ms of a tick, away from filter transients.
        const first=Math.round((row*.12+tick*.02+.002)*44100);
        let sum=0;
        for(let i=first;i<first+706;i++) sum+=wav.readInt16LE(44+i*4+side)**2;
        return Math.sqrt(sum/706);
    }
    const base=rms(0,0);
    assert.ok(base>500);
    function volume(row,tick,want){
        const actual=rms(row,tick)*32/base;
        assert.ok(Math.abs(actual-want)<2, "row "+row+" tick "+tick+" volume "+actual+" vs "+want);
    }
    volume(1,0,40);
    volume(2,0,32);
    volume(3,0,32);
    volume(3,5,22);
    for(const row of [4,5]){
        volume(row,2,22);
        assert.equal(rms(row,2,2),0);
    }
    volume(7,0,22);
    volume(7,1,64);
    volume(8,0,22);
    volume(8,4,0);
    volume(9,0,22);
    volume(10,1,22);
    volume(10,2,0);
    volume(11,0,32);
    volume(12,0,0);
    // Instrument-only rows reload the selected sample's volume before Axy.
    volume(13,0,48);
    volume(13,1,33);
    volume(13,5,0);
    volume(14,0,48);
    volume(14,1,36);
    volume(15,0,32);
    volume(15,1,30);
    volume(16,0,8);
});

test("Batched song export matches continuous rendering across tempo and loop changes",async t=>{
    const p=await setup(t);
    const mod=readFileSync(new URL("./pt13/mod.fx",import.meta.url));
    const render=async batched=>p.evaluate(async ({data,batched})=>{
        const frame=document.createElement("iframe");
        frame.dataset.wavRenderer="";
        frame.src="dev.html";
        const ready=new Promise(resolve=>frame.onload=resolve);
        document.body.append(frame);
        await ready;
        try {
            const win=frame.contentWindow;
            const proto=win.OfflineAudioContext.prototype;
            const suspend=proto.suspend;
            let pauses=0;
            proto.suspend=batched?function(time){
                pauses++;
                return suspend.call(this,time);
            }:undefined;
            const blob=await win.renderSong({
                buffer:new win.Uint8Array(data).buffer,bpm:125,speed:6,modern:false,pt23Loops:true
            },()=>{});
            const hash=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
            return {hash:[...new Uint8Array(hash)],pauses};
        } finally {frame.remove();}
    },{data:[...mod],batched});
    const plain=await render(false),batch=await render(true);
    assert.ok(batch.pauses>=5);
    assert.deepEqual(batch.hash,plain.hash);
});

test("FX guide looks up the cursor, decodes parameters and leaves the MOD intact",async t=>{
    const p=await setup(t);
    const mod=palModule();
    await openForWav(p,mod);
    await p.click("#exit-disk");
    await p.keyboard.press("Alt+g");
    await p.waitForSelector("#effects[open]");
    assert.equal(await p.inputValue("#fx-lookup"),"F96");
    assert.equal(await p.textContent("#fx-value"),"F96 = 150 BPM");
    for(const [code,expected] of [["d12","row 12"],["C20","32 / 64"],["E62","Repeat 2"],["904","1024 bytes"]]){
        await p.fill("#fx-lookup",code);
        assert.ok((await p.textContent("#fx-value")).includes(expected));
    }
    await p.click("#fx-play");
    await p.waitForSelector("#fx-pattern .playing");
    await p.keyboard.press("Escape");
    await p.waitForSelector("#effects",{state:"hidden"});
    await p.click("[data-do=disk]");
    assert.deepEqual(await download(p,"#save-mod"),mod);
});

test("All FX lessons play audio, with distinct reference and effect versions",async t=>{
    const p=await setup(t,true);
    await p.tap("[data-do=help]");
    await p.tap("[data-do=effects]");
    assert.equal(await p.locator("#fx-list option").count(),33);
    await p.evaluate(()=>{
        const play=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(...args){
            window.previewAudio=this.buffer;
            return play.apply(this,args);
        };
    });
    for(const code of await p.locator("#fx-list option").evaluateAll(items=>items.map(o=>o.value))){
        await p.selectOption("#fx-list",code);
        assert.equal(await p.textContent("#fx-play"),"With FX");
        for (const mode of ["plain","play"]){
            await p.evaluate(()=>window.previewAudio=null);
            await p.click("#fx-"+mode);
            await p.waitForFunction(()=>window.previewAudio);
            const valid=await p.evaluate(mode=>{
                const audio=window.previewAudio.getChannelData(0);
                if (!audio.some(x=>Math.abs(x)>.01)) return false;
                if (mode==="plain") {window.reference=audio;return true;}
                return audio.length!==window.reference.length ||
                    audio.some((x,i)=>Math.abs(x-window.reference[i])>.01);
            },mode);
            assert.ok(valid,code+" "+mode);
        }
    }
    await p.tap("#fx-stop");
    assert.equal(await p.isDisabled("#fx-stop"),true);
    await p.tap("#fx-close");
    await p.waitForSelector("#classic-help");
    assert.equal(await p.locator("iframe[data-wav-renderer]").count(),0);
});

test("PT 2.3D mode affects live voices and exported audio, preserving sample data and MOD",async t=>{
    const p=await setup(t);
    const mod=palModule();
    // Use independent samples on opposite sides. Activate both effects on row 2.
    mod.writeUInt32BE((428<<16)|0x2000,1088);
    mod.writeUInt16BE(0xe80,1084+32+2);
    mod.writeUInt16BE(0xeff,1084+32+6);
    mod.writeUInt16BE(0xef0,1084+128+6);
    mod.writeUInt16BE(0xf00,1084+192+2);
    await openForWav(p,mod);
    await p.selectOption("#wav-mix","amiga");
    const off=await download(p,"#save-wav");
    await p.click("#exit-disk");
    await p.click("[data-do=editop]");
    assert.equal(await p.getAttribute("#pt-loops","aria-pressed"),"false");
    await p.click("#pt-loops");
    await p.keyboard.press("Escape");
    await p.evaluate(()=>{
        window.blocks=[];
        const start=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(...args){
            if (this.buffer?.length>500 && !this.loop) window.blocks.push(this.buffer.length);
            return start.apply(this,args);
        };
    });
    await p.click("[data-do=play]");
    await p.waitForFunction(()=>window.blocks.length>=2);
    await p.click("[data-do=stop]");
    await p.click("[data-do=disk]");
    await p.selectOption("#wav-mix","amiga");
    const on=await download(p,"#save-wav");
    checkWav(on,1.2+palTempoOffset);
    checkWav(off,1.2+palTempoOffset);
    for(const side of [0,2]){
        const delta=(start,end)=>{
            let sum=0;
            for(let i=start;i<end;i++){
                const offset=44+4*i+side;
                sum+=Math.abs(on.readInt16LE(offset)-off.readInt16LE(offset));
            }
            return sum/(end-start);
        };
        assert.ok(delta(0,8000)<1);
        assert.ok(delta(12000,42000)>100);
    }
    const backup=JSON.parse(await download(p,"#backup"));
    assert.equal(backup.pt23Loops,true);
    assert.deepEqual(await download(p,"#save-mod"),mod);
    await p.reload();
    await p.click("[data-do=editop]");
    assert.equal(await p.getAttribute("#pt-loops","aria-pressed"),"true");
});

const tool=name=>"#classic-tools button:text-is('"+name+"')";
async function pageTwo(p){
    await p.click("[data-do=disk]");
    await p.click("#classic-disk .page-two");
    await p.waitForSelector(tool("Save as"));
}
test("Classic tools preserve saved versions and open an independent music queue",async t=>{
    const p=await setup(t);
    await p.fill("#song-title","First");
    for(const name of ["First","Second"]){
        await p.fill("#song-title",name);
        await p.click("[data-do=disk]");
        await p.fill("#mod-name","Test.mod");
        await saved(p,"Test.mod");
        await p.click("#exit-disk");
    }
    await pageTwo(p);
    await p.waitForFunction(()=>document.querySelector('[aria-label="Version history"]')?.length===1);
    await p.click(tool("Player"));
    await p.click(tool("Play"));
    await p.waitForSelector("#classic-tools p:text('Playing / Test.mod')");
    await p.click(tool("Back"));
    assert.equal(await p.inputValue("#song-title"),"Second");
    await p.click("#classic-disk .page-two");
    await p.waitForFunction(()=>document.querySelector('[aria-label="Version history"]')?.length===1);
    await p.click(tool("Load version"));
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="First");
});

test("Classic tools edit blocks, clone and undo, audition packs and export a disk",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .page-two");
    for(const action of ["Copy block","Clear block","Paste block","Clone pattern"]) await p.click(tool(action));
    await p.waitForSelector("#classic-tools p:text('Cloned')");
    await p.click(tool("Back"));
    await p.click("#edit-ops [data-do=undo]");
    await pageTwo(p);
    await p.click(tool("Check"));
    const mod=await download(p,tool("Optimize MOD"));
    assert.ok(mod.length>2108);
    await p.click(tool("DF0:"));
    const disk=await download(p,tool("MOD + SMP to ADF"));
    assert.equal(disk.length,901120);
    await p.setInputFiles("#classic-tools input",{name:"Test.adf",mimeType:"application/octet-stream",buffer:disk});
    await p.waitForFunction(()=>document.querySelector("#classic-tools select").length>1);
    await p.click(tool("Export"));
    const kit=await download(p,tool("Samples ZIP"));
    await p.click(tool("DF0:"));
    await p.setInputFiles("#classic-tools input",{name:"Test.zip",mimeType:"application/zip",buffer:kit});
    await p.waitForSelector("#classic-tools p:text('Test.zip')");
    await p.click(tool("Load kit"));
    await p.waitForSelector("#classic-tools p:text('samples installed')");
});

test("Classic tools export separate stereo stems with identical duration",async t=>{
    const p=await setup(t);
    p.setDefaultTimeout(20000);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    await pageTwo(p);
    await p.click(tool("Export"));
    const {unzipSync}=await import("fflate");
    const wav=Object.values(unzipSync(await download(p,tool("4 WAV stems"))));
    assert.equal(wav.length,4);
    assert.equal(new Set(wav.map(w=>w.length)).size,1);
    assert.equal(new Set(wav.map(w=>Buffer.from(w).toString("base64"))).size,4);
    for(const [i,data] of wav.entries()){
        const pcm=new Int16Array(data.buffer,data.byteOffset+44,(data.byteLength-44)/2);
        assert.ok(pcm.some(v=>v));
        const silent=[1,0,0,1][i];
        for(let j=silent;j<pcm.length;j+=2) assert.equal(pcm[j],0);
    }
});

test("Classic tools restore the edit row and sample, count four beats and quantize",async t=>{
    const p=await setup(t);
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .page-two");
    await p.locator("#classic-tools label:has-text('Edit step') select").selectOption("4");
    await p.click(tool("Back"));
    await p.keyboard.press("Escape");
    await p.selectOption("#sample-slot","3");
    await p.keyboard.press("Space");
    await p.keyboard.press("z");
    await p.waitForFunction(()=>document.querySelector(".line.active").dataset.row==="4");
    await p.fill("#song-title","Session");
    await p.keyboard.press("Enter");
    await pageTwo(p);
    await recoveryBytes(p,"Session");
    await p.reload();
    await pageTwo(p);
    await p.click(tool("Resume session"));
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Session");
    assert.equal(await p.inputValue("#sample-slot"),"3");
    await p.waitForFunction(()=>document.querySelector(".line.active").dataset.row==="4");
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .page-two");
    await p.locator("#classic-tools label:has-text('Rec grid') select").selectOption("8");
    await p.click(tool("Count in Off"));
    await p.click(tool("Metronome Off"));
    await p.click(tool("Back"));
    await p.keyboard.press("Escape");
    await p.evaluate(()=>{
        const start=OscillatorNode.prototype.start;
        window.beats=[];
        OscillatorNode.prototype.start=function(time){window.beats.push(time);start.call(this,time);};
    });
    await p.click("[data-do=record]");
    assert.equal(await p.evaluate(()=>beats.length),4);
    await p.waitForFunction(()=>document.querySelector("#mode").textContent==="rec" &&
        Number(document.querySelector(".line.active").dataset.row)>=6);
    await p.keyboard.press("x");
    await p.keyboard.press("Space");
    assert.ok(await p.evaluate(()=>beats.length)>4);
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    assert.ok(bytes.readUInt16BE(1084+8*16)&4095);
});

test("Classic tools read a level 0 stored LHA and import its MOD",async t=>{
    const p=await setup(t);
    const mod=palModule(), name=Buffer.from("mod.test");
    const header=Buffer.alloc(24+name.length);
    header[0]=header.length-2;
    header.write("-lh0-",2);
    header.writeUInt32LE(mod.length,7);
    header.writeUInt32LE(mod.length,11);
    header[19]=32;
    header[21]=name.length;
    name.copy(header,22);
    let crc=0;
    for(const byte of mod){
        crc^=byte;
        for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xa001:0);
    }
    header.writeUInt16LE(crc,header.length-2);
    header[1]=header.subarray(2).reduce((sum,v)=>sum+v,0)&255;
    await pageTwo(p);
    await p.click(tool("DF0:"));
    await p.setInputFiles("#classic-tools input",{name:"test.lha",mimeType:"application/octet-stream",
        buffer:Buffer.concat([header,mod,Buffer.alloc(1)])});
    await p.waitForSelector("#classic-tools p:text('test.lha')");
    await p.click(tool("Import file"));
    await p.waitForFunction(()=>!document.querySelector("#classic-disk").open);
    await p.waitForFunction(()=>document.querySelector("#song-title").value!=="new song");
});

test("Classic tools find duplicate samples across the library and preview two octaves",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.selectOption("#sample-slot","3");
    await p.click("[data-do=save]");
    for(const name of ["Bass","Second bass"]){
        await p.fill("#smp-name",name);
        await saved(p,name);
    }
    await p.click("#classic-disk .page-two");
    await p.click("#classic-tools nav button:text-is('Samples')");
    await p.click(tool("Duplicates"));
    await p.waitForSelector("#classic-tools p:text('2 samples with identical audio')");
    await p.click(tool("Favorite"));
    await p.click(tool("Favorites"));
    await p.waitForFunction(()=>document.querySelector("#classic-tools select").length===1);
    await p.evaluate(()=>{
        const start=AudioBufferSourceNode.prototype.start;
        window.rates=[];
        AudioBufferSourceNode.prototype.start=function(...args){rates.push(this.playbackRate.value);start.apply(this,args);};
    });
    await p.keyboard.press("z");
    await p.waitForFunction(()=>rates.length===1);
    await p.keyboard.press("q");
    await p.waitForFunction(()=>rates.length===2);
    assert.equal(await p.evaluate(()=>rates[1]/rates[0]),2);
});

test("RC3 Chord writes a separate sample and Undo removes it",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .page-two");
    await p.click(tool("Chord"));
    await p.click(tool("Minor"));
    await p.click(tool("Listen"));
    await p.waitForSelector("#classic-tools p:text('Play at C-2')");
    await p.click(tool("Make chord"));
    await p.waitForSelector("#classic-tools p:text('Made sample')");
    const slot=Number(await p.inputValue("#sample-slot"));
    assert.ok(slot>4);
    await p.click(tool("Back"));
    await p.click("#edit-ops [data-do=undo]");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0000");
    await p.click("[data-do=editop]");
    await p.click("#edit-ops [data-do=redo]");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.ok(mod.readUInt16BE(42+(slot-1)*30)>0);
    assert.ok(mod.readUInt16BE(42)>0);
});

test("RC3 Multi and Split keep ProTracker pitches and cycle only selected channels",async t=>{
    const p=await setup(t);
    const key=s=>p.keyboard.press(s);
    await key("Alt+e");
    await key("Alt+e");
    await key("Alt+e");
    await p.click(tool("CH 1"));
    await p.click(tool("CH 4"));
    await p.click(tool("Multi Off"));
    await p.click(tool("Split Off"));
    await p.click(tool("Back"));
    await key("Escape");
    await key("F1");
    await key("Space");
    for(const k of ["z","g","q","5"]) await key(k);
    await key("Space");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    const cells=Array.from({length:8},(_,i)=>mod.readUInt32BE(1084+i*4)>>>12);
    assert.deepEqual(cells,[0,856*16+1,604*16+2,0,0,428*16+3,302*16+4,0]);
});

test("RC3 direct block marking and Mix preserve occupied cells",async t=>{
    const p=await setup(t);
    const key=s=>p.keyboard.press(s);
    for(const k of ["F1","Space","z","x","F6","Control+b","ArrowDown","Control+b"]) await key(k);
    await p.waitForFunction(()=>document.querySelectorAll(".line:not([hidden]) .marked").length===2);
    for(const k of ["Control+c","F6","Tab","c","F6","Control+j","Space"]) await key(k);
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.deepEqual([0,1,4,5].map(i=>mod.readUInt16BE(1084+4*i)&4095),[856,678,762,762]);
});

test("RC3 ProTracker sampler shortcuts and stored opt-out",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=all]");
    const size=await p.textContent("#bytes");
    await p.keyboard.press("F4");
    await p.keyboard.press("F3");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0000");
    await p.keyboard.press("F5");
    await p.waitForFunction(n=>document.querySelector("#bytes").textContent===n,size);
    await p.keyboard.press("Escape");
    await p.click("[data-do=editop]");
    await p.click("#amiga-keys");
    await p.reload();
    await p.click("[data-do=editop]");
    assert.equal(await p.getAttribute("#amiga-keys","aria-pressed"),"false");
});

test("RC3 transposes only the marked notes and undoes the whole edit",async t=>{
    const p=await setup(t);
    for(const k of ["F1","Space","z","x","c","F6","Control+b","ArrowDown","Control+b","Control+h"]) await p.keyboard.press(k);
    const notes=()=>p.evaluate(()=>[0,1,2].map(row=>document.querySelector('.line:not([hidden])[data-row="'+row+'"] div i').textContent));
    await p.waitForFunction(()=>document.querySelector('.line:not([hidden])[data-row="1"] div i').textContent==="D#1");
    assert.deepEqual(await notes(),["C#1","D#1","E-1"]);
    await p.keyboard.press("Control+z");
    await p.waitForFunction(()=>document.querySelector('.line:not([hidden])[data-row="1"] div i').textContent==="D-1");
    assert.deepEqual(await notes(),["C-1","D-1","E-1"]);
});

test("RC3 sampler tools play reference, resample, edit FX and restore original MOD",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=disk]");
    const before=await download(p,"#save-mod");
    await p.click("[data-do=sampler]");
    const click=id=>p.click("[data-smp="+id+"]");
    await p.evaluate(()=>{
        const start=OscillatorNode.prototype.start;
        OscillatorNode.prototype.start=function(...args){window.ref=this;start.apply(this,args);};
    });
    await click("tools");
    await click("tone");
    assert.equal(await p.evaluate(()=>ref.frequency.value),440);
    await p.selectOption("#ref-hz","220");
    await p.waitForFunction(()=>ref.frequency.value===220);
    await click("audition");
    await click("halt");
    assert.equal(await p.getAttribute("[data-smp=tone]","aria-pressed"),"false");
    const length=parseInt(await p.textContent("#bytes"),16);
    await click("resample");
    await p.waitForFunction(n=>parseInt(document.querySelector("#bytes").textContent,16)===n,Math.round(length/4)*2);
    await click("fxundo");
    await p.selectOption("#pitch-shift","hz4000");
    await click("resample");
    await p.waitForFunction(n=>parseInt(document.querySelector("#bytes").textContent,16)<n,length);
    await click("fxundo");
    await click("fadeout");
    await click("fxundo");
    await click("main");
    await click("exit");
    await p.click("[data-do=disk]");
    assert.deepEqual(await download(p,"#save-mod"),before);
});

test("RC3 sampler loop seam nudges live, restores and writes a 9xx command",async t=>{
    const p=await setup(t);
    const click=id=>p.click("[data-smp="+id+"]");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.keyboard.press("F6");
    await p.click("[data-do=sampler]");
    await click("all");
    await click("loop");
    await click("tools");
    await click("seams");
    await click("join");
    await p.evaluate(()=>{
        const start=AudioBufferSourceNode.prototype.start;
        window.offsets=[];
        AudioBufferSourceNode.prototype.start=function(time,offset,...args){
            offsets.push(Math.round((offset||0)*this.context.sampleRate));
            start.call(this,time,offset,...args);
        };
    });
    await click("listenloop");
    await click("leftplus");
    assert.equal(await p.evaluate(()=>offsets.at(-1)),2);
    await p.waitForSelector("#repeat:text('0002')");
    assert.equal(await p.getAttribute("[data-smp=listenloop]","aria-pressed"),"true");
    await click("loopundo");
    await p.waitForSelector("#repeat:text('0000')");
    await click("full");
    assert.ok(await p.isDisabled("[data-smp=put9]"));
    for(let i=0;i<4;i++) await click("next9");
    assert.equal(await p.textContent("#offset-code"),"904");
    assert.equal(await p.textContent("#offset-byte"),"$0400");
    await click("hear9");
    assert.equal(await p.evaluate(()=>offsets.at(-1)),1024);
    await click("put9");
    await p.click("[data-do=disk]");
    const bytes=await download(p,"#save-mod");
    assert.equal(bytes.readUInt16BE(1086)&4095,0x904);
    await p.keyboard.press("Control+z");
    await p.click("[data-do=disk]");
    assert.notEqual((await download(p,"#save-mod")).readUInt16BE(1086)&4095,0x904);
});

async function editTools(p,name){
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .page-two");
    await p.click("#classic-tools nav button:text-is('"+name+"')");
}
async function backToPattern(p){
    await p.click(tool("Back"));
    await p.keyboard.press("Escape");
}

test("RC3 macros and Drum Pad survive reload and write pitch, sample and FX independently",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await editTools(p,"Macros");
    const field=(name,v)=>p.locator('#classic-tools select[aria-label="'+name+'"]').selectOption(v);
    await field("FX","C");
    await field("High","2");
    await field("Low","0");
    await p.click(tool("Store"));
    await p.click(tool("Keyboard"));
    await field("Pad","2");
    await field("SMP","03");
    await field("Pitch","D-2");
    await p.evaluate(()=>{
        const start=AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start=function(...args){window.auditioned=this.playbackRate.value;start.apply(this,args);};
    });
    await p.keyboard.press("Numpad2");
    await p.waitForFunction(()=>window.auditioned>1);
    await p.click(tool("Drum Pad Off"));
    await p.reload();
    await p.waitForSelector("#classic");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    const selected=await p.inputValue("#sample-slot");
    for(const key of ["F6","Space","Numpad2","F6","Alt+1","Space"]) await p.keyboard.press(key);
    assert.equal(await p.inputValue("#sample-slot"),selected);
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.equal(mod.readUInt16BE(1084),381);
    assert.equal(mod.readUInt16BE(1086),0x3c20);
});

test("RC3 Setup remembers memory and Classic options, Defaults keeps the MOD",async t=>{
    const p=await setup(t);
    await editTools(p,"Setup");
    const field=(name,v)=>p.locator('#classic-tools select[aria-label="'+name+'"]').selectOption(v);
    await field("Chip RAM","512K");
    await field("Colors","PT");
    await field("VU","scope");
    await field("Stereo","Amiga");
    await field("Amiga keys","Off");
    await field("Edit step","4");
    await p.reload();
    await p.waitForSelector("#classic.pt-colors .channels .meters");
    assert.equal(await p.innerText("#chip-free"),"FREE 509K");
    await editTools(p,"Setup");
    assert.equal(await p.inputValue('#classic-tools [aria-label="Edit step"]'),"4");
    assert.equal(await p.inputValue('#classic-tools [aria-label="Amiga keys"]'),"Off");
    await p.click(tool("Defaults"));
    await p.waitForSelector("#chip-free",{state:"hidden"});
    assert.equal(await p.getAttribute("#amiga-keys","aria-pressed"),"true");
    assert.equal(await p.textContent("#tune-size"),"2108");
});

test("RC3 Pattern expands, shrinks, reverses, swaps and copies only effects",async t=>{
    const p=await setup(t);
    for(const k of ["F1","Space","z","x","c","Space","F6","Control+b","ArrowDown","ArrowDown","ArrowDown","ArrowDown","Control+b"]) await p.keyboard.press(k);
    await editTools(p,"Pattern");
    await p.click(tool("Expand"));
    const read=()=>p.evaluate(()=>Array.from({length:5},(_,row)=>document.querySelector('.line:not([hidden])[data-row="'+row+'"] div i').textContent));
    await p.waitForFunction(()=>document.querySelector('.line:not([hidden])[data-row="4"] div i')?.textContent==="E-1");
    assert.deepEqual(await read(),["C-1","---","D-1","---","E-1"]);
    await p.click(tool("Shrink"));
    await p.click(tool("Reverse"));
    await p.click(tool("Swap tracks"));
    await backToPattern(p);
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.deepEqual([0,1,2,3,4].map(i=>mod.readUInt16BE(1088+16*i)),[0,0,678,762,856]);
    assert.equal(mod.readUInt16BE(1084+4*16),0);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=disk]");
    const before=await download(p,"#save-mod");
    await editTools(p,"Pattern");
    await p.click(tool("Copy FX"));
    await p.click(tool("Paste FX"));
    await backToPattern(p);
    await p.click("[data-do=disk]");
    const after=await download(p,"#save-mod");
    for(let i=1084;i<2108;i+=16){
        assert.equal(after.readUInt32BE(i+4)>>>12,before.readUInt32BE(i+4)>>>12);
        assert.equal(after.readUInt16BE(i+6)&4095,before.readUInt16BE(i+2)&4095);
    }
});

test("RC3 Pattern protects occupied rows, and Undo recovers discarded data",async t=>{
    const p=await setup(t);
    for(const k of ["F1","Space","F8","z","Space"]) await p.keyboard.press(k);
    await editTools(p,"Pattern");
    await requests(p);
    await p.click(tool("Expand"));
    await p.click("#pt-requester [data-answer=cancel]");
    await p.waitForSelector("#classic-tools p:text('Cancelled')");
    const read=()=>p.evaluate(()=>document.querySelector('.line:not([hidden])[data-row="32"] div i').textContent);
    assert.equal(await read(),"C-1");
    await p.click(tool("Expand"));
    await p.click("#pt-requester [data-answer=accept]");
    await p.waitForFunction(()=>document.querySelector('.line:not([hidden])[data-row="32"] div i').textContent==="---");
    await p.click(tool("Back"));
    await p.click("#edit-ops [data-do=undo]");
    await p.waitForFunction(()=>document.querySelector('.line:not([hidden])[data-row="32"] div i').textContent==="C-1");
});

test("RC3 Rec SMP records, closes microphone and exports mono bytes",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        navigator.mediaDevices.getUserMedia=async()=>{
            const ctx=new AudioContext(),osc=ctx.createOscillator(),out=ctx.createMediaStreamDestination();
            osc.connect(out);
            osc.start();
            await ctx.resume();
            return window.mic=out.stream;
        };
    });
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=capture]");
    await p.click(tool("Monitor"));
    await p.waitForSelector("#classic-tools p:text('Monitor /')");
    await p.click(tool("Start REC"));
    await p.waitForSelector("#classic-tools p:text('REC /')");
    await p.waitForTimeout(350);
    await p.click(tool("Stop REC"));
    assert.equal(await p.evaluate(()=>mic.getTracks()[0].readyState),"ended");
    await p.click(tool("Listen"));
    await p.click(tool("Use SMP 01"));
    await p.click("[data-smp=exit]");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    const size=mod.readUInt16BE(42)*2;
    assert.ok(size>100 && size<=65534);
    assert.ok(mod.subarray(-size).some(x=>x!==0));
});

test("RC3 MIDI channel and velocity write ProTracker notes",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        navigator.requestMIDIAccess=async()=>{
            window.device=Object.assign(new EventTarget(),{id:"one",state:"connected",name:"Test MIDI"});
            return Object.assign(new EventTarget(),{inputs:new Map([["one",device]])});
        };
    });
    await editTools(p,"Setup");
    await p.locator('#classic-tools [aria-label="MIDI CH"]').selectOption("16");
    await p.locator('#classic-tools [aria-label="MIDI"]').selectOption("Velocity");
    await p.waitForSelector("#classic-tools p:text('Test MIDI')");
    await backToPattern(p);
    await p.keyboard.press("F1");
    await p.keyboard.press("Space");
    await p.evaluate(()=>{
        for(const data of [[144,61,80],[159,60,100],[143,60,0]])
            device.dispatchEvent(Object.assign(new Event("midimessage"),{data:new Uint8Array(data)}));
    });
    await p.keyboard.press("Space");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.equal(mod.readUInt16BE(1084),428);
    assert.equal(mod.readUInt16BE(1086),0x1c32);
});

test("MOD variants protect the active song and preserve extra bytes after the PCM",async t=>{
    const p=await setup(t);
    const bytes=Buffer.concat([palModule(),Buffer.from([0,17,35,0])]);
    await openForWav(p,bytes);
    await p.click("#exit-disk");
    const choose=async buffer=>{
        await p.click("[data-do=disk]");
        const chooser=p.waitForEvent("filechooser");
        await p.click("#open-mod");
        await (await chooser).setFiles({name:"foreign.mod",mimeType:"application/octet-stream",buffer});
    };
    await choose(bytes.subarray(0,-5));
    await p.waitForSelector("#disk-status:text('Truncated')");
    await p.click("#exit-disk");
    const wider=Buffer.alloc(1084+4096+128);
    bytes.copy(wider,0,0,1084);
    wider.write("8CHN",1080);
    await requests(p);
    await choose(wider);
    const dialog=p.locator("#pt-requester[open]");
    assert.match(await dialog.innerText(),/8 channels .*Advanced/);
    await dialog.locator("[data-answer=cancel]").click();
    assert.deepEqual((await download(p,"#save-mod")).subarray(950),bytes.subarray(950));
});

test("D64 falls back to row zero in Song and Pattern without losing the original command",async t=>{
    const p=await setup(t);
    const file=palModule();
    file.writeUInt16BE(0x1d64,1086);
    await openForWav(p,file);
    await p.click("#exit-disk");
    for(const action of ["pattern","play"]){
        await p.click("[data-do="+action+"]");
        await p.waitForTimeout(420);
        assert.equal(await p.textContent("#mode"),"play");
        if(action==="pattern") assert.equal(await p.getAttribute(".line.active","data-row"),"0");
        else await p.waitForFunction(()=>+document.querySelector(".line.active").dataset.row>1);
        await p.click("[data-do=stop]");
    }
    assert.equal((await moreMod(p)).readUInt16BE(1086),0x1d64);
});

test("MOD variants show low and alternate pitches, scan as a batch and keep active song",async t=>{
    const p=await setup(t);
    const file=palModule();
    file.write("M&K!",1080);
    const periods=[1712,906,64,57,53];
    periods.forEach((v,i)=>file.writeUInt16BE(v,1084+i*16));
    await openForWav(p,file);
    await p.click("#exit-disk");
    for(const [i,name] of ["C-0","B-0","A-4","B-4","???"].entries()){
        assert.equal(await p.textContent('.line[data-row="'+i+'"] [data-channel="0"] i:first-child'),name);
    }
    await pageTwo(p);
    await p.click(tool("Check"));
    await p.click(tool("MOD Doctor"));
    const input=(name,buffer)=>({name,buffer,mimeType:"application/octet-stream"});
    await p.setInputFiles("#classic-tools input",[input("extended.mod",file),input("short.mod",file.subarray(0,-3))]);
    await p.waitForSelector("#classic-tools pre .blocked:text('BLOCKED')");
    const report=(await download(p,tool("Report TXT"))).toString();
    assert.match(report,/M&K!.*4 extended notes/);
    assert.match(report,/Unknown period 53.*P0 row 4 CH 1/);
    assert.match(report,/short.mod.*Truncated/);
    assert.ok(await p.isDisabled(tool("Repair copy")));
    assert.equal(await p.inputValue("#song-title"),"PAL check");
});

test("RC3 MOD Doctor repairs only loop and volume and rejects truncated input",async t=>{
    const p=await setup(t);
    await pageTwo(p);
    await p.click(tool("Check"));
    await p.click(tool("MOD Doctor"));
    const bad=palModule();
    bad[45]=78;
    bad.writeUInt16BE(65535,48);
    bad[1086]=0x3d;
    bad[1087]=0x99;
    const scan=buffer=>p.setInputFiles("#classic-tools input",{name:"bad.mod",mimeType:"application/octet-stream",buffer});
    await scan(bad);
    await p.waitForSelector("#classic-tools pre .blocked:text('Repairable / 2')");
    assert.match(await p.innerText("#classic-tools pre"),/Invalid Dxx/);
    const fixed=await download(p,tool("Repair copy"));
    bad[45]=64;
    bad.writeUInt16BE(1,48);
    assert.deepEqual(fixed,bad);
    await scan(bad.subarray(0,-1));
    await p.waitForSelector("#classic-tools p:text('Truncated MOD')");
    assert.ok(await p.isDisabled(tool("Repair copy")));
});

test("RC3 Rec SMP releases browser input on Back and handles permission denial",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia=async options=>window.mic=await get(options);
    });
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=capture]");
    await p.click(tool("Monitor"));
    await p.waitForSelector("#classic-tools p:text('Monitor /')");
    await p.click(tool("Start REC"));
    await p.waitForSelector("#classic-tools p:text('REC /')");
    await p.click(tool("Back"));
    await p.waitForFunction(()=>mic.getTracks()[0].readyState==="ended");
    await p.evaluate(()=>{
        navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException("Denied","NotAllowedError");};
    });
    await p.click("[data-smp=capture]");
    await p.click(tool("Start REC"));
    await p.waitForSelector("#classic-tools p:text('NotAllowedError')");
    assert.ok(await p.isDisabled(tool("Use SMP 01")));
});

const moreField=async(p,label,value)=>{
    if(label==="Patterns"){
        const input=p.locator('#classic-tools input[aria-label="Patterns"]');
        await input.fill(String(value));await input.blur();return;
    }
    return p.selectOption('#classic-tools select[aria-label="'+label+'"]',String(value));
};
async function moreTest(t){
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await editTools(p,"Pattern");
    await p.click(tool("More >"));
    await moreField(p,"First row",0);
    await moreField(p,"Last row",3);
    return p;
}
async function moreMod(p){
    await p.click("[data-do=disk]");
    return download(p,"#save-mod");
}
test("RC3 extra block loop, step and sample mix use an isolated renderer",async t=>{
    const p=await moreTest(t);
    await p.click(tool("Loop Block"));
    await p.waitForSelector("#classic-tools p:text('Loop 0-3')");
    await p.keyboard.press("Space");
    await p.waitForSelector("#classic-tools p:text('Stopped')");
    await p.click(tool("Step Play"));
    await p.waitForSelector("#classic-tools p:text('Next 1')");
    await moreField(p,"First row",0);
    await p.click(tool("Mix to SMP"));
    await p.waitForSelector("#classic-tools p:text('SMP 05')");
    await backToPattern(p);
    const mod=await moreMod(p);
    assert.ok(mod.readUInt16BE(42+120)>0);
    assert.equal(mod[1086]>>4,1);
});
test("RC3 extra ramp, rotate, find and replace affect just the intended cells",async t=>{
    const p=await moreTest(t);
    await p.click(tool("Vol Ramp"));
    await p.click(tool("Rotate down"));
    await p.click(tool("Find"));
    await moreField(p,"Find SMP","01");
    await moreField(p,"Replace by","04");
    await p.click(tool("Find next"));
    assert.match(await p.innerText("#classic-tools p"),/Row 1/i);
    await p.click(tool("Replace"));
    await backToPattern(p);
    const mod=await moreMod(p);
    assert.equal(mod.readUInt16BE(1086)&4095,0xc00);
    assert.equal(mod.readUInt16BE(1102),0x4c40);
    assert.equal(mod[1086+1024]>>4,1);
});
test("RC3 extra bank splits, swaps, synthesizes and draws with sample Undo",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=bank]");
    await p.click(tool("Split SMP"));
    await p.waitForSelector("#classic-tools p:text('SMP 05')");
    await p.click(tool("Swap SMP"));
    await moreField(p,"Wave","Square");
    await p.click(tool("Make wave"));
    await p.waitForSelector("#classic-tools p:text('SMP 09')");
    await moreField(p,"Source","09");
    await p.click(tool("Draw wave"));
    const canvas=p.locator("#sampler canvas");
    const box=await canvas.boundingBox();
    await p.mouse.move(box.x+20,box.y+box.height*.8);
    await p.mouse.down();
    await p.mouse.move(box.x+box.width*.8,box.y+box.height*.5);
    await p.mouse.up();
    await p.click("[data-smp=undo]");
    await p.click("[data-smp=exit]");
    const mod=await moreMod(p);
    assert.equal(mod[1086]>>4,2);
    assert.equal(mod.readUInt16BE(42+240),16);
    assert.equal(mod.readUInt16BE(48+240),16);
    assert.ok(mod.subarray(-32,-16).every(v=>v===109));
});
test("RC3 extra song time, usage, message and pattern import with remapped samples",async t=>{
    const p=await setup(t);
    await p.click("[data-do=pos]");
    await p.click("#song-tools");
    assert.match(await p.innerText("#classic-tools p"),/Song time 0:08/i);
    assert.match(await p.innerText("#classic-tools pre"),/Free/i);
    await p.click(tool("Song Message"));
    await p.fill('#classic-tools [aria-label="Name 01"]',"Greetings");
    await p.click(tool("Apply names"));
    await p.click(tool("Song"));
    await p.setInputFiles('#classic-tools input[type=file]',{name:"pal.mod",mimeType:"application/octet-stream",buffer:palModule()});
    await p.waitForSelector("#classic-tools pre:text('pal.mod')");
    await moreField(p,"Samples","Import");
    await p.click(tool("Load Pattern"));
    await p.waitForSelector("#classic-tools",{state:"hidden"});
    const mod=await moreMod(p);
    assert.equal(mod.toString("ascii",20,29),"Greetings");
    assert.equal(mod[952],1);
    assert.equal(mod[1086+1024]>>4,2);
    assert.equal(mod.readUInt16BE(72),32);
});


test("RC3 extra import is atomic, rejects bad files and restores original bytes on Undo",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    const before=await moreMod(p);
    await p.click("[data-do=pos]");
    await p.click("#song-tools");
    const scan=buffer=>p.setInputFiles('#classic-tools input[type=file]',{name:"pal.mod",mimeType:"application/octet-stream",buffer});
    await scan(palModule());
    await p.waitForSelector("#classic-tools pre:text('pal.mod')");
    await scan(palModule().subarray(0,1100));
    await p.waitForSelector("#classic-tools p:text('Truncated')");
    await p.click(tool("Load Pattern"));
    await p.waitForSelector("#classic-tools p:text('Open a four-channel')");
    await scan(palModule());
    await moreField(p,"Pattern",1);
    await moreField(p,"Samples","Import");
    await p.click(tool("Load Pattern"));
    await p.waitForSelector("#classic-tools",{state:"hidden"});
    const after=await moreMod(p);
    assert.equal(after[952],2);
    assert.equal(after[953],before[953]);
    assert.deepEqual(after.subarray(1084,3132),before.subarray(1084,3132));
    assert.equal(after[3134]>>4,5);
    assert.equal(after[3134+8*16]>>4,6);
    await p.keyboard.press("Control+z");
    assert.deepEqual(await moreMod(p),before);
});
test("RC3 extra block changes, swap and split each undo as one operation",async t=>{
    const p=await moreTest(t);
    await backToPattern(p);
    const before=await moreMod(p);
    await editTools(p,"Pattern");
    await p.click(tool("More >"));
    await moreField(p,"First row",0);
    await moreField(p,"Last row",8);
    await p.click(tool("Rotate up"));
    await p.click(tool("Vol Ramp"));
    await p.click(tool("Bank"));
    await p.click(tool("Swap SMP"));
    await p.click(tool("Split SMP"));
    await backToPattern(p);
    for(let i=0;i<4;i++) await p.keyboard.press("Control+z");
    assert.deepEqual(await moreMod(p),before);
});

test("RC3 Copper VU styles preserve placement, custom colors and MOD data",async t=>{
    const p=await setup(t);
    const meters=p.locator(".meters");
    const style='#classic-tools [aria-label="VU Style"]';
    const bar=()=>p.locator(".meters i").first().evaluate(el=>getComputedStyle(el).backgroundImage);
    assert.equal(await meters.getAttribute("data-style"),"Original");
    assert.doesNotMatch(await bar(),/repeating/);
    const before=await moreMod(p);
    await p.click("[data-do=setup]");
    const unique=new Set();
    for(const name of ["Original","Rainbow","Classic Green","Copper","LED","Custom"]){
        await p.selectOption(style,name);
        const background=await bar();
        assert.equal(await meters.getAttribute("data-style"),name);
        assert.equal(background.includes("repeating"),name==="LED");
        assert.equal(await p.isVisible(".vu-palette"),name==="Custom");
        unique.add(background);
    }
    assert.equal(unique.size,6);
    await p.fill('[aria-label="VU color 3"]',"#123456");
    await p.selectOption('[aria-label="VU"]',"scope");
    await p.reload();
    await p.waitForSelector('.channels .meters[data-style="Custom"]');
    assert.match(await bar(),/rgb\(18, 52, 86\)/);
    await p.click("[data-do=setup]");
    await p.selectOption(style,"Rainbow");
    await p.selectOption(style,"Custom");
    assert.equal(await p.inputValue('[aria-label="VU color 3"]'),"#123456");
    await p.click(tool("Defaults"));
    assert.equal(await p.inputValue(style),"Original");
    await p.keyboard.press("Escape");
    assert.deepEqual(await moreMod(p),before);
});

async function classic80(t){
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    return p;
}
async function upload80(p,label,buffer){
    await p.setInputFiles('#classic-tools input[aria-label="'+label+'"]',{name:"file.bin",mimeType:"application/octet-stream",buffer});
}
test("Classic80 scope switch, momentary solo, pointer states, right mouse and intro",async t=>{
    const p=await classic80(t);
    await p.click(".scope-title");
    assert.equal(await p.textContent(".scope-title"),"Spectrum");
    const buttons=p.locator(".channels button");
    await buttons.nth(0).click();
    const state=()=>buttons.evaluateAll(bs=>bs.map(b=>b.ariaPressed==="true"));
    await buttons.nth(2).hover();
    await p.mouse.down({button:"right"});
    assert.deepEqual(await state(),[true,true,false,true]);
    await p.mouse.up({button:"right"});
    assert.deepEqual(await state(),[true,false,false,false]);
    await p.click('[aria-label="Increase sample"]',{button:"right"});
    assert.equal(await p.inputValue("#sample-slot"),"11");
    await p.keyboard.press("F8");
    await p.click("[data-do=play]",{button:"right"});
    await p.waitForSelector('[data-do=play][aria-pressed=true]');
    assert.ok(Number(await p.getAttribute(".line.active","data-row"))>=32);
    assert.match(await p.locator("#classic").evaluate(e=>e.style.getPropertyValue("--amiga-pointer")),/svg/);
    await p.click("[data-do=stop]");
    await p.click("[data-do=help]");
    await p.click("#intro-show");
    await p.waitForSelector('#triumph-intro button[aria-pressed=true]');
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    assert.equal(await p.inputValue("#song-title"),"Copper Skyline");
});
test("Classic80 clear menu keeps samples or song independently",async t=>{
    const p=await classic80(t);
    const before=await moreMod(p);
    await p.click("[data-do=new]");
    await p.click("#clear-samples");
    const cleared=await moreMod(p);
    assert.equal(cleared.readUInt16BE(42),0);
    assert.deepEqual(cleared.subarray(1084),before.subarray(1084,3132));
    await p.keyboard.press("Control+z");
    assert.deepEqual(await moreMod(p),before);
    await p.click("[data-do=new]");
    await p.click("#clear-song");
    const bank=await moreMod(p);
    assert.deepEqual(bank.subarray(20,950),before.subarray(20,950));
    assert.equal(bank[950],1);
    assert.ok(!bank.subarray(1084,2108).some(Boolean));
});
test("Classic80 System config, palette and pixel grid survive reload",async t=>{
    const p=await setup(t);
    await p.click("[data-do=setup]");
    await p.click(tool("Palette"));
    await p.fill('#classic-tools [aria-label="Metal"]',"#345678");
    await p.click(tool("System"));
    for(const name of ["Pixel grid","Spectrum","Disk sound","Disk LED"]) await moreField(p,name,"On");
    const data=await download(p,tool("Save Config"));
    await moreField(p,"Pixel grid","Off");
    await upload80(p,"Load Config",data);
    await p.waitForSelector("#classic.pixel-grid");
    await p.reload();
    await p.waitForSelector("#classic.pixel-grid.custom-ink");
    assert.equal(await p.locator("#classic").evaluate(e=>e.offsetWidth),640);
    assert.equal(await p.textContent(".scope-title"),"Spectrum");
    await p.click("[data-do=disk]");
    await p.click("#local-save");
    await p.waitForSelector("#classic.disk-busy");
});
test("Classic80 pattern names, presets and DH0 restore",async t=>{
    const p=await classic80(t);
    await p.click("[data-do=pos]");
    await p.click("#name-tools");
    await p.fill('[aria-label="Pattern name"]',"Intro");
    await p.click(tool("Set name"));
    assert.match(await p.textContent("#sequence"),/Intro/);
    const names=await download(p,tool("Save mod!"));
    assert.equal(names.length,1600);
    assert.equal(names.toString("ascii",0,16),"Intro           ");
    await upload80(p,"Load mod!",names);
    await backToPattern(p);
    await p.click("[data-do=save]");
    await saved(p,"Sub kick");
    await p.click("#modules");
    await saved(p,"Copper Skyline.mod");
    await p.reload();
    await p.click("[data-do=disk]");
    await p.selectOption("#files","Copper Skyline.mod");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Copper Skyline");
    await p.click("[data-do=pos]");
    assert.match(await p.textContent("#sequence"),/Intro/);

    await p.click("#preset-tools");
    await p.click(tool("Add path"));
    await p.waitForSelector('#classic-tools p:text("1 presets")');
    const plst=await download(p,tool("Save PLST"));
    await p.click(tool("Remove"));
    await p.waitForSelector('#classic-tools p:text("0 presets")');
    await upload80(p,"Load PLST",plst);
    await p.waitForSelector('#classic-tools p:text("1 presets")');
    await p.click(tool("Listen"));
    await p.click(tool("Load slot"));
    await p.waitForSelector("#classic-tools",{state:"hidden"});
});
test("Classic80 raw track and pattern exports round trip with undo",async t=>{
    const p=await classic80(t);
    const mod=await moreMod(p);
    await pageTwo(p);
    await p.click(tool("Track / Pattern"));
    const track=await download(p,tool("Save Track"));
    const pattern=await download(p,tool("Save Pattern"));
    assert.deepEqual(pattern,mod.subarray(1084,2108));
    assert.deepEqual(track,Buffer.concat(Array.from({length:64},(_,i)=>pattern.subarray(i*16,i*16+4))));
    await upload80(p,"Load Pattern",Buffer.alloc(1024));
    await p.waitForSelector('#classic-tools p:text("Pattern loaded")');
    await upload80(p,"Load Track",track);
    await p.waitForSelector('#classic-tools p:text("Track loaded")');
    await backToPattern(p);
    const result=await moreMod(p);
    assert.equal(result.readUInt32BE(1084),mod.readUInt32BE(1084));
    assert.equal(result.readUInt32BE(1092),0);
    await p.keyboard.press("Control+z");
    await p.keyboard.press("Control+z");
    assert.deepEqual(await moreMod(p),mod);
});
test("Classic80 custom Multi route and sixth chords",async t=>{
    const p=await classic80(t);
    await editTools(p,"Chord");
    await p.click(tool("Major 6"));
    await p.click(tool("Minor 6"));
    await moreField(p,"Length","Shortest");
    await p.click(tool("Make chord"));
    await p.waitForSelector("#classic-tools p:text('Made sample')");
    await p.click(tool("Keyboard"));
    await moreField(p,"CH 1 to",3);
    await moreField(p,"CH 3 to",1);
    await p.click(tool("Multi Off"));
    await backToPattern(p);
    for(const k of ["F1","F6","Space","z","x","c","Space"]) await p.keyboard.press(k);
    const mod=await moreMod(p);
    assert.equal(mod.readUInt16BE(1084),856);
    assert.equal(mod.readUInt16BE(1092),762);
    assert.equal(mod.readUInt16BE(1100),678);
});
test("Classic80 sampler swaps clipboard, modulates and kills a sample",async t=>{
    const p=await classic80(t);
    const before=await moreMod(p);
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=all]");
    await p.click("[data-smp=copy]");
    await p.click("[data-smp=bank]");
    await moreField(p,"Source","02");
    await p.click(tool("Swap Buffer"));
    await p.click(tool("Modulate"));
    await p.click(tool("Back"));
    await p.click("[data-smp=exit]");
    const changed=await moreMod(p);
    const len=2*before.readUInt16BE(42);
    assert.equal(changed.readUInt16BE(72)*2,len);
    assert.notDeepEqual(changed.subarray(3132,3132+len),changed.subarray(3132+len,3132+2*len));
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=bank]");
    await p.click(tool("Kill SMP"));
    await p.click(tool("Back"));
    await p.click("[data-smp=exit]");
    const killed=await moreMod(p);
    assert.equal(killed.readUInt16BE(72),0);
    assert.deepEqual(killed.subarray(1084,3132),before.subarray(1084,3132));
});

test("Classic80 DF0 adds an ADF kit to ST-01 and preserves presets and names in Backup",async t=>{
    const p=await classic80(t);
    await p.click("[data-do=pos]");
    await p.click("#name-tools");
    await p.fill('[aria-label="Pattern name"]',"Opening");
    await p.click(tool("Set name"));
    await backToPattern(p);
    await p.click("[data-do=disk]");
    await saved(p,"Copper Skyline.mod");
    await p.click("#classic-disk .page-two");
    await p.click(tool("DF0:"));
    const adf=await download(p,tool("MOD + SMP to ADF"));
    await p.setInputFiles("#classic-tools input",{name:"Test.adf",mimeType:"application/octet-stream",buffer:adf});
    await p.waitForFunction(()=>document.querySelector("#classic-tools select").length>1);
    await requests(p,"accept","ST-01");
    await p.click(tool("Add to PLST"));
    await p.waitForSelector('#classic-tools p:text("4 presets")');
    await p.click(tool("Back"));
    const data=await download(p,"#backup"),archive=JSON.parse(data);
    assert.equal(archive.patternNames[0][0],"Opening");
    assert.equal(archive.presets.length,4);
    assert.equal(archive.presets[0].disk,"ST-01");
    const chooser=p.waitForEvent("filechooser");
    await p.click("#restore");
    await (await chooser).setFiles({name:"Backup.json",mimeType:"application/json",buffer:data});
    await p.waitForSelector('#disk-status:text("Library restored")');
    await p.click("#exit-disk");
    await p.click("[data-do=pos]");
    await p.click("#preset-tools");
    await p.waitForSelector('#classic-tools p:text("4 presets")');
    assert.doesNotMatch(await p.innerText('[aria-label="Preset list"]'),/missing/);
});

test("PT100 direct registers, Sample 00, Auto FX and Copper",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-do=stop]");
    await p.click("[data-step=volume] output");
    await p.fill(".register-entry","2A");
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>document.querySelector("[data-step=volume] output").textContent==="2A");
    await p.click("[data-step=volume] output",{button:"right"});
    await p.waitForFunction(()=>document.querySelector("[data-step=volume] output").textContent==="00");
    await editTools(p,"Macros");
    for(const [field,value] of [["FX","C"],["High","2"],["Low","0"]]) await moreField(p,field,value);
    await p.click(tool("Store"));
    await p.click(tool("PT"));
    await moreField(p,"Sample","00");
    await moreField(p,"Auto FX","1 / C20");
    await moreField(p,"Notes","Flat");
    await moreField(p,"BlankZero","On");
    await p.click(tool("Copper"));
    await moreField(p,"Colors","Spectrum");
    await p.click(tool("Spread"));
    assert.equal(await p.locator('#classic-tools input[type=color]').nth(2).inputValue(),"#a419a1");
    await backToPattern(p);
    for(const key of ["F6","Space","s","Space","F6"]) await p.keyboard.press(key);
    await p.waitForFunction(()=>document.querySelector('.line.active [data-channel="0"]').textContent.startsWith("Db"));
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.equal(mod.readUInt16BE(1086),0x0c20);
});

test("PT100 volume, displayed range, extend and mix are undoable",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await p.click("#bytes");
    await p.fill(".register-entry","0080");
    await p.keyboard.press("Enter");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0080");
    await p.click("[data-do=sampler]");
    const click=id=>p.click("[data-smp="+id+"]");
    for(const id of ["undo","zoom","tools","tools","tools","display","visible"]) await click(id);
    assert.equal(await p.textContent("#range-size"),"0020");
    await p.selectOption("#amp-from","0");
    await p.selectOption("#amp-to","0");
    await click("amplify");
    await click("volUndo");
    await p.selectOption("#mix-dest","3");
    await click("combine");
    assert.equal(await p.inputValue("#sample-slot"),"3");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0040");
    await click("volUndo");
    await p.waitForFunction(()=>document.querySelector("#bytes").textContent==="0000");
});

test("PT100 VBlank F20 lasts 32 PAL ticks in live play and WAV",async t=>{
    const p=await setup(t),mod=palModule();
    mod[1087]=32;
    mod[1084+16+2]=15;
    mod[1084+16+3]=0;
    await openForWav(p,mod);
    await p.click("#exit-disk");
    await editTools(p,"PT");
    await moreField(p,"Timing","VBlank");
    await moreField(p,"Filter","On");
    await backToPattern(p);
    await p.click("[data-do=play]");
    await p.waitForFunction(()=>document.querySelector("[data-step=speed] output").textContent==="32");
    await p.click("[data-do=stop]");
    await p.click("[data-do=disk]");
    checkWav(await download(p,"#save-wav"),.64);
});

test("PT100 exchange, transpose by instrument and block insert/delete",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await editTools(p,"PT");
    await moreField(p,"Transpose","Sample");
    await p.click(tool("Exchange 01"));
    await p.click(tool("Back"));
    await p.click('[aria-label="Transpose track by 1"]');
    await p.click("#edit-ops .page-two");
    await p.click(tool("Insert block"));
    await p.click(tool("Delete block"));
    await backToPattern(p);
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.equal(mod.readUInt16BE(1084),428);
    assert.equal(mod[1086],0x2f);
    assert.equal(mod.readUInt16BE(1084+8*16),320);
});

test("PT100 Song Record crosses D00 with grid 01",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await editTools(p,"Edit");
    await moreField(p,"Rec grid",1);
    await p.click(tool("PT"));
    await moreField(p,"Record","SONG");
    await backToPattern(p);
    await p.click("[data-do=record]");
    await p.waitForFunction(()=>document.querySelector("[data-step=position] output").textContent==="0001");
    await p.keyboard.press("z");
    await p.keyboard.press("Space");
    await p.click("[data-do=disk]");
    const mod=await download(p,"#save-mod");
    assert.ok(!mod.subarray(2108,2172).equals(palModule().subarray(2108,2172)));
});

test("PT100 sample metronome plays 1F at selected intervals and Delete leaves the bank intact",async t=>{
    const p=await setup(t);
    const mod=palModule();
    mod.copy(mod,20+30*30,20,50);
    mod[42]=mod[43]=mod[48]=0;
    mod[49]=1;
    mod[1087]=125;
    await openForWav(p,mod);
    await p.click("#exit-disk");
    await editTools(p,"PT");
    await moreField(p,"Metro CH","3");
    await moreField(p,"Metro rows","2");
    await moreField(p,"Metro","On");
    await p.click(tool("Delete 01"));
    await backToPattern(p);
    await p.evaluate(()=>{
        const start=AudioBufferSourceNode.prototype.start;
        window.hits=[];
        AudioBufferSourceNode.prototype.start=function(time,...args){
            if(this.buffer.length===64) window.hits.push(time);
            return start.call(this,time,...args);
        };
    });
    await p.click("[data-do=play]");
    await p.waitForFunction(()=>hits.length>=2);
    await p.click("[data-do=stop]");
    assert.ok(Math.abs(await p.evaluate(()=>hits[1]-hits[0])-.24)<.001);
    await p.keyboard.press("Alt+m");
    await p.click("[data-do=disk]");
    const data=await download(p,"#save-mod");
    assert.equal(data.readUInt32BE(1084),0);
    assert.equal(data.readUInt16BE(942),32);
});

test("PT120 PLST filters hex disks, reads sizes and opens independently of POS",async t=>{
    const p=await classic80(t);
    await p.click("[data-do=save]");
    await saved(p,"Sub kick");
    await p.click("#exit-disk");
    await p.click("[data-do=pset]");
    await moreField(p,"Disk","ST-FF");
    await p.click(tool("Add path"));
    await p.waitForSelector('#classic-tools p:text("1 presets")');
    await p.click(tool("Back"));
    await p.click("[data-do=plst]");
    const list=p.locator('[aria-label="Preset list"]');
    await p.waitForFunction(()=>document.querySelector('[aria-label="Preset list"]')?.textContent.endsWith(" B"));
    assert.match(await list.textContent(),/ST-FF.*Sub kick.*\d+ B/);
    await moreField(p,"ST filter 1","ST-01");
    assert.equal(await list.textContent(),"");
    await moreField(p,"ST filter 2","ST-FF");
    assert.match(await list.textContent(),/Sub kick/);
    await p.click(tool("Load slot"));
    await p.click("[data-do=pos]");
    assert.ok(await p.isVisible("#positions"));
});

test("PT120 pattern and track buffers round trip without writing the current pattern",async t=>{
    const p=await classic80(t),before=await moreMod(p);
    await pageTwo(p);
    await p.click(tool("Track / Pattern"));
    await moreField(p,"Mode","Buffer");
    for(const [name,length] of [["Track",256],["Pattern",1024]]){
        const bytes=Buffer.alloc(length);
        bytes.writeUInt32BE(0x01ac1c20,8);
        await upload80(p,"Load "+name,bytes);
        await p.waitForSelector('#classic-tools p:text("'+name+' buffer ready")');
        assert.deepEqual(await download(p,tool("Save "+name)),bytes);
    }
    await backToPattern(p);
    assert.deepEqual(await moreMod(p),before);
    await p.click("[data-do=editop]");
    await p.click("[data-op=pastePattern]");
    await p.keyboard.press("Escape");
    assert.equal((await moreMod(p)).readUInt32BE(1092),0x01ac1c20);
});

test("PT120 FX only shifts, recall, Kill and TransDel",async t=>{
    const p=await setup(t);
    const mod=palModule();
    mod.writeUInt32BE((113<<16)|0x1000,1100);
    await openForWav(p,mod);
    await p.click("#exit-disk");
    for(const key of ["F6","Control+b","ArrowDown","Control+b","Control+c","Space","Alt+Equal","Control+Enter"]) await p.keyboard.press(key);
    await editTools(p,"Edit");
    await p.click(tool("Row tools"));
    await p.click(tool("Recall block"));
    await p.waitForSelector(".marked",{state:"attached"});
    await p.click(tool("TransDel Off"));
    await backToPattern(p);
    const saved=await moreMod(p);
    assert.equal(saved.readUInt32BE(1100),(113<<16)|0x1000);
    assert.equal(saved.readUInt16BE(1118),0xf97);
    await p.click("[data-do=editop]");
    await p.click('[aria-label="Transpose track by 1"]');
    await p.keyboard.press("Escape");
    assert.equal((await moreMod(p)).readUInt32BE(1100),0);
    await editTools(p,"Edit");
    await p.click(tool("Row tools"));
    await p.click(tool("Kill to end"));
    await backToPattern(p);
    assert.equal((await moreMod(p)).readUInt16BE(1118),0);
});

test("PT120 custom split, numeric bank and repeat stop on release",async t=>{
    const p=await classic80(t);
    await p.keyboard.down("NumpadEnter");
    await p.keyboard.press("Numpad0");
    await p.keyboard.up("NumpadEnter");
    await p.waitForFunction(()=>document.querySelector("#sample-slot").value==="31");
    await editTools(p,"Keyboard");
    await p.click(tool("Performance"));
    await moreField(p,"Sample 1","03");
    await moreField(p,"Tone 1","D-2");
    await moreField(p,"Split mode","Custom");
    await moreField(p,"Delay ms",80);
    await backToPattern(p);
    for(const key of ["F1","F6","Space","CapsLock"]) await p.keyboard.press(key);
    await p.keyboard.down("z");
    await p.waitForFunction(()=>+document.querySelector(".line.active").dataset.row>=3);
    await p.keyboard.up("z");
    await p.keyboard.press("Space");
    const mod=await moreMod(p);
    for(let i=0;i<3;i++){
        assert.equal(mod.readUInt16BE(1084+16*i),381);
        assert.equal(mod[1086+16*i]>>4,3);
    }
});

test("PT120 POS edits, recorder pitches and chord in place",async t=>{
    const p=await classic80(t);
    const before=await moreMod(p);
    await p.click("[data-do=sampler]");
    const click=id=>p.click("[data-smp="+id+"]");
    await click("capture");
    assert.equal(await p.locator('select[aria-label="Note"] option').count(),36);
    await p.keyboard.press("Escape");
    for(let i=0;i<4;i++) await click("tools");
    await p.fill("#pt-pos","0010");
    for(const op of ["ptBoost","ptFade","ptEcho","cutBeg"]){
        await click(op);
        assert.ok(await p.isEnabled("[data-smp=ptUndo]"));
        await click("ptUndo");
    }
    await click("mixMode");
    assert.equal(await p.textContent("[data-smp=mixMode]"),"Mix C");
    await click("ptBack");
    await click("exit");
    assert.deepEqual(await moreMod(p),before);
    await editTools(p,"Chord");
    await moreField(p,"Destination","Old");
    await p.fill('[aria-label="Chord bytes"]',"256");
    await p.click(tool("Make chord"));
    await backToPattern(p);
    assert.equal(await p.inputValue("#sample-slot"),"1");
    assert.equal((await moreMod(p)).readUInt16BE(42),128);
    await p.keyboard.press("Control+z");
    assert.deepEqual(await moreMod(p),before);
});

test("PT120 MIDI transport consumes notes 24 to 26 only when enabled",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        navigator.requestMIDIAccess=async()=>{
            window.device=Object.assign(new EventTarget(),{id:"one",state:"connected",name:"Test MIDI"});
            return Object.assign(new EventTarget(),{inputs:new Map([["one",device]])});
        };
    });
    await editTools(p,"Setup");
    await moreField(p,"MIDI","Note");
    await p.waitForSelector("#classic-tools p:text('Test MIDI')");
    await p.click(tool("Keyboard"));
    await p.click(tool("Performance"));
    await moreField(p,"MIDI keys","Transport");
    await backToPattern(p);
    for(const [key,mode] of [[24,"play"],[25,"idle"],[26,"rec"],[25,"idle"]]){
        await p.evaluate(k=>device.dispatchEvent(Object.assign(new Event("midimessage"),{data:new Uint8Array([144,k,100])})),key);
        await p.waitForFunction(m=>document.querySelector("#mode").textContent===m,mode);
    }
});

test("PT120 sample processing preserves the source and applies POS, H/C and first-difference boost",async()=>{
    const {sampleFX}=await import("../script/src/audio/sampleEdits.js");
    const sample={length:6,data:[.5,.5,0,0,0,0],loop:{enabled:false,start:0,length:2}};
    const run=(op,options)=>sampleFX(sample,op,0,6,[],options).data;
    assert.deepEqual(run("ptBoost"),[.625,.5,-.125,0,0,0]);
    assert.deepEqual(run("ptFade"),[.25,.25,0,0,.25,.25]);
    assert.deepEqual(run("ptEcho",{pos:2}),[.5,.5,.25,.25,.125,.125]);
    assert.deepEqual(run("ptEcho",{pos:2,clipMix:true}),[.5,.5,.5,.5,.5,.5]);
    assert.equal(run("ptEcho",{pos:1,clipMix:true})[1],127/128);
    assert.throws(()=>run("ptEcho",{pos:6}),/POS/);
    assert.deepEqual(sample.data,[.5,.5,0,0,0,0]);
});

test("PT140 default keys, row steps, effect memories and RC3 profile",async t=>{
    const p=await setup(t);
    const keys=async(...list)=>{for(const k of list) await p.keyboard.press(k);};
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await keys("F6","Enter");
    await p.waitForSelector('.line.active[data-row="1"]');
    await keys("Backspace","Space","Shift+2","Delete");
    await p.waitForSelector('.line.active[data-row="1"]');
    await keys("Alt+2","Shift+Enter","Space");
    const mod=await moreMod(p);
    assert.equal(mod.readUInt32BE(1084),0xf96);
    assert.equal(mod.readUInt32BE(1100),0);
    assert.equal(mod.readUInt32BE(1116),0xf96);
    await editTools(p,"Setup");
    const profile='[aria-label="Keyboard Profile"]';
    assert.equal(await p.inputValue(profile),"ProTracker 2.3D");
    await p.selectOption(profile,"Triumph");
    await p.reload();
    await p.waitForSelector("#classic");
    await keys("Enter");
    await p.waitForSelector('[data-do=play][aria-pressed=true]');
    await p.click("[data-do=stop]");
    await p.click("[data-do=play]",{button:"right"});
    await p.waitForSelector('[data-do=pattern][aria-pressed=true]');
});

test("PT140 PP20 import, rename and NoSamples",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    const bytes=await download(p,"#pack-pp");
    assert.equal(bytes.toString("ascii",0,4),"PP20");
    await p.fill("#mod-name","Old.mod");
    await saved(p,"Old.mod");
    await p.fill("#mod-name","New.mod");
    await p.click("#rename-file");
    await p.waitForSelector("#disk-status:text('Renamed')");
    assert.equal(await p.inputValue("#files"),"New.mod");
    await p.selectOption("#load-bank",{index:1});
    await p.click("#local-load");
    await p.waitForSelector("#classic-disk",{state:"hidden"});
    const empty=await moreMod(p);
    assert.equal(empty.readUInt16BE(42),0);
    assert.equal(empty.readUInt16BE(1084),428);
    await p.click("[data-do=disk]");
    const c=p.waitForEvent("filechooser");
    await p.click("#open-mod");
    await (await c).setFiles({name:"mod.pal.pp",mimeType:"application/octet-stream",buffer:bytes});
    await p.waitForSelector("#classic-disk",{state:"hidden"});
    assert.equal((await moreMod(p)).readUInt16BE(42),32);
});

test("PT140 byte scaling, tune and undo",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await p.click("[data-do=sampler]");
    const hit=id=>p.click("[data-smp="+id+"]");
    for(let i=0;i<5;i++) await hit("tools");
    await hit("tuneNote");
    await p.selectOption("#tune-level","64");
    await hit("tuneNote");
    await hit("ptUp");
    await p.waitForSelector("#bytes:text('0020')");
    await hit("ptDown");
    await p.waitForSelector("#bytes:text('0040')");
    await hit("end");
    assert.equal(await p.inputValue("#self-pos"),"0040");
    await hit("beg");
    await p.fill("#self-pos","0004");
    await hit("selfMix");
    for(let i=0;i<3;i++) await hit("moreUndo");
    await hit("moreExit");
    const mod=await moreMod(p);
    assert.deepEqual(mod.subarray(-128),palModule().subarray(-128));
});

test("PT140 Polyphonize Block routes each row to the next channel",async t=>{
    const p=await setup(t);
    const mod=palModule();
    mod.writeUInt32BE((381<<16)|0x1000,1100);
    await openForWav(p,mod);
    await p.click("#exit-disk");
    for(const key of ["F6","Control+b","ArrowDown","Control+b","Control+c","F7"]) await p.keyboard.press(key);
    await editTools(p,"Edit");
    await p.click(tool("Row tools"));
    await p.click(tool("Polyphonize Block"));
    await backToPattern(p);
    const out=await moreMod(p);
    assert.equal(out.readUInt16BE(1084+16*16),428);
    assert.equal(out.readUInt16BE(1084+16*17+4),381);
});

test("PT140 Drum Pad preview leaves Edit untouched and Alt opens pad tuning",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    await p.keyboard.press("Alt+Numpad2");
    await p.waitForSelector('#classic-tools[data-page="Keyboard"]');
    assert.equal(await p.inputValue('#classic-tools [aria-label="Pad"]'),"2");
    await p.click(tool("Drum Pad Off"));
    await p.click(tool("Drum Pad On"));
    await p.click(tool("Back"));
    await p.keyboard.press("F7");
    await p.waitForSelector('.line.active[data-row="16"]');
    await p.keyboard.press("Space");
    await p.keyboard.press("Numpad2");
    await p.waitForSelector('.line.active[data-row="16"]');
    const data=await moreMod(p);
    assert.equal(data.readUInt32BE(1084+16*16),0);
});

test("PT140 PowerPacker accepts literal and overlapping streams, rejects truncation",async()=>{
    const {packPP20,unpackPP20}=await import("../script/src/fileformats/pp20.js");
    for(const b of [Buffer.of(255),Buffer.alloc(65534,17),palModule(),readFileSync("tests/fixtures/pbass.iff")]){
        const pp=packPP20(b);
        assert.deepEqual(Buffer.from(unpackPP20(pp)),b);
        assert.throws(()=>unpackPP20(pp.slice(0,-2)),/Invalid/);
    }
});

test("PT140 keep bank, rename sample references and reload by instrument name",async t=>{
    const p=await classic80(t);
    await p.click("[data-do=save]");
    await saved(p,"Sub kick");
    const pp=await download(p,"#pack-pp");
    assert.equal(pp.toString("ascii",0,4),"PP20");
    await p.click("#exit-disk");
    await p.click("[data-do=pset]");
    await p.click(tool("Add path"));
    await p.waitForSelector('#classic-tools p:text("1 presets")');
    await p.click(tool("Back"));
    await p.click("[data-do=save]");
    await p.selectOption("#files","Sub kick");
    await p.fill("#smp-name","Renamed");
    await p.click("#rename-file");
    await p.waitForSelector("#disk-status:text('Renamed')");
    const archive=JSON.parse(await download(p,"#backup"));
    assert.equal(archive.presets[0].key,"Renamed");
    await p.click("#modules");
    await p.selectOption("#load-bank",{index:2});
    const c=p.waitForEvent("filechooser");
    await p.click("#open-mod");
    await (await c).setFiles({name:"mod.pal",mimeType:"application/octet-stream",buffer:palModule()});
    await p.waitForSelector("#classic-disk",{state:"hidden"});
    const kept=await moreMod(p);
    assert.equal(kept.readUInt16BE(1084),428);
    assert.equal(kept.toString("ascii",20,28),"Sub kick");
    await p.click("[data-do=plst]");
    await p.click(tool("Reload Sample"));
    await p.waitForSelector('#classic-tools p:text("1 matches")');
    assert.match(await p.innerText('[aria-label="Preset list"]'),/Renamed/);
});

test("Triumph bank filters source variants, copies to DH0 and loads without changing patterns",async t=>{
    const p=await setup(t,true);
    await p.tap("[data-do=disk]");
    await p.tap("#triumph-bank");
    await p.waitForSelector("#extract[open]");
    assert.equal(await p.locator("#bank-artist option").count(),6);
    assert.equal(await p.locator("#bank-song option").count(),107);
    assert.equal(await p.locator("#mod-sounds option").count(),943);
    assert.equal(await p.locator("#bank-source option").count(),8);
    await p.selectOption("#bank-source",{index:1});
    assert.equal(await p.locator("#bank-type option").count(),16);
    let total=0;
    for(let i=1;i<=15;i++){
        await p.selectOption("#bank-type",String(i));
        const count=await p.locator("#mod-sounds option").count();
        assert.ok(count>0);
        const label=await p.innerText("#bank-type option:checked");
        assert.ok(label.startsWith("TR-"+String(i).padStart(2,"0")) && label.endsWith("("+count+")"));
        total+=count;
    }
    assert.equal(total,943);
    await p.selectOption("#bank-type","3");
    assert.match(await p.innerText("#mod-sounds"),/hihat2/i);
    await p.selectOption("#bank-artist","Clyde");
    await p.selectOption("#bank-song",{label:"Bah"});
    await p.fill("#bank-search","non-existent sound");
    assert.ok(await p.isDisabled("#bank-load"));
    await p.fill("#bank-search","BASSDRUM3");
    assert.equal(await p.locator("#mod-sounds option").count(),0);
    assert.equal(await p.textContent('#bank-type option[value="1"]'),"TR-01  Bass Drums (1)");
    await p.selectOption("#bank-type","1");
    assert.equal(await p.locator("#mod-sounds option").count(),1);
    assert.match(await p.innerText("#bank-source"),/Clyde \/ Bah \/ 01/);
    await p.tap("#mod-listen");
    await p.tap("#mod-stop");
    await p.fill("#extract-name","My drum");
    await p.tap("#copy-sound");
    await p.waitForSelector("#extract-status:text('Copied')");
    await p.tap("#bank-load");
    const mod=await moreMod(p);
    assert.equal(mod.toString("ascii",20,35),"st-01:bassdrum3");
    assert.equal(mod.readUInt16BE(42),1700);
    assert.equal(mod[45],64);
    assert.equal(mod.subarray(1084,2108).some(Boolean),false);
    await p.tap("[data-do=disk]");
    const backup=JSON.parse(await download(p,"#backup"));
    assert.equal(backup.Samples.length,1);
    assert.equal(backup.Samples[0][0],"My drum");
    assert.equal(backup.Samples[0][1].data.length,3400);
    await p.evaluate(()=>{window.open=(...args)=>{window.opened=args;};});
    await p.tap("#mod-archive");
    await p.waitForSelector("#net[open]");
    assert.equal(await p.evaluate(()=>window.opened),undefined);
    await p.fill("#net-query","crosswind 4mat");
    assert.equal(await p.inputValue("#net-list"),"80405");
    await p.tap("#net-close");
});

test("NET searches locally, validates downloads, previews, extracts, copies and loads",async t=>{
    const p=await setup(t);
    const before=await moreMod(p);
    const requests=[];
    await p.route("https://api.modarchive.org/**",route=>{
        const id=new URL(route.request().url()).searchParams.get("moduleid");
        requests.push(id);
        const body=palModule();
        if(id!=="80405") body.write("8CHN",1080);
        return route.fulfill({body,headers:{"Access-Control-Allow-Origin":"*"}});
    });
    await p.click("[data-do=disk]");
    await p.click("#mod-archive");
    await p.fill("#net-query","4mat");
    await p.click("#net-next");
    await p.click("#net-prev");
    await p.fill("#net-query","4mat crosswind");
    assert.equal(await p.inputValue("#net-list"),"80405");
    assert.deepEqual(requests,[]);
    await p.fill("#net-query","#999999");
    await p.click("#net-load");
    await p.waitForSelector("#net-status:text('four-channel')");
    await p.fill("#net-query","80405");
    await p.click("#net-preview");
    await p.waitForSelector("#net-preview[aria-pressed=true]");
    await p.click("#net-stop");
    await p.click("#net-extract");
    await p.waitForSelector("#extract[open]");
    assert.equal(await p.locator("#mod-sounds option").count(),2);
    await p.click("#extract-close");
    await p.click("#net-copy");
    await p.waitForSelector("#net-status:text('Saved to DH0')");
    await p.click("#net-copy");
    await p.waitForSelector("#net-status:text('Already on DH0')");
    assert.deepEqual(requests,["999999","80405"]);
    await p.click("#net-close");
    assert.match(await p.inputValue("#files"),/80405.mod$/);
    assert.deepEqual(await download(p,"#save-mod"),before);
    await p.click("[data-do=disk]");
    await p.click("#mod-archive");
    await p.click("#net-load");
    await p.waitForSelector("#classic-disk",{state:"hidden"});
    assert.equal((await moreMod(p)).toString("ascii",0,9),"PAL check");
});

test("TR0 restores all original PCM bytes, sample lengths and instrument settings",async()=>{
    const {brotliDecompressSync}=await import("node:zlib");
    const {createHash}=await import("node:crypto");
    const {decodeBank}=await import("../script/src/audio/bankCodec.js");
    const raw=brotliDecompressSync(readFileSync("script/src/audio/triumph.bin"));
    const {sounds,capture}=decodeBank(new Uint8Array(raw));
    const variants=sounds.flatMap(item=>item.sources.map(source=>({item,source})));
    assert.equal(variants.length,1221);
    const hash=createHash("sha256");
    for(const {item,source} of variants.sort((a,b)=>a.source.song-b.source.song ||
        parseInt(a.source.slot,16)-parseInt(b.source.slot,16))){
        const {lead,size,...metadata}=source;
        const pcm=capture(item,source);
        assert.equal(pcm.length,size);
        hash.update(JSON.stringify(metadata));
        hash.update(pcm);
    }
    // Reference digest calculated from the original unfiltered TR0 bank.
    assert.equal(hash.digest("hex"),"26f673b56e7f9609afc97fa0affcad985241bae1e0ded913729802d1addeec3e");
});

// Don't register Composer integration tests for tracker-only runs. A Node
// name filter may match a parent suite and include all of its children.
async function skin(p,index){
    await p.click("[data-do=setup]");
    await p.selectOption('[aria-label="Tracker UI"]',{index});
    await p.keyboard.press("Escape");
    await p.waitForSelector("#classic-tools",{state:"hidden"});
}

test("Tracker UI aligns all nine register rows and matches the main button type",async t=>{
    const p=await setup(t,true);
    for(const [width,height] of [[1152,720],[390,844],[844,390]]){
        await p.setViewportSize({width,height});
        for(const index of [1,2,3]){
            await skin(p,index);
            const layout=await p.evaluate(async ()=>{
                await document.fonts.ready;
                const visible=selector=>[...document.querySelectorAll(selector)].filter(el=>el.clientWidth);
                const labels=visible(".registers > div > span,.registers .pos button:first-child,.registers .preset-access button:first-child");
                const values=visible(".registers output");
                const edge=(el,side)=>{
                    const range=document.createRange();
                    range.selectNodeContents(el);
                    return Math.round(range.getBoundingClientRect()[side]);
                };
                const controls=[...labels,...values,...visible(".deck .rack button")];
                if(["NoiseTracker GUI","StarTrekker GUI"].includes(document.querySelector("#classic").dataset.trackerUi)){
                    controls.push(...visible(".star-files button,.deck .info output,.deck-name,.deck-row,.names button,.names input,.roll .line i,#elapsed,.deck-strip button"));
                }
                return {
                    labels:labels.length,values:values.length,
                    starts:new Set(labels.map(el=>edge(el,"left"))).size,
                    ends:new Set(values.map(el=>edge(el,"right"))).size,
                    sizes:new Set(controls.map(el=>getComputedStyle(el).fontSize)).size
                };
            });
            assert.deepEqual(layout,{labels:9,values:9,starts:1,ends:1,sizes:1},`UI ${index} at ${width}x${height}`);
        }
    }
});

test("Tracker UI swaps during playback preserve the MOD and all four main workspaces",async t=>{
    const p=await setup(t);
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.keyboard.press("Space");
    const before=await moreMod(p);
    await p.waitForSelector("#classic-disk",{state:"hidden"});
    await p.click(".channels button:nth-child(2)");
    await p.click("[data-do=play]");
    for(const i of [1,2,3,0]){
        await skin(p,i);
        assert.equal(await p.textContent("#mode"),"play");
        assert.equal(await p.getAttribute(".channels button:nth-child(2)","aria-pressed"),"true");
        assert.equal(await p.getAttribute("#classic","data-tracker-ui"),await p.getAttribute("#classic","data-key-profile"));
        assert.equal(await p.locator(".channels button:visible").count(),4);
        assert.equal(await p.locator(".line.active [data-channel]").count(),4);
    }
    await p.keyboard.press("Space");
    for(const i of [1,2,3,0]){
        await skin(p,i);
        if(i!==0)await p.click("[data-deck=more]");
        for(const id of ["sampler","editop"]){
            await p.click("[data-do="+id+"]");
            await p.waitForSelector(id==="sampler"?"#sampler":"#edit-ops");
            await p.keyboard.press("Escape");
        }
        assert.deepEqual(await moreMod(p),before);
        await p.waitForSelector("#classic-disk",{state:"hidden"});
    }
});

test("Tracker UI pad, bank, polyphonic mode, keyboard map and ProTracker lock",async t=>{
    const p=await setup(t);
    const key=k=>p.keyboard.press(k);
    for(const id of [2,3]){
        await skin(p,id);
        await key("ShiftRight+NumpadDecimal");
        assert.equal(await p.inputValue("#sample-slot"),"8");
        assert.equal(await p.textContent("#mode"),"idle");
        await key("NumpadEnter+NumpadDecimal");
        assert.equal(await p.inputValue("#sample-slot"),"24");
        for(const label of ["Preview","Write",...(id===3?["Poly"]:[]),"Pad Off"]){
            await key("NumpadDecimal");
            await p.waitForSelector('[data-deck=pad]:text("'+label+'")');
        }
    }
    await p.click("[data-do=setup]");
    await p.click('button:text-is("Lock ProTracker keys")');
    await p.click('#classic-tools button:text-is("Key Map")');
    await key("ShiftRight");
    await key("Space");
    await key("z");
    await key("Escape");
    await p.waitForSelector("#key-map",{state:"hidden"});
    await key("Escape");
    await p.reload();
    await p.waitForSelector('#classic[data-tracker-ui^="Star"][data-key-profile^="ProTracker"]');
    await key("NumpadDecimal");
    assert.equal(await p.inputValue("#sample-slot"),"8");
    await skin(p,2);
    assert.equal(await p.getAttribute("#classic","data-key-profile"),"ProTracker 2.3D");
});

test("Tracker UI StarTrekker insertion, undo, NoiseTracker transpose and track clipboard",async t=>{
    const p=await setup(t);
    const hit=async(...keys)=>{for(const k of keys)await p.keyboard.press(k);};
    const note=(row,ch,pitch)=>p.waitForSelector('.line[data-row="'+row+'"] [data-channel="'+ch+'"] i:first-child:text-is("'+pitch+'")');
    await skin(p,3);
    await hit("Space","F1","z","x","F6","Enter");
    await note(1,0,"C-1");
    await note(0,0,"---");
    await hit("Backspace");
    await note(0,0,"C-1");
    await hit("Control+z");
    await note(1,0,"C-1");
    await hit("F10","q","F10","Enter");
    await note(63,0,"---");
    await hit("Control+z");
    await note(63,0,"C-2");
    await hit("F6","Space");
    await skin(p,2);
    await hit("Shift+F2");
    await note(1,0,"C#1");
    await hit("Insert","c","Escape","Tab","Insert","v","Escape");
    await note(1,1,"C#1");
    await hit("Control+z");
    await note(1,1,"---");
});

test("Tracker UI StarTrekker GUI keeps file shortcuts and swaps tools without moving the four tracks",async t=>{
    const p=await setup(t);
    await skin(p,3);
    assert.equal(await p.getAttribute("#classic","data-tracker-ui"),"StarTrekker GUI");
    assert.equal(await p.textContent(".deck-name"),"Triumph Tracker");
    const roll=p.locator(".roll"),before=await roll.boundingBox();
    assert.ok(before.height>=360);
    assert.equal(await p.locator(".star-files button:visible:not(.brand)").count(),4);
    await p.click("[data-deck=more]");
    assert.ok(await p.locator(".star-files").isHidden());
    assert.ok(await p.locator("[data-deck=generate]").isVisible());
    assert.deepEqual(await roll.boundingBox(),before);
    await p.click("[data-deck=more]");
    await p.keyboard.press("Space");
    await p.waitForSelector("#status:text('Enter +')");
    assert.deepEqual(await roll.boundingBox(),before);
    await skin(p,0);
    assert.ok(await p.locator(".info [data-do=save]").isVisible());
});

test("Tracker UI NoiseTracker GUI identifies Triumph and keeps More above the pattern",async t=>{
    const p=await setup(t);
    await skin(p,2);
    await p.waitForSelector(".deck-name:text-is('Triumph Tracker')");
    const roll=p.locator(".roll"),before=await roll.boundingBox();
    assert.ok(before.height>=360);
    await p.click("[data-deck=more]");
    assert.ok(await p.locator(".nt-spectrum").isHidden());
    assert.ok(await p.locator("[data-do=editop]").isVisible());
    assert.deepEqual(await roll.boundingBox(),before);
    await p.click("[data-deck=more]");
    assert.ok(await p.locator(".nt-spectrum").isVisible());
    assert.deepEqual(await roll.boundingBox(),before);
});

test("Tracker UI Soundtracker sorts presets by sample name and retains the selection",async t=>{
    const p=await classic80(t);
    await skin(p,1);
    assert.equal(await p.getAttribute("#classic","data-tracker-ui"),"Soundtracker GUI");
    await p.click("[data-deck=more]");
    for(const [slot,name] of [["1","Sub kick"],["3","Pulse bass"]]){
        await p.selectOption("#sample-slot",slot);
        await p.click("[data-do=save]");
        await saved(p,name);
        await p.click("#exit-disk");
        await p.click("[data-do=pset]");
        await p.click(tool("Add path"));
        await p.waitForSelector('#classic-tools p:text("'+(slot==="1"?1:2)+' presets")');
        if(slot==="1")await p.click(tool("Back"));
    }
    const list=p.locator('[aria-label="Preset list"]');
    await list.selectOption("0");
    await p.click(tool("Sort A-Z"));
    await p.waitForSelector('[aria-label="Preset list"] option:first-child:text("Pulse bass")',{state:"attached"});
    assert.match(await list.locator("option:checked").textContent(),/Sub kick/);
    await p.click(tool("Back"));
    await p.click("[data-do=plst]");
    await p.waitForSelector('[aria-label="Preset list"] option:checked:text("Sub kick")',{state:"attached"});
});

test("Tracker UI FFT distinguishes the two lowest bass bins in both spectrum panels",async t=>{
    const p=await setup(t);
    await skin(p,1);
    await p.evaluate(()=>{
        const read=AnalyserNode.prototype.getByteFrequencyData;
        AnalyserNode.prototype.getByteFrequencyData=function(data){
            if(!window.tone && this.fftSize===1024){
                const tone=window.tone=this.context.createOscillator();
                const gain=this.context.createGain();
                gain.gain.value=0.01;
                tone.frequency.value=this.context.sampleRate/this.fftSize;
                tone.connect(gain).connect(this);
                tone.start();
            }
            read.call(this,data);
        };
    });
    for(const index of [1,2]){
        if(index===2)await skin(p,index);
        for(const bin of [index,3-index]){
            await p.waitForFunction(()=>window.tone);
            await p.evaluate(n=>{tone.frequency.value=n*tone.context.sampleRate/1024;},bin);
            await p.waitForFunction(n=>{
                const ctx=document.querySelector(".nt-spectrum").getContext("2d");
                const height=x=>{
                    const data=ctx.getImageData(x,0,1,96).data;
                    let y=95;
                    while(y>=0 && data[y*4+1]>80)y--;
                    return 95-y;
                };
                const noise=document.querySelector("#classic").dataset.trackerUi.startsWith("Noise");
                const difference=noise?height(16)-height(34):height(6)-height(20);
                return difference*(n===1?1:-1)>2;
            },bin);
        }
    }
});

test("Tracker UI Soundtracker has four live VUs and remembers an explicit Off",async t=>{
    const p=await setup(t);
    await skin(p,1);
    await p.click("[data-deck=more]");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.click("[data-deck=more]");
    const meters=p.locator(".roll .meters i");
    assert.equal(await meters.count(),4);
    await p.waitForSelector(".nt-spectrum");
    await p.waitForFunction(()=>document.querySelector(".nt-spectrum").getContext("2d")
        .getImageData(0,95,448,1).data.some((value,i)=>i%4===2&&value>100));
    await p.waitForFunction(()=>[...document.querySelectorAll(".roll .meters i")].some(el=>Number(el.dataset.level)>0));
    await p.click(".channels button:first-child");
    await p.waitForFunction(()=>document.querySelector(".roll .meters i").dataset.level==="0");
    const [header,roll]=await Promise.all([".deck-strip",".roll"].map(selector=>p.locator(selector).boundingBox()));
    assert.ok(Math.abs(header.y+header.height-roll.y)<2);
    await p.click("[data-do=stop]");
    await p.click("[data-do=setup]");
    await p.selectOption('[aria-label="VU"]',"off");
    await p.reload();
    await p.waitForSelector('#classic[data-tracker-ui^="Sound"]');
    assert.ok(await p.locator(".meters").isHidden());
    await skin(p,2);
    assert.ok(await p.locator(".meters").isVisible());
    await skin(p,3);
    assert.ok(await p.locator(".meters").isVisible());
    await skin(p,0);
    assert.equal(await p.locator(".names [data-deck]").count(),0);
});

const musician=name=>'#musician-tools button:text-is("'+name+'")';
async function openMusician(p,name){
    await p.click("[data-do=editop]");
    await p.click("#edit-ops .music-link");
    await p.click(musician(name));
}
async function undoMusic(p){
    await p.click("[data-do=editop]");
    await p.click("#edit-ops [data-do=undo]");
}

test("Workshop all five tools open and fit in every classic profile",async t=>{
    const p=await classic80(t);
    for(const index of [1,2,3,0]){
        await skin(p,index);
        if(index)await p.click("[data-deck=more]");
        await p.click("[data-do=editop]");
        await p.click("#edit-ops .music-link");
        for(const name of ["Fit Rows","Tune Assist","Breakbeat","Loop A-B","Song Arranger"]){
            await p.click(musician(name));
            assert.equal(await p.textContent("#musician-tools h2"),name);
            assert.equal(await p.locator("#musician-tools section").evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,name);
            await p.click(musician("Back"));
        }
        await p.click(musician("Back"));
        await p.keyboard.press("Escape");
    }
});
test("Workshop Move remaps Bxx, preserves order on Undo and replays on Redo",async t=>{
    const p=await setup(t),file=palModule();
    file[1084+15*16+2]=11; file[1084+15*16+3]=1;
    await openForWav(p,file);await p.click("#exit-disk");
    await requests(p,"accept");
    const original=await moreMod(p);
    await openMusician(p,"Song Arranger");
    await p.click(musician("Move"));
    assert.match(await p.innerText(".workshop-info"),/B01 > B00/);
    await p.click(musician("Use"));
    const moved=await moreMod(p);
    assert.equal(moved[952],1);
    assert.equal(moved[1084+15*16+3],0);
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
    await p.keyboard.press("Control+y");
    assert.deepEqual(await moreMod(p),moved);
});

const workshopField=label=>'#musician-tools [aria-label="'+label+'"]';
// A single C-2 voice with an independently constructed 8-bit instrument.
function workshopMod(data,loop=false){
    const file=Buffer.alloc(1084+1024+data.length);
    file.write("PAL check");file.write("Workshop",20);
    file.writeUInt16BE(data.length/2,42);file[45]=48;
    for(let i=0;i<31;i++)file.writeUInt16BE(1,48+30*i);
    if(loop)file.writeUInt16BE(data.length/2,48);
    file[950]=1;file[951]=127;file.write("M.K.",1080);
    file.writeUInt16BE(428,1084);file[1086]=16;
    file.set(data,2108);
    return file;
}
async function workshopPage(t,file){
    const p=await setup(t);
    await openForWav(p,file);
    await p.click("#exit-disk");
    return p;
}
function checkTone(pcm,offset,stride,hz){
    const edges=[];
    for(let i=4400;i<43000;i++){
        const at=offset+i*stride;
        if(pcm.readInt16LE(at-stride)<=0&&pcm.readInt16LE(at)>0)edges.push(i);
    }
    const measured=44100*(edges.length-1)/(edges.at(-1)-edges[0]);
    assert.ok(Math.abs(1200*Math.log2(measured/hz))<=10,measured+" Hz vs "+hz+" Hz");
}
test("Workshop Tune Assist exports the requested pitch for short and long loops",async t=>{
    for(const [length,cycles,note,hz] of [[32,1,"A-4",440],[64,1,"A-3",220],[128,1,"A-2",110],[3200,100,"A-4",440]]){
        const sine=Array.from({length},(_,i)=>Math.round(96*Math.sin(i*2*Math.PI*cycles/length)));
        const p=await workshopPage(t,workshopMod(sine,true));
        const before=await moreMod(p);
        await openMusician(p,"Tune Assist");
        await p.selectOption(workshopField("Target"),note);
        await p.selectOption(workshopField("Dest"),"Replace");
        assert.match(await p.innerText(".workshop-info"),/Target .*Hz .*Result .*Hz/);
        await p.click(musician("Use"));
        await p.click("[data-do=disk]");
        const pending=p.waitForEvent("download");
        await p.click("#save-mod");
        const path=await (await pending).path(),saved=readFileSync(path);
        const ext=spawnSync("ffmpeg",["-v","error","-f","libopenmpt","-i",path,"-t","1","-ac","1","-ar","44100","-f","s16le","-"]);
        if(ext.error?.code==="ENOENT")t.diagnostic("FFmpeg unavailable, checking tracker WAV only");
        else{
            assert.equal(ext.status,0,String(ext.stderr));
            checkTone(ext.stdout,0,2,hz);
        }
        await p.keyboard.press("Control+z");assert.deepEqual(await moreMod(p),before);
        await p.keyboard.press("Control+y");assert.deepEqual(await moreMod(p),saved);
        await p.close();
        const replay=await workshopPage(t,saved);
        await replay.click("[data-do=disk]");
        await replay.selectOption("#wav-mix","amiga");
        checkTone(await download(replay,"#save-wav"),44,4,hz);
        await replay.close();
    }
});
test("Workshop Tune Assist protects noise and rejects targets above the playback limit",async t=>{
    let seed=23;
    const noise=Array.from({length:4096},()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>24));
    const sine=Array.from({length:32},(_,i)=>Math.round(96*Math.sin(i*Math.PI/16)));
    for(const [data,error] of [[noise,/Unstable pitch/],[sine,/Target too high/]]){
        const p=await workshopPage(t,workshopMod(data,true)),original=await moreMod(p);
        await openMusician(p,"Tune Assist");
        await p.selectOption(workshopField("Note"),"C-1");
        await p.selectOption(workshopField("Target"),"B-7");
        await p.click(musician("Use"));
        assert.match(await p.textContent("#musician-tools p"),error);
        await p.click(musician("Back"));await p.click(musician("Back"));await p.keyboard.press("Escape");
        assert.deepEqual(await moreMod(p),original);
        await p.close();
    }
});

test("Workshop silent PCM cannot create notes, slices or a tuned instrument",async t=>{
    const p=await workshopPage(t,workshopMod(Buffer.alloc(6000)));
    const before=await moreMod(p);
    await openMusician(p,"Breakbeat");
    await p.click(musician("Detect"));
    assert.equal(await p.locator(workshopField("Slice")+" option").count(),0);
    for(const btn of ["Write","Split SMP","Rhythm"]){
        await p.click(musician(btn));
        assert.match(await p.textContent("#musician-tools p"),/No hits/);
    }
    await p.click(musician("Back"));await p.click(musician("Tune Assist"));
    await p.click(musician("Use"));
    assert.match(await p.textContent("#musician-tools p"),/Unstable pitch/);
    await p.click(musician("Back"));await p.click(musician("Back"));await p.keyboard.press("Escape");
    assert.deepEqual(await moreMod(p),before);
});
function pulseTrain(positions){
    const pcm=Buffer.alloc(6000);
    for(const pos of positions)for(let i=0;i<60;i++)pcm[pos+i]=Math.round(100*Math.sin(i*Math.PI/8));
    return workshopMod(pcm);
}
test("Workshop Detect preserves lead-in, warns on clipped 9xx and writes only real hits",async t=>{
    for(const [start,mode] of [[0,"Separate"],[252,"Separate"],[1008,"Separate"],[1008,"9xx"]]){
        const hits=[start,start+2016,start+4032];
        const p=await workshopPage(t,pulseTrain(hits)),before=await moreMod(p);
        await openMusician(p,"Breakbeat");
        await p.click(musician("Detect"));
        assert.deepEqual(await p.locator(workshopField("Slice")+" option").allTextContents(),hits.map((v,i)=>(i+1)+" / "+v));
        if(start===1008)assert.match(await p.textContent("#musician-tools p"),/9xx cuts/);
        await p.selectOption(workshopField("Mode"),mode);
        await p.selectOption(workshopField("Channel"),"2");
        await p.click(musician("Write"));
        const after=await moreMod(p);
        const rows=Array.from({length:64},(_,y)=>y).filter(y=>after.readUInt16BE(1088+y*16));
        assert.deepEqual(rows,start===1008?[1,3,5]:[0,2,4]);
        for(const [i,y] of rows.entries()){
            const fx=after.readUInt16BE(1090+16*y)&4095;
            if(mode==="9xx")assert.equal(fx,0x904+i*8);
            else{
                const tick=Math.round(hits[i]/8287/.02)-6*y;
                assert.equal(fx,tick?0xed0+tick:0);
                assert.equal(after[1090+16*y]>>4,2+i);
            }
        }
        await p.keyboard.press("Control+z");assert.deepEqual(await moreMod(p),before);
        await p.keyboard.press("Control+y");assert.deepEqual(await moreMod(p),after);
        await p.close();
    }
});
test("Workshop rapid attacks cannot overwrite another hit on the same row",async t=>{
    const p=await workshopPage(t,pulseTrain([0,420,2016])),before=await moreMod(p);
    await openMusician(p,"Breakbeat");
    await p.selectOption(workshopField("Channel"),"2");
    await p.click(musician("Write"));
    assert.match(await p.textContent("#musician-tools p"),/Collision at row 0/);
    await p.click(musician("Back"));await p.click(musician("Back"));await p.keyboard.press("Escape");
    assert.deepEqual(await moreMod(p),before);
});
test("Workshop Fit Rows follows note periods, CIA and PAL VBlank",async t=>{
    const p=await classic80(t);
    const before=await moreMod(p);
    for(const [note,period,rows,speed,bpm] of [["F-2",320,8,5,150],["C-1",856,32,6,138],["C-2",428,12,4,0]]){
        if(!bpm){
            await editTools(p,"PT");
            await moreField(p,"Timing","VBlank");
            await backToPattern(p);
        }
        await openMusician(p,"Fit Rows");
        for(const [key,value] of Object.entries({Note:note,Rows:rows,Speed:speed,BPM:bpm||125}))
            await p.selectOption(workshopField(key),String(value));
        await p.click(musician("Use"));
        const saved=await moreMod(p);
        const bytes=saved.readUInt16BE(42+30*4)*2;
        const expected=rows*speed*(bpm?2.5/bpm:.02);
        assert.ok(Math.abs(bytes-expected*3546895/period)<=1);
        await p.keyboard.press("Control+z");
        assert.deepEqual(await moreMod(p),before);
    }
});
test("Workshop shared patterns stay linked within each copied or cloned section",async t=>{
    const file=palModule();
    file[950]=3;file[954]=0;
    const p=await workshopPage(t,file),before=await moreMod(p);
    for(const [op,order] of [["Copy",[0,1,0,0,1,0]],["Repeat",[0,1,0,0,1,0,0,1,0]],["Clone",[0,1,0,2,3,2]]]){
        await openMusician(p,"Song Arranger");
        await p.selectOption(workshopField("To"),"2");
        await p.click(musician(op));
        await p.click(musician("Use"));
        const mod=await moreMod(p);
        assert.deepEqual([...mod.subarray(952,952+mod[950])],order);
        if(op==="Clone")assert.deepEqual(mod.subarray(1084,1084+2048),mod.subarray(1084+2048,1084+4096));
        await p.keyboard.press("Control+z");assert.deepEqual(await moreMod(p),before);
        await p.keyboard.press("Control+y");assert.deepEqual(await moreMod(p),mod);
        await p.keyboard.press("Control+z");
    }
});

test("Workshop Fit Rows and Tune Assist create independent samples with Undo",async t=>{
    const p=await classic80(t),original=await moreMod(p);
    await openMusician(p,"Fit Rows");
    assert.match(await p.innerText(".workshop-info"),/15912 bytes/);
    await p.click(musician("Preview"));
    await p.click(musician("Use"));
    assert.equal((await moreMod(p)).readUInt16BE(20+4*30+22),7956);
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
    await p.click('[aria-label="Increase sample"]');
    await p.click('[aria-label="Increase sample"]');
    await openMusician(p,"Tune Assist");
    assert.match(await p.innerText(".workshop-info"),/Hz/);
    await p.click(musician("Tuned"));
    await p.click(musician("Use"));
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
});
test("Workshop Breakbeat keys, rhythm and separate samples",async t=>{
    const p=await classic80(t);await requests(p,"accept");
    const original=await moreMod(p);
    await openMusician(p,"Breakbeat");
    await p.click(musician("Add"));
    await p.keyboard.press("z");
    assert.equal(await p.inputValue(workshopField("Slice")),"0");
    await p.selectOption(workshopField("Channel"),"2");
    await p.click(musician("Rhythm"));
    await p.waitForSelector(".workshop-info:text('timing error')");
    await p.click(musician("Write"));
    const mod=await moreMod(p);
    assert.equal(mod[1084+16+4+2]&15,9);
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
    await openMusician(p,"Breakbeat");
    await p.click(musician("Add"));
    await p.selectOption(workshopField("Mode"),"Separate");
    await p.selectOption(workshopField("Channel"),"2");
    await p.click(musician("Write"));
    assert.ok((await moreMod(p)).readUInt16BE(20+5*30+22));
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
});
test("Workshop Bank preserves break timing with EDx, Tools and POS offer shortcuts",async t=>{
    const p=await classic80(t);await requests(p,"accept");
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=tools]");
    await p.click("[data-smp=assist]");
    await p.waitForSelector('#musician-tools[data-page="Tune Assist"]');
    await p.click(musician("Back"));
    await p.click("[data-smp=main]");
    await p.click("[data-smp=bank]");
    await p.click(tool("Breakbeat"));
    const wave=p.locator("#musician-tools canvas");
    const box=await wave.boundingBox();
    await wave.click({position:{x:box.width*.63,y:box.height/2}});
    await p.selectOption(workshopField("Mode"),"Separate");
    await p.selectOption(workshopField("Channel"),"2");
    await p.click(musician("Write"));
    await p.click("[data-smp=exit]");
    const mod=await moreMod(p);
    assert.equal(mod[1084+16+4+2]&15,14);
    assert.equal(mod[1084+16+4+3],0xd2);
    await p.click("[data-do=pos]");
    await p.click("#song-tools");
    await p.click(tool("Song Arranger"));
    await p.waitForSelector(workshopField("Order preview"));
});

test("Workshop A-B includes both sides of a tempo-adjusted D00 break",async t=>{
    const p=await workshopPage(t,palModule());
    await p.evaluate(()=>{
        const proto=AudioBufferSourceNode.prototype,start=proto.start;
        proto.start=function(...args){
            if(this.loop&&this.buffer?.numberOfChannels===2){
                const left=this.buffer.getChannelData(0);
                window.section={duration:this.buffer.duration,crossings:[0,1].map(half=>{
                    const offset=half*left.length/2;
                    let cycles=0;
                    for(let i=offset+1;i<offset+left.length/2;i++)if(left[i-1]<=0&&left[i]>0)cycles++;
                    return cycles;
                })};
            }
            return start.apply(this,args);
        };
    });
    await openMusician(p,"Loop A-B");
    await p.selectOption(workshopField("Start row"),"14");
    await p.selectOption(workshopField("End POS"),"1");
    await p.selectOption(workshopField("End row"),"1");
    await p.click(musician("Loop"));
    await p.waitForFunction(()=>window.section);
    const {duration,crossings}=await p.evaluate(()=>window.section);
    assert.equal(duration,.4);
    // The previous slide holds at ~173 Hz, then the next pattern starts at ~259 Hz.
    assert.ok(Math.abs(crossings[0]-34.6)<2,JSON.stringify(crossings));
    assert.ok(Math.abs(crossings[1]-51.8)<2,JSON.stringify(crossings));
    await p.keyboard.press("Space");
});

test("Workshop A-B keeps ringing notes, updates on a loop boundary and follows Undo",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());await p.click("#exit-disk");
    await p.evaluate(()=>{
        const proto=AudioBufferSourceNode.prototype,play=proto.start;
        window.loopRenders=[];
        proto.start=function(...args){
            if(this.loop&&this.buffer?.numberOfChannels===2){
                const left=this.buffer.getChannelData(0);
                window.loopRenders.push({start:args[0],duration:this.buffer.duration,
                    energy:left.reduce((v,x)=>v+x*x,0)});
            }
            return play.apply(this,args);
        };
    });
    await openMusician(p,"Loop A-B");
    await p.selectOption(workshopField("Start row"),"1");
    await p.selectOption(workshopField("End row"),"3");
    await p.click(musician("Loop"));
    await p.waitForFunction(()=>window.loopRenders.length===1);
    await p.keyboard.press("Delete");
    await p.waitForFunction(()=>window.loopRenders.length>=2);
    await p.keyboard.press("Control+z");
    await p.waitForFunction(()=>window.loopRenders.length>=3);
    const [first,edited,restored]=await p.evaluate(()=>window.loopRenders);
    assert.ok(first.energy>0);
    assert.ok(Math.abs(first.duration-.3)<.00003);
    assert.equal(edited.energy,0);
    assert.equal(restored.energy,first.energy);
    const cycles=(edited.start-first.start)/first.duration;
    assert.ok(Math.abs(cycles-Math.round(cycles))<.000001);
    await p.keyboard.press("Space");
});

test("Workshop Song Arranger clone and editable cross-position loop",async t=>{
    const p=await classic80(t);await requests(p,"accept");
    const original=await moreMod(p);
    await openMusician(p,"Song Arranger");
    await p.click(musician("Clone"));
    await p.click(musician("Listen"));
    await p.waitForSelector("iframe[data-wav-renderer]",{state:"detached"});
    await p.click(musician("Use"));
    const mod=await moreMod(p);
    assert.equal(mod[950],3);assert.equal(mod[954],2);
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
    await openMusician(p,"Loop A-B");
    await p.selectOption(workshopField("Start row"),"48");
    await p.selectOption(workshopField("End POS"),"1");
    await p.selectOption(workshopField("End row"),"15");
    await p.click(musician("Loop"));
    await p.waitForSelector("iframe[data-wav-renderer]",{state:"detached"});
    await p.keyboard.press("z");
    await p.waitForTimeout(300);
    assert.ok(await p.evaluate(()=>!!document.querySelector("#classic").stopAB));
    await p.keyboard.press("Space");
    assert.ok(await p.evaluate(()=>!document.querySelector("#classic").stopAB));
    assert.notDeepEqual(await moreMod(p),original);
});

test("Musician Hot Swap compares MOD and TR0 and undoes the global change",async t=>{
    const p=await classic80(t);
    await requests(p,"accept");
    const original=await moreMod(p);
    await openMusician(p,"Hot Swap");
    await p.selectOption('#musician-tools [aria-label=Source]',"MOD");
    await p.selectOption('[aria-label="Swap samples"]',"2");
    await p.waitForSelector('#musician-tools div:text("Pulse bass")');
    await p.click(musician("B / Loop"));
    await p.waitForSelector("iframe[data-wav-renderer]",{state:"detached"});
    await p.click(musician("A Original"));
    await p.selectOption('#musician-tools [aria-label=Source]',"TR0");
    await p.waitForFunction(()=>document.querySelector('[aria-label="Swap samples"]').length>900);
    await p.selectOption('[aria-label="Swap samples"]',"3");
    await p.selectOption('[aria-label="Swap samples"]',"2");
    await p.waitForSelector('#musician-tools div:text("bytes"),#musician-tools div:text(" B / Vol")');
    await p.click(musician("Use SMP 01"));
    await p.waitForSelector("#musician-tools",{state:"hidden"});
    const changed=await moreMod(p);
    assert.notDeepEqual(changed.subarray(20,50),original.subarray(20,50));
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
});

test("Musician Keep Last captures idle keys, saves a riff with samples and pastes with one Undo",async t=>{
    const p=await classic80(t);
    await requests(p,"accept","Test phrase");
    const original=await moreMod(p);
    await p.keyboard.press("z");
    await p.waitForTimeout(240);
    await p.keyboard.press("x");
    await openMusician(p,"Keep Last");
    await p.waitForSelector('#musician-tools p:text("2 notes")');
    await p.click(musician("Save Riff"));
    await p.waitForSelector('#musician-tools p:text("Saved Test phrase")');
    await p.click(musician("Back"));
    await p.click(musician("Riff Library"));
    await p.waitForSelector('#musician-tools p:text("plays at song tempo")');
    await p.selectOption('#musician-tools [aria-label="Start row"]',"60");
    await p.selectOption('#musician-tools [aria-label=Paste]',"Replace");
    await p.click(musician("Listen"));
    await p.waitForSelector('#musician-tools p:text("2 cells")');
    await p.click(musician("Use"));
    await p.waitForSelector("#musician-tools",{state:"hidden"});
    const changed=await moreMod(p);
    assert.notDeepEqual(changed.subarray(1084+60*16,1084+61*16),original.subarray(1084+60*16,1084+61*16));
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),original);
    await p.click("[data-do=disk]");
    const backup=JSON.parse((await download(p,"#backup")).toString());
    assert.equal(backup.Riffs[0][0],"riff:Test phrase");
    assert.ok(backup.Riffs[0][1].samples[1].data.length);
    const chooser=p.waitForEvent("filechooser");
    await p.click("#restore");
    await (await chooser).setFiles({name:"Backup.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(backup))});
    await p.waitForSelector('#disk-status:text("Library restored")');
    await p.click("#exit-disk");
    await p.click("[data-do=new]");
    await p.click("#clear-all");
    const empty=await moreMod(p);
    await openMusician(p,"Riff Library");
    await p.waitForSelector('#musician-tools p:text("plays at song tempo")');
    await p.click(musician("Use"));
    await p.waitForSelector("#musician-tools",{state:"hidden"});
    const pasted=await moreMod(p);
    assert.deepEqual(pasted.subarray(20,50),original.subarray(20,50));
    assert.ok(pasted.readUInt16BE(1084)>0);
    await undoMusic(p);
    assert.deepEqual(await moreMod(p),empty);
});

test("Musician Loop Finder uses even boundaries and restores the sample with Sampler Undo",async t=>{
    const p=await classic80(t);
    await p.selectOption("#sample-slot","4");
    const original=await moreMod(p);
    await p.click("[data-do=sampler]");
    for(let n=0;n<2;n++)await p.click("[data-smp=tools]");
    await p.click("[data-smp=finder]");
    await p.click(musician("Loop"));
    await p.click(musician("Use"));
    await p.click("[data-smp=loopundo]");
    await p.keyboard.press("Escape");
    assert.deepEqual(await moreMod(p),original);
});

test("Musician Channel Doctor locates silent triggers without writing notes",async t=>{
    const p=await classic80(t);
    await p.selectOption("#sample-slot","8");
    await p.keyboard.press("Space");
    await p.keyboard.press("z");
    await p.keyboard.press("Space");
    const before=await moreMod(p);
    await openMusician(p,"Channel Doctor");
    await p.click(musician("Scan"));
    await p.waitForSelector('#musician-tools option:text("Empty sample")',{state:"attached"});
    await p.selectOption('[aria-label="Channel findings"]',"0");
    await p.click(musician("Solo"));
    await p.click(musician("Go To"));
    assert.deepEqual(await moreMod(p),before);
});

test("Musician Keep Last preserves MIDI velocity during playback after Stop",async t=>{
    const p=await classic80(t);
    await p.evaluate(()=>{
        navigator.requestMIDIAccess=async()=>{
            window.device=Object.assign(new EventTarget(),{id:"one",state:"connected",name:"Test MIDI"});
            return Object.assign(new EventTarget(),{inputs:new Map([["one",device]])});
        };
    });
    await editTools(p,"Setup");
    await p.locator('#classic-tools [aria-label="MIDI CH"]').selectOption("16");
    await p.locator('#classic-tools [aria-label="MIDI"]').selectOption("Velocity");
    await p.waitForSelector("#classic-tools p:text('Test MIDI')");
    await backToPattern(p);
    await p.keyboard.press("F1");
    await requests(p,"accept","Midi take");
    await p.click("[data-do=play]");
    await p.waitForTimeout(240);
    await p.evaluate(()=>{
        for(const data of [[159,60,100],[143,60,0]])
            device.dispatchEvent(Object.assign(new Event("midimessage"),{data:new Uint8Array(data)}));
    });
    await p.click("[data-do=stop]");
    await openMusician(p,"Keep Last");
    await p.click(musician("Save Riff"));
    await p.waitForSelector('#musician-tools p:text("Saved Midi take")');
    await p.click(musician("Back"));
    await p.click(musician("Back"));
    await p.keyboard.press("Escape");
    await p.click("[data-do=disk]");
    const data=JSON.parse((await download(p,"#backup")).toString());
    const n=data.Riffs[0][1].rows[0][0];
    assert.deepEqual([n.period,n.effect,n.param],[428,12,50]);
});

test("Musician Riff Library saves a track with empty rows and transposes into an empty song",async t=>{
    const p=await classic80(t);
    await requests(p,"accept","Sparse");
    await openMusician(p,"Riff Library");
    await p.click(musician("Save Block"));
    await p.waitForSelector('#musician-tools p:text("Saved Sparse")');
    await p.click(musician("Back"));
    await p.click(musician("Back"));
    await p.keyboard.press("Escape");
    const original=await moreMod(p);
    await p.click("[data-do=new]");
    await p.click("#clear-all");
    await openMusician(p,"Riff Library");
    await p.waitForSelector('#musician-tools p:text("plays at song tempo")');
    await p.selectOption('#musician-tools [aria-label="Transpose"]',"1");
    await p.click(musician("Use"));
    await p.waitForSelector("#musician-tools",{state:"hidden"});
    const mod=await moreMod(p);
    assert.ok(mod.readUInt16BE(1084)>0 && mod.readUInt16BE(1084)<original.readUInt16BE(1084));
});

test("History shortcuts preserve notes across register edits and branch after Go To",async t=>{
    const p=await setup(t),key=k=>p.keyboard.press(k);
    const vol=p.locator("[data-step=volume] output");
    const cell=p.locator('.line.active [data-channel="0"]');
    await key("Space");await key("z");await key("Space");await key("Home");
    await p.click('[aria-label="Decrease volume"]');
    await key("Control+z");
    await p.waitForSelector('[data-step=volume] output:text("40")');
    assert.match(await cell.textContent(),/^C-/);
    await key("Control+Shift+z");
    await p.waitForSelector('[data-step=volume] output:text("3F")');
    await key("Shift+z");await key("Shift+y");
    await p.click("[data-do=editop]");await p.click("#open-history");
    const list=p.locator("#edit-history select");
    assert.equal(await list.inputValue(),"2");
    await list.selectOption("0");
    await p.click('#edit-history button:text-is("Go To")');
    await p.waitForSelector('[data-step=volume] output:text("40")');
    assert.match(await cell.textContent(),/^---/);
    await p.click('#edit-history button:text-is("Exit")');
    await p.waitForSelector("#edit-ops",{state:"hidden"});
    await key("Control+y");
    await p.waitForFunction(()=>document.querySelector('.line.active [data-channel="0"]').textContent.startsWith("C-"));
    await p.click('[aria-label="Decrease fine"]');
    await key("Control+y");
    assert.equal(await vol.textContent(),"40");
});

test("History sample edits, Clear All and Clear Song round trip across screens",async t=>{
    const p=await classic80(t);
    await requests(p,"accept");
    const before=await moreMod(p);
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=reverse]");
    await p.click("[data-smp=exit]");
    const reversed=await moreMod(p);
    assert.ok(!before.equals(reversed));
    for(const clear of ["#clear-all","#clear-song"]){
        await p.click("[data-do=new]");
        await p.click(clear);
        await p.waitForSelector("#classic-clear",{state:"hidden"});
        const empty=await moreMod(p);
        await p.keyboard.press("Control+z");
        assert.ok((await moreMod(p)).equals(reversed));
        await p.keyboard.press("Control+z");
        assert.ok((await moreMod(p)).equals(before));
        await p.keyboard.press("Control+y");
        await p.keyboard.press("Control+y");
        assert.ok((await moreMod(p)).equals(empty));
        await p.keyboard.press("Control+z");
    }
});

test("History order insert and remove restore POS, PAT and module bytes",async t=>{
    const p=await classic80(t);
    const before=await moreMod(p);
    await p.click("[data-do=insert]");
    const inserted=await moreMod(p);
    assert.equal(inserted[950],3);
    await p.keyboard.press("Control+z");
    assert.ok((await moreMod(p)).equals(before));
    await p.keyboard.press("Control+y");
    await p.waitForSelector('[data-step=position] output:text("01")');
    assert.ok((await moreMod(p)).equals(inserted));
    await p.click("[data-do=remove]");
    await p.keyboard.press("Control+z");
    assert.ok((await moreMod(p)).equals(inserted));
});

test("History Record undoes individual notes without stopping until a sample edit",async t=>{
    const p=await classic80(t);
    await p.click('[aria-label="Decrease volume"]');
    await p.click("[data-do=record]");
    await p.waitForSelector('#mode:text("rec")');
    for(const k of ["z","x"]){await p.waitForTimeout(250);await p.keyboard.press(k);}
    for(let i=0;i<2;i++){
        await p.keyboard.press("Control+z");
        assert.equal(await p.textContent("#mode"),"rec");
    }
    await p.keyboard.press("Control+z");
    await p.waitForSelector('#mode:text("idle")');
    await p.waitForSelector('[data-step=volume] output:text("38")');
});

test("History caps steps, drops old PCM and clears only on successful module load",async t=>{
    const p=await setup(t);
    await p.evaluate(()=>{
        const [up,down]=document.querySelectorAll('[data-step=volume] button');
        for(let i=0;i<1050;i++)(i%2?up:down).click();
    });
    const count=async()=>{
        await p.click("[data-do=editop]");
        await p.click("#open-history");
        const total=await p.locator("#edit-history option").count()-1;
        await p.click('#edit-history button:text-is("Exit")');
        await p.waitForSelector("#edit-ops",{state:"hidden"});
        return total;
    };
    assert.equal(await count(),1024);
    const bytes=Buffer.concat([palModule(),Buffer.alloc(65536,17)]);
    bytes.writeUInt16BE(32800,42);
    await openForWav(p,bytes);
    await p.click("#exit-disk");
    assert.equal(await count(),0);
    await p.click("[data-do=sampler]");
    await p.evaluate(async()=>{
        for(let i=0;i<135;i++){
            document.querySelector("[data-smp=reverse]").click();
            await Promise.resolve();
        }
    });
    await p.click("[data-smp=exit]");
    const total=await count();
    assert.ok(total>16&&total<135);
    await requests(p);
    const picker=p.waitForEvent("filechooser");
    await p.click("[data-do=load]");
    await (await picker).setFiles({name:"cancel.mod",mimeType:"application/octet-stream",buffer:palModule()});
    await p.click('#pt-requester [data-answer="cancel"]');
    assert.equal(await count(),total);
});

test("History text, held volume and all four tracker layouts",async t=>{
    const p=await setup(t);
    await p.fill("#song-title","My song");
    await p.keyboard.press("Enter");
    const b=p.locator('[aria-label="Decrease volume"]');
    await b.hover();await p.mouse.down();await p.waitForTimeout(650);await p.mouse.up();
    await p.keyboard.press("Control+z");
    await p.waitForSelector('[data-step=volume] output:text("40")');
    assert.equal(await p.inputValue("#song-title"),"My song");
    await p.keyboard.press("Control+z");
    assert.equal(await p.inputValue("#song-title"),"new song");
    for(const i of [1,2,3,0]){
        await skin(p,i);
        if(i)await p.click("[data-deck=more]");
        await p.click("[data-do=editop]");
        await p.click("#open-history");
        assert.equal(await p.locator("#edit-history option").count(),3);
        await p.keyboard.press("Escape");
        await p.waitForSelector("#edit-ops",{state:"hidden"});
    }
});

test("History interleaves Sampler and pattern edits and targets the original instrument",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    const original=await moreMod(p);
    await p.keyboard.press("Space");await p.keyboard.press("z");await p.keyboard.press("Space");
    const note=await moreMod(p);
    assert.ok(!original.equals(note));
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=reverse]");
    await p.click("[data-smp=exit]");
    const reverse=await moreMod(p);
    assert.ok(!note.equals(reverse));
    await p.selectOption("#sample-slot","2");
    await p.keyboard.press("Meta+z");
    await p.waitForFunction(()=>document.querySelector("#sample-slot").value==="1");
    assert.ok((await moreMod(p)).equals(note));
    await p.click("[data-do=sampler]");
    await p.click("[data-smp=undo]");
    await p.waitForSelector("#sampler:visible");
    await p.click("[data-smp=exit]");
    assert.ok((await moreMod(p)).equals(original));
    for(let i=0;i<2;i++)await p.keyboard.press("Meta+Shift+z");
    assert.ok((await moreMod(p)).equals(reverse));
});

test("History restores finetune, loop, sample name and manual tempo without capturing playback",async t=>{
    const p=await setup(t);
    await openForWav(p,palModule());
    await p.click("#exit-disk");
    const original=await moreMod(p);
    await p.click('[aria-label="Increase fine"]');
    await p.click('[aria-label="Decrease loop"]');
    await p.click("[data-do=editop]");
    await p.fill("#instrument-name","New sine");
    await p.keyboard.press("Tab");
    await p.keyboard.press("Escape");
    await p.click('[aria-label="Increase bpm"]');
    await p.click("[data-do=play]");await p.waitForTimeout(300);await p.click("[data-do=stop]");
    await p.click("[data-do=editop]");await p.click("#open-history");
    assert.equal(await p.locator("#edit-history select").inputValue(),"4");
    await p.selectOption("#edit-history select","0");
    await p.click('#edit-history button:text-is("Go To")');
    await p.click('#edit-history button:text-is("Exit")');
    await p.waitForSelector("#edit-ops",{state:"hidden"});
    assert.ok((await moreMod(p)).equals(original));
});
