import {useCallback,useEffect,useRef,useState} from 'react';
import {apiPath} from '../apiPath';
import {VoiceConversation,type ConversationState} from '../voice/conversation';
import {contextText,inputSettings,type Turn,type VoiceProfile,voiceProfiles} from '../voice/policy';

export type RealtimeVoiceState='idle'|'permission'|'connecting'|'reconnecting'|ConversationState|'error';
type Context={research:string;messages:Turn[]};

export function useRealtimeVoice(token:string,lot:string,onTurn:(turn:Turn)=>void,onEvidence:(name:string,output:string)=>void,context:Context={research:'',messages:[]}){
 const [state,setState]=useState<RealtimeVoiceState>('idle'),[error,setError]=useState('');
 const [muted,setMuted]=useState(false),[needsPlay,setNeedsPlay]=useState(false);
 const [profile,setProfileState]=useState<VoiceProfile>('normal'),[latency,setLatency]=useState<number|null>(null);
 const settings=useRef({token,lot,context,onTurn,onEvidence,profile});settings.current={token,lot,context,onTurn,onEvidence,profile};
 const history=useRef<Turn[]>([]),engine=useRef<VoiceConversation|null>(null);
 const pc=useRef<RTCPeerConnection|null>(null),channel=useRef<RTCDataChannel|null>(null),media=useRef<MediaStream|null>(null),audio=useRef<HTMLAudioElement|null>(null);
 const epoch=useRef(0),wanted=useRef(false),mutedRef=useRef(false),audible=useRef(false),retries=useRef(0);
 const retryTimer=useRef<ReturnType<typeof setTimeout>|null>(null),disconnectTimer=useRef<ReturnType<typeof setTimeout>|null>(null),connectTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 const requests=useRef(new Set<AbortController>()),startRef=useRef<(resume?:boolean)=>Promise<void>>(async()=>{});
 const contextItem=useRef('');
 const supported=window.isSecureContext&&!!navigator.mediaDevices?.getUserMedia&&typeof RTCPeerConnection!=='undefined';
 function send(event:Record<string,unknown>){if(channel.current?.readyState==='open')channel.current.send(JSON.stringify(event))}
 function clearTimers(){
  for(const ref of [retryTimer,disconnectTimer,connectTimer]){if(ref.current)clearTimeout(ref.current);ref.current=null}
 }
 const release=useCallback(()=>{
  clearTimers();epoch.current++;engine.current?.close();engine.current=null;
  requests.current.forEach(request=>request.abort());requests.current.clear();
  channel.current?.close();channel.current=null;pc.current?.close();pc.current=null;
  media.current?.getTracks().forEach(track=>track.stop());media.current=null;
  if(audio.current){audio.current.pause();audio.current.srcObject=null;audio.current.remove()}audio.current=null;
  audible.current=false;contextItem.current='';
 },[]);
 const stop=useCallback(()=>{
  wanted.current=false;release();retries.current=0;mutedRef.current=false;
  setMuted(false);setNeedsPlay(false);setError('');setState('idle');
 },[release]);
 const clearHistory=useCallback(()=>{stop();history.current=[]},[stop]);
 useEffect(()=>()=>{wanted.current=false;release()},[release]);
 useEffect(()=>{clearHistory()},[token,clearHistory]);
 function fail(message:string){wanted.current=false;release();setError(message);setState('error')}
 function reconnect(){
  if(!wanted.current)return;
  if(retries.current>=2){fail('연결을 복구하지 못했습니다. 대화 내용은 유지되어 있으니 다시 시작해 주세요.');return}
  const delay=[1000,3000][retries.current++];release();setNeedsPlay(false);setState('reconnecting');
  retryTimer.current=setTimeout(()=>{retryTimer.current=null;if(wanted.current)void startRef.current(true)},delay);
 }
 const play=useCallback(async()=>{
  if(!audio.current)return;
  try{await audio.current.play();audible.current=true;setNeedsPlay(false);setError('')}
  catch{audible.current=false;setNeedsPlay(true);setError('소리를 재생하려면 음성 재생을 눌러 주세요.')}
 },[]);
 function sendContext(){
  if(channel.current?.readyState!=='open')return;
  if(contextItem.current)send({type:'conversation.item.delete',item_id:contextItem.current});
  contextItem.current=`ctx_${Date.now()}_${epoch.current}`;
  const value=settings.current;
  send({type:'conversation.item.create',item:{id:contextItem.current,type:'message',role:'user',content:[{type:'input_text',text:contextText(value.context.research,value.context.messages,history.current,value.lot)}]}});
 }
 function applyProfile(value:VoiceProfile){send({type:'session.update',session:{type:'realtime',audio:{input:inputSettings(value)}}})}
 function setProfile(value:VoiceProfile){setProfileState(value);settings.current.profile=value;applyProfile(value)}
 useEffect(()=>{if(channel.current?.readyState==='open')sendContext()},[context.research,context.messages.map(x=>x.text).join('\n')]);
 const lastLot=useRef(lot);
 useEffect(()=>{
  if(lastLot.current===lot)return;lastLot.current=lot;
  if(wanted.current){release();setState('reconnecting');void startRef.current(true)}
 },[lot,release]);
 async function start(resume=false){
  if(!resume&&wanted.current)return;
  if(!resume){retries.current=0;mutedRef.current=false;setMuted(false)}
  release();wanted.current=true;setError('');setNeedsPlay(false);const run=epoch.current;
  if(!supported){fail('이 브라우저에서는 실시간 마이크를 사용할 수 없습니다. HTTPS 또는 localhost에서 열어 주세요.');return}
  setState(resume?'reconnecting':'permission');
  try{
   const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
   if(run!==epoch.current||!wanted.current){stream.getTracks().forEach(track=>track.stop());return}
   media.current=stream;stream.getAudioTracks().forEach(track=>{track.enabled=!mutedRef.current});
   const peer=new RTCPeerConnection();pc.current=peer;
   const player=document.createElement('audio');player.autoplay=true;player.setAttribute('playsinline','');audio.current=player;
   peer.ontrack=event=>{if(run!==epoch.current)return;player.srcObject=event.streams[0];void play()};
   peer.onconnectionstatechange=()=>{
    if(run!==epoch.current)return;
    if(peer.connectionState==='failed'){reconnect();return}
    if(peer.connectionState==='disconnected'){
     setState('reconnecting');
     if(!disconnectTimer.current)disconnectTimer.current=setTimeout(()=>{disconnectTimer.current=null;reconnect()},2000);
    }else if(peer.connectionState==='connected'){
     if(disconnectTimer.current)clearTimeout(disconnectTimer.current);disconnectTimer.current=null;
     if(channel.current?.readyState==='open')setState('listening');
    }
   };
   stream.getTracks().forEach(track=>peer.addTrack(track,stream));
   const dc=peer.createDataChannel('oai-events');channel.current=dc;
   engine.current=new VoiceConversation({
    send,state:setState,turn:turn=>settings.current.onTurn(turn),memory:turns=>{history.current=turns},
    evidence:(name,output)=>settings.current.onEvidence(name,output),
    error:fail,duck:value=>{if(audio.current)audio.current.volume=value?0.25:1},
    canHear:()=>audible.current,latency:ms=>setLatency(Math.round(ms)),
    tool:async(name,args,turns,signal)=>{
     const abort=new AbortController();requests.current.add(abort);
     const cancel=()=>abort.abort();signal.addEventListener('abort',cancel,{once:true});
     const timeout=setTimeout(()=>abort.abort(),45000);
     try{
      if(signal.aborted)abort.abort();
      const selected=settings.current;
      const analysisHistory=[...selected.context.messages.slice(-6),...(selected.context.research?[{role:'user' as const,text:'연구노트 참고자료(샘플·창작 초안): '+selected.context.research.slice(0,10000)}]:[]),...turns.slice(-5)];
      const body=name==='analyze_manufacturing_question'?{...args,lot_id:args.lot_id??(selected.lot||null),history:analysisHistory}:args;
      const response=await fetch(apiPath('/api/realtime/tool'),{signal:abort.signal,method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+selected.token},body:JSON.stringify({name,arguments:body})});
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(typeof payload.detail==='string'?payload.detail:'자료를 조회하지 못했습니다.');
      return String(payload.output||JSON.stringify({error:'빈 조회 응답'}));
     }finally{clearTimeout(timeout);signal.removeEventListener('abort',cancel);requests.current.delete(abort)}
    },
   },history.current);
   dc.onmessage=event=>{if(run!==epoch.current)return;try{engine.current?.handle(JSON.parse(String(event.data)))}catch{fail('음성 이벤트를 처리하지 못했습니다. 다시 연결해 주세요.')}};
   dc.onopen=()=>{
    if(run!==epoch.current)return;
    if(connectTimer.current)clearTimeout(connectTimer.current);connectTimer.current=null;
    applyProfile(settings.current.profile);sendContext();setState('listening');
   };
   dc.onclose=()=>{if(run===epoch.current&&wanted.current)reconnect()};
   setState(resume?'reconnecting':'connecting');
   connectTimer.current=setTimeout(()=>{if(run===epoch.current)reconnect()},30000);
   const offer=await peer.createOffer();if(run!==epoch.current)return;
   await peer.setLocalDescription(offer);if(run!==epoch.current)return;
   const params=new URLSearchParams();if(settings.current.lot)params.set('lot_id',settings.current.lot);
   const request=new AbortController();requests.current.add(request);
   const response=await fetch(apiPath('/api/realtime/session')+(params.size?'?'+params:''),{signal:request.signal,method:'POST',headers:{'Content-Type':'application/sdp',Authorization:'Bearer '+settings.current.token},body:offer.sdp});
   const answer=await response.text();requests.current.delete(request);
   if(run!==epoch.current)return;
   if(!response.ok){let message='실시간 음성 세션을 시작하지 못했습니다.';try{message=JSON.parse(answer).detail||message}catch{/* Keep safe fallback. */}fail(message);return}
   await peer.setRemoteDescription({type:'answer',sdp:answer});
  }catch(e){
   if(run!==epoch.current)return;
   if((e as Error).name==='NotAllowedError')fail('마이크 권한을 허용해 주세요.');
   else if((e as Error).name==='NotFoundError')fail('사용할 마이크를 찾지 못했습니다.');
   else reconnect();
  }
 }
 startRef.current=start;
 function toggleMute(){mutedRef.current=!mutedRef.current;media.current?.getAudioTracks().forEach(track=>{track.enabled=!mutedRef.current});setMuted(mutedRef.current)}
 return {state,error,muted,needsPlay,supported,profile,profiles:voiceProfiles,setProfile,latency,start:()=>start(false),stop,clearHistory,toggleMute,play,active:!['idle','error'].includes(state)};
}
