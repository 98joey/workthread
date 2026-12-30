"""Recover the work item from local project evidence and version-pinned GitLab MRs."""
import datetime as dt
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher
from urllib.parse import quote

if __package__:
    from . import delivery, gitlab_deploy as gl
else:
    import delivery
    import gitlab_deploy as gl

_ERRORS = (OSError, ValueError, TypeError, IndexError, KeyError, subprocess.SubprocessError)
_SLUG = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{4,78}')
_BRANCH = re.compile(r'[A-Za-z0-9][A-Za-z0-9_./-]{1,100}')
_DOCS = ('dev-change-plan.md', 'technical-design.md', 'spec.md', 'README.md')
_TICKET = re.compile(r'(?:需求|工单|工作项|story|#)\s*[#：:/-]?\s*([0-9]{6,16})(?!\d)',re.I)


def _compact(text):
    return re.sub(r'[\W_]', '', delivery._normal(text))


def _same_topic(text, item, scope):
    """Require a distinctive continuous phrase, unique in the current sprint."""
    title = _compact(item['title'])
    line = _compact(text[:240])
    if not title or not line or any(k != item['id'] for k in _TICKET.findall(text)):
        return False
    match = SequenceMatcher(None, title, line, autojunk=False).find_longest_match(0,len(title),0,len(line))
    shared = title[match.a:match.a+match.size]
    if len(shared)<8 or len(set(shared))<6 or len(shared)<.60*len(title):
        return False
    if not re.search('[一-龥]',shared) and len(shared)<14:
        return False
    return not any(shared in _compact(x['title']) for x in scope if x['id']!=item['id'])


def _window(at, period, plan):
    day = dt.date.fromisoformat(at[:10])
    start, end = (dt.date.fromisoformat(t) for t in period)
    return start-dt.timedelta(days=21)<=day<=min(max(end,dt.date.fromisoformat(plan or end.isoformat()))+
                                                dt.timedelta(days=21),end+dt.timedelta(days=65))


def _plans(workspace, item, scope):
    for folder in ('features','docs/changes'):
        base = workspace/folder
        if base.is_symlink() or base.parent.is_symlink() or not base.is_dir():
            continue
        for directory in sorted(base.iterdir())[:160]:
            slug=directory.name
            if (not _SLUG.fullmatch(slug) or delivery._PRIVATE.search(slug)
                    or directory.is_symlink() or not directory.is_dir()):
                continue
            for filename in _DOCS:
                path=directory/filename
                if path.is_symlink() or not path.is_file() or path.stat().st_size>512000:
                    continue
                with path.open(errors='replace') as f:
                    title=next((s for s in f.read(1500).splitlines() if s.startswith('# ')), '')
                    if not _same_topic(title,item,scope):
                        continue
                    f.seek(0)
                    yield slug,filename,f.read(512000)


def _branch_ok(branch):
    return bool(_BRANCH.fullmatch(branch) and not delivery._PRIVATE.search(branch)
                and not re.search(r'\.\.|//|[a-zA-Z0-9]{28}',branch))


def _origin(repo,deadline):
    return gl._origin(repo,deadline)


def _safe_repo(repo):
    git=repo/'.git'
    return (delivery._label(repo.name) and git.is_dir() and not git.is_symlink() and
            all(not (git/k).is_symlink() for k in ('HEAD','config','objects','refs','packed-refs'))
            and not (git/'commondir').exists() and not (git/'objects/info/alternates').exists())


def _heads(repo,deadline):
    data=gl._git(repo,deadline,'for-each-ref','--sort=-committerdate','--count=180',
                 '--format=%(objectname)%00%(refname)%00%(committerdate:iso-strict)',
                 'refs/heads/','refs/remotes/origin/')
    for line in data.decode(errors='replace').splitlines():
        sha,ref,at=line.split('\0')
        branch=ref.removeprefix('refs/heads/').removeprefix('refs/remotes/origin/')
        if gl._SHA.fullmatch(sha) and _branch_ok(branch) and branch!='HEAD':
            yield branch,sha,at


def _proof(repo,sha,plan,item,deadline):
    """Read path metadata and the subject, never check out code or execute filters."""
    raw=gl._git(repo,deadline,'log','-1','--no-show-signature','--no-notes','--no-decorate',
                '--no-patch','--format=%H%x00%P%x00%s',sha,'--')
    full,parents,subject=raw.decode(errors='replace').split('\0',2)
    if full!=sha or ' ' in parents or any(t!=item['id'] for t in _TICKET.findall(subject)):
        return False
    paths=gl._git(repo,deadline,'diff-tree','--root','-r','--no-commit-id','--no-renames',
                  '--name-only','-z',sha,'--').decode(errors='replace').split('\0')
    return any('/' in p and len(p)>=10 and repo.name+'/'+p in plan and
               re.search(r'(?<![a-zA-Z0-9_.-])'+re.escape(repo.name+'/'+p)+r'(?![a-zA-Z0-9_./-])',plan) for p in paths)


