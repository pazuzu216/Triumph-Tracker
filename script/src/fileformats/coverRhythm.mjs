const rate=22050;
const quantile=(xs,q)=>xs.slice().sort((a,b)=>a-b)[Math.floor((xs.length-1)*q)]||0;
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(hi,x));

// Measure phase coherence of real transients across the whole recording.
// A fluctuating bar estimate alone cannot distinguish rubato from detector
// jitter. Lock only when the same pulse is present early and late.
export function stablePulse(pcm,info,hits=[]){
    if(!info.bpm||info.beats.length<6)return null;
    const duration=pcm.length/24000;
    const flux=[];
    let prev=0,last=0;
    for(let i=0;i+120<=pcm.length;i+=120){
        let power=0;
        for(let j=i;j<i+120;j++){
            power+=pcm[j]**2+5*(pcm[j]-last)**2;
            last=pcm[j];
        }
        const value=Math.sqrt(power/120);
        flux.push(Math.max(0,value-prev));
        prev=value;
    }
    const peaks=[],floor=Math.max(.0001,quantile(flux,.97));
    for(let i=1;i<flux.length-1;i++)if(flux[i]>floor&&flux[i]>=flux[i-1]&&flux[i]>flux[i+1])
        peaks.push({time:i/200,weight:Math.min(15,(flux[i]/floor)**2)});
    if(hits.length>=16&&hits.at(-1).time-hits[0].time>duration*.6){
        peaks.length=0;
        for(const h of hits)peaks.push({time:h.time,weight:Math.min(2,h.level+.3)});
    }
    if(peaks.length>=12&&duration>5){
        let best=0,winner;
        for(let bpm=Math.max(32,info.bpm-10);bpm<=Math.min(255,info.bpm+10);bpm++){
            let x=0,y=0,sum=0;
            for(const {time,weight} of peaks){
                const theta=time*bpm*Math.PI/7.5;
                x+=weight*Math.cos(theta);y+=weight*Math.sin(theta);sum+=weight;
            }
            const power=Math.hypot(x,y)/sum;
            if(power>best){
                const phase=Math.atan2(y,x);
                let begin=0,end=0,first=0,last=0;
                for(const {time,weight} of peaks){
                    const match=weight*Math.cos(time*bpm*Math.PI/7.5-phase);
                    if(time<duration*.4){begin+=weight;first+=match}
                    if(time>duration*.6){end+=weight;last+=match}
                }
                if(begin&&end&&Math.min(first/begin,last/end)>.28){
                    best=power;winner=bpm;
                }
            }
        }
        if(best>(peaks.length>80?.29:.5))return winner;
    }
    const beats=info.beats,first=beats[0],end=beats.at(-1);
    const fitted=Math.round((end.step-first.step)*15/(end.time-first.time));
    if(!(fitted>=32&&fitted<=255))return null;
    for(const bpm of [info.bpm,fitted]){
        const deviations=beats.map(b=>b.time-b.step*15/bpm);
        if(quantile(deviations,.95)-quantile(deviations,.05)<.075)return bpm;
    }
    return null;
}

function energy(data){
    let power=0,treble=0;
    for(let i=1;i<data.length;i++){
        power+=data[i]**2;
        treble+=(data[i]-data[i-1])**2;
    }
    return {rms:Math.sqrt(power/data.length),high:Math.sqrt(treble/data.length)};
}

// On hard-panned recordings Demucs may put synthetic bass and bright
// percussion into Other. Only use a side when it strongly isolates drums.
function percussionSide(stems,audio,start){
    if(audio?.numberOfChannels!==2)return;
    const offset=Math.round(start*44100);
    const sides=[0,1].map(c=>{
        const channel=audio.getChannelData(c),data=new Float32Array(stems.drums.length);
        let dot=0,xx=0,yy=0;
        for(let i=0;i<data.length;i++){
            const x=channel[offset+2*i]||0,y=stems.drums[i];
            data[i]=x;dot+=x*y;xx+=x*x;yy+=y*y;
        }
        return {data,power:xx,match:dot/Math.sqrt(xx*yy||1)};
    }).sort((a,b)=>b.match-a.match);
    const [a,b]=sides;
    if(!a.power||!b.power)return;
    let cross=0;
    for(let i=0;i<a.data.length;i++)cross+=a.data[i]*b.data[i];
    // Tracker stereo can be almost two independent recordings. Even
    // a faint drum estimate can locate the percussion when it matches
    // only one side and there is practically no common centre.
    const isolated=Math.abs(cross)/Math.sqrt(a.power*b.power)<.025&&
        a.match>.12&&a.match>2.5*Math.abs(b.match);
    if(isolated||a.match>.22&&a.match-b.match>.23)return {rhythm:a.data,melody:b.data,isolated};
}

