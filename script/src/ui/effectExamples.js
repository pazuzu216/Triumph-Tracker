// Each four-character cell is a note key followed by the three MOD effect digits.
// A lower-case note changes the period without selecting the instrument again.
export const notes={
    C:["C-2",428],D:["D-2",381],E:["E-2",339],G:["G-2",285],A:["A-2",254],H:["C-3",214]
};
export const effects=[
    ["0xy","Arpeggio","Cycle between the base note and two offsets in semitones. 037 gives a minor chord, 047 a major chord. 000 turns it off.",
        "C037 -037 -037 -037 C047 -047 -047 -047"],
    ["1xx","Slide up","Raise pitch by reducing the period by xx each tick after the first. Larger values climb faster.",
        "C000 -104 -104 -104 -104 -104 -104 -000"],
    ["2xx","Slide down","Lower pitch by adding xx to the period on each tick after the first. Listen to the held high C descend.",
        "H000 -206 -206 -206 -206 -206 -206 -000"],
    ["3xx","Tone portamento","Put the target note beside 3xx. Glide toward it without restarting the sample. 300 keeps the last speed.",
        "C000 -000 g306 -300 -300 -300 -300 -000"],
    ["4xy","Vibrato","Wobble the pitch. x sets the rate and y the depth. 400 continues the previous settings.",
        "C000 -447 -400 -400 -400 -400 -400 -000"],
    ["5xy","Portamento + volume","Continue a 3xx glide while sliding the volume as in Axy. Here 502 fades down while the pitch rises.",
        "C000 g304 -502 -502 -502 -502 -502 -000"],
    ["6xy","Vibrato + volume","Keep the last 4xy vibrato and add a volume slide. 602 lowers the level by two units per active tick.",
        "C000 -447 -602 -602 -602 -602 -602 -000"],
    ["7xy","Tremolo","Pulse the volume. x sets the rate and y the depth. 700 recalls both settings.",
        "C000 -74F -700 -700 -700 -700 -700 -000"],
    ["8xx","Panning","Player extension. 800 pans left, 880 near centre and 8FF right. Try headphones. Original Amiga channels have fixed sides.",
        "C800 -000 -8FF -000 -800 -000 -8FF -000"],
    ["9xx","Sample offset","Start xx times 256 bytes into the sample. 904 skips 1024 bytes, past the low attack in this example.",
        "C000 -000 C904 -000 C000 -000 C904 -000"],
    ["Axy","Volume slide","Use Ax0 to raise volume or A0y to lower it. Use only one direction per row. Listen for the fade out and back in.",
        "C000 -A03 -A03 -A03 -A30 -A30 -A30 -000"],
    ["Bxx","Position jump","Jump to position xx in the song order, starting at row 00. B01 skips the rest of position 00 and lands on a high C.",
        "C000 D000 E000 -B01 G000 E000 D000 C000"],
    ["Cxx","Set volume","Set the channel volume immediately. C00 is silent, C20 is half level and C40 is full.",
        "CC40 -C10 -C20 -C40 -C10 -C20 -C40 -C00"],
    ["Dxx","Pattern break","Move to the next position at decimal row xx. D04 skips to row 04 of the next pattern. D12 means row 12.",
        "C000 D000 E000 -D04 G000 E000 D000 C000"],
    ["E0x","Filter","E00 switches on the Amiga low-pass filter and E01 switches it off. Listen for the loss of high harmonics.",
        "CE01 -000 -E00 -000 -E01 -000 -E00 -000"],
    ["E1x","Fine slide up","Reduce the period by x once at the start of a row. Compare these small steps with 1xx.",
        "C000 -E1A -E1A -E1A -E1A -E1A -E1A -000"],
    ["E2x","Fine slide down","Increase the period by x once per row. E2A adds ten period units.",
        "H000 -E2A -E2A -E2A -E2A -E2A -E2A -000"],
    ["E3x","Glissando","E31 makes tone portamento step through semitones. E30 restores a smooth glide. Compare the two versions.",
        "CE31 g304 -300 -300 -300 -300 -300 -300"],
    ["E4x","Vibrato waveform","Choose a shape before 4xy. Try E40 for sine, E41 for ramp and E42 for square. Add 4 to keep phase on new notes.",
        "CE42 -447 -400 -400 -400 -400 -400 -400"],
    ["E5x","Set finetune","Change the tuning of the selected instrument. 0–7 tune up from zero, 8–F represent −8 to −1. E57 is nearly a semitone up.",
        "C000 -000 CE57 -000 CE50 -000 CE57 -000"],
    ["E6x","Pattern loop","Mark the start with E60. E62 returns there twice before moving on. Listen for three passes through C, E and G.",
        "CE60 E000 GE62 H000 G000 E000 D000 C000"],
    ["E7x","Tremolo waveform","Choose the volume modulation shape before 7xy. E70 selects sine, E71 ramp and E72 square.",
        "CE72 -74F -700 -700 -700 -700 -700 -700"],
    ["E8x","Loop smoothing","Karplus–Strong smoothing averages neighbouring bytes each tick. All E8x values work alike. Enable PT 2.3D loops in Edit Op. for songs.",
        "CE81 -E81 -E81 -E81 -E81 -E81 -E81 -E81"],
    ["E9x","Retrigger","Restart the sample every x ticks. At speed 6, E93 repeats the attack halfway through the row.",
        "CE93 CE93 CE93 CE93 GE93 GE93 GE93 GE93"],
    ["EAx","Fine volume up","Add x volume units once at the start of the row. Here C08 sets a quiet starting level.",
        "CC08 -EA8 -EA8 -EA8 -EA8 -EA8 -EA8 -EA8"],
    ["EBx","Fine volume down","Subtract x volume units once per row. EB8 takes eight units off each time.",
        "CC40 -EB8 -EB8 -EB8 -EB8 -EB8 -EB8 -EB8"],
    ["ECx","Note cut","Silence the channel at tick x. EC2 cuts each note after two ticks. Choose x below the current speed.",
        "CEC2 EEC2 GEC2 HEC2 GEC2 EEC2 DEC2 CEC2"],
    ["EDx","Note delay","Start a note x ticks late. At speed 6, ED3 shifts every second note here by half a row.",
        "C000 EED3 G000 HED3 G000 EED3 D000 CED3"],
    ["EEx","Pattern delay","Hold the whole row for x extra row durations. EE2 triples its length without restarting the note.",
        "C000 E000 GEE2 H000 G000 EEE2 D000 C000"],
    ["EFx","Invert loop","Flip loop bytes at speed x. EFF is fastest. EF0 stops further changes. Enable PT 2.3D loops in Edit Op. for songs.",
        "CEFF -000 -000 -000 -000 -000 -000 -000"],
    ["F01–1F","Speed","Set ticks per row from 1 to 31. F03 halves the row duration compared with F06 at the same BPM.",
        "C000 E000 G000 H000 GF03 E000 D000 C000"],
    ["F20–FF","Tempo","Set beats per minute in hexadecimal. F7D is 125 BPM. FC8 doubles the example tempo from 100 to 200 BPM.",
        "C000 E000 G000 H000 GFC8 E000 D000 C000"],
    ["F00","Stop","Stop playback at this row. Use the plain version to hear the four notes that would follow.",
        "C000 E000 G000 H000 -F00 E000 D000 C000"]
].map(([code,name,description,pattern])=>({
    code,name,description,cells:pattern.split(" ")
}));

