const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || undefined});
 try{
 const page=await browser.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  window.mockState={stopped:0,closed:0,track:null,dc:null,peer:null,sent:[],sessions:0};
  HTMLMediaElement.prototype.play=async function(){};HTMLMediaElement.prototype.pause=function(){};
  Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
   const track={enabled:true,stop(){window.mockState.stopped++}};window.mockState.track=track;
   return {getTracks:()=>[track],getAudioTracks:()=>[track]};
  }});
  window.RTCPeerConnection=class{
   constructor(){window.mockState.peer=this}
   addTrack(){}createDataChannel(){const dc={readyState:'open',send(message){window.mockState.sent.push(JSON.parse(message))},close(){}};window.mockState.dc=dc;return dc}
   async createOffer(){return {type:'offer',sdp:'v=0'}}async setLocalDescription(){}
   async setRemoteDescription(){window.mockState.sessions++;this.ontrack({streams:[new MediaStream()]});window.mockState.dc.onopen()}
   close(){window.mockState.closed++}
  };
 });
 const answer={text:'문자 대화의 쌀 설명입니다.',mode:'ai',evidence:[],records:[],sources:[],data_tools:[],searched_documents:false};
 await page.route('**/api/workspace',async route=>{const response=await route.fetch();const data=await response.json();data.meta.ai_configured=true;data.meta.local_dev_ai=true;await route.fulfill({json:data})});
 await page.route('**/api/chat',route=>route.fulfill({json:answer}));
 await page.route('**/api/chat/reset',route=>route.fulfill({json:{ok:true}}));
 await page.route('**/api/studio',route=>route.fulfill({json:{title:'테스트 연구',summary:'급식 개선 연구 요약',subtitle:'연구 문맥',source_notice:'샘플',created_at:'2026-12-12',generation:'ai',speech:'요약',pipeline:[],warnings:[],cards:[{kind:'creative',title:'두 번째 급식 아이디어',text:'나눠 먹는 용기',evidence_ids:[]}],evidence:[]}}));
 await page.goto(process.env.NEEDSFOOD_URL || 'http://127.0.0.1:8511');
 await page.getByRole('button',{name:'연구소',exact:true}).click();await page.getByRole('button',{name:'연구 시작',exact:true}).click();await page.getByText('급식 개선 연구 요약',{exact:true}).waitFor();
 await page.getByRole('button',{name:'대화',exact:true}).click();
 await page.getByRole('textbox',{name:'에이전트에게 질문'}).fill('쌀에 대해 알려줘');await page.getByRole('button',{name:'질문 보내기'}).click();await page.getByText(answer.text,{exact:true}).first().waitFor({state:'attached'});
 await page.route('**/api/realtime/session*',route=>route.fulfill({status:502,json:{detail:'테스트 연결 실패'}}));
 await page.getByRole('button',{name:'음성 시작',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'테스트 연결 실패'}).waitFor();
 assert.equal(await page.evaluate(()=>window.mockState.stopped),1,'Failure releases microphone');
 await page.unroute('**/api/realtime/session*');await page.route('**/api/realtime/session*',route=>route.fulfill({body:'v=0',contentType:'application/sdp'}));
 await page.getByRole('button',{name:'음성 시작',exact:true}).click();await page.locator('.nf-voice-status').filter({hasText:'듣고 있어요'}).waitFor();
 const latestContext=()=>page.evaluate(()=>window.mockState.sent.filter(e=>e.type==='conversation.item.create'&&e.item.id?.startsWith('ctx_')).at(-1).item.content[0].text);
 assert((await latestContext()).includes('급식 개선 연구 요약'));assert((await latestContext()).includes(answer.text));
 const emit=async events=>page.evaluate(events=>{for(const e of events)window.mockState.dc.onmessage({data:JSON.stringify(e)})},events);
 await emit([{type:'input_audio_buffer.speech_started',item_id:'u1'},{type:'input_audio_buffer.speech_stopped',item_id:'u1'},{type:'input_audio_buffer.committed',item_id:'u1'}]);
 assert.equal(await page.evaluate(()=>window.mockState.sent.filter(e=>e.type==='response.create').length),1,'No transcription wait');
 await emit([{type:'conversation.item.input_audio_transcription.completed',item_id:'u1',transcript:'두 번째 아이디어 설명해줘'},{type:'response.created',response:{id:'r1'}},{type:'output_audio_buffer.started',response_id:'r1'},{type:'response.output_audio_transcript.done',response_id:'r1',transcript:'급식 아이디어 음성 답변입니다.'}]);
 assert.equal(await page.getByText('급식 아이디어 음성 답변입니다.',{exact:true}).count(),0,'Generated text not yet treated as heard');
 await emit([{type:'input_audio_buffer.speech_started',item_id:'ack'},{type:'input_audio_buffer.committed',item_id:'ack'},{type:'conversation.item.input_audio_transcription.completed',item_id:'ack',transcript:'네.'}]);
 assert.equal(await page.evaluate(()=>window.mockState.sent.filter(e=>e.type==='response.cancel').length),0,'Acknowledgement does not cancel');
 await emit([{type:'response.done',response:{id:'r1'}},{type:'output_audio_buffer.stopped',response_id:'r1'}]);
 await page.getByText('급식 아이디어 음성 답변입니다.',{exact:true}).waitFor();
 // Slow tool interrupted by a correction; stale evidence and transcripts must be ignored.
 let releaseTool,toolStarted,toolBody;const gate=new Promise(r=>releaseTool=r),started=new Promise(r=>toolStarted=r);
 await page.route('**/api/realtime/tool',async route=>{toolBody=route.request().postDataJSON();toolStarted();await gate;await route.fulfill({json:{output:JSON.stringify({text:'STALE_TOOL_ANSWER'})}}).catch(()=>{})});
 await emit([{type:'input_audio_buffer.speech_started',item_id:'u2'},{type:'input_audio_buffer.committed',item_id:'u2'},{type:'conversation.item.input_audio_transcription.completed',item_id:'u2',transcript:'재고 확인해줘'},{type:'response.created',response:{id:'r2'}},{type:'response.function_call_arguments.done',response_id:'r2',name:'analyze_manufacturing_question',call_id:'slow-call',arguments:'{"question":"쌀 재고 부족 원인","lot_id":null}'},{type:'response.done',response:{id:'r2'}}]);
 await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('Tool not started')),5000))]);
 assert(JSON.stringify(toolBody.arguments.history).includes('급식 개선 연구 요약'));assert(JSON.stringify(toolBody.arguments.history).includes(answer.text));
 await emit([{type:'input_audio_buffer.speech_started',item_id:'u3'},{type:'input_audio_buffer.committed',item_id:'u3'},{type:'conversation.item.input_audio_transcription.completed',item_id:'u3',transcript:'잠깐, 납기부터 알려줘'},{type:'response.output_audio_transcript.done',response_id:'r2',transcript:'STALE_SPOKEN_ANSWER'},{type:'response.created',response:{id:'r3'}},{type:'output_audio_buffer.started',response_id:'r3'},{type:'response.output_audio_transcript.done',response_id:'r3',transcript:'새 질문의 답변입니다.'},{type:'response.done',response:{id:'r3'}},{type:'output_audio_buffer.stopped',response_id:'r3'}]);
 releaseTool();await page.getByText('새 질문의 답변입니다.',{exact:true}).waitFor();
 assert.equal(await page.getByText(/STALE_TOOL_ANSWER|STALE_SPOKEN_ANSWER/).count(),0);
 // Profiles update live; reconnect preserves text, research, heard voice, and mute.
 await page.getByLabel('대화 속도',{exact:true}).selectOption('patient');
 assert(await page.evaluate(()=>window.mockState.sent.some(e=>e.type==='session.update'&&e.session.audio.input.turn_detection.eagerness==='low')));
 await page.getByLabel('대화 속도',{exact:true}).selectOption('noisy');
 assert(await page.evaluate(()=>window.mockState.sent.some(e=>e.type==='session.update'&&e.session.audio.input.turn_detection.threshold===0.7)));
 await page.getByRole('button',{name:'음소거',exact:true}).click();assert.equal(await page.evaluate(()=>window.mockState.track.enabled),false);
 const before=await page.evaluate(()=>window.mockState.sessions);
 await page.evaluate(()=>{window.mockState.peer.connectionState='failed';window.mockState.peer.onconnectionstatechange()});
 await page.waitForFunction(n=>window.mockState.sessions>n,before);
 assert.equal(await page.evaluate(()=>window.mockState.track.enabled),false,'Reconnect preserves mute');
 const restored=await latestContext();assert(restored.includes('새 질문의 답변입니다.'));assert(restored.includes('급식 개선 연구 요약'));assert(!restored.includes('STALE'));
 const beforeLot=await page.evaluate(()=>window.mockState.sessions);await page.getByLabel('조회 배치').selectOption('B-20260903-M001-01');await page.waitForFunction(n=>window.mockState.sessions>n,beforeLot);
 assert((await latestContext()).includes('B-20260903-M001-01'));assert((await latestContext()).includes('새 질문의 답변입니다.'));
 // Cancel during scheduled reconnect: no late microphone restart.
 await page.evaluate(()=>{window.mockState.peer.connectionState='failed';window.mockState.peer.onconnectionstatechange()});
 await page.getByRole('button',{name:'종료',exact:true}).click();const stoppedSessions=await page.evaluate(()=>window.mockState.sessions);
 await page.waitForTimeout(1200);assert.equal(await page.evaluate(()=>window.mockState.sessions),stoppedSessions);
 await page.getByRole('button',{name:'새 대화',exact:true}).click();
 await page.getByRole('button',{name:'음성 시작',exact:true}).click();await page.locator('.nf-voice-status').filter({hasText:'듣고 있어요'}).waitFor();
 const cleared=await latestContext();assert(!cleared.includes('급식 개선 연구 요약'));assert(!cleared.includes('새 질문의 답변입니다.'));assert(!cleared.includes(answer.text));
 await page.getByRole('button',{name:'종료',exact:true}).click();assert.deepEqual(errors,[]);
 console.log('Voice context, direct tools, backchannel, playback memory, profiles, reconnect, LOT change and reset: PASS');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
