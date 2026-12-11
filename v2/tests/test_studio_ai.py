import json
from types import SimpleNamespace
import pytest
from fastapi.testclient import TestClient
from v2.api import create_app
from v2.compat import NeedsFoodV2Repository
from v2.studio import StudioRequest, build_studio

class FakeAI:
    def __init__(self, mode, invalid=False): self.mode=mode; self.invalid=invalid; self.requests=[]
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def with_options(self,**kwargs): return self
    @property
    def responses(self): return self
    def create(self,**kwargs):
        data=json.loads(kwargs['input']); self.requests.append(data)
        assert data['format']=='json'
        assert data['evidence'] and all('records' in f for f in data['evidence'])
        assert '식' in kwargs['instructions']
        cards=[{'kind':'creative','title':f'개선 {i}','text':'검증할 창작 초안','evidence_ids':[]} for i in range(3)] if self.mode=='ideas' else [{'kind':'analysis','title':'기록 해석','text':'샘플 자료의 확인 항목','evidence_ids':['E999' if self.invalid else 'E1']},{'kind':'unknown','title':'추가 확인','text':'담당자 검토 필요','evidence_ids':[]}]
        return SimpleNamespace(output_text=json.dumps({'summary':'가상 샘플 요약입니다.','speech':'확인할 내용을 정리했습니다.','cards':cards}))

@pytest.mark.parametrize('mode',['detective','ideas','journey','briefing'])
def test_every_studio_mode_calls_ai(tmp_path,monkeypatch,mode):
    fake=FakeAI(mode)
    monkeypatch.setenv('OPENAI_API_KEY','test-key');monkeypatch.setenv('COCKPIT_ACCESS_TOKEN','test-code')
    monkeypatch.setenv('V2_LOCAL_AI_NO_TOKEN','0')
    monkeypatch.setattr('openai.OpenAI',lambda **kw:fake)
    with TestClient(create_app(NeedsFoodV2Repository(tmp_path/'demo.db')),base_url='https://needsfood.example') as c:
        body={'mode':mode,'lot_id':'B-20260903-M001-01','use_ai':True}
        assert c.post('/api/studio',json=body).status_code==401
        r=c.post('/api/studio',json=body,headers={'Authorization':'Bearer test-code'})
        assert r.status_code==200,r.text
        result=r.json();assert result['generation']=='ai' and result['summary']
        assert len(fake.requests)==1
        if mode!='ideas':assert any(x['kind']=='fact' for x in result['cards'])
        assert '샘플' in result['source_notice']

def test_invalid_ai_evidence_rejected(tmp_path):
    repo=NeedsFoodV2Repository(tmp_path/'demo.db')
    with pytest.raises(ValueError,match='근거 연결'):
        build_studio(repo,StudioRequest(mode='briefing'),FakeAI('briefing',True),'test')
