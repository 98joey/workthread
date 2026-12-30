"""Optional account-scoped stdio adapter. No automatic CLI discovery or network."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

INTENTS = ('config', 'owner', 'release', 'git', 'spec', 'progress')


def advise(home, request):
    account = request['account']
    if not re.fullmatch('[0-9a-f]{24}', account):
        return {}
    path = home / ('answer-agent-' + account + '.json')
    if not path.is_file() or path.is_symlink() or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o022:
        return {}
    conf = json.loads(path.read_text())
    command = conf.get('argv')
    if (conf.get('allowContext') is not True or not isinstance(command, list) or not command or
            not all(isinstance(c, str) for c in command) or not os.path.isabs(command[0])):
        return {}
    query = request['query'][:500]
    passages = request['texts'][:12]
    if not query.strip() or re.search(r'(?i)https?:|www\.|secret|token|密码|验证码|密钥|私钥|@|银行卡|\d{7}', query):
        return {}
    packet = {'schema': 'workthread.route.v1', 'question': query,
              'allowed': INTENTS, 'passages': [{'id': i, 'text': t[:140]} for i,t in enumerate(passages)]}
    proc = subprocess.run(command, shell=False, cwd=home,
                          input=json.dumps(packet, ensure_ascii=False).encode(), timeout=12,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
    if len(proc.stdout)>1024:
        return {}
    plan = json.loads(proc.stdout)
    if (not isinstance(plan,dict) or set(plan)-{'intent','passage'} or
            plan.get('intent') not in INTENTS):
        return {}
    ix = plan.get('passage')
    if ix is not None and (type(ix) is not int or not 0 <= ix < len(passages)):
        return {}
    return plan


if __name__ == '__main__':
    try:
        result = advise(Path.home() / 'Library/Application Support/Workthread', json.load(sys.stdin))
        print(json.dumps(result))
    except Exception:
        sys.exit(1)