def local_links(item, scope, period, repos, deadline):
    """Title -> plan, slug -> branch, specific changed path -> repo. No ID required."""
    indexed={}
    for repo in sorted(repos):
        indexed.setdefault(repo.parent,[]).append(repo)
    result={}
    heads={}
    for workspace in sorted(repos):
        if time.monotonic()>=deadline or len(result)>=6:
            break
        if workspace not in indexed or not (workspace/'repos.yaml').is_file():
            continue
        try:
            declared=delivery._declared(workspace)
            for slug,filename,plan in _plans(workspace,item,scope):
                if time.monotonic()>=deadline or len(result)>=6:
                    break
                for repo in indexed[workspace]:
                    if time.monotonic()>=deadline or len(result)>=6:
                        break
                    if repo.name not in declared or repo.name+'/' not in plan or not _safe_repo(repo):
                        continue
                    try:
                        refs=list(_heads(repo,deadline))
                    except _ERRORS:
                        continue
                    for branch,sha,at in refs:
                        heads.setdefault((repo,branch),set()).add(sha)
                        name=branch.split('/')[-1]
                        if name!=slug or set(gl._TICKET.findall(branch))-{item['id']} or not _window(at,period,item.get('plan')):
                            continue
                        key=(repo,branch,sha)
                        if key in result or len(result)>=6 or time.monotonic()>=deadline:
                            continue
                        try:
                            if not _proof(repo,sha,plan,item,deadline):
                                continue
                        except _ERRORS:
                            continue
                        result[key]=dict(repo=repo,branch=branch,sha=sha,at=at,via=filename,
                                         proof='方案标题唯一，分支与方案同名，变更路径一致')

        except _ERRORS:
            continue
    # A stale local checkout and a different origin head are not one confirmed branch.
    return [row for row in result.values() if len(heads[row['repo'],row['branch']])==1][:6]


def direct_links(item,period,repos,deadline):
    """Only a unique topic head with the ticket, never a shared integration branch."""
    key,_=delivery._identity(item)
    if not key:
        return []
    links=[]
    for repo in sorted(repos,key=delivery._activity,reverse=True)[:delivery._REPOS]:
        if time.monotonic()>=deadline or len(links)>=3:
            break
        if not _safe_repo(repo):
            continue
        try:
            refs=list(_heads(repo,deadline))
            seen=set()
            for branch,sha,at in refs:
                if (branch in seen or set(gl._TICKET.findall(branch))!={key} or
                        not _window(at,period,item.get('plan'))):
                    continue
                seen.add(branch)
                if any(b==branch and s!=sha for b,s,_ in refs):
                    continue
                if gl._matches(repo,deadline,sha,key,branch=True):
                    links.append(dict(repo=repo,branch=branch,sha=sha,at=at,
                                      via='Git',proof='需求编号与分支一致，已核对分支提交'))
                if len(links)>=3:
                    break
        except _ERRORS:
            continue
    return links



def _mr(row, project, branch, sha, item, scope):
    if (not isinstance(row,dict) or any(type(row.get(k)) is not int or row[k]!=project
                                        for k in ('source_project_id','target_project_id')) or
        row.get('source_branch')!=branch or row.get('sha')!=sha or not gl._SHA.fullmatch(sha)
        or not _branch_ok(row.get('target_branch') or '') or type(row.get('iid')) is not int or row['iid']<1
        or row.get('state') not in ('merged','opened','closed','locked')):
        return None
    title=row.get('title') or ''
    if any(t!=item['id'] for t in _TICKET.findall(title+' '+(row.get('description') or ''))) or any(
        _same_topic(title,other,scope) for other in scope if other['id']!=item['id']):
        return None
    at=row.get('merged_at') if row['state']=='merged' else row.get('updated_at')
    if not isinstance(at,str) or not re.search(r'(?:Z|[+-]\d\d:\d\d)$',at) or delivery._instant(at)>dt.datetime.now(dt.timezone.utc):
        return None
    versions=[sha]
    for k in ('merge_commit_sha','squash_commit_sha'):
        if row['state']=='merged' and gl._SHA.fullmatch(row.get(k) or ''):
            versions.append(row[k])
    return dict(iid=row['iid'],state=row['state'],target=row['target_branch'],at=at,versions=versions)


def enrich(links,item,scope,deadline,pinned=None):
    hosts=gl._hosts(deadline,limit=6,pinned=pinned)
    for link in links:
        try:
            origin=_origin(link['repo'],deadline)
            if not origin or origin[0] not in hosts or (pinned and pinned!=origin[0]):
                continue
            host,path=origin
            project=gl._get(host,'projects/'+quote(path,safe=''),deadline,limit=6)
            if (not isinstance(project,dict) or project.get('path_with_namespace')!=path
                    or type(project.get('id')) is not int or project['id']<=0):
                continue
            pid=project['id']
            uri=f'projects/{pid}/merge_requests?scope=all&state=all&source_branch='+quote(link['branch'],safe='')+'&per_page=25'
            rows=gl._get(host,uri,deadline,limit=6)
            if not isinstance(rows,list) or len(rows)>=25:
                continue
            found=[m for row in rows if (m:=_mr(row,pid,link['branch'],link['sha'],item,scope))]
            if len(found)==1:
                link['mr']=found[0]
                link['project']=(host,path,pid)
        except _ERRORS:
            continue


