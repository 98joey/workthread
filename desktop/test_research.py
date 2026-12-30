"""Synthetic research requests only. No Git CLI, account settings or network."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

if __package__:
    from . import research, gitlab_deploy as gl
else:
    import research
    import gitlab_deploy as gl


AT = '2025-01-08T12:00:00Z'
ITEM = dict(id='12345678', title='纸飞机跨地区航线编辑器', mine=True)
SNAP = dict(account='a'*24, cycleId='10', sprint='Demo', updated=AT, items=[ITEM],
            period=['2025-01-01', '2025-01-15'])
QUERY = dict(account=SNAP['account'], cycleId='10', sprint='Demo', updated=AT, item=ITEM['id'])
HOST = 'git.example.invalid'
HEAD, MERGE, SQUASH = 'a'*40, 'b'*40, 'c'*40
EMPTY = dict(status='unavailable', facts=[])


class SnapshotSelection(unittest.TestCase):
    def request(self, snapshot, query, valid=True):
        with patch.object(sys, 'stdin', io.StringIO(json.dumps(query))), \
             patch.object(sys, 'stdout', io.StringIO()), patch.object(Path, 'home', return_value=Path('/demo')), \
             patch.object(Path, 'read_text', return_value=json.dumps(snapshot)), \
             patch.object(research, 'gather', return_value={}) as gather:
            if not valid:
                with self.assertRaises(ValueError):
                    research.main()
                gather.assert_not_called()
                return
            research.main()
            gather.assert_called_once()
            self.assertEqual(gather.call_args.args[1], query)
            return gather.call_args.args[0]

    def test_unique_account_cycle_even_if_name_time_and_item_are_identical(self):
        alt = dict(SNAP, cycleId='11', items=[dict(ITEM, mine=False)])
        other = dict(alt, account='b'*24)
        snapshot = dict(SNAP, alternatives=[other, alt])
        self.assertEqual(self.request(snapshot, dict(QUERY, cycleId='11')), alt)
        self.assertEqual(self.request(snapshot, dict(QUERY, cycleId='11', account='b'*24)), other)
        self.assertEqual(self.request(snapshot, QUERY), snapshot)

    def test_no_fallback_or_disambiguation_by_time_or_sprint(self):
        alt = dict(SNAP, cycleId='11', sprint='Second', updated='later')
        snapshot = dict(SNAP, alternatives=[alt])
        for fields in (dict(cycleId='11'), dict(cycleId='11', sprint='Second'),
                       dict(cycleId='11', updated='later'), dict(account='x'), dict(cycleId='99'),
                       dict(cycleId=''), dict(cycleId=None), dict(cycleId=10)):
            self.request(snapshot, dict(QUERY, **fields), valid=False)
        self.request(dict(SNAP, alternatives=[dict(alt, cycleId='10')]), QUERY, valid=False)

    def test_legacy_only_reads_primary(self):
        query = dict(QUERY)
        del query['cycleId']
        snapshot = dict(SNAP, alternatives=[dict(SNAP, cycleId='12', sprint='Second')])
        self.assertEqual(self.request(snapshot, query), snapshot)
        self.request(snapshot, dict(query, sprint='Second'), valid=False)
        del snapshot['cycleId']
        self.assertEqual(self.request(snapshot, query), snapshot)


class MixedEvidence(unittest.TestCase):
    def setUp(self):
        tree = tempfile.TemporaryDirectory()
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name)
        self.paths = {}
        self.versions = {}
        self.calls = []

    def link(self, name, sha, pid):
        repo = self.root/name
        (repo/'.git').mkdir(parents=True)
        self.paths['group/'+name] = pid
        self.versions[pid] = sha
        return dict(repo=repo, sha=sha, branch='feat/flight', at=AT, via='Git', proof='matched')

    def fetch(self, host, endpoint, deadline):
        self.assertEqual(host, HOST)
        self.calls.append((endpoint, deadline))
        if '/deployments?' not in endpoint:
            path = endpoint.removeprefix('projects/').replace('%2F','/')
            return dict(id=self.paths[path], path_with_namespace=path)
        pid = int(endpoint.split('/')[1])
        row = dict(id=1, project_id=pid, environment=dict(name='test'), sha=self.versions[pid],
                   updated_at=AT, status='success')
        return [row, row, dict(row, id=2, sha=row['sha'][:12]+'f'*28)]

    def gather(self, links, git=EMPTY, release=EMPTY):
        with patch.object(research.platforms, 'settings', return_value={}), \
             patch.object(research.platforms, 'lookup', return_value=None), \
             patch.object(research.documents, 'collect', return_value=EMPTY), \
             patch.object(research.delivery, 'collect', return_value=dict(git=git.copy(), release=release)), \
             patch.object(research.reverse, 'discover', return_value=links) as discover, \
             patch.object(gl, '_git', side_effect=AssertionError('unexpected Git command')), \
             patch.object(gl, '_origin', side_effect=lambda repo, deadline: (HOST, 'group/'+repo.name)), \
             patch.object(gl, '_hosts', return_value={HOST}), patch.object(gl, '_get', side_effect=self.fetch):
            result = research.gather(SNAP, QUERY, [self.root])
            discover.assert_called_once()
            return result

    def test_branch_and_merged_mr_join_local_commit_in_one_bounded_deployment_query(self):
        plan = self.link('front', HEAD, 1)
        archived = self.link('api', 'd'*40, 2)
        archived.update(project=(HOST,'group/api',2), mr=dict(iid=7, target='main', at=AT,
                        state='merged', versions=[archived['sha'], MERGE, SQUASH]))
        self.versions[2] = SQUASH
        direct = self.link('worker', MERGE, 3)
        git = dict(status='ok', facts=[dict(ref='worker · '+MERGE[:12], at=AT)])
        with patch.object(gl, '_commits', return_value=({MERGE}, False)) as commits:
            result = self.gather([plan, archived, direct], git)
        commits.assert_called_once()
        self.assertEqual(len(result['git']['facts']), 3)
        self.assertCountEqual([f['component'] for f in result['release']['facts']], ['front','api','worker'])
        self.assertEqual(len(self.calls), 6)
        self.assertEqual(len({deadline for _,deadline in self.calls}), 1)
        for hidden in (str(self.root), HOST, 'group/api', HEAD, MERGE, SQUASH):
            self.assertNotIn(hidden, json.dumps(result))

    def test_unavailable_history_and_project_cap(self):
        links = [self.link('app'+str(i), HEAD, i) for i in range(1, 6)]
        result = self.gather(links)
        self.assertEqual(len(self.calls), 6)
        self.assertEqual(len(result['release']['facts']), 3)
        self.assertEqual(result['release']['status'], 'partial')
        self.assertEqual(len(result['git']['facts']), 5)

    def test_no_rebinding_by_basename_project_or_short_sha(self):
        link = self.link('api', HEAD, 1)
        for project in ((HOST,'other/api',1), ('other.invalid','group/api',1), (HOST,'group/api',2)):
            self.assertFalse(self.gather([dict(link, project=project)])['release']['facts'])
        self.assertFalse(self.gather([dict(link, sha=HEAD[:12])])['release']['facts'])
        (self.root/'other/api/.git').mkdir(parents=True)
        self.calls.clear()
        self.assertFalse(self.gather([link])['release']['facts'])
        self.assertFalse(self.calls)

    def test_missing_planned_checkout_cannot_fall_through_to_a_different_workspace(self):
        foreign = self.link('api', HEAD, 1)
        plan = self.root/'planned', dict(declared={'api':1}), {}
        commit = dict(status='ok', facts=[dict(ref='api · '+HEAD[:12], at=AT)])
        with patch.object(research.inventory,'locate',return_value=plan), \
             patch.object(gl, '_commits', return_value=({HEAD}, False)) as commits:
            result = self.gather([foreign], commit)
        commits.assert_not_called()
        self.assertFalse(result['release']['facts'])
        self.assertNotIn('branch', result['inventory']['services'][0])

    def test_origin_requires_one_exact_project_name(self):
        repo = self.root/'api'
        url = f'git@{HOST}:group/api.git'
        for origin, expected in ((url, (HOST,'group/api')), (url+'\n'+url, None),
                                 (url.replace('api.git','other.git'), None),
                                 (url.replace('group/','group/../'), None)):
            with patch.object(gl, '_git', return_value=(origin+'\n').encode()):
                self.assertEqual(gl._origin(repo,0), expected)

    def test_unmerged_version_cannot_supply_a_receipt(self):
        link = self.link('api', HEAD, 1)
        link.update(project=(HOST,'group/api',1), mr=dict(iid=7, target='main', at=AT,
                    state='opened', versions=[HEAD, MERGE]))
        self.versions[1] = MERGE
        self.assertFalse(self.gather([link])['release']['facts'])

    def test_linked_services_are_checked_before_plan_only_candidates(self):
        links = [self.link('app'+str(i), HEAD, i) for i in range(1, 10)]
        plan = self.root, dict(declared={'extra':1}), {}
        with patch.object(research.inventory,'locate',return_value=plan), \
             patch.object(research.reverse,'discover',return_value=links), \
             patch.object(research.platforms,'lookup',return_value=dict(state='version')) as lookup:
            _, checks, view = research.trace(ITEM,SNAP,[self.root],{})
        self.assertEqual(lookup.call_count, 8)
        self.assertEqual(len(checks), 8)
        self.assertEqual(len(view['services']), 10)
        self.assertTrue(view['limited'])

    def test_plan_selects_exact_checkout_for_merged_mr_and_pinned_dependency(self):
        front = self.link('front', HEAD, 1)
        front.update(project=(HOST,'group/front',1), mr=dict(iid=7, target='main', at=AT,
                     state='merged', versions=[HEAD, MERGE]))
        api = self.link('api', SQUASH, 2)
        extra = self.link('extra', HEAD, 3)
        for name in ('front','api','extra'):
            (self.root/'other'/name/'.git').mkdir(parents=True)
        wrong = dict(front, repo=self.root/'other/front', sha='d'*40, mr=dict(front['mr'],iid=88))
        plan = self.root, dict(declared={'front':1,'api':2}), {}
        with patch.object(research.inventory,'locate',return_value=plan), \
             patch.object(research.reverse,'discover',return_value=[wrong, front, extra]), \
             patch.object(research.inventory,'dependency',return_value=api) as dependency, \
             patch.object(research.inventory,'pin',return_value=dict(api,matched=SQUASH)) as pin, \
             patch.object(research.platforms,'site',return_value=HOST), \
             patch.object(research.platforms,'lookup',return_value=dict(state='version')) as lookup:
            facts, checks, view = research.trace(ITEM,SNAP,[self.root],{})
        self.assertEqual([f['mr']['iid'] for f in facts], [7])
        self.assertEqual([c['repo'] for c in checks], ['front'])
        self.assertEqual(view['services'][0]['mr']['state'], 'merged')
        self.assertTrue(view['services'][1]['candidate'])
        self.assertEqual(dependency.call_args.args[0], self.root/'api')
        pin.assert_called_once()
        self.assertCountEqual([call.args[0]['repo'] for call in lookup.call_args_list],
                              [self.root/'front', self.root/'api'])

    def test_only_exact_declared_project_can_supply_production_receipt(self):
        link = self.link('api', HEAD, 1)
        (self.root/'other/api/.git').mkdir(parents=True)
        foreign = dict(link, repo=self.root/'other/api', sha=MERGE)
        local = dict(status='ok', facts=[dict(component='api', environment='production', state='success',
                                             ref='unknown-project', at=AT)])
        plan = self.root, dict(declared={'api':1}), {}
        def deployments(host, endpoint, deadline):
            if '/deployments?' not in endpoint:
                return dict(id=1, path_with_namespace='group/api')
            row = dict(id=1, project_id=1, environment=dict(name='production'), sha=HEAD,
                       updated_at=AT, status='failed')
            return [row, dict(row, id=2, sha=MERGE, status='success'),
                    dict(row, id=3, project_id=2, status='success')]
        self.fetch = deployments
        with patch.object(research.inventory,'locate',return_value=plan):
            result = self.gather([foreign, link], release=local)
        self.assertEqual([row['state'] for row in result['release']['facts']], ['failed'])
        self.assertEqual(result['release']['status'], 'partial')
        self.assertFalse(self.gather([foreign, link], release=local)['release']['facts'])
