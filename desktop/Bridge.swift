import Foundation
import NaturalLanguage

// Only private pipes connect the native receiver and the local web service.
@main struct Bridge {
    static func emit(_ message:[String:Any]) {
        guard var bytes=try? JSONSerialization.data(withJSONObject:message) else{return}
        bytes.append(10)
        FileHandle.standardOutput.write(bytes)
    }
    static func main(){
        let home=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Workthread")
        let receiver=InboxServer(home:home)
        receiver.accept={account,rows,live,evicted in
            var packet:[String:Any]=["account":account,"rows":rows,"live":live]
            if let ids=evicted {packet["evicted"]=ids}
            emit(packet)
        }
        receiver.failed={exit(2)}
        receiver.start()
        DispatchQueue.global().async {
            let model=NLEmbedding.sentenceEmbedding(for:.simplifiedChinese)
            while let line=readLine(){
                guard let row=try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any],
                      let id=row["id"] as? String,let query=row["query"] as? String,
                      let texts=row["texts"] as? [String] else{continue}
                let scores=texts.prefix(128).map { text -> Double in
                    guard let model=model,!query.isEmpty,!text.isEmpty else{return 0}
                    let d=model.distance(between:String(query.suffix(500)),and:String(text.prefix(240)))
                    return d.isFinite ? max(0,min(1,1-d)) : 0
                }
                DispatchQueue.main.async{emit(["id":id,"scores":scores])}
            }
            exit(0)
        }
        withExtendedLifetime(receiver){dispatchMain()}
    }
}
