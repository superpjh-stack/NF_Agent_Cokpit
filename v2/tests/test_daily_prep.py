from io import BytesIO
from uuid import uuid4
import json
import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from v2.api import create_app
from v2.compat import NeedsFoodV2Repository
from v2.daily_prep import PrepInput,calculate

@pytest.fixture
def client(tmp_path,monkeypatch):
    monkeypatch.delenv('NEEDSFOOD_PREP_TABLE',raising=False)
    monkeypatch.setenv('COCKPIT_ACCESS_TOKEN','prep-test-code')
    monkeypatch.setenv('V2_REQUIRE_LOGIN','0')
    with TestClient(create_app(NeedsFoodV2Repository(tmp_path/'prep.db'))) as c:yield c

def body(**changes):
    return {'request_id':str(uuid4()),'service_date':'2026-09-04','kitchen':'중앙 조리장','owner':'준비 담당','lines':[{'site':'A사업장','menu_code':'M001','meals':100,'delivery_time':'11:20'},{'site':'B사업장','menu_code':'M002','meals':200,'delivery_time':'11:30'}],'note':'검토용',**changes}
def create(client,data=None):
    r=client.post('/api/prep/plans',json=data or body());assert r.status_code==200,r.text;return r.json()
def act(client,p,action,**extra):
    return client.post(f'/api/prep/plans/{p["id"]}/actions',json={'version':p['version'],'request_id':str(uuid4()),'action':action,**extra})

def test_requirements_aggregate_same_material_and_preserve_sources(client):
    p=create(client);r=p['result'];assert r['total_meals']==300 and r['site_count']==2
    mats={x['name']:x for x in r['materials']}
    assert mats['쌀']['required']==54 and len(mats['쌀']['basis'])==2
    assert mats['닭고기']['required']==18 and mats['미역']['required']==1
    assert mats['소고기']['stock_quantity'] is None and mats['소고기']['reference_gap'] is None
    assert all(x['availability']=='미확인' for x in r['materials'])
    assert sum(x['meals'] for x in r['packing'])==r['total_meals']
    assert sum(x['meals'] for x in r['production'])==r['total_meals']
    assert len(p['tasks'])==5 and p['status']=='prepared'

def test_expired_stock_never_available_and_missing_recipe_is_explicit(client):
    p=create(client,body(service_date='2027-01-01',lines=[{'site':'A','menu_code':'M002','meals':5000},{'site':'B','menu_code':'M003','meals':100}]))
    assert any(i['kind']=='missing_recipe' for i in p['result']['issues'])
    assert all(m['reference_gap'] is None for m in p['result']['materials'])
    assert all(m['availability']=='미확인' for m in p['result']['materials'])

def test_unit_mismatch_not_used_for_stock(client):
    with client.app.state.repo._connect() as db:db.execute("UPDATE inventory SET unit='L' WHERE material_name='쌀'")
    p=create(client);rice=next(m for m in p['result']['materials'] if m['name']=='쌀')
    assert rice['unit']=='kg' and rice['stock_quantity'] is None

def test_create_idempotency_and_conflicting_payload(client):
    data=body();first=create(client,data);second=create(client,data)
    assert first['id']==second['id'] and first['version']==second['version']==1
    assert len(client.get('/api/prep/plans').json())==1
    data['owner']='변경';assert client.post('/api/prep/plans',json=data).status_code==409

def test_review_flow_requires_records_and_resets_after_meal_change(client):
    p=create(client)
    assert act(client,p,'complete').status_code==409
    assert act(client,p,'task',task_id='stock',done=True,assignee='자재',note='검토').status_code==409
    p=act(client,p,'start').json()
    assert act(client,p,'task',task_id='stock',done=True).status_code==422
    for t in p['tasks']:
        r=act(client,p,'task',task_id=t['id'],done=True,assignee='검토 담당',note='샘플 확인. 실제 자료 담당자 확인 필요.')
        assert r.status_code==200,r.text;p=r.json()
    p=act(client,p,'complete').json();assert p['status']=='reviewed'
    update={**p['input'],'version':p['version'],'request_id':str(uuid4())};update['lines'][0]['meals']=180
    r=client.put('/api/prep/plans/'+p['id'],json=update);assert r.status_code==200
    updated=r.json();assert updated['status']=='prepared' and not any(t['done'] for t in updated['tasks'])
    assert updated['result']['total_meals']==380 and len(updated['events'])==len(p['events'])+1
    assert next(m for m in updated['result']['materials'] if m['name']=='쌀')['required']==68.4
    assert client.put('/api/prep/plans/'+p['id'],json=update).json()['version']==updated['version']
    update['request_id']=str(uuid4());assert client.put('/api/prep/plans/'+p['id'],json=update).status_code==409

