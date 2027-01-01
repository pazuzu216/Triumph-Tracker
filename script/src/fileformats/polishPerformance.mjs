import {periods} from "./composer.mjs";

export const defaults={strength:"Balanced",treatment:"Rework",melody:"Develop",groove:"Straight",
    beat:"Dynamic",low:"Walking",voicing:"Smooth",arp:"Off",expression:"Natural",energy:"Waves",ending:"Keep"};
export const fields={
    strength:["Strength","Light","Balanced","Creative"],
    treatment:["Treatment","Rework","Subtle"],melody:["Melody","Keep","Develop","Rephrase"],
    groove:["Groove","Straight","Light","Swing"],beat:["Percussion","Keep","Balance","Dynamic"],
    low:["Bass line","Keep","Support","Walking","Counter"],
    voicing:["Voicing","Keep","Smooth","Spread","Invert"],arp:["Allow Arp Inversion","Off","On"],
    expression:["Expression","Keep","Natural","Detailed"],
    energy:["Energy","Flat","Waves","Build","Breakdown"],ending:["Ending","Keep","Fade","Resolve","Loop"]
};
export const roleControl={Melody:"melody",Bass:"low",Harmony:"voicing",Drums:"beat"};
const pc=n=>(n%12+12)%12;
const distance=(a,b)=>Math.abs(pc(a-b+6)-6);
const pitches=periods.map((_,i)=>i-12);
const notes=map=>[...map].filter(([,v])=>v!=null).sort(([a],[b])=>a-b);
const atRow=(line,r)=>line.reduce((a,b)=>!a||Math.abs(b[0]-r)<Math.abs(a[0]-r)?b:a,null);
const nearest=(value,allowed,offset=0)=>pitches.filter(n=>allowed.includes(pc(n+offset)))
    .sort((a,b)=>Math.abs(a-value)-Math.abs(b-value))[0];

function triad(s,r){
    if(s.harmony[r])return s.harmony[r];
    const chord=s.chords[r>>4];
    if(!chord)return s.scale.slice(0,5).filter((_,i)=>!(i%2));
    return [chord.root,pc(chord.root+chord.third),pc(chord.root+chord.fifth)];
}
function protectedRun(line,i){
    for(let j=Math.max(i-2,0);j<=i&&j+2<line.length;j++){
        const [a,b,c]=line.slice(j,j+3);
        if(a.i===b.i&&b.i===c.i&&c.r-a.r<=8&&Math.abs(b.pitch-a.pitch)===1&&c.pitch-b.pitch===b.pitch-a.pitch)return true;
    }
    return false;
}

// Find a low-cost path through the whole voice, including pinned notes.
// Respect the original register and the model's interval direction even
// when it answered in another octave or on a different chord.
function develop(s,voice,targets,model,o,local){
    const melody=voice[0].role==="Melody",width=s.grid*4;
    const level=["Light","Balanced","Creative"].indexOf(o.strength);
    const subtle=o.treatment==="Subtle",free=melody?o.melody==="Rephrase":o.low==="Counter";
    const reach=(subtle?[2,3,4]:free?[5,8,11]:[4,6,8])[level];
    const path=new Map();
    let states=[{cost:0}],previous;
    for(const [j,e] of voice.entries()){
        const {r,pitch,offset}=e,phase=r%width,tones=triad(s,r);
        const note=atRow(model,r);
        const anchor=melody&&(!j||!free&&(phase<s.grid||phase===s.grid*2));
        const fixed=!targets.has(e)||!note||anchor||protectedRun(voice,j)||
            phase<[width*.75,width*.25,0][level]||(!melody&&phase===0&&tones.includes(pc(pitch+offset)));
        const passing=r%s.grid!==0&&!s.harmony[r];
        const allowed=!melody&&o.low==="Support"?[tones[0],tones[2]]:
            passing&&(free||melody||o.low==="Walking")?s.scale:tones;
        const pool=fixed?[]:pitches.filter(n=>Math.abs(n-pitch)<=reach&&allowed.includes(pc(n+offset)));
        if(!pool.length)pool.push(pitch);
        const wanted=note?.[1]??pitch+offset;
        const next=voice[j+1];
        const step=next?Math.sign(next.pitch-pitch):0;
        const cost=n=>{
            if(fixed)return 0;
            let score=Math.abs(n-pitch)*(subtle?.63:free?.12:.24);
            if(local){
                const target=melody?tones[free?phase>=width/2?2:0:phase>=width/2?1:2]:tones[0];
                score+=distance(n+offset,target);
            }else score+=distance(n+offset,wanted);
            if(!melody){
                if(!phase||o.low==="Support")score+=distance(n+offset,tones[0])*.85;
                if(o.low==="Walking"&&next&&next.r%s.grid===0)
                    score+=.65*Math.abs(Math.abs(n-next.pitch)-2);
                if(o.low==="Counter"&&step&&next)score+=.25*Math.abs(next.pitch-n);
            }
            return score;
        };
        states=pool.map(n=>{
            const alternatives=states.map(prev=>{
                const leap=prev.e?n+offset-prev.n-prev.e.offset:0;
                const direction=note&&previous?Math.sign(note[1]-previous[1]):0;
                const shape=!local&&direction&&Math.sign(leap)!==direction?(free?2:1):0;
                const repeat=prev.e&&prev.e.pitch!==pitch&&leap===0?1.6:0;
                return {e,n,prev,cost:prev.cost+cost(n)+shape+repeat+Math.max(0,Math.abs(leap)-5)*.7};
            });
            return alternatives.sort((a,b)=>a.cost-b.cost)[0];
        });
        previous=note;
    }
    for(let state=states.sort((a,b)=>a.cost-b.cost)[0];state?.e;state=state.prev)path.set(state.e,state.n);
    return path;
}

