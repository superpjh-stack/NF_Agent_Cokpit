"""Versioned preparation snapshots. No writes to manufacturing source records."""
import json
import os
from fastapi import HTTPException

CONFLICT='다른 변경이 먼저 저장됐습니다. 최신 준비안을 다시 불러와 주세요.'

class SQLitePrepStore:
    def __init__(self, repo):
        self.repo=repo
        with repo._connect() as db:
            db.execute('CREATE TABLE IF NOT EXISTS v4_daily_prep (id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL)')

    def get(self, identifier):
        with self.repo._connect() as db:
            row=db.execute('SELECT body FROM v4_daily_prep WHERE id=?',(identifier,)).fetchone()
        return json.loads(row['body']) if row else None

    def list(self):
        with self.repo._connect() as db:
            rows=db.execute("SELECT body FROM v4_daily_prep ORDER BY json_extract(body,'$.updated_at') DESC LIMIT 100").fetchall()
        return [json.loads(r['body']) for r in rows]

    def put(self, plan, expected=None):
        body=json.dumps(plan,ensure_ascii=False)
        with self.repo._connect() as db:
            if expected is None:
                count=db.execute('INSERT OR IGNORE INTO v4_daily_prep VALUES (?,?,?)',(plan['id'],plan['version'],body)).rowcount
            else:
                count=db.execute('UPDATE v4_daily_prep SET version=?,body=? WHERE id=? AND version=?',(plan['version'],body,plan['id'],expected)).rowcount
        if not count:raise HTTPException(409,CONFLICT)

class DynamoPrepStore:
    def __init__(self, name):
        import boto3
        from botocore.config import Config
        self.table=boto3.resource('dynamodb',region_name=os.getenv('AWS_REGION','ap-northeast-2'),config=Config(connect_timeout=3,read_timeout=8,retries={'max_attempts':2})).Table(name)

    def get(self, identifier):
        item=self.table.get_item(Key={'workspace':'needsfood','id':identifier},ConsistentRead=True).get('Item')
        return json.loads(item['body']) if item else None

    def list(self):
        from boto3.dynamodb.conditions import Key
        result=self.table.query(KeyConditionExpression=Key('workspace').eq('needsfood'),ScanIndexForward=False,Limit=100,ConsistentRead=True)
        plans=[json.loads(item['body']) for item in result['Items']]
        while result.get('LastEvaluatedKey'):
            result=self.table.query(KeyConditionExpression=Key('workspace').eq('needsfood'),ScanIndexForward=False,Limit=100,ConsistentRead=True,ExclusiveStartKey=result['LastEvaluatedKey'])
            plans.extend(json.loads(item['body']) for item in result['Items'])
        return sorted(plans,key=lambda p:p['updated_at'],reverse=True)[:100]

    def put(self, plan, expected=None):
        from botocore.exceptions import ClientError
        body=json.dumps(plan,ensure_ascii=False)
        if len(body.encode())>300_000:raise HTTPException(422,'준비안 기록이 너무 큽니다. 새 준비안을 만들어 주세요.')
        kwargs={'ConditionExpression':'attribute_not_exists(id)'} if expected is None else {'ConditionExpression':'revision = :revision','ExpressionAttributeValues':{':revision':expected}}
        try:self.table.put_item(Item={'workspace':'needsfood','id':plan['id'],'revision':plan['version'],'body':body},**kwargs)
        except ClientError as exc:
            if exc.response['Error']['Code']=='ConditionalCheckFailedException':raise HTTPException(409,CONFLICT) from exc
            raise


def create_store(repo):
    table=os.getenv('NEEDSFOOD_PREP_TABLE')
    return DynamoPrepStore(table) if table else SQLitePrepStore(repo)
