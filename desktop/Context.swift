import Foundation
import NaturalLanguage

// Keep inference and subprocess I/O off the window's event loop.
final class AnswerContext {
    private let jobs: OperationQueue = {
        let q=OperationQueue()
        q.maxConcurrentOperationCount=2
        q.qualityOfService = .utility
        return q
    }()
    private let semantic=DispatchQueue(label:"Workthread.Semantics",qos:.userInitiated)
    private lazy var model=NLEmbedding.sentenceEmbedding(for:.simplifiedChinese)
    func rank(_ q:String, _ texts:[String], done:@escaping ([Double])->Void) {
        semantic.async {
            let scores=texts.prefix(128).map { text -> Double in
                guard let model=self.model, !q.isEmpty, !text.isEmpty else {return 0}
                let d=model.distance(between:String(q.suffix(500)),and:String(text.prefix(240)))
                return d.isFinite ? max(0,min(1,1-d)) : 0
            }
            DispatchQueue.main.async{done(scores)}
        }
    }
    func collect(_ request:[String:Any], resources:URL, done:@escaping ([String:Any])->Void){
        jobs.addOperation {
            let response=self.lookup(request,resources) ?? [:]
            DispatchQueue.main.async {done(response)}
        }
    }
    private func lookup(_ query:[String:Any],_ res:URL)->[String:Any]?{
        guard let config=NSDictionary(contentsOf:res.appendingPathComponent("runtime.plist")),
              let python=config["python"] as? String,
              let input=try? JSONSerialization.data(withJSONObject:query),input.count<16000 else{return nil}
        let task=Process(),sender=Pipe(),output=Pipe()
        task.executableURL=URL(fileURLWithPath:python)
        let script=query["query"]==nil ? "research.py":"adviser.py"
        task.arguments=["-B",res.appendingPathComponent(script).path]
        task.currentDirectoryURL=res
        task.standardInput=sender
        task.standardOutput=output
        task.standardError=FileHandle.nullDevice
        do {
            try task.run()
            DispatchQueue.global().asyncAfter(deadline:.now()+55){if task.isRunning{task.terminate()}}
            try sender.fileHandleForWriting.write(contentsOf:input)
            try sender.fileHandleForWriting.close()
            let payload=output.fileHandleForReading.readDataToEndOfFile()
            task.waitUntilExit()
            guard task.terminationStatus==0,payload.count<=256000 else{return nil}
            return try JSONSerialization.jsonObject(with:payload) as? [String:Any]
        } catch {
            if task.isRunning{task.terminate()}
            return nil
        }
    }
}

extension Workthread {
    func answerRequest(_ body:[String:Any]){
        guard let id=body["request"] as? String,id.count<96,
              let account=body["account"] as? String,currentKey=="workthread-"+account else{return}
        let cycle=currentCycle
        let complete: (Any)->Void = { [weak self] value in
            guard let self=self,self.currentKey=="workthread-"+account,self.currentCycle==cycle else{return}
            self.web.callAsyncJavaScript("window.contextResult(id,value)",arguments:["id":id,"value":value],
                                        in:nil,in:.page,completionHandler:nil)
        }
        if body["op"] as? String == "rank",let query=body["query"] as? String,let texts=body["texts"] as? [String]{
            context.rank(query,texts){complete($0)}
        } else if body["op"] as? String == "advise",let query=body["query"] as? String,
                  let texts=body["texts"] as? [String] {
            let adapter=home.appendingPathComponent("answer-agent-"+account+".json")
            if FileManager.default.fileExists(atPath:adapter.path) {
                context.collect(["account":account,"query":query,"texts":texts],resources:resources){complete($0)}
            } else { complete([String:String]()) }
        } else if let item=body["item"] as? String,let updated=body["updated"] as? String,
                  let sprint=body["sprint"] as? String {
            var query=["account":account,"item":item,"updated":updated,"sprint":sprint]
            if !cycle.isEmpty { query["cycleId"]=cycle }
            context.collect(query,resources:resources){complete($0)}
        }
    }
}
