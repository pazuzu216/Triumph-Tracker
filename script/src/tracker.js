import {unpackFileData} from "./fileformats/packedFile.js";
import {inform} from "./ui/requester.js";
import {patternFlow} from "./audio/patternFlow.js";
import {loopPlayback} from "./audio/ptLoops.js";
import {sampleSource} from "./audio/sampleBuffer.js";
import {ptOffset,currentOffset} from "./audio/ptOffset.js";
import {EVENT, FILETYPE, extendedPeriods, FTNOTEPERIOD, NOTEOFF, NOTEPERIOD, PLAYTYPE, SETTINGS, STEREOSEPARATION, TRACKERMODE} from "./enum.js";
import Host from "./host.js";
import UI from "./ui/ui.js"
import {BinaryStream, loadFile} from "./filesystem.js"
import FileDetector from "./fileformats/detect.js";
import EventBus from "./eventBus.js";
import Audio from "./audio.js";
import Playlist from "./models/playlist.js";
import {getUrlParameter} from "./lib/util.js";
import Input from "./ui/input.js";
import WAAClock from "./lib/waaclock.js";
import Instrument from "./models/instrument.js";
import Editor from "./editor.js";
import Note from "./models/note.js";
import StateManager from "./ui/stateManager.js";
import Favorites from "./models/favorites.js";

// Paula periods are integers. One vibrato cycle spans 64 phase steps.
const sineMagnitude = Array.from({length:32},(_,i)=>Math.floor(255*Math.sin(i*Math.PI/32)));
function modVibrato(channel,period,speed,depth){
    const phase=channel.vibratoPhase || 0;
    const step=phase & 31;
    const shape=channel.vibratoWave & 3;
    let magnitude=255;
    if (shape===0) magnitude=sineMagnitude[step];
    if (shape===1) magnitude=phase<32 ? step*8 : 255-step*8;
    channel.vibratoPhase=(phase+speed)&63;
    const delta=(magnitude*depth)>>7;
    return ((phase<32 ? period+delta : period-delta)&0xffff) || 65536;
}

// ProTracker modulates a temporary 0..64 volume, leaving the channel base intact.
function modTremolo(channel,base,speed,depth){
    const phase=channel.tremoloPhase || 0;
    const step=phase & 31;
    const shape=channel.tremoloWave & 3;
    let magnitude=255;
    if (shape===0) magnitude=sineMagnitude[step];
    // PT's ramp uses the sign of the vibrato counter for its direction.
    if (shape===1) magnitude=(channel.vibratoPhase & 32) ? 255-step*8 : step*8;
    channel.tremoloPhase=(phase+speed)&63;
    const delta=(magnitude*depth)>>6;
    return Math.max(0,Math.min(64,Math.round(base*64/100)+(phase<32?delta:-delta)))/64;
}

export var periodNoteTable = {};
export var periodFinetuneTable = {};
export var nameNoteTable = {};
export var noteNames = [];
export var FTNotes = [];
export var FTPeriods = [];

