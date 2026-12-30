"""Read local delivery evidence. No network, repository scripts or source reads.

Search roots and their first three levels. In workspace repositories follow only declared child names.
Git covers the latest 300 non-merge commits per repo across local and cached
remote branches. In large trees, read up to 48 recently active repos first
and report partial coverage. Within this window missing = checked, no match,
unavailable = no readable source, partial = incomplete read or truncated result.

An exporter can put deployment-receipts, release-receipts, deployments or
releases (.json object/array or .jsonl) at a root/repo or in its .workthread/.
Only actual deployment events are accepted, for example
{"type":"deployment","deploymentId":"deploy-42","itemId":"123456",
 "component":"example-api","at":"2025-01-02T03:04:05Z",
 "environment":"test","state":"success"}
Use only these fields. itemTitle (exact specific title) can replace itemId. at is the event
timestamp with offset. Environment and state must use the enums below. The
deployment ID locates the event in the exporting system. Use short labels
(1–48 letters/digits, underscores, internal dots or hyphens) for this ID and
component. Maximum file size is 1 MiB. This is local evidence,
not a live platform check. Snapshot dates, CI results and Git refs cannot supply
deployment events.
"""
import datetime as dt
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor

_SKIP = {'node_modules', 'vendor', 'dist', 'build', 'target', 'out', 'coverage',
         'pods', 'deriveddata', '__pycache__', 'venv', 'src', 'test', 'tests',
         'fixtures', 'examples', 'docs', 'cache', 'keys', 'certs', 'auth'}
_PRIVATE = re.compile(r'credential|secret|password|token|keychain|private|凭据|密钥', re.I)
_RECEIPTS = {name + ext for name in ('deployment-receipts', 'release-receipts',
                                     'deployments', 'releases')
             for ext in ('.json', '.jsonl')}
_ENV = {'production', 'test', 'staging', 'unknown'}
_STATES = {'success': '部署成功', 'failed': '部署失败', 'rolled_back': '已回滚',
           'pending': '部署待完成', 'unknown': '部署状态待核实'}
_KINDS = {'fix': '修复', 'feat': '功能', 'test': '测试', 'docs': '文档',
          'refactor': '重构', 'revert': '撤销', 'perf': '性能优化'}
_REPOS = 48
_LIMIT = 12
_COMMITS = 300


