// Tracker requesters live outside #classic so they can also cover Advanced.
// Keep module evaluation DOM-free for render frames and file format tests.
let current;
const queue=[];
export const requesterOpen=()=>!!current;

export function ask(title,action,message){
    return request("confirm",title,action,message);
}
export function inform(title,message){
    return request("message",title,"OK",message);
}
export function input(title,action,message,value=""){
    return request("input",title,action,message,value);
}

function request(kind,title,action,message,value){
    const cancelled=kind==="input"?null:false;
    if(typeof document==="undefined"||!document.body||window.frameElement?.hasAttribute("data-wav-renderer")){
        if(kind==="message")console.error(message);
        return Promise.resolve(cancelled);
    }
    const owner=document.activeElement?.closest("dialog:not(#pt-requester)");
    return new Promise(resolve=>{
        queue.push({kind,title,action,message,value,owner,resolve,cancelled});
        if(!current)showNext();
    });
}

function showNext(){
    const item=queue.shift();
    if(!item)return;
    const {kind,title,action,message,value,owner,resolve,cancelled}=item;
    if(owner&&!owner.open){
        resolve(cancelled);
        return showNext();
    }
    const previous=document.activeElement;
    const dialog=current=document.createElement("dialog");
    dialog.id="pt-requester";
    dialog.dataset.kind=kind;
    dialog.setAttribute("aria-labelledby","pt-request-title");
    dialog.setAttribute("aria-describedby","pt-request-text");
    dialog.innerHTML=`<h2 id="pt-request-title"></h2>
        <p id="pt-request-text"></p>
        <form><input type="text" aria-labelledby="pt-request-text" autocomplete="off" spellcheck="false">
        <button type="submit" data-answer="accept"></button>
        <button type="button" data-answer="cancel">Cancel</button></form>`;
    const form=dialog.querySelector("form"),field=form.querySelector("input");
    const [yes,no]=form.querySelectorAll("button");
    dialog.querySelector("h2").textContent=title;
    dialog.querySelector("p").textContent=message;
    yes.textContent=action;
    no.hidden=kind==="message";
    field.hidden=kind!=="input";
    field.value=value??"";
    const focus=kind==="input"?field:kind==="message"?yes:no;
    const stops=[field,yes,no].filter(el=>!el.hidden);
    focus.autofocus=true;
    const root=document.getElementById("classic");
    if(root){
        const style=getComputedStyle(root);
        for(const key of ["--metal","--shine","--dark","--amiga-pointer"]){
            const v=style.getPropertyValue(key);
            if(v)dialog.style.setProperty(key,v);
        }
    }
    function finish(accepted){
        if(current!==dialog)return;
        owner?.removeEventListener("close",cancel);
        dialog.close();
        dialog.remove();
        if(previous?.isConnected)previous.focus({preventScroll:true});
        current=null;
        resolve(accepted?(kind==="input"?field.value:true):cancelled);
        showNext();
    }
    const cancel=()=>finish(false);
    owner?.addEventListener("close",cancel);
    dialog.oncancel=e=>{e.preventDefault();cancel();};
    dialog.onclose=cancel;
    no.onclick=cancel;
    form.onsubmit=e=>{e.preventDefault();finish(true);};
    dialog.onkeydown=e=>{
        if(e.isComposing)return;
        if(e.repeat&&["Enter","Escape"," "].includes(e.key)&&e.target!==field)e.preventDefault();
        if(e.key==="Tab"){
            e.preventDefault();
            const offset=e.shiftKey?-1:1;
            stops[(stops.indexOf(e.target)+offset+stops.length)%stops.length].focus();
            return;
        }
        if(e.target===field||no.hidden)return;
        if(["ArrowRight","ArrowLeft","ArrowUp","ArrowDown"].includes(e.key)){
            e.preventDefault();
            (e.target===yes?no:yes).focus();
        }
    };
    dialog.ondragover=dialog.ondrop=e=>e.preventDefault();
    document.body.append(dialog);
    window.dispatchEvent(new Event("requesteropen"));
    dialog.showModal();
    if(kind==="input")field.select();
}
