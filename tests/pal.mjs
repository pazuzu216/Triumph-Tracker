export function palModule(){
    // Construct the input independently of Triumph's encoder. At 150 BPM and
    // six ticks per row the pattern break at row 15 takes effect at 1.6033 s including the first tick at 125 BPM.
    const file=Buffer.alloc(1084+2048+128);
    file.write("PAL check");
    file.write("Sine",20);
    file.writeUInt16BE(32,42);
    file[45]=48;
    file.writeUInt16BE(32,48);
    for(let i=1;i<31;i++) file[49+i*30]=1;
    file.write("Fine bass",50);
    file.writeUInt16BE(32,72);
    file[74]=13; // -3
    file[75]=32;
    file.writeUInt16BE(32,78);
    file[950]=2;
    file[951]=127;
    file[953]=1;
    file.write("M.K.",1080);
    const note=(row,period,sample,fx,param)=>{
        const pos=1084+16*row;
        file.writeUInt16BE(period,pos);
        file[pos+2]=(sample<<4)|fx;
        file[pos+3]=param;
    };
    note(0,428,1,15,150);
    note(4,0,0,4,0x48);
    for(let row=5;row<8;row++) note(row,0,0,4,0);
    note(8,320,0,3,8);
    for(let row=9;row<12;row++) note(row,0,0,3,0);
    note(15,0,0,13,0);
    note(64,214,1,0,0);
    note(68,428,1,0,0x37);
    note(72,428,2,0,0);
    for(let i=0;i<128;i++) file.writeInt8(Math.round(96*Math.sin(i*Math.PI/32)),1084+2048+i);
    return file;
}