function invert(s,o,write){
    if(o.arp!=="On"||o.voicing==="Keep")return;
    let last;
    for(const {e,chain} of s.inversions){
        const tones=chain[0].tones;
        const options=pitches.filter(n=>tones.includes(pc(n))&&Math.abs(n-e.pitch)<=9)
            .map(n=>({n,steps:tones.map(t=>pc(t-n)).sort((a,b)=>a-b)}))
            .filter(x=>x.n+x.steps[2]<=23);
        const score=({n,steps})=>o.voicing==="Smooth"?Math.abs(n-(last??e.pitch)):
            o.voicing==="Spread"?-steps[2]+.1*Math.abs(n-e.pitch):distance(n,tones[1])+.1*Math.abs(n-e.pitch);
        const best=options.sort((a,b)=>score(a)-score(b))[0];
        if(!best)continue;
        last=best.n;
        if(last===e.pitch)continue;
        for(const {r,c} of chain)write(r,c,{period:r===e.r?periods[last+12]:0,effect:0,param:best.steps[1]*16+best.steps[2]});
    }
}

// Apply only real model attacks in completely free intervals. The previous
// attack must be reset explicitly on both sides. Echo groups stay intact.
function rhythm(s,voice,reply,targets,pattern,instruments,o,write){
    const line=notes(reply);
    if(o.treatment!=="Rework"||o.strength==="Light")return;
    for(const [j,e] of voice.entries()){
        const {r,c,i,offset}=e;
        if(!targets.has(e)||e.echoes||!e.reset||!pattern[r][c].instrument||protectedRun(voice,j))continue;
        if(e.role==="Bass"&&o.low==="Support")continue;
        const next=s.events.find(x=>x.c===c&&x.r>r);
        if(!next||!targets.has(next)||next.i!==i||next.role!==e.role||next.r-r<4||next.r-r>s.grid*2)continue;
        if(pattern.slice(r+1,next.r).some(row=>{const n=row[c];return n.period||n.instrument||n.effect||n.param;}))continue;
        // Shorten only sustained sounds at a rest actually written by YuE2.
        // C00 is reset by the next explicit instrument. Leave effect memory alone.
        const rest=[...reply].find(([t,n])=>n==null&&t>=r+2&&t<next.r);
        if(rest&&e.length>rest[0]-r&&(o.strength==="Creative"||r%(4*s.grid)>=2*s.grid)){
            write(rest[0],c,{effect:12,param:0});
            continue;
        }
        const candidate=line.find(([t])=>t>=r+2&&t<=next.r-2);
        if(!candidate)continue;
        const [t,v]=candidate;
        if(o.strength==="Balanced"&&t%(4*s.grid)<2*s.grid)continue;
        const allowed=s.harmony[t]||s.scale;
        if(!allowed.includes(pc(v)))continue;
        const n=nearest((e.pitch+next.pitch)/2,[pc(v)],offset);
        if(n==null||Math.abs(n-e.pitch)>7||Math.abs(n-next.pitch)>7)continue;
        const sample=instruments[i].sample;
        if(!sample.loop?.enabled&&e.length>t-r)continue;
        write(t,c,{instrument:i,period:periods[n+12]});
    }
}

