import {watchRequests} from "./requester.mjs";
import {spawnSync} from "node:child_process";
import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";
import {testServer} from "./https.mjs";

test("HTTPS service worker, cold offline editor, waiting upgrade and fresh profile restore",async t=>{
    const build=process.env.COMPOSER_BUILD||"server";
    const server=await testServer(build,process.env.RC3_PREVIOUS);
    t.after(()=>server.close());
    const browser=await chromium.launch({channel:"chromium",args:["--no-proxy-server","--ignore-certificate-errors-spki-list="+server.spki]});
    t.after(()=>browser.close());
    const context=await browser.newContext();
    const failures=[];
    async function open(profile=context,path=""){
        const page=await profile.newPage();
        page.setDefaultTimeout(30000);
        await watchRequests(page, "accept", "Offline kit");
        page.on("pageerror",e=>failures.push(e.message));
        page.on("requestfailed",r=>{if (r.resourceType()!=="other") failures.push(r.url());});
        await page.goto(server.url+path,{waitUntil:"domcontentloaded"});
        await page.waitForSelector("#classic");
        await page.waitForFunction(()=>navigator.serviceWorker.controller && document.querySelector("#offline").textContent.includes("Ready offline"));
        return page;
    }
    async function download(page,id){
        const next=page.waitForEvent("download");
        await page.click(id);
        return readFileSync(await (await next).path());
    }

    let p=await open();
    const old=!!process.env.RC3_PREVIOUS;
    const title="Triumph Tracker 2.0";
    const previousVersion=process.env.PWA_PREVIOUS_VERSION||"RC3";
    const prior=old?"Triumph Tracker 2.0 – Evolution "+previousVersion:title;
    async function identity(previous){
        const manifest=await p.evaluate(async()=>await (await fetch(document.querySelector("link[rel=manifest]").href)).json());
        const name=previous?prior:title;
        assert.equal(manifest.name,name);
        assert.equal(manifest.short_name,previous?"Evolution "+previousVersion:"Triumph 2.0");
        assert.ok((await p.title()).startsWith(name+" "));
        assert.equal(await p.textContent("#classic .plate .wide"),name);
        assert.equal(await p.textContent("#classic .plate .compact"),previous?"EVO "+previousVersion:"TT 2.0");
        if(!previous){
            const icons=await p.evaluate(async icons=>{
                const paths=[...icons.map(i=>i.src),...Array.from(document.querySelectorAll('link[rel*="icon"]'),a=>a.href)];
                return Promise.all(paths.map(async url=>{
                    const response=await fetch(url);
                    return [new URL(url,location.href).pathname.split("/").pop(),Array.from(new Uint8Array(await response.arrayBuffer()))];
                }));
            },manifest.icons);
            for(const [file,bytes] of icons)assert.ok(readFileSync(build+"/"+file).equals(Buffer.from(bytes)),file);
            assert.ok(icons.some(([file])=>file.startsWith("icon16-")));
        }
        return manifest;
    }
    const manifest=await identity(old);
    assert.equal(manifest.display,"standalone");
    assert.equal(manifest.start_url,"./");
    const files=await p.evaluate(async()=>{
        const [key]=await caches.keys();
        return (await (await caches.open(key)).keys()).map(r=>r.url);
    });
    for (const path of ["sampleEditor-","coverWorker-","recoveryWorker-","recorderWorklet-","triumph-grid-","woff2","icon512.png","spritesheet_v6.png"])
        assert.ok(files.some(url=>url.includes(path)),path);
    assert.ok(files.some(url=>url.endsWith(".wasm") && url.includes("brotli")));
    assert.ok(files.some(url=>url.endsWith(".wasm")&&url.includes("ort-wasm")));
    assert.ok(!files.some(url=>/\.(onnx|gguf)$/.test(url)));
    assert.ok(files.some(url=>/triumph-.*\.bin$/.test(url)));
    assert.ok(!files.includes(server.url+"latest.html"));
    server.setOffline(true);
    await p.close();
    // The explicit latest link must still work offline, including audio rendering.
    p=await open(context,"latest.html");
    await p.click("[data-do=disk]");
    await identity(old);
    await p.click("#mod-archive");
    await p.fill("#net-query","4mat crosswind");
    assert.equal(await p.inputValue("#net-list"),"80405");
    await p.click("#net-close");
    await p.click("#triumph-bank");
    await p.waitForSelector("#extract[open]");
    assert.equal(await p.locator("#mod-sounds option").count(),943);
    await p.selectOption("#bank-type","9");
    assert.match(await p.innerText("#mod-sounds"),/guitar/i);
    await p.click("#mod-listen");
    await p.click("#extract-close");
    await p.click("#exit-disk");
    await p.click("[data-do=help]");
    assert.match(await p.innerText("#classic-help .credit"),/BassoonTracker by Steffest/);
    assert.equal(await p.getAttribute(".credit a","href"),"https://github.com/steffest/BassoonTracker");
    await p.click("#credits summary");
    await p.waitForSelector("#bassoon-license");
    const license=readFileSync("license.txt","utf8").replaceAll("\r\n","\n");
    assert.match(license,/Copyright \(c\) 2017 Steffest/);
    assert.equal((await p.textContent("#bassoon-license")).replaceAll("\r\n","\n"),license);
    assert.equal(readFileSync(build+"/license.txt","utf8").replaceAll("\r\n","\n"),license);
    await p.click("#credits summary");
    await p.click("#audio-credits summary");
    await p.waitForFunction(()=>document.querySelector("#audio-licenses").textContent.includes("Xiph"));
    await p.click("[data-do=effects]");
    await p.fill("#fx-lookup","447");
    await p.click("#fx-play");
    await p.waitForSelector("#fx-pattern .playing");
    await p.fill("#fx-lookup","EFF");
    await p.click("#fx-play");
    await p.waitForSelector("#fx-pattern .playing");
    await p.click("#fx-close");
    await p.click("[data-do=close]");
    await p.click("[data-do=help]");
    await p.click("[data-do=demo]");
    await p.waitForFunction(()=>Number(document.querySelector(".line.active")?.dataset.row)>1);
    await p.click("[data-do=stop]");
    async function checkFitRows(){
        await p.click("[data-do=editop]");
        await p.click("#edit-ops .music-link");
        await p.click('#musician-tools button:text-is("Fit Rows")');
        await p.click('#musician-tools button:text-is("Preview")');
        assert.match(await p.innerText(".workshop-info"),/15912 bytes/);
        await p.click('#musician-tools button:text-is("Back")');
        await p.click('#musician-tools button:text-is("Back")');
        await p.keyboard.press("Escape");
    }
    const fromRC2=old && previousVersion==="RC2";
    if(!fromRC2)await checkFitRows();
    await p.click("[data-do=sampler]");
    await p.waitForSelector("#sampler canvas");
    await p.click('[data-smp="reverse"]');
    await p.click('[data-smp="undo"]');
    await p.click('[data-smp="exit"]');
    await p.click("[data-do=editop]");
    await p.click("#pt-loops");
    await p.keyboard.press("Escape");
    await p.fill("#song-title","Offline");
    await p.click("[data-do=disk]");
    await p.click("#local-save");
    await p.waitForSelector("#disk-status:text('Saved')");
    await p.click("#classic-disk .page-two");
    await p.click("#classic-tools nav button:text-is('Check')");
    await p.waitForSelector("#classic-tools pre:text('Samples')");
    await p.click("#classic-tools footer button");
    const wav=await download(p,"#save-wav");
    assert.equal(wav.length,44+Math.round(15.36*44100)*4);
    for (const [format,codec] of [["flac","flac"],["m4a","aac"],["mp3","mp3"]]){
        await p.selectOption("#song-format",format);
        const pending=p.waitForEvent("download");
        await p.click("#save-wav");
        const file=await pending;
        assert.equal(file.suggestedFilename(),"Offline."+format);
        const path=await file.path();
        const probe=spawnSync("ffprobe",["-v","error","-show_streams","-of","json",path]);
        assert.ok(readFileSync(path).length>10000);
        if (probe.error?.code==="ENOENT") {t.diagnostic("ffprobe unavailable");continue;}
        assert.equal(probe.status,0,String(probe.stderr));
        const [info]=JSON.parse(probe.stdout).streams;
        assert.equal(info.codec_name,codec);
        assert.equal(info.channels,2);
        assert.equal(info.sample_rate,"44100");
        assert.ok(Math.abs(Number(info.duration)-15.36)<.06);
        const decoded=spawnSync("ffmpeg",["-v","error","-i",path,"-f","s16le","-"],{maxBuffer:4000000});
        if (decoded.error?.code==="ENOENT") {t.diagnostic("ffmpeg unavailable");continue;}
        assert.equal(decoded.status,0,String(decoded.stderr));
        const pcm=decoded.stdout,ref=wav.subarray(44);
        assert.ok(pcm.some(x=>x!==0));
        if(format==="flac"){
            let max=0;
            assert.equal(pcm.length,ref.length);
            for(let i=0;i<pcm.length;i+=2)max=Math.max(max,Math.abs(pcm.readInt16LE(i)-ref.readInt16LE(i)));
            // Separate Web Audio renders can straddle a PCM rounding boundary.
            // amiga.test.mjs requires bit equality with shared input samples.
            assert.ok(max<=1,"Independent WAV/FLAC renders differ by "+max);
        }
        else for(const channel of [0,1]){
            const power=b=>{
                let energy=0;
                for(let i=channel*2;i<b.length;i+=4)energy+=b.readInt16LE(i)**2;
                return energy;
            };
            const a=power(pcm),b=power(ref);
            assert.ok(Math.abs(a-b)<=.35*b+pcm.length,format+" channel "+channel+" energy");
        }
    }
    await p.click("#samples");
    await p.click("#new-drawer");
    await p.waitForFunction(()=>document.querySelector("#drawer").value==="Offline kit");
    await p.click("#local-save");
    await p.waitForSelector("#disk-status:text('Saved Sub kick')");
    await p.close();
    p=await open();
    await p.click("[data-do=disk]");
    await p.selectOption("#files","Offline.mod");
    await p.click("#local-load");
    await p.waitForFunction(()=>document.querySelector("#song-title").value==="Offline");
    await p.click("[data-do=disk]");
    const archive=await download(p,"#backup");
    const mod=await download(p,"#save-mod");
    assert.equal(mod.toString("ascii",0,7),"Offline");
    assert.equal(mod.toString("ascii",1080,1084),"M.K.");
    server.setOffline(false);
    await p.fill("#song-title","Unsaved");
    // A new navigation can attach to the previous worker immediately after
    // close(). Observe activation from outside the app scope before reopening.
    const observer=await context.newPage();
    const cdp=await context.newCDPSession(observer);
    await cdp.send("ServiceWorker.enable");
    const activation=new Promise(resolve=>{
        let pending;
        cdp.on("ServiceWorker.workerVersionUpdated",({versions})=>{
            for(const v of versions){
                if(v.scriptURL!==server.url+"sw.js") continue;
                if(v.status==="installed") pending=v.versionId;
                if(v.versionId===pending && v.status==="activated") resolve();
            }
        });
    });
    const oldCaches=await p.evaluate(()=>caches.keys());
    server.upgrade();
    await p.evaluate(async()=>{await (await navigator.serviceWorker.ready).update();});
    await p.waitForFunction(()=>document.querySelector("#offline").textContent.includes("Update ready"));
    const latest=await context.newPage();
    await latest.goto(await p.locator("#offline a").evaluate(a=>a.href));
    assert.equal(latest.url(),server.url+"latest.html");
    if(process.env.TRACKER_ONLY){
        await latest.click("[data-do=disk]");
        await latest.click("#classic-disk .page-two");
        await latest.click('#classic-tools button:text-is("Check")');
        await latest.waitForSelector('#classic-tools button:text-is("MOD Doctor")');
    }else{
        await latest.click("[data-do=editop]");
        await latest.click("#edit-ops .page-two");
        await latest.click('#classic-tools button:text-is("Composer")');
        await latest.click("#classic-tools .composer-cover");
        assert.equal(await latest.inputValue('#classic-tools [aria-label="Mode"]'),"Cover");
    }
    await latest.close();
    assert.equal(await p.inputValue("#song-title"),"Unsaved");
    await p.click("[data-do=disk]");
    await p.fill("#mod-name","Second.mod");
    await p.click("#local-save");
    await p.waitForSelector("#disk-status:text('Saved')");
    await p.close();
    let timeout;
    try {
        await Promise.race([activation,new Promise((_,reject)=>{
            timeout=setTimeout(()=>reject(Error("Update did not activate")),30000);
        })]);
    }finally{
        clearTimeout(timeout);
        await observer.close();
    }
    p=await open();

    await identity(false);
    const versions=await p.evaluate(()=>caches.keys());
    assert.equal(versions.length,1);
    assert.ok(!oldCaches.includes(versions[0]));
    if(process.env.RC3_PREVIOUS){
        server.setOffline(true);
        await p.close();
        p=await open();
        await identity(false);
        if(fromRC2){
            await p.click("[data-do=help]");
            await p.click("[data-do=demo]");
            await p.waitForFunction(()=>Number(document.querySelector(".line.active")?.dataset.row)>1);
            await p.click("[data-do=stop]");
            await checkFitRows();
        }
        assert.equal(await p.evaluate(()=>performance.getEntriesByType("resource").some(r=>r.name.includes("/dev-")&&r.name.endsWith(".js"))),true);
        server.setOffline(false);
    }
    await p.click("[data-do=disk]");
    await p.selectOption("#files","Second.mod");
    await p.close();

    const fresh=await open(await browser.newContext());
    await fresh.click("[data-do=disk]");
    await fresh.waitForSelector("#disk-status:text('Empty')");
    const choosing=fresh.waitForEvent("filechooser");
    await fresh.click("#restore");
    await (await choosing).setFiles({name:"backup.json",mimeType:"application/json",buffer:archive});
    await fresh.waitForSelector("#disk-status:text('Library restored')");
    await fresh.click("#samples");
    await fresh.selectOption("#drawer","Offline kit");
    await fresh.selectOption("#files","Sub kick");
    await fresh.click("#modules");
    await fresh.selectOption("#files","Offline.mod");
    await fresh.click("#local-load");
    await fresh.waitForFunction(()=>document.querySelector("#song-title").value==="Offline");
    await fresh.click("[data-do=disk]");
    assert.deepEqual(await download(fresh,"#save-mod"),mod);
    await fresh.click("[data-do=editop]");
    assert.equal(await fresh.getAttribute("#pt-loops","aria-pressed"),"true");
    assert.deepEqual(failures,[]);
});
