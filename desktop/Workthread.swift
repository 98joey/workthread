import AppKit
import WebKit

final class Workthread: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let home = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Workthread", isDirectory: true)
    var snapshot: URL { home.appendingPathComponent("latest.json") }
    var resources: URL { Bundle.main.resourceURL! }
    lazy var shared:Bool = {
        let agent=FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/local.workthread.web.plist")
        return !check && FileManager.default.fileExists(atPath:agent.path)
    }()
    let endpoint = URL(string:"http://127.0.0.1:19375/")!
    var currentKey = ""
    var currentCycle = ""
    var running = false
    private var received = Set<String>()
    private var lastRefresh = Date.distantPast
    private var outdated: Bool {
        guard let modified = try? snapshot.resourceValues(forKeys:[.contentModificationDateKey]).contentModificationDate else { return true }
        return -modified.timeIntervalSinceNow > 1800
    }
    private func refreshForNewMail(_ rows:[[String:Any]]) {
        let ids = Set(rows.compactMap { row -> String? in
            guard row["sample"] as? Bool != true,row["replay"] as? Bool != true,
                  row["blocked"] as? Bool != true else {return nil}
            return row["id"] as? String
        })
        let fresh = !ids.isSubset(of:received)
        received=ids
        if fresh && outdated && -lastRefresh.timeIntervalSinceNow>300 {sync()}
    }
    let context=AnswerContext()
    lazy var inbox=InboxServer(home:home)
    let check = CommandLine.arguments.contains("--smoke-test")

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        } catch { NSApp.terminate(nil); return }
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "workthread")
        config.websiteDataStore = WKWebsiteDataStore.nonPersistent()
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.allowsMagnification = false
        let size = NSScreen.main?.visibleFrame.size ?? NSSize(width:1200,height:850)
        let rect = NSRect(x:0,y:0,width:min(1250,size.width-54),height:min(826,size.height-72))
        window = NSWindow(contentRect:rect, styleMask:[.titled,.closable,.miniaturizable,.resizable], backing:.buffered, defer:false)
        window.title = "Workthread"
        window.contentView = web
        window.minSize = NSSize(width:850,height:595)
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("WorkthreadDesktop")
        let main = NSMenu()
        NSApp.mainMenu = main
        func menu(_ name:String, _ items:[(String,Selector,String)]) {
            let sub = NSMenu(title:name)
            main.addItem(withTitle:name,action:nil,keyEquivalent:"").submenu = sub
            for (title,action,key) in items {
                sub.addItem(withTitle:title,action:action,keyEquivalent:key)
            }
        }
        menu("Workthread",[("隐藏 Workthread",#selector(NSApplication.hide(_:)),"h"),("退出 Workthread",#selector(NSApplication.terminate(_:)),"q")])
        menu("编辑",[("撤销",Selector(("undo:")),"z"),("剪切",#selector(NSText.cut(_:)),"x"),("复制",#selector(NSText.copy(_:)),"c"),("粘贴",#selector(NSText.paste(_:)),"v"),("全选",#selector(NSText.selectAll(_:)),"a")])
        menu("窗口",[("最小化",#selector(NSWindow.performMiniaturize(_:)),"m"),("关闭",#selector(NSWindow.performClose(_:)),"w")])
        if !check {
            if !shared {
                inbox.accept={ [weak self] account,rows,live,evicted in
                    guard let self=self,self.currentKey=="workthread-"+account else{return}
                    self.web.callAsyncJavaScript("window.incoming(rows,live,evicted)",arguments:["rows":rows,"live":live,"evicted":evicted as Any? ?? NSNull()],in:nil,in:.page,completionHandler:nil)
                    self.refreshForNewMail(rows)
                }
                inbox.failed={ [weak self] in DispatchQueue.main.async{
                    self?.web.evaluateJavaScript("window.bridgeFailure?.()")
                }}
                if FileManager.default.fileExists(atPath:home.appendingPathComponent("pair.json").path){inbox.start()}
            }
            if CommandLine.arguments.contains("--background") {
                window.orderBack(nil)
            } else {
                window.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps:true)
            }
        }
        if shared {
            web.load(URLRequest(url:endpoint))
            return
        }
        let html = try! String(contentsOf:resources.appendingPathComponent("index.html"),encoding:.utf8)
        web.loadHTMLString(html, baseURL:nil)
        if check { DispatchQueue.main.asyncAfter(deadline:.now()+16){exit(2)} }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool{true}
    func webView(_ view:WKWebView, decidePolicyFor action:WKNavigationAction, decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        decisionHandler((shared ? action.request.url==endpoint : action.request.url?.absoluteString=="about:blank") ? .allow : .cancel)
    }
    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if shared {
            DispatchQueue.main.asyncAfter(deadline:.now()+2){view.load(URLRequest(url:self.endpoint))}
        }
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        if shared {return}
        if !loadData(true) { sync();return }
        if check {
            view.evaluateJavaScript("document.querySelectorAll('.hero').length===1 && document.querySelectorAll('.step').length>0 && document.getElementById('draft').value.length>0") { value,error in
                print("WKWebView boot",value as? Bool == true)
                exit(value as? Bool == true ? 0 : 1)
            }
        } else if outdated {
            sync()
        }
    }
    func loadData(_ first:Bool, selection:(String,String)? = nil)->Bool {
        let requested = selection ?? (String(currentKey.dropFirst("workthread-".count)),currentCycle)
        guard let data = try? Data(contentsOf:snapshot),
              let raw = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let choices = Iterations(raw),
              let obj = choices.view(account:requested.0,cycle:requested.1,explicit:selection != nil),
              let account = obj["account"] as? String else { return false }
        let key="workthread-"+account
        let initPage = first || key != currentKey
        if initPage { received.removeAll() }
        currentKey=key
        currentCycle=obj["cycleId"] as? String ?? ""
        var saved:Any = NSNull()
        if let bytes=try? Data(contentsOf:home.appendingPathComponent(key+".json")),
           let value=try? JSONSerialization.jsonObject(with:bytes) as? [String:Any] {saved=value}
        web.callAsyncJavaScript(initPage ? "window.boot(snapshot,saved,preview)" : "window.receive(snapshot)", arguments:["snapshot":obj,"saved":saved,"preview":check],in:nil,in:.page,completionHandler:nil)
        return true
    }
    func sync() {
        if running || check {return}
        running=true
        lastRefresh=Date()
        web.evaluateJavaScript("window.startSync()")
        let proc=Process()
        let config=NSDictionary(contentsOf:resources.appendingPathComponent("runtime.plist"))!
        proc.executableURL=URL(fileURLWithPath:config["python"] as! String)
        proc.arguments=[resources.appendingPathComponent("sync.py").path,snapshot.path]
        var env=ProcessInfo.processInfo.environment
        env["PATH"]=(config["cli"] as! String)+":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        proc.environment=env
        proc.standardOutput=FileHandle.nullDevice
        proc.standardError=FileHandle.nullDevice
        proc.terminationHandler={ process in DispatchQueue.main.async {self.synced(process.terminationStatus==0)} }
        do {try proc.run()} catch {synced(false)}
    }
    func synced(_ success:Bool){
        running=false
        if !success || !loadData(currentKey.isEmpty) {web.evaluateJavaScript("window.syncError()")}
    }
    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage){
        guard message.frameInfo.isMainFrame, let body=message.body as? [String:Any] else {return}
        if shared && !["open","copy"].contains(body["op"] as? String ?? "") {return}
        switch body["op"] as? String {
        case "research","rank","advise":answerRequest(body)
        case "scope":
            guard !running, let space=body["account"] as? String, let cycle=body["cycleId"] as? String,
                  loadData(false,selection:(space,cycle)) else {
                web.evaluateJavaScript("toast('迭代范围正在更新，请稍后重试')")
                return
            }
        case "sync":sync()
        case "open":
            guard let raw=body["url"] as? String,
                raw.range(of:"^https://[A-Za-z0-9-]+[.]feishu[.]cn/(docx|wiki)/[A-Za-z0-9]+$",options:.regularExpression) != nil,
                let url=URL(string:raw) else{return}
            NSWorkspace.shared.open(url)
        case "copy":
            guard let text=body["text"] as? String else{return}
            NSPasteboard.general.clearContents()
            if NSPasteboard.general.setString(text,forType:.string){web.evaluateJavaScript("toast('已复制到剪贴板')")}
        case "save":
            guard !currentKey.isEmpty, body["key"] as? String == currentKey,let state=body["state"] as? [String:Any] else{return}
            do {
                let url=home.appendingPathComponent(currentKey+".json")
                try JSONSerialization.data(withJSONObject:state).write(to:url,options:.atomic)
                try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:url.path)
            } catch {web.evaluateJavaScript("toast('保存失败，请复制草稿')")}
        default:break
        }
    }
}
@main struct Launcher { static func main(){
let app=NSApplication.shared
let delegate=Workthread()
app.delegate=delegate
app.setActivationPolicy(delegate.check ? .accessory : .regular)
app.run()
}}
