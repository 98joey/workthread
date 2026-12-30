#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
out="$PWD/.local/desktop"
app="$out/Workthread.app"
res="$app/Contents/Resources"
mkdir -p "$app/Contents/MacOS" "$res" "$out/Badge.iconset"
if [[ ! -x "$out/Workthread" || desktop/Workthread.swift -nt "$out/Workthread" || desktop/Inbox.swift -nt "$out/Workthread" || desktop/Context.swift -nt "$out/Workthread" || desktop/Scopes.swift -nt "$out/Workthread" || desktop/package.sh -nt "$out/Workthread" ]]; then
  swiftc -target "$(uname -m)-apple-macosx13.0" desktop/Workthread.swift desktop/Inbox.swift desktop/Context.swift desktop/Scopes.swift -o "$out/Workthread"
fi
cp "$out/Workthread" "$app/Contents/MacOS/"
python3 desktop/build.py "$res/index.html"
python3 desktop/build.py "$res/web.html" --web
swiftc -target "$(uname -m)-apple-macosx13.0" desktop/Bridge.swift desktop/Inbox.swift -o "$app/Contents/MacOS/Bridge"
codesign --force --sign - "$app/Contents/MacOS/Bridge"
cp desktop/web.py "$res/"
cp desktop/fx.js desktop/{inventory,reverse,platforms,adviser,gitlab_deploy,research,documents,delivery,sync}.py spikes/discovery/meegle.py "$res/"
python3 - "$app" <<'PY'
import plistlib,shutil,sys
from pathlib import Path
app=Path(sys.argv[1])/'Contents'
runtime=dict(python=sys.executable,cli=str(Path(shutil.which('meegle')).parent))
(app/'Resources/runtime.plist').write_bytes(plistlib.dumps(runtime))
info=dict(CFBundleName="Workthread", CFBundleExecutable="Workthread",
    CFBundlePackageType="APPL", CFBundleIdentifier="local.workthread.desktop",
    CFBundleIconFile="Badge",CFBundleShortVersionString="0.7.0",CFBundleVersion="1",
    NSHighResolutionCapable=True,LSMinimumSystemVersion="13.0")
(app/'Info.plist').write_bytes(plistlib.dumps(info))
PY
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    label="${size}x${size}"
    if [[ "$scale" == 2 ]]; then label="$label@2x"; fi
    sed "s/128/$((size*scale))/g" desktop/logo.svg > "$out/mark.svg"
    sips -s format png "$out/mark.svg" --out "$out/Badge.iconset/icon_$label.png" >/dev/null
  done
done
iconutil -c icns "$out/Badge.iconset" -o "$res/Badge.icns"
codesign --force --sign - "$app"
codesign --verify "$app"
