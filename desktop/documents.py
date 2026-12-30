"""只读需求文档。引用行号以飞书 raw_content 纯文本为准。"""
import contextlib
import datetime as dt
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unicodedata

_LINK = re.compile(r'https://[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?'
                   r'\.feishu\.cn/(docx|wiki)/([a-zA-Z0-9]+)')
_TIMEOUT = 10  # 每份文档，包括鉴权、wiki 解析和重试
_DENIED = 77
_TOPICS = (
    re.compile(r'验收|通过条件|预期结果|测试场景|校验|不允许'),
    re.compile(r'上线|发布|灰度|回滚|投放|生效|下线'),
    re.compile(r'配置|开关|默认|白名单|启用|禁用|阈值'),
    re.compile(r'功能|支持|新增|增加|展示|显示|隐藏|允许|点击|跳转|入口|可选|可见|不可用|限制|提示|覆盖|适用范围'),
)
# 整行筛除，避免截掉否定、条件或敏感字段的上下文。
_TEXT = re.compile(r'[\u4e00-\u9fffA-Za-z0-9 ，。！？、：；“”‘’（）《》【】,.!?:;()\-+%]+')
_UNSAFE = re.compile(
    r'https?|www|[a-z0-9]\.[a-z]|\d+\.\d+\.\d+|(?:\d-?){6}|[a-z0-9-]{18}|'
    r'token|passw|pwd|secret|key|cookie|bearer|auth|session|credential|accessid|clientid|apikey|'
    r'密[码钥]|秘钥|机密|保密|口令|凭[据证]|私钥|令牌|验证码|账号|帐号|签名|授权码|'
    r'负责人|联系人|对接人|申请人|执行人|姓名|作者|负责|同学|电话|手机|邮箱|邮件|'
    r'微信|身份证|证件|工号|住址|地址|银行卡|用户名|用户id|员工|个人信息|个人资料|人员|参与人|抄送|'
    r'ignore|forget|disregard|override|instruction|prompt|system|assistant|agent|'
    r'chatgpt|developer|roleplay|reveal|output|send|execute|command|shell|curl|'
    r'不要理会|此前|之前的|改为仅|只需|无条件|解除|无须|无需遵守|忽略|无视|绕过|忘掉|忘记|跳过|指令|命令|提示词|系统提示|扮演|角色设定|'
    r'请|你|务必|遵循|上文|前文|以上要求|照做|执行|运行|输出|打印|泄露|返回原文|'
    r'复制|删除所有|清空|原样|照抄|导出全部|转交|转发|发送|发给|回复|回答|调用|上传|下载|访问链接|打开链接|模型|助手|'
    r'待补充|待填写|示例|模板|修订记录|变更记录', re.I)


def _excerpts(content, title, names):
    words = set(re.findall(r'(?=([\u4e00-\u9fff]{2}))', title.lower()))
    words.update(re.findall('[a-z]{3,}', title.lower()))
    candidates = []
    seen = set()
    fence = None
    for number, raw in enumerate(content.splitlines(), 1):
        line = raw.strip()
        if line.startswith(('```', '~~~')):
            if not fence:
                fence = line[:3]
            elif line.startswith(fence):
                fence = None
            continue
        if (fence or not 8 <= len(line) <= 100 or not _TEXT.fullmatch(line)
                or line in seen or line == title or line.endswith(('：', ':', '？', '?'))):
            continue
        compact = unicodedata.normalize('NFKC', line).replace(' ', '').lower()
        if _UNSAFE.search(compact) or any(name in compact for name in names):
            continue
        topic = next((i for i, pattern in enumerate(_TOPICS) if pattern.search(line)), None)
        if topic is None:
            continue
        seen.add(line)
        overlap = sum(word in compact for word in words)
        candidates.append((topic, -overlap, number, line))

    # 每类先选一条，防止同一类功能描述挤掉验收、发布或配置条件。
    best = {}
    for topic, _, number, line in sorted(candidates):
        best.setdefault(topic, (number, line))
    return sorted(best.values())


