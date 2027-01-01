import {preview} from "vite";
import {chromium} from "playwright";
const server=await preview({build:{outDir:"server"},preview:{port:0,open:false}});
const b=await chromium.launch();
try {
const p=await b.newPage({viewport:{width:1152,height:720}});
p.setDefaultTimeout(5000);
const click=s=>p.click(s);
const capture=async name=>{
    await p.mouse.move(1,1);
    await p.waitForTimeout(350);
    await p.screenshot({path:"docs/"+name+".png"});
};
// Show the regular year-round logo even during the Christmas season.
await p.clock.setFixedTime(new Date("2026-07-01T12:00:00Z"));
await p.goto(server.resolvedUrls.local[0]);
await click("[data-do=help]");
await click("[data-do=demo]");
await p.waitForFunction(()=>Number(document.querySelector(".line.active")?.dataset.row)>10);
await capture("classic");
await click("[data-do=stop]");
await click("[data-do=sampler]");
await capture("sampler");
await click('[data-smp="exit"]');
await click("[data-do=editop]");
await click("#edit-ops .page-two");
await click('#classic-tools button:text-is("Composer")');
await capture("composer");
await p.reload();
await click("[data-do=help]");
await click("[data-do=demo]");
await p.waitForFunction(()=>Number(document.querySelector(".line.active")?.dataset.row)>8);
for(const [i,name] of ["classic","soundtracker","noisetracker","startrekker"].entries()){
    if(!i)continue;
    await click("[data-do=setup]");
    await p.selectOption('[aria-label="Tracker UI"]',{index:i});
    await p.keyboard.press("Escape");
    await capture(name);
}
}finally{await b.close();server.httpServer.close()}
