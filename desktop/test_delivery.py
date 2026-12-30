"""python3 -B desktop/test_delivery.py [--local] (local mode prints counts only)."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import delivery
else:
    import delivery

ITEM = dict(id='12345678', title='纸飞机航线编辑器', plan='2025-01-02', app=True)
EVENT = dict(type='deployment', deploymentId='dep-42', itemId=ITEM['id'],
             component='sample-api', at='2025-01-02T03:04:05Z',
             environment='test', state='success')


class Replay(unittest.TestCase):
    def setUp(self):
        tree = tempfile.TemporaryDirectory()
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name)
        self.repo = self.root / 'group' / 'sample'
        self.repo.mkdir(parents=True)
        self.receipts = self.root / '.workthread' / 'deployments.jsonl'
        self.receipts.parent.mkdir()
        self.git('init', '-q', '--template=')

    def git(self, *args):
        env = dict(PATH=os.defpath, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                   GIT_AUTHOR_NAME='Demo', GIT_AUTHOR_EMAIL='demo@example.invalid',
                   GIT_COMMITTER_NAME='Demo', GIT_COMMITTER_EMAIL='demo@example.invalid')
        return subprocess.check_output(['git', *args], cwd=self.repo, env=env,
                                       stderr=subprocess.DEVNULL, text=True).strip()

    def commit(self, message):
        self.git('commit', '-q', '--allow-empty', '-m', message)
        return self.git('rev-parse', 'HEAD')[:12]

    def collect(self, item=ITEM):
        return delivery.collect(item, [str(self.root)])

    def write(self, *records):
        self.receipts.write_text(''.join(json.dumps(r) + '\n' for r in records))

    def test_commit_identity_branches_and_privacy(self):
        self.commit('unrelated')
        self.git('checkout', '-qb', 'topic')
        a = self.commit('fix: demo\n\n需求#12345678 https://example.invalid secret=demo')
        b = self.commit('feat: 【纸飞机航线编辑器】 demo@example.invalid')
        self.git('checkout', '-q', '-')
        for message in ['123456789', '012345678', 'x12345678', '12345678f',
                        '纸飞机航线', '纸飞机航线编辑器升级']:
            self.commit(message)
        self.git('merge', '--no-ff', 'topic', '-m', 'Merge #12345678')
        result = delivery.collect(ITEM, [str(self.root), str(self.repo)])
        self.assertEqual(result['git']['status'], 'ok')
        facts = result['git']['facts']
        self.assertCountEqual([f['ref'] for f in facts], ['sample · ' + a, 'sample · ' + b])
        for f in facts:
            self.assertEqual(set(f), {'ref', 'text', 'at'})
            delivery._instant(f['at'])
        self.assertNotRegex(str(result), 'demo|secret|https|12345678|纸飞机')
        self.assertFalse(result['release']['facts'])

    def test_no_inference_from_tag_ci_dates_or_plan(self):
        self.commit('CI success, deployed #12345678')
        self.git('tag', 'release-12345678')
        self.write(*(dict(EVENT, type=t) for t in ['ci', 'merge', 'tag', 'build', 'plan']))
        result = self.collect(dict(ITEM, actual='2025-01-02'))
        self.assertEqual(result['release'], dict(status='missing', facts=[]))
        self.assertEqual(result['git']['status'], 'ok')
        self.assertFalse(self.collect(dict(id='99999999', title='CI'))['git']['facts'])

    def test_receipt_identity_state_order_and_redaction(self):
        event = dict(EVENT, itemTitle=ITEM['title'], state='rolled_back',
                     environment='production', at='2025-01-02T05:00:00+01:00')
        del event['itemId']
        self.write(event, EVENT, dict(EVENT, itemId='123456789', itemTitle=ITEM['title']),
                   dict(event, itemTitle=ITEM['title'] + '升级'))
        (self.repo / 'release-receipts.json').write_text(json.dumps([EVENT]))
        result = self.collect()['release']
        self.assertEqual(result['status'], 'ok')
        self.assertEqual([f['state'] for f in result['facts']], ['rolled_back', 'success'])
        self.assertEqual(result['facts'][1], dict(ref='dep-42', text='部署成功',
                         component='sample-api', environment='test', state='success', at=EVENT['at']))
        self.assertNotIn(ITEM['id'], str(result))

    def test_reject_ambiguous_or_incomplete_evidence(self):
        self.write(dict(EVENT, state='pending'), dict(EVENT, state='planned'),
                   dict(EVENT, component='https://example.invalid'), dict(EVENT, dryRun=True),
                   dict(EVENT, environment='prod?'), dict(EVENT, deploymentId=''),
                   dict(EVENT, at='2099-01-01T00:00:00Z'), dict(EVENT, at='2025-01-01'),
                   dict(EVENT, at='2025-02-30T00:00:00Z'))
        with self.receipts.open('a') as f:
            f.write('{bad json}\n')
        result = self.collect()['release']
        self.assertEqual(result['status'], 'partial')
        self.assertEqual([f['state'] for f in result['facts']], ['pending'])

    def test_conflicting_receipts_do_not_prove_success(self):
        self.write(EVENT, dict(EVENT, state='failed', at='2025-01-02T04:04:05+01:00'), EVENT)
        duplicate = json.dumps(dict(EVENT, deploymentId='dep-43'))
        with self.receipts.open('a') as f:
            f.write(duplicate.replace('{', '{"type":"plan",'))
        self.assertEqual(self.collect()['release'], dict(status='partial', facts=[]))

    def test_empty_missing_corrupt_and_timeout(self):
        self.assertEqual(self.collect()['git'], dict(status='missing', facts=[]))
        self.assertEqual(self.collect()['release'], dict(status='unavailable', facts=[]))
        self.assertEqual(delivery.collect(ITEM, [])['git']['status'], 'unavailable')
        (self.root / 'bad' / '.git').mkdir(parents=True)
        self.assertEqual(self.collect()['git']['status'], 'partial')
        self.write(dict(EVENT, state='failed'))
        with patch.object(delivery, '_history', side_effect=subprocess.TimeoutExpired('git', 2)):
            result = self.collect()
        self.assertEqual(result['git']['status'], 'unavailable')
        self.assertEqual(result['release']['facts'][0]['state'], 'failed')

    def test_no_hooks_no_untrusted_files_or_symlinks(self):
        self.commit('fix: #12345678')
        script = self.repo / 'run'
        script.write_text('#!/bin/sh\ntouch ran\n')
        script.chmod(0o755)
        self.git('config', 'core.fsmonitor', './run')
        self.git('config', 'core.pager', './run')
        for folder in ['credentials', '.ssh', 'node_modules', 'src', 'secrets']:
            (self.root / folder).mkdir()
            (self.root / folder / 'releases.json').write_text(json.dumps(EVENT))
        self.receipts.symlink_to(self.root / 'src' / 'releases.json')
        (self.root / 'linked').symlink_to(self.root / 'src')
        (self.repo / 'fake.json').write_text(json.dumps(EVENT))
        before = self.git('rev-parse', 'HEAD')
        with patch.dict(os.environ, GIT_DIR='/invalid', GIT_TRACE='1'):
            result = self.collect()
        self.assertFalse((self.repo / 'ran').exists())
        self.assertEqual(result['git']['status'], 'ok')
        self.assertEqual(self.git('rev-parse', 'HEAD'), before)
        self.assertEqual(result['release']['status'], 'unavailable')

    def test_limits_do_not_silently_drop_evidence(self):
        self.write(*(dict(EVENT, deploymentId=f'dep-{i}') for i in range(20)))
        (self.root / 'other' / '.git').mkdir(parents=True)
        self.commit('feat: 纸飞机航线编辑器')
        with patch.object(delivery, '_REPOS', 1):
            result = self.collect()
        self.assertEqual(result['git']['status'], 'partial')
        self.assertEqual(result['release']['status'], 'partial')
        self.assertEqual(len(result['release']['facts']), 12)


def local_check():
    home = Path.home()
    snapshot = home / 'Library/Application Support/Workthread/latest.json'
    roots = [str(home / 'Documents/Code')]
    items = [i for i in json.loads(snapshot.read_bytes())['items'] if i.get('mine') is True]
    if len(items) != 1:
        raise ValueError
    repos, files, _ = delivery._discover(roots)
    evidence = delivery.collect(items[0], roots)
    print('mine', len(items), 'repositories', len(repos), 'receipt files', len(files))
    for source in ('git', 'release'):
        print(source, evidence[source]['status'], len(evidence[source]['facts']))
    return int(evidence['git']['status'] == 'unavailable')


if __name__ == '__main__':
    if sys.argv[1:] == ['--local']:
        try:
            sys.exit(local_check())
        except Exception as error:
            sys.exit(type(error).__name__)
    unittest.main()
