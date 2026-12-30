"""Private, single-user loopback service. No directory serving or request logs."""
import base64
import hashlib
import concurrent.futures as futures
import copy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parent
HOME = Path.home() / 'Library/Application Support/Workthread'
ADDRESS = '127.0.0.1'
PORT = 19375


def require(ok):
    if not ok:
        raise ValueError()


def atomic(path, value):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as out:
        json.dump(value, out)
    os.replace(out.name, path)


class Workspace:
    def __init__(self, home=HOME):
        self.home = home
        self.path = home/'latest.json'
        self.lock = threading.Condition()
        self.rev = 1
        self.epoch = 0
        self.busy = self.failed = False
        self.last_sync = 0
        self.scopes = {}
        self.saved = {}
        self.mail = {}
        self.sent = {}
        self.jobs = {}
        self.pool = futures.ThreadPoolExecutor(3)
        self.sync_pool = futures.ThreadPoolExecutor(1)
        self.ranks = {}
        self.bridge = None
        if self.path.is_file():
            self.load()

    def load(self):
        raw = json.loads(self.path.read_bytes())
        rows = [raw, *raw.pop('alternatives', [])]
        scopes = {}
        for row in rows:
            account = row['account']
            require(re.fullmatch('[a-f0-9]{24}', account) and row['items'])
            key = (account, row.get('cycleId', ''))
            require(key not in scopes and (len(rows)==1 or key[1]))
            scopes[key] = row
        labels = [{k:r[k] for k in ('account','cycleId','sprint','period') if k in r} for r in rows]
        for row in rows:
            row.update(cycles=labels, unavailableCount=raw.get('unavailableCount',0))
        accounts = {a for a,_ in scopes}
        self.mail = {a:m for a,m in self.mail.items() if a in accounts}
        self.saved = {a:s for a,s in self.saved.items() if a in accounts}
        self.scopes = scopes
        self.epoch += 1
        self.jobs.clear()

    def change(self):
        self.rev += 1
        self.lock.notify_all()

    def state(self, account):
        if account not in self.saved:
            path = self.home/f'workthread-{account}.json'
            self.saved[account] = json.loads(path.read_bytes()) if path.exists() else {'records':{}}
        return self.saved[account]

    def sync(self):
        if self.busy:
            return
        self.busy = True
        self.last_sync = time.monotonic()
        self.change()

        def run():
            ok = False
            try:
                subprocess.run([sys.executable,'-B',str(ROOT/'sync.py'),str(self.path)],
                               timeout=180, check=True, stdout=subprocess.DEVNULL)
                with self.lock:
                    self.load()
                ok = True
            finally:
                with self.lock:
                    self.failed = not ok
                    self.busy = False
                    self.change()
        self.pool.submit(run)

    def refresh(self):
        if (not self.path.exists() or time.time()-self.path.stat().st_mtime>=1800) and (
                not self.last_sync or time.monotonic()-self.last_sync>=300):
            self.sync()

    def incoming(self, packet):
        account = packet['account']
        if not any(a==account for a,_ in self.scopes):
            return
        old = self.mail.get(account,{})
        rows = packet['rows'] if packet['live'] else []
        valid = {r['id'] for r in rows if not r.get('blocked')}
        prior = {r['id'] for r in old.get('rows',[])}
        keep = valid | set(packet.get('evicted') or [])
        if rows and 'evicted' not in packet and len(rows)==100 and valid-prior:
            keep |= prior
        session = rows[0]['id'].partition('/')[0]+'/' if rows else None
        edits = {k:v for k,v in old.get('edits',{}).items() if session and k.startswith(session)
                 and (k in keep or k not in prior and k not in {r['id'] for r in rows})}
        current = dict(rows=rows, live=packet['live'], evicted=packet.get('evicted'), edits=edits)
        self.sent[account] = time.monotonic()
        if current!=old:
            self.mail[account]=current
            self.change()
            if any(r['id'] not in prior and not any(r.get(k) for k in ('blocked','replay','sample')) for r in rows):
                self.refresh()

    def start_bridge(self):
        self.bridge = subprocess.Popen([str(ROOT.parent/'MacOS'/'Bridge')], stdin=subprocess.PIPE, stdout=subprocess.PIPE)

        def read():
            for line in self.bridge.stdout:
                msg = json.loads(line)
                with self.lock:
                    if 'scores' in msg:
                        job = self.ranks.pop(msg['id'],None)
                        if job:
                            job.set_result(msg['scores'])
                    else:
                        self.incoming(msg)
            os._exit(2)  # launchd restarts both halves together.
        threading.Thread(target=read,daemon=True).start()

    def edit(self, row, msg):
        account = row['account']
        key, field, value = msg['id'],msg['field'],msg['value']
        require(isinstance(value,str) and len(value)<=50000)
        if field=='mail':
            box = self.mail[account]
            require(key in box['edits'] or any(r['id']==key and not r.get('blocked') for r in box['rows']))
            record = box['edits']
            field = key
        else:
            require(field in ('note','question','draft','brief') and any(i['id']==key for i in row['items']))
            saved = copy.deepcopy(self.state(account))
            record = saved.setdefault('records',{}).setdefault(key,{})
        requested = None if msg.get('remove') else value
        if record.get(field) == requested:
            return {'version':self.rev}
        if record.get(field) != msg.get('base'):
            return {'conflict':True}
        if requested is None:
            record.pop(field,None)
        else:
            record[field] = requested
        if msg['field']!='mail':
            saved['selected']=key
            atomic(self.home/f'workthread-{account}.json',saved)
            self.saved[account]=saved
        self.change()
        return {'version':self.rev}

    def lookup(self, row, msg):
        op = msg['op']
        query = {'account':row['account']}
        if op=='research':
            require(any(x['id']==msg['item'] for x in row['items']))
            query.update(item=msg['item'],updated=row['updated'],sprint=row['sprint'])
            if row.get('cycleId'):
                query['cycleId']=row['cycleId']
            key = (query['account'],row.get('cycleId'),msg['item'])
            if key in self.jobs and time.monotonic()-self.jobs[key][0]<300:
                return self.jobs[key][1]
        else:
            texts = msg['texts']
            require(isinstance(msg['query'],str) and isinstance(texts,list) and all(isinstance(t,str) for t in texts))
            query.update(query=msg['query'][:900], texts=texts[:128])
            if op=='rank':
                require(len(self.ranks)<32)
                token=secrets.token_hex(12)
                job=futures.Future()
                self.ranks[token]=job
                self.bridge.stdin.write(json.dumps(dict(query,id=token)).encode()+b'\n')
                self.bridge.stdin.flush()
                return job
            require(op=='advise')
            if not (self.home/('answer-agent-'+row['account']+'.json')).is_file():
                answer=futures.Future()
                answer.set_result({})
                return answer
        def run():
            script='research.py' if op=='research' else 'adviser.py'
            result=subprocess.run([sys.executable,'-B',str(ROOT/script)],input=json.dumps(query).encode(),
                                  capture_output=True,timeout=55,cwd=ROOT,check=True)
            require(len(result.stdout)<=256000)
            return json.loads(result.stdout)
        task=self.pool.submit(run)
        if op=='research':
            self.jobs[key]=(time.monotonic(),task)
        return task

    def call(self, msg):
        op=msg['op']
        scope=(msg.get('account'),msg.get('cycleId',''))
        with self.lock:
            if op=='watch':
                if not msg.get('rev'):
                    self.refresh()
                self.lock.wait_for(lambda:self.rev!=msg.get('rev'),timeout=22)
                if self.rev==msg.get('rev'):
                    return {'rev':self.rev,'online':time.monotonic()-self.sent.get(scope[0],-1000)<95}
                row=self.scopes.get(scope) or next(iter(self.scopes.values()),None)
                result=dict(rev=self.rev,busy=self.busy,failed=self.failed,epoch=self.epoch)
                if row:
                    a=row['account']
                    result.update(snapshot=row if msg.get('epoch')!=self.epoch or scope not in self.scopes else None,
                                  saved=self.state(a),mail=copy.deepcopy(self.mail.get(a)),
                                  online=time.monotonic()-self.sent.get(a,-1000)<95)
                return result
            if op=='sync':
                self.sync()
                return {}
            row=self.scopes[scope]
            require(self.epoch==msg['epoch'])
            if op=='select':
                require(any(i['id']==msg['item'] for i in row['items']))
                saved=dict(self.state(scope[0]),selected=msg['item'])
                atomic(self.home/f'workthread-{scope[0]}.json',saved)
                self.saved[scope[0]]=saved
                return {}
            if op=='edit':
                return self.edit(row,msg)
            task=self.lookup(row,msg)
            epoch=self.epoch
        value=task.result(timeout=60)
        with self.lock:
            require(epoch==self.epoch)
            return value