def _normal(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def _identity(item):
    key = str(item.get('id') or '').strip()
    if not re.fullmatch(r'[0-9]{5,16}|[A-Za-z]{1,12}-[0-9]{1,16}', key):
        key = ''
    title = _normal(item.get('title') or '')
    words = re.sub(r'[\W_]', '', title)
    if (len(words) < 6 or len(set(words)) < 4 or words.isdigit()
            or words in {'前端功能开发', '后端功能开发', '需求开发测试', '功能优化调整'}):
        title = ''
    return key, title


def _label(name):
    # Do not copy messages, URLs, paths, free text, or credential-like labels.
    return (isinstance(name, str) and re.fullmatch(r'[\w\u3400-\u9fff][\w.-]{0,47}', name)
            and not _PRIVATE.search(name) and not re.search(r'[a-zA-Z0-9]{28}', name))


def _declared(path):
    """A manifest can only name direct children. Do not parse tags or follow URLs."""
    manifest=path / 'repos.yaml'
    if not manifest.is_file() or manifest.is_symlink() or manifest.stat().st_size>262144:
        return set()
    names=set()
    inside=False
    for line in manifest.read_text(errors='replace').splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        if not line[0].isspace():
            inside=bool(re.fullmatch(r'repos:\s*(?:#.*)?',line))
        match=re.fullmatch(r'\s+-\s+name:\s*([A-Za-z0-9][A-Za-z0-9._-]{0,63})\s*(?:#.*)?',line)
        if inside and match and not _PRIVATE.search(match[1]) and match[1].lower() not in _SKIP:
            names.add(match[1])
    return names


def _discover(roots):
    repos, files, seen = set(), set(), set()
    incomplete = False
    todo = [(Path(root).absolute(), 0) for root in roots if root]
    while todo:
        path, depth = todo.pop()
        if path in seen or path.is_symlink():
            continue
        if len(seen) >= 1500 or len(repos) >= 400:
            incomplete = True
            break
        seen.add(path)
        try:
            with os.scandir(path) as entries:
                children, repo = [], False
                for entry in entries:
                    name = entry.name
                    if entry.is_symlink():
                        continue
                    if name == '.git' and path.name != '.workthread':
                        repo = True
                        # Linked worktrees share refs with their main repository.
                        # Never follow a gitdir pointer out of an authorized tree.
                        if entry.is_dir():
                            repos.add(path)
                    elif name in _RECEIPTS and entry.is_file():
                        files.add(path / name)
                    elif name == '.workthread' and path.name != name and entry.is_dir():
                        todo.append((path / name, 3))
                    elif (depth < 3 and not name.startswith('.') and name.lower() not in _SKIP
                          and not _PRIVATE.search(name) and entry.is_dir()):
                        children.append((path / name, depth + 1))
                if not repo:
                    todo.extend(children)
                elif depth<=3:
                    for name in _declared(path):
                        child=path/name
                        if not child.is_symlink() and (child/'.git').is_dir():
                            todo.append((child,4))
        except OSError:
            incomplete = True
    return repos, sorted(files), incomplete


def _activity(repo):
    # Rank by checkout/commit or fetch activity, never by ticket dates.
    mtimes = [0]
    for name in ('logs/HEAD', 'FETCH_HEAD', 'HEAD'):
        try:
            mtimes.append((repo / '.git' / name).lstat().st_mtime)
        except OSError:
            pass
    return max(mtimes), repo


def _history(repo, deadline):
    git = repo / '.git'
    if (time.monotonic() >= deadline or not stat.S_ISREG((git / 'HEAD').lstat().st_mode)
            or any((git / part).is_symlink() for part in
                   ('config', 'objects', 'refs', 'packed-refs', 'commondir'))
            or (git / 'objects/info/alternates').exists() or (git / 'commondir').exists()):
        return None
    refs = ['--branches', '--remotes']
    with (git / 'HEAD').open('rb') as head:
        if not head.read(5).startswith(b'ref:'):
            refs.append('HEAD')
    env = dict(PATH=os.defpath, LC_ALL='C', GIT_CONFIG_NOSYSTEM='1',
               GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0',
               GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1',
               GIT_ALLOW_PROTOCOL='', GIT_NO_REPLACE_OBJECTS='1')
    cmd = ['git', '--no-pager', '--git-dir=.git', '-c', 'core.hooksPath=/dev/null',
           '-c', 'core.fsmonitor=false', 'log', '--no-show-signature', '--no-notes',
           '--no-decorate', '--no-patch', '--no-color', '--no-merges', '-z',
           '--format=%H%x00%cI%x00%B', '-n', str(_COMMITS), *refs, '--']
    return subprocess.run(cmd, cwd=repo, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          check=True, timeout=2).stdout


def _commits(repo, deadline, number, title):
    try:
        data = _history(repo, deadline)
    except (OSError, subprocess.SubprocessError):
        return None
    if data is None:
        return None
    name = repo.name if _label(repo.name) else 'Git'
    parts = data.split(b'\0')
    facts = {}
    for i in range(0, len(parts) - 3, 3):
        sha, at, message = (x.decode('utf-8', 'replace') for x in parts[i:i+3])
        if number and number.search(message):
            via = '需求编号'
        elif title and title.search(_normal(message)):
            via = '完整标题'
        else:
            continue
        try:
            _instant(at)
        except (ValueError, OverflowError):
            return None
        kind = re.match(r'[a-z]+', message.lower())
        summary = _KINDS.get(kind[0] if kind else '', '代码')
        facts[sha] = dict(ref=f'{name} · {sha[:12]}', text=f'{summary}提交（匹配{via}）', at=at)
    return facts


def _instant(value):
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00')).astimezone(dt.timezone.utc)


def _event(record, key, title):
    if not isinstance(record, dict):
        raise ValueError
    if record.get('type') != 'deployment':
        return None
    if 'itemId' in record:
        if not key or str(record['itemId']) != key:
            return None
    elif not title or _normal(str(record.get('itemTitle'))) != title:
        return None
    ref, component = record.get('deploymentId'), record.get('component')
    env, state, at = record.get('environment'), record.get('state'), record.get('at')
    if set(record) - {'type', 'deploymentId', 'component', 'environment', 'state',
                      'at', 'itemId', 'itemTitle'}:
        raise ValueError
    if not (_label(ref) and _label(component) and isinstance(env, str) and env in _ENV
            and isinstance(state, str) and state in _STATES and isinstance(at, str)
            and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)', at)
            and _instant(at) <= dt.datetime.now(dt.timezone.utc)):
        raise ValueError
    return dict(ref=ref, text=_STATES[state], at=at, environment=env,
                state=state, component=component)


