import {test} from "node:test";
import assert from "node:assert/strict";
import {loopChoices,rememberNote,forgetNotes,recent} from "../script/src/ui/musicianData.js";

test("Keep Last uses playing row serials across pattern wraps and detects chord overflow",()=>{
    const song={},note={period:428,instrument:2};
    for(const serial of [63,64,64,70])rememberNote(song,0,.12,{serial},note);
    const take=recent(song,16,1,2);
    assert.equal(take.rows.length,8);
    assert.equal(take.rows[1][1].period,428);
    assert.equal(recent(song,16,1,1).lost,1);
    assert.equal(recent({},16,1,2).count,0);
    forgetNotes();
    assert.equal(recent(song,16,1,2).count,0);
});

test("Keep Last quantizes idle keys relative to first note and limits the history",()=>{
    const song={},note={period:214,instrument:3};
    for(let i=0;i<100;i++)rememberNote(song,20+.12*i,.12,null,note);
    assert.equal(recent(song,64,1,1).count,64);
    assert.equal(recent(song,16,1,1).count,16);
    forgetNotes();
    for(const t of [400,400.35])rememberNote(song,t,.12,null,note);
    assert.equal(recent(song,32,4,1).rows[4][0].period,214);
});

test("Loop Finder respects a selection and rejects short, silent or constant data",()=>{
    const length=3000,data=Array.from({length},(_,i)=>Math.sin(Math.PI*i/32));
    const hits=loopChoices({length,data},127,2645);
    assert.equal(hits.length,3);
    for(const {loop} of hits){
        assert.ok(loop.start>=127&&loop.start+loop.length<=2645);
        assert.equal(loop.start%2,0);
        assert.equal(loop.length%64,0);
    }
    assert.deepEqual(loopChoices({length,data},2,42),[]);
    for(const value of [0,.5])assert.deepEqual(loopChoices({length,data:data.fill(value)}),[]);
});
