"""Provision once, then run with --finish after the worker has saved the pairing."""
import json,os,re,sys,secrets,base64,shutil
from pathlib import Path

os.umask(0o077)
home=Path.home()/'Library/Application Support/Workthread'
conf=json.loads(Path(sys.argv[1]).read_text())
if not re.fullmatch('[a-p]{32}',conf['id']) or not re.fullmatch('watch-[0-9a-f]{64}',conf['scope']):
    raise ValueError('invalid pairing')
conf['account']=json.loads((home/'latest.json').read_text())['account']
target=Path(sys.argv[2])
source=Path(__file__).resolve().parents[1]/'extension/.output/chrome-mv3'
if target.is_symlink() or any(p.is_symlink() for p in target.rglob('*')) or not target.is_dir():
    raise ValueError('invalid extension path')
if json.loads((target/'manifest.json').read_text())['name']!=json.loads((source/'manifest.json').read_text())['name']:
    raise ValueError('different extension')
if sys.argv[3:]==['--finish']:
    shutil.copyfile(source/'background.js',target/'background.js')
    sys.exit(0)
prior=home/'pair.json'
old=json.loads(prior.read_text()) if prior.exists() else {}
conf['key']=old.get('key') if all(old.get(k)==conf[k] for k in ['scope','id','account']) and old.get('key') else base64.b64encode(secrets.token_bytes(32)).decode()
prior.write_text(json.dumps(conf))
prior.chmod(0o600)
for f in sorted(source.rglob('*'),key=lambda p:p.name=='manifest.json'):
    if not f.is_file():continue
    d=target/f.relative_to(source)
    d.parent.mkdir(parents=True,exist_ok=True)
    if f.name=='background.js':
        d.touch(mode=0o600,exist_ok=True)
        d.chmod(0o600)
        d.write_text('globalThis.workthreadPair='+json.dumps(conf)+';\n'+f.read_text())
    else:shutil.copyfile(f,d)
