// Run with node --test tests/pt-flow-matrix.mjs.
// Independent tick-zero model of the flags in the Amiga replayer:
// https://github.com/8bitbubsy/pt23f/blob/main/PT2.3F.s#L24380-L24439
// https://github.com/8bitbubsy/pt23f/blob/main/PT2.3F.s#L25004-L25025
import {test} from "node:test";
import assert from "node:assert/strict";
import {patternFlow} from "../script/src/audio/patternFlow.js";

// Repeat the tick-zero instructions in execution order. Keep the shared
// break row separate from both flags, and count down each delayed pass.
function replay(commands,position,row,starts,counts){
    let delay=0,passes=0,breakRow=0;
    do {
        let jump=false,loop=false;
        for(let ch=0;ch<4;ch++){
            const fx=commands[ch],value=fx&255,amount=value&15;
            if(passes===0){
                if((fx>>8)===11){
                    position=value-1;
                    breakRow=0;
                    jump=true;
                }
                if((fx>>8)===13){
                    breakRow=Math.floor(value/16)*10+amount;
                    if(breakRow>63)breakRow=0;
                    jump=true;
                }
                if((fx>>4)===0xee)delay=amount+1;
            }
            if((fx>>4)!==0xe6)continue;
            if(amount===0){
                starts[ch]=row;
                continue;
            }
            if(counts[ch]===0)counts[ch]=amount;
            else if(--counts[ch]===0)continue;
            breakRow=starts[ch];
            loop=true;
        }
        row++;
        if(delay>0 && --delay>0)row--;
        if(loop){
            row=breakRow;
            breakRow=0;
        }
        if(row===64 || jump){
            position=(position+1)&127;
            row=breakRow;
            breakRow=0;
        }
        passes++;
    }while(delay);
    return [position,row,passes-1,...starts,...counts];
}

test("Amiga row flow across four channels, delays, loop markers and active counters",t=>{
    const effects=[0,0xb00,0xb02,0xb81,0xd00,0xd12,0xd63,0xd64,0xe60,0xe61,0xe62,0xe6f,0xee0,0xee1,0xee2,0xeef];
    const states=[[0,0,0,0],[1,2,3,4],[3,0,1,2]];
    let checked=0;
    for(const a of effects)for(const b of effects)for(const c of effects)for(const d of effects){
        const commands=[a,b,c,d];
        const cells=commands.map(fx=>({effect:fx>>8,param:fx&255}));
        for(const row of [0,13,63])for(const initial of states){
            const starts=[1,0,4,63],counts=[...initial];
            const expected=replay(commands,3,row,[...starts],[...counts]);
            const result=patternFlow(cells,3,row,starts,counts);
            const change=result.patternBreak || row===63;
            const position=change ? result.targetSongPosition??4 : 3;
            const nextRow=change ? result.targetPatternPosition??0 : row+1;
            const actual=[position,nextRow,result.patternDelay,...starts,...counts];
            if(actual.some((v,i)=>v!==expected[i])){
                const fx=commands.map(n=>n.toString(16).padStart(3,"0")).join(" ");
                assert.deepEqual(actual,expected,fx+" at row "+row+" with counts "+initial);
            }
            checked++;
        }
    }
    t.diagnostic(checked+" combinations checked");
    assert.equal(checked,589824);
});
