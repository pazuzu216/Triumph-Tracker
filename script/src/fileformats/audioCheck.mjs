import {tailRatio} from "./composerSound.mjs";
import {variety} from "./composerQuality.mjs";
import {bassHz} from "./music.mjs";

export function audioCheck(blocks,patterns,instruments,score){
    if(!blocks.length)throw Error("No audio frames");
    const log=x=>20*Math.log10(Math.max(.000001,x));
    const warnings=new Map(),power=[0,0,0,0],peaks=[0,0,0,0];
    let peak=0,low=0,overlap=0,short=0,quiet=0,active=0,energy=0;
    let bass,frequency,tail=0,drum,rate,elapsed=0;
    const masking=[],collision=[];
    let excess=0;
    const warn=(name,b)=>{if(!warnings.has(name))warnings.set(name,"P"+b.pos+" R"+b.row);};
    for(const b of blocks){
        const [l,r,...channels]=b.levels;
        const [,bassCell,drumCell]=patterns[b.pos][b.row];
        const reserved=score.ticks?.[64*b.pos+b.row]?.reserved;
        const n=reserved&2?{}:bassCell,d=reserved&4?{}:drumCell;
        if(b.peak>1)warn("Peak > 0 dBFS",b);
        peak=Math.max(peak,b.peak);
        energy+=l*l+r*r;
        channels.forEach((v,i)=>{power[i]+=v*v;peaks[i]=Math.max(peaks[i],v);});
        if(Math.max(l,r)<.0001){
            if(++quiet===16)warn("Silent bar",b);
        }else quiet=0;
        if(channels[0]>.001 && channels[3]>channels[0]*2){
            if(++active===4){warn("CH4 over lead",b);overlap++;}
        }else active=0;
        if(channels[0]>.004 && channels[3]>channels[0]*1.6){
            masking.push([b.pos,b.row]);
            excess+=channels[3]-channels[0]*1.6;
        }
        if(n.period && d.period && channels[1]>.1 && channels[2]>.08){
            collision.push([b.pos,b.row]);
            excess+=channels[1]-.1;
        }
        if(n.instrument && n.instrument!==bass){
            bass=n.instrument;frequency=bassHz(instruments[bass]?.sample);
        }
        if(n.period && frequency*428/n.period<45 && channels[1]>.001){low++;warn("Deep bass",b);}
        if(d.instrument && d.period){
            if(score.directed?tailRatio(drum?.data,Math.round(elapsed*rate))>.1:tail>1.1){
                short++;warn("Drum cut",b);
            }
            const s=instruments[d.instrument]?.sample;
            drum=s;
            rate=3546895/d.period*2**((s?.finetune||0)/96);
            elapsed=0;
            tail=s&&!s.loop.enabled?s.length*d.period/(3546895*b.duration):0;
        }
        tail--;
        elapsed+=b.duration;
    }
    const db=power.map(p=>Math.round(log(Math.sqrt(p/blocks.length))));
    const range=peaks.map((v,i)=>Math.max(0,Math.round(log(v))-db[i]));
    const used=db.filter(v=>v>-90);
    const span=used.length?Math.max(...used)-Math.min(...used):0;
    const crest=log(peak)-log(Math.sqrt(energy/(blocks.length*2)));
    const stat=variety(score);
    const points=v=>Math.max(0,Math.min(100,Math.round(v)));
    const scores={
        Melody:points(100*stat.unique/Math.max(stat.total,1)),
        Harmony:stat.strong?points(100*stat.matched/stat.strong):null,
        Rhythm:points(100*Math.min(1,stat.rhythms/Math.max(2,stat.total/3))-Math.min(20,short)),
        Balance:points(100-3*Math.max(0,span-9)-Math.min(20,overlap+low)-Math.abs(log(Math.max(peak,.00001)))*.5),
        Dynamics:points(100-5*Math.max(0,6-crest,crest-22)-Math.min(50,Math.max(0,peak-1)*100))
    };
    const values=Object.values(scores).filter(v=>v!=null);
    const overall=peak?points(values.reduce((a,b)=>a+b)/values.length):0;
    const text="Audio "+overall+"/100 / "+Object.entries(scores).map(([k,v])=>k+" "+(v??"-")).join(" / ")+
        " / Peak "+log(peak).toFixed(1)+" dBFS / CH1-4 RMS "+db.join(" ")+" dB / Row crest "+range.join(" ")+" dB / "+[...warnings].map(([k,v])=>k+" "+v).join(" / ");
    return {overall,scores,peak,db,range,text,masking,collision,excess,short,overlap};
}

// Only use free volume columns on generated parts. Store absolute commands
// so replay, Check, and commit can apply the same measured correction.
export function mixMoves(audio,patterns,parts,slots,instruments,allowed,kicks){
    const moves=[],seen=new Set();
    function soften(pos,row,ch,role){
        if(!allowed[role] || parts[pos].locked || parts[pos].override || (parts[pos].mute&(1<<ch)))return;
        for(let r=row;r>=0 && r>=row-7;r--){
            const n=patterns[pos][r][ch];
            if(!n.period && !n.effect && !n.param && !n.instrument)continue;
            if(!n.period || n.instrument!==slots[role] || (n.effect!==12 && (n.effect || n.param)))return;
            const key=[pos,r,ch].join("/");
            if(seen.has(key))return;
            const v=n.effect===12?n.param:instruments[n.instrument].sample.volume;
            if(v<=1)return;
            moves.push({pos,r,ch,volume:Math.max(1,Math.round(v*(ch===3?.72:.82)))});
            seen.add(key);
            return;
        }
    }
    for(const [p,r] of audio.masking||[])soften(p,r,3,5);
    for(const [p,r] of audio.collision||[])if(kicks.has(patterns[p][r][2].instrument))soften(p,r,1,1);
    return moves;
}

export function preferMix(before,after){
    return after.excess<before.excess-.0001 && after.peak<=before.peak+.00001 &&
        after.overlap<=before.overlap && after.overall>=before.overall && after.short<=before.short;
}
