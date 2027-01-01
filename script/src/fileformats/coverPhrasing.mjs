// A Cover row lasts six ticks. Include EDx in the distance between
// attacks, especially when a variation starts just after a delayed note.
// The two lines contain the sounding note object on every occupied row.
export function splitSustains(source,line,bpm){
    const repairs=[];
    const delay=j=>line[j]?.index===j?line[j].delay||0:0;
    // A portamento changes pitch without starting the sample again.
    // Replacing its destination with an attack can clip the first note.
    const held=(notes,i)=>notes[i]===notes[i-1]||
        (notes[i]?.slide&&notes[i].index===i&&notes[i-1]&&!notes[i].delay);
    let start=0;
    for(let end=1;end<=line.length;end++){
        // Only splice at a shared boundary. A model note may legitimately
        // span several source attacks, including across a pattern change.
        if(end<line.length&&line[end]&&source[end]&&
            (held(line,end)||held(source,end)))continue;
        if(line[start]&&source[start]){
            let last=start;
            const join=[];
            for(let i=start+1;i<=end;i++){
                if(i<end&&held(line,i))continue;
                const extra=i<end&&held(source,i);
                const inserted=last>start&&held(source,last);
                if(extra||inserted){
                    const ticks=6*(i-last)+delay(i)-delay(last);
                    if(extra&&line[i].pitch===line[last].pitch&&ticks<=12){
                        join.push(i);
                        last=i;
                        continue;
                    }
                    // Ignore deliberate short notes in the transcription.
                    // Protect a one-row remnant or a rapid reattack inside
                    // a sustain. Keep longer model answers intact.
                    if(ticks<=6||ticks*2.5/bpm(last)<.125){
                        // A clipped return to the original pitch needn't
                        // erase the longer answer that came before it.
                        if(inserted&&i===end&&line[last].pitch===source[last].pitch&&last>start+1){
                            join.push(last);
                            break;
                        }
                        join.length=0;
                        repairs.push({start,end});
                        break;
                    }
                }
                last=i;
            }
            if(join.length)repairs.push({start,end,join});
        }
        start=end;
    }
    return repairs;
}

const cut=c=>c.effect===12&&!c.param;
const arp=c=>c.effect===0&&c.param>0;

// In a busy melody, and particularly when the reply is on CH1, the
// same strings playing 0xy on CH4 can sound like another fast lead.
// Use the kit's matching sampled triad or a soft held tone instead.
// Only Cover's own arpeggios qualify. Leave replies and slides alone.
export function clearBacking(rows,samples,chords={}){
    let voice=0,last=-Infinity,previous=-Infinity,quietUntil=0;
    const busy=new Uint8Array(rows.length);
    for(const [i,[note]] of rows.entries()){
        if(cut(note))voice=0;
        if(note.period&&note.instrument){
            voice=note.instrument;
            // Three attacks in two beats. Hold the quieter backing for
            // two beats so it won't flicker between notes.
            if(i-previous<8)quietUntil=i+8;
            previous=last;
            last=i;
        }
        if(voice===6||i<quietUntil)busy[i]=1;
    }
    for(let i=0;i<rows.length;i++){
        const chord=rows[i][3];
        if(!arp(chord)||!chord.period||chord.instrument!==6)continue;
        let end=i+1;
        while(end<rows.length&&!rows[end][3].period&&arp(rows[end][3])&&rows[end][3].param===chord.param)end++;
        if(!busy.subarray(i,end).includes(1))continue;
        const id=(chord.param===0x37||chord.param===0x47)&&chords[chord.param>>4]||6;
        const volume=samples[id-1]?.volume;
        if(!volume)continue;
        Object.assign(chord,{instrument:id,effect:12,param:Math.max(1,Math.round(volume*(id===6 ? .42 : .66)))});
        for(let j=i+1;j<end;j++)rows[j][3].param=0;
    }
}

function heldNotes(cells){
    let note;
    return cells.map((cell,index)=>{
        if(cut(cell))note=null;
        else if(cell.period)note={pitch:cell.period,index,slide:cell.effect===3,
            delay:cell.effect===14&&cell.param>>4===13?cell.param&15:0};
        return note;
    });
}

function readCell(view,p){
    const n=view.getUint32(p);
    return {period:n>>>16&4095,instrument:(n>>>24&240)|(n>>>12&15),effect:n>>>8&15,param:n&255};
}

// Only for old Seed Bank takes. Cover writes consecutive 4-channel
// patterns and keeps a sample-free reference for each layout. Work on a
// copy so toggling back always returns the exact saved MOD.
export function clearSavedCover(buffer,reference,varyLead){
    const data=new DataView(buffer);
    const size=data.getUint8(950)*1024;
    if(!size||reference?.byteLength!==size||buffer.byteLength<1084+size)return buffer;
    for(let p=0;p<size/1024;p++)if(data.getUint8(952+p)!==p)return buffer;
    const ref=new DataView(reference);
    const output=buffer.slice(0),out=new DataView(output);
    const rows=[],tempos=[],original=[];
    let bpm=125;
    for(let i=0;i<size;i+=16){
        const row=[0,4,8,12].map(ch=>readCell(data,1084+i+ch));
        for(const c of row)if(c.effect===15&&c.param>=32)bpm=c.param;
        tempos.push(bpm);
        original.push(readCell(ref,i));
        rows.push(row);
    }
    if(varyLead){
        const source=heldNotes(original),line=heldNotes(rows.map(row=>row[0]));
        for(const {start,end,join} of splitSustains(source,line,i=>tempos[i])){
            if(join){
                for(const i of join){
                    const {effect,param}=rows[i][0];
                    const keep=effect===15||effect===13;
                    rows[i][0]={instrument:0,period:0,effect:keep?effect:0,param:keep?param:0};
                    out.setUint32(1084+i*16,keep?(effect<<8)|param:0);
                }
                continue;
            }
            for(let i=start;i<end;i++){
                rows[i][0]=original[i];
                out.setUint32(1084+i*16,ref.getUint32(i*16));
            }
        }
    }
    const chords={};
    const samples=Array.from({length:31},(_,i)=>{
        const p=20+i*30;
        const name=String.fromCharCode(...new Uint8Array(buffer,p,22)).split("\0")[0].trim();
        if(name==="TT Minor")chords[3]=i+1;
        if(name==="TT Major")chords[4]=i+1;
        return {volume:data.getUint8(p+25)};
    });
    clearBacking(rows,samples,chords);
    for(const [i,row] of rows.entries()){
        const {instrument,period,effect,param}=row[3];
        const p=1084+i*16+12;
        out.setUint32(p,((instrument&240)<<24)|(period<<16)|((instrument&15)<<12)|(effect<<8)|param);
    }
    return output;
}
