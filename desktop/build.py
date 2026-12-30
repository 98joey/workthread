from pathlib import Path
import json,sys
here=Path(__file__).resolve().parent
def build(snapshot=None):
    def read(name):return (here/name).read_text()
    data=json.dumps(snapshot,ensure_ascii=False).replace('<','\\u003c')
    def module(name):
        return '\n'.join(line for line in read(name).splitlines() if not line.startswith('import ')).replace('export function','function')
    inbox='\n'.join(map(module,('association.mjs','delivery.mjs','context.mjs','evidence.js','delivery-ui.js','inbox.js')))
    return read('index.html').replace('/*CSS*/',read('style.css')).replace('<!--ART-->',read('scenery.svg')).replace('/*SCRIPT*/',read('app.js').replace('/*INBOX*/',inbox).replace('<!--LOGO-->',read('logo.svg').strip())).replace('__DATA__',data)
if __name__=='__main__':
    output=Path(sys.argv[1])
    output.write_text(build(json.loads(Path(sys.argv[2]).read_text()) if len(sys.argv)>2 else None))
    output.chmod(0o600)
