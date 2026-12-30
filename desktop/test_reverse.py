"""Synthetic release evidence. No access to the user's apps, browser or API."""
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

if __package__:
    from . import delivery, platforms, reverse
else:
    import delivery, platforms, reverse

ITEM = dict(id='12345678', title='纸飞机跨地区航线编辑器', mine=True)
PERIOD = ['2025-01-01', '2025-01-16']
AT = '2025-01-07T02:00:00Z'
HEAD = 'a'*40
MERGE = 'b'*40
BRANCH = 'feat/airplane-route'
MR = dict(source_project_id=3, target_project_id=3, source_branch=BRANCH, target_branch='sprint/demo',
          sha=HEAD, merge_commit_sha=MERGE, state='merged', iid=17, merged_at=AT, title='补充航线编辑')
PROFILE = dict(fxOrigin='https://release.invalid', default='ark',
               fx={'demo': dict(repository='git.invalid/group/demo', id='12')})


class Reverse(unittest.TestCase):
    def setUp(self):
        tree = tempfile.TemporaryDirectory()
        self.addCleanup(tree.cleanup)
        self.root = Path(tree.name)
        self.repo = self.root / 'demo'
        (self.root / '.git').mkdir()
        (self.repo / '.git').mkdir(parents=True)
        (self.root / 'repos.yaml').write_text('repos:\n  - name: demo\n  - name: ../escape\n')
        self.plan = self.root / 'features/airplane-route/spec.md'
        self.plan.parent.mkdir(parents=True)
        self.plan.write_text('# '+ITEM['title']+'设计\n demo/src/route.vue')
        self.refs = [(BRANCH, HEAD, AT)]
        self.subject = 'feat: 编辑航线'
        self.path = 'src/route.vue'

    def local(self, scope=None):
        def git(repo, deadline, op, *args):
            if op == 'log':
                return (HEAD+'\0'+'c'*40+'\0'+self.subject).encode()
            self.assertEqual(op, 'diff-tree')
            return (self.path+'\0').encode()
        with patch.object(reverse, '_heads', return_value=self.refs), patch.object(reverse.gl, '_git', git):
            return reverse.local_links(ITEM, scope or [ITEM], PERIOD, {self.root,self.repo}, time.monotonic()+2)

    def test_plan_no_ticket_and_private_details(self):
        self.assertEqual(delivery._declared(self.root), {'demo'})
        self.assertIn(self.repo, delivery._discover([self.root])[0])
        fact, = reverse.describe(self.local())
        self.assertEqual(fact['branch'], BRANCH)
        for private in (ITEM['title'], self.path, self.subject, str(self.root)):
            self.assertNotIn(private, str(fact))

    def test_independent_signals_required(self):
        self.assertFalse(self.local([ITEM,dict(ITEM,id='87654321')]))
        self.path = 'src/route'
        self.assertFalse(self.local())
        self.path = 'src/route.vue'
        self.subject = '修复 需求87654321'
        self.assertFalse(self.local())
        self.subject = '其他'
        self.refs.append((BRANCH,MERGE,'2023-01-01T00:00:00Z'))
        self.assertFalse(self.local())
        self.refs = [('feat/other',HEAD,AT)]
        self.assertFalse(self.local())

    def test_direct_id_ignores_diverged_refs(self):
        refs = [('feat/12345678',HEAD,AT)]
        with patch.object(reverse,'_heads',return_value=refs), patch.object(reverse.gl,'_matches',return_value=True):
            self.assertEqual(len(reverse.direct_links(ITEM, PERIOD, [self.repo], time.monotonic()+2)),1)
            refs.append(('feat/12345678',MERGE,AT))
            self.assertFalse(reverse.direct_links(ITEM, PERIOD, [self.repo], time.monotonic()+2))

    def test_all_sources_share_a_budget_and_only_exact_links_coalesce(self):
        snap=dict(items=[ITEM],period=PERIOD)
        plan=dict(repo=self.repo,branch=BRANCH,sha=HEAD)
        other=dict(plan,repo=self.root/'another')
        mr=reverse._mr(MR,3,BRANCH,HEAD,ITEM,[ITEM])
        project=('git.invalid','group/demo',3)
        with patch.object(reverse,'local_links',return_value=[plan]) as local, \
             patch.object(reverse,'direct_links',return_value=[dict(plan),other]) as direct, \
             patch.object(reverse,'mr_links',return_value=[dict(plan,mr=mr,project=project),
                         dict(other,branch='feat/other',sha=MERGE,mr=mr)]) as personal, \
             patch.object(reverse,'enrich') as enrich:
            start=time.monotonic()
            links=reverse.discover(ITEM,snap,[],repos=set())
        self.assertEqual(len(links),3)
        self.assertEqual((links[0]['mr'],links[0]['project']),(mr,project))
        self.assertEqual(enrich.call_args.args[0],[other])
        for source,index,seconds in ((local,4,10),(direct,3,3),(personal,4,10),(enrich,3,17)):
            self.assertLessEqual(source.call_args.args[index]-start,seconds+0.1)

    def test_discovery_failure_isolated_and_personal_lookup_only_for_mine(self):
        link=dict(repo=self.repo,branch=BRANCH,sha=HEAD)
        with patch.object(reverse,'local_links',side_effect=TimeoutError), \
             patch.object(reverse,'direct_links',return_value=[link]), \
             patch.object(reverse,'mr_links',side_effect=OSError) as personal, \
             patch.object(reverse,'enrich',side_effect=TimeoutError):
            for mine in (True,False):
                item=dict(ITEM,mine=mine)
                self.assertEqual(reverse.discover(item,dict(items=[item],period=PERIOD),[],repos=set()),[link])
            personal.assert_called_once()

    def test_mr_requires_exact_project_branch_and_sha(self):
        def verify(**changes):
            return reverse._mr(dict(MR,**changes),3,BRANCH,HEAD,ITEM,[ITEM])
        self.assertEqual(verify()['versions'],[HEAD,MERGE])
        for wrong in [dict(sha=MERGE),dict(source_project_id=9),dict(target_project_id=9),
                      dict(source_branch='other'),dict(merged_at=None),dict(description='工作项 87654321')]:
            self.assertIsNone(verify(**wrong))

    def test_archived_branch_via_personal_mr_unique_doc(self):
        url='https://demo.feishu.cn/docx/Example'
        item=dict(ITEM, docs={'PRD':url})
        row=dict(MR,description=url,created_at=AT)
        def recover(scope):
            with patch.object(reverse.gl,'_hosts',return_value={'git.invalid'}), \
                 patch.object(reverse.gl,'_get',side_effect=[[row],dict(id=3,path_with_namespace='group/demo')]), \
                 patch.object(reverse,'_origin',return_value=('git.invalid','group/demo')):
                return reverse.mr_links(item,scope,PERIOD,[self.repo],time.monotonic()+2)
        self.assertEqual(recover([item])[0]['mr']['iid'],17)
        self.assertFalse(recover([item,dict(item,id='23456789')]))

    def test_version_project_branch_and_stage(self):
        row=self.local()[0]
        row['mr']=reverse._mr(MR,3,BRANCH,HEAD,ITEM,[ITEM])
        overview=dict(app='12',repository='git.invalid/group/demo',
                      changes=[dict(path='/app/12/sprint/34',branch='sprint/demo')])
        detail=dict(app='12',branches=['sprint/demo'],version='12.34.1.bbbbbbbb',
                    stages=[dict(label='确认部署到测试环境',state='待确认')])
        def lookup(**updates):
            with patch.object(reverse,'_origin',return_value=('git.invalid','group/demo')), \
                 patch.object(platforms,'_page',side_effect=[overview,dict(detail,**updates)]):
                return platforms.lookup(row,PROFILE)
        self.assertEqual(lookup()['state'],'confirmation')
        self.assertEqual(lookup()['environment'],'test')
        self.assertEqual(lookup(stages=[])['state'],'version')
        self.assertEqual(lookup(stages=[dict(label='确认部署到生产环境',state='已完成')])['environment'],'unknown')
        for mismatch in [dict(app='1'),dict(branches=['main']),dict(version='12.34.1.cccccccc'),
                         dict(version='12.45.1.bbbbbbbb')]:
            self.assertIsNone(lookup(**mismatch))
        overview['repository']='git.invalid/other/demo'
        self.assertIsNone(lookup())

    def test_ark_version_and_test_pipeline_do_not_prove_success(self):
        row=dict(repo=self.root/'service',sha=HEAD,branch=BRANCH)
        versions='Version Status Branch CommitId\nv1 成功 '+BRANCH+' '+HEAD
        pipeline='ID 发布制品\n45 demo test build ok v1 now'
        with patch.object(reverse,'_origin',return_value=('git.invalid','group/service')), \
             patch.object(platforms,'_tool',side_effect=[versions,pipeline,versions.replace(HEAD,MERGE)]):
            result=platforms.lookup(row,PROFILE)
            self.assertEqual((result['state'],result['environment']),('pipeline','test'))
            self.assertIsNone(platforms.lookup(row,PROFILE))

    def test_ark_reused_version_is_neither_a_pipeline_match_nor_a_version(self):
        link=dict(repo=self.repo,sha=HEAD,branch=BRANCH,verified=True)
        header='Version Status Branch CommitId\n'
        pipeline='ID 发布制品\n7 demo test 2025-01-02 12:00 v1 successful_end'
        for sha in (HEAD, HEAD[:8]):
            good=f'v1 成功 {BRANCH} {sha}'
            for status in ('成功','失败'):
                bad=f'v1 {status} {BRANCH} {MERGE}'
                for rows in ([good,bad],[bad,good]):
                    with patch.object(platforms,'_tool',side_effect=[header+'\n'.join(rows),pipeline]) as run:
                        self.assertIsNone(platforms._ark(link))
                        run.assert_called_once()
        rows=[f'v1 成功 {BRANCH} {HEAD}']*2+[f'v1 成功 feat/other {MERGE}']
        with patch.object(platforms,'_tool',side_effect=[header+'\n'.join(rows),pipeline]):
            self.assertEqual(platforms._ark(link)['result'],'success')