// HTDemucs returns mono stems. Retain the original left/right energy
// balance in 10 ms bins for exposed synth notes, not a second PCM copy.
function panorama(audio,start,size){
    if(audio?.numberOfChannels!==2)return;
    const left=audio.getChannelData(0),right=audio.getChannelData(1);
    const offset=Math.round(start*44100);
    const pan=new Float32Array(Math.ceil(size*100/rate));
    for(let i=0;i<pan.length;i++){
        let a=0,b=0;
        const end=Math.min(left.length,offset+(i+1)*441);
        for(let j=offset+i*441;j<end;j++){
            a+=left[j]**2;b+=right[j]**2;
        }
        pan[i]=(Math.sqrt(b)-Math.sqrt(a))/(Math.sqrt(a)+Math.sqrt(b)||1);
    }
    return pan;
}

export function observeRecording(stems,audio,start=0){
    const levels=Object.fromEntries(Object.entries(stems).map(([k,v])=>[k,energy(v)]));
    const backing=levels.other.rms;
    const weakBass=levels.bass.rms<Math.max(.0003,backing*.08);
    const weakHigh=levels.drums.high<Math.max(.0002,levels.other.high*.14);
    const stereo=weakHigh||weakBass?percussionSide(stems,audio,start):null;
    const side=stereo?.rhythm;
    let bright=weakHigh&&side||stems.drums;
    let hits=percussion(stems.drums,bright,levels,stereo?.isolated);
    if(!weakHigh&&stereo?.isolated&&weakBass&&hits.length>=8){
        // The separated stem may keep the kicks but lose a whole run
        // of hats and snares. Prefer real transients on the isolated
        // side only if they also account for the known drum onsets.
        const direct=percussion(stems.drums,side,levels,true);
        let matches=0,i=0;
        // Compare one-to-one within the detector's ten-frame attack
        // region. A filtered kick peaks later than a simultaneous hat.
        const tolerance=10*110/rate;
        for(const h of hits){
            while(i<direct.length&&direct[i].time<h.time-tolerance)i++;
            if(i<direct.length&&direct[i].time<=h.time+tolerance){matches++;i++}
        }
        if(direct.length>1.25*hits.length&&matches>=.75*hits.length){
            bright=side;
            hits=direct;
        }
    }
    // A pulsing synth can still be a good clock. Only put confirmed
    // percussion in the score, the sample picker and the hit comparison.
    const pulseHits=hits;
    if(bright===stems.drums||!stereo?.isolated)hits=confirmedHits(stems,hits);
    const pan=weakBass&&!side?panorama(audio,start,stems.other.length):undefined;
    return {stems,levels,weakBass,hits,pulseHits,pan,bass:weakBass?side||stems.other:stems.bass,
        reliableHigh:bright===stems.drums,side:!!side,melody:stereo?.melody||stems.other};
}

// The detector below normalizes each band to its own 98th percentile.
// With no drums even quiet leakage can then look like a full drum kit.
// Test the unscaled attack against the simultaneous music and the
// surrounding drum stem, separately for low hits and bright transients.
function confirmedHits({drums,other,bass,vocals},hits){
    function level(data,start,end,bright){
        const a=Math.max(0,Math.round(start*rate)),b=Math.min(data.length,Math.round(end*rate));
        let sum=0;
        for(let i=a;i<b;i++){
            const x=bright&&i?data[i]-data[i-1]:data[i];
            sum+=x*x;
        }
        return Math.sqrt(sum/Math.max(1,b-a));
    }
    function evidence(t,bright){
        const end=t+(bright?.031:.054);
        const attack=level(drums,t,end,bright);
        if(attack<(bright?.0006:.002))return 0;
        const before=level(drums,t-.047,t-.004,bright);
        const after=level(drums,t+(bright?.055:.085),t+(bright?.091:.134),bright);
        if(attack<before*1.55)return 0;
        const bed=Math.hypot(...[other,bass,vocals].map(data=>level(data,t,end,bright)));
        // A short kick can be quieter than a simultaneous bass note.
        // A long kick, conversely, may not decay until after 130 ms.
        if(attack>=bed*.32&&attack>=before*4&&attack>=after*3.2)return 2;
        if(!bright&&attack>=bed*.65&&attack>=before*8&&attack>=level(drums,t+.15,t+.19,false)*2)return 2;
        if(attack<after*1.25)return 0;
        if(attack>=bed*.55&&attack>=before*2.2&&attack>=after*1.55)return 2;
        return attack>=bed*.17?1:0;
    }
    const strength=hits.map(({time})=>Math.max(evidence(time,false),evidence(time,true)));
    // A clear isolated hit is valid. Quieter details need a local rhythm,
    // not just loud percussion somewhere else in the same 30 s window.
    const confirmed=hits.filter(({time},i)=>{
        if(strength[i]!==1)return strength[i]===2;
        let anchors=0;
        for(let j=i-1;j>=0&&time-hits[j].time<1.6;j--)if(strength[j]===2)anchors++;
        for(let j=i+1;j<hits.length&&hits[j].time-time<1.6;j++)if(strength[j]===2)anchors++;
        return anchors>=2;
    });
    // A heavily low-passed kick can be the brightest sound in a quiet
    // passage. Its normalized treble alone must not trigger a snare/hat.
    return confirmed.map(hit=>{
        const t=hit.time;
        if(hit.low>.48&&level(drums,t,t+.04,true)<level(drums,t,t+.04,false)*.04)
            return {...hit,kind:"Kick",level:hit.low,withHat:false};
        return hit;
    });
}

