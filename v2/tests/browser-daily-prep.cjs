const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
(async()=>{const browser=await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL||undefined});try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(process.env.NEEDSFOOD_URL||'http://127.0.0.1:8511');
 await page.locator('.work-tabs').getByRole('button',{name:'하루 급식 준비',exact:true}).click();await page.getByRole('heading',{name:'하루 급식 준비',exact:true}).waitFor();
 await page.getByLabel('급식일',{exact:true}).fill('2026-09-04');await page.getByLabel('조리장',{exact:true}).fill('브라우저 검증 조리장');await page.getByLabel('준비 담당자',{exact:true}).fill('검증 담당');
 await page.getByLabel('사업장 1',{exact:true}).fill('A사업장');await page.getByLabel('식수 1',{exact:true}).fill('100');
 await page.getByRole('button',{name:'사업장 추가',exact:true}).click();await page.getByLabel('사업장 2',{exact:true}).fill('B사업장');await page.getByLabel('메뉴 2',{exact:true}).selectOption('M002');await page.getByLabel('식수 2',{exact:true}).fill('200');
 await page.screenshot({path:'/tmp/needsfood-v4-form.png',fullPage:true});
 await page.getByRole('button',{name:'하루 준비 맡기기',exact:true}).click();await page.getByRole('button',{name:'담당자 검토 시작',exact:true}).waitFor();
 assert.equal(await page.locator('.prep-stats').innerText().then(t=>t.includes('300')),true);
 assert(await page.locator('.prep-table-wrap').innerText().then(t=>t.includes('54')));
 await page.getByRole('button',{name:'식수·조건 변경',exact:true}).click();await page.getByLabel('식수 1',{exact:true}).fill('180');await page.getByRole('button',{name:'변경 반영·다시 계산',exact:true}).click();await page.getByRole('button',{name:'담당자 검토 시작',exact:true}).waitFor();
 assert(await page.locator('.prep-stats').innerText().then(t=>t.includes('380')));assert(await page.locator('.prep-table-wrap').innerText().then(t=>t.includes('68.4')));
 await page.getByRole('tab',{name:'조리·포장표',exact:true}).click();assert(await page.locator('.prep-tab-content').innerText().then(t=>t.includes('180식')&&t.includes('200식')));
 await page.getByRole('button',{name:'담당자 검토 시작',exact:true}).click();await page.getByRole('button',{name:'검토 기록 마감',exact:true}).waitFor();assert(await page.getByRole('button',{name:'검토 기록 마감',exact:true}).isDisabled());
 for(const title of ['메뉴·배합 기준 검토','원료 재고 검토','부족 원료 후속 조치','조리 준비표 검토','포장·납품 준비표 검토']){
  const task=page.locator('.prep-task').filter({has:page.getByRole('heading',{name:title,exact:true})});await task.getByLabel('담당자 · '+title,{exact:true}).fill('검토 담당');await task.getByLabel('검토 내용 · '+title,{exact:true}).fill('샘플 확인. 실제 자료는 담당자에게 추가 확인 필요.');await task.getByLabel('검토 기록 완료',{exact:true}).check();const response=page.waitForResponse(r=>r.url().endsWith('/actions')&&r.request().method()==='POST');await task.getByRole('button',{name:'확인 기록 저장',exact:true}).click();assert.equal((await response).status(),200);await page.getByRole('button',{name:'식수·조건 변경',exact:true}).waitFor();
 }
 await page.getByRole('button',{name:'검토 기록 마감',exact:true}).click();await page.locator('.prep-status.reviewed').waitFor();
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'준비표 Excel',exact:true}).click();assert((await download).suggestedFilename().endsWith('.xlsx'));
 await page.screenshot({path:'/tmp/needsfood-v4-reviewed.png',fullPage:true});
 await page.reload();await page.locator('.work-tabs').getByRole('button',{name:'하루 급식 준비',exact:true}).click();await page.getByRole('heading',{name:'하루 급식 준비',exact:true}).waitFor();await page.locator('.prep-saved').filter({hasText:'브라우저 검증 조리장'}).first().click();await page.locator('.prep-status.reviewed').waitFor();
 let discussion;await page.route('**/api/chat',async route=>{discussion=route.request().postDataJSON();await route.fulfill({json:{text:'준비안 검토 응답',mode:'ai',evidence:[],records:[],sources:[],data_tools:[],searched_documents:false}})});
 const discussing=page.waitForResponse(r=>r.url().endsWith('/api/chat'));await page.getByRole('button',{name:'AI와 검토',exact:true}).click();await discussing;
 assert(discussion&&JSON.stringify(discussion.history).includes('68.4'),'Preparation context reaches conversation');
 await page.getByRole('button',{name:'하루 급식 준비',exact:true}).first().click();
 await page.setViewportSize({width:390,height:844});await page.locator('.mobile-chat-only .nf-input-area').waitFor({state:'visible'});await page.locator('.nf-input-area').getByRole('button',{name:'하루 급식 준비',exact:true}).click();await page.getByRole('heading',{name:'하루 급식 준비',exact:true}).waitFor();
 await page.locator('.modal .prep-saved').filter({hasText:'브라우저 검증 조리장'}).first().click();await page.locator('.modal .prep-status.reviewed').waitFor();
 assert(await page.evaluate(()=>document.querySelector('.modal').scrollWidth<=innerWidth));await page.screenshot({path:'/tmp/needsfood-v4-mobile.png',fullPage:true});
 await page.getByRole('button',{name:'닫기',exact:true}).click();await page.locator('.nf-conversation').waitFor({state:'visible'});assert(!await page.locator('.modal').count());
 assert.deepEqual(errors,[]);console.log('Daily prep: create, recalculate, work sheets, review gates, tasks, export, persisted reopen and mobile: PASS');
 }finally{await browser.close()}})().catch(e=>{console.error(e);process.exit(1)});
