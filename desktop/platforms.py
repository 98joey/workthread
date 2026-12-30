"""Account-local release sources. A stage is a clue, never a deployment receipt."""
import datetime as dt
import json
import os
import re
import subprocess
import time
from pathlib import Path
from urllib.parse import quote

if __package__:
    from . import reverse, delivery
else:
    import reverse, delivery


def settings(account):
    path=Path.home()/'Library/Application Support/Workthread'/('platforms-'+account+'.json')
    if (not re.fullmatch('[a-f0-9]{24}',account) or path.is_symlink() or not path.is_file()
            or path.stat().st_uid!=os.getuid() or path.stat().st_mode & 0o077):
        return {}
    profile=json.loads(path.read_text())
    return profile if isinstance(profile,dict) and isinstance(profile.get('fx',{}),dict) else {}


def site(profile):
    hosts={entry['repository'].partition('/')[0] for entry in profile.get('fx',{}).values()
           if isinstance(entry,dict) and re.fullmatch(r'[a-z0-9][a-z0-9.-]+/[\w./-]+',entry.get('repository',''))}
    return hosts.pop() if len(hosts)==1 else None


def _tool(name,args,timeout):
    home=Path.home()
    binary=home/'.local/bin'/name
    env={'HOME':str(home),'PATH':':'.join([str(home/'.local/bin'),str(home/'.volta/bin'),
         '/opt/homebrew/bin','/usr/local/bin',os.defpath]),'LANG':'en_US.UTF-8'}
    return subprocess.run([str(binary),*args],cwd=home,env=env,stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=timeout,
                          check=True).stdout.decode()


def _page(base,path,deadline):
    # Do not start a browser if the user closed it.
    if subprocess.run(['/usr/bin/pgrep','-ix','ego lite'],stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL,timeout=2).returncode:
        return None
    remaining=deadline-time.monotonic()
    if remaining<=0:
        return None
    raw=_tool('ego-ops',['eval',base+path,'--fn-file',str(Path(__file__).with_name('fx.js')),
                         '--wait-ms','350'],min(14,remaining))
    output=json.loads(raw)
    if output.get('url','').rstrip('/')!=base+path or output.get('ok') is not True:
        return None
    page=output.get('value')
    return page if page and page.get('path','').rstrip('/')==path else None


def _fx(link,profile,entry):
    # Both pages share the remaining allowance after discovery and dependency checks.
    deadline=time.monotonic()+24
    base=profile['fxOrigin']
    app=entry['id']
    if not re.fullmatch(r'https://[a-z0-9.-]+',base) or not re.fullmatch('[0-9]{1,12}',app):
        return None
    origin=reverse._origin(link['repo'],time.monotonic()+2)
    if (not origin or '/'.join(origin)!=entry.get('repository')
            or (link.get('project') and link['project'][:2]!=origin)):
        return None
    page=_page(base,'/app/'+app+'/overview',deadline)
    if not page or page.get('repository')!=entry['repository'] or page.get('app')!=app:
        return None
    mr=link.get('mr',{})
    target=mr.get('target') if mr.get('state')=='merged' else link['branch']
    paths={c['path'] for c in page['changes'] if c['branch']==target and
           re.fullmatch('/app/'+app+r'/sprint/[0-9]{1,15}',c['path'])}
    if len(paths)!=1:
        return None
    path=paths.pop()
    detail=_page(base,path,deadline)
    if not detail or detail.get('app')!=app or target not in detail.get('branches',[]):
        return None
    version=detail['version']
    if not re.fullmatch(app+r'\.'+path.split('/')[-1]+r'\.\d+\.[a-f0-9]{8,40}',version):
        return None
    prefix=version.split('.')[-1]
    commits={s for s in mr.get('versions',[link['sha']]) if s.startswith(prefix)}
    if len(commits)!=1:
        return None
    stages=detail.get('stages') or []
    stage=stages[0] if len(stages)==1 else {}
    pending={'确认部署到测试环境':'test','确认部署到预发(STG)环境':'staging',
             '确认部署到生产环境':'production'}
    env=pending.get(stage.get('label')) if stage.get('state')=='待确认' else None
    return dict(platform='FX',version=version,environment=env or 'unknown',
                state='confirmation' if env else 'version',
                checked=dt.datetime.now().astimezone().isoformat(timespec='minutes'))


def _ark(link):
    name=link['repo'].name
    if not delivery._label(name):
        return None
    mr=link.get('mr',{})
    branch=mr.get('target') if mr.get('state')=='merged' else link['branch']
    text=_tool('ark',['version','list','--service',name,'--branch',branch,'--page_size','30'],6)
    if 'CommitId' not in text.partition('\n')[0]:
        return None
    accepted=set(mr.get('versions',[link['sha']]))
    # A pipeline names only the artifact. Check every observed binding before
    # filtering by our commit, otherwise a reused version can look unique.
    bindings={}
    successful=set()
    for line in text.splitlines()[1:]:
        parts=line.split()
        if (len(parts)<4 or parts[2]!=branch
                or not re.fullmatch('[A-Za-z0-9._-]{1,75}',parts[0])):
            continue
        bindings.setdefault(parts[0],set()).add(parts[3])
        if parts[1]=='成功':
            successful.add(parts[0])
    versions={}
    for version,commits in bindings.items():
        if version not in successful or len(commits)!=1:
            continue
        commit=next(iter(commits))
        if commit in accepted or (link.get('verified') and re.fullmatch('[0-9a-f]{8,39}',commit)
                                  and link['sha'].startswith(commit)):
            versions[version]=commit
    if not versions:
        return None
    found=dict(platform='Ark',environment='unknown',state='version',
               checked=dt.datetime.now().astimezone().isoformat(timespec='minutes'))
    try:
        text=_tool('ark',['pipeline','list','--service_name',name,'--env','test','--page_size','30'],6)
        if '发布制品' in text.partition('\n')[0]:
            for line in text.splitlines()[1:]:
                cols=line.split()
                if len(cols)<7 or cols[-2] not in versions or not cols[0].isdigit():
                    continue
                version=cols[-2]
                commit=versions[version]
                if commit not in accepted:
                    origin=reverse._origin(link['repo'],time.monotonic()+2)
                    if not origin:
                        return None
                    path='projects/'+quote(origin[1],safe='')+'/repository/commits/'+commit
                    exact=reverse.gl._get(origin[0],path,time.monotonic()+4)
                    if exact.get('id')!=link['sha']:
                        return None
                found.update(environment='test',state='pipeline',pipeline=cols[0],version=version)
                if re.fullmatch(r'\d{4}-\d\d-\d\d',cols[3]):
                    found['day']=cols[3]
                if cols[-1]=='successful_end':
                    found['result']='success'
                elif cols[-1] in ('failed_end','failed','error_end'):
                    found['result']='failed'
                return found
    except (OSError,subprocess.SubprocessError):
        pass
    full=[v for v,commit in versions.items() if commit in accepted]
    return dict(found,version=full[0]) if len(full)==1 else None


def lookup(link,profile):
    name=link['repo'].name
    if name in profile.get('fx',{}):
        return _fx(link,profile,profile['fx'][name])
    if profile.get('default')=='ark':
        host=site(profile)
        origin=reverse._origin(link['repo'],time.monotonic()+2)
        if origin and host and origin[0]==host and (not link.get('project') or link['project'][:2]==origin):
            return _ark(link)
    return None
