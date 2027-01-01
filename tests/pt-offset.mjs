// node --test tests/pt-offset.mjs
// PT2.3F.s SetRegisters, SetPeriod and SampleOffset use a pointer in
// bytes and a length in words. Compare against the number of complete
// 128-word steps that fit before the last playable word.
import {test} from "node:test";
import assert from "node:assert/strict";
import {ptOffset,currentOffset} from "../script/src/audio/ptOffset.js";
import {sampleSource,markSampleDataChanged} from "../script/src/audio/sampleBuffer.js";
import {doctorMod} from "../script/src/fileformats/modCheck.js";

test("PT 900-9FF uses the channel's remaining span and retains the command across sample changes",t=>{
    const lengths=[2,254,256,258,510,512,514,1024,65534,65536,131070];
    const samples=lengths.map(length=>({data:{length},loop:{enabled:false},words:length/2}));
    samples.push(
        {data:{length:1024},loop:{enabled:true,start:0,length:256},words:512},
        {data:{length:1024},loop:{enabled:true,start:128,length:384},words:256},
        {data:{length:10872},loop:{enabled:true,start:2076,length:7096},words:4586}
    );
    let checked=0;
    const other=samples.find(s=>s.words===65535);
    for(const sample of samples)for(let param=0;param<256;param++)for(const pitched of [false,true]){
        const memory={};
        const step=param*128;
        function check(state,words,applications){
            const used=step ? Math.min(applications,Math.floor((words-1)/step)) : 0;
            assert.equal(state?.value ?? 0,2*used*step);
            assert.equal(!!state?.oneWord,step*applications>=words);
            checked++;
        }
        const attack=ptOffset(memory,{instrument:1,period:pitched?428:0,effect:9,param},sample);
        if(pitched)check(attack,sample.words,1);
        else assert.equal(attack,undefined);
        const count=pitched?2:1;
        check(currentOffset(memory),sample.words,count);
        const next=ptOffset(memory,{instrument:0,period:428,effect:9,param:0},sample);
        check(next,sample.words,count+1);
        check(currentOffset(memory),sample.words,count+2);
        const reload=ptOffset(memory,{instrument:2,period:428,effect:9,param:0},other);
        check(reload,other.words,1);
        check(currentOffset(memory),other.words,2);
        // A change to the channel state must not edit the previous attack.
        if(pitched)check(attack,sample.words,1);
    }
    t.diagnostic(checked+" start and length checks");
});

test("MOD Check distinguishes loop end, sample end and a full zero-start attack without edits",()=>{
    const file=Buffer.alloc(1084+1024+1024);
    file.write("M.K.",1080);
    file[950]=1;
    file.writeUInt16BE(512,42);
    file.writeUInt16BE(128,48);
    file.writeUInt16BE(428,1084);
    for(const [start,fx,warning] of [[0,0x903,null],[128,0x901,null],[128,0x902,"9xx beyond loop end"],
        [128,0x903,"9xx beyond loop end"],[128,0x904,"9xx beyond sample"]]){
        file.writeUInt16BE(start,46);
        file.writeUInt16BE(0x1000|fx,1086);
        const report=doctorMod(Uint8Array.from(file).buffer);
        assert.deepEqual(report.warnings.filter(s=>s.startsWith("9xx")),warning?[warning+" x1 / first P0 row 0 CH 1"]:[]);
        assert.deepEqual(report.repairs,[]);
        assert.deepEqual(Buffer.from(report.buffer),file);
    }
});

test("MOD Doctor recovers byte starts and short overruns in a copy without changing PCM",()=>{
    for(const [words,start,len,expected,repeat] of [
        [4400,3326,2485,1663,2485], [1950,2178,842,1089,842],
        [1551,4,1550,4,1547], [512,128,384,128,384],
        [512,512,65535,0,1], [512,511,260,0,1], [512,0,65535,0,1]
    ]){
        const file=Buffer.alloc(1084+1024+2*words);
        file.write("M.K.",1080);
        file[950]=1;
        file.fill(0x42,2108);
        for(const [offset,value] of [[42,words],[46,start],[48,len]])file.writeUInt16BE(value,offset);
        const input=Uint8Array.from(file);
        const report=doctorMod(input.buffer);
        assert.deepEqual(Buffer.from(input),file);
        assert.equal(report.repairs.length,start+len>words?1:0);
        file.writeUInt16BE(expected,46);
        file.writeUInt16BE(repeat,48);
        const fixed=Buffer.from(report.buffer);
        assert.equal(fixed.readUInt16BE(46),expected);
        assert.equal(fixed.readUInt16BE(48),repeat);
        assert.deepEqual(fixed,file);
        assert.deepEqual(doctorMod(report.buffer).repairs,[]);
    }
});

test("PT one-word attack shares a buffer across retriggers but never across edits",()=>{
    const context={
        sampleRate:44100,
        createBufferSource:()=>({}),
        createBuffer:(_,length)=>{
            const channel=new Float32Array(length);
            return {length,getChannelData:()=>channel};
        }
    };
    const sample={data:[.5,.25,0,0,-1,-.5,-.25,0],loop:{enabled:true,start:4,length:4}};
    const normal=sampleSource(context,sample);
    const short=start=>sampleSource(context,sample,true,true,start);
    const a=short(0);
    assert.deepEqual([...a.buffer.getChannelData(0)],[.5,.25,-1,-.5,-.25,0]);
    assert.equal(a.loopStart,2/44100);
    assert.equal(a.loopEnd,6/44100);
    assert.equal(short(0).buffer,a.buffer);
    assert.equal(sampleSource(context,sample).buffer,normal.buffer);
    assert.deepEqual([...normal.buffer.getChannelData(0)],sample.data);
    assert.deepEqual([...short(2).buffer.getChannelData(0)],[0,0,-1,-.5,-.25,0]);
    sample.loop.start=0;
    assert.deepEqual([...short(2).buffer.getChannelData(0)],[0,0,.5,.25,0,0]);
    sample.data[0]=1;
    markSampleDataChanged(sample);
    assert.deepEqual([...short(2).buffer.getChannelData(0)],[0,0,1,.25,0,0]);
    sample.loop.enabled=false;
    assert.deepEqual([...short(2).buffer.getChannelData(0)],[0,0]);
});
