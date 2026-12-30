"""Read an iteration into a private, minimal UI snapshot. Never write to Meegle."""
import hashlib
import datetime as dt
import json
import os
import re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import sys
import tempfile
import time
import threading

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'spikes' / 'discovery'))
import meegle as api

gate = threading.Lock()
last = 0
raw_call = api.call
def paced(*args, **kwargs):
    global last
    with gate:
        time.sleep(max(0, last + .34 - time.monotonic()))
        last = time.monotonic()
    return raw_call(*args, **kwargs)
api.call = paced

def atom(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(f.name, path)

def choose(cycles, day):
    current = [pair for (start, end), pair in cycles if start <= day <= end]
    past = [(end, pair) for (_, end), pair in cycles if end < day]
    targets = current or [pair for end, pair in past if end == max(d for d,_ in past)]
    if len(targets) != 1:
        raise ValueError("ambiguous")
    return targets[0]

def date(field):
    return (field or {}).get('iso_time','')[:10]

def textname(user):
    s = user.get('name') or ''
    return s.split()[-1] if s and '\u4e00' <= s[-1] <= '\u9fff' else s

def app_names(*values):
    # Keep exact service labels only, never URLs, arbitrary configuration values or user objects.
    result=[]
    for v in values:
        for label in (v if isinstance(v,list) else [v]):
            if isinstance(label,dict):
                label=label.get('name')
            if isinstance(label,str):
                for name in re.split(r'[，、,\n]',label):
                    name=name.strip()
                    if (re.fullmatch('[a-z][a-z0-9._-]{2,47}',name) and
                            not re.search('token|secret|password|credential|[a-z0-9]{28}',name)
                            and name not in ('true','false','none','null','unknown')):
                        result.append(name)
    return list(dict.fromkeys(result))[:24]


def read():
    auth = api.call('auth','status')
    if not auth.get('authenticated'):
        raise PermissionError()
    me = str(api.call('user','me')['user_key'])
    pairs, _ = api.my_stories()
    with ThreadPoolExecutor(3) as pool:
        links = [v for vs in pool.map(api.candidates, pairs) for v in vs]
        keys = {s:api.period_key(s) for s in {x[0] for x in links}}
        cycles = list(pool.map(lambda pair:api.cycle(pair, keys),sorted({x[:2] for x in links})))
        space, sid = choose(cycles, dt.date.today())
        period = next(d for d,p in cycles if p == (space,sid))
        scope = api.members(space,sid,False)
        mine = api.members(space,sid,True)
        seeds = {i for s,c,i in links if (s,c)==(space,sid)}
        if not seeds <= scope or not mine <= scope or not mine & seeds:
            raise ValueError("scope")
        sprint = api.get(space,sid,[keys[space]])['work_item_attribute']
        fields = {'planning_sprint'}
        for i in range(1,101):
            page = api.call('workitem','meta-fields',work_item_type='story',project_key=space,page_num=i)
            fields.update(x['field_key'] for x in page['list'] if x['field_name'] in
                          ('上线时间','实际上线时间','应用','发布应用','上线前执行','运营配置','PRD链接','BRD链接'))
            if not page['pagination']['has_more']:
                break
        def item(ident):
            d = api.get(space,ident,sorted(fields))
            a = d['work_item_attribute']
            v = {x['name']:x.get('value') for x in d.get('work_item_fields',[])}
            if str(a['work_item_id']) != ident or a['owned_project']['key'] != space or not any(
                    str(s['id']) == sid for s in v.get('关联迭代') or []):
                raise ValueError("stale")
            people = {me:'我'}
            def who(user):
                k = str(user.get('key') or user.get('user_key') or '')
                if k and textname(user):
                    people.setdefault(k,textname(user))
                return people.get(k,'待核实')
            roles = [[r['name'],[who(u) for u in r['members']]] for r in a.get('role_members') or [] if r.get('members')]
            current = [[n['name'],[who(u) for u in n.get('owners') or []]] for n in d.get('work_item_current_node') or []]
            stages,tasks,docs=[],[],{}
            applications=[v.get('应用'),v.get('发布应用')]
            config=bool(v.get('上线前执行') or v.get('运营配置'))
            for label in ('PRD','BRD'):
                url=v.get(label+'链接')
                if isinstance(url,str) and re.fullmatch(r'https://[A-Za-z0-9-]+\.feishu\.cn/(docx|wiki)/[A-Za-z0-9]+',url):
                    docs[label]=url
            if ident in mine and a.get('work_item_mod')=='节点流':
                for page in range(1,101):
                    nodes = api.call('workflow','get-node',project_key=space,work_item_id=ident,need_sub_task='true',page_num=page)
                    for n in nodes['list'] or []:
                        name = n['basic']['name']
                        for f in n.get('form_items') or []:
                            value=f.get('value')
                            if f.get('field_name') in ('应用','发布应用'):
                                applications.append(value)
                            elif f.get('field_name') in ('上线前执行','运营配置'):
                                config |= bool(value)
                            if (f.get('field_name') in ('PRD链接','BRD链接') and isinstance(value,str)
                                and re.fullmatch(r'https://[A-Za-z0-9-]+\.feishu\.cn/(docx|wiki)/[A-Za-z0-9]+',value)):
                                label=f['field_name'][:3]
                                if label in docs and docs[label]!=value:
                                    docs[label+'节点']=value
                                else:
                                    docs[label]=value
                        owners = [who(u) for u in (n.get('assignees') or {}).get('owners') or []]
                        stages.append([name,n['basic']['status'],owners])
                        for t in n.get('sub_tasks') or []:
                            try:
                                users = json.loads(t['owner']) if isinstance(t['owner'],str) else t['owner']
                                names = [people.get(str(u['username']),'待核实') for u in users]
                            except (ValueError,KeyError,TypeError):
                                names = []
                            tasks.append(dict(name=t['sub_task_name'],owners=names,done=t['is_finished'] is True,stage=name))
                    if not nodes['pagination']['has_more']:
                        break
            return dict(id=ident,title=a['work_item_name'],status=a['work_item_status']['name'],
                        plan=date(v.get('上线时间')),actual=date(v.get('实际上线时间')),roles=roles,
                        current=current,stages=stages,tasks=tasks,docs=docs,mine=ident in mine,todo=ident in seeds,
                        app=any(applications),apps=app_names(*applications),config=config)
        items=list(pool.map(item,sorted(scope)))
        items.sort(key=lambda i:(not any('我' in t['owners'] and not t['done'] for t in i['tasks']),not i['todo'],not i['mine'],i['plan'] or '9999'))
        account=hashlib.sha256((auth['host']+'|'+me+'|'+space).encode()).hexdigest()[:24]
        return dict(account=account,sprint=sprint['work_item_name'],period=[str(v) for v in period],
                    updated=dt.datetime.now().astimezone().isoformat(timespec='minutes'),items=items)

if __name__=='__main__':
    try:
        data=read()
        atom(Path(sys.argv[1]),data)
        print('ok',len(data['items']),sum(x['mine'] for x in data['items']))
    except Exception as e:
        print(type(e).__name__,e.__traceback__.tb_lineno)
        sys.exit(1)
