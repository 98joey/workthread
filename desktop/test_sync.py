"""Synthetic Meegle replies only. No CLI, account files, or snapshot on disk."""
import datetime as dt
import hashlib
import io
import json
import re
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import patch

if __package__:
    from . import sync
else:
    import sync


ME, QA, DEV = 'synthetic-self', 'synthetic-qa', 'synthetic-dev'


def page(rows, more=False):
    return dict(list=rows, pagination=dict(has_more=more))


def node(*tasks):
    return dict(basic=dict(name='发布', status='进行中'), sub_tasks=list(tasks),
                form_items=[dict(field_name='发布应用', value='web-demo'),
                            dict(field_name='运营配置', value=True)])


def task(owner, done=False):
    return dict(sub_task_name='确认留样', is_finished=done, owner=owner)


class Sync(unittest.TestCase):
    def setUp(self):
        # The first story in each scope is on my todo list.
        self.scopes = {('a', '1'): ['10', '11']}
        self.periods = {}
        self.failures = set()
        self.nodes = {}
        self.visits = []
        for guard in (patch.object(sync.api.subprocess, 'run', side_effect=AssertionError('offline')),
                      patch.object(sync.api, 'call', self.call)):
            guard.start()
            self.addCleanup(guard.stop)

    def call(self, resource, operation, **args):
        space = args.get('project_key')
        ident = args.get('work_item_id')
        num = args.get('page_num')
        if (operation, space, ident) in self.failures:
            raise PermissionError()
        if resource == 'auth':
            return dict(authenticated=True, host='example.invalid')
        if resource == 'user':
            return dict(user_key=ME)
        if resource == 'mywork':
            rows = [dict(project_key=s, work_item_info=dict(work_item_type_key='story',
                         work_item_id=ids[0])) for (s, _), ids in self.scopes.items()]
            return dict(total=len(rows), list=rows if num == 1 else [])
        if operation == 'meta-fields':
            sprint = args['work_item_type'] == 'sprint'
            return page([dict(field_key=space + ('-period' if sprint else '-app'),
                              field_name='迭代周期' if sprint else '发布应用')])
        if operation == 'query':
            sid = re.search(r'<id:(\d+)>', args['mql'])[1]
            ids = self.scopes[space, sid]
            if 'current_login_user' in args['mql']:
                ids = ids[:1]
            rows = [dict(moql_field_list=[dict(key='work_item_id', value=dict(long_value=i))])
                    for i in ids]
            return dict(list=[dict(count=len(rows))], data={'1': rows})
        if operation == 'get':
            attr = dict(owned_project=dict(key=space), work_item_id=ident, work_item_name='同名迭代')
            if (space, ident) in self.scopes:
                self.assertEqual(args['fields'], [space+'-period'])
                start, end = self.periods.get(ident, (0, 0))
                def date(offset):
                    return dict(iso_time=str(dt.date.today() + dt.timedelta(days=offset)))
                fields = [dict(name='迭代周期', value=dict(start_time=date(start), end_time=date(end)))]
            else:
                links = [dict(id=int(c)) for (s, c), ids in self.scopes.items()
                         if s == space and ident in ids]
                if len(args['fields']) > 1:
                    self.assertIn(space+'-app', args['fields'])
                fields = [dict(key='planning_sprint', name='关联迭代', value=links)]
                attr.update(work_item_name=space+'-'+ident, work_item_status=dict(name='开发'),
                            work_item_mod='状态流' if ident == '12' else '节点流',
                            role_members=[dict(name='测试负责人', members=[dict(user_key=QA, name='小周')]),
                                          dict(name='开发', members=[dict(key=DEV, name='小周')])])
            return dict(work_item_attribute=attr, work_item_fields=fields)
        if operation == 'get-node':
            self.assertEqual(args['need_sub_task'], 'true')
            key = space, ident, num
            self.visits.append(key)
            result = self.nodes.get(key, page([node()]))
            if isinstance(result, Exception):
                raise result
            return result
        self.fail((resource, operation))

    def test_parallel_scopes_prefer_open_personal_task_then_stable_tie(self):
        self.scopes.update({('a', '2'): ['10'], ('b', '1'): ['10']})
        self.nodes['b', '10', 1] = page([node(task([dict(username=ME)]))])
        data = sync.read()
        self.assertEqual(data['items'][0]['title'], 'b-10')
        self.assertEqual(data['items'][0]['tasks'][0]['owners'], ['我'])
        self.assertEqual(data['unavailableCount'], 0)
        self.assertEqual(data['cycleId'], '1')
        first, second = data['alternatives']
        self.assertEqual([first['cycleId'], second['cycleId']], ['1', '2'])
        self.assertEqual(first['account'], second['account'])
        self.assertEqual(first['account'], hashlib.sha256(('example.invalid|'+ME+'|a').encode()).hexdigest()[:24])
        self.assertNotEqual(first['account'], data['account'])
        self.assertEqual(set(first), {'items', 'account', 'cycleId', 'updated', 'period', 'sprint'})
        self.assertEqual([i['title'] for i in second['items']], ['a-10'])
        self.assertEqual(self.visits.count(('a', '10', 1)), 1)
        self.nodes['b', '10', 1] = page([node(task([dict(username=ME)], True))])
        self.scopes = dict(reversed(list(self.scopes.items())))
        again = sync.read()
        self.assertEqual((again['account'], again['cycleId']), (first['account'], '1'))

    def test_peer_workflows_pagination_and_scoped_identities(self):
        self.scopes = {('a', '1'): ['10','11','12'], ('b', '1'): ['10']}
        self.nodes['a', '11', 1] = page([node(task(json.dumps([dict(username=DEV)]), True))], True)
        self.nodes['a', '11', 2] = page([node(task([dict(username=QA)], True))])
        self.nodes['a', '12', 1] = page([node(task([dict(key=QA)]))])
        data = sync.read()
        mine, peer, other = data['items']
        self.assertFalse(peer['mine'] or peer['todo'] or peer['workflowIncomplete'])
        self.assertEqual(peer['apps'], ['web-demo'])
        self.assertTrue(peer['config'])
        dev, qa = peer['tasks']
        self.assertEqual(dev['owners'], qa['owners'])
        self.assertTrue(dev['ownerIds'])
        self.assertTrue(set(dev['ownerIds']).isdisjoint(peer['qaOwnerIds']))
        self.assertEqual(qa['ownerIds'], peer['qaOwnerIds'])
        self.assertEqual(mine['qaOwnerIds'], other['tasks'][0]['ownerIds'])
        self.assertNotEqual(peer['qaOwnerIds'], data['alternatives'][0]['items'][0]['qaOwnerIds'])
        self.assertEqual(peer['qaOwnerIds'], sync.read()['items'][1]['qaOwnerIds'])
        for raw in (ME, QA, DEV):
            self.assertNotIn(raw, json.dumps(data))

    def test_bad_owners_and_failed_later_page_preserve_verified_tasks(self):
        self.nodes['a', '10', 1] = TimeoutError()
        self.nodes['a', '11', 1] = page([node(task('broken'), task([dict(name='小周')]),
                                                 task([dict(username=QA)]))], True)
        self.nodes['a', '11', 2] = PermissionError()
        data = sync.read()
        self.assertEqual(data['unavailableCount'], 0)
        self.assertTrue(all(i['workflowIncomplete'] for i in data['items']))
        first, peer = data['items']
        self.assertEqual(first['tasks'], [])
        self.assertEqual([t['ownerIds'] for t in peer['tasks']], [[], [], peer['qaOwnerIds']])

    def test_discovery_and_scope_failures_are_isolated(self):
        self.scopes.update({('a','2'): ['20'], ('b','1'): ['10'], ('c','1'): ['10'],
                            ('d','1'): ['10'], ('e','1'): ['10'], ('f','1'): ['10']})
        self.failures = {('get','a','2'), ('meta-fields','b',None), ('query','c',None),
                         ('get','d','10'), ('get','a','11')}
        data = sync.read()
        self.assertEqual(data['unavailableCount'], 5)
        self.assertEqual(data['items'][0]['title'], 'e-10')
        self.assertEqual(data['alternatives'][0]['items'][0]['title'], 'f-10')
        self.assertCountEqual(self.visits, [('e','10',1), ('f','10',1)])

    def test_wrong_space_and_stale_reverse_links_exclude_only_affected_scopes(self):
        self.scopes.update({('a','2'): ['10'], ('b','1'): ['10','11']})

        def changed(space, ident, fields):
            data = self.call('workitem', 'get', project_key=space, work_item_id=ident, fields=fields)
            if space == 'b' and ident == '11':
                data['work_item_attribute']['owned_project']['key'] = 'a'
            if space == 'a' and ident == '10' and len(fields) > 1:
                data['work_item_fields'][0]['value'] = [dict(id=2)]
            return data

        with patch.object(sync.api, 'get', changed):
            data = sync.read()
        self.assertEqual(data['cycleId'], '2')
        self.assertEqual(data['unavailableCount'], 2)
        self.assertEqual(data['alternatives'], [])
        self.assertEqual(self.visits, [('a', '10', 1)])

    def test_empty_and_truncated_workflows_never_confirm_coverage(self):
        self.nodes['a', '10', 1] = page([])
        for number in range(1, 101):
            self.nodes['a', '11', number] = page([node()], True)
        data = sync.read()
        self.assertTrue(all(i['workflowIncomplete'] for i in data['items']))
        self.assertEqual(len(data['items'][1]['stages']), 100)
        self.assertNotIn(('a','11',101), self.visits)

    def test_missing_subtasks_and_malformed_sibling_leave_coverage_unknown(self):
        missing = node()
        del missing['sub_tasks']
        self.nodes['a', '10', 1] = page([missing])
        self.nodes['a', '11', 1] = page([node({}, task([dict(username=QA, name=QA)]))])
        first, peer = sync.read()['items']
        self.assertTrue(first['workflowIncomplete'] and peer['workflowIncomplete'])
        self.assertEqual(peer['tasks'][0]['ownerIds'], peer['qaOwnerIds'])
        self.assertNotIn(QA, json.dumps(peer))

    def test_all_failed_never_replaces_last_snapshot(self):
        self.scopes['a','2'] = ['20']
        self.failures = {('query','a',None)}
        with patch.object(sync, 'atom') as write, self.assertRaises(ValueError):
            sync.main(None)
        write.assert_not_called()

    def test_failed_period_lookup_cannot_replace_snapshot_with_past_sprint(self):
        self.scopes['a','2'] = ['20']
        self.periods['2'] = (-3,-1)
        self.failures = {('get','a','1')}
        with patch.object(sync, 'atom') as write, self.assertRaises(ValueError):
            sync.main(None)
        write.assert_not_called()

    def test_current_first_then_only_latest_past_ties(self):
        self.scopes.update({('a', '2'): ['20'], ('a', '3'): ['30'], ('a', '4'): ['40']})
        self.periods = {'2': (-5,-1), '3': (-2,-1), '4': (1,4)}
        self.assertEqual(sync.read()['alternatives'], [])
        self.periods['1'] = (-6,-3)
        data = sync.read()
        self.assertEqual([s['cycleId'] for s in [data]+data['alternatives']], ['2','3'])

    def test_cli_counts_parallel_scopes_without_identifiers(self):
        self.scopes['b','1'] = ['10']
        with redirect_stdout(io.StringIO()) as out:
            sync.api.main()
        self.assertEqual(out.getvalue().count('周期内候选'), 2)
        self.assertNotIn('同名迭代', out.getvalue())


class Pacing(unittest.TestCase):
    def test_retry_and_deadline_share_rate_limit(self):
        api = sync.api
        clock = [10.]
        def advance(seconds):
            clock[0] += seconds
        replies = [SimpleNamespace(returncode=1, stdout=b'SERVER_CALL_FAILED', stderr=b''),
                   SimpleNamespace(returncode=0, stdout=b'{}')]
        with patch.object(api, '_next_call', 0), patch.object(api.time, 'monotonic', lambda: clock[0]), \
                patch.object(api.time, 'sleep', advance), patch.object(api.subprocess, 'run', side_effect=replies) as run, \
                api.budget(.5):
            api.call('workflow', 'get-node')
            self.assertAlmostEqual(clock[0], 10.34)
            self.assertAlmostEqual(run.call_args.kwargs['timeout'], .16)
            with self.assertRaises(TimeoutError):
                api.call('workflow', 'get-node')
            self.assertEqual(run.call_count, 2)
