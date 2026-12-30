import json
from pathlib import Path
import sys
import tempfile
import unittest
from desktop.adviser import advise


class AdapterTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.item = {'account':'a'*24,'query':'这个页面支持吗？','texts':['支持扫码支付。']}
        self.conf = self.home / ('answer-agent-'+self.item['account']+'.json')

    def install(self, plan, consent=True):
        # A real stdio process with no network, model or account access.
        program = ('import sys,json; p=json.load(sys.stdin); assert set(p)=='
                   '{"schema","allowed","question","passages"}; '
                   'assert p["schema"]=="workthread.route.v1"; print('+repr(json.dumps(plan))+')')
        self.conf.write_text(json.dumps({'allowContext':consent,'argv':[sys.executable,'-c',program]}))
        self.conf.chmod(0o600)

    def test_unconfigured_and_consent(self):
        self.assertFalse(advise(self.home,self.item))
        self.install({'intent':'git'},False)
        self.assertFalse(advise(self.home,self.item))

    def test_two_compatible_bounded_plans(self):
        for plan in [{'intent':'progress'},{'intent':'spec','passage':0}]:
            self.install(plan)
            self.assertEqual(advise(self.home,self.item),plan)

    def test_invalid_or_action_output(self):
        for bad in [{'intent':'spec','passage':1},{'intent':'git','command':'do not run'},
                    {'intent':'release','text':'已经上线'},{'intent':'send'}]:
            self.install(bad)
            self.assertFalse(advise(self.home,self.item))

    def test_private_query_or_untrusted_path(self):
        self.install({'intent':'git'})
        self.assertFalse(advise(self.home,dict(self.item,query='密码在这里')))
        self.conf.chmod(0o666)
        self.assertFalse(advise(self.home,self.item))

    def test_three_cli_stdin_translators(self):
        import subprocess
        from pathlib import Path
        helper=Path(__file__).with_name('harness.py')
        proxy=self.home/'cli'
        proxy.write_text('#!'+sys.executable+"""
import json,sys
assert '例句' not in ' '.join(sys.argv)
question=json.loads(sys.stdin.read().splitlines()[-1])['question']
assert question=='例句'
assert any(x in sys.argv for x in ('--sandbox','headless'))
print(json.dumps({'intent':'progress'}))
""")
        proxy.chmod(0o700)
        for kind in ['codex','dsh','agy']:
            out=subprocess.check_output([sys.executable,str(helper),kind,str(proxy)],input=json.dumps(
                {'schema':'workthread.route.v1','question':'例句','allowed':['progress'],'passages':[]}).encode())
            self.assertEqual(json.loads(out),{'intent':'progress'})
