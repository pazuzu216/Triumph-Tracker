import {test,before,after} from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {createServer} from "vite";
import {palModule} from "./pal.mjs";
let server,browser;
before(async()=>{
    server=await createServer({server:{hmr:false,host:"127.0.0.1",port:0}});
    await server.listen();
    browser=await chromium.launch();
});
after(async()=>{await browser?.close();await server?.close()});
async function open(t){
    const p=await browser.newPage();
    t.after(()=>p.close());
    await p.goto(server.resolvedUrls.local[0]+"dev.html");
    await p.waitForSelector("#classic");
    await p.evaluate(async()=>{window.library=await import("/script/src/ui/classicLibrary.js")});
    return p;
}
test("A queued audio tick after Stop cannot schedule another batch",async t=>{
    const p=await open(t);
    const heard=await p.evaluate(()=>{
        const ctx={currentTime:0,createScriptProcessor:()=>({connect(){},disconnect(){}})};
        const clock=new window.WAAClock(ctx),events=[];
        clock.start();
        clock.setTimeout(()=>events.push("stale"),1);
        clock.stop();
        ctx.currentTime=1;
        clock._tick();
        clock.start();
        clock.setTimeout(()=>{events.push("new");clock.stop()},1);
        clock.setTimeout(()=>events.push("after stop"),1.01);
        ctx.currentTime=2.01;
        clock._tick();
        return events;
    });
    assert.deepEqual(heard,["new"]);
});
test("DH0 move follows sample through root, drawers, collision and rename",async t=>{
    const p=await open(t);
    const states=await p.evaluate(async()=>{
        const lib=window.library,out=[];
        const from=["ST-01","Hat"],to=["ST-02","Hat"];
        await lib.addPresetDisk("ST-01",[["Hat",{data:[1,2]}]]);
        await lib.write("Recovery","favorites",[JSON.stringify(from)]);
        await lib.createDrawer("ST-02");
        async function check(key){
            const fav=await lib.read("Recovery","favorites");
            const presets=await lib.read("Recovery","presets");
            out.push([JSON.parse(fav[0]),presets[0].key,(await lib.read("Samples",key)).data]);
        }
        await lib.moveSample(from,"Hat");
        await check("Hat");
        for(const dest of [["missing","Hat"],"Used"]){
            if(dest==="Used")await lib.write("Samples","Used",{data:[4]});
            try{await lib.moveSample("Hat",dest);throw Error("Move should have failed")}
            catch(e){if(e.message==="Move should have failed")throw e}
            await check("Hat");
        }
        await lib.moveSample("Hat",to);
        await check(to);
        await lib.rename("Samples",to,["ST-02","New"]);
        await check(["ST-02","New"]);
        return out;
    });
    assert.deepEqual(states,["Hat","Hat","Hat",["ST-02","Hat"],["ST-02","New"]].map(k=>[k,k,[1,2]]));
});
test("Concurrent ST disk imports preserve both preset lists in a backup",async t=>{
    const p=await open(t);
    const result=await p.evaluate(async()=>{
        const lib=window.library;
        await Promise.all(["ST-01","ST-02"].map(disk=>lib.addPresetDisk(disk,[["kick",{data:[1,2]}]])));
        const archive=JSON.parse(await (await lib.backup()).text());
        return archive.presets.map(e=>e.disk).sort();
    });
    assert.deepEqual(result,["ST-01","ST-02"]);
});