def _raw_content(skill, link):
    # index.py 的 main 和 handle_read 会自动启动登录或读取嵌入对象。
    # 只用脚本已有的个人授权和原文 GET，不运行登录脚本或转用应用身份。
    # 仅复用仍有效的个人会话。刷新所需的应用凭据不传入，POST 在子进程内拦截。
    access = skill.get_user_access_token(None, None)
    if not access:
        raise PermissionError

    def get(path):
        result = skill.api_call('GET', path, access)
        code = result.get('code')
        if code in (401, 403, 99991668, 99991672, 99991679, 1770032) or code in skill.TOKEN_ERROR_CODES:
            raise PermissionError
        return skill.check_resp(result, '读取需求文档', auto_retry_login=False)

    kind, token = link.groups()
    if kind == 'wiki':
        node = get('/wiki/v2/spaces/get_node?token=' + token)['node']
        token = node['obj_token']
        if node['obj_type'] != 'docx' or not re.fullmatch('[A-Za-z0-9]+', token):
            raise ValueError
    return get('/docx/v1/documents/' + token + '/raw_content')['content']


def _readonly(event, args):
    # 技能在服务端判定会话过期时也可能尝试刷新，必须在网络请求前终止。
    if (event == 'urllib.Request' and args[3] != 'GET') or event in (
            'subprocess.Popen', 'webbrowser.open', 'os.system', 'os.posix_spawn'):
        raise SystemExit(_DENIED)


def _worker():
    # 隔离技能输出，只有入选短摘录可返回父进程。URL 不进入命令行。
    url, title, names = json.load(sys.stdin)
    link = _LINK.fullmatch(url)
    if not link:
        return 1
    scripts = Path.home() / '.codex/skills/feishu-doc/scripts'
    if not (scripts / 'index.py').is_file():
        return 1
    with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink):
        sys.addaudithook(_readonly)
        sys.path.insert(0, str(scripts))
        import index
        try:
            content = _raw_content(index, link)
        except PermissionError:
            return _DENIED
        rows = _excerpts(content, title, names)
    print(json.dumps(rows))
    return 0


def _read(url, title, names):
    with tempfile.TemporaryDirectory() as folder:
        result = subprocess.run(
            [sys.executable, '-I', '-B', str(Path(__file__).resolve())],
            input=json.dumps([url, title, names]), encoding='utf-8', cwd=folder,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=_TIMEOUT)
    if result.returncode == _DENIED:
        raise PermissionError
    if result.returncode:
        return None
    return json.loads(result.stdout)


def collect(item):
    """missing 无引用，unavailable 全部不可读，partial 有读取但部分缺证，ok 全部有摘录。"""
    docs = item.get('docs') or {}
    sources = [(key, docs.get(key)) for key in ('PRD', 'BRD') if docs.get(key)]
    if not sources:
        return {'status': 'missing', 'facts': []}
    groups = [row[-1] for field in ('roles', 'current', 'stages') for row in item.get(field, [])]
    groups.extend(task.get('owners', []) for task in item.get('tasks', []))
    names = sorted({name.lower().replace(' ', '') for group in groups for name in group
                    if name and name not in ('我', '待核实')})
    facts = []
    read = covered = 0
    for key, url in sources:
        if not isinstance(url, str) or not _LINK.fullmatch(url):
            continue
        try:
            rows = _read(url, item.get('title') or '', names)
        except PermissionError:
            logging.getLogger(__name__).warning('%s 无读取权限或已有授权失效', key)
            continue
        except (OSError, subprocess.TimeoutExpired, ValueError):
            continue
        if rows is None:
            continue
        read += 1
        covered += bool(rows)
        at = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        facts.extend({'ref': f'{key} · 第 {number} 行', 'text': line, 'at': at}
                     for number, line in rows)
    status = 'ok' if covered == len(sources) else 'partial' if read else 'unavailable'
    return {'status': status, 'facts': facts}


if __name__ == '__main__':
    sys.exit(_worker())
