"""Synthetic plan, release checks and private adapter isolation."""
from pathlib import Path
import os
import tempfile
import time
import unittest
from unittest.mock import patch

if __package__:
    from . import inventory as inv, platforms, research, reverse
else:
    import inventory as inv, platforms, research, reverse

ITEM=dict(id='12345678',title='商城购物车多币种结算改造',mine=True)
SNAP=dict(account='a'*24,period=['2025-01-01','2025-01-09'],items=[ITEM])
PLAN="""# 商城购物车多币种结算改造
| 模块一：前端 | `store-ui` | 调整 | 需发版 |
| 模块二：数据源 | 2 调整 | 增加币种参数 | 平台保存生效 |
| 模块三：工单 | 3 张表单 | 增加币种字段 | 平台保存并发布 |
| 模块四：aPaaS | 页面<br>bid=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa（基线 v2） | 修改页面 | 保存并发布（不改其他） |
| 金额 | `money_count` | 新增 | yes |
| 隐藏 | `money_secret_field` | 新增（隐藏） | no |
不新增展示 `money_secret_field`
### 节点适用矩阵
| 入口 (2201) ~ 审核 (2203) | short | ✅ |
### 发布顺序（test 先行，验收后再上 prod）
1. 确认后端就绪：部署 `cart-api`，不改 `old-api`。
2. 通知 QA 留样后发前端：QA 确认 Case 2 留样。
3. 验收完成
```
4. 发布 bogus-api
```
### 其他
1. 这不是发布步骤
"""
HEAD='a'*40
NEW='b'*40
LINK=dict(repo=Path('cart-api'),sha=HEAD,branch='feat/checkout')
HOST='git.example.invalid'


