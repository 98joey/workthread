"""Read-only evidence workers. No incoming message is used as a file name, URL or command."""
import json
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import NamedTuple

sys.dont_write_bytecode = True
if __package__:
    from . import inventory, delivery, documents, gitlab_deploy, platforms, reverse
else:
    import inventory, delivery, documents, gitlab_deploy, platforms, reverse


class Discovery(NamedTuple):
    plan: tuple
    links: list
    declared: dict
    ambiguous: set


def _discover(item,snapshot,roots,profile):
    repos=delivery._discover(roots)[0]
    links=reverse.discover(item,snapshot,roots,platforms.site(profile),repos)
    plan=inventory.locate(item,snapshot,repos) or (None,{}, {})
    root,view,_=plan
    proposals=view.get('declared',{})
    # A matched plan names direct children of its own workspace. Other clones
    # with the same basename cannot supply that service's MR or deployment.
    declared={name: root/name if root and root/name in repos and reverse._safe_repo(root/name) else None
              for name in proposals}
    counts=Counter(repo.name for repo in repos)
    ambiguous={name for name,count in counts.items() if count>1 or (name in declared and not declared[name])}
    scoped=[link for link in links if link['repo']==declared.get(link['repo'].name) or
            (link['repo'].name not in declared and link['repo'].name not in ambiguous)]
    return Discovery(plan,scoped,declared,ambiguous)


def trace(item,snapshot,roots,profile,*,discovered=None):
    host=platforms.site(profile)
    plan,links,declared,_=discovered or _discover(item,snapshot,roots,profile)
    _,view,inputs=plan
    view=view.copy()
    proposals=view.pop('declared',{})
    services={name:dict(name=name,line=n) for name,n in proposals.items()}
    for link in links:
        name=link['repo'].name
        services.setdefault(name,dict(name=name)).update(linked=True)

    def verify(name):
        row=services[name]
        candidates=[l for l in links if l['repo'].name==name]
        try:
            if len(candidates)==1:
                link=candidates[0]
            elif not candidates and host and declared.get(name):
                candidate=inventory.dependency(declared[name],item,snapshot,time.monotonic()+4)
                if not candidate:
                    return
                link=inventory.pin(candidate,host,time.monotonic()+6)
                if not link:
                    return
                row.update(candidate=True,matched=link['matched'][:12])
            else:
                return
            row.update(branch=link['branch'],sha=link['sha'][:12])
            if link.get('mr'):
                row['mr']={k:link['mr'][k] for k in ('iid','state','target')}
            proof=platforms.lookup(link,profile)
            if proof:
                row['check']=dict(proof,repo=name,branch=link['branch'])
        except reverse._ERRORS:
            return

    def configure():
        if not inputs:
            return
        view['expected']={k:len(inputs[k]) for k in ('create','existing','forms','fields','pages','hidden')}
        if 'baseline' in inputs:
            view['expected']['baseline']=inputs['baseline']
        try:
            view['observed']=inventory.probe(snapshot['account'],inputs)
        except reverse._ERRORS:
            view['observed']={}
    # Keep plan order for display, but reserve the bounded probes for proven links first.
    names=sorted(services,key=lambda name: not services[name].get('linked'))
    view['limited']=len(names)>8
    with ThreadPoolExecutor(max_workers=9) as workers:
        config=workers.submit(configure)
        list(workers.map(verify,names[:8]))
        config.result()
    view.update(services=list(services.values()),checked=inventory.now())
    checks=[row['check'] for row in services.values() if 'check' in row and row.get('linked')]
    return reverse.describe(links),checks,view


def _validate(snapshot, query):
    if any(not isinstance(query.get(k), str) or not query[k] or query[k] != snapshot.get(k)
           for k in ('account', 'updated', 'sprint')):
        raise ValueError('snapshot changed')
    if 'cycleId' in query and (not isinstance(query['cycleId'], str) or not query['cycleId'].strip()
                               or query['cycleId'] != snapshot.get('cycleId')):
        raise ValueError('cycle changed')


def _select(snapshot, query):
    if 'cycleId' in query:
        choices = [snapshot, *snapshot.get('alternatives', [])]
        matches = [s for s in choices if s.get('account') == query.get('account')
                   and s.get('cycleId') == query['cycleId']]
        if len(matches) != 1:
            raise ValueError('ambiguous cycle')
        snapshot = matches[0]
    _validate(snapshot, query)
    return snapshot


def gather(snapshot, query, roots):
    _validate(snapshot, query)
    matches = [x for x in snapshot['items'] if x['id'] == query['item']]
    if len(matches) != 1:
        raise ValueError('ambiguous')
    item = matches[0]
    missing = {'status': 'unavailable', 'facts': []}
    try:
        profile=platforms.settings(snapshot['account'])
    except (OSError, ValueError):
        profile={}
    with ThreadPoolExecutor(max_workers=3) as pool:
        code = pool.submit(delivery.collect, item, roots)
        docs = pool.submit(documents.collect, item)
        discovery = pool.submit(_discover,item,snapshot,roots,profile)
        try:
            result = code.result()
        except Exception:
            result = {'git': missing.copy(), 'release': missing}
        try:
            discovered = discovery.result()
        except Exception:
            discovered = Discovery((None,{},{}), [], {}, set())
            result['git']['status']='partial'
        links = discovered.links
        history = pool.submit(trace,item,snapshot,roots,profile,discovered=discovered)
        local = result['release']
        # Exported receipts have only a component name, no project identity.
        if discovered.ambiguous:
            safe = [row for row in local['facts'] if row['component'] not in discovered.ambiguous]
            if len(safe) != len(local['facts']):
                local = dict(status='partial', facts=safe)
        try:
            remote = gitlab_deploy.collect(item, roots, result['git'],platforms.site(profile),
                                           links=links, declared=discovered.declared)
            sources = [local,remote]
            rows = [row for src in sources for row in src['facts']]
            read = any(src['status'] != 'unavailable' for src in sources)
            incomplete = any(src['status'] == 'partial' for src in sources)
            result['release'] = delivery._result(rows,read,incomplete)
        except Exception:
            result['release'] = {'status':'partial','facts':local['facts']} if local['facts'] else local
        try:
            result['docs'] = docs.result()
        except Exception:
            result['docs'] = missing
        try:
            branches,checks,result['inventory']=history.result()
        except Exception:
            branches,checks=reverse.describe(links),[]
            result['git']['status']='partial'
        if branches:
            known={f['ref'] for f in branches}
            others=[f for f in result['git']['facts'] if f['ref'] not in known]
            result['git']['facts']=branches+others
            if result['git']['status'] in ('missing','unavailable'):
                result['git']['status']='partial'
        result['release']=dict(result['release'],checks=checks)
    return result


def main():
    query = json.load(sys.stdin)
    home = Path.home()
    support = home / 'Library/Application Support/Workthread'
    snapshot = _select(json.loads((support / 'latest.json').read_text()), query)
    roots = [str(home / 'Documents/Code')]
    print(json.dumps(gather(snapshot, query, roots), ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit(1)
