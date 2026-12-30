"""Read-only evidence workers. No incoming message is used as a file name, URL or command."""
import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
if __package__:
    from . import inventory, delivery, documents, gitlab_deploy, platforms, reverse
else:
    import inventory, delivery, documents, gitlab_deploy, platforms, reverse


def trace(item,snapshot,roots,profile):
    host=platforms.site(profile)
    repos=delivery._discover(roots)[0]
    plan=inventory.locate(item,snapshot,repos)
    root,view,inputs=plan or (None,{}, {})
    proposals=view.pop('declared',{})
    links=reverse.discover(item,snapshot,roots,host,repos)
    services={name:dict(name=name,line=n) for name,n in proposals.items()}
    for link in links:
        name=link['repo'].name
        services.setdefault(name,dict(name=name)).update(linked=True)
    checks=[]
    def verify(name):
        row=services[name]
        candidates=[l for l in links if l['repo'].name==name]
        try:
            if len(candidates)==1:
                link=candidates[0]
                if root and name in proposals and link['repo'].parent!=root:
                    return
            elif not candidates and root and host and root/name in repos and reverse._safe_repo(root/name):
                candidate=inventory.dependency(root/name,item,snapshot,time.monotonic()+4)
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
    names=list(services)
    view['limited']=len(names)>8
    with ThreadPoolExecutor(max_workers=9) as workers:
        config=workers.submit(configure)
        list(workers.map(verify,names[:8]))
        config.result()
    view.update(services=list(services.values()),checked=inventory.now())
    checks=[row['check'] for row in services.values() if 'check' in row and row.get('linked')]
    return reverse.describe(links),checks,view


def gather(snapshot, query, roots):
    if any(query[k] != snapshot[k] for k in ('account', 'updated', 'sprint')):
        raise ValueError('snapshot changed')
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
        history = pool.submit(trace,item,snapshot,roots,profile)
        try:
            result = code.result()
        except Exception:
            result = {'git': missing, 'release': missing}
        local = result['release']
        try:
            remote = gitlab_deploy.collect(item, roots, result['git'],platforms.site(profile))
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
            branches,checks=[],[]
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
    snapshot = json.loads((support / 'latest.json').read_text())
    roots = [str(home / 'Documents/Code')]
    print(json.dumps(gather(snapshot, query, roots), ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit(1)
