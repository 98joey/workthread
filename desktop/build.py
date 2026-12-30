from pathlib import Path
import json,sys
here=Path(__file__).resolve().parent
def build(snapshot=None):
    def read(name):return (here/name).read_text()
    data=json.dumps(snapshot,ensure_ascii=False).replace('<','\\u003c')
    def module(name):
        return '\n'.join(line for line in read(name).splitlines() if not line.startswith('import ')).replace('export function','function')
    inbox='\n'.join(map(module,('association.mjs','delivery.mjs','context.mjs','evidence.js','delivery-ui.js','inbox.js','continuity.js')))
    return read('index.html').replace('/*CSS*/',read('style.css')).replace('<!--ART-->',read('scenery.svg')).replace('/*SCRIPT*/',read('app.js').replace('/*INBOX*/',inbox).replace('<!--LOGO-->',read('logo.svg').strip())).replace('__DATA__',data)
def web():
    page=build().replace("default-src 'none';", "default-src 'none';connect-src 'self';")
    page=page.replace('<title>', '<meta name="workthread" content="__SESSION__"><title>')
    page=page.replace('<body>', '<body class="shared"><button id="connection" role="status" hidden></button>')
    page=page.replace('<div id="view"></div>', '<div id="view"><p class="waiting">正在接续工作…</p></div>')
    page=page.replace('</style>',(here/'web.css').read_text()+'</style>')
    return page.replace('<script>', '<script>'+ (here/'web.js').read_text()+'</script><script>')

if __name__=='__main__':
    output=Path(sys.argv[1])
    output.write_text(web() if sys.argv[2:]==['--web'] else build(json.loads(Path(sys.argv[2]).read_text()) if len(sys.argv)>2 else None))
    output.chmod(0o600)
