"""Install the signed local build and keep its per-user service alive with launchd."""
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HOME=Path.home()
APP=HOME/'Applications/Workthread.app'
SOURCE=Path(__file__).resolve().parents[1]/'.local/desktop/Workthread.app'
LABEL='local.workthread.web'
PLIST=HOME/'Library/LaunchAgents'/f'{LABEL}.plist'
DOMAIN=f'gui/{os.getuid()}'


def stop():
    if PLIST.exists():
        subprocess.run(['launchctl','bootout',DOMAIN,str(PLIST)],capture_output=True)


def install():
    subprocess.run(['codesign','--verify','--strict',str(SOURCE)],check=True)
    resources=APP/'Contents/Resources'
    config=plistlib.loads((SOURCE/'Contents/Resources/runtime.plist').read_bytes())
    entries=[config['cli'],str(HOME/'.local/bin'),str(HOME/'.volta/bin'),
             '/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin','/sbin']
    spec=dict(Label=LABEL,ProgramArguments=[config['python'],'-B',str(resources/'web.py')],
              WorkingDirectory=str(resources),EnvironmentVariables=dict(PATH=':'.join(entries)),
              RunAtLoad=True,KeepAlive=True,ThrottleInterval=5,ProcessType='Interactive')
    PLIST.parent.mkdir(parents=True,exist_ok=True)
    APP.parent.mkdir(parents=True,exist_ok=True)
    if subprocess.run(['pgrep','-ix','Workthread'],capture_output=True).returncode==0:
        raise SystemExit('先退出 Mac 工作台，保留需要的手改稿。')
    with tempfile.TemporaryDirectory(dir=APP.parent) as staging:
        new=Path(staging)/APP.name
        subprocess.run(['ditto',str(SOURCE),str(new)],check=True)
        subprocess.run(['codesign','--verify','--strict',str(new)],check=True)
        stop()
        if APP.exists():
            backup=Path(tempfile.mkdtemp(prefix='workthread-',dir=SOURCE.parent))
            shutil.move(APP,backup/APP.name)
        new.rename(APP)
    PLIST.write_bytes(plistlib.dumps(spec))
    PLIST.chmod(0o600)
    subprocess.run(['launchctl','bootstrap',DOMAIN,str(PLIST)],check=True)


if __name__=='__main__':
    if sys.argv[1:]==['--disable']:
        stop()
        PLIST.unlink(missing_ok=True)
    elif len(sys.argv)==1:
        install()
    else:
        raise SystemExit('install-web.py [--disable]')