class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def setup(self):
        self.request.settimeout(12)
        super().setup()

    def send(self,code,body=b'',mime='application/json'):
        self.send_response(code)
        self.send_header('Content-Type',mime+'; charset=utf-8')
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Referrer-Policy','same-origin')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Content-Security-Policy',self.server.policy)
        self.end_headers()
        self.wfile.write(body)

    def valid(self):
        return self.headers.get_all('Host')==[self.server.host]

    def owner(self):
        # Check the connecting socket, not the listener. Other local users cannot bootstrap.
        port=self.client_address[1]
        rows=subprocess.run(['/usr/sbin/lsof','-nP','-a','-u',str(os.getuid()),
                             '-iTCP@127.0.0.1:'+str(port),'-Fn'],capture_output=True,timeout=4)
        return ('n127.0.0.1:'+str(port)+'->'+self.server.host).encode() in rows.stdout.splitlines()

    def do_GET(self):
        if not self.valid() or self.path!='/' or self.headers.get('Sec-Fetch-Dest','document')!='document':
            return self.send(404)
        if not self.owner():
            return self.send(403)
        self.send(200,self.server.html,'text/html')

    def do_POST(self):
        if not (self.valid() and self.path=='/rpc' and self.headers.get('Origin')=='http://'+self.server.host
                and self.headers.get('Sec-Fetch-Site','same-origin')=='same-origin'
                and self.headers.get('Content-Type')=='application/json'
                and secrets.compare_digest(self.headers.get('X-Workthread',''),self.server.token)):
            return self.send(403)
        try:
            n=int(self.headers['Content-Length'])
            require(0<n<=200000)
            msg=json.loads(self.rfile.read(n))
            result=self.server.workspace.call(msg)
            body=json.dumps(result,ensure_ascii=False).encode()
        except Exception:
            return self.send(409)
        self.send(200,body)


class Server(ThreadingHTTPServer):
    def __init__(self, workspace, port=PORT):
        super().__init__((ADDRESS,port), Handler)
        self.host=ADDRESS+':'+str(self.server_port)
        self.workspace=workspace
        self.token=secrets.token_urlsafe(32)
        self.html=(ROOT/'web.html').read_bytes().replace(b'__SESSION__',self.token.encode())
        scripts=re.findall(rb'<script>(.*?)</script>', self.html, re.S)
        hashes=["'sha256-"+base64.b64encode(hashlib.sha256(s).digest()).decode()+"'" for s in scripts]
        self.policy="frame-ancestors 'none'; object-src 'none'; base-uri 'none'; script-src "+' '.join(hashes)

    def handle_error(self,*args):
        pass


if __name__=='__main__':
    os.umask(0o077)
    HOME.mkdir(exist_ok=True,parents=True)
    work=Workspace()
    server=Server(work)
    work.start_bridge()
    server.serve_forever()
