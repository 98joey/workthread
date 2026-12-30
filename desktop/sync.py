"""Read concurrent iterations into a private, minimal UI snapshot. Never write to Meegle."""
import hashlib
import datetime as dt
import json
import os
import re
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import sys
import tempfile

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'spikes' / 'discovery'))
import meegle as api

def atom(path, data):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(f.name, path)

def date(field):
    value = (field or {}).get('iso_time', '')
    if not isinstance(value, str):
        raise ValueError("invalid date")
    return value[:10]

def textname(user):
    s = user.get('name')
    if not isinstance(s, str) or s in (user.get('key'), user.get('user_key'), user.get('username')):
        return ''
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


def story_fields(space):
    fields = {'planning_sprint'}
    for i in range(1, 101):
        page = api.call('workitem','meta-fields',work_item_type='story',project_key=space,page_num=i)
        fields.update(x['field_key'] for x in page['list'] if x['field_name'] in
                      ('上线时间','实际上线时间','应用','发布应用','上线前执行','运营配置','PRD链接','BRD链接'))
        if not page['pagination']['has_more']:
            return sorted(fields)
    raise ValueError("incomplete story metadata")


def detail(pair, fields):
    space, ident = pair
    data = api.get(space, ident, fields[space])
    attr = data['work_item_attribute']
    if str(attr['work_item_id']) != ident or attr['owned_project']['key'] != space:
        raise ValueError("wrong story")
    rows = data.get('work_item_fields') or []
    linked = next((x for x in rows if x.get('key') == 'planning_sprint'), None)
    if linked is None:
        linked = next(x for x in rows if x['name'] == '关联迭代')
    return data, {str(s['id']) for s in linked.get('value') or []}


def workflow(space, ident):
    for page in range(1, 101):
        nodes = api.call('workflow','get-node',project_key=space,work_item_id=ident,
                         need_sub_task='true',page_num=page)
        if not nodes['list']:
            raise ValueError("empty workflow page")
        yield from nodes['list']
        more = nodes['pagination']['has_more']
        if more is False:
            return
        if more is not True:
            raise ValueError("unknown workflow pagination")
    raise ValueError("incomplete workflow")


def user_key(user):
    for field in ('user_key', 'key', 'username'):
        value = user.get(field)
        if type(value) in (str, int) and str(value).strip():
            return str(value).strip()
    return ''


def owner_id(account, key):
    return hashlib.sha256((account + '|owner|' + key).encode()).hexdigest()[:24]


def item(pair, data, me, account):
    space, ident = pair
    a = data['work_item_attribute']
    v = {x['name']:x.get('value') for x in data['work_item_fields']}
    people = {me:'我'}

    def who(user):
        key = user_key(user)
        name = textname(user)
        if key and name and name != key:
            people.setdefault(key, name)
        return people.get(key, '待核实')

    def ids(users):
        return sorted({owner_id(account, k) for u in users if (k := user_key(u))})

    members = [r for r in a.get('role_members') or [] if r.get('members')]
    roles = [[r['name'], [who(u) for u in r['members']]] for r in members]
    qa = ids(u for r in members if re.search('^QA$|测试负责人', r['name'].strip(), re.I)
             for u in r['members'])
    current = [[n['name'], [who(u) for u in n.get('owners') or []]]
               for n in data.get('work_item_current_node') or []]
    stages, tasks, docs, applications = [], [], {}, []

    def collect(label, value):
        if label in ('应用','发布应用'):
            applications.append(value)
        if (label in ('PRD链接','BRD链接') and isinstance(value,str)
                and re.fullmatch(r'https://[A-Za-z0-9-]+\.feishu\.cn/(docx|wiki)/[A-Za-z0-9]+',value)):
            key = label[:3]
            docs[key+'节点' if key in docs and docs[key] != value else key] = value

    for label, value in v.items():
        collect(label, value)
    config = bool(v.get('上线前执行') or v.get('运营配置'))
    incomplete = False
    try:
        for n in workflow(space, ident):
            name = n['basic']['name']
            for f in n.get('form_items') or []:
                label, value = f.get('field_name'), f.get('value')
                collect(label, value)
                if label in ('上线前执行','运营配置'):
                    config |= bool(value)
            owners = [who(u) for u in (n.get('assignees') or {}).get('owners') or []]
            stages.append([name, n['basic']['status'], owners])
            if 'sub_tasks' not in n:
                incomplete = True
            for t in n.get('sub_tasks') or []:
                if not isinstance(t, dict) or not isinstance(t.get('sub_task_name'), str):
                    incomplete = True
                    continue
                try:
                    users = t['owner'] or []
                    if isinstance(users, str):
                        users = json.loads(users)
                    if not isinstance(users, list) or not all(isinstance(u, dict) for u in users):
                        raise ValueError("invalid task owners")
                except (KeyError, ValueError):
                    users = []
                    incomplete = True
                incomplete |= not isinstance(t.get('is_finished'), bool) or any(not user_key(u) for u in users)
                tasks.append(dict(name=t['sub_task_name'], owners=[who(u) for u in users],
                                  ownerIds=ids(users), done=t.get('is_finished') is True, stage=name))
    except api.READ_ERRORS:
        # Keep the story and any verified pages, even if a later page is unavailable.
        incomplete = True
    return dict(id=ident,title=a['work_item_name'],status=a['work_item_status']['name'],
                plan=date(v.get('上线时间')),actual=date(v.get('实际上线时间')),roles=roles,
                qaOwnerIds=qa,current=current,stages=stages,tasks=tasks,docs=docs,
                workflowIncomplete=incomplete,
                app=any(applications),apps=app_names(*applications),config=config)


