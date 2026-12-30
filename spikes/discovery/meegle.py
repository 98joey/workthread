"""Read-only discovery for Meegle spaces using story.planning_sprint.
No input links, caches, account names or raw CLI output. Python 3.9+.
"""
import concurrent.futures
from contextlib import contextmanager
from dataclasses import dataclass
import datetime
import json
import re
import subprocess
import threading
import time


READ_ERRORS = (RuntimeError, LookupError, StopIteration, ValueError, TypeError,
               AttributeError, OverflowError, OSError, subprocess.TimeoutExpired)
_gate = threading.Lock()
_next_call = 0
_deadline = float("inf")


@contextmanager
def budget(seconds):
    # One sync per CLI process. All workers and retries share the same clock.
    global _deadline
    previous = _deadline
    _deadline = time.monotonic() + seconds
    try:
        yield
    finally:
        _deadline = previous


def _run(args):
    global _next_call
    with _gate:
        delay = _next_call - time.monotonic()
        if _next_call >= _deadline:
            raise TimeoutError()
        if delay > 0:
            time.sleep(delay)
        now = time.monotonic()
        if now >= _deadline:
            raise TimeoutError()
        _next_call = now + .34
    return subprocess.run(args, capture_output=True, timeout=min(12, _deadline - now))


def call(resource, operation, **kwargs):
    args = ["meegle", resource, operation, "--format", "json"]
    for key, value in kwargs.items():
        arg = json.dumps(value) if isinstance(value, list) else str(value)
        args += ["--" + key.replace("_", "-"), arg]
    proc = _run(args)
    if proc.returncode and b"SERVER_CALL_FAILED" in proc.stdout + proc.stderr:
        proc = _run(args)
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
    else:
        raise ValueError("incomplete sprint metadata")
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
    if dates[0] > dates[1] or not isinstance(attr["work_item_name"], str):
        raise ValueError("invalid sprint")
    return dates, attr["work_item_name"]


def available(pool, fn, keys):
    """Keep input order and isolate failed reads. Missing keys count as failures."""
    pending = {key: pool.submit(fn, key) for key in keys}
    result = {}
    for key, job in pending.items():
        try:
            result[key] = job.result()
        except READ_ERRORS:
            continue
    return result


@dataclass
class Target:
    period: tuple
    name: str
    seeds: set
    scope: set
    mine: set


def discover(pool, pairs, today):
    links = available(pool, candidates, pairs)
    seeds = {}
    for group in links.values():
        for space, sid, item in group:
            seeds.setdefault((space, sid), set()).add(item)
    keys = available(pool, period_key, sorted({s for s, _ in seeds}))
    cycles = available(pool, lambda p: cycle(p, keys), [p for p in sorted(seeds) if p[0] in keys])
    # Before a sprint ID is known, one unreadable todo is one discovery gap.
    missing = len(pairs) - len(links) + len(seeds) - len(cycles)
    selected = [p for p, ((start, end), _) in cycles.items() if start <= today <= end]
    # Only fall back to past work when we know there are no active sprints.
    if not selected and not missing:
        latest = max((end for (_, end), _ in cycles.values() if end < today), default=None)
        selected = [p for p, ((_, end), _) in cycles.items() if end == latest]

    def verify(pair):
        scope = members(*pair, False)
        mine = members(*pair, True)
        todo = seeds[pair]
        if not todo <= scope or not mine <= scope or not mine & todo:
            raise ValueError("inconsistent participation")
        period, name = cycles[pair]
        return Target(period, name, todo, scope, mine)

    targets = available(pool, verify, selected)
    return targets, missing + len(selected) - len(targets)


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
        targets, missing = discover(pool, pairs, today)
    print(f"待办 {count} 行，去重需求 {len(pairs)}，可读候选 {len(targets)}，未能核实 {missing}。")
    for target in targets.values():
        print("周期内候选" if today <= target.period[1] else "周期已结束，仍有个人在办需求")
        print(f"可见需求 {len(target.scope)}，参与人命中 {len(target.mine)}，待办交集 {len(target.seeds & target.mine)}。")
    if missing and not targets:
        raise ValueError("no verified scope")


if __name__ == "__main__":
    try:
        main()
    except READ_ERRORS as exc:
        raise SystemExit(f"无法确认完整结果，请核查登录、字段及分页。{type(exc).__name__}")