function percussion(drums,bright,levels,isolated=false){
    if(levels.drums.rms<Math.max(.00015,levels.other.rms*.012))return [];
    const side=drums!==bright;
    const frames=[];
    let low=0,prev=0,older=0;
    for(let i=0;i+110<=drums.length;i+=110){
        let l=0,m=0,h=0;
        for(let j=i;j<i+110;j++){
            low+=.043*(bright[j]-low);
            l+=low*low;m+=(bright[j]-low)**2;
            h+=(bright[j]-2*prev+older)**2;
            older=prev;prev=bright[j];
        }
        frames.push([Math.sqrt(l/110),Math.sqrt(m/110),Math.sqrt(h/110)]);
    }
    const scale=[0,1,2].map(k=>Math.max([.002,.002,.001][k],quantile(frames.map(f=>f[k]),.98)));
    const hits=attacks(frames,scale,side);
    if(side&&isolated){
        // Loud snares can set the treble scale above quieter closed hats.
        // Check for sharp, isolated attacks in the gaps. A weak candidate
        // must never displace or change the timing of a stronger one.
        const quiet=attacks(frames,scale,true,true).filter(h=>h.kind==="Hat"&&
            !hits.some(v=>Math.abs(h.time-v.time)<.09));
        hits.push(...quiet);
        hits.sort((a,b)=>a.time-b.time);
    }
    return combinations(hits);
}

function attacks(frames,scale,side,quiet=false){
    const peaks=[];
    for(let i=0;i<frames.length;i++){
        let score=0;
        for(let k=0;k<3;k++){
            const floor=i?Math.min(frames[i-1][k],frames[Math.max(0,i-2)][k]):0;
            score=Math.max(score,(frames[i][k]-floor*1.24)/scale[k]);
        }
        if(score<.16||side&&frames[i][2]/scale[2]<(quiet?.16:.19))continue;
        const last=peaks.at(-1);
        if(last&&i-last.index<10){
            if(score>last.score){if(!side)last.index=i;last.score=score}
        }else peaks.push({index:i,score});
    }
    const hits=[];
    for(const {index,score} of peaks){
        const lo=Math.max(0,index-3);
        function band(k,from,to){
            let max=0;
            for(let i=Math.max(0,from);i<Math.min(to,frames.length);i++)max=Math.max(max,frames[i][k]);
            return max/scale[k];
        }
        const l=band(0,lo,index+10),m=band(1,lo,index+6),h=band(2,lo,index+5);
        const tail=band(2,index+4,index+10),body=band(0,index+9,index+24);
        const before=band(2,index-8,index-3);
        const punch=l>.34&&l>band(0,index-8,index-3)*1.38;
        const crisp=h>(quiet?.16:.2)&&h>before*(quiet?2:1.4);
        if(side&&!crisp)continue;
        if(!punch&&!crisp&&!(m>.5&&score>.4))continue;
        let kind;
        if(crisp&&h>.65&&(m>.65||l>.36||side&&tail>.28))kind="Snare";
        else if(punch&&l>(side?.65:.48))kind="Kick";
        else if(crisp)kind=tail>.4&&band(2,index+14,index+21)>.3?"Cymbal":"Hat";
        else if(punch&&body>.24)kind="Tom";
        else if(m>.65&&score>.48)kind="Snare";
        if(!kind)continue;
        let onset=index;
        while(!side&&onset>lo&&(frames[onset-1][2]>.14*h*scale[2]||frames[onset-1][0]>.12*l*scale[0]))onset--;
        const time=onset*110/rate;
        const hit={kind,time,level:kind==="Kick"||kind==="Tom"?l:h,low:l,mid:m,high:h,tail,score};
        const last=hits.at(-1);
        if(last&&time-last.time<.068){
            if(hit.score>last.score)hits[hits.length-1]=hit;
        }else hits.push(hit);
    }
    return hits;
}

