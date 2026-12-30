"""Bounded, read-only GitLab deployment evidence for one delivery.collect result."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
import subprocess
import time
from urllib.parse import quote

if __package__:
    from . import delivery
else:
    import delivery


_PROJECTS = 3
_PAGE = 100
_ERRORS = (OSError, subprocess.SubprocessError, ValueError, OverflowError, RecursionError)
_SHA = re.compile(r'[0-9a-f]{40}(?:[0-9a-f]{24})?')
_TICKET = re.compile(r'(?<![A-Za-z0-9])(?:[A-Za-z]{1,12}-[0-9]+|[0-9]{5,})(?![A-Za-z0-9])')
_ORIGIN = re.compile(r'(?:git@([a-zA-Z0-9.-]+):|(?:https://|ssh://git@)([a-zA-Z0-9.-]+)/)'
                     r'([\w][\w.-]*(?:/[\w][\w.-]*)+)')
_GIT_ENV = dict(PATH=os.defpath, LC_ALL='C', GIT_CONFIG_NOSYSTEM='1',
                GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0',
                GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1',
                GIT_ALLOW_PROTOCOL='', GIT_NO_REPLACE_OBJECTS='1')


def _run(args, cwd, env, deadline, limit, auth=False):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError
    # auth status can return nonzero when only some configured hosts are logged in.
    return subprocess.run(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT if auth else subprocess.DEVNULL,
                          check=not auth, timeout=min(remaining, limit)).stdout


def _git(repo, deadline, *args):
    cmd = ['git', '--no-pager', '--git-dir=.git', '-c', 'core.hooksPath=/dev/null',
           '-c', 'core.fsmonitor=false', *args]
    return _run(cmd, repo, _GIT_ENV, deadline, 1)


def _origin(repo, deadline):
    raw = _git(repo, deadline, 'config', '--local', '--no-includes', '--get-all', 'remote.origin.url')
    origin = _ORIGIN.fullmatch(raw.decode().removesuffix('\n'))
    if not origin:
        return None
    path = origin[3].removesuffix('.git')
    if path.split('/')[-1] != repo.name or not delivery._label(repo.name):
        return None
    return (origin[1] or origin[2]).lower(), path


def _branches(repo, deadline, key):
    raw = _git(repo, deadline, 'for-each-ref', '--format=%(objectname)%00%(refname:strip=2)%00%(symref)',
               'refs/heads/')
    heads, conflicts = set(), set()
    for line in raw.decode('utf-8', 'replace').splitlines():
        sha, name, symbolic = line.split('\0')
        tickets = set(_TICKET.findall(name))
        if tickets - {key}:
            conflicts.add(sha)
        elif tickets == {key} and not symbolic and _SHA.fullmatch(sha):
            heads.add(sha)
    matches = set()
    for sha in sorted(heads - conflicts)[:delivery._LIMIT]:
        if _matches(repo, deadline, sha, key, branch=True):
            matches.add(sha)
    return matches, len(heads - conflicts) > delivery._LIMIT


def _matches(repo, deadline, sha, key, pattern=None, branch=False):
    # A branch can move to a merge or a commit for a different ticket.
    raw = _git(repo, deadline, 'log', '-1', '--no-show-signature', '--no-notes',
               '--no-decorate', '--no-patch', '--format=%H%x00%P%x00%B', sha, '--')
    full, parents, message = raw.decode('utf-8', 'replace').split('\0', 2)
    tickets = set(_TICKET.findall(message))
    if full != sha or ' ' in parents or tickets - {key}:
        return False
    return branch or key in tickets or (pattern and pattern.search(delivery._normal(message)))


def _commits(repo, deadline, prefixes, key, title):
    # Resolve only the exact repo and short SHAs returned by delivery. Recheck
    # the ticket and uniqueness before allowing a project lookup.
    pattern = title and re.compile(r'(?<![^\W_])' + re.escape(title) + r'(?![^\W_])')
    matches = set()
    for prefix in prefixes:
        objects = _git(repo, deadline, 'rev-parse', '--disambiguate=' + prefix).decode().splitlines()
        if len(objects) != 1 or not _SHA.fullmatch(objects[0]):
            continue
        sha = objects[0]
        if sha.startswith(prefix) and _matches(repo, deadline, sha, key, pattern):
            matches.add(sha)
    return matches, len(matches) != len(prefixes)


def _target(repo, deadline, prefixes, key, title, links=()):
    git = repo / '.git'
    try:
        if (any((git / part).is_symlink() for part in
                ('HEAD', 'config', 'objects', 'refs', 'packed-refs', 'commondir'))
                or (git / 'objects/info/alternates').exists() or (git / 'commondir').exists()):
            return None, True
        shas, partial = set(), False
        if prefixes or not links:
            try:
                if prefixes:
                    shas, partial = _commits(repo, deadline, prefixes, key, title)
                else:
                    shas, partial = _branches(repo, deadline, key)
            except _ERRORS:
                partial = True
        if not shas and not links:
            return None, partial
        origin = _origin(repo, deadline)
        if not origin:
            return None, True
        # Only internal reverse links carry a path and full SHA. A display ref
        # must still pass _commits, even when it shares a prefix with a link.
        for link in links:
            project = link.get('project')
            if project and project[:2] != origin:
                partial = True
                continue
            shas.add(link['sha'])
            mr = link.get('mr')
            if project and mr and mr['state'] == 'merged':
                shas.update(sha for sha in mr['versions'] if _SHA.fullmatch(sha))
        if not shas:
            return None, True
        return (*origin, shas), partial
    except _ERRORS:
        return None, True


def _targets(roots, git, key, title, deadline, links=(), declared=None):
    repos, _, partial = delivery._discover(roots)
    declared = declared or {}
    partial |= git['status'] == 'partial'
    by_name = {}
    for repo in repos:
        by_name.setdefault(repo.name, []).append(repo)
    wanted = {}
    linked = {}
    for link in links:
        repo = link['repo']
        if (repo not in repos or (len(by_name[repo.name]) != 1 and repo.name not in declared)
                or not _SHA.fullmatch(link['sha'])):
            partial = True
            continue
        linked.setdefault(repo, []).append(link)
        wanted.setdefault(repo, set())
    if git['facts']:
        for fact in git['facts']:
            name, _, prefix = fact['ref'].partition(' · ')
            paths = by_name.get(name, [])
            if len(paths) != 1 or name == 'Git' or not re.fullmatch('[0-9a-f]{12}', prefix):
                partial = True
                continue
            wanted.setdefault(paths[0], set()).add(prefix)
    elif key and git['status'] != 'unavailable':
        for repo in sorted(repos):
            if len(by_name[repo.name]) == 1:
                wanted.setdefault(repo, set())
            else:
                partial = True
    # A missing or unsafe declared checkout must not redirect a name-only
    # commit or branch lookup to a different workspace.
    for repo in list(wanted):
        if repo.name in declared and declared[repo.name] != repo:
            del wanted[repo]
            partial = True
    projects = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for result, truncated in pool.map(
                lambda repo: _target(repo, deadline, wanted[repo], key, title, linked.get(repo, ())), wanted):
            partial |= truncated
            if result:
                host, path, shas = result
                projects.setdefault((host, path), set()).update(shas)
    return projects, partial


def _glab(deadline, *args, auth=False, limit=3):
    # Outside any repository, with no inherited CLI token, debug or host override.
    env = {k: os.environ[k] for k in ('HOME', 'XDG_CONFIG_HOME', 'GLAB_CONFIG_DIR') if k in os.environ}
    env.update(PATH='/opt/homebrew/bin:/usr/local/bin:' + os.defpath, LC_ALL='C', NO_COLOR='1',
               GLAB_CHECK_UPDATE='false', GLAB_SEND_TELEMETRY='false', CI='true',
               GLAB_PROMPT_DISABLED='1')
    return _run(['glab', *args], '/', env, deadline, limit, auth)


def _hosts(deadline, limit=3, pinned=None):
    # Only an account-local, preconfigured site can scope an authentication check.
    args = ('--hostname', pinned) if pinned else ('--all',)
    raw = _glab(deadline, 'auth', 'status', *args, auth=True, limit=limit)
    return {host.lower() for host in re.findall(
        r'^[ \t]*[✓✔][ \t]+Logged in to ([a-zA-Z0-9.-]+) as \S+',
        raw.decode('utf-8', 'replace'), re.M)}


def _get(host, endpoint, deadline,limit=3):
    raw = _glab(deadline, 'api', '--hostname', host, '--method', 'GET', endpoint,limit=limit)
    return json.loads(raw, object_pairs_hook=delivery._unique_fields)


def _environment(value):
    if not isinstance(value, dict):
        return 'unknown'
    names = {'production': 'production', 'prod': 'production', 'staging': 'staging',
             'test': 'test', 'testing': 'test'}
    name = names.get(str(value.get('name')).lower(), 'unknown')
    tier = value.get('tier')
    if tier is not None and names.get(str(tier).lower()) != name:
        return 'unknown'
    return name


def _event(row, project, component, shas, branch):
    if not isinstance(row, dict) or not isinstance(row.get('sha'), str):
        raise ValueError
    sha = row['sha']
    if sha not in shas:
        return None
    ident, status = row.get('id'), row.get('status')
    # Some GitLab versions only return the project ID inside the deployment job.
    job = row.get('deployable')
    pipeline = job.get('pipeline') if isinstance(job, dict) else None
    for source in (row, job, pipeline):
        if isinstance(source, dict) and 'project_id' in source:
            if type(source['project_id']) is not int or source['project_id'] != project:
                raise ValueError
    if (row.get('type', 'deployment') != 'deployment'
            or ('environment' not in row and 'deployable' not in row)
            or type(ident) is not int or ident <= 0
            or not isinstance(status, str) or not status):
        raise ValueError
    state = {'success': 'success', 'failed': 'failed', 'created': 'pending',
             'running': 'pending', 'blocked': 'pending', 'pending': 'pending'}.get(status, 'unknown')
    event = delivery._event(dict(type='deployment', deploymentId=str(ident), itemId=sha,
                                 at=row.get('finished_at') or row.get('updated_at') or row.get('created_at'),
                                 component=component, state=state,
                                 environment=_environment(row.get('environment'))), sha, '')
    via = '分支 HEAD' if branch else '提交'
    event['ref'] = f'GitLab 部署 #{ident} · {via} {sha[:12]}'
    return event


def collect(item, roots, git, pinned=None, *, links=(), declared=None):
    """Check up to three exact projects, one page each, within a shared 8s budget."""
    deadline = time.monotonic() + 8
    facts, read, partial = {}, False, False
    key, title = delivery._identity(item)
    if not (key or title) or (not links and git.get('status') not in ('ok', 'partial', 'missing')):
        return delivery._result([], False, False)
    # Leave time for auth and deployments when scanning other local branches.
    scan_deadline = deadline - 5 if links else deadline
    projects, partial = _targets(roots, git, key, title, scan_deadline, links, declared)
    if not projects:
        return delivery._result([], False, False)
    try:
        hosts = _hosts(deadline, pinned=pinned)
    except _ERRORS:
        return delivery._result([], False, False)
    eligible = [p for p in projects if p[0] in hosts and (not pinned or p[0] == pinned)]
    partial |= len(projects) > min(len(eligible), _PROJECTS)
    for host, path in eligible[:_PROJECTS]:
        try:
            info = _get(host, 'projects/' + quote(path, safe=''), deadline)
            if (not isinstance(info, dict) or info.get('path_with_namespace') != path
                    or type(info.get('id')) is not int or info['id'] <= 0):
                raise ValueError
            project = info['id']
            if any(link['project'][2] != project for link in links
                   if link.get('project') and link['project'][:2] == (host, path)):
                raise ValueError
            rows = _get(host, f'projects/{project}/deployments?order_by=updated_at&sort=desc&per_page={_PAGE}',
                        deadline)
            if not isinstance(rows, list):
                raise ValueError
        except _ERRORS:
            partial = True
            continue
        read = True
        partial |= len(rows) >= _PAGE
        for row in rows[:_PAGE]:
            try:
                event = _event(row, project, path.split('/')[-1], projects[host, path],
                               not git['facts'] and not links)
                if event:
                    identity = (host, project, row['id'])
                    if facts.setdefault(identity, event) != event:
                        # Conflicting copies of a deployment cannot prove its outcome.
                        facts[identity] = None
                        partial = True
            except _ERRORS:
                partial = True
    return delivery._result([f for f in facts.values() if f], read, partial)