def read_stories(pool, targets, accounts, me):
    # Finish small scopes first. Each (space, story) is fetched once across sprints.
    fields = api.available(pool, story_fields, accounts)
    stories = {}
    for (space, _), target in sorted(targets.items(), key=lambda row: len(row[1].scope)):
        if space in fields:
            stories.update(dict.fromkeys((space, i) for i in sorted(target.scope)))
    details = api.available(pool, lambda p: detail(p, fields), stories)

    # Validate each reverse link before spending the remaining budget on workflows.
    priority, verified = {}, {}
    for (space, sid), target in targets.items():
        if not all((space, i) in details and sid in details[space, i][1] for i in target.scope):
            continue
        verified[space, sid] = target
        for i in target.scope:
            rank = 0 if i in target.seeds else 1 if i in target.mine else 2
            priority[space, i] = min(rank, priority.get((space, i), 2))
    order = sorted(priority, key=lambda p: (priority[p], p))
    rows = api.available(pool, lambda p: item(p, details[p][0], me, accounts[p[0]]), order)
    return verified, rows


def snapshot(space, sid, target, rows, account, me, updated):
    own = owner_id(account, me)

    def open_tasks(row):
        return sum(own in t['ownerIds'] and not t['done'] for t in row['tasks'])

    items = [dict(rows[space, i], mine=i in target.mine, todo=i in target.seeds) for i in target.scope]
    items.sort(key=lambda i:(not open_tasks(i), not i['todo'], not i['mine'], i['plan'] or '9999', i['id']))
    rank = (-sum(map(open_tasks, items)), -len(target.mine & target.seeds), -len(target.mine), space, sid)
    return rank, dict(account=account, cycleId=sid, sprint=target.name,
                      period=list(map(str, target.period)), updated=updated, items=items)


def read():
    with api.budget(150), ThreadPoolExecutor(3) as pool:
        auth = api.call('auth','status')
        if not auth.get('authenticated'):
            raise PermissionError()
        me = user_key(api.call('user','me'))
        if not me:
            raise ValueError("missing current user")
        pairs, _ = api.my_stories()
        targets, missing = api.discover(pool, pairs, dt.date.today())
        accounts = {s:hashlib.sha256((auth['host']+'|'+me+'|'+s).encode()).hexdigest()[:24]
                    for s in sorted({space for space, _ in targets})}
        verified, rows = read_stories(pool, targets, accounts, me)

    updated = dt.datetime.now().astimezone().isoformat(timespec='minutes')
    snapshots = [snapshot(s, sid, target, rows, accounts[s], me, updated)
                 for (s, sid), target in verified.items() if all((s, i) in rows for i in target.scope)]
    if not snapshots:
        raise ValueError("no verified iteration")
    primary, *others = [snapshot for _, snapshot in sorted(snapshots)]
    return dict(primary, alternatives=others, unavailableCount=missing + len(targets) - len(snapshots))


def main(path):
    data = read()
    atom(path, data)
    print('ok', len(data['items']), sum(x['mine'] for x in data['items']))


if __name__=='__main__':
    try:
        main(Path(sys.argv[1]))
    except Exception as e:
        print(type(e).__name__,e.__traceback__.tb_lineno)
        sys.exit(1)