class Inventory(unittest.TestCase):
    def test_extract_order_and_counts_without_execution(self):
        view,targets=inv.parse(PLAN,{'store-ui','cart-api','old-api','bogus-api'})
        self.assertEqual(set(view['declared']),{'cart-api','store-ui'})
        self.assertEqual(len(view['configs']),3)
        self.assertEqual(view['configs'][0]['change'],'增加币种参数')
        self.assertEqual(len(view['steps']),3)
        self.assertIn('Case 2',view['gates'][0]['label'])
        self.assertEqual(view['gates'][0]['caseId'],'2')
        self.assertEqual(targets['forms'],[2201,2202,2203])
        self.assertEqual(targets['baseline'],2)
        self.assertEqual(len(targets['hidden']),1)
        self.assertNotIn('a'*32,str(view))

    def test_qa_sample_case_must_be_unambiguous(self):
        plan="""# 发布顺序
1. QA 留样 case2 前禁止切换前端
2. QA 留样后切换前端：Case 20
3. QA 留样后切换前端
4. QA 留样后切换前端：Case 3 和 Case 4
### 其他
前置红线 QA 留样 CASE 05 后才能切换前端
"""
        gates=inv.parse(plan,set())[0]['gates']
        self.assertEqual([(g['line'],g['caseId']) for g in gates],
                         [(2,'2'),(3,'20'),(4,None),(5,None),(7,'05')])
        self.assertIn('Case 4',gates[3]['label'])
        duplicate=inv.parse(plan+'前置红线 QA 留样 Case 2 后才能切换前端',set())[0]['gates']
        self.assertIsNone(duplicate[0]['caseId'])
        for token in ('ShowCase 2','Case 2a','Case 2.1','Case 2、3'):
            gate=inv.parse('前置红线 QA 留样后切换前端 '+token,set())[0]['gates'][0]
            self.assertIsNone(gate['caseId'],token)

    def test_numbered_sample_does_not_hide_an_unnumbered_requirement(self):
        lines=['# 发布顺序', '1. QA 留样后切换前端：Case 8', '',
               '前置红线：QA 未留样禁止切换前端']
        gates=inv.parse('\n'.join(lines),set())[0]['gates']
        self.assertEqual([(g['caseId'],g['line']) for g in gates],[('8',2),(None,4)])
        lines.extend([lines[-1],'前置红线：QA 未完成另一批留样禁止切换前端'])
        self.assertEqual([g['line'] for g in inv.parse('\n'.join(lines),set())[0]['gates']],[2,4,6])

    def test_no_guess_from_order_or_ambiguous_plan(self):
        self.assertEqual(inv.parse('# 说明\n1. 用户界面\n2. 登录',set())[0]['steps'],[])
        with tempfile.TemporaryDirectory() as path:
            root=Path(path)
            for slug in ('checkout-first','checkout-second'):
                dir=root/'features'/slug
                dir.mkdir(parents=True)
                (dir/'spec.md').write_text(PLAN)
            self.assertIsNone(inv.locate(ITEM,SNAP,{root,root/'cart'}))
            self.assertIsNone(inv.locate(dict(ITEM,mine=False),SNAP,{root,root/'cart'}))

    def test_topic_must_be_unique_and_not_a_revert(self):
        def run(subject,items):
            with patch.object(reverse,'_heads',return_value=[('feat/checkout',HEAD,'2025-01-05')]), \
                 patch.object(reverse.gl,'_git',return_value=(HEAD+'\x002025-01-04\x00'+subject).encode()):
                return inv.dependency(LINK['repo'],ITEM,dict(SNAP,items=items),time.monotonic()+3)
        self.assertIsNotNone(run(ITEM['title'],[ITEM]))
        self.assertIsNone(run('Revert '+ITEM['title'],[ITEM]))
        self.assertIsNone(run(ITEM['title'],[ITEM,dict(ITEM,id='12345679')]))
        self.assertIsNone(run('其他需求', [ITEM]))

    def test_only_direct_non_reverted_advance(self):
        with patch.object(reverse,'_origin',return_value=(HOST,'group/cart-api')):
            for parents,title,ok in [([HEAD],'follow-up',True),([NEW],'other',False),
                                      ([HEAD],'revert feature',False),([NEW,HEAD],'merge',False)]:
                with patch.object(reverse.gl,'_get',return_value=dict(id=NEW,title=title,parent_ids=parents)):
                    self.assertEqual(bool(inv.pin(LINK,HOST,time.monotonic()+3)),ok)

    def test_ark_short_revision_requires_full_resolution(self):
        version='Version Status Branch CommitId\nv2 成功 feat/checkout aaaaaaaa'
        pipe='ID 发布制品\n7 name test 2025-01-02 12:00 v2 successful_end'
        for sha in (HEAD,NEW):
            with patch.object(reverse,'_origin',return_value=(HOST,'group/cart-api')), \
                 patch.object(reverse.gl,'_get',return_value={'id':sha}), \
                 patch.object(platforms,'_tool',side_effect=[version,pipe]):
                result=platforms._ark(dict(LINK,verified=True))
                if sha==NEW:self.assertIsNone(result)
                else:self.assertEqual((result['environment'],result['result']),('test','success'))

    def test_adapter_rejects_world_readable_and_drops_text(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path,'home',return_value=Path(tmp)):
            p=Path(tmp)/'Library/Application Support/Workthread'/('config-read-'+SNAP['account']+'.py')
            p.parent.mkdir(parents=True)
            p.write_text('print(\'{"forms":2,"pageVersion":true,"private":"ignored","created":-1}\')')
            os.chmod(p,0o644)
            self.assertEqual(inv.probe(SNAP['account'],{'forms':[1]}),{})
            os.chmod(p,0o600)
            self.assertEqual(inv.probe(SNAP['account'],{'forms':[1]}),{'forms':2})

    def test_one_inaccessible_project_does_not_erase_others(self):
        def lookup(link,profile):
            if link['repo'].name=='cart-api':raise TimeoutError
            return dict(platform='FX',environment='test',state='confirmation')
        links=[dict(LINK,repo=Path(n),proof='ok',via='Git',at='2025-01-03') for n in ('cart-api','store-ui')]
        with patch.object(inv.delivery,'_discover',return_value=(set(),[],False)), \
             patch.object(reverse,'discover',return_value=links),patch.object(platforms,'lookup',lookup):
            _,checks,view=research.trace(ITEM,SNAP,[],{})
            self.assertEqual(len(view['services']),2)
            self.assertEqual([c['repo'] for c in checks],['store-ui'])