def _unique_fields(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise ValueError
    return record


def _releases(files, key, title, incomplete):
    facts, read = {}, False
    for path in files:
        try:
            if not stat.S_ISREG(path.lstat().st_mode):
                raise ValueError
            with path.open('rb') as f:
                raw = f.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise ValueError
            for line in raw.splitlines() if path.suffix == '.jsonl' else [raw]:
                if not line.strip():
                    continue
                try:
                    data = json.loads(line, object_pairs_hook=_unique_fields)
                except (ValueError, RecursionError):
                    incomplete = True
                    continue
                read = True
                for record in data if isinstance(data, list) else [data]:
                    try:
                        event = _event(record, key, title)
                        if event:
                            identity = (event['ref'], event['component'], event['environment'],
                                        _instant(event['at']))
                            previous = facts.setdefault(identity, event)
                            if previous is None or previous['state'] != event['state']:
                                # Same event with incompatible outcomes cannot prove deployment.
                                facts[identity] = None
                                incomplete = True
                    except (ValueError, OverflowError):
                        incomplete = True
        except (OSError, ValueError):
            incomplete = True
    return _result([f for f in facts.values() if f], read, incomplete)


def _result(facts, read, incomplete):
    ordered = sorted(facts, key=lambda f: (_instant(f['at']), f['ref']), reverse=True)
    if not read:
        status = 'unavailable'
    elif incomplete or len(ordered) > _LIMIT:
        status = 'partial'
    else:
        status = 'ok' if ordered else 'missing'
    return dict(status=status, facts=ordered[:_LIMIT])


def collect(item, roots):
    """Return bounded, newest-first evidence for one desktop.sync item."""
    key, title = _identity(item)
    if not key and not title:
        return {k: _result([], False, False) for k in ('git', 'release')}
    number = key and re.compile(r'(?<![a-zA-Z0-9])' + re.escape(key) + r'(?![a-zA-Z0-9])')
    phrase = title and re.compile(r'(?<![^\W_])' + re.escape(title) + r'(?![^\W_])')
    repos, files, incomplete = _discover(roots)
    releases = _releases(files, key, title, incomplete)
    if len(repos) > _REPOS:
        repos = sorted(repos, key=_activity, reverse=True)[:_REPOS]
        incomplete = True
    deadline = time.monotonic() + 4
    facts, read = {}, False
    with ThreadPoolExecutor(max_workers=4) as pool:
        for result in pool.map(lambda p: _commits(p, deadline, number, phrase), sorted(repos)):
            if result is None:
                incomplete = True
            else:
                read = True
                facts.update(result)
    return dict(git=_result(facts.values(), read, incomplete), release=releases)