function combinations(hits){
    // Find a second, brighter class of kick attacks (simultaneous hat).
    const kicks=hits.filter(h=>h.kind==="Kick");
    const base=quantile(kicks.map(h=>h.tail/h.low),.2);
    for(const hit of kicks)if(hit.tail/hit.low>Math.max(.125,base*1.34)&&hit.high>.22)hit.kind="Kick+Hat";
    // Require a short bright attack above the recording's typical snare,
    // with separate evidence for closed hats in the same performance.
    const snares=hits.filter(h=>h.kind==="Snare"&&h.mid>.5);
    const hats=hits.filter(h=>h.kind==="Hat");
    if(snares.length>=6&&hats.length>=3){
        const typical=quantile(snares.map(h=>h.high/h.mid),.5);
        const brightness=quantile(hats.map(h=>h.high),.5);
        for(const h of snares)if(h.high>1.55*typical*h.mid+.35*brightness&&h.tail<h.high*.4)h.withHat=true;
    }
    return hits;
}

// A timpani or concert bass drum can sit well below a simultaneous
// brass attack. Restore only short, unpitched accents in this recording
// and only when the sampler has found a clean drum from the same source.
export function ensembleAccents({observations,precise},layouts){
    const {weakBass,side,stems,pulseHits=[]}=observations;
    if(!weakBass||side)return;
    const data=stems.drums;
    function power(time,length,source=data){
        const start=Math.max(0,Math.round(time*rate));
        const end=Math.min(source.length,Math.round((time+length)*rate));
        let sum=0;
        for(let i=start;i<end;i++)sum+=source[i]**2;
        return Math.sqrt(sum/Math.max(1,end-start));
    }
    const accents=[];
    for(const hit of pulseHits){
        const {time,kind}=hit;
        if(!kind.startsWith("Kick")||hit.score<.4)continue;
        const attack=power(time,.075);
        if(attack<Math.max(.020,power(time,.075,stems.other)*.23,
            power(time-.074,.066)*1.45,power(time+.1,.07)*1.3))continue;
        const start=Math.round(time*rate),end=Math.min(data.length,start+Math.round(.075*rate));
        // A narrow harmonic in this stem is often a leaked horn note.
        let tonal=false;
        for(let lag=18;lag<350&&!tonal;lag+=2){
            let xy=0,energy=0;
            for(let j=start+lag;j<end;j+=2){
                const a=data[j],b=data[j-lag];
                xy+=a*b;energy+=a*a+b*b;
            }
            tonal=2*xy>.74*energy;
        }
        if(!tonal)accents.push({...hit,kind:"Kick"});
    }
    for(const ticks of layouts){
        if(!ticks.length)continue;
        let index=0;
        for(const [i,hit] of accents.entries()){
            if(!(hit.time-accents[i-1]?.time<1.6||accents[i+1]?.time-hit.time<1.6))continue;
            while(index+1<ticks.length&&ticks[index+1].time<=hit.time)index++;
            const {row,delay}=eventSlot(ticks,index,hit.time,precise);
            if(ticks[row].section==="silence"||ticks[row].sequence||ticks[row].drum||
                ticks[row-1]?.drum||ticks[row+1]?.drum)continue;
            placeHit(ticks[row],hit,delay);
        }
    }
}

export function placeHit(row,hit,delay){
    const drum=hit.kind.startsWith("Kick")||hit.kind==="Tom"?2:hit.kind==="Snare"?3:4;
    if(row.hit&&row.drumDelay===delay&&
        (row.hit.kind==="Snare"&&hit.kind==="Hat"||row.hit.kind==="Hat"&&hit.kind==="Snare")){
        row.snareHat=hit.kind==="Snare"?hit:row.hit;
    }
    if(row.hit&&row.drum<=drum&&row.hit.score>=hit.score*.55)return;
    row.hit=hit;row.drum=drum;row.drumDelay=delay;
    row.force=clamp(Math.round(14*Math.sqrt(hit.level)),1,18);
}

export function eventSlot(ticks,row,time,precise){
    if(!precise)return {row,delay:0};
    // Snap deviations below half a tick. Earlier attacks can occupy the
    // preceding row's final ticks, with ED1..ED5 at speed 6.
    if(row>0&&(!ticks[row]||time<ticks[row].time-1.25/ticks[row].bpm))row--;
    const tick=ticks[row];
    if(!tick)return {row,delay:0};
    const d=Math.round((time-tick.time)*tick.bpm/2.5);
    if(d>=6&&ticks[row+1])return {row:row+1,delay:0};
    return {row,delay:clamp(d,0,5)};
}