def describe(links):
    result=[]
    for link in links:
        name=link['repo'].name
        fact=dict(repo=name,ref=f"{name} · {link['sha'][:12]}",at=link['at'],branch=link['branch'],
                  text=link['proof']+' · '+link['via'])
        mr=link.get('mr')
        if mr:
            fact['mr']={k:mr[k] for k in ('iid','state','target','at')}
        result.append(fact)
    return result



def mr_links(item,scope,period,repos,deadline,pinned=None):
    """Recover deleted local topics from my recent MRs, scoped to checked-out projects."""
    if not item.get('mine'):
        return []
    hosts=gl._hosts(deadline,limit=6,pinned=pinned)
    if len(hosts)!=1 or (pinned and pinned not in hosts):
        return []
    host=next(iter(hosts))
    start=dt.date.fromisoformat(period[0])-dt.timedelta(days=21)
    rows=gl._get(host,'merge_requests?scope=created_by_me&state=all&order_by=updated_at&sort=desc'
                 f'&updated_after={start.isoformat()}T00%3A00%3A00Z&per_page=60',deadline)
    if not isinstance(rows,list):
        return []
    docs={url for url in item.get('docs',{}).values() if url and
          not any(url in o.get('docs',{}).values() for o in scope if o['id']!=item['id'])}
    links=[]
    seen=set()
    for row in rows[:60]:
        if time.monotonic()>deadline or len(links)>=3:
            break
        if not isinstance(row,dict):
            continue
        try:
            title=row.get('title') or ''
            desc=row.get('description') or ''
            references=set(re.findall(r'https://[a-zA-Z0-9-]+\.feishu\.cn/(?:docx|wiki)/[a-zA-Z0-9]+',desc))
            has_doc=bool(references & docs)
            has_title=_same_topic(title,item,scope)
            if not has_doc and not has_title:
                continue
            if not _window(row['created_at'],period,item.get('plan')):
                continue
            pid=row['source_project_id']
            if type(pid) is not int or pid<=0 or pid!=row['target_project_id'] or pid in seen:
                continue
            branch=row['source_branch']
            sha=row['sha']
            if (not branch or not sha or not _branch_ok(branch) or not gl._SHA.fullmatch(sha)
                    or set(gl._TICKET.findall(branch))-{item['id']}):
                continue
            mr=_mr(row,pid,branch,sha,item,scope)
            if not mr:
                continue
            seen.add(pid)
            info=gl._get(host,f'projects/{pid}',deadline)
            path=info['path_with_namespace']
            if type(info.get('id')) is not int or info['id']!=pid or not isinstance(path,str):
                continue
            exact=[r for r in repos if r.name==path.split('/')[-1] and _safe_repo(r)
                   and _origin(r,deadline)==(host,path)]
            if len(exact)!=1:
                continue
            repo=exact[0]
            # Without a unique PRD/BRD link, require an independent local subject.
            if not has_doc:
                subject=gl._git(repo,deadline,'log','-1','--no-show-signature','--no-notes',
                                '--no-patch','--format=%s',sha,'--').decode(errors='replace')
                if not _same_topic(subject,item,scope) or _compact(subject)==_compact(title):
                    continue
            links.append(dict(repo=repo,branch=branch,sha=sha,at=row['created_at'],mr=mr,project=(host,path,pid),
                              via='GitLab MR',proof='唯一文档链接与仓库一致' if has_doc else '标题与本机提交交叉匹配'))
        except _ERRORS:
            continue
    return links


def discover(item,snapshot,roots,pinned=None,repos=None):
    scope,period=snapshot['items'],snapshot['period']
    start=time.monotonic()
    deadline=start+17
    if repos is None:
        repos=delivery._discover(roots)[0]
    # Reserve time for enrichment even if a discovery path uses its entire budget.
    unique={}
    with ThreadPoolExecutor(max_workers=3) as pool:
        sources=[pool.submit(local_links,item,scope,period,repos,start+10),
                 pool.submit(direct_links,item,period,repos,start+3)]
        if item.get('mine'):
            sources.append(pool.submit(mr_links,item,scope,period,repos,start+10,pinned))
        for source in sources:
            try:
                for link in source.result():
                    key=link['repo'],link['branch'],link['sha']
                    if key not in unique or link.get('mr'):
                        unique[key]=link
            except _ERRORS:
                continue
    links=list(unique.values())
    pending=[link for link in links if 'mr' not in link]
    try:
        if pending and time.monotonic()<deadline:
            enrich(pending,item,scope,deadline,pinned)
    except _ERRORS:
        pass
    return links
