import {breakRow} from "../fileformats/modLayout.js";

// ProTracker 2.x JumpLoop: the counter stores repeats left, not visits.
// E60 changes the marker without clearing a loop already in progress.
function proTrackerLoop(cells,row,starts,counts,accesses,orderJump){
    let channelToUse;
    for (let channel=0;channel<cells.length;channel++){
        const note=cells[channel];
        if (note?.effect!==14 || (note.param>>4)!==6) continue;
        const repeats=note.param&15;
        if (!repeats){
            starts[channel]=row;
            accesses?.push({channel,read:false});
        } else {
            counts[channel]=counts[channel] ? counts[channel]-1 : repeats;
            if (counts[channel]) channelToUse=channel;
        }
    }
    if (channelToUse===undefined) return;
    // A simultaneous B/D consumes the loop flag but ignores the marker.
    if (!orderJump) accesses?.push({channel:channelToUse,read:true});
    return starts[channelToUse]||0;
}

// A repeated order/row with identical counters can still lead somewhere
// new. Only compare markers read before the next E60 on their channel.
// Otherwise an ordinary B00 would append a duplicate intro to the WAV.
export function sameLoopRoute(visit,starts,accesses){
    for (let channel=0;channel<4;channel++){
        if ((visit.starts[channel]||0)===(starts[channel]||0)) continue;
        for (let i=visit.offset;i<accesses.length;i++){
            if (accesses[i].channel!==channel) continue;
            if (accesses[i].read) return false;
            break;
        }
    }
    return true;
}

// Resolve a whole row for both the live scheduler and the WAV timeline.
// A break to row zero must remain distinct from no break.
export function patternFlow(cells,position,row,starts,counts,fastTracker=false,accesses){
    const proTracker=!fastTracker && cells.length===4;
    let target,skip,delay=0,hasLoop=false,orderJump=false;
    for (let channel=0;channel<cells.length;channel++){
        const note=cells[channel];
        if (!note) continue;
        const value=note.param,low=value&15;
        switch (note.effect){
            case 11:
                orderJump=true;
                target=proTracker ? value&127 : value;
                skip=0;
                break;
            case 13:
                orderJump=true;
                skip=fastTracker ? (value>>4)*10+low : breakRow(value);
                break;
            case 14:
                if ((value>>4)===14) delay=low;
                if ((value>>4)!==6) break;
                if (proTracker){
                    hasLoop=true;
                } else if (!low){
                    starts[channel]=row;
                } else if ((counts[channel]||0)<low){
                    // Keep the existing XM and multichannel loop semantics.
                    counts[channel]=(counts[channel]||0)+1;
                    target=position;
                    skip=starts[channel]||0;
                } else counts[channel]=0;
                break;
        }
    }

    if (hasLoop){
        // PT2.3F.s dskpa / NextPosition: an active E6 consumes the break
        // row first. A simultaneous B/D still changes order, at row zero.
        // EEx replays E6 on tick zero of each repeat, but never B/D.
        let cursor=row;
        for (let pass=0;pass<=delay;pass++){
            const loop=proTrackerLoop(cells,cursor,starts,counts,accesses,pass===0 && orderJump);
            if (pass===0 && orderJump){
                target??=position+1;
                cursor=loop===undefined ? skip : 0;
            } else if (loop!==undefined){
                target??=position;
                cursor=loop;
            } else if (pass===delay && target!==undefined){
                cursor++;
            }
        }
        if (target!==undefined) skip=cursor;
    } else if (!fastTracker && delay && orderJump){
        // Without E6, only the last delayed pass advances the destination.
        skip++;
    }
    if (!fastTracker && skip===64){
        target=(target??position+1)+1;
        skip=0;
    }
    return {patternDelay:delay,patternBreak:skip!==undefined,positionBreak:target!==undefined,
        targetSongPosition:target,targetPatternPosition:skip};
}
