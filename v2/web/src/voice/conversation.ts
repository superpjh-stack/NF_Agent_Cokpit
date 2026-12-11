import {isBackchannel,isStopIntent,type Turn} from './policy';

export type ConversationState='listening'|'speaking'|'responding'|'answering';
type Input={id:string;seq:number;overlap:boolean;accepted:boolean;ignored:boolean;committed:boolean;responded:boolean;recorded:boolean;timer?:ReturnType<typeof setTimeout>};
type Playback={turn:number;seq:number;text:string;done:boolean;ended:boolean;started:boolean;reported:boolean};
type Tool={turn:number;abort:AbortController;promise:Promise<string>};
type Options={
  send:(event:Record<string,unknown>)=>void;
  state:(state:ConversationState)=>void;
  turn:(turn:Turn)=>void;
  memory:(turns:Turn[])=>void;
  evidence:(name:string,output:string)=>void;
  tool:(name:string,args:Record<string,unknown>,history:Turn[],signal:AbortSignal)=>Promise<string>;
  error:(message:string)=>void;
  duck:(value:boolean)=>void;
  canHear:()=>boolean;
  latency:(milliseconds:number)=>void;
};

// Transport-independent turn coordination: generation completion is not playback completion.
export class VoiceConversation {
  private closed=false;
  private epoch=0;
  private sequence=0;
  private active=false;
  private queued=false;
  private requestedEpoch=0;
  private currentResponse='';
  private currentInput?:Input;
  private inputs=new Map<string,Input>();
  private responses=new Map<string,Playback>();
  private tools=new Map<string,Tool>();
  private history:{seq:number;turn:Turn}[]=[];
  private stoppedAt=0;
  constructor(private options:Options,history:Turn[]=[]){
    this.history=history.map(turn=>({seq:++this.sequence,turn}));
  }
  get memory(){return [...this.history].sort((a,b)=>a.seq-b.seq).slice(-16).map(x=>x.turn)}
  private remember(turn:Turn,seq=++this.sequence){
    this.history.push({seq,turn});this.history=this.history.sort((a,b)=>a.seq-b.seq).slice(-16);
    this.options.memory(this.memory);this.options.turn(turn);
  }
  private get busy(){return this.active||this.tools.size>0||[...this.responses.values()].some(p=>p.turn===this.epoch&&!p.ended&&!p.reported)}
  private request(){
    if(this.closed)return;
    if(this.active){this.queued=true;return}
    this.active=true;this.queued=false;this.requestedEpoch=this.epoch;
    this.options.state('responding');this.options.send({type:'response.create'});
  }
  private beginInput(id:string){
    const old=this.currentInput;
    if(old?.timer)clearTimeout(old.timer);
    const input:Input={id,seq:++this.sequence,overlap:this.busy,accepted:false,ignored:false,committed:false,responded:false,recorded:false};
    this.inputs.set(id,input);this.currentInput=input;
    if(this.inputs.size>40)this.inputs.delete(this.inputs.keys().next().value!);
    if(input.overlap){
      this.options.duck(true);
      // Only overlapping speech waits for a short acknowledgement decision.
      // If transcription is slow, a bounded wait favors giving the user the floor.
      input.timer=setTimeout(()=>this.accept(input),1000);
    }else this.accept(input);
    this.options.state('speaking');return input;
  }
  private inputFor(id:string){
    if(id&&this.inputs.has(id))return this.inputs.get(id)!;
    if(this.currentInput&&!this.currentInput.committed){
      const input=this.currentInput;
      if(id){this.inputs.delete(input.id);input.id=id;this.inputs.set(id,input)}
      return input;
    }
    return this.beginInput(id||`input-${++this.sequence}`);
  }
  private interrupt(){
    if(this.active)this.options.send({type:'response.cancel'});
    if([...this.responses.values()].some(p=>!p.ended&&!p.reported))this.options.send({type:'output_audio_buffer.clear'});
    for(const [id,tool] of this.tools){
      tool.abort.abort();
      this.options.send({type:'conversation.item.create',item:{type:'function_call_output',call_id:id,output:JSON.stringify({cancelled:true})}});
    }
    this.tools.clear();this.queued=false;
    let interrupted=false;
    for(const playback of this.responses.values()){
      if(playback.turn===this.epoch&&!playback.reported&&(playback.started||playback.text))interrupted=true;
      playback.reported=true;
    }
    if(interrupted)this.remember({role:'assistant',text:'[음성 답변이 중간에 중단되었습니다. 듣지 못했을 수 있는 내용은 대화 기억에서 제외했습니다.]'});
  }
  private accept(input:Input){
    if(this.closed||input.ignored||input.accepted||input!==this.currentInput)return;
    if(input.timer)clearTimeout(input.timer);
    input.accepted=true;
    if(input.overlap)this.interrupt();
    this.epoch++;this.options.duck(false);
    if(input.committed)this.respondTo(input);
  }
  private respondTo(input:Input){
    if(input.accepted&&input.committed&&!input.responded&&!input.ignored){input.responded=true;this.request()}
  }
  private finishPlayback(id:string){
    const p=this.responses.get(id);
    if(!p||p.turn!==this.epoch||p.reported||!p.done||!p.ended)return;
    p.reported=true;
    if(p.text.trim()&&this.options.canHear())this.remember({role:'assistant',text:p.text.trim()},p.seq);
    else if(p.text.trim())this.remember({role:'assistant',text:'[소리가 재생되지 않아 이 답변을 들은 내용으로 보존하지 않았습니다.]'},p.seq);
    if(!this.busy)this.options.state('listening');
    // Bound bookkeeping during long calls; keep recent IDs to reject late events.
    if(this.responses.size>80){for(const [key,value] of this.responses){if(value.reported&&key!==id)this.responses.delete(key);if(this.responses.size<=40)break}}
  }
  private async runTool(event:Record<string,unknown>){
    const id=String(event.call_id||''),name=String(event.name||'');
    if(!id||this.tools.has(id))return;
    let args:Record<string,unknown>;
    try{args=JSON.parse(String(event.arguments||'{}'))}catch{args={}}
    const abort=new AbortController(),turn=this.epoch;
    const promise=this.options.tool(name,args,this.memory.slice(-12),abort.signal).catch(e=>JSON.stringify({error:(e as Error).message}));
    this.tools.set(id,{turn,abort,promise});
    const output=await promise;
    if(this.closed||turn!==this.epoch||!this.tools.has(id))return;
    this.tools.delete(id);
    this.options.evidence(name,output);
    this.options.send({type:'conversation.item.create',item:{type:'function_call_output',call_id:id,output}});
    // Continue only after every tool in this response has returned and generation ended.
    if(!this.tools.size){if(this.active)this.queued=true;else this.request()}
  }
  handle(event:Record<string,unknown>){
    if(this.closed)return;
    const type=String(event.type||''),id=String(event.item_id||''),rid=String(event.response_id||'');
    const known=rid?this.responses.get(rid):undefined;
    if(rid&&known&&known.turn!==this.epoch&&type!=='response.done')return;
    if(type==='input_audio_buffer.speech_started')this.beginInput(id||`input-${++this.sequence}`);
    else if(type==='input_audio_buffer.speech_stopped'){
      this.stoppedAt=performance.now();this.options.state('responding');
    }else if(type==='input_audio_buffer.committed'){
      const input=this.inputFor(id);input.committed=true;
      if(input.ignored)this.options.send({type:'conversation.item.delete',item_id:input.id});
      else this.respondTo(input);
    }else if(type==='conversation.item.input_audio_transcription.delta'){
      const input=this.inputs.get(id)||this.currentInput;
      if(input?.overlap&&isStopIntent(String(event.delta||'')))this.accept(input);
    }else if(type==='conversation.item.input_audio_transcription.completed'){
      const input=this.inputs.get(id)||this.currentInput;
      if(!input||input.recorded)return;
      const text=String(event.transcript||'').trim();
      if(input.overlap&&!input.accepted&&(!text||isBackchannel(text))){
        input.ignored=true;input.recorded=true;if(input.timer)clearTimeout(input.timer);
        this.options.duck(false);
        if(input.committed)this.options.send({type:'conversation.item.delete',item_id:input.id});
        this.options.state(this.busy?'answering':'listening');return;
      }
      this.accept(input);
      if(text){input.recorded=true;this.remember({role:'user',text},input.seq)}
    }else if(type==='response.created'){
      const response=event.response as {id?:string};
      this.currentResponse=response.id||'';this.active=true;
      this.responses.set(this.currentResponse,{turn:this.requestedEpoch,seq:++this.sequence,text:'',done:false,ended:false,started:false,reported:false});
      // A response can arrive after the user already interrupted its pending creation.
      if(this.requestedEpoch!==this.epoch)this.options.send({type:'response.cancel'});
    }else if(type==='response.output_audio_transcript.delta'||type==='response.output_audio_transcript.done'){
      const p=this.responses.get(rid||this.currentResponse);if(!p||p.turn!==this.epoch||p.reported)return;
      if(type.endsWith('.delta'))p.text+=String(event.delta||'');else {p.text=String(event.transcript||p.text);p.done=true}
      this.finishPlayback(rid||this.currentResponse);
    }else if(type==='output_audio_buffer.started'){
      const p=this.responses.get(rid||this.currentResponse);if(p){p.started=true;this.options.state('answering')}
      if(this.stoppedAt){this.options.latency(performance.now()-this.stoppedAt);this.stoppedAt=0}
    }else if(type==='output_audio_buffer.stopped'){
      const p=this.responses.get(rid||this.currentResponse);if(p)p.ended=true;
      this.finishPlayback(rid||this.currentResponse);
    }else if(type==='output_audio_buffer.cleared'){
      const p=this.responses.get(rid||this.currentResponse);if(p){p.reported=true;p.ended=true}
    }else if(type==='response.function_call_arguments.done')void this.runTool(event);
    else if(type==='response.done'){
      const response=event.response as {id?:string;status?:string};
      this.active=false;
      const p=this.responses.get(response.id||this.currentResponse);
      if(response.status==='failed'){this.options.error('음성 답변을 만들지 못했습니다. 다시 연결해 주세요.');return}
      if(p&&p.turn!==this.epoch){if(this.queued)this.request();return}
      if(p&&!p.text&&!p.started){p.ended=true;p.reported=true}
      if(response.status==='cancelled'&&p){p.reported=true;p.ended=true}
      if(this.queued&&!this.tools.size)this.request();
      else if(!this.busy)this.options.state('listening');
    }else if(type==='error'){
      const error=event.error as {code?:string;message?:string}|undefined;
      if(error?.code==='response_cancel_not_active')return;
      this.options.error('실시간 음성 처리에 문제가 생겼습니다. 다시 연결해 주세요.');
    }
  }
  close(){
    if(this.closed)return;
    this.interrupt();this.closed=true;
    for(const input of this.inputs.values())if(input.timer)clearTimeout(input.timer);
    this.options.duck(false);
  }
}
