import Foundation

// Only expose the active scope's items to WebKit. Labels and dates can collide.
struct Iterations {
    typealias Row = [String:Any]
    let rows: [Row]
    let unavailable: Int

    init?(_ snapshot: Row) {
        var primary = snapshot
        let rest = primary.removeValue(forKey: "alternatives") as? [Row] ?? []
        unavailable = primary["unavailableCount"] as? Int ?? 0
        rows = [primary] + rest
        var seen = Set<String>()
        for row in rows {
            guard let account = row["account"] as? String,
                  account.range(of:"^[a-f0-9]{24}$",options:.regularExpression) != nil,
                  let items = row["items"] as? [Row], !items.isEmpty,
                  row["sprint"] is String, row["updated"] is String else { return nil }
            let cycle = row["cycleId"] as? String ?? ""
            guard (rows.count == 1 || !cycle.isEmpty), seen.insert(account + cycle).inserted else { return nil }
        }
    }

    func view(account: String, cycle: String, explicit: Bool) -> Row? {
        let match = rows.first { row in
            row["account"] as? String == account && (row["cycleId"] as? String ?? "") == cycle
        }
        if explicit && match == nil { return nil }
        var active = match ?? rows.first { $0["account"] as? String == account } ?? rows[0]
        active["unavailableCount"] = unavailable
        active["cycles"] = rows.map { row in
            row.filter { ["account","cycleId","sprint","period"].contains($0.key) }
        }
        return active
    }
}