def test_action_idempotency_cancel_and_stale_version(client):
    p=create(client);payload={'version':1,'request_id':str(uuid4()),'action':'start'}
    url='/api/prep/plans/'+p['id']+'/actions'
    r=client.post(url,json=payload);assert r.status_code==200
    assert client.post(url,json=payload).json()['version']==2
    payload['action']='cancel';assert client.post(url,json=payload).status_code==409
    assert act(client,p,'cancel').status_code==409
    cancelled=act(client,r.json(),'cancel').json();assert cancelled['status']=='cancelled'
    assert act(client,cancelled,'start').status_code==409

def test_export_has_saved_version_and_formula_injection_is_text(client):
    p=create(client,body(kitchen='=HYPERLINK("https://example.com")'))
    with client.app.state.repo._connect() as db:db.execute('UPDATE recipe_costs SET qty_per_meal=999')
    r=client.get('/api/prep/plans/'+p['id']+'/xlsx');assert r.status_code==200
    wb=load_workbook(BytesIO(r.content));assert len(wb.sheetnames)==8
    assert all(cell.data_type!='f' for ws in wb for row in ws for cell in row)
    rows=list(wb['원료 소요량'].values);assert any(row[0]=='쌀' and row[1]==54 for row in rows)
    assert '미연결' in wb['조리 준비표']['A1'].value

def test_auth_and_same_origin(client):
    remote=TestClient(client.app,base_url='https://needsfood.example')
    assert remote.get('/api/prep/catalog').status_code==200
    assert remote.get('/api/prep/plans').status_code==401
    headers={'Authorization':'Bearer prep-test-code','Origin':'https://needsfood.example'}
    assert remote.post('/api/prep/plans',json=body(),headers=headers).status_code==200
    headers['Origin']='https://attacker.example'
    assert remote.post('/api/prep/plans',json=body(),headers=headers).status_code==403

@pytest.mark.parametrize('lines',[[{'site':'A','menu_code':'M001','meals':0}],[{'site':' ','menu_code':'M001','meals':10}],[{'site':'A','menu_code':'M001','meals':1.5}],[{'site':'A','menu_code':'M999','meals':10}],[{'site':'A','menu_code':'M001','meals':10,'delivery_time':'25:00'}],[{'site':'A','menu_code':'M001','meals':10}]*2])
def test_invalid_inputs_rejected(client,lines):
    assert client.post('/api/prep/plans',json=body(lines=lines)).status_code==422

def test_persisted_work_reopens_with_new_app(tmp_path,monkeypatch):
    monkeypatch.delenv('NEEDSFOOD_PREP_TABLE',raising=False)
    path=tmp_path/'persistent.db'
    with TestClient(create_app(NeedsFoodV2Repository(path))) as c:p=create(c)
    with TestClient(create_app(NeedsFoodV2Repository(path))) as c:
        assert c.get('/api/prep/plans/'+p['id']).json()['result']==p['result']

def test_dynamo_conditional_update_and_conflict(monkeypatch):
    import boto3
    from botocore.stub import Stubber
    from v2.daily_prep_store import DynamoPrepStore
    resource=boto3.resource('dynamodb',region_name='ap-northeast-2',aws_access_key_id='test',aws_secret_access_key='test')
    monkeypatch.setattr(boto3,'resource',lambda *a,**k:resource)
    store=DynamoPrepStore('prep-test-table')
    plan={'id':'plan-one','version':2,'updated_at':'2026-12-12'}
    stub=Stubber(resource.meta.client)
    params={'TableName':'prep-test-table','Item':{'workspace':'needsfood','id':'plan-one','revision':2,'body':json.dumps(plan,ensure_ascii=False)},'ConditionExpression':'revision = :revision','ExpressionAttributeValues':{':revision':1}}
    stub.add_response('put_item',{},params)
    stub.add_client_error('put_item',service_error_code='ConditionalCheckFailedException',expected_params=params)
    with stub:
        store.put(plan,1)
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as exc:store.put(plan,1)
        assert exc.value.status_code==409
        stub.assert_no_pending_responses()
