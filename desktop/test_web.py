from contextlib import closing
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import build
import web

class WebTest(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home=Path(folder.name)
        self.a='a'*24
        self.b='b'*24
        row=dict(account=self.a,cycleId='first',sprint='demo',updated='now',items=[{'id':'1'}])
        web.atomic(self.home/'latest.json',dict(row,alternatives=[dict(row,account=self.b)]))
        self.w=web.Workspace(self.home)
        self.s=dict(account=self.a,cycleId='first',epoch=1)
        self.e=dict(self.s,op='edit',id='1',field='note',value='A')

    def test_two_windows(self):
        self.w.call(self.e)
        self.assertTrue(self.w.call(dict(self.e,value='B'))['conflict'])
        self.w.call(dict(self.e,value='B',base='A'))
        other=web.Workspace(self.home)
        self.assertEqual(other.call(dict(self.s,op='watch'))['saved']['records']['1']['note'],'B')
        self.assertEqual(other.state(self.b),{'records':{}})
        self.assertEqual((self.home/f'workthread-{self.a}.json').stat().st_mode & 0o777,0o600)

    def test_stale_snapshot_and_scope(self):
        with self.assertRaises(ValueError):
            self.w.call(dict(self.e,epoch=0))
        with self.assertRaises(KeyError):
            self.w.call(dict(self.e,cycleId='unknown'))
        with self.assertRaises(ValueError):
            self.w.call(dict(self.e,id='orphan'))
        self.assertNotIn('alternatives',self.w.call(dict(self.s,op='watch',epoch=None))['snapshot'])

    def test_mail_is_ephemeral(self):
        packet=dict(account=self.a,live=True,rows=[dict(id='s/2',text='sample',sample=True)])
        with self.w.lock:
            self.w.incoming(packet)
        self.w.call(dict(self.e,id='s/2',field='mail',value='reply'))
        self.assertEqual(self.w.call(dict(self.s,op='watch'))['mail']['edits'],{'s/2':'reply'})
        self.assertIsNone(self.w.call(dict(self.s,op='watch',account=self.b))['mail'])
        self.assertEqual(web.Workspace(self.home).mail,{})
        self.assertFalse(list(self.home.glob('workthread-*.json')))
        with self.w.lock:
            self.w.incoming(dict(packet,rows=[dict(id='s/3',sample=True)],evicted=['s/2']))
            self.assertIn('s/2',self.w.mail[self.a]['edits'])
            self.w.incoming(dict(packet,live=False))
            self.assertFalse(self.w.mail[self.a]['edits'])

    def test_loopback_boundaries(self):
        (self.home/'web.html').write_text(build.web())
        with patch.object(web,'ROOT',self.home):
            srv=web.Server(self.w,0)
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        headers={'Origin':'http://'+srv.host,'Content-Type':'application/json','X-Workthread':srv.token}
        def fetch(path='/',method='GET',**extra):
            with closing(http.client.HTTPConnection(srv.host,timeout=4)) as c:
                c.request(method,path,json.dumps(dict(self.s,op='watch')),{**headers,**extra})
                r=c.getresponse()
                return r.status,r.read()
        with patch.object(web.Handler,'owner',return_value=False):
            self.assertEqual(fetch()[0],403)
        with patch.object(web.Handler,'owner',return_value=True):
            status,body=fetch()
            self.assertEqual(status,200)
            self.assertNotIn(self.a.encode(),body)
            self.assertNotIn(b'__SESSION__',body)
            self.assertEqual(fetch('/latest.json')[0],404)
            self.assertEqual(fetch(Host='example.org')[0],404)
            self.assertEqual(fetch(**{'Sec-Fetch-Dest':'iframe'})[0],404)
        for bad in ({'Origin':'null'},{'Origin':'https://example.org'},{'X-Workthread':'invalid'},
                    {'Sec-Fetch-Site':'cross-site'},{'Content-Type':'text/plain'}):
            self.assertEqual(fetch('/rpc','POST',**bad)[0],403)
        self.assertEqual(fetch('/rpc','POST')[0],200)

if __name__=='__main__':
    unittest.main()
