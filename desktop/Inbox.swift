import Foundation
import Network
import CryptoKit

final class InboxServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label:"Workthread.Local")
    private var last: Double = 0
    private var pending=0
    var accept: ((String,[[String:Any]],Bool,[String]?)->Void)?
    var failed: (()->Void)?
    private let pairURL: URL
    init(home:URL){pairURL=home.appendingPathComponent("pair.json")}
    func start(){
        let params=NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host:"127.0.0.1",port:19374)
        params.allowLocalEndpointReuse=true
        do {
            let server=try NWListener(using:params)
            listener=server
            server.stateUpdateHandler={ [weak self] state in
                if case .failed = state { self?.failed?() }
            }
            server.newConnectionHandler={ [weak self] conn in
                guard let self=self,self.pending<8 else {conn.cancel();return}
                self.pending+=1
                conn.stateUpdateHandler={ [weak self] state in
                    if case .cancelled = state {self?.pending-=1}
                }
                conn.start(queue:self.queue)
                self.queue.asyncAfter(deadline:.now()+4){conn.cancel()}
                self.read(conn,Data())
            }
            server.start(queue:queue)
        } catch {failed?()}
    }
    private func read(_ conn:NWConnection,_ buffer:Data){
        conn.receive(minimumIncompleteLength:1,maximumLength:65536){ [weak self] bytes,_,done,error in
            guard let self=self,let chunk=bytes,error==nil,buffer.count+chunk.count<=750000 else {conn.cancel();return}
            let data=buffer+chunk
            guard let marker=data.range(of:Data("\r\n\r\n".utf8)) else{
                if data.count>8192 || done {conn.cancel()} else {self.read(conn,data)}
                return
            }
            let lines=String(decoding:data[..<marker.lowerBound],as:UTF8.self).components(separatedBy:"\r\n")
            let headers=lines.dropFirst().map{$0.lowercased()}
            guard lines.first=="POST /inbox HTTP/1.1",headers.contains("host: 127.0.0.1:19374"),
                let length=headers.first(where:{$0.hasPrefix("content-length: ")}),
                let size=Int(length.dropFirst(16)),size>28,size<740000 else {conn.cancel();return}
            let body=data.suffix(from:marker.upperBound)
            if body.count<size && !done {self.read(conn,data);return}
            let ok=body.count==size && self.open(Data(body),headers)
            let status=ok ? "204 No Content":"403 Forbidden"
            let reply=Data("HTTP/1.1 \(status)\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8)
            conn.send(content:reply,completion:.contentProcessed{_ in conn.cancel()})
        }
    }
    private func open(_ bytes:Data,_ headers:[String])->Bool{
        guard let data=try? Data(contentsOf:pairURL),
              let conf=try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let id=conf["id"] as? String,headers.contains("origin: chrome-extension://"+id),
              let key=conf["key"] as? String,let raw=Data(base64Encoded:key),raw.count==32,
              let box=try? AES.GCM.SealedBox(combined:bytes),
              let plain=try? AES.GCM.open(box,using:SymmetricKey(data:raw)),
              let msg=try? JSONSerialization.jsonObject(with:plain) as? [String:Any],
              let scope=msg["scope"] as? String,scope==conf["scope"] as? String,
              let account=msg["account"] as? String,account==conf["account"] as? String,
              let ts=msg["ts"] as? Double,ts>last,abs(ts-Date().timeIntervalSince1970*1000)<30000,
              let live=msg["live"] as? Bool,let rows=msg["rows"] as? [[String:Any]],rows.count<=100
        else {return false}
        let evicted=msg["evicted"] as? [String]
        guard (evicted?.count ?? 0)<=100 else {return false}
        last=ts
        DispatchQueue.main.async {self.accept?(account,rows,live,evicted)}
        return true
    }
}