test("Interleaved piano, sample edits and history preserve each MOD",async t=>{
    const p=await open(t);
    let seed=Number(process.env.QA_SEED??42);
    const random=n=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>8)%n;
    const snapshot=()=>p.evaluate(()=>Array.from(new Uint8Array(window.library.snapshot())));
    await p.evaluate(async data=>{
        const tr=(await import("/script/src/tracker.js")).default;
        window.historyTest=(await import("/script/src/ui/stateManager.js")).default;
        await tr.processFile(Uint8Array.from(data).buffer,"pal.mod","");
    },[...palModule()]);
    const versions=[await snapshot()];
    for(let i=0;i<72;i++){
        if(random(5)===0){
            await p.click("[data-do=sampler]");
            await p.click("[data-smp=reverse]");
            await p.click("[data-smp=exit]");
        }else{
            await p.keyboard.press("Space");
            await p.keyboard.press("zsxdcvgbhnjm"[random(12)]);
            await p.keyboard.press("Space");
        }
        const count=await p.evaluate(()=>window.historyTest.getHistory().undo.length);
        const next=await snapshot();
        if(count===versions.length)versions.push(next);
        else assert.deepEqual(next,versions.at(-1));
    }
    assert.ok(versions.length>30);
    for(const direction of ["undo","redo"]){
        for(let i=1;i<versions.length;i++){
            const index=direction==="undo"?versions.length-1-i:i;
            await p.keyboard.press(direction==="undo"?"Control+z":"Control+y");
            const actual=await snapshot();
            const diff=actual.findIndex((n,j)=>n!==versions[index][j]);
            assert.equal(diff,-1,direction+" "+index+" byte "+diff);
            assert.equal(actual.length,versions[index].length);
        }
    }
    const last=versions.at(-1);
    await p.evaluate(async bytes=>{
        const tr=(await import("/script/src/tracker.js")).default;
        await tr.processFile(Uint8Array.from(bytes).buffer,"reload.mod","");
    },last);
    assert.deepEqual(await snapshot(),last);
});

import {watchRequests} from "./requester.mjs";

test("Channel Doctor counts played rows once across offline render boundaries",async t=>{
    const p=await open(t);
    await watchRequests(p);
    await p.reload();
    await p.waitForFunction(()=>document.querySelector("#song-title")?.value);
    const original=palModule();
    const data=Buffer.concat([original.subarray(0,1084),Buffer.alloc(5*1024),original.subarray(1084+2048)]);
    data[950]=5;
    data.set([0,1,2,3,4],952);
    data.writeUInt32BE(0x01ac8000,1084+3*1024+16*4);
    const file=p.waitForEvent("filechooser");await p.click("[data-do=load]");await (await file).setFiles({name:"probe.mod",mimeType:"application/octet-stream",buffer:data});
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="PAL check");
    await p.click("[data-do=editop]");await p.click("#edit-ops .music-link");await p.click('#musician-tools button:text-is("Channel Doctor")');
    await p.selectOption('#musician-tools [aria-label="Scan"]',{label:"Song"});await p.click('#musician-tools button:text-is("Scan")');
    await p.waitForSelector('#musician-tools option:text("Empty sample")',{state:"attached",timeout:15000});
    assert.deepEqual(await p.locator('#musician-tools [aria-label="Channel findings"] option').allTextContents(),["Pos 3 Pat 3 Row 4 CH1 Empty sample"]);
});

test("DH0 load keeps version and names together during another tab's save",async t=>{
    const ctx=await browser.newContext();
    t.after(()=>ctx.close());
    const p=await ctx.newPage(),q=await ctx.newPage();
    await watchRequests(p,"manual");
    for(const page of [p,q]){
        await page.goto(server.resolvedUrls.local[0]+"dev.html");
        await page.waitForSelector("#classic");
    }
    async function fixture(tag){
        const m=palModule();
        m.fill(0,0,20);
        m.write("Version "+tag);
        await q.evaluate(async ({tag,bytes})=>{
            const lib=await import("/script/src/ui/classicLibrary.js");
            const tr=(await import("/script/src/tracker.js")).default;
            tr.getSong().patternNames=["Name "+tag];
            await lib.saveModule("Shared.mod",Uint8Array.from(bytes).buffer,true);
        },{tag,bytes:[...m]});
    }
    await fixture("A");
    await p.bringToFront();
    await p.click('[data-do=disk]');await p.selectOption('#files','Shared.mod');await p.click('#local-load');await p.waitForSelector('#pt-requester [data-answer="accept"]');
    await fixture("B");
    await p.click('#pt-requester [data-answer="accept"]');await p.waitForFunction(()=>document.querySelector("#song-title")?.value.startsWith('Version'));
    await p.click("[data-do=pos]");await p.click("#name-tools");
    assert.equal(await p.inputValue("#song-title"),"Version A");
    assert.equal(await p.inputValue('[aria-label="Pattern name"]'),"Name A");
});