export function perform(song,selected,take,instruments,o){
    const edits=new Map(),warnings=new Set(),used=new Set();
    for(const [index,[p,s]] of selected.entries()){
        const answer=take?.answers.get(p),pattern=song.patterns[song.patternTable[p]];
        const targets=new Set(s.targets.filter(e=>o[roleControl[e.role]]!=="Keep"));
        const cells=new Map(),path=new Map();
        function write(r,c,change){
            const cell=pattern[r][c];
            if(Object.entries(change).every(([k,v])=>cell[k]===v))return;
            cells.set(r*4+c,{r,c,period:cell.period,...change});
        }
        for(const role of ["Melody","Bass"]){
            const voice=s.events.filter(e=>e.role===role&&!e.echo&&e.pitch>=-12);
            if(!voice.some(e=>targets.has(e)))continue;
            const reply=take?(role==="Melody"?answer?.lead:answer?.extra):(role==="Melody"?s.melody:s.bass);
            const line=notes(reply||[]);
            if(!line.length){warnings.add("POS "+p+" / no "+role+" reply");continue;}
            for(const [e,n] of develop(s,voice,targets,line,o,!take))path.set(e,n);
            if(take){
                const before=cells.size;
                rhythm(s,voice,reply,targets,pattern,instruments,o,write);
                if(cells.size>before)used.add(role);
            }
        }
        const final=index===selected.length-1;
        const last=new Map();
        for(const e of targets){
            const {r,c,role,pitch,i,offset}=e,cell=pattern[r][c],sample=instruments[i].sample;
            const drum=role==="Drums",melody=role==="Melody",phase=(r+s.grid-s.phase)%s.grid;
            const ending=final&&r>=64-s.grid*2;
            let n=path.get(e)??pitch;
            if(role==="Harmony"&&!e.baked){
                const tones=triad(s,r);
                const tone=o.voicing==="Invert"?[tones[1]]:tones;
                const target=o.voicing==="Spread"?pitch+(pitch<0?-7:7):last.get(c)??pitch;
                n=nearest(target,tone,offset)??pitch;
                last.set(c,n);
            }
            if(!e.baked&&!drum&&ending&&["Resolve","Loop"].includes(o.ending)){
                const start=selected[0][1].events.find(a=>a.role===role&&!a.echo);
                const tones=triad(s,r);
                const home=o.ending==="Loop"&&start?pc(start.pitch+start.offset):tones[0];
                const degree=r<64-s.grid?tones[2]:o.ending==="Loop"?pc(home-1):home;
                const allowed=s.harmony[r]||s.scale;
                const target=[...allowed].sort((a,b)=>distance(a,degree)-distance(b,degree))[0];
                n=nearest(n,[target],offset)??n;
            }
            const next=s.events.find(a=>a.c===c&&a.r>r);
            if(!sample.loop?.enabled&&next&&e.length<=next.r-r&&sample.length*periods[n+12]/3546895>(next.r-r)*e.time+.02)n=pitch;
            const change={period:periods[n+12]};
            if(n!==pitch&&path.get(e)===n)used.add(role);
            if(n!==pitch&&e.echoes)for(const tail of e.echoes)write(tail.r,tail.c,{period:change.period});
            if(cell.instrument&&e.reset&&sample.volume){
                const t=(index+r/64)/selected.length;
                const bar=r%(4*s.grid)/(4*s.grid);
                let gain=o.energy==="Build"?.52+.48*t:o.energy==="Waves"?.84+.16*Math.cos(2*Math.PI*bar):
                    o.energy==="Breakdown"?1-.56*Math.sin(Math.PI*t)**4:1;
                if(drum){
                    const accent=e.anchor;
                    const weak=phase===0?1:phase===s.grid/2?.73:.48;
                    gain*=o.beat==="Balance"?(1+weak)/2:accent?.84+.16*weak:weak*(.82+.18*bar);
                }
                if(melody&&o.expression!=="Keep"){
                    const phrase=phase===0?(r%(4*s.grid)?.94:1):phase===s.grid/2?.81:.69;
                    gain*=o.expression==="Natural"?phrase:phrase**2;
                }
                const fade=ending&&o.ending==="Fade";
                if(fade)gain*=(64-r)/(s.grid*2);
                // Preserve the quieter echo levels and their ordering below the head.
                const floor=e.echoes?Math.max(...e.echoes.map(x=>pattern[x.r][x.c].param))+1:1;
                const volume=Math.max(floor,Math.round(sample.volume*gain));
                if(volume<sample.volume)Object.assign(change,{effect:12,param:volume});
                if(!fade&&o.groove!=="Straight"&&phase===s.grid/2&&e.speed>=3&&!e.echoes){
                    if(change.effect)warnings.add("Groove takes priority over volume");
                    Object.assign(change,{effect:14,param:0xd0+(o.groove==="Swing"?Math.min(e.speed-1,Math.max(2,Math.round(e.speed/3))):1)});
                }
                if(melody&&o.expression==="Detailed"&&!e.echoes&&next&&next.r-r>=3&&
                    sample.loop?.enabled&&pattern[next.r][c].instrument){
                    const tail=pattern[next.r-1][c];
                    if(!tail.instrument&&!tail.period&&!tail.effect&&!tail.param&&!cells.has((next.r-1)*4+c))
                        write(next.r-1,c,{effect:14,param:0xc0+Math.max(1,Math.floor(e.speed/2))});
                }
            }
            write(r,c,change);
        }
        invert(s,o,write);
        if(cells.size)edits.set(p,[...cells.values()].sort((a,b)=>a.r-b.r||a.c-b.c));
    }
    return {edits,warnings:[...warnings],used:[...used]};
}
