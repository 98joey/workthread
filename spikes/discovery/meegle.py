"""Read-only discovery for Meegle spaces using story.planning_sprint.
No input links, caches, account names or raw CLI output. Python 3.9+.
"""
import concurrent.futures
import datetime
import json
import re
import subprocess


def call(resource, operation, **kwargs):
    args = ["meegle", resource, operation, "--format", "json"]
    for key, value in kwargs.items():
        arg = json.dumps(value) if isinstance(value, list) else str(value)
        args += ["--" + key.replace("_", "-"), arg]
    proc = subprocess.run(args, capture_output=True, timeout=60)
    if proc.returncode and b"SERVER_CALL_FAILED" in proc.stdout + proc.stderr:
        proc = subprocess.run(args, capture_output=True, timeout=60)
    if proc.returncode:
        raise RuntimeError(f"{resource} {operation} failed")
    return json.loads(proc.stdout)


def my_stories():
    unique = {}
    count = 0
    total = None
    for page in range(1, 101):
        data = call("mywork", "todo", action="todo", page_num=page)
        if total is None:
            total = int(data["total"])
        rows = data["list"] or []
        if not rows:
            if count != total:
                raise ValueError("incomplete todo pages")
            return list(unique), count
        count += len(rows)
        for row in rows:
            item = row["work_item_info"]
            if item["work_item_type_key"] == "story":
                unique[row["project_key"], str(item["work_item_id"])] = True
    raise ValueError("todo page limit")


def get(space, item, fields):
    return call("workitem", "get", project_key=space, work_item_id=item, fields=fields)


def candidates(pair):
    space, item = pair
    data = get(space, item, ["planning_sprint"])
    attr = data["work_item_attribute"]
    if attr["owned_project"]["key"] != space or str(attr["work_item_id"]) != item:
        raise ValueError("wrong work item")
    values = {x["key"]: x.get("value") for x in data.get("work_item_fields") or []}
    return [(space, str(s["id"]), item) for s in values.get("planning_sprint") or []]


def period_key(space):
    keys = []
    for n in range(1, 101):
        page = call("workitem", "meta-fields", project_key=space, work_item_type="sprint", page_num=n)
        keys.extend(x["field_key"] for x in page["list"] if x["field_name"] == "迭代周期")
        if not page["pagination"]["has_more"]:
            break
    if len(keys) != 1:
        raise ValueError("ambiguous period")
    return keys[0]


def cycle(pair, keys):
    space, sid = pair
    data = get(space, sid, [keys[space]])
    attr = data["work_item_attribute"]
    if attr["owned_project"]["key"] != space or str(attr["work_item_id"]) != sid:
        raise ValueError("wrong sprint")
    period = next(x["value"] for x in data.get("work_item_fields") or [] if x["name"] == "迭代周期")
    dates = tuple(datetime.datetime.fromisoformat(period[k]["iso_time"]).date()
                  for k in ["start_time", "end_time"])
    return dates, pair


def members(space, sid, mine):
    if not re.fullmatch(r'[a-zA-Z0-9_-]+', space) or not sid.isdecimal():
        raise ValueError("unsupported identifier")
    sql = f"SELECT `work_item_id` FROM `{space}`.`story` WHERE `planning_sprint` = '<id:{sid}>'"
    if mine:
        sql += " AND array_contains(all_participate_persons(), current_login_user())"
    data = call("workitem", "query", project_key=space, mql=sql)
    groups = data.get("list") or []
    if len(groups) > 1:
        raise ValueError("unexpected grouping")
    total = int(groups[0]["count"]) if groups else 0
    result = set()
    for n in range(1, max(1, (total + 49)//50) + 1):
        if n > 1:
            page = call("workitem", "query", project_key=space, session_id=data["session_id"],
                        group_pagination_list=[{"group_id": "1", "page_num": n}])
        else:
            page = data
        for row in (page.get("data") or {}).get("1") or []:
            result.add(str(next(f["value"]["long_value"] for f in row["moql_field_list"]
                                if f["key"] == "work_item_id")))
    if total != len(result):
        raise ValueError("scope changed or incomplete")
    return result


def main():
    if not call("auth", "status").get("authenticated"):
        raise RuntimeError("login required")
    pairs, count = my_stories()
    today = datetime.date.today()
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        links = [link for group in pool.map(candidates, pairs) for link in group]
        keys = {s: period_key(s) for s in {x[0] for x in links}}
        cycles = sorted(pool.map(lambda pair: cycle(pair, keys), sorted({x[:2] for x in links})))
    current = [pair for (start, end), pair in cycles if start <= today <= end]
    past = [(end, pair) for (_, end), pair in cycles if end < today]
    targets = current or [p for end, p in past if end == max(x[0] for x in past)]
    print(f"待办 {count} 行，去重需求 {len(pairs)}，关联迭代 {len(cycles)}。")
    if len(targets) != 1:
        print("无唯一候选，保留歧义。")
        return
    space, sid = targets[0]
    scope = members(space, sid, False)
    mine = members(space, sid, True)
    seeds = {i for s, c, i in links if (s, c) == (space, sid)}
    if not seeds <= scope or not mine <= scope or not mine & seeds:
        raise ValueError("inconsistent participation")
    print("周期内候选" if current else "周期已结束，仍有个人在办需求")
    print(f"可见需求 {len(scope)}，参与人命中 {len(mine)}，待办交集 {len(seeds & mine)}。")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, KeyError, StopIteration, ValueError, TypeError, OSError, subprocess.TimeoutExpired) as exc:
        raise SystemExit(f"无法确认完整结果，请核查登录、字段及分页。{type(exc).__name__}")
