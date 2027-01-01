// A nonzero repeat starts a new transfer at the loop end. With a zero
// start ProTracker reads the entire sample once before the repeat.
export function ptAttackLength(length,loop){
    return loop?.enabled && loop.start>0 && loop.length>2 ?
        Math.min(length,loop.start+loop.length) : length;
}

// ProTracker keeps the last 9xx parameter separately from the current
// DMA start and length. Selecting a sample reloads only the latter two.
export function ptOffset(memory,note,sample){
    if (note.instrument){
        memory.instrument=note.instrument;
        memory.value=0;
        memory.oneWord=false;
    }
    if (note.effect!==9) return note.period ? currentOffset(memory) : undefined;
    if (note.param) memory.step=note.param*256;
    const step=memory.step || 0;
    const end=ptAttackLength(sample?.data.length || 0,sample?.loop);

    function advance(){
        if (!step || memory.oneWord) return;
        const next=(memory.value || 0)+step;
        // SampleOffset leaves the pointer alone on overflow, setting
        // n_length to one word. Paula reloads the repeat after that word.
        if (next>=end) memory.oneWord=true;
        else memory.value=next;
    }
    advance();
    if (note.period){
        // SetPeriod starts this note, then CheckMoreEffects executes 9xx
        // a second time for later notes and retriggers.
        const attack=currentOffset(memory);
        advance();
        return attack;
    }
}

export function currentOffset(memory){
    if (memory?.value || memory?.oneWord)
        return {value:memory.value || 0,oneWord:!!memory.oneWord};
}
