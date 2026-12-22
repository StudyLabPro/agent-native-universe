"""Recompute all flight alternatives and reconstruct costs and deadlines from raw journals."""
from collections import Counter, defaultdict
from pathlib import Path
import json
import sys

if not __debug__:
    raise RuntimeError("Enable assertions for this audit")

LIMIT = 850_000**2


def sweep(profile, offset):
    """Integer distances, ascending sample index on ties."""
    assert len(profile) == 723 and len(offset) == 3
    return min((sum((v + 1000 * x)**2 for v, x in zip(profile[i:i+3], offset)), i // 3)
               for i in range(0, 723, 3))


def pick(grid, branches):
    if grid[0] >= LIMIT:
        return 0
    valid = (i for i in sorted(branches) if grid[i] >= LIMIT)
    return max(valid, key=grid.__getitem__, default=-1)


def encode(decision):
    return "-" if decision == -1 else str(decision)


def audit(path, row, world):
    cfg = json.loads((path / "config.json").read_text())
    deadline = world["deadline"]
    assert cfg["taskStream"]["deadlineTicks"] == deadline
    assert cfg["taskStream"]["flight"]["scenes"] == world["scenes"]
    assert cfg["seed"] == world["seed"]
    profiles = cfg["taskStream"]["flight"]["profiles"]
    created, submissions, evaluated, expired = {}, {}, {}, {}
    measures, traffic = defaultdict(dict), defaultdict(list)
    spent, deductions = Counter(), 0
    payment_ids = set()
    for seq, line in enumerate((path / "events.jsonl").open(), 1):
        event = json.loads(line)
        assert event["seq"] == seq and event["runId"] == row["runId"]
        data, kind, tick = event["data"], event["type"], event["tick"]
        if kind == "task.created":
            task = data["task"]
            created[task["id"]] = task
        elif kind == "resource.spent":
            action = data["action"]
            assert data["cost"] == cfg["costs"][action]
            spent[action] += 1
            deductions += data["cost"]["credits"]
            if action in ("send", "store"):
                payment_ids.add(event["eventId"])
        elif kind == "memory.stored" and data["action"] == "store":
            payment_ids.remove(event["causationId"])
            v = data["value"]
            measures[v["taskId"]][v["branch"]] = (tick, event["actorId"], v["distance2"], v["index"])
        elif kind == "message.sent":
            payment_ids.remove(event["causationId"])
            msg = data["message"]
            payload = msg["payload"]
            traffic[payload["taskId"]].append((tick, msg["senderId"], msg["recipientId"], payload))
        elif kind == "task.submitted":
            sub = data["submission"]
            submissions[sub["taskId"]] = sub["result"], tick
        elif kind == "task.evaluated":
            evaluated[data["taskId"]] = data["accepted"], tick
        elif kind == "task.expired":
            expired[data["taskId"]] = tick
    assert seq == row["events"] and event["hash"] == row["finalEventHash"]
    assert not payment_ids and len(created) == 40 and spent["send"] == row["messages"]
    assert spent["reason"] == spent["store"] == sum(len(v) for v in measures.values())
    assert len(submissions) == len(evaluated) == 40 - len(expired)
    assert deductions == row["credits"]
    for i, (key, task) in enumerate(created.items()):
        start = i + 2
        shift = world["scenes"][i]
        assert task["input"] == {"shift": shift} and task["createdTick"] == start
        assert task["deadlineTick"] == start + deadline
        options = [sweep(profile, shift) for profile in profiles]
        grid = [d for d, _ in options]
        assert grid == world["grid"][i]
        full = pick(grid, range(3))
        assert world["reference"][i] == encode(full)
        policy = row["policy"]
        danger = grid[0] < LIMIT
        push = policy == "adaptive" and deadline == 2
        wait = policy in ("adaptive", "request") and danger and not push
        checked = {0}
        if policy == "exhaustive" or push or wait or (policy == "matched" and danger):
            checked.update([1, 2])
        elif danger and policy == "local":
            checked.add(1 if shift[1] >= 0 else 2)
        assert set(measures[key]) == checked
        assert row["tested"][i] == str(sum(1 << b for b in checked))
        expected = []
        for branch in checked:
            peer = branch > 0 and (push or wait)
            actor = f"N000{branch+1}" if peer else "N0001"
            at = start + int(peer and wait)
            assert measures[key][branch] == (at, actor, *options[branch])
            if peer:
                if wait:
                    expected.append((start, "N0001", actor, dict(kind="request", taskId=key, shift=shift)))
                expected.append((at, actor, "N0001", dict(kind="score", taskId=key, branch=branch,
                                                         distance2=grid[branch])))
        assert sorted(expected) == sorted(traffic[key])
        decision = pick(grid, checked)
        age = 3 if wait else 2
        if age > deadline:
            assert expired[key] == start + deadline + 1 and key not in submissions
            assert row["choices"][i] == row["ages"][i] == "x"
        else:
            assert submissions[key] == (decision, start + age)
            assert evaluated[key] == (decision == full, start + age)
            assert row["choices"][i] == encode(decision) and row["ages"][i] == str(age)
    return seq


def main(source, root, supplement=None):
    records = json.loads(Path(source).read_text())["worlds"]
    events = 0
    assert len(records) == 40
    for world in records:
        assert len(world["runs"]) == 4
        for arm, row in enumerate(world["runs"], 1):
            path = Path(root) / "genesis-1" / f"U{arm:04d}" / row["runId"]
            events += audit(path, row, world)
    if supplement:
        extra = json.loads(Path(supplement).read_text())["rows"]
        assert len(extra) == len(records)
        for row, world in zip(extra, records):
            assert row["policy"] == "matched" and row["tested"] == world["runs"][2]["tested"]
            assert row["configHash"] == world["runs"][0]["configHash"]
            events += audit(Path(root) / "genesis-1" / "U0005" / row["runId"], row, world)
    runs = 200 if supplement else 160
    print(f"Verified {runs} runs and {events} events, including {runs*40} deadlines and {runs*120} branch scores")


if __name__ == "__main__":
    main(*sys.argv[1:])
