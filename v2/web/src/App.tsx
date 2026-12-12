import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {BookOpen, ChevronRight, CircleAlert, Database, FileText, History, Leaf, LoaderCircle, Menu, RefreshCw, Search, Settings2, Sparkles, Table2, X} from 'lucide-react';
import DailyPrep from './components/DailyPrep';
import FoodStudio from './components/FoodStudio';
import ReportPanel,{reportTitles} from './components/ReportPanel';
import {Assistant, type AssistantHandle} from './components/Assistant';
import {request, type Document, type Row, type Workspace} from './types';

const MOBILE_QUERY='(max-width: 740px), (max-width: 1000px) and (pointer: coarse)';
type LibraryTab = 'knowledge' | 'data';
type SidePanel = 'library' | 'questions' | null;
type RecommendationTab = '데이터 대시보드' | '지식베이스' | '복합질문';

function Modal({title, onClose, children}:{title:string; onClose:()=>void; children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);
  return <dialog ref={ref} className="modal" onCancel={onClose} onClick={event => {
    if (event.target === event.currentTarget) onClose();
  }}><header><h2>{title}</h2><button className="icon-button" aria-label="닫기" onClick={onClose}><X size={19}/></button></header><div className="modal-body">{children}</div></dialog>;
}

const cleanDocumentName = (filename:string) => filename.replace(/^NF-KB-\d+_/, '').replace(/\.md$/, '').replaceAll('_', ' ');

