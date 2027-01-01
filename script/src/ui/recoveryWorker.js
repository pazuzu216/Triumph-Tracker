import {writeModPcm} from "../fileformats/modPcm.js";

self.onmessage=({data:{id,buffer,offset,samples,tail}})=>{
    writeModPcm(buffer,offset,samples,tail);
    self.postMessage({id,buffer},[buffer]);
};
