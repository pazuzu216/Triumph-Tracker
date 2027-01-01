import EventBus from "../eventBus.js";
import {EDITACTION, EVENT, NOTEPERIOD, fourthOctave} from "../enum.js";
import Tracker from "../tracker.js";
import UI from "./ui.js";

// Cells can be partial (FX only) or cleared with {}. Block commands pass
// arrays of these snapshots. A command that changed nothing must retain Redo.
const noteFields=["instrument","period","note","effect","param","volumeEffect"];
export function notesDiffer(a,b){
    if(Array.isArray(a))return a.length!==b.length||a.some((cell,i)=>notesDiffer(cell,b[i]));
    return noteFields.some(k=>(a?.[k]||0)!==(b?.[k]||0));
}

var StateManager = function(){
	var me = {};
	const limit=1024, budget=64*1024*1024;
    const pitches=new Map(Object.values({...NOTEPERIOD,...fourthOctave}).map(n=>[n.period,n.name]));
    let history={undo:[],redo:[]},locked=false,bytes=0;
    const listeners=new Set();
    const notify=()=>listeners.forEach(fn=>fn());
    me.subscribe=fn=>{listeners.add(fn);return ()=>listeners.delete(fn);};
    me.stats=()=>({bytes,limit});
    // Estimate retained sample storage without walking PCM or copying it.
    const buffers=new Map();
    function retain(buffer,action,size){
        (action.buffers??=[]).push(buffer);
        const record=buffers.get(buffer);
        if(record)record.refs++;
        else{
            buffers.set(buffer,{refs:1,size});
            bytes+=size;
        }
        return 0;
    }
    function release(action){
        bytes-=action.bytes;
        for(const buffer of action.buffers||[]){
            const record=buffers.get(buffer);
            if(!--record.refs){
                bytes-=record.size;
                buffers.delete(buffer);
            }
        }
    }
    function cost(value,action,seen=new Set()){
        if(!value||typeof value!=="object"||seen.has(value))return 0;
        seen.add(value);
        if(ArrayBuffer.isView(value))return retain(value.buffer,action,value.buffer.byteLength);
        if(Array.isArray(value)){
            if(typeof value[0]==="number")return retain(value,action,value.length*8);
            return value.reduce((n,v)=>n+cost(v,action,seen),32);
        }
        if(value.sample)return cost(value.sample,action,seen);
        if(value.data)return cost(value.data,action,seen);
        if(value.patterns)return value.table?value.patterns.length*8+1024:value.patterns.length*256*96;
        return 96;
    }
    me.value=(from,to,setValue,name,meta={})=>{
        if(Object.is(from,to))return;
        me.registerEdit({type:EDITACTION.VALUE,id:Symbol(),target:{setValue},from,to,name,...meta});
    };
    me.registerEdit=action=>{
        if(locked)return;
        const {undo,redo}=history,prev=undo.at(-1);
        if(Array.isArray(action.data)&&action.type!==EDITACTION.DATA){
            action.data=action.data.filter(n=>notesDiffer(n.from,n.to));
            if(!action.data.length)return;
        }
        const cell=action.data?.[0]?.position;
        action.pos??=Tracker.getCurrentSongPosition();
        if(cell){
            action.pattern=action.id;
            action.row=cell.row;
            action.track=cell.track;
        }
        if(!action.name&&action.type===EDITACTION.NOTE){
            const note=action.data[0].to;
            const pitch=pitches.get(note?.period);
            action.name=pitch?"Note "+pitch:note?"Edit cell":"Clear cell";
        }
        action.name||=action.type===EDITACTION.DATA?"Sample":cell?"Pattern edit":"Edit";
        for(const r of redo)release(r);
        redo.length=0;
        if(action.type===EDITACTION.VALUE&&prev?.type===action.type&&action.id===prev.id&&prev.target===action.target){
            release(prev);
            undo.pop();
            action.from=prev.from;
        }
        action.bytes=256+(action.data?.length||0)*160+cost([action.from,action.to,action.retained],action);
        bytes+=action.bytes;
        undo.push(action);
        while(undo.length>limit||bytes>budget&&undo.length>1)release(undo.shift());
        notify();
    };
    function move(forward,jumping=false){
        if(locked)return false;
        const src=forward?history.redo:history.undo,dst=forward?history.undo:history.redo;
        const a=src.at(-1);
        if(!a)return false;
        locked=true;
        try{
            const live=!jumping&&(a.type===EDITACTION.NOTE||a.live);
            me.beforeMove?.(live);
            if(a.instrument&&a.instrument!==Tracker.getCurrentInstrumentIndex())Tracker.setCurrentInstrumentIndex(a.instrument);
            switch(a.type){
                case EDITACTION.NOTE:
                case EDITACTION.RANGE:
                case EDITACTION.TRACK:
                case EDITACTION.PATTERN:{
                    const pattern=Tracker.getSong().patterns[a.id];
                    for(const item of a.data){
                        const note=pattern[item.position.row][item.position.track];
                        const state=forward?item.to:item.from;
                        if(state)note.populate(state);else note.clear();
                    }
                    // During playback the edited pattern can be off screen.
                    // Notify editor controls of the pattern still under the cursor.
                    EventBus.trigger(EVENT.patternChange,Tracker.getCurrentPattern());
                    break;
                }
                case EDITACTION.VALUE:a.target.setValue(forward?a.to:a.from);break;
                case EDITACTION.DATA:
                    a.undo=!forward;a.redo=forward;
                    EventBus.trigger(EVENT.showView,"sample");
                    EventBus.trigger(EVENT.commandProcessSample,a);
                    break;
                default:throw Error("Unknown undo action");
            }
            src.pop();dst.push(a);
            me.afterMove?.(a,forward);
            if(!jumping)UI.setStatus((forward?"Redo ":"Undo ")+a.name);
            return true;
        }finally{locked=false;if(!jumping)notify();}
    }
    me.undo=()=>move(false);
    me.redo=()=>move(true);
    me.goTo=index=>{
        if(locked||!Number.isInteger(index)||index<0||index>history.undo.length+history.redo.length)return;
        try{
            while(history.undo.length!==index&&move(index>history.undo.length,true)){}
        }finally{notify();}
    };

    me.createNoteUndo = function(pattern,track,row,note){
		return {
			target: EDITACTION.PATTERN,
			type: EDITACTION.NOTE,
			id: pattern,
			data:[{
				position: {
					track: track,
					row: row
				},
				from: note.duplicate()
			}]
		};
	};

	me.createTrackUndo = function(pattern){
		return {
			target: EDITACTION.PATTERN,
			type: EDITACTION.TRACK,
			id: pattern,
			data:[]
		};
	};

	me.createPatternUndo = function(pattern){
		return {
			target: EDITACTION.PATTERN,
			type: EDITACTION.PATTERN,
			id: pattern,
			data:[]
		};
	};

	me.createRangeUndo = function(pattern){
		return {
			target: EDITACTION.PATTERN,
			type: EDITACTION.RANGE,
			id: pattern,
			data:[]
		};
	};

	me.createValueUndo = function(control){
		return {
			target: control,
			type: EDITACTION.VALUE,
			id: control.name,
			from: control.getPrevValue(),
			to: control.getValue()
		};
	};

	me.createSampleUndo = function(action,rangeStart,rangeLength){
		return {
			target: EDITACTION.SAMPLE,
			type: EDITACTION.DATA,
			id: "sample" + Tracker.getCurrentInstrumentIndex(),
			instrument: Tracker.getCurrentInstrumentIndex(),
			from: rangeStart || 0,
			to: rangeLength || 0,
			action: action
		};
	};
	
	me.addNote = function(actionList,track,row,note){
		var noteInfo = {
			position:{
				track:track,
				row: row
			},
			from:note?note.duplicate():{}
		};
		actionList.data.push(noteInfo);
		return noteInfo;
	};
	
	me.getHistory = function(){
		return history;
	}
	
	me.clear = function(){
		history = {undo:[],redo:[]};buffers.clear();bytes=0;notify();
	}

	me.lock = function(){
		locked=true;
	}
	me.unLock = function(){
		locked=false;
	}

	me.canUndo = function(){
		return history.undo.length>0;
	}

	me.canRedo = function(){
		return history.redo.length>0;
	}

	me.getUndoLabel = function(){
		var name = "";
		if (history.undo.length){
			name= history.undo[history.undo.length-1].name || "";
		}
		return "Undo " + name;
	}

	me.getRedoLabel = function(){
		var name = "";
		if (history.redo.length){
			name= history.redo[history.redo.length-1].name || "";
		}
		return "Redo " + name;
	}

	EventBus.on(EVENT.commandUndo,me.undo);
	EventBus.on(EVENT.commandRedo,me.redo);

	return me;
}();

export default StateManager;
