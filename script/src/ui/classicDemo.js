import Tracker from "../tracker.js";
import EventBus from "../eventBus.js";
import {EVENT} from "../enum.js";

// A self-contained example. All four sounds are generated at the Amiga C-2 rate.
export function loadDemo(){
    const song = Tracker.getSong();
    song.title = "Copper Skyline";
    song.length = 2;
    Tracker.updatePatternTable(1,1);
    let seed = 42;
    function noise(){
        seed = (Math.imul(seed,1664525)+1013904223)>>>0;
        return seed/2147483648-1;
    }
    function sound(index,name,size,level,fn,loop=false) {
        const instrument = Tracker.getInstrument(index);
        const s = instrument.sample;
        instrument.name=s.name=name;
        s.data=Array.from({length:size},(_,i)=>fn(i/8287,i));
        s.length=size;
        s.volume=level;
        if(loop) s.loop={enabled:true,start:0,length:size,type:1};
    }
    const tau=Math.PI*2;
    sound(1,"Sub kick",2100,56,t=>Math.sin(tau*(53*t+2*(1-Math.exp(-70*t))))*Math.exp(-16*t));
    sound(2,"Wire snare",1480,44,t=>(noise()*.7+.3*Math.sin(tau*185*t))*Math.exp(-22*t));
    sound(3,"Pulse bass",64,34,(_,i)=>.66*Math.sin(tau*i/64)+.22*Math.sin(tau*i/32),true);
    sound(4,"Glass bell",3900,36,t=>(.55*Math.sin(tau*259*t)+.32*Math.sin(tau*518*t))*Math.exp(-7*t));
    for(let p=0;p<2;p++){
        Tracker.setCurrentPattern(p);
        const data=Tracker.getCurrentPatternData();
        function note(r,ch,period,instrument,effect=0,param=0){
            const cell=data[r][ch];
            cell.setPeriod(period);
            Object.assign(cell,{instrument,effect,param});
        }
        for(let r=0;r<64;r+=4){
            const bar=r>>4;
            if(r%8===0) note(r,0,428,1);
            else note(r,1,428,2);
            const bass = (p?[320,360,428,480]:[428,360,320,360])[bar];
            note(r,2,r%16===12?bass/2:bass,3);
            const lead=[214,180,160,143,135,160,180,202][(r/4+p*3)%8];
            note(r+2,3,lead,4,12,32);
        }
    }
    Tracker.setCurrentPattern(0);
    EventBus.trigger(EVENT.songPropertyChange,song);
    EventBus.trigger(EVENT.instrumentChange,1);
    EventBus.trigger(EVENT.patternChange,0);
}
