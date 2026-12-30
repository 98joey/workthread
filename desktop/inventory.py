"""Build a bounded delivery inventory from a unique local plan. No plan is executable."""
from collections import Counter
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.parse import quote

if __package__:
    from . import delivery, reverse
else:
    import delivery, reverse

_ID = r'(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})'
_SKIP = re.compile(r'不改|无需(?:修改|发布|部署)|不涉及|零改动|不发版|无需发版|已取消')
_UNSAFE = re.compile(r'https?://|@|[a-zA-Z0-9_-]{28}|密码|口令|token|secret|密钥|bearer', re.I)
_CASE = re.compile(r'(?<![a-z0-9_])case\s*([0-9]+)(?![a-z0-9_]|\s*[.,，、/~-]\s*[0-9])', re.I)


def now():
    return dt.datetime.now().astimezone().isoformat(timespec='minutes')


def _plain(line):
    return re.sub(r'[*\x60]', '', line).strip()


def _lines(plan):
    fenced = False
    for n, raw in enumerate(plan.splitlines(), 1):
        if raw.strip().startswith(('\x60\x60\x60', '~~~')):
            fenced = not fenced
        elif not fenced:
            yield n, raw


def _code(line):
    return re.findall(r'\x60([a-zA-Z][\w.-]{1,64})\x60', line)


def parse(plan, declared):
    steps, configs, services, gates = [], [], {}, {}
    sample_cases = Counter()
    inputs = {key: [] for key in ('existing','create','keys','forms','pages','fields','hidden')}
    order = matrix = False
    environment = ''
    for n, raw in _lines(plan):
        line = _plain(raw)
        if raw.startswith('#'):
            order = bool(re.search('发布顺序|部署顺序|执行顺序|上线顺序', line))
            matrix = '节点适用矩阵' in line or '表单矩阵' in line
            if order and re.search('test|测试',line,re.I) and re.search('验收.*(?:prod|生产)',line,re.I):
                environment = '测试先行，验收通过后再上生产'
            continue
        entry = re.match(r'^(\d{1,2})[.、]\s*(.+)', line) if order else None
        if entry:
            title = re.split(r'[：:。]',entry[2])[0][:60]
            if _UNSAFE.search(title) or _SKIP.search(title):
                continue
            steps.append(dict(label=title,line=n))
        if ('留样' in line and 'qa' in line.lower() and '前端' in line and
                (entry or re.search('禁止|前置红线',line))):
            # Distinct instructions may share a display label, especially without a Case.
            if ('QA',line) not in gates:
                cases = _CASE.findall(line)
                sample_cases.update(cases)
                names = '、'.join('Case '+c for c in cases[:2])+('…' if len(cases)>2 else '')
                suffix = '（'+names+'）' if names else ''
                gates['QA',line] = dict(label='切换测试前端前，确认 QA 已锁定历史留样单'+suffix,
                                        line=n,role='QA',caseId=cases[0] if len(cases)==1 else None)
        elif entry and re.search('阻塞|前置条件|必须先|未.+禁止',line):
            gates.setdefault(title,dict(label=title,line=n))
        explicit = re.match(r'^(?:[-+]>? )?(?:阻塞项|前置条件|发布前提)[：:] *(.{2,90})$',line)
        if explicit and not _UNSAFE.search(line) and not re.search('已解除|无阻塞|已完成|无需|已取消',line):
            gates.setdefault(explicit[1],dict(label=explicit[1],line=n))
        cells = [c.strip() for c in line.strip('|').split('|')] if line.startswith('|') else []
        if cells and len(cells)>=4 and re.match(r'模块[一二三四五六七八九十\d]+[：:]', cells[0]):
            title = re.split('[：:]',cells[0],1)[1]
            if not _SKIP.search(cells[-1].split('（')[0]) and not _UNSAFE.search(title):
                if re.search('配置|数据源|工单|表单|平台|低代码|aPaaS|流程',title+cells[-1],re.I):
                    subtitle = re.sub(r'<br>.*','',cells[1]).split('（')[0].strip()
                    if _UNSAFE.search(subtitle) or not re.fullmatch(r'[\w .+—\-×/]{1,44}',subtitle):
                        subtitle = ''
                    change=cells[2].replace('；','，')
                    if _UNSAFE.search(change) or re.search(r'[<>{}=]|\d{7}',change) or len(change)>120:
                        change=''
                    configs.append(dict(label=title[:48],scope=subtitle,change=change,action=cells[-1].split('（')[0][:24]
                                      if not _UNSAFE.search(cells[-1]) else '待核实',line=n))
                    if '表单' in cells[1]:
                        prefix = re.search(r'\x60([\w-]{2,30})\*\x60',raw)
                        if prefix:
                            inputs['prefix'] = prefix[1]
        if (entry and re.search('服务|就绪|发布|部署|后端|前端|依赖',line) or
                cells and re.search('需发版|需发布|需部署',cells[-1]) or
                re.match(r'^(?:[-*>]\s*)?(服务|发布应用|依赖服务|后端依赖)[：:]',line)):
            for clause in re.split('[，。；,|]',line):
                if _SKIP.search(clause):
                    continue
                for name in re.findall(r'[a-zA-Z][a-zA-Z0-9_.-]{1,47}',clause):
                    if name in declared and delivery._label(name):
                        services.setdefault(name,n)
        if cells and len(cells)>2:
            if re.match('调整|修改',cells[0]) and re.fullmatch(_ID,cells[1]):
                inputs['existing'].append(cells[1])
            if cells[2].startswith('新增') and re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_]{3,60}',cells[1]):
                inputs['fields'].append(cells[1])
            if matrix and ('✅' in line or '核对' in line):
                nums = [int(v) for v in re.findall(r'\((\d{3,9})\)',cells[0])]
                if len(nums)==2 and '~' in cells[0] and 0<nums[1]-nums[0]<32:
                    nums=list(range(nums[0],nums[1]+1))
                inputs['forms'].extend(nums)
                inputs['keys'].extend(re.findall(r'[\w-]{2,45}_'+_ID,cells[1]))
            if 'aPaaS' in cells[0]:
                version=re.search(r'基线(?:版本)? *v(\d+)',cells[1])
                if version:
                    inputs['baseline']=int(version[1])
                inputs['pages'].extend(re.findall(r'\bbid=('+_ID+r')\b',cells[1]))
        if '不新增展示' in line or '不展示字段' in line:
            inputs['hidden'].extend(f for f in _code(raw) if f in inputs['fields'])
        if 'code ' in line and 'radius' in line:
            inputs['create'].extend(re.findall(r'\bcode ([a-zA-Z]\w{3,47})\b',line))
    for k,v in inputs.items():
        if isinstance(v,list):
            inputs[k]=list(dict.fromkeys(v))[:36]
    # Count all distinct instructions before the display limit.
    for gate in gates.values():
        if gate.get('caseId') and sample_cases[gate['caseId']]!=1:
            gate['caseId'] = None
    return dict(steps=steps[:20],gates=list(gates.values())[:8],configs=configs[:16],environment=environment,
                declared=services),inputs


