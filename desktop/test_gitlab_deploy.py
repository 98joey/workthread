"""Offline replay by default. --local checks branch fallback for the one authorized snapshot."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

if __package__:
    from . import delivery, gitlab_deploy as deploy
else:
    import delivery
    import gitlab_deploy as deploy


ITEM = dict(id='12345678', title='纸飞机航线编辑器')
HOST = 'git.example.invalid'
ORIGIN = f'git@{HOST}:group/tools/sample.git'
PROJECT = dict(id=42, path_with_namespace='group/tools/sample')
AUTH = f'public.invalid\n  x Login failed\n{HOST}\n  ✓ Logged in to {HOST} as demo (keyring)\n'
EMPTY = dict(status='unavailable', facts=[])


class Replay(unittest.TestCase):
    def setUp(self):
        tree = tempfile.TemporaryDirectory()
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name)
        self.repo = self.root / 'sample'
        self.repo.mkdir()
        self.git('init', '-q', '--template=')
        self.git('remote', 'add', 'origin', ORIGIN)
        self.auth = AUTH
        self.project = PROJECT
        self.rows = []
        self.calls = []
        self.real_run = subprocess.run
        mock = patch.object(subprocess, 'run', side_effect=self.run_cli)
        mock.start()
        self.addCleanup(mock.stop)

    def git(self, *args):
        env = dict(PATH=os.defpath, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_AUTHOR_NAME='Demo', GIT_AUTHOR_EMAIL='demo@example.invalid',
                   GIT_COMMITTER_NAME='Demo', GIT_COMMITTER_EMAIL='demo@example.invalid')
        return subprocess.check_output(['git', *args], cwd=self.repo, env=env,
                                       stderr=subprocess.DEVNULL, text=True).strip()

    def commit(self, message='fix: #12345678'):
        self.git('commit', '-q', '--allow-empty', '-m', message)
        sha = self.git('rev-parse', 'HEAD')
        self.rows.append(dict(id=len(self.rows) + 1, project_id=42, sha=sha, status='success',
                              environment={'name': 'production'}, updated_at='2025-06-01T00:00:00Z'))
        return sha

    def run_cli(self, args, **kwargs):
        if args[0] == 'git':
            return self.real_run(args, **kwargs)
        self.assertEqual(args[0], 'glab')
        self.assertEqual(kwargs['cwd'], '/')
        self.assertGreater(kwargs['timeout'], 0)
        self.assertLessEqual(kwargs['timeout'], 3)
        self.assertNotIn('GITLAB_TOKEN', kwargs['env'])
        self.assertNotIn('GITLAB_HOST', kwargs['env'])
        self.calls.append(args)
        if args[1] == 'auth':
            self.assertEqual(args[2:], ['status', '--all'])
            self.assertFalse(kwargs['check'])
            self.assertEqual(kwargs['stderr'], subprocess.STDOUT)
            return subprocess.CompletedProcess(args, 1, self.auth.encode())
        self.assertEqual(args[1:6], ['api', '--hostname', HOST, '--method', 'GET'])
        self.assertTrue(kwargs['check'])
        self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)
        if args[6] == 'projects/group%2Ftools%2Fsample':
            data = self.project
        else:
            self.assertEqual(args[6], 'projects/42/deployments?order_by=updated_at&sort=desc&per_page=100')
            data = self.rows
        if isinstance(data, Exception):
            raise data
        return subprocess.CompletedProcess(args, 0, json.dumps(data).encode())

    def collect(self, item=ITEM, git=None):
        self.calls.clear()
        if git is None:
            git = delivery.collect(item, [self.root])['git']
        return deploy.collect(item, [self.root], git)

    def test_number_title_and_full_sha(self):
        a = self.commit()
        b = self.commit('feat: 【纸飞机航线编辑器】')
        self.rows[1].update(status='failed', environment={'name': 'test'}, updated_at='2025-06-02T00:00:00Z')
        self.rows.extend([dict(self.rows[0], id=3, sha=a[:12]),
                          dict(self.rows[0], id=4, sha=a[:12] + '0' * 28)])
        self.commit('fix: 123456789')
        with patch.dict(os.environ, GITLAB_HOST='other.invalid', GITLAB_TOKEN='mock'):
            result = self.collect()
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(result['status'], 'ok')
        latest, first = result['facts']
        self.assertEqual(first, dict(component='sample', environment='production', state='success',
                                     text='部署成功', at='2025-06-01T00:00:00Z',
                                     ref=f'GitLab 部署 #1 · 提交 {a[:12]}'))
        self.assertIn(b[:12], latest['ref'])
        self.assertEqual((latest['environment'], latest['state']), ('test', 'failed'))
        self.assertNotRegex(str(result), 'invalid|group|demo|12345678|纸飞机')

    def test_branch_only_local_exact_unambiguous(self):
        sha = self.commit('maintenance')
        for name in ('feature/123456789', 'x12345678', '12345678a', 'ABC-12345678',
                     'topic/12345678-87654321', 'topic/12345678_ABC-5'):
            self.git('branch', name, sha)
        self.git('tag', '12345678', sha)
        self.git('update-ref', 'refs/remotes/origin/topic/12345678', sha)
        self.assertEqual(self.collect(), EMPTY)
        self.assertFalse(self.calls)
        head = self.commit('maintenance again')
        self.git('branch', 'topic/12345678_feature', head)
        result = self.collect()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(len(result['facts']), 1)
        self.assertIn('分支 HEAD ' + head[:12], result['facts'][0]['ref'])
        self.git('branch', 'topic/87654321', head)
        self.assertEqual(self.collect(), EMPTY)
        self.assertFalse(self.calls)

    def test_other_ticket_or_merge_at_branch_tip(self):
        self.commit('initial')
        self.git('checkout', '-qb', 'topic/12345678')
        self.commit('fix: #87654321')
        self.assertEqual(self.collect(), EMPTY)
        self.assertFalse(self.calls)
        self.git('checkout', '-qb', 'side')
        self.commit('side')
        self.git('checkout', '-q', 'topic/12345678')
        self.git('merge', '--no-ff', 'side', '-m', 'merge')
        self.assertEqual(self.collect(), EMPTY)
        self.assertFalse(self.calls)

    def test_direct_match_suppresses_branch_and_rechecks_message(self):
        self.commit()
        unrelated = self.commit('maintenance')
        self.git('branch', 'topic/12345678', unrelated)
        self.assertEqual(len(self.collect()['facts']), 1)
        git = dict(status='ok', facts=[dict(ref='sample · ' + unrelated[:12])])
        self.assertEqual(self.collect(git=git), EMPTY)
        self.assertFalse(self.calls)
        self.commit('fix: #87654321 【纸飞机航线编辑器】')
        self.assertEqual(len(self.collect()['facts']), 1)

    def test_forbidden_origins_ambiguous_repo_and_login(self):
        self.commit()
        for url in ('https://public.invalid/group/tools/sample', 'git@other.invalid:g/x.git',
                    f'https://{HOST}/../sample', f'https://user@{HOST}/group/sample',
                    f'https://{HOST}/group/%2E%2E/sample', f'https://{HOST}/group/sample?x'):
            self.git('remote', 'set-url', 'origin', url)
            self.assertEqual(self.collect(), EMPTY)
            self.assertLessEqual(len(self.calls), 1)
        self.git('remote', 'set-url', 'origin', 'https://' + HOST + '/group/tools/sample.git')
        self.auth = f'{HOST}\n  x Logged in to {HOST} as demo\n'
        self.assertEqual(self.collect(), EMPTY)
        self.assertEqual(len(self.calls), 1)
        self.auth = AUTH
        self.assertEqual(self.collect()['status'], 'ok')
        (self.root / 'other' / 'sample' / '.git').mkdir(parents=True)
        self.assertEqual(self.collect(), EMPTY)
        self.assertFalse(self.calls)

    def test_project_mismatch_non_deployments_and_bad_rows(self):
        self.commit()
        self.project = dict(PROJECT, path_with_namespace='different/sample')
        self.assertEqual(self.collect(), EMPTY)
        self.assertEqual(len(self.calls), 2)
        self.project = PROJECT
        row = self.rows[0]
        self.rows = [dict(row, type=k) for k in ('merge', 'pipeline', 'tag')]
        self.rows += [dict(row, project_id=43), dict(row, updated_at='invalid'), {}, None,
                      dict(row, deployable={'pipeline': {'project_id': 43}})]
        self.assertEqual(self.collect(), dict(status='partial', facts=[]))

    def test_same_deployment_with_conflicting_results(self):
        self.commit()
        self.rows.extend([dict(self.rows[0], status='failed'), self.rows[0]])
        self.assertEqual(self.collect(), dict(status='partial', facts=[]))

    def test_unknown_environment_or_status(self):
        self.commit()
        self.rows = [dict(self.rows[0], id=i, environment=env, status=status)
                     for i, (env, status) in enumerate([
                         (None, 'success'), ({'name': 'pre-production'}, 'failed'),
                         ({'name': 'prod', 'tier': 'testing'}, 'running'),
                         ({'name': 'staging'}, 'canceled')], 1)]
        facts = self.collect()['facts']
        self.assertCountEqual([(f['environment'], f['state']) for f in facts],
                              [('unknown', 'success'), ('unknown', 'failed'),
                               ('unknown', 'pending'), ('staging', 'unknown')])

    def test_missing_permission_timeout_and_truncation(self):
        self.commit()
        self.rows *= 100
        result = self.collect()
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(len(result['facts']), 1)
        self.rows = []
        self.assertEqual(self.collect(), dict(status='missing', facts=[]))
        for response in (subprocess.CalledProcessError(1, 'glab'), subprocess.TimeoutExpired('glab', 1),
                         {'message': 'forbidden'}):
            self.rows = response
            self.assertEqual(self.collect(), EMPTY)
        with patch.object(deploy, '_glab', side_effect=FileNotFoundError):
            self.assertEqual(self.collect(), EMPTY)

    def test_budget_and_project_limit(self):
        with self.assertRaises(TimeoutError):
            deploy._hosts(time.monotonic() - 1)
        self.assertFalse(self.calls)
        targets = {(HOST, f'group/project{i}'): {'a' * 40} for i in range(8)}
        def get(host, endpoint, deadline):
            if '/deployments?' in endpoint:
                return []
            return dict(id=42, path_with_namespace=endpoint[9:].replace('%2F', '/'))
        with patch.object(deploy, '_targets', return_value=(targets, False)), \
                patch.object(deploy, '_get', side_effect=get) as fetch:
            self.assertEqual(self.collect()['status'], 'partial')
            self.assertEqual(fetch.call_count, 6)
            self.assertEqual(len({c.args[2] for c in fetch.call_args_list}), 1)


def local_check():
    home = Path.home()
    snapshot = home / 'Library/Application Support/Workthread/latest.json'
    items = [i for i in json.loads(snapshot.read_bytes())['items'] if i.get('mine') is True]
    if len(items) != 1:
        raise ValueError
    # Reuse the authorized zero-hit Git finding. Do not repeat the history scan.
    result = deploy.collect(items[0], [home / 'Documents/Code'], dict(status='partial', facts=[]))
    print('mine', len(items), 'branch deployment facts', len(result['facts']), 'status', result['status'])


if __name__ == '__main__':
    if sys.argv[1:] == ['--local']:
        try:
            local_check()
        except Exception as error:
            sys.exit(type(error).__name__)
    else:
        unittest.main()
