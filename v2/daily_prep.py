"""Daily meal preparation: deterministic sample planning, durable review work, exports."""
from datetime import date,datetime,timedelta
from decimal import Decimal,ROUND_HALF_UP
from io import BytesIO
import hashlib,json,secrets
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo
from fastapi import HTTPException,Request,Header
from fastapi.responses import Response
from pydantic import BaseModel,ConfigDict,Field,model_validator
from .reports import query
from .daily_prep_store import create_store,CONFLICT

NOTICE='가상 샘플 기반 검토용 준비안 · 승인 레시피·현재 사용가능 재고 미연결 · 발주·작업 배포는 외부 시스템에 실행되지 않습니다.'
TASKS=[('recipe','메뉴·배합 기준 검토','승인된 레시피, 수율, 알레르기 정보와 대조할 사항을 기록하세요.','영양사'),('stock','원료 재고 검토','사용기한·예약·보류 수량을 제외한 사용가능량의 확인 결과 또는 미확인을 기록하세요.','자재 담당'),('purchase','부족 원료 후속 조치','구매 검토 대상, 발주 필요 여부와 다음 담당자를 기록하세요. 실제 발주는 별도로 진행합니다.','구매 담당'),('production','조리 준비표 검토','메뉴별 식수와 승인 작업기준을 확인하고 배치 배분·설비 확인 사항을 기록하세요.','조리 책임자'),('packing','포장·납품 준비표 검토','사업장별 메뉴·수량·요청 도착시간과 인계할 내용을 기록하세요.','포장·배송 담당')]

def now():return datetime.now(ZoneInfo('Asia/Seoul')).isoformat()
class InputModel(BaseModel):
    model_config=ConfigDict(extra='forbid',str_strip_whitespace=True)
