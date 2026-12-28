'use strict';
// In ordinary browsers the upstream page behaves exactly as before.
if(window.__boxHosted){
  const start=initial=>{
  let session=initial.session,sequence=initial.sequence,ready=false,applying=false;
  let state=initial.state, memorial=state.memorial||[], baseline, localBaseline;
  const source=crypto.randomUUID();
  const localKeys=['quality','screenMode','screenModeSet','displayMode','cardCollapsed'];
  if(localStorage.getItem('box-pond-session')!==session)localStorage.removeItem('bichi-pond-sky-v1');
  localStorage.setItem('box-pond-session',session);
  for(const key of ['bichi-pond-v1','xitan-pond-v1','bitan-pond-v1','bichi-pond-memorial'])localStorage.removeItem(key);
  window.__boxAudioAllowed=false;
  if(typeof window.__pondDesiredPaused!=='boolean')window.__pondDesiredPaused=new URLSearchParams(location.search).get('mode')!=='panel';
  function post(message){window.chrome.webview.postMessage(JSON.stringify({...message,session,sequence,source}));}
  let inFlight=false,queued=null;
  function sendSave(save){inFlight=true;post(save);}
  function split(raw){
    const pond=JSON.parse(raw),local={};
    for(const k of localKeys){local[k]=pond.settings[k];delete pond.settings[k];}
    const {rev,...contents}=pond;
    return {pond,local,signature:JSON.stringify([contents,memorial]),localSignature:JSON.stringify(local)};
  }
  function initialize(raw){
    const snapshot=split(raw);
    baseline=snapshot.signature;localBaseline=snapshot.localSignature;
  }
  window.boxPond={
    initialPond:{...state.pond,settings:{...state.pond.settings,...initial.local}},
    initialize,
    memorial:()=>memorial.slice(),
    setMemorial:list=>{memorial=list;},
    save(raw){
      if(!ready||applying)return;
      const {pond,local,signature,localSignature}=split(raw);
      if(signature===baseline&&localSignature===localBaseline)return;
      if(signature!==baseline)state={schema:1,pond,memorial};
      baseline=signature;localBaseline=localSignature;
      const save={type:'save',state,local};
      if(inFlight)queued=save;else sendSave(save);
    }
  };
  const pendingMessages=new Map();
  window.__boxReceive=(message)=>{
    if(!ready){pendingMessages.set(message.type,message);return;}
    if(message.type==='state'||message.type==='rejected-save'){
      const rejected=message.type==='rejected-save';
      if(rejected&&message.recipient!==source)return;
      if(message.sequence<sequence)return;
      const switched=session!==message.session, advanced=sequence!==message.sequence;
      session=message.session;sequence=message.sequence;
      if(!switched&&!advanced&&!rejected)return;
      if(switched){localStorage.removeItem('bichi-pond-sky-v1');localStorage.setItem('box-pond-session',session);}
      applying=true;
      try{
        if(rejected||message.source!==source||switched){
          state=message.state;memorial=state.memorial||[];
          const raw=window.__boxReplacePond({...state.pond,settings:{...state.pond.settings,...message.local}},rejected||switched||!message.source,switched);
          if(raw)initialize(raw);
          if(rejected)window.__boxSaveRejected?.();
        }
      }finally{applying=false;inFlight=false;}
      const pending=queued;queued=null;
      if(!rejected&&message.source===source&&pending)sendSave(pending);
    }
    if(message.type==='visibility'){window.__boxAudioAllowed=!!message.audio;window.pondControl.pause(!!message.paused);}
    if(message.type==='panel'&&['fish','turtles','weather','settings'].includes(message.panel))openPanel(message.panel);
  };
  addEventListener('pond-ready',()=>{ready=true;for(const message of pendingMessages.values())window.__boxReceive(message);pendingMessages.clear();post({type:'ready'});});
  const app=document.createElement('script');
  app.src='app.js';
  document.head.append(app);
  };
  window.__boxReceive=message=>{if(message.type==='state')start(message);};
  window.chrome.webview.postMessage('{"type":"load"}');
}