export default function App() {
  const [view,setView]=useState<'prep'|'chat'|'studio'|'reports'>('prep');
  const [mobilePrep,setMobilePrep]=useState(false);
  const [prepQuestion,setPrepQuestion]=useState('');
  const [research,setResearch]=useState('');
  const [mobile,setMobile]=useState(()=>matchMedia(MOBILE_QUERY).matches);
  const [viewportHeight,setViewportHeight]=useState(()=>window.visualViewport?.height||window.innerHeight);
  useEffect(()=>{const media=matchMedia(MOBILE_QUERY);const resize=()=>{setMobile(media.matches);setViewportHeight(window.visualViewport?.height||window.innerHeight)};media.addEventListener('change',resize);window.addEventListener('resize',resize);window.visualViewport?.addEventListener('resize',resize);return()=>{media.removeEventListener('change',resize);window.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('resize',resize)}},[]);
  useEffect(()=>{if(mobile){setSidePanel(null);setSelectedDocument(null)}},[mobile]);
  const assistant = useRef<AssistantHandle>(null);
  const [data, setData] = useState<Workspace|null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tableError, setTableError] = useState('');
  const [tableLoading, setTableLoading] = useState(false);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('knowledge');
  const [recommendationTab, setRecommendationTab] = useState<RecommendationTab>('데이터 대시보드');
  const [sidePanel, setSidePanel] = useState<SidePanel>(null);
  const [search, setSearch] = useState('');
  const [selectedDocument, setSelectedDocument] = useState<Document|null>(null);
  const [selectedTable, setSelectedTable] = useState('production_batches');
  const [contextLot, setContextLot] = useState('');
  const [token, setToken] = useState(() => sessionStorage.getItem('needsfood_access_token') || '');
  const [settings, setSettings] = useState(false);
  const [checking,setChecking]=useState(false),[connectionResult,setConnectionResult]=useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [history, setHistory] = useState<string[]>(() => {
    try { const stored:unknown = JSON.parse(sessionStorage.getItem('needsfood_question_history') || '[]'); return Array.isArray(stored) ? stored.filter((item):item is string => typeof item === 'string').slice(0,20) : []; }
    catch { return []; }
  });

  useEffect(()=>setResearch(''),[token]);
  function load() {
    setLoading(true); setError('');
    Promise.all([request<Workspace>('/workspace'), request<Document[]>('/documents')])
      .then(([workspace, docs]) => { setData(workspace); setDocuments(docs); })
      .catch(reason => setError(reason.message)).finally(() => setLoading(false));
  }
  useEffect(load, []);
  useEffect(() => { if(data) document.title = '니즈푸드 에이전트'; }, [data?.meta.wake.agent_name]);
  useEffect(() => {
    if (!data || libraryTab !== 'data') return;
    const controller = new AbortController();
    setTableLoading(true); setTableError(''); setRows([]);
    request<Row[]>(`/tables/${selectedTable}?limit=10&offset=0`, {signal:controller.signal}).then(setRows).catch(reason => {if (!controller.signal.aborted) setTableError(reason.message);}).finally(() => {if (!controller.signal.aborted) setTableLoading(false);});
    return () => controller.abort();
  }, [data, selectedTable, libraryTab]);
  useEffect(() => {
    if (!sidePanel) return;
    const close = (event:KeyboardEvent) => { if (event.key === 'Escape') setSidePanel(null); };
    document.body.classList.add('panel-open'); window.addEventListener('keydown', close);
    return () => { document.body.classList.remove('panel-open'); window.removeEventListener('keydown', close); };
  }, [sidePanel]);
  useEffect(() => { sessionStorage.setItem('needsfood_question_history', JSON.stringify(history)); }, [history]);

  const recommendations = useMemo(() => data?.questions[recommendationTab]?.slice(0, 10) ?? [], [data, recommendationTab]);
  const filteredDocuments = documents.filter(document => `${document.title ?? ''} ${document.filename} ${document.content}`.toLowerCase().includes(search.toLowerCase()));
  const activeTable = data?.tables.find(table => table.table === selectedTable);
  function openPrep(){if(mobile)setMobilePrep(true);else setView('prep')}
  function discussPrep(text:string){setResearch(text);setView('chat');setMobilePrep(false);setPrepQuestion('이 하루 급식 준비안의 누락과 먼저 확인할 일을 설명해줘.')}
  useEffect(()=>{if(prepQuestion&&view==='chat'&&!mobilePrep){assistant.current?.ask(prepQuestion,'');setPrepQuestion('')}},[prepQuestion,view,mobilePrep,research]);
  function ask(question:string) { setView('chat'); assistant.current?.ask(question, contextLot); setSidePanel(null); }
  function rememberQuestion(question:string) { setHistory(items => [question, ...items.filter(item => item !== question)].slice(0, 20)); }

  if (loading) return <div className="state-page"><LoaderCircle className="spin"/><h1>니즈푸드 제조 기록을 준비하고 있습니다.</h1></div>;
  if (error || !data) return <div className="state-page" role="alert"><CircleAlert/><h1>기록을 불러오지 못했습니다.</h1><p>{error}</p><button className="primary-button" onClick={load}>다시 연결</button></div>;

  return <div className={"needsfood-app"+(mobile?" mobile-chat-only":view==='prep'?" daily-mode":"")} style={mobile?{height:viewportHeight}:undefined}>
    <header className="app-header">
      <div className="brand"><span className="brand-mark"><Leaf size={22}/></span><div><strong>니즈푸드 에이전트</strong><small>하루 급식 준비 · V4</small></div></div>
      <div className="record-status"><span>{data.meta.demo_data ? '샘플 기록 기준' : '기록 기준일'}</span><strong>{data.meta.as_of}</strong></div>
      <div className="header-actions"><button className="mobile-panel-button" onClick={() => setSidePanel('library')}><Menu size={18}/>자료</button><button className="mobile-panel-button" onClick={() => setSidePanel('questions')}><Sparkles size={18}/>질문</button><button className="icon-button" aria-label="데이터 새로고침" onClick={load}><RefreshCw size={18}/></button><button className="settings-button" onClick={() => { setTokenDraft(token); setSettings(true); }}><Settings2 size={17}/>연결 설정</button></div>
    </header>

    {sidePanel && <button className="panel-backdrop" aria-label="패널 닫기" onClick={() => setSidePanel(null)}/>}
    <div className="workspace-grid">
      <aside className={`question-panel ${sidePanel === 'questions' ? 'mobile-open' : ''}`}>
        <div className="side-heading"><div><span>질문</span><h2>추천질문리스트</h2></div><button className="icon-button mobile-close" aria-label="질문 패널 닫기" onClick={() => setSidePanel(null)}><X size={18}/></button></div>
        <section className="recommend-section"><h3>보고서 리스트</h3><ol>{Object.values(reportTitles).map((title,i)=><li key={title}><button onClick={()=>{setContextLot('');setView('chat');assistant.current?.ask(title+' 만들어줘','');setSidePanel(null)}}><span>{i+1}</span>{title}</button></li>)}</ol></section><section className="history-section"><h3><History size={17}/>최근 질문 <span>{history.length}</span></h3>{history.length ? <div className="history-list">{history.map((question, index) => <button key={`${question}-${index}`} onClick={() => ask(question)}><span>{question}</span><ChevronRight size={15}/></button>)}</div> : <p className="empty-note">이 세션에서 질문하면 여기에 쌓입니다.</p>}</section>
        <section className="recommend-section"><h3><Sparkles size={17}/>추천 질문</h3><div className="recommend-tabs" role="tablist" aria-label="질문 예시 분류">{(['데이터 대시보드','지식베이스','복합질문'] as RecommendationTab[]).map(tab=><button key={tab} role="tab" aria-selected={recommendationTab===tab} className={recommendationTab===tab?'active':''} onClick={()=>setRecommendationTab(tab)}>{tab}</button>)}</div><ol>{recommendations.map((question, index) => <li key={question}><button onClick={() => ask(question)}><span>{String(index + 1).padStart(2, '0')}</span>{question}</button></li>)}</ol></section>
      </aside>
      <main className="conversation-panel"><nav className="work-tabs" aria-label="작업 화면">{([['prep','하루 급식 준비'],['chat','대화'],['studio','연구소'],['reports','보고서']] as const).map(([key,label])=><button key={key} aria-selected={view===key} onClick={()=>setView(key)}>{label}</button>)}</nav>{!mobile&&view==='prep'&&<div className="v3-workspace"><DailyPrep token={token} local={data.meta.local_dev_ai} onSettings={()=>{setTokenDraft(token);setSettings(true)}} onDiscuss={discussPrep}/></div>}{!mobile&&view==='studio'&&<div className="v3-workspace"><FoodStudio key={token} token={token} workspace={data} onResearch={setResearch} onSettings={()=>{setTokenDraft(token);setSettings(true)}}/></div>}{!mobile&&view==='reports'&&<div className="v3-workspace"><ReportPanel key={token} token={token}/></div>}<div className="chat-view" hidden={!mobile&&view!=='chat'}><Assistant onDailyPrep={openPrep} compact={mobile} research={research} onReset={()=>setResearch('')} active={mobile?!mobilePrep:view==='chat'} ref={assistant} data={data} token={token} user={null} lot={contextLot} onLot={setContextLot} onSettings={() => { setTokenDraft(token); setSettings(true); }} onSave={() => setSettings(true)} work={null} open={false} onClose={() => {}} onQuestion={rememberQuestion}/></div></main>

      <aside className={`library-panel ${sidePanel === 'library' ? 'mobile-open' : ''}`}>
        <div className="side-heading"><div><span>연결된 자료</span><h2>지식베이스 · DB</h2></div><button className="icon-button mobile-close" aria-label="자료 패널 닫기" onClick={() => setSidePanel(null)}><X size={18}/></button></div>
        <div className="library-tabs" role="tablist"><button role="tab" aria-selected={libraryTab === 'knowledge'} className={libraryTab === 'knowledge' ? 'active' : ''} onClick={() => setLibraryTab('knowledge')}><BookOpen size={17}/>지식베이스</button><button role="tab" aria-selected={libraryTab === 'data'} className={libraryTab === 'data' ? 'active' : ''} onClick={() => setLibraryTab('data')}><Database size={17}/>데이터허브</button></div>
        {libraryTab === 'knowledge' ? <><label className="side-search"><Search size={16}/><span className="sr-only">문서 검색</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="문서명 또는 공정 검색"/></label><p className="source-note">샘플 지식베이스 {documents.length}개 · 미승인 예시</p><div className="document-list">{filteredDocuments.map(document => <button key={document.document_id} onClick={() => setSelectedDocument(document)}><FileText size={18}/><span><strong>{document.title || cleanDocumentName(document.filename)}</strong><small>{document.status}</small></span><ChevronRight size={16}/></button>)}</div>{!filteredDocuments.length && <p className="empty-note">검색 결과가 없습니다. 다른 단어로 찾아보세요.</p>}</> : <><label className="table-picker">조회할 데이터<select value={selectedTable} onChange={event => setSelectedTable(event.target.value)}>{data.tables.map(table => <option key={table.table} value={table.table}>{table.label} ({table.count})</option>)}</select></label><p className="source-note">기록을 선택하면 {data.meta.wake.agent_name}에게 질문합니다</p><div className="data-preview"><div><Table2 size={18}/><strong>{activeTable?.label}</strong><span>{activeTable?.count ?? 0}건</span></div>{tableLoading && <p className="empty-note" role="status">기록을 불러오는 중입니다.</p>}{tableError && <p className="empty-note" role="alert">{tableError}</p>}{!tableLoading && !tableError && !rows.length && <p className="empty-note">등록된 기록이 없습니다.</p>}{rows.slice(0, 10).map((row, index) => <button key={index} onClick={() => ask(`${String(row.lot_id ?? row.batch_id ?? row.material_name ?? row.menu_name ?? row.item_name ?? row.name ?? activeTable?.label)} 기록을 확인해줘`)}><span>{String(row.lot_id ?? row.batch_id ?? row.material_name ?? row.menu_name ?? row.item_name ?? row.name ?? `기록 ${index + 1}`)}</span><ChevronRight size={15}/></button>)}</div></>}
      </aside>
    </div>

    {mobile&&mobilePrep&&<div className="prep-mobile-overlay"><DailyPrep token={token} local={data.meta.local_dev_ai} onSettings={()=>{setTokenDraft(token);setSettings(true)}} onDiscuss={discussPrep} onBack={()=>setMobilePrep(false)}/></div>}
    {selectedDocument && <Modal title={selectedDocument.title || cleanDocumentName(selectedDocument.filename)} onClose={() => setSelectedDocument(null)}><div className="document-meta"><code>{selectedDocument.document_id}</code><span>{selectedDocument.status}</span></div><pre className="document-content">{selectedDocument.content}</pre></Modal>}
    {settings && <Modal title="AI 연결 설정" onClose={() => setSettings(false)}><p className="settings-copy" role="status">{!data.meta.ai_configured ? '서버 AI 설정이 준비되지 않았습니다. 서버에 OpenAI API 키를 등록하고 재시작해야 합니다. 아래 접근 코드로는 API 키를 대신할 수 없습니다.' : data.meta.local_dev_ai ? '서버 AI 설정이 준비되어 있습니다. 이 기기에서는 접근 코드 없이 질문할 수 있습니다.' : '서버 AI 설정이 준비되어 있습니다. 관리자가 발급한 접근 코드를 입력해 주세요.'}</p>{data.meta.ai_configured && !data.meta.local_dev_ai && <label className="form-label">AI 접근 코드<input type="password" autoComplete="off" value={tokenDraft} onChange={event => setTokenDraft(event.target.value)}/></label>}<p role="status">{connectionResult}</p><button className="secondary-button" disabled={checking||!data.meta.ai_configured} onClick={async()=>{setChecking(true);setConnectionResult('서버 모델에 연결을 확인하고 있습니다…');try{const result=await request<{model:string}>('/connection/check',{method:'POST',headers:{Authorization:'Bearer '+(tokenDraft.trim()||token)}});setConnectionResult('연결 정상 · '+result.model)}catch(e){setConnectionResult((e as Error).message)}finally{setChecking(false)}}}>{checking?'연결 확인 중…':'API 연결 확인'}</button><div className="modal-actions"><button className="secondary-button" onClick={() => setSettings(false)}>닫기</button><button className="secondary-button" onClick={() => { setSettings(false); load(); }}>연결 상태 새로고침</button>{data.meta.ai_configured && !data.meta.local_dev_ai && <button className="primary-button" disabled={!tokenDraft.trim()} onClick={() => { const next = tokenDraft.trim(); setToken(next); sessionStorage.setItem('needsfood_access_token', next); setSettings(false); }}>연결 적용</button>}</div></Modal>}
  </div>;
}
