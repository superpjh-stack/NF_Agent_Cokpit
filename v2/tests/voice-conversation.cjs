const assert=require('node:assert/strict');
const {test}=require('node:test');
const {buildSync}=require('../web/node_modules/esbuild');
const Module=require('node:module');
const compiled=buildSync({entryPoints:[require('node:path').resolve(__dirname,'../web/src/voice/conversation.ts')],bundle:true,platform:'node',format:'cjs',write:false}).outputFiles[0].text;
const mod=new Module(__filename);mod._compile(compiled,__filename);
const {VoiceConversation}=mod.exports;
function harness(tool=async()=>'{"data":[]}'){
 const sent=[],turns=[],evidence=[];let memory=[];
 const engine=new VoiceConversation({send:e=>sent.push(e),state:()=>{},turn:t=>turns.push(t),memory:t=>memory=t,evidence:(...e)=>evidence.push(e),tool,error:message=>{throw Error(message)},duck:()=>{},canHear:()=>true,latency:()=>{}});
 const emit=(type,extra={})=>engine.handle({type,...extra});
 const input=(id,text)=>{emit('input_audio_buffer.speech_started',{item_id:id});emit('input_audio_buffer.committed',{item_id:id});if(text!==undefined)emit('conversation.item.input_audio_transcription.completed',{item_id:id,transcript:text})};
 const created=id=>emit('response.created',{response:{id}});
 return {engine,sent,turns,evidence,emit,input,created,get memory(){return memory}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('starts from committed audio, without waiting for transcription or duplicating a response',()=>{
 const h=harness();h.input('u1');assert.equal(h.sent.filter(e=>e.type==='response.create').length,1);
 h.emit('conversation.item.input_audio_transcription.completed',{item_id:'u1',transcript:'재고 알려줘'});
 assert.equal(h.sent.filter(e=>e.type==='response.create').length,1);h.engine.close();
});
test('brief acknowledgements preserve ongoing response and tool work',()=>{
 const h=harness();h.input('u1','설명해줘');h.created('r1');h.emit('output_audio_buffer.started',{response_id:'r1'});
 h.input('ack','네.');assert(!h.sent.some(e=>e.type==='response.cancel'));
 assert.equal(h.sent.filter(e=>e.type==='response.create').length,1);
 assert(h.sent.some(e=>e.type==='conversation.item.delete'&&e.item_id==='ack'));
 h.engine.close();
});
test('genuine interruption cancels, clears playback, and suppresses unheard text',()=>{
 const h=harness();h.input('u1','설명해줘');h.created('r1');h.emit('output_audio_buffer.started',{response_id:'r1'});
 h.emit('response.output_audio_transcript.done',{response_id:'r1',transcript:'UNHEARD FULL ANSWER'});
 assert(!h.turns.some(t=>t.text.includes('UNHEARD')));
 h.input('u2','아니, 출하부터 알려줘');
 assert(h.sent.some(e=>e.type==='response.cancel'));assert(h.sent.some(e=>e.type==='output_audio_buffer.clear'));
 h.emit('response.done',{response:{id:'r1',status:'cancelled'}});
 assert.equal(h.sent.filter(e=>e.type==='response.create').length,2);
 h.emit('output_audio_buffer.stopped',{response_id:'r1'});
 assert(!h.memory.some(t=>t.text.includes('UNHEARD')));h.engine.close();
});
test('remembers assistant text only after playback stops, even if generation completed first',()=>{
 const h=harness();h.input('u1','안녕');h.created('r1');h.emit('output_audio_buffer.started',{response_id:'r1'});
 h.emit('response.output_audio_transcript.done',{response_id:'r1',transcript:'반가워요'});h.emit('response.done',{response:{id:'r1'}});
 assert(!h.memory.some(t=>t.text==='반가워요'));
 h.emit('output_audio_buffer.stopped',{response_id:'r1'});assert.equal(h.memory.at(-1).text,'반가워요');
 h.emit('output_audio_buffer.stopped',{response_id:'r1'});assert.equal(h.turns.filter(t=>t.text==='반가워요').length,1);h.engine.close();
});
test('late tool result after interruption never becomes evidence or a new response',async()=>{
 let resolve,signal;const h=harness((_name,_args,_history,s)=>{signal=s;return new Promise(r=>resolve=r)});
 h.input('u1','조사해줘');h.created('r1');h.emit('response.function_call_arguments.done',{response_id:'r1',call_id:'tool1',name:'get_inventory_status',arguments:'{}'});
 h.emit('response.done',{response:{id:'r1'}});h.input('u2','잠깐 다른 질문');assert(signal.aborted);
 resolve('STALE');await tick();assert.equal(h.evidence.length,0);assert(!h.sent.some(e=>e.item?.output==='STALE'));h.engine.close();
});
test('multiple tools resume only once after all results arrive',async()=>{
 const resolvers=[];const h=harness(()=>new Promise(r=>resolvers.push(r)));
 h.input('u1','두 기록');h.created('r1');
 for(let i=0;i<2;i++)h.emit('response.function_call_arguments.done',{response_id:'r1',call_id:'t'+i,name:'get_inventory_status',arguments:'{}'});
 h.emit('response.done',{response:{id:'r1'}});resolvers[0]('{}');await tick();assert.equal(h.sent.filter(e=>e.type==='response.create').length,1);
 resolvers[1]('{}');await tick();assert.equal(h.sent.filter(e=>e.type==='response.create').length,2);h.engine.close();
});
test('slow overlap transcription yields the floor within a bounded interval',async()=>{
 const h=harness();h.input('u1','말해줘');h.created('r1');h.input('u2');
 await new Promise(r=>setTimeout(r,1050));assert(h.sent.some(e=>e.type==='response.cancel'));h.engine.close();
});
test('a late user transcript keeps chronological memory order',()=>{
 const h=harness();h.input('u1');h.created('r1');h.emit('output_audio_buffer.started',{response_id:'r1'});
 h.emit('response.output_audio_transcript.done',{response_id:'r1',transcript:'답변'});h.emit('response.done',{response:{id:'r1'}});h.emit('output_audio_buffer.stopped',{response_id:'r1'});
 h.emit('conversation.item.input_audio_transcription.completed',{item_id:'u1',transcript:'질문'});
 assert.deepEqual(h.memory.map(t=>t.text),['질문','답변']);h.engine.close();
});