test("Concurrent favorite updates preserve both keys and reject missing samples",async t=>{
    const p=await open(t);
    const result=await p.evaluate(async()=>{
        const lib=window.library;
        for(const key of ["A","B"])await lib.write("Samples",key,{data:[1,2]});
        await Promise.all(["A","B"].map(key=>lib.toggleFavorite(key)));
        await lib.toggleFavorite("missing").then(()=>{throw Error("accepted absent key")},()=>{});
        return (await lib.read("Recovery","favorites")).map(x=>JSON.parse(x)).sort();
    });
    assert.deepEqual(result,["A","B"]);
});

test("Four PAL voices retain distinct onset, period, Cxx level and cut",async t=>{
    const p=await open(t);
    const m=palModule();
    m.fill(0,1084,1084+2048);
    const periods=[428,381,320,285];
    for(const [c,period] of periods.entries()){
        const at=1084+c*4;
        m.writeUInt32BE(period*65536+0x1c30,at+c*16);
        m.writeUInt16BE(0xc18,at+8*16+2);
        m.writeUInt16BE(0xc00,at+12*16+2);
    }
    const voices=await p.evaluate(async data=>{
        const f=document.createElement("iframe");
        f.dataset.wavRenderer="";
        f.src="dev.html";
        await new Promise(resolve=>{f.onload=resolve;document.body.append(f)});
        const {traces,rate}=await f.contentWindow.renderSong({buffer:Uint8Array.from(data).buffer,
            bpm:125,speed:6,scopes:true},()=>{});
        return traces.map(x=>{
            const hz=rate/8;
            const part=(a,b)=>x.slice(Math.round(a*hz),Math.round(b*hz));
            const rms=a=>Math.sqrt(a.reduce((sum,n)=>sum+n*n,0)/a.length);
            const wave=part(.42,.92);
            return {start:x.findIndex(n=>Math.abs(n)>1)/hz,
                pitch:2*wave.filter((n,i)=>i&&n>0&&wave[i-1]<=0).length,
                ratio:rms(part(1.05,1.4))/rms(wave),end:rms(part(1.55,2))};
        });
    },[...m]);
    assert.equal(voices.length,4);
    for(const [c,v] of voices.entries()){
        const why="CH"+(c+1)+" "+JSON.stringify(v);
        assert.ok(Math.abs(v.start-c*.12)<.005,why);
        assert.ok(Math.abs(v.pitch-3546895/periods[c]/64)<3,why);
        assert.ok(Math.abs(v.ratio-.5)<.05,why);
        assert.equal(v.end,0,why);
    }
});

test("DH0 aborts the whole save on a late quota failure",async t=>{
    const p=await open(t);
    const state=await p.evaluate(async()=>{
        const lib=window.library;
        const name="Keep.mod";
        await lib.saveModule(name,Uint8Array.of(1).buffer);
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,key){
            if(key==="recent")throw new DOMException("Disk full","QuotaExceededError");
            return put.call(this,value,key);
        };
        let error;
        try{await lib.saveModule(name,Uint8Array.of(2).buffer,true)}
        catch(e){error=e.name}
        finally{IDBObjectStore.prototype.put=put}
        const [bytes]=await lib.readSong("Modules",name);
        return [error,new Uint8Array(bytes)[0],await lib.read("Recovery","saves"),
            (await lib.read("Recovery","history:"+name))?.length||0];
    });
    assert.deepEqual(state,["QuotaExceededError",1,1,0]);
});
