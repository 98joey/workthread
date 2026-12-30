// swiftc desktop/Scopes.swift desktop/test_scopes.swift -o /tmp/workthread-scopes
import Foundation

@main struct ScopeChecks {
    static func main(){
        let a=String(repeating:"a",count:24)
        let b=String(repeating:"b",count:24)
        func row(_ account:String,_ cycle:String,_ text:String)->Iterations.Row {
            ["account":account,"cycleId":cycle,"sprint":"同期","updated":"now","items":[["title":text]]]
        }
        var primary=row(a,"1","primary")
        primary["alternatives"]=[row(b,"1","private"),row(a,"2","other")]
        primary["unavailableCount"]=1
        let choices=Iterations(primary)!
        let view=choices.view(account:a,cycle:"2",explicit:true)!
        precondition(view["alternatives"] == nil)
        precondition(view["unavailableCount"] as? Int == 1)
        let rows=view["items"] as! [[String:String]]
        precondition(rows.first?["title"] == "other")
        let labels=view["cycles"] as! [Iterations.Row]
        precondition(labels.count==3 && !labels.contains { $0["items"] != nil })
        precondition(choices.view(account:b,cycle:"2",explicit:true) == nil)
        precondition(choices.view(account:a,cycle:"",explicit:false)?["cycleId"] as? String == "1")
        primary["alternatives"]=[row(a,"1","duplicate")]
        precondition(Iterations(primary)==nil)
        var legacy=row(a,"1","old")
        legacy.removeValue(forKey:"cycleId")
        precondition(Iterations(legacy) != nil)
        print("Iteration scope checks passed")
    }
}