def locate(item, snapshot, repos):
    if not item.get('mine'):
        return None
    matches=[]
    for workspace in {r.parent for r in repos} & set(repos):
        try:
            for slug, name, text in reverse._plans(workspace,item,snapshot['items']):
                if name=='README.md':
                    continue
                matches.append((workspace,slug,name,text))
        except reverse._ERRORS:
            continue
    if not matches or len({(t[0],t[1]) for t in matches})!=1:
        return None
    rank=min(reverse._DOCS.index(t[2]) for t in matches)
    matches=[t for t in matches if reverse._DOCS.index(t[2])==rank]
    if len(matches)!=1:
        return None
    root,slug,name,text=matches[0]
    info,inputs=parse(text,delivery._declared(root))
    info.update(source=name)
    return root,info,inputs


def dependency(repo,item,snapshot,deadline):
    """Find a corroborating topic commit on a single branch; never infer by date alone."""
    title=reverse._compact(item['title'])
    others=[reverse._compact(i['title']) for i in snapshot['items'] if i['id']!=item['id']]
    found={}
    refs=list(reverse._heads(repo,deadline))
    for branch,sha,at in refs:
        if (not re.match(r'^(?:feature|feat|fix|bugfix)[/_-]',branch,re.I) or
                not reverse._window(at,snapshot['period'],item.get('plan')) or
                any(b==branch and s!=sha for b,s,_ in refs) or
                (branch,sha) in found):
            continue
        if time.monotonic()>=deadline:
            return None
        raw=reverse.gl._git(repo,deadline,'log','--no-show-signature','--no-notes','--no-merges',
                            '--format=%H%x00%cs%x00%s','-n','8',sha,'--')
        for line in raw.decode(errors='replace').splitlines():
            commit,day,subject=line.split('\0',2)
            if re.search('revert|回滚|撤销',subject,re.I) or set(reverse._TICKET.findall(subject))-{item['id']}:
                break
            if not reverse._window(day,snapshot['period'],item.get('plan')):
                continue
            body=reverse._compact(subject)
            phrases=[title[i:i+6] for i in range(len(title)-5)]
            if any(p in body and len(set(p))>=5 and re.search('[一-龥]',p) and not any(p in o for o in others) for p in phrases):
                found[branch,sha]=dict(repo=repo,branch=branch,sha=sha,matched=commit)
                break
    return next(iter(found.values())) if len(found)==1 else None


def pin(link,host,deadline):
    """Allow a one-commit advance only with a verified, single parent on the remote."""
    origin=reverse._origin(link['repo'],deadline)
    if not host or not origin or origin[0]!=host:
        return None
    prefix='projects/'+quote(origin[1],safe='')+'/repository/commits/'
    row=reverse.gl._get(host,prefix+quote(link['branch'],safe=''),deadline,limit=5)
    sha=row['id']
    if not reverse.gl._SHA.fullmatch(sha):
        return None
    if sha!=link['sha'] and (row.get('parent_ids')!=[link['sha']] or re.search('revert|回滚|撤销',row.get('title',''),re.I)):
        return None
    return dict(link,sha=sha,verified=True)


def probe(account,inputs):
    """Optional account-owned read-only adapter. Only bounded counts cross the process boundary."""
    if not re.fullmatch('[0-9a-f]{24}',account) or not any(inputs.values()):
        return {}
    path=Path.home()/'Library/Application Support/Workthread'/('config-read-'+account+'.py')
    if (path.is_symlink() or not path.is_file() or path.stat().st_uid!=os.getuid()
            or path.stat().st_mode & 0o077):
        return {}
    raw=subprocess.run([sys.executable,'-BI',str(path)],input=json.dumps(inputs).encode(),
                       cwd=path.parent,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                       timeout=14,check=True,env={'HOME':str(Path.home()),'PATH':os.defpath}).stdout
    if len(raw)>2048:
        return {}
    result=json.loads(raw)
    allowed={'existing','created','forms','withFields','pageVersion','pageFields','baseline',
             'formFields','hiddenRefs'}
    if not isinstance(result,dict):
        return {}
    return {k:v for k,v in result.items() if k in allowed and type(v) is int and 0<=v<1000000}