export const effectFor=hex=>effects.find(effect=>{
    if (hex[0]==="F") return effect.code===(hex==="F00"?"F00":parseInt(hex.slice(1),16)<32?"F01–1F":"F20–FF");
    return effect.code.startsWith(hex.slice(0,hex[0]==="E"?2:1));
});

// The lookup describes the user's value. The score below stays a known,
// playable example even for commands that depend on another pattern.
export function explainValue(code){
    const [cmd,x,y]=Array.from(code,c=>parseInt(c,16));
    const value=x*16+y;
    const slide=x && y?"Use one direction":x?"Up "+x:y?"Down "+y:"No slide";
    const wave=["Sine","Ramp","Square","Player dependent"][y%4];
    if (cmd===14) return [
        y?"Filter off":"Filter on","Period −"+y,"Period +"+y,y?"Stepped":"Smooth",
        wave,"Finetune "+(y>7?y-16:y),y?"Repeat "+y+" times":"Mark loop start",
        wave,"Smooth loop",y?"Every "+y+" ticks":"Off","Volume +"+y,"Volume −"+y,
        "Cut at tick "+y,"Delay "+y+" ticks","Hold "+(y+1)+" rows",y?"Invert speed "+y:"Stop inversion"
    ][x];
    switch (cmd){
        case 0:return value?"Semitones +"+x+", +"+y:"No effect";
        case 1:case 2:return "Slide speed "+value;
        case 3:return value?"Slide speed "+value:"Reuse speed";
        case 4:case 7:return "Rate "+(x||"held")+" / Depth "+(y||"held");
        case 5:case 6:case 10:return slide;
        case 8:return "Pan "+value+" / 255";
        case 9:return value?"Skip "+value*256+" bytes":"Reuse offset";
        case 11:return "Position "+value;
        case 12:return value<=64?"Volume "+value+" / 64":"Use C00–C40";
        case 13:return x<7 && y<10 && x*10+y<64?"Next pattern, row "+code.slice(1):"Use D00–D63";
        case 15:return !value?"Stop":value<32?value+" ticks per row":value+" BPM";
    }
}