class MealLine(InputModel):
    site:str=Field(min_length=1,max_length=80)
    menu_code:str=Field(min_length=1,max_length=30)
    meals:int=Field(ge=1,le=100000,strict=True)
    delivery_time:str=Field(default='11:30',pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')
class PrepInput(InputModel):
    service_date:date
    kitchen:str=Field(min_length=1,max_length=80)
    owner:str=Field(min_length=1,max_length=80)
    lines:list[MealLine]=Field(min_length=1,max_length=30)
    note:str=Field(default='',max_length=1200)
    @model_validator(mode='after')
    def unique_lines(self):
        keys=[(l.site,l.menu_code,l.delivery_time) for l in self.lines]
        if len(keys)!=len(set(keys)):raise ValueError('같은 사업장·메뉴·도착시간은 한 줄로 합쳐 주세요.')
        if sum(l.meals for l in self.lines)>500000:raise ValueError('한 준비안은 50만 식 이내로 입력하세요.')
        return self
class CreateInput(PrepInput):
    request_id:UUID
class UpdateInput(CreateInput):
    version:int=Field(ge=1)
class ActionInput(InputModel):
    version:int=Field(ge=1)
    request_id:UUID
    action:Literal['start','complete','cancel','task']
    task_id:str|None=None
    done:bool=False
    assignee:str=Field(default='',max_length=80)
    note:str=Field(default='',max_length=1000)


def catalog(repo):
    menus=query(repo,'SELECT menu_code,menu_name FROM menus ORDER BY menu_code')
    recipes=query(repo,'SELECT menu_code,material_name,qty_per_meal,unit FROM recipe_costs ORDER BY menu_code,material_name')
    for menu in menus:menu['recipe_rows']=sum(r['menu_code']==menu['menu_code'] for r in recipes)
    return {'menus':menus,'notice':NOTICE,'source_date':'2026-09-03','suggested_date':(datetime.now(ZoneInfo('Asia/Seoul')).date()+timedelta(days=1)).isoformat(),'version':'4.0'}

def number(value):return float(value.quantize(Decimal('.001'),rounding=ROUND_HALF_UP))

def calculate(repo,body:PrepInput):
    menus={r['menu_code']:r for r in query(repo,'SELECT menu_code,menu_name FROM menus')}
    recipes=query(repo,'SELECT * FROM recipe_costs ORDER BY menu_code,material_name')
    stock=query(repo,'SELECT * FROM inventory')
    totals={};packing=[]
    for line in body.lines:
        if line.menu_code not in menus:raise HTTPException(422,'등록되지 않은 메뉴입니다.')
        totals[line.menu_code]=totals.get(line.menu_code,0)+line.meals
        packing.append({**line.model_dump(),'menu_name':menus[line.menu_code]['menu_name']})
    materials={};production=[];issues=[]
    for code,meals in totals.items():
        rows=[r for r in recipes if r['menu_code']==code]
        production.append({'menu_code':code,'menu_name':menus[code]['menu_name'],'meals':meals,'recipe_status':'샘플 원가표 기준' if rows else '배합 자료 없음'})
        if not rows:issues.append({'kind':'missing_recipe','text':menus[code]['menu_name']+'의 원료 사용량 자료가 없어 계산에서 제외했습니다. 전체 소요량이 아닙니다.'})
        for r in rows:
            qty=Decimal(str(r['qty_per_meal']))
            if not qty.is_finite() or qty<=0:raise HTTPException(422,'원료 기준량이 올바르지 않습니다. 원본을 확인하세요.')
            key=(r['material_name'],r['unit'])
            m=materials.setdefault(key,{'name':r['material_name'],'unit':r['unit'],'amount':Decimal(0),'basis':[]})
            m['amount']+=qty*meals
            m['basis'].append({'menu_name':menus[code]['menu_name'],'meals':meals,'per_meal':float(qty),'amount':number(qty*meals)})
    for (name,unit),m in materials.items():
        candidates=[s for s in stock if s['material_name']==name and s['unit']==unit]
        s=candidates[0] if len(candidates)==1 else None
        expired=bool(s and s['expiry_date'] and s['expiry_date']<body.service_date.isoformat())
        m.update(required=number(m.pop('amount')),stock_quantity=s['quantity'] if s else None,stock_at=s['updated_at'] if s else None,expiry_date=s['expiry_date'] if s else None,reference_gap=None,availability='미확인')
        if s and not expired:m['reference_gap']=number(max(Decimal(str(m['required']))-Decimal(str(s['quantity'])),Decimal(0)))
        if not s:issues.append({'kind':'missing_stock','text':name+'의 같은 단위 재고를 확인할 수 없습니다.'})
        if expired:issues.append({'kind':'expired','text':name+'의 샘플 사용기한이 급식일보다 이전입니다. 사용가능량·부족량은 미확인입니다.'})
        if m['reference_gap'] and m['reference_gap']>0:issues.append({'kind':'gap','text':f"{name}의 샘플 재고 대비 참고 부족량 {m['reference_gap']:g} {unit}. 실제 발주량은 재확인이 필요합니다."})
    return {'total_meals':sum(totals.values()),'site_count':len({l.site for l in body.lines}),'menu_count':len(totals),'production':production,'packing':packing,'materials':list(materials.values()),'issues':issues,'source_date':'2026-09-03','calculation':'샘플 원가표의 1식당 사용량 × 계획 식수. 추가 수율·손실률 미적용. 결과는 소수 셋째 자리 반올림. 서로 다른 단위는 합산하지 않습니다.','notice':NOTICE,'calculated_at':now()}

def content(body):return PrepInput.model_validate(body.model_dump(include=set(PrepInput.model_fields))).model_dump(mode='json')
def digest(data):return hashlib.sha256(json.dumps(data,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
def summary(p):return {k:p[k] for k in ('id','version','status','created_at','updated_at')}|{'service_date':p['input']['service_date'],'kitchen':p['input']['kitchen'],'owner':p['input']['owner'],'total_meals':p['result']['total_meals'],'done':sum(t['done'] for t in p['tasks']),'task_count':len(p['tasks'])}

def new_plan(repo,body):
    data=content(body);stamp=now()
    return {'id':str(body.request_id),'version':1,'status':'prepared','input':data,'result':calculate(repo,PrepInput(**data)),'tasks':[{'id':key,'title':title,'description':description,'role':role,'assignee':'','done':False,'note':'','checked_at':None} for key,title,description,role in TASKS],'created_at':stamp,'updated_at':stamp,'create_hash':digest(data),'receipts':{},'events':[{'at':stamp,'action':'준비안 생성','version':1,'text':f"{sum(l.meals for l in body.lines)}식 · 검토용"}]}

def save_change(store,old,new,body,description):
    request_id=str(body.request_id);payload_hash=digest(body.model_dump(mode='json'))
    new['version']=old['version']+1;new['updated_at']=now()
    new['receipts']={**old.get('receipts',{}),request_id:payload_hash}
    new['receipts']=dict(list(new['receipts'].items())[-100:])
    new['events']=(old['events']+[{'at':now(),'action':description,'version':new['version'],'text':getattr(body,'note','')}])[-100:]
    try:store.put(new,old['version'])
    except HTTPException as exc:
        current=store.get(old['id'])
        if exc.status_code==409 and current and current.get('receipts',{}).get(request_id)==payload_hash:return current
        raise
    return new

def check_change(store,identifier,body):
    old=store.get(identifier)
    if old is None:raise HTTPException(404,'준비안을 찾을 수 없습니다.')
    previous=old.get('receipts',{}).get(str(body.request_id))
    if previous:
        if previous!=digest(body.model_dump(mode='json')):raise HTTPException(409,'같은 요청 번호에 다른 변경을 보낼 수 없습니다.')
        return old,True
    if old['version']!=body.version:raise HTTPException(409,CONFLICT)
    if old['status']=='cancelled':raise HTTPException(409,'취소된 준비안은 변경할 수 없습니다.')
    return old,False


def export(plan):
    from openpyxl import Workbook
    from openpyxl.styles import Font,PatternFill,Alignment
    wb=Workbook();wb.remove(wb.active)
    data=plan['result'];source=plan['input']
    sheets=[('준비 요약',[['준비안 ID',plan['id']],['버전',plan['version']],['상태',plan['status']],['급식일',source['service_date']],['조리장',source['kitchen']],['담당자',source['owner']],['총 식수',data['total_meals']],['입력 메모',source['note']],['원본 자료 기준일',data['source_date']],['계산 방식',data['calculation']]]),('원료 소요량',[['원료','소요량','단위','샘플 재고','참고 부족량','사용가능량','사용기한','재고 기록시각']]+[[m['name'],m['required'],m['unit'],m['stock_quantity'],m['reference_gap'],m['availability'],m['expiry_date'],m['stock_at']] for m in data['materials']]),('조리 준비표',[['메뉴','계획 식수','기준 상태']]+[[r['menu_name'],r['meals'],r['recipe_status']] for r in data['production']]),('포장 납품 준비표',[['사업장','메뉴','식수','요청 도착시간']]+[[r['site'],r['menu_name'],r['meals'],r['delivery_time']] for r in data['packing']]),('구매 검토표',[['원료','소요량','단위','참고 부족량','확인 사항']]+[[m['name'],m['required'],m['unit'],m['reference_gap'],'사용가능 재고·공급사·단가 확인 필요 / 발주 미실행'] for m in data['materials'] if m['reference_gap'] is None or m['reference_gap']>0]),('확인 기록',[['업무','담당자','검토 기록 완료','내용','기록시각']]+[[t['title'],t['assignee'],'예' if t['done'] else '아니오',t['note'],t['checked_at']] for t in plan['tasks']]),('변경 이력',[['시각','버전','작업','내용']]+[[e['at'],e['version'],e['action'],e['text']] for e in plan['events']]),('확인 필요',[['종류','내용']]+[[i['kind'],i['text']] for i in data['issues']])]
    for title,rows in sheets:
        ws=wb.create_sheet(title);ws.append([NOTICE]);ws.append(['준비안',plan['id'],'버전',plan['version']]);ws.append([])
        for row in rows:ws.append(row)
        for row in ws:
            for cell in row:
                if isinstance(cell.value,str):cell.data_type='s'
                cell.alignment=Alignment(wrap_text=True,vertical='top')
        for c in ws[4]:c.font=Font(bold=True,color='FFFFFF');c.fill=PatternFill('solid',fgColor='234C39')
        for col in 'ABCDEFGH':ws.column_dimensions[col].width=25
        ws.column_dimensions['A'].width=35;ws.freeze_panes='A5'
    buffer=BytesIO();wb.save(buffer);return buffer.getvalue()


def install(app):
    def authorize(request,authorization):
        import os
        expected=os.getenv('COCKPIT_ACCESS_TOKEN','')
        local=request.client and request.client.host in {'127.0.0.1','::1','testclient'} and request.url.hostname in {'127.0.0.1','localhost','testserver'}
        if local:return
        if not expected or not secrets.compare_digest(authorization or '', 'Bearer '+expected):raise HTTPException(401,'준비안을 저장·조회하려면 연결 설정에서 접근 코드를 입력해 주세요.')
    def store(request):return request.app.state.prep_store
    @app.get('/api/prep/catalog')
    def get_catalog(request:Request):
        local=bool(request.client and request.client.host in {'127.0.0.1','::1','testclient'} and request.url.hostname in {'127.0.0.1','localhost','testserver'})
        return {**catalog(request.app.state.repo),'local_access':local}
    @app.get('/api/prep/plans')
    def list_plans(request:Request,authorization:str|None=Header(default=None)):
        authorize(request,authorization)
        return sorted([summary(p) for p in store(request).list()],key=lambda p:p['updated_at'],reverse=True)
    @app.post('/api/prep/plans')
    def create(body:CreateInput,request:Request,authorization:str|None=Header(default=None)):
        authorize(request,authorization);db=store(request);identifier=str(body.request_id)
        existing=db.get(identifier)
        if existing:
            if existing['create_hash']!=digest(content(body)):raise HTTPException(409,'같은 요청 번호로 다른 준비안을 만들 수 없습니다.')
            return existing
        plan=new_plan(request.app.state.repo,body)
        try:db.put(plan)
        except HTTPException as exc:
            existing=db.get(identifier)
            if exc.status_code==409 and existing and existing['create_hash']==plan['create_hash']:return existing
            raise
        return plan
    @app.get('/api/prep/plans/{identifier}')
    def get(identifier:UUID,request:Request,authorization:str|None=Header(default=None)):
        authorize(request,authorization);plan=store(request).get(str(identifier))
        if not plan:raise HTTPException(404,'준비안을 찾을 수 없습니다.')
        return plan
    @app.put('/api/prep/plans/{identifier}')
    def update(identifier:UUID,body:UpdateInput,request:Request,authorization:str|None=Header(default=None)):
        authorize(request,authorization);db=store(request);old,repeated=check_change(db,str(identifier),body)
        if repeated:return old
        new=new_plan(request.app.state.repo,body);new.update(id=old['id'],created_at=old['created_at'],create_hash=old['create_hash'])
        return save_change(db,old,new,body,f"식수·조건 갱신 {old['result']['total_meals']} → {new['result']['total_meals']}식 / 검토 기록 재확인 필요")
    @app.post('/api/prep/plans/{identifier}/actions')
    def action(identifier:UUID,body:ActionInput,request:Request,authorization:str|None=Header(default=None)):
        authorize(request,authorization);db=store(request);old,repeated=check_change(db,str(identifier),body)
        if repeated:return old
        new=json.loads(json.dumps(old))
        labels={'start':'검토 시작','complete':'검토 기록 완료','cancel':'준비안 취소','task':'확인 기록 변경'}
        if body.action=='start':
            if old['status']!='prepared':raise HTTPException(409,'준비된 초안에서 검토를 시작해 주세요.')
            new['status']='reviewing'
        elif body.action=='complete':
            if old['status']!='reviewing' or not all(t['done'] for t in old['tasks']):raise HTTPException(409,'모든 업무의 담당자와 검토 내용을 기록해 주세요.')
            new['status']='reviewed'
        elif body.action=='cancel':new['status']='cancelled'
        else:
            if old['status']!='reviewing':raise HTTPException(409,'검토를 시작한 뒤 확인 기록을 남겨 주세요.')
            task=next((t for t in new['tasks'] if t['id']==body.task_id),None)
            if not task:raise HTTPException(422,'확인 업무를 찾을 수 없습니다.')
            if body.done and (not body.assignee or not body.note):raise HTTPException(422,'담당자와 확인 결과 또는 미확인 사항을 함께 기록해 주세요.')
            task.update(assignee=body.assignee,note=body.note,done=body.done,checked_at=now() if body.done else None)
            labels['task']=task['title']+(' 기록 완료' if body.done else ' 기록 수정')
        return save_change(db,old,new,body,labels[body.action])
    @app.get('/api/prep/plans/{identifier}/xlsx')
    def download(identifier:UUID,request:Request,authorization:str|None=Header(default=None)):
        plan=get(identifier,request,authorization)
        return Response(export(plan),media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',headers={'Content-Disposition':f'attachment; filename="daily-prep-{plan["input"]["service_date"]}-v{plan["version"]}.xlsx"'})
