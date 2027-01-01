// Performance settings are local to the song and never part of a MOD.
export const keys={
    active:false,
    multi:false,
    channels:[0,1,2,3],
    split:false,
    zones:[1,2,3,4],
    // Physical Z and Q rows start an octave apart. F1/F2 still set pitch.
    zone(index,octave){
        return Math.min(3,Math.max(0,Math.floor((index-octave*12-1)/6)));
    },
    advanceRoute(here,next,row){
        if(this.routeRow!==row || this.routeNext!==here) this.visited=0;
        this.routeRow=row;
        this.routeNext=next;
        this.visited|=1<<here;
        if(!(this.visited&(1<<next))) return true;
        this.visited=0;
        return false;
    },
    reset(){
        this.visited=0;
        this.multi=this.split=false;
        this.channels=[0,1,2,3];
        this.zones=[1,2,3,4];
    }
};