var Tracker = (function(){

	// TODO: strip UI stuff
	var me = {};
	me.isMaster = true;

	var clock;

	var isRecording = false;
	var isPlaying = false;

	var song;
	var instruments = [];

	var currentInstrumentIndex = 1;
	var prevInstrumentIndex;
	var currentPattern = 0;
	var prevPattern;
	var currentPatternPos = 0;
	var prevPatternPos;
	var currentPlayType = PLAYTYPE.song;
	var currentPatternData;

	var currentSongPosition = 0;
	var prevSongPosition = 0;

	var vibratoFunction;
	var tremoloFunction;

	var bpm = 125; // bmp
	var ticksPerStep = 6;
	var tickTime = 2.5/bpm;
    // Keep the initial tempo independent of Fxx changes during playback.
    const initialTempo={bpm,speed:ticksPerStep};
    me.getInitialTempo=()=>({...initialTempo});
	var tickCounter = 0;
	var mainTimer;
    let pauseTimer;

	var trackCount = 4;
	var patternLength = 64;
	var trackerMode = TRACKERMODE.PROTRACKER;

	var swing = 0; // swing in milliseconds. NOTE: this is not part of any original Tracker format, just nice to have on beat sequences

	var trackNotes = [];
	var trackEffectCache = [];
	var trackerStates = [];
	var patternLoopStart = [];
	var patternLoopCount = [];
    let ptLoops;
    function resetLoopPlayback(){
        ptLoops?.stop();
        ptLoops=undefined;
    }
	
	//console.log("ticktime: " + tickTime);

	me.init = function(config){

		for (var i=0;i<trackCount;i++){
			trackNotes.push({});
			trackEffectCache.push({});
		}
		
		for (var i = -8; i<8;i++){
			periodFinetuneTable[i] = {};
		}

		for (var key in NOTEPERIOD){
			if (NOTEPERIOD.hasOwnProperty(key)){
				var note = NOTEPERIOD[key];
				periodNoteTable[note.period] = note;
				nameNoteTable[note.name] = note;
				noteNames.push(note.name);

				// build fineTune table
				if (note.tune){
					for (i = -8; i<8;i++){
						var table =  periodFinetuneTable[i];
						var index = i+8;
						table[note.tune[index]] = note.period;
					}
				}
			}
		}

		var ftCounter = 0;
		for (key in FTNOTEPERIOD){
			if (FTNOTEPERIOD.hasOwnProperty(key)){
				var ftNote = FTNOTEPERIOD[key];
				if (!ftNote.period) ftNote.period = 1;
				FTNotes.push(ftNote);
				FTPeriods[ftNote.period] = ftCounter;
				if (ftNote.modPeriod) FTPeriods[ftNote.modPeriod] = ftCounter;
				ftCounter++;
			}
		}

		if (config) {
			Host.init();
			Audio.init(config.audioContext,config.audioDestination);
			if (config.plugin){
				me.isPlugin = true;
				UI.initPlugin(config);
				if (typeof config.isMaster === "boolean") me.isMaster = config.isMaster;
				if (config.handler){
					EventBus.on(EVENT.songBPMChange,function(bpm){
						config.handler(EVENT.songBPMChange,bpm);
					});
					EventBus.on(EVENT.songBPMChangeIgnored,function(bpm){
						config.handler(EVENT.songBPMChangeIgnored,bpm);
					});



					EventBus.on(EVENT.songSpeedChange,function(speed){
						config.handler(EVENT.songSpeedChange,speed);
					});
					EventBus.on(EVENT.songSpeedChangeIgnored,function(speed){
						config.handler(EVENT.songSpeedChangeIgnored,speed);
					});


					EventBus.on(EVENT.patternEnd,function(time){
						config.handler(EVENT.patternEnd,time);
					});
				}
			}
		}

	};
	
	me.setMaster = function(value){
		me.isMaster = value;
	}

	me.isMaster = function(){
		return !!me.isMaster;
	}

	me.setCurrentInstrumentIndex = function(index){
		if (song.instruments[index]){
			currentInstrumentIndex = index;
			if (prevInstrumentIndex!=currentInstrumentIndex) EventBus.trigger(EVENT.instrumentChange,currentInstrumentIndex);
			prevInstrumentIndex = currentInstrumentIndex;
		}else{
			if (index<=me.getMaxInstruments()){
				for (var i = song.instruments.length, max = index;i<=max;i++){
					me.setInstrument(i,Instrument());
				}

				var instrumentContainer = [];
				for (i = 1;i<=max;i++){
					var instrument = song.instruments[i] || {name:""};
					instrumentContainer.push({label: i + " " + instrument.name, data: i});
					EventBus.trigger(EVENT.instrumentListChange,instrumentContainer);
				}

				currentInstrumentIndex = index;
				if (prevInstrumentIndex!=currentInstrumentIndex) EventBus.trigger(EVENT.instrumentChange,currentInstrumentIndex);
				prevInstrumentIndex = currentInstrumentIndex;
			}
		}
	};

	me.getCurrentInstrumentIndex = function(){
		return currentInstrumentIndex;
	};

	me.getCurrentInstrument = function(){
		return instruments[currentInstrumentIndex];
	};

	me.getMaxInstruments = function(){
		return me.inFTMode() ? 128 : 31;
	};

	me.setCurrentPattern = function(index){
		currentPattern = index;
		currentPatternData = song.patterns[currentPattern];

		if (!currentPatternData){
			// insert empty pattern;
			currentPatternData = getEmptyPattern();
			song.patterns[currentPattern] = currentPatternData;
		}
		patternLength = currentPatternData.length;
		if (prevPattern!=currentPattern) EventBus.trigger(EVENT.patternChange,currentPattern);
		prevPattern = currentPattern;
	};
	me.getCurrentPattern = function(){
		return currentPattern;
	};
	me.getCurrentPatternData = function(){
		return currentPatternData;
	};
	me.updatePatternTable = function(index,value){
		song.patternTable[index] = value;
		EventBus.trigger(EVENT.patternTableChange,value);
		if (index == currentSongPosition) {
			prevPattern = undefined;
			Tracker.setCurrentPattern(value);
		}
	};

	me.setCurrentPatternPos = function(index){
		currentPatternPos = index;
		if (prevPatternPos!=currentPatternPos) EventBus.trigger(EVENT.patternPosChange,{current: currentPatternPos, prev: prevPatternPos});
		prevPatternPos = currentPatternPos;
	};
	me.getCurrentPatternPos = function(){
		return currentPatternPos;
	};
	me.moveCurrentPatternPos = function(amount){
		var newPos = currentPatternPos + amount;
		var max = patternLength-1;
		if (newPos<0) newPos = max;
		if (newPos>max) newPos = 0;
		me.setCurrentPatternPos(newPos);
	};


	me.getCurrentSongPosition = function(){
		return currentSongPosition;
	};
	me.setCurrentSongPosition = function(position,fromUserInteraction){
		currentSongPosition = position;
		if (currentSongPosition != prevSongPosition){
			EventBus.trigger(EVENT.songPositionChange,currentSongPosition);
			if (song.patternTable) me.setCurrentPattern(song.patternTable[currentSongPosition]);
			prevSongPosition = currentSongPosition;

			if (fromUserInteraction && me.isPlaying()){
				me.stop();
				me.togglePlay();
			}
		}
	};

	me.setPlayType = function(playType){
		currentPlayType = playType;
		EventBus.trigger(EVENT.playTypeChange,currentPlayType);
	};
	me.getPlayType = function(){
		return currentPlayType;
	};

	me.playSong = function(startRow){
		me.stop();
		Audio.checkState();
		//Audio.setMasterVolume(1);
		if (Number.isInteger(startRow)) currentPatternPos=startRow;
        else if (SETTINGS.playFrom !== "cursor") currentPatternPos = 0;
		me.setPlayType(PLAYTYPE.song);
		isPlaying = true;
		//Audio.startRecording();
		playPattern(currentPattern);
		EventBus.trigger(EVENT.playingChange,isPlaying);
	};

	me.playPattern = function(startRow){
		me.stop();
        Audio.checkState();
		//Audio.setMasterVolume(1);
		if (Number.isInteger(startRow)) currentPatternPos=startRow;
		else if (SETTINGS.playFrom !== "cursor") currentPatternPos = 0;
		me.setPlayType(PLAYTYPE.pattern);
		isPlaying = true;
		playPattern(currentPattern);
		EventBus.trigger(EVENT.playingChange,isPlaying);
	};

	// Keep the audio clock independent of the animation frame displaying the row.
    const recordRows=[];
    let rowSerial=0;
    me.nearestRow=()=>{
        const now=Audio.context.currentTime;
        while(recordRows.length>1 && recordRows[1].time<=now) recordRows.shift();
        const [a,b]=recordRows;
        if(!a || now<(a.time+a.end)/2) return a;
        return b || a.next || a;
    };
    const clicks=new Set();
    me.beat=function(time,accent){
        const ctx=Audio.context, source=ctx.createOscillator(), gain=ctx.createGain();
        source.frequency.value=accent?1400:950;
        gain.gain.setValueAtTime(.08,time);
        gain.gain.exponentialRampToValueAtTime(.0001,time+.045);
        source.connect(gain).connect(ctx.destination);
        clicks.add(source);
        source.onended=()=>clicks.delete(source);
        source.start(time);
        source.stop(time+.05);
    };
    me.stopClicks=()=>{for(const click of clicks) click.stop(); clicks.clear();};
    me.stop = function(){
        clearTimeout(pauseTimer);
        me.stopClicks();
        resetLoopPlayback();
		if (clock) clock.stop();
		Audio.disable();
		if (!me.isPlugin) Audio.setMasterVolume(1);
		if (UI) {
			UI.setStatus("Ready");
			Input.clearInputNotes();
		}

		me.clearEffectCache();
		//Audio.stopRecording();

		for (var i = 0; i<trackCount; i++){
			if (trackNotes[i].source && !trackNotes[i].loopVoice?.replaced){
				try{
					trackNotes[i].source.stop();
				}catch (e){
				}
			}
            if (!me.inFTMode()){
                // Stop disables DMA. Remember the instrument for bare notes,
                // but a later sample number alone cannot restart this voice.
                const {currentInstrument,currentVolume}=trackNotes[i];
                trackNotes[i]={currentInstrument,currentVolume};
            }
		}

		isPlaying = false;
		EventBus.trigger(EVENT.playingChange,isPlaying);
	};

	me.pause = function(){
		// this is only called when speed is set to 0
		if (clock) clock.stop();
		isPlaying = false;
		EventBus.trigger(EVENT.playingChange,isPlaying);
	};

	me.togglePlay = function(){
		if (me.isPlaying()){
			me.stop();
		}else{
			if (currentPlayType == PLAYTYPE.pattern){
				me.playPattern();
			}else{
				me.playSong();
			}
		}
	};

	me.getProperties = function(){
		return{
			ticksPerStep: ticksPerStep,
			tickTime: tickTime
		}
	};

    me.resetPatternLoops = function(){
        patternLoopStart = [];
        patternLoopCount = [];
    };

    me.repeatEffects = function(time){
        for (let i=0;i<trackCount;i++){
            // EDx is a tick command, so it also fires on EEx repeats.
            const delay=trackNotes[i]?.effects?.delayedAttack;
            if (delay) playNote(delay.note,i,time,delay.songPos,0);
            applyEffects(i,time,0,true);
        }
        ptLoops?.render(Audio.context,time,tickTime,ticksPerStep,true);
    };

	function playPattern(patternIndex){
		patternIndex = patternIndex || 0;

		clock = clock || new WAAClock(Audio.context);
		clock.start();
		Audio.enable();
		if (UI) UI.setStatus("Playing");
		me.resetPatternLoops();

		currentPatternData = song.patterns[patternIndex];
		var thisPatternLength = currentPatternData.length;
		var stepResult = {};

		// look-ahead playback - far less demanding, works OK on mobile devices
		var p = Math.max(0, Math.min(currentPatternPos, currentPatternData.length - 1));
		var time = Audio.context.currentTime + 0.1; //  add small delay to allow some time to render the first notes before playing


		// start with a small delay then make it longer
		// this is because Chrome on Android doesn't start playing until the first batch of scheduling is done?

		var delay = 0.2;

		recordRows.length=0;
        var playPatternData = currentPatternData;
		var playSongPosition = currentSongPosition;
		trackerStates = [];

		mainTimer = clock.setTimeout(function(event) {

			// WAAClock may run the first batch before setTimeout returns.
			// A leading Fxx must stretch this repeating event, never the
			// previous song's timer or an uninitialised one-shot.
			if (mainTimer !== event) mainTimer = event.repeat(delay);

			if (p>1){
				// Keep live recording in small batches. Normal playback retains
				// the longer look-ahead for slower devices and background tabs.
				delay = me.isRecording() && !me.inFTMode() ? 0.2 : 1;
				mainTimer.repeat(delay);
			}

			var maxTime = event.deadline + delay;
			Audio.clearScheduledNotesCache();


			while (time<maxTime){
                if (stepResult.pause) return;
                
                if(!stepResult.patternDelay && SETTINGS.classicClick && !me.inFTMode() && p%SETTINGS.metroRows===0){
                    if(!SETTINGS.metroChannel) me.beat(time,p%(4*SETTINGS.metroRows)===0);
                    else if(me.getInstrument(31)?.sample.length){
                        const hit=Audio.playSample(31,214,undefined,SETTINGS.metroChannel-1,{},time);
                        if(hit?.source){
                            hit.source.stop(time+SETTINGS.metroRows*ticksPerStep*tickTime);
                            clicks.add(hit.source);
                            hit.source.addEventListener("ended",()=>clicks.delete(hit.source));
                        }
                    }
                }
				if (stepResult.patternDelay){
					// the E14 effect is used: delay Pattern but keep processing effects
					stepResult.patternDelay--;

					me.repeatEffects(time);

					time += ticksPerStep * tickTime;
                }else{
                    // During EEx, p already points at the destination. Keep
                    // showing the held row until its effects finish playing.
                    me.setStateAtTime(time,{patternPos:p,songPos:playSongPosition});
                    if (!UI) me.setCurrentSongPosition(playSongPosition);
					stepResult = playPatternStep(p,time,playPatternData,playSongPosition);
                    if (stepResult.pause){
                        // F00 may be scheduled well ahead of playback. Stop
                        // cancels the callback if another Play takes over.
                        const remaining=Math.max(0,time-Audio.context.currentTime);
                        pauseTimer=setTimeout(()=>{
                            me.pause();
                            if (me.inFTMode()) me.setAmigaSpeed(6);
                        },remaining*1000);
                        if (me.autoPlay) EventBus.trigger(EVENT.songEnd,remaining);
                        return;
                    }
                    const rowStart=time;
                    time += ticksPerStep * tickTime + stepResult.tickAdjustment;
                    if(UI && !me.inFTMode() && (!me.isRecording() || SETTINGS.recordGrid===1)){
                        const pattern=song.patterns.indexOf(playPatternData);
                        if(pattern>=0) recordRows.push({serial:++rowSerial,time:rowStart,end:time+(stepResult.patternDelay||0)*ticksPerStep*tickTime,row:p,pattern});
                        if(recordRows.length>128) recordRows.shift();
                    }
					p++;
					if (p>=thisPatternLength || stepResult.patternBreak){
						if (me.inFTMode() && !(stepResult.positionBreak && stepResult.targetSongPosition == playSongPosition)){
							//We're not in a pattern loop
							me.resetPatternLoops();
						}
						p=0;
						if (Tracker.getPlayType() == PLAYTYPE.song){
							var nextPosition = stepResult.positionBreak ? stepResult.targetSongPosition : ++playSongPosition;

							if (me.autoPlay && stepResult.positionBreak){
								if (nextPosition<playSongPosition){
									// check if we are not in an endless playing loop when autoplay is enabled
									if (!SETTINGS.gateDebugLogging) console.log("Backwards Position Jump in autoPlay, checking for endless loop");

									// TODO: it would be better to scan if the patterns after the pattern break are used in the songlist.
									// quite a few files have unused patterns at the end.
									if (playSongPosition>=song.length-2){
										// we are near the last pattern, let's assume the song is done
										console.warn("Ending song at Position Jump in last pattern");
										nextPosition = song.length;
									}
								}
							}

							if (nextPosition>=song.length) {
								me.resetPatternLoops();
                                nextPosition = song.restartPosition ? song.restartPosition-1 : 0;
                                const remaining=(stepResult.patternDelay||0)*ticksPerStep*tickTime;
                                EventBus.trigger(EVENT.songEnd,time+remaining-Audio.context.currentTime);
							}
							if (nextPosition>=song.length) nextPosition = 0;
							playSongPosition = nextPosition;
							patternIndex = song.patternTable[playSongPosition];
							playPatternData = song.patterns[patternIndex];

							// some invalid(?) XM files have non-existent patterns in their song list - eg. cybernautic_squierl.xm
							if (!playPatternData) {
								playPatternData =  getEmptyPattern();
								song.patterns[patternIndex] = playPatternData;
							}

                            thisPatternLength = playPatternData.length;
							if (stepResult.patternBreak){
								p = stepResult.targetPatternPosition || 0;
								if (p>=playPatternData.length) p=0; // occurs in the wild - example "Lake Of Sadness" - last pattern
                            }
						}else{
							if (stepResult.patternBreak) {
								p = stepResult.targetPatternPosition || 0;
								if (p>=playPatternData.length) p=0;
							}
						}
						EventBus.trigger(EVENT.patternEnd,rowStart);
                    }
                    const scheduled=recordRows.at(-1);
                    if(scheduled && scheduled.time===rowStart && playPatternData[p])
                        scheduled.next={serial:rowSerial+1,row:p,pattern:song.patterns.indexOf(playPatternData)};
				}

			}

			// check if a playing note has looping parameters that needs further scheduling

            for (var i = 0; i<trackCount; i++){
                var trackNote = trackNotes[i];
                if (trackNote && trackNote.time && trackNote.scheduled){

					var instrument = me.getInstrument(trackNote.instrumentIndex);
					if(instrument){

					}

                	if (trackNote.scheduled.volume){
                		if ((time + delay) >= trackNote.scheduled.volume){
							var scheduledtime = instrument.scheduleEnvelopeLoop(trackNote.volumeEnvelope,trackNote.scheduled.volume,2);
							trackNote.scheduled.volume += scheduledtime;
                        }
					}

					if (trackNote.scheduled.panning){
						if ((time + delay) >= trackNote.scheduled.panning){
							scheduledtime = instrument.scheduleEnvelopeLoop(trackNote.panningEnvelope,trackNote.scheduled.panning,2);
							trackNote.scheduled.panning += scheduledtime;
						}
					}
				}
            }


		},0.01).repeat(delay).tolerance({early: 0.1});

	}


	function playPatternStep(step,time,patternData,songPostition){

		patternData = patternData || currentPatternData;
		// note: patternData can be different than currentPatternData when playback is active with long look ahead times

		var patternStep = patternData[step];
        if (!patternStep) return {tickAdjustment:0};
        const previousTick=tickTime;
        if (SETTINGS.pt23Loops && !me.inFTMode() && trackCount===4){
            ptLoops??=loopPlayback();
            patternStep.forEach((note,i)=>{
                const sample=note?.instrument ? me.getInstrument(note.instrument)?.sample : undefined;
                ptLoops.select(i,sample,note?.effect===14?note.param:0);
            });
        } else if (ptLoops) resetLoopPlayback();
		var tracks = trackCount;
        const result=patternFlow(patternStep,songPostition??currentSongPosition,step,
            patternLoopStart,patternLoopCount,me.inFTMode());

		// hmmm ... Whut?
		// The Speed setting influences other effects too,
		// on Amiga players the effects are processed each tick, so the speed setting on a later channel can influence the effects on a previous channel ...
		// This is implemented by setting the speed before all other effects
		// example: see the ED2 command pattern 0, track 3, step 32 in AceMan - Dirty Tricks.mod
		// not sure this is 100% correct, but in any case it's more correct then setting it at the track it self.
		// Thinking ... ... yes ... should be fine as no speed related effects are processed on tick 0?
		//
		

		for (var i = 0; i<tracks; i++){
			note = patternStep[i];
			if (note && note.effect && note.effect === 15){
				if (note.param===0){
                    result.pause=true;
                }else if (note.param < 32 || (SETTINGS.vblank && !me.inFTMode())){
					Tracker.setAmigaSpeed(note.param,note);
				}else{
					Tracker.setBPM(note.param,note);
				}
			}
		}
		// The CIA has already started the first tick when Fxx writes the new tempo.
        const adjustment=me.inFTMode()?0:previousTick-tickTime;
        result.tickAdjustment=adjustment;
        // F00 runs only tick zero. It never writes zero to the speed register.
        const rowSpeed=ticksPerStep;
        if (result.pause) ticksPerStep=1;

		for (var i = 0; i<tracks; i++){
			var note = patternStep[i];
			if (note){
                var songPos = {position: songPostition, step: step};

                var playtime = time;
                if (swing){
                    var swingTime = ((Math.random() * swing * 2) - swing) / 1000;
                    playtime += swingTime;
                }


                playNote(note,i,playtime,songPos,adjustment);
			}
		}

		for (i = 0; i<tracks; i++){
			applyEffects(i,time,adjustment)
		}
        ptLoops?.render(Audio.context,time,tickTime,ticksPerStep,false,adjustment);
        if (result.pause) ticksPerStep=rowSpeed;

		return result;
	}

	me.playPatternStep = playPatternStep;

    // Paula reloads the selected loop at the end of the current transfer.
    // Account for each pitch interval at its own rate, including intervals
    // before the instrument was selected. Position counts bytes across wraps.
    function advanceSample(note,until){
        const dma=note.dma??={time:note.time,position:note.sampleOffset||0,rate:note.sampleRate};
        if (until<=dma.time) return;
        const pending=note.pendingSwap;
        if (pending && pending.time<until){
            const from=Math.max(dma.time,pending.time);
            const source=note.source, hz=source.context.sampleRate;
            const position=dma.position+(from-dma.time)*dma.rate;
            const firstEnd=note.firstLoopEnd || (source.loop ? Math.round(source.loopEnd*hz) : source.buffer.length);
            let remaining=note.swapStopped ? 0 : firstEnd-position;
            if (source.loop && remaining < -1e-7){
                const length=Math.round((source.loopEnd-source.loopStart)*hz);
                remaining+=Math.ceil(-remaining/length)*length;
            }
            const when=from+Math.max(0,remaining)/dma.rate;
            if (when<until){
                delete note.pendingSwap;
                reloadLoop(note,pending.slot,when);
            }
        }
        dma.position+=(until-dma.time)*dma.rate;
        dma.time=until;
    }

    function reloadLoop(note,slot,when){
        const sample=me.getInstrument(slot)?.sample;
        if (!note.swapStopped && !note.loopVoice?.replaced) note.source.stop(when);
        if (!sample?.loop.enabled || sample.loop.length<=2){
            note.swapStopped=true;
            ptLoops?.trigger(note.track,note,undefined,0,when);
            return;
        }
        // The channel keeps its volume, panning and pitch effects. Only
        // the PCM source switches, directly to the repeat, with no attack.
        const context=note.source.context,offset=sample.loop.start;
        const source=sampleSource(context,sample,!SETTINGS.unrollLoops,false);
        const rate=note.dma.rate/context.sampleRate;
        source.playbackRate.value=rate;
        source.connect(note.volume);
        source.start(when,offset/context.sampleRate);
        note.source=source;
        note.instrumentIndex=slot;
        note.firstLoopEnd=0;
        note.swapStopped=false;
        note.dma.time=when;
        note.dma.position=offset;
        ptLoops?.trigger(note.track,note,sample,offset,when,rate);
    }

	function playNote(note,track,time,songPos,adjustment){

		var defaultVolume = 100;
		var trackEffects = {};

		var instrumentIndex = note.instrument;
		var notePeriod = note.period;
		var noteIndex = note.index;


		if (notePeriod && !instrumentIndex){
			// reuse previous instrument
			instrumentIndex = trackNotes[track].currentInstrument;
			defaultVolume = typeof trackNotes[track].currentVolume === "number" ? trackNotes[track].currentVolume : defaultVolume;
		}

		if (typeof note.instrument === "number"){
			instrument = me.getInstrument(note.instrument);
			if (instrument) {
				defaultVolume = 100 * (instrument.sample.volume/64);
			}
		}

		if (typeof instrumentIndex === "number"){
			instrument = me.getInstrument(instrumentIndex);
		}

		const current=trackNotes[track], cache=trackEffectCache[track];
        const classic=!me.inFTMode();
        const ptOffsets=classic && SETTINGS.emulateProtracker1OffsetBug;
        if (ptOffsets && (note.instrument || note.effect===9 || notePeriod)){
            const sample=me.getInstrument(note.instrument || current.currentInstrument)?.sample;
            trackEffects.offset=ptOffset(cache.offset??={},note,sample);
        }
        if (classic){
            // E5x belongs to this channel until the next instrument selection.
            if (note.instrument) delete cache.tuning;
            if (note.effect===14 && (note.param>>4)===5){
                const nibble=note.param&15;
                cache.tuning=nibble<8 ? nibble : nibble-16;
            }
            trackEffects.channelTune=cache.tuning;
        }
        const tuning=cache.tuning ?? instrument?.getFineTune() ?? 0;
        const retrigger=note.effect===14 && (note.param>>4)===9 && (note.param&15);
        const porta=note.effect===3 || note.effect===5;
        const delay=note.effect===14 && (note.param>>4)===13 ? note.param&15 : 0;
        if (classic && delay && note.instrument && current.volume){
            // EDx delays the attack, not the write to the volume register.
            current.volume.gain.setValueAtTime(defaultVolume/100,time);
            current.currentVolume=defaultVolume;
        }
        if (classic && (trackCount===4 || SETTINGS.useSampleSwapping)){
            if ((notePeriod && !porta && !delay) || retrigger) delete current.pendingSwap;
            else if (current.source){
                if (note.instrument && instrument){
                    if (instrumentIndex===current.instrumentIndex && !current.swapStopped) delete current.pendingSwap;
                    else current.pendingSwap={slot:instrumentIndex,time};
                }
                if (current.pendingSwap && delay && notePeriod && delay<ticksPerStep){
                    // A reload can precede the delayed attack on the old voice.
                    advanceSample(current,time+delay*tickTime+adjustment);
                }
            }
        }

        var volume = defaultVolume;
		var doPlayNote = true;


		if (noteIndex && me.inFTMode()){

			if (noteIndex === 97) {
				noteIndex = NOTEOFF;
			}

			if (noteIndex === NOTEOFF){
				var offInstrument = instrument || me.getInstrument(trackNotes[track].currentInstrument);
				if (offInstrument){
					volume = offInstrument.noteOff(time,trackNotes[track]);
				}else{
					if (!SETTINGS.gateDebugLogging) console.log("no instrument on track " + track);
					volume = 0;
				}
				defaultVolume = volume;
				doPlayNote = false;
			}else{

				if (instrument){
					instrument.setSampleForNoteIndex(noteIndex);

					if (instrument.sample.relativeNote) noteIndex += instrument.sample.relativeNote;
					// TODO - check of note gets out of range
					// but apparently they still get played ... -> extend scale to 9, 10 or 11 octaves ?
					// see jt_letgo.xm instrument 6 (track 20) for example
				}

				if (me.useLinearFrequency){
					notePeriod = 7680 - (noteIndex-1)*64;
				}else{
					var ftNote = FTNotes[noteIndex];
					if (ftNote) notePeriod = ftNote.period;
				}
			}
		}


		var value = note.param;
		var x,y;

        if (note.volumeEffect && me.inFTMode()){
        	var ve = note.volumeEffect;
            x = ve >> 4;
			y = ve & 0x0f;

            if (ve>15 && ve<=80){
                volume = ((ve-16)/64)*100;
                defaultVolume = volume;

				// note this is not relative to the default instrument volume but sets the instrument volume
				trackEffects.volume = {
					value: volume
				};
            }else{

            	switch(x){
					case 6:
						// volume slide down
                        trackEffects.fade = {
                            value: y * -1 * 100/64
                        };
						break;
					case 7:
						// volume slide up
                        trackEffects.fade = {
                            value: y * 100/64
                        };
						break;
					case 8:
						// Fine volume slide down
						trackEffects.fade = {
							value: -y * 100/64,
							fine: true
						};
						break;
					case 9:
						// Fine volume slide up
						trackEffects.fade = {
							value: y * 100/64,
							fine: true
						};
						break;
					case 10:
						// set vibrato speed
						console.warn("set vibrato speed not implemented");
						break;
					case 11:
						// Vibrato
						console.warn("Vibrato not implemented");
						break;
					case 12:
						// Set panning
						trackEffects.panning = {
							value: (ve-192)*17,
							slide: false
						};
						break;
					case 13:
						// Panning slide left
						console.warn("Panning slide left not implemented - track " + track);
						trackEffects.panning = {
							value: ve,
							slide: true
						};
						break;
					case 14:
						// Panning slide right
						console.warn("Panning slide right not implemented - track " + track);
						break;
					case 15:
						// Tone porta
						console.warn("Tone Porta not implemented");
						break;
				}
			}

        }

        // An instrument number alone reloads its volume on tick zero, without
        // restarting the sample. Cxx below can override it on the same tick.
        if (!me.inFTMode() && note.instrument && !note.period){
            trackEffects.volume={value:defaultVolume};
        }
		switch(note.effect){
			case 0:
				// Arpeggio
				if (value){
					x = value >> 4;
					y = value & 0x0f;


					instrument = instrument || me.getInstrument(trackNotes[track].currentInstrument);

					if (me.inFTMode()){
                        if (instrument){
							var _noteIndex = noteIndex || trackNotes[track].noteIndex;
							var root = instrument.getPeriodForNote(_noteIndex,true);
                            if (noteIndex === NOTEOFF) {
                                trackEffects.arpeggio = trackEffectCache[track].arpeggio;
                            }else{
                                trackEffects.arpeggio = {
                                    root: root,
                                    interval1: root - instrument.getPeriodForNote(_noteIndex+x,true),
                                    interval2: root - instrument.getPeriodForNote(_noteIndex+y,true),
                                    step:1
                                };

                                trackEffectCache[track].arpeggio = trackEffects.arpeggio
							}
                        }
					}else{
                        // Resolve after the note starts, using the actual channel
                        // period (including previous slides and finetune).
                        trackEffects.arpeggio={x,y,tune:cache.tuning ?? instrument?.getFineTune() ?? 0};
					}


				}

				// set volume, even if no effect present
				// note: this is consistent with the Protracker 3.15 and later playback
				// on Protracker 2.3 and 3.0, the volume effect seems much bigger - why ? (see "nugget - frust.mod")
				if (note.instrument){
					trackEffects.volume = {
						value: defaultVolume
					};
				}

				break;
			case 1:
				// Slide Up
				value = value * -1;

				// note: on protracker 2 and 3 , the effectcache is NOT used on this effect
				// it is on Milkytracker (in all playback modes)

				if (me.inFTMode()){
					if (!value && trackEffectCache[track].slideUp) value = trackEffectCache[track].slideUp.value;
				}

				trackEffects.slide = {
					up: true,
					value: value
				};
				trackEffectCache[track].slideUp = trackEffects.slide;
				break;
			case 2:
				// Slide Down

				// note: on protracker 2 and 3 , the effectcache is NOT used on this effect
				// it is on Milkytracker (in all playback modes)

				if (me.inFTMode()){
					if (!value && trackEffectCache[track].slideDown) value = trackEffectCache[track].slideDown.value;
				}

				trackEffects.slide = {
					value: value
				};
				trackEffectCache[track].slideDown = trackEffects.slide;
				break;
            case 3:
            case 5: {
                // 3xx and 5xx share speed and destination. 5xy only changes
                // the volume slide, even when no pitch destination remains.
                doPlayNote=false;
                const combined=note.effect===5;
                const previous=cache.slide;
                let target=notePeriod;
                let direction=previous?.direction;
                if (classic){
                    // SetTonePorta latches the direction only with a new
                    // destination. A note between two slides can cross it.
                    if (target){
                        if (tuning) target=Audio.getFineTuneForPeriod(target,tuning);
                        const from=current.currentPeriod || current.startPeriod || 0;
                        direction=Math.sign(target-((from<<16)>>16));
                        if (!direction) target=0;
                    }else target=previous?.target;
                } else if (combined){
                    if (target && instrument?.getFineTune())
                        target=Audio.getFineTuneForNote(noteIndex,instrument.getFineTune());
                    if (!target) target=previous?.target || 0;
                } else {
                    if (noteIndex===NOTEOFF) target=0;
                    instrumentIndex=current.currentInstrument || instrumentIndex;
                    instrument=me.getInstrument(instrumentIndex);
                    if (target && instrument?.getFineTune()) target=instrument.getPeriodForNote(noteIndex,true);
                    if (!target) target=cache.defaultSlideTarget;
                }
                const remembered=classic ? cache.portaSpeed : previous?.value;
                const speed=combined ? remembered ?? (classic ? 0 : 1) : value || remembered || 0;
                cache.slide=trackEffects.slide={
                    tonePorta:classic,
                    target,
                    direction,
                    value:speed,
                    extended:notePeriod ? !!extendedPeriods[notePeriod] :
                        (classic || combined ? previous?.extended : cache.extendedTarget),
                    canUseGlissando:classic || !combined,
                    resetVolume:!combined && !!note.instrument
                };
                if (note.instrument) trackEffects.volume={value:defaultVolume};
                if (!combined) break;
				// and do volume slide
				value = note.param;
				if (!value){
					// don't do volume slide
				}else{
					if (note.param < 16){
						// slide down
						value = value * -1;
					}else{
						// slide up
						//value = note.param & 0x0f;
						value = note.param >> 4;
					}

					// this is based on max volume of 64 -> normalize to 100;
					value = value * 100/64;

					trackEffects.fade = {
						value: value,
						resetOnStep: !!note.instrument // volume only needs resetting when the instrument number is given, other wise the volue is remembered from the preious state
					};
					trackEffectCache[track].fade = trackEffects.fade;
				}

				break;
            }

			case 4:
				// vibrato
				// reset volume and vibrato timer if instrument number is present
				if (note.instrument) {
					if (trackNotes[track].startVolume) {
						trackEffects.volume = {
							value: volume
						};
					}

					trackNotes[track].vibratoTimer = 0;
				}

				x = value >> 4;
				y = value & 0x0f;

				var freq = me.inFTMode() ? (x*ticksPerStep)/64 : x;

                var prevVibrato = trackEffectCache[track].vibrato;
				if (x == 0 && prevVibrato) freq = prevVibrato.freq;
				if (y == 0 && prevVibrato) y = prevVibrato.amplitude;

				trackEffects.vibrato = {
					amplitude: y,
					freq: freq
				};
				if (!classic) cache.vibrato=trackEffects.vibrato;

				break;
			case 6:
				// Continue Vibrato and do volume slide

				// reset volume and vibrato timer if instrument number is present
				if (note.instrument) {
					if (trackNotes[track].startVolume) {
						trackEffects.volume = {
							value: volume
						};
					}

					trackNotes[track].vibratoTimer = 0;
				}
				if (note.param){
					if (note.param < 16){
						// volume slide down
						value = value * -1;
					}else{
						// volume slide up
						value = me.inFTMode() ? note.param & 0x0f : note.param >> 4;
					}

					// this is based on max volume of 64 -> normalize to 100;
					value = value * 100/64;

					trackEffects.fade = {
						value: value
					};
					trackEffectCache[track].fade = trackEffects.fade;
				}else{
					// on Fasttracker this command is remembered - on Protracker it is not.
					if (Tracker.inFTMode()){
						if (trackEffectCache[track].fade) trackEffects.fade = trackEffectCache[track].fade;
					}
				}

				if (trackEffectCache[track].vibrato) trackEffects.vibrato = trackEffectCache[track].vibrato;
				break;
			case 7:
				// Tremolo
				// note: having a instrument number without a period doesn't seem te have any effect (protracker)
				// when only a period -> reset the wave form / timer

				if (notePeriod && !note.instrument) {
					if (trackNotes[track].startVolume) {
						trackEffects.volume = {
							value: volume
						};
					}

					trackNotes[track].tremoloTimer = 0;
				}

				x = value >> 4;
				y = value & 0x0f;

				//var amplitude = y * (ticksPerStep-1); Note: this is the formula in the mod spec, but this seems way off;
				var amplitude = y;
				var freq = me.inFTMode() ? (x*ticksPerStep)/64 : x;

				var prevTremolo = trackEffectCache[track].tremolo;

				if (x==0 && prevTremolo) freq = prevTremolo.freq;
				if (y==0 && prevTremolo) amplitude = prevTremolo.amplitude;

				trackEffects.tremolo = {
					amplitude:amplitude,
					freq: freq
				};

				if (!classic) cache.tremolo=trackEffects.tremolo;

				break;
			case 8:
				// Original Amiga channels have fixed sides. Keep 8xx for the modern mix.
				trackEffects.panning = {
					value:value,
					slide: false
				};
				break;
			case 9:
                if (!ptOffsets){
                    // XM uses the parameter itself and has no double advance.
                    const step=value*256 || cache.offset?.stepValue || 0;
                    trackEffects.offset={value:step};
                    cache.offset={stepValue:step};
                }

				if (note.instrument){
					trackEffects.volume = {
						value: defaultVolume
					};
				}

				break;
			case 10:
				// volume slide
				if (note.param < 16){
					// slide down
					value = value * -1;
				}else{
					// slide up
					value = note.param >> 4;
				}

				// this is based on max volume of 64 -> normalize to 100;
				value = value * 100/64;

				if (!note.param && me.inFTMode()){
					var prevFade = trackEffectCache[track].fade;
					if (prevFade) value = prevFade.value;
				}

				trackEffects.fade = {
					value: value,
					resetOnStep: !!note.instrument // volume only needs resetting when the instrument number is given, otherwise the volume is remembered from the previous state
				};

				//!!! in FT2 this effect is remembered - in Protracker it is not
				if (me.inFTMode()){
					trackEffectCache[track].fade = trackEffects.fade;
				}

				break;
			case 11: // Bxx and Dxx are resolved together in patternFlow.
			case 13:
				break;
			case 12:
				//volume
				volume = ((me.inFTMode() ? note.param : Math.min(64,note.param))/64)*100;
				// not this is not relative to the default instrument volume but sets the instrument volume
				trackEffects.volume = {
					value: volume
				};
				break;
			case 14:
				// Subeffects
				var subEffect = value >> 4;
				var subValue = value & 0x0f;
					switch (subEffect){
						case 0:
							// The Amiga LED filter is controlled by the low bit.
							if (classic) Audio.setAmigaLowPassFilter((subValue & 1)===0,time);
							break;
						case 1: // Fine slide up
							subValue = subValue*-1;
							if (!classic && !subValue && trackEffectCache[track].fineSlide) subValue = trackEffectCache[track].fineSlide.value;
							trackEffects.slide = {
								up: true,
								value: subValue,
								fine: true
							};
							trackEffectCache[track].fineSlide = trackEffects.slide;
							break;
						case 2: // Fine slide down
							if (!classic && !subValue && trackEffectCache[track].fineSlide) subValue = trackEffectCache[track].fineSlide.value;
							trackEffects.slide = {
								value: subValue,
								fine: true
							};
							trackEffectCache[track].fineSlide = trackEffects.slide;
							break;
						case 3: // set glissando control
							trackEffectCache[track].glissando = !!subValue;
							break;
						case 4: // Set Vibrato Waveform
                            if (!me.inFTMode()){
                                trackEffects.vibratoWave=subValue;
                                break;
                            }
							switch(subValue){
								case 1: vibratoFunction = Audio.waveFormFunction.saw; break;
								case 2: vibratoFunction = Audio.waveFormFunction.square; break;
								case 3: vibratoFunction = Audio.waveFormFunction.sine; break; // random
								case 4: vibratoFunction = Audio.waveFormFunction.sine; break; // no retrigger
								case 5: vibratoFunction = Audio.waveFormFunction.saw; break; // no retrigger
								case 6: vibratoFunction = Audio.waveFormFunction.square; break; // no retrigger
								case 7: vibratoFunction = Audio.waveFormFunction.sine; break; // random, no retrigger
								default: vibratoFunction = Audio.waveFormFunction.sine; break;
							}
							break;
						case 5: // Set Fine Tune
							if (!classic && instrumentIndex){
								var instrument = me.getInstrument(instrumentIndex);
								trackEffects.fineTune = {
									original: instrument.getFineTune(),
									instrument: instrument
								};
								instrument.setFineTune(subValue);
							}
							break;
						case 6: // E6x and EEx are handled by patternFlow.
						case 14:
							break;
						case 7: // Set Tremolo WaveForm
                            if (!me.inFTMode()){
                                trackEffects.tremoloWave=subValue;
                                break;
                            }
							switch(subValue){
								case 1: tremoloFunction = Audio.waveFormFunction.saw; break;
								case 2: tremoloFunction = Audio.waveFormFunction.square; break;
								case 3: tremoloFunction = Audio.waveFormFunction.sine; break; // random
								case 4: tremoloFunction = Audio.waveFormFunction.sine; break; // no retrigger
								case 5: tremoloFunction = Audio.waveFormFunction.saw; break; // no retrigger
								case 6: tremoloFunction = Audio.waveFormFunction.square; break; // no retrigger
								case 7: tremoloFunction = Audio.waveFormFunction.sine; break; // random, no retrigger
								default: tremoloFunction = Audio.waveFormFunction.sine; break;
							}
							break;
						case 8: // PT loop smoothing runs after all channels are scheduled.
							break;
						case 9: // Retrigger Note
							if (subValue){
								trackEffects.reTrigger = {
									value: subValue
								}
							}
							break;
						case 10: // Fine volume slide up
							subValue = subValue * 100/64;
							trackEffects.fade = {
								value: subValue,
								fine: true
							};
							break;
						case 11: // Fine volume slide down

							subValue = subValue * 100/64;

							trackEffects.fade = {
								value: -subValue,
								fine: true
							};
							break;
						case 12: // Cut Note
                            if (!me.inFTMode() && subValue===0){
                                trackEffects.cutNote={value:0};
                                break;
                            }
							if (subValue){
								if (subValue<ticksPerStep){
									trackEffects.cutNote = {
										value: subValue
									}
								}
							}else{
								doPlayNote = false;
							}
							break;
						case 13: // Delay Sample start
                            if (classic && notePeriod && subValue<ticksPerStep){
                                trackEffects.delayedAttack={note,songPos};
                                delete current.pendingSwap;
                            }
							if (subValue){
								if (subValue<ticksPerStep){
									time += tickTime * subValue + adjustment;
								}else{
									doPlayNote = false;
									if (classic && notePeriod && current.source){
                                        // SetPeriod has already changed n_period, but EDx
                                        // never reaches DoRetrg. The next effect decides
                                        // when to write that pitch to the playing voice.
                                        current.currentPeriod=tuning ? Audio.getFineTuneForPeriod(notePeriod,tuning) : notePeriod;
                                        current.extended=!!extendedPeriods[notePeriod];
                                        current.resetPeriodOnStep=true;
                                    }
                                }
                            }
                            break;
						case 15: // Invert Loop runs on the shared tick clock.
							break;
						default:
							console.warn("Subeffect " + subEffect + " not implemented");
					}
				break;
			case 15:
				//speed
				// Note: shouldn't this be "set speed at time" instead of setting it directly?
				// TODO: -> investigate
				// TODO: Yes ... this is actually quite wrong FIXME !!!!
				
				// Note 2: this hase moved to the beginning of the "row" sequence:
				// we scan all tracks for tempo changes and set them before processing any other command.
				// this is consistant with PT and FT

				//if (note.param < 32){
				//	//if (note.param == 0) note.param = 1;
				//	Tracker.setAmigaSpeed(note.param,time);
				//}else{
				//	Tracker.setBPM(note.param,note);
				//}
				break;

            case 16:
                //Fasttracker only - global volume
				value = Math.min(value,64);
				if (!me.isPlugin) Audio.setMasterVolume(value/64,time);
                break;
			case 17:
				//Fasttracker only - global volume slide

				x = value >> 4;
				y = value & 0x0f;
				var currentVolume = Audio.getLastMasterVolume()*64;

				var amount = 0;
				if (x){
					var targetTime = time + (x * tickTime);
					amount = x*(ticksPerStep-1);
				}else if (y){
					targetTime = time + (y * tickTime);
					amount = -y*(ticksPerStep-1);
				}

				if (amount){
					value = (currentVolume+amount)/64;
					value = Math.max(0,value);
					value = Math.min(1,value);

					Audio.slideMasterVolume(value,targetTime);
				}

				break;
			case 20:
				//Fasttracker only - Key off
				if (me.inFTMode()){
					offInstrument = instrument || me.getInstrument(trackNotes[track].currentInstrument);
					if (note.param && note.param>=ticksPerStep){
						// ignore: delay is too large
					}else{
						doPlayNote = false;
						if (offInstrument){
							if (note.param){
								trackEffects.noteOff = {
									value: note.param
								}
								doPlayNote = true;
							}else{
								volume = offInstrument.noteOff(time,trackNotes[track]);
								defaultVolume = volume;
							}
						}else{
							if (!SETTINGS.gateDebugLogging) console.log("no instrument on track " + track);
							defaultVolume = 0;
						}
					}
				}
				break;
            case 21:
                //Fasttracker only - Set envelope position
                console.warn("Set envelope position not implemented");
                break;
			case 25:
				//Fasttracker only - Panning slide
				console.warn("Panning slide not implemented - track " + track);
				break;
			case 27:
				//Fasttracker only - Multi retrig note
				// still not 100% sure how this is supposed to work ...
				// see https://forum.openmpt.org/index.php?topic=4999.15
				// see lupo.xm for an example (RO1 command)
				trackEffects.reTrigger = {
					value: note.param
				};
				break;
			case 29:
				//Fasttracker only - Tremor
				console.warn("Tremor not implemented");
				break;
			case 33:
				//Fasttracker only - Extra fine porta
				console.warn("Extra fine porta not implemented");
				break;
			default:
				console.warn("unhandled effect: " + note.effect);
		}

		if (doPlayNote && instrumentIndex && notePeriod){
            // EDx uses DoRetrg, which leaves the two modulation counters alone.
            // A regular attack tests the old waveform before processing E4x/E7x.
            if (classic && !trackEffects.delayedAttack){
                if (!(cache.tremoloWave & 4)) cache.tremoloPhase=0;
                if (!(cache.vibratoWave & 4)) cache.vibratoPhase=0;
            }
            me.onPreviewTrigger?.({pos:songPos.position,row:songPos.step,track,time,slot:instrumentIndex,
                length:instrument?.sample?.length||0,offset:trackEffects.offset?.value||0,
                oneWord:!!trackEffects.offset?.oneWord});
			// cut off previous note on the same track;
			cutNote(track,time);
			trackNotes[track] = {};

			if (instrument){
				trackNotes[track] = instrument.play(noteIndex,notePeriod,volume,track,trackEffects,time);
                trackNotes[track].sampleOffset=trackEffects.offset?.value||0;
                ptLoops?.trigger(track,trackNotes[track],instrument.sample,trackEffects.offset?.value);
			}

			//trackNotes[track] = Audio.playSample(instrumentIndex,notePeriod,volume,track,trackEffects,time,noteIndex);
			trackNotes[track].extended=!!extendedPeriods[notePeriod];
            if (!classic){
                cache.defaultSlideTarget=trackNotes[track].startPeriod;
                cache.extendedTarget=trackNotes[track].extended;
            }
		}


        if (trackEffects.vibratoWave!==undefined) cache.vibratoWave=trackEffects.vibratoWave;
        if (trackEffects.tremoloWave!==undefined) cache.tremoloWave=trackEffects.tremoloWave;

		if (instrumentIndex) {
			trackNotes[track].currentInstrument =  instrumentIndex;

			// reset temporary instrument settings
			if (trackEffects.fineTune && trackEffects.fineTune.instrument){
				trackEffects.fineTune.instrument.setFineTune(trackEffects.fineTune.original || 0);
			}
		}

		if (instrument && instrument.hasVibrato()){
            trackNotes[track].hasAutoVibrato = true;
		}

		trackNotes[track].effects = trackEffects;
		trackNotes[track].note = note;
	}

	function cutNote(track,time){
        // Calling stop() twice can postpone a scheduled stop in Web Audio.
        if (trackNotes[track]?.swapStopped) return;
		try{
			if (trackNotes[track].source) {
				var gain = trackNotes[track].volume.gain;
                let stopTime=time;
                if (me.inFTMode()){
                    gain.setValueAtTime(trackNotes[track].currentVolume/100,time-0.002);
                    gain.linearRampToValueAtTime(0,time+0.01);
                    stopTime+=0.02;
                }else{
                    // A Paula channel has one voice. SetPeriod and DoRetrg
                    // end the previous transfer before starting the new one.
                    gain.setValueAtTime(0,time);
                }
				if (trackNotes[track].stop){
					trackNotes[track].stop(stopTime);
				}else if (!trackNotes[track].loopVoice?.replaced){
					trackNotes[track].source.stop(stopTime);
				}
			}
		}catch (e){

		}
	}
	me.cutNote = cutNote;

	function applyAutoVibrato(trackNote,currentPeriod){

        var instrument = me.getInstrument(trackNote.instrumentIndex);
        if (instrument){
            var _freq = -instrument.vibrato.rate/40;
            var _amp = instrument.vibrato.depth/8;
            if (me.useLinearFrequency) _amp *= 4;
            trackNote.vibratoTimer = trackNote.vibratoTimer||0;

            if (instrument.vibrato.sweep && trackNote.vibratoTimer<instrument.vibrato.sweep){
                var sweepAmp = 1-((instrument.vibrato.sweep-trackNote.vibratoTimer)/instrument.vibrato.sweep);
                _amp *= sweepAmp;
            }
            var instrumentVibratoFunction = instrument.getAutoVibratoFunction();
            var targetPeriod = instrumentVibratoFunction(currentPeriod,trackNote.vibratoTimer,_freq,_amp);
            trackNote.vibratoTimer++;
            return targetPeriod
        }
        return currentPeriod;
	}

    // PortaUp/Down clamp only in the travel direction. The Amiga keeps
    // the full word in n_period but tests and writes only the low 12 bits.
    function amigaSlide(period,step,up){
        const word=(period+step)&0xffff;
        const low=word&0xfff;
        return (word&0xf000) | (up ? Math.max(113,low) : Math.min(856,low));
    }

	function applyEffects(track,time,adjustment=0,repeated=false){
        const atTick=tick=>tick ? time+tick*tickTime+adjustment : time;

		var trackNote = trackNotes[track];
		var effects = trackNote?.effects;
		if (!effects) return;

        const classic=!me.inFTMode(), channel=trackEffectCache[track];
        // A normal row reads its note on tick zero. An EEx repeat enters
        // CheckEffects immediately, so it has one more slide / LFO tick.
        const firstTick=classic && repeated ? 0 : 1;
        if (classic && firstTick<ticksPerStep){
            // F01 alone never executes these commands and cannot overwrite
            // their parameter memory. A delayed pass at F01 can.
            if (effects.vibrato) channel.vibrato=effects.vibrato;
            if (effects.tremolo) channel.tremolo=effects.tremolo;
            if (effects.slide?.tonePorta) channel.portaSpeed=effects.slide.value;
        }

		var value;
		var autoVibratoHandled = false;

        trackNote.startVibratoTimer = trackNote.vibratoTimer||0;

        if (trackNote.resetPeriodOnStep && trackNote.source){
            // CheckMoreEffects writes the base period for ordinary commands.
            // 9/B/C/D/F defer it to SetBack. Most E commands leave the
            // period register untouched until a later row writes it.
            let resetTick=0;
            if (classic){
                const effect=trackNote.note.effect;
                if ([9,11,12,13,15].includes(effect)) resetTick=firstTick;
                else if (repeated || effects.arpeggio || (effect===14 && !effects.slide?.fine)) resetTick=-1;
            }
            if (resetTick>=0 && resetTick<ticksPerStep){
                me.setPeriodAtTime(trackNote,trackNote.currentPeriod || trackNote.startPeriod,atTick(resetTick));
                trackNote.resetPeriodOnStep=false;
            }
        }

		if (trackNote.restoreTremolo && !effects.tremolo){
            trackNote.volume.gain.setValueAtTime(trackNote.currentVolume/100,time);
            trackNote.restoreTremolo=false;
        }

        // EEx repeats tick effects without reloading the instrument volume.
        if (effects.volume && (!repeated || me.inFTMode())){
			var volume = effects.volume.value;
			if (trackNote.volume){
				//trackNote.startVolume = volume; // apparently the startVolume is not set here but the default volume of the note is used?
				trackNote.volume.gain.setValueAtTime(volume/100,time);
			}
			trackNote.currentVolume = volume;
		}

        const fixedSides=!me.inFTMode() && trackCount===4 && SETTINGS.stereoSeparation===STEREOSEPARATION.FULL;
        if (fixedSides && trackNote.panChanged){
            trackNote.panning.pan.setValueAtTime(0,time);
            trackNote.panChanged=false;
        }
		if (effects.panning && !fixedSides){
			value = effects.panning.value;
			if (value === 255) value = 254;
			if (trackNote.panning){
				trackNote.panning.pan.setValueAtTime((value-127)/127,time);
                trackNote.panChanged=true;
			}
		}

		if (effects.fade){
			value = effects.fade.value;
			var currentVolume;
			var startTick = firstTick;

			if (effects.fade.resetOnStep && me.inFTMode()){
				currentVolume = trackNote.startVolume;
			}else{
				currentVolume = trackNote.currentVolume;
			}

			var steps = ticksPerStep;
			if (effects.fade.fine){
				// fine Volume Up or Down
				startTick = 0;
				steps = 1;
			}

			for (var tick = startTick; tick < steps; tick++){
				if (trackNote.volume){
					const next=Math.max(0,Math.min(100,currentVolume+value));
                    const gain=me.inFTMode()?currentVolume:next;
                    trackNote.volume.gain.setValueAtTime(gain/100,atTick(tick));
                    currentVolume=next;
				}
			}

			trackNote.currentVolume = currentVolume;

		}

		// A targetless 3xx/5xx remembers its speed but never acts as 2xx.
        const tonePorta=effects.slide?.tonePorta;
        if (effects.slide && (!tonePorta || effects.slide.target)){

			if (trackNote.source){
				var currentPeriod = trackNote.currentPeriod || trackNote.startPeriod;
				var targetPeriod = currentPeriod;


				var steps = ticksPerStep;
				if (effects.slide.fine){
					// fine Slide Up or Down
					steps = 2;
				}

				var slideValue = effects.slide.value;
				if (me.inFTMode() && me.useLinearFrequency) slideValue = effects.slide.value*4;
				value = Math.abs(slideValue);

				if (me.inFTMode() && effects.slide.resetVolume && (trackNote.volumeFadeOut || trackNote.volumeEnvelope)){
					// crap ... this should reset the volume envelope to the beginning ... annoying ...
					var instrument = me.getInstrument(trackNote.instrumentIndex);
					if (instrument) instrument.resetVolume(time,trackNote);

				}

                trackNote.vibratoTimer = trackNote.startVibratoTimer;

				// TODO: Why don't we use a RampToValueAtTime here ?
				for (var tick = effects.slide.fine ? 1 : firstTick; tick < steps; tick++){
                    const slide=effects.slide;
                    if (tonePorta){
                        // 3xx/5xx stop at the tuned note, even outside 113…856.
                        const next=((targetPeriod+slide.direction*value)<<16)>>16;
                        targetPeriod=(slide.direction>0 ? Math.min(next,slide.target) :
                            Math.max(next,slide.target))&0xffff;
                        if (slide.extended) trackNote.extended=true;
                        else if (targetPeriod===slide.target || (targetPeriod>=113 && targetPeriod<=856))
                            trackNote.extended=false;
                    }else if (classic){
                        targetPeriod=trackNote.extended ? Audio.limitAmigaPeriod(targetPeriod+slideValue,true) :
                            amigaSlide(targetPeriod,slideValue,slide.up);
                    }else if (slide.target){
                        channel.defaultSlideTarget=slide.target;
                        channel.extendedTarget=slide.extended;
                        targetPeriod=targetPeriod<slide.target ? Math.min(targetPeriod+value,slide.target) :
                            Math.max(targetPeriod-value,slide.target);
                    }else{
                        targetPeriod+=slideValue;
                        if (channel.defaultSlideTarget) channel.defaultSlideTarget+=slideValue;
                    }

                    // A down slide can bring an underflowed word back to zero.
                    // Keep Paula's effective period so a blank row doesn't
                    // mistake zero for a missing pitch and restart at the root.
                    if (classic && targetPeriod===0) targetPeriod=65536;
                    let newPeriod=targetPeriod;
                    if (classic && !tonePorta && !trackNote.extended){
                        newPeriod=(targetPeriod&0xfff) || 65536;
                        if (newPeriod!==targetPeriod) trackNote.resetPeriodOnStep=true;
                    }
					if (effects.slide.canUseGlissando && trackEffectCache[track].glissando){
						if (tonePorta){
                            const tune=trackEffectCache[track].tuning ??
                                me.getInstrument(trackNote.currentInstrument)?.getFineTune() ?? 0;
                            newPeriod=Audio.getSemiToneFrom(targetPeriod,0,tune,trackNote.extended);
                            trackNote.resetPeriodOnStep=true;
                        } else {
                            newPeriod=Audio.getNearestSemiTone(targetPeriod,trackNote.instrumentIndex,trackNote.extended);
                        }
					}

					if (targetPeriod !== trackNote.currentPeriod || (classic && newPeriod!==targetPeriod)){
						trackNote.currentPeriod = targetPeriod;

                        if (trackNote.hasAutoVibrato && me.inFTMode()){
                            targetPeriod = applyAutoVibrato(trackNote,newPeriod);
                            autoVibratoHandled = true;
                        }
						me.setPeriodAtTime(trackNote,newPeriod,atTick(effects.slide.fine && !me.inFTMode() ? 0 : tick));

					}
                    if (tonePorta && targetPeriod===slide.target){
                        slide.target=0;
                        break;
                    }
                }
            }
        }

        if (effects.arpeggio){
			if (trackNote.source){

				var currentPeriod = trackNote.currentPeriod || trackNote.startPeriod;
				const arp=effects.arpeggio;
                const cycle=me.inFTMode()
                    ? [currentPeriod,currentPeriod-arp.interval1,currentPeriod-arp.interval2]
                    : [currentPeriod,Audio.getSemiToneFrom(currentPeriod,arp.x,arp.tune,trackNote.extended),
                        Audio.getSemiToneFrom(currentPeriod,arp.y,arp.tune,trackNote.extended)];

                trackNote.resetPeriodOnStep = true;
                trackNote.vibratoTimer = trackNote.startVibratoTimer;

                for (var tick = 0; tick < ticksPerStep; tick++){
                    var targetPeriod=cycle[tick%3];

                    if (trackNote.hasAutoVibrato && me.inFTMode()){
                        targetPeriod = applyAutoVibrato(trackNote,targetPeriod);
                        autoVibratoHandled = true;
                    }

                    me.setPeriodAtTime(trackNote,targetPeriod,atTick(tick));

				}
			}
		}

		if (classic && effects.vibrato){
            // The channel clock continues even before the first audible note.
            if (trackNote.source) trackNote.resetPeriodOnStep=true;
            const base = trackNote.currentPeriod || trackNote.startPeriod || 0;
            const {freq,amplitude} = effects.vibrato;
            for (let tick=firstTick; tick<ticksPerStep; tick++){
                const period=modVibrato(channel,base,freq,amplitude);
                if (trackNote.source) me.setPeriodAtTime(trackNote,period,atTick(tick));
            }
        } else if (effects.vibrato || (trackNote.hasAutoVibrato && !autoVibratoHandled)){
            effects.vibrato = effects.vibrato || {freq:0,amplitude:0};
			var freq = effects.vibrato.freq;
			var amp = effects.vibrato.amplitude;
			if (me.inFTMode() && me.useLinearFrequency) amp *= 4;

			trackNote.vibratoTimer = trackNote.vibratoTimer||0;

			if (trackNote.source) {
				trackNote.resetPeriodOnStep = true;
				currentPeriod = trackNote.currentPeriod || trackNote.startPeriod;

                trackNote.vibratoTimer = trackNote.startVibratoTimer;
				for (var tick = 0; tick < ticksPerStep; tick++) {
					targetPeriod = vibratoFunction(currentPeriod,trackNote.vibratoTimer,freq,amp);

					// should we add or average the 2 effects?
					if (trackNote.hasAutoVibrato && me.inFTMode()){
                        targetPeriod = applyAutoVibrato(trackNote,targetPeriod);
                        autoVibratoHandled = true;
					}else{
                        trackNote.vibratoTimer++;
					}

					// TODO: if we ever allow multiple effect on the same tick then we should rework this as you can't have concurrent "setPeriodAtTime" commands
					me.setPeriodAtTime(trackNote,targetPeriod,atTick(tick));

				}
			}
		}

		if (effects.tremolo && classic){
            const {freq,amplitude}=effects.tremolo;
            const base=trackNote.currentVolume || 0;
            if (!repeated) trackNote.volume?.gain.setValueAtTime(base/100,time);
            for (let tick=firstTick;tick<ticksPerStep;tick++){
                const gain=modTremolo(channel,base,freq,amplitude);
                trackNote.volume?.gain.setValueAtTime(gain,atTick(tick));
            }
            if (trackNote.volume) trackNote.restoreTremolo=true;
        } else if (effects.tremolo){
			var freq = effects.tremolo.freq;
			var amp = effects.tremolo.amplitude;

			trackNote.tremoloTimer = trackNote.tremoloTimer||0;

			if (trackNote.volume) {
				var _volume = trackNote.startVolume;

				for (var tick = 0; tick < ticksPerStep; tick++) {

					_volume = tremoloFunction(_volume,trackNote.tremoloTimer,freq,amp);

					if (_volume<0) _volume=0;
					if (_volume>100) _volume=100;

					trackNote.volume.gain.setValueAtTime(_volume/100,atTick(tick));
					trackNote.currentVolume = _volume;
					trackNote.tremoloTimer++;
				}
			}

		}

		if (effects.cutNote){
			if (trackNote.volume) {
				let t = atTick(effects.cutNote.value);
				if (me.inFTMode()){
                    trackNote.volume.gain.setValueAtTime(trackNote.currentVolume/100,t);
                    trackNote.volume.gain.linearRampToValueAtTime(0,t+0.005);
                } else trackNote.volume.gain.setValueAtTime(0,t);
			}
			trackNote.currentVolume = 0;
		}

		if (effects.noteOff){
			var instrument = me.getInstrument(trackNote.instrumentIndex);
			if (instrument){
				trackNote.currentVolume = instrument.noteOff(time + (effects.noteOff.value*tickTime),trackNote);
			}
		}

        // Flush the last constant-pitch span, also on EEx repeats.
        if (trackNote.pendingSwap) advanceSample(trackNote,atTick(ticksPerStep));

		if (effects.reTrigger){
            var instrumentIndex = classic ? trackNote.currentInstrument : trackNote.instrumentIndex;
            var notePeriod = classic ? trackNote.currentPeriod || trackNote.startPeriod : trackNote.startPeriod;
            if (!instrumentIndex || !notePeriod) return;
            volume = classic ? trackNote.currentVolume : trackNote.startVolume;
            if (classic){
                effects.preservePeriod=true;
                const offset=trackEffectCache[track].offset;
                if (SETTINGS.emulateProtracker1OffsetBug && offset?.instrument===instrumentIndex)
                    effects.offset=currentOffset(offset);
            }
            var noteIndex = trackNote.noteIndex;
			var instrument = me.getInstrument(instrumentIndex);

			var triggerStep = effects.reTrigger.value || 1;
			var triggerCount = classic && !trackNote.note?.period ? 0 : triggerStep;
			while (triggerCount<ticksPerStep){
				var triggerTime = atTick(triggerCount);
				cutNote(track,triggerTime);
				trackNotes[track] = instrument ? instrument.play(noteIndex,notePeriod,volume,track,effects,triggerTime) : Audio.playSample(instrumentIndex,notePeriod,volume,track,effects,triggerTime,noteIndex);
                Object.assign(trackNotes[track],{currentInstrument:instrumentIndex,note:trackNote.note,
                    extended:trackNote.extended,sampleOffset:effects.offset?.value||0});
                ptLoops?.trigger(track,trackNotes[track],instrument?.sample,effects.offset?.value);
				triggerCount += triggerStep;
			}
		}

	}




	me.setBPM = function(newBPM,sender){
        if(SETTINGS.vblank && !me.inFTMode()) newBPM=125;
		var fromMaster = (sender && sender.isMaster); 
		if (me.isMaster || fromMaster){
			if (!SETTINGS.gateDebugLogging) console.log("set BPM: " + bpm + " to " + newBPM);
			if (clock) clock.timeStretch(Audio.context.currentTime, [mainTimer], bpm / newBPM);
			if (!fromMaster) EventBus.trigger(EVENT.songBPMChangeIgnored,bpm);
			if (sender?.effect!==15) initialTempo.bpm=newBPM;
			bpm = newBPM;
			tickTime = 2.5/bpm;
			EventBus.trigger(EVENT.songBPMChange,bpm);
		}else{
			EventBus.trigger(EVENT.songBPMChangeIgnored,newBPM);
		}
	};
	
	me.getBPM = function(){
		return bpm;
	};

	me.setAmigaSpeed = function(speed,sender){
		// 1 tick is 0.02 seconds on a PAL Amiga
		// 4 steps is 1 beat
		// the speeds sets the amount of ticks in 1 step
		// default is 6 -> 60/(6*0.02*4) = 125 bpm

		var fromMaster = (sender && sender.isMaster);
		if (me.isMaster || fromMaster){
			//note: this changes the speed of the song, but not the speed of the main loop
			if (sender?.effect!==15 && speed) initialTempo.speed=speed;
			ticksPerStep = speed;
			EventBus.trigger(EVENT.songSpeedChange,speed);
		}else{
			EventBus.trigger(EVENT.songSpeedChangeIgnored,speed);
		}

		
	};

	me.getAmigaSpeed = function(){
		return ticksPerStep;
	};

	me.getSwing = function(){
		return swing;
	};

	me.setSwing = function(newSwing){
		swing = newSwing;
	};

	me.getPatternLength = function(){
		return patternLength;
	};

	me.setPatternLength = function(value){
		patternLength = value;

		var currentLength = song.patterns[currentPattern].length;
		if (currentLength === patternLength) return;

		if (currentLength < patternLength){
			for (var step = currentLength; step<patternLength; step++){
				var row = [];
				var channel;
				for (channel = 0; channel < trackCount; channel++){
					row.push(Note());
				}
				song.patterns[currentPattern].push(row);
			}
		}else{
			song.patterns[currentPattern] = song.patterns[currentPattern].splice(0,patternLength);
			if (currentPatternPos>=patternLength){
				me.setCurrentPatternPos(patternLength-1);
			}
		}


		EventBus.trigger(EVENT.patternChange,currentPattern);
	};

	me.getTrackCount = function(){
		return trackCount;
	};

	me.setTrackCount = function(count){
		trackCount = count;

		if (song){
			song.channels = trackCount;
			song.patterns.forEach(function(pattern){
				if (!pattern) return;
				pattern.forEach(function(row){
					if (!row) return;
					for (var channel = 0; channel < trackCount; channel++){
						if (!row[channel]) row[channel] = Note();
					}
				});
			});
		}

		for (var i=trackNotes.length;i<trackCount;i++) trackNotes.push({});
		for (i=trackEffectCache.length;i<trackCount;i++) trackEffectCache.push({});

		EventBus.trigger(EVENT.trackCountChange,trackCount);
	};

	me.toggleRecord = function(){
		me.stop();
		isRecording = !isRecording;
		EventBus.trigger(EVENT.recordingChange,isRecording);
	};

	me.isPlaying = function(){
		return isPlaying;
	};
	me.isRecording = function(){
		return isRecording;
	};

	me.setStateAtTime = function(time,state){
		trackerStates.push({time:time,state:state});
	};

	me.getStateAtTime = function(time){
		var result = undefined;
		for(var i = 0, len = trackerStates.length; i<len;i++){
			var state = trackerStates[0];
			if (state.time<time){
				result = trackerStates.shift().state;
			}else{
				return result;
			}
		}
		return result;
	};

	me.getTimeStates = function(){
		return trackerStates;
	};

	me.setPeriodAtTime = function(trackNote,period,time){
        // TODO: shouldn't we always set the full samplerate from the period?

		period = Math.max(period,1);

		if (trackNote.synth && trackNote.setPeriodAtTime){
			trackNote.setPeriodAtTime(period,time);
			return;
		}

        if (me.inFTMode() && me.useLinearFrequency){
            var sampleRate = (8363 * Math.pow(2,((4608 - period) / 768)));
            var rate = sampleRate / Audio.context.sampleRate;
        }else{
            rate = (trackNote.startPeriod / period);
            rate = trackNote.startPlaybackRate * rate;
        }

        // note - seems to be a weird bug in chrome ?
        // try setting it twice with a slight delay
        // TODO: retest on Chrome windows and other browsers
        if (!me.inFTMode() && (trackCount===4 || SETTINGS.useSampleSwapping)){
            advanceSample(trackNote,time);
            trackNote.dma.rate=rate*trackNote.source.context.sampleRate;
        }
        if (ptLoops) trackNote.loopVoice?.rates.push({rate,time});
        trackNote.source.playbackRate.setValueAtTime(rate,time);
        trackNote.source.playbackRate.setValueAtTime(rate,time + 0.005);
	};

	me.load = function(url,skipHistory,next,initial,silent){
		url = url || "demomods/StardustMemories.mod";
		if (!SETTINGS.gateDebugLogging) console.log("loading " + url);

		if (url.indexOf("://")<0 && url.indexOf("/") !== 0) url = Host.getBaseUrl() + url;
		var showFeedback = UI && !silent;

		if (showFeedback){
			UI.setInfo("");
			UI.setLoading();
		}

		var process=function(result){

			// initial file is overridden by a load command of the host;
			if (initial && !Host.useInitialLoad) return;

			if (!result){
				if (showFeedback){
					UI.setStatus("Error loading file");
					EventBus.trigger(EVENT.songPropertyChange);
				}
				if (next) next(FILETYPE.unknown);
				return;
			}

			me.processFile(result,name,url).then(fileType=>{
				if (showFeedback) UI.setStatus("Ready");
				var isMod = (fileType === FILETYPE.module);

				if (isMod){
					var infoUrl = "";
					var source = "";

					if (typeof url === "string"){
						if (url.indexOf("modarchive.org")>0){
							var id = url.split('moduleid=')[1];
							song.filename = id.split("#")[1] || id;
							id = id.split("#")[0];
							id = id.split("&")[0];

							source = "modArchive";
							infoUrl = "https://modarchive.org/index.php?request=view_by_moduleid&query=" + id;
							EventBus.trigger(EVENT.songPropertyChange,song);
						}

						if (url.indexOf("modules.pl")>0){
							id = url.split('modules.pl/')[1];
							song.filename = id.split("#")[1] || id;
							id = id.split("#")[0];
							id = id.split("&")[0];

							source = "modules.pl";
							infoUrl = "https://www.modules.pl/?id=module&mod=" + id;
							EventBus.trigger(EVENT.songPropertyChange,song);
						}

						if (url.indexOf("&path=")>0){
							id = url.split('&path=')[1];
							id = id.split(":")[1] || id;
							id = id.split("#")[0];
							id = id.split("&")[0];
							song.filename = id;
							EventBus.trigger(EVENT.songPropertyChange,song);
						}

						if (!infoUrl){
							// check if there's more info in the playlist
							infoUrl = Playlist.getSongInfoUrl(url);
						}
					}

					if (showFeedback) UI.setInfo(song.title,source,infoUrl);
				}else{
					if (showFeedback){
						EventBus.trigger(EVENT.songPropertyChange);
					}
				}

				if (UI && !skipHistory){
					if (isMod || fileType === FILETYPE.playlist){
						var path = window.location.pathname;
						var filename = path.substring(path.lastIndexOf('/')+1);

						if (window.history.pushState){
							window.history.pushState({},name, filename + "?file=" + encodeURIComponent(Editor.packUrl(url)));
						}
					}
				}

				if (isMod) checkAutoPlay(skipHistory);
				if (next) next(fileType);
			})
		};

		var name = "";
		if (typeof url === "string"){
			name = url.substr(url.lastIndexOf("/")+1);
			loadFile(url,function(result){
				process(result);
			})
		}else{
			name = url.name || "";
			skipHistory = true;
			process(url.buffer || url);
		}

	};

	var checkAutoPlay = function(skipHistory){
		var autoPlay = getUrlParameter("autoplay");
		if (Tracker.autoPlay) autoPlay = "1";
		if (!UI && skipHistory) autoPlay = "1";
		if ((autoPlay == "true")  || (autoPlay == "1")){
			Tracker.playSong();
		}
	};

	me.handleUpload = function(files){
		if (!SETTINGS.gateDebugLogging) console.log("file received");
		if (files.length){
			var file = files[0];

			var reader = new FileReader();
			reader.onload = function(){
				me.processFile(reader.result,file.name, "").then(fileType=>{
					if (UI) UI.setStatus("Ready");
				})
			};
			reader.readAsArrayBuffer(file);
		}
	};

	me.processFile = async function(data, name, url){
		try{
			var file;
			var result = FILETYPE.unknown;
			if (data instanceof ArrayBuffer){
				file = new BinaryStream(data,true);
				result = FileDetector.detect(file,name);
			}else{
				if (data && data.modules){
					result = {name: "PLAYLIST", type: FILETYPE.playlist}
				}
			}

			if (!result) return FILETYPE.unknown;
			if (result.name==="GZIP" || result.name==="ZIP"){
				const inner=await unpackFileData(file.buffer,name||"",result.name);
				const type=FileDetector.detect(new BinaryStream(inner.data,true),inner.name);
				if(type.name==="GZIP" || type.name==="ZIP") return FILETYPE.unknown;
				return me.processFile(inner.data,inner.name,url);
			}

			if (result.isMod && result.loader){
                const loader = result.loader();
                loader.validate?.(file);
				if (me.isPlaying()) me.stop();
				resetDefaultSettings(true);

				song = loader.load(file,name);
                StateManager.clear();
				song.filename = name;
				song.url=url;

				onModuleLoad();

			}

			if (result.isSample){
				// check for player only lib
				if (typeof Editor !== "undefined") {
					if (!await Editor.importSample(file,name)) return FILETYPE.unknown;
				}
			}

			if (result.isInstrument){
				if (typeof Editor !== "undefined") {
					Editor.importInstrument(file,name,result.loader);
				}
			}

			if (result.type === FILETYPE.playlist){
				let playlistData = data;
				if (file) {
					playlistData = file.toString();
					if (name.endsWith(".json")){
						playlistData = JSON.parse(playlistData)
					}else{
						playlistData = Playlist.parse(playlistData,name);
					}
				}
				Playlist.set(playlistData,name);
			}

			return result.type;
		}catch(error){
			inform("Cannot load file",error.message);
			return FILETYPE.unknown;
		}
	};

	me.getSong = function(){
		return song;
	};

	me.getInstruments = function(){
		return instruments;
	};

	me.getInstrument = function(index){
		return instruments[index];
	};

	me.setInstrument = function(index, instrument){
		instrument.instrumentIndex = index;
		instruments[index] = instrument;
	};

	me.getCurrentUrl = function(){
		return song.url;
	}


	function onModuleLoad(){
		if (UI) UI.setInfo(song.title);

		if (song.channels) me.setTrackCount(song.channels);

		prevPatternPos = undefined;
		prevInstrumentIndex = undefined;
		prevPattern = undefined;
		prevSongPosition = undefined;

		me.setCurrentSongPosition(0);
		me.setCurrentPatternPos(0);
		me.setCurrentInstrumentIndex(1);

		me.clearEffectCache();

		EventBus.trigger(EVENT.songLoaded,song);
		EventBus.trigger(EVENT.songPropertyChange,song);
	}

	function resetDefaultSettings(keepHistory=false){
        resetLoopPlayback();
		EventBus.trigger(EVENT.songBPMChangeIgnored,0);
		EventBus.trigger(EVENT.songSpeedChangeIgnored,0);
		me.setAmigaSpeed(6);
		me.setBPM(125);

		vibratoFunction = Audio.waveFormFunction.sine;
		tremoloFunction = Audio.waveFormFunction.sine;

		trackEffectCache = [];
		trackNotes = [];
		for (var i=0;i<trackCount;i++){
			trackNotes.push({});
			trackEffectCache.push({});
		}
		me.useLinearFrequency = false;
		me.setTrackerMode(TRACKERMODE.PROTRACKER,true);
		if (!me.isPlugin) Audio.setMasterVolume(1);
		Audio.setAmigaLowPassFilter(SETTINGS.amigaFilter && !me.inFTMode(),0);
		if (!keepHistory && typeof StateManager !== "undefined") StateManager.clear();
	}

	me.clearEffectCache = function(){
		trackEffectCache = [];

		for (var i=0;i<trackCount;i++){
			trackEffectCache.push({});
		}
	};

	me.clearInstruments = function(count){
		if (!song) return;
		var instrumentContainer = [];
		var max  = count || song.instruments.length-1;
        instruments = [];
		for (let i = 1; i <= max; i++) {
            me.setInstrument(i,Instrument());
			instrumentContainer.push({label: i + " ", data: i});
		}
		song.instruments = instruments;

		EventBus.trigger(EVENT.instrumentListChange,instrumentContainer);
		EventBus.trigger(EVENT.instrumentChange,currentInstrumentIndex);
	};

	me.setTrackerMode = function(mode,force){

		var doChange = function(){
			trackerMode = mode;
			SETTINGS.emulateProtracker1OffsetBug = !me.inFTMode();
			EventBus.trigger(EVENT.trackerModeChanged,mode);
		}

		//do some validation when changing from FT to MOD
		if (mode === TRACKERMODE.PROTRACKER && !force){
			if (Tracker.getInstruments().length>32){
				UI.showDialog("WARNING !!!//This file has more than 31 instruments./If you save this file as .MOD, only the first 31 instruments will be included.//Are you sure you want to continue?",function(){
					doChange();
				},function(){

				});
			}else{
				doChange();
			}
		}else{
			doChange();
		}
	};
	me.getTrackerMode = function(){
		return trackerMode;
	};
	me.inFTMode = function(){
		return trackerMode === TRACKERMODE.FASTTRACKER
	};


	me.restoreSession=function(state){
        song=state.song;
        instruments=song.instruments;
        onModuleLoad();
        me.setBPM(state.bpm);
        me.setAmigaSpeed(state.speed);
        me.setCurrentSongPosition(state.pos);
        me.setCurrentPatternPos(state.row);
        me.setCurrentInstrumentIndex(state.slot);
        EventBus.trigger(EVENT.patternTableChange);
    };

    me.new = function(keepHistory=false){
        resetDefaultSettings(keepHistory===true);
		song = {
			patterns:[],
			instruments:[]
		};
        me.clearInstruments(31);

		song.typeId = "M.K.";
		song.title = "new song";
		song.length = 1;
		song.restartPosition = 0;

		song.patterns.push(getEmptyPattern());

		var patternTable = [];
		for (var i = 0; i < 128; ++i) {
			patternTable[i] = 0;
		}
		song.patternTable = patternTable;

		onModuleLoad();
	};

	me.reset = function(){
		resetDefaultSettings();
	}


	me.clearInstrument = function(){
		instruments[currentInstrumentIndex]=Instrument();
		EventBus.trigger(EVENT.instrumentChange,currentInstrumentIndex);
		EventBus.trigger(EVENT.instrumentNameChange,currentInstrumentIndex);
	};

	me.getFileName = function(){
		if (!song) return "";
		return song.filename || (song.title ? song.title.replace(/ /g, '-').replace(/\W/g, '') + ".mod" : "new.mod");
	};

	function getEmptyPattern(){
		var result = [];
		for (var step = 0; step<patternLength; step++){
			var row = [];
			var channel;
			for (channel = 0; channel < trackCount; channel++){
				row.push(Note());
			}
			result.push(row);
		}
		return result;
	}

	me.useLinearFrequency = true;



	return me;
}());

export default Tracker;
