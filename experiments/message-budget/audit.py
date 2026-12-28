"""Rebuild choices, receipts, actual expiration events and costs from Genesis journals."""
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "neighbor-query"))
from audit import audit as original, rank  # noqa: E402

if not __debug__:
    raise RuntimeError("Assertions must be enabled")

PANEL = "8c3f06b6e0c389835875325308bdfaaae31afae46b67d02e69678b7a07281d83"
CAPS = [160, 64, 32, 16, 8, 0, "deadline"]


def inspect(lib, row, journal):
    created, expired, executed, submissions, decisions = {}, {}, {}, {}, {}
    messages, paid, used = defaultdict(list), set(), set()
    costs = traffic = events = 0
    for line in journal.open():
        event = json.loads(line)
        events += 1
        assert event["seq"] == events and event["runId"] == row["runId"]
        data, kind, tick = event["data"], event["type"], event["tick"]
        if kind == "task.created":
            task = data["task"]
            assert task["id"] not in created and tick == task["createdTick"]
            created[task["id"]] = task
        elif kind == "task.expired":
            assert data["taskId"] not in expired
            expired[data["taskId"]] = tick
        elif kind == "memory.stored" and data["action"] == "execute":
            assert data["taskId"] not in executed and event["actorId"] == "N0001"
            executed[data["taskId"]] = tick, data["value"]
        elif kind == "resource.spent":
            costs += data["cost"]["credits"]
            traffic += data["cost"]["bandwidthBytes"]
            if data["action"] == "send":
                assert data["cost"]["credits"] == 1 and data["cost"]["bandwidthBytes"] == 256
                paid.add(event["eventId"])
        elif kind == "message.sent":
            msg = data["message"]
            messages[msg["payload"]["taskId"]].append(msg)
            assert event["causationId"] not in used
            used.add(event["causationId"])
        elif kind == "task.submitted":
            msg = data["submission"]
            assert msg["taskId"] not in submissions and tick == msg["submittedTick"]
            submissions[msg["taskId"]] = msg
        elif kind == "task.evaluated":
            assert data["taskId"] not in decisions and tick == data["completedTick"]
            decisions[data["taskId"]] = data
    assert events == row["events"] and event["hash"] == row["finalEventHash"]
    assert costs == row["credits"] and traffic == row["bytes"]
    assert paid == used and len(paid) == row["messages"]
    assert len(created) == len(executed) == len(lib["samples"]) == 80
    assert len(expired) == row["expired"] and not set(expired) & set(submissions)
    assert set(submissions) == set(decisions) == set(created) - set(expired)
    templates = [int(x, 16) for x in lib["templates"]]
    arm, schedule = row["arm"], row["deadline"]
    remaining = {"deadline": 160, "deadline-32": 32}.get(arm, arm)
    for i, (task_id, task) in enumerate(created.items()):
        deadline = schedule[i] if isinstance(schedule, list) else schedule
        start = i + 2
        assert task["createdTick"] == start and task["deadlineTick"] == start + deadline
        sample = lib["samples"][i]
        mask, cue = int(sample["mask"], 16), int(sample["cue"], 16)
        assert task["input"] == dict(mask=sample["mask"], observed=f"{cue & mask:032x}",
                                     templates=lib["templates"], blocks=sample["blocks"])
        order, score = rank(templates, cue, mask)
        fits = arm not in ("deadline", "deadline-32") or deadline == 3
        ask = fits and remaining >= 2 and 829 <= score <= 989
        if ask:
            remaining -= 2
            blocks = [int(x, 16) for x in sample["blocks"]]
            split = templates[order[0]] ^ templates[order[1]]
            peer = max(range(3), key=lambda k: (split & blocks[k]).bit_count())
            assert row["choices"][i] == str(peer)
            request, reply = messages[task_id]
            assert request["senderId"] == reply["recipientId"] == "N0001"
            assert request["recipientId"] == reply["senderId"] == f"N{peer+2:04d}"
            assert request["sentTick"] == start and reply["sentTick"] == start + 1
            values = "".join(str((cue >> j) & 1) for j in range(128) if blocks[peer] & (1 << j))
            assert request["payload"] == dict(kind="request", taskId=task_id)
            assert reply["payload"] == dict(kind="measurement", taskId=task_id, values=values)
            order, score = rank(templates, cue, mask | blocks[peer])
        else:
            assert row["choices"][i] == "-" and not messages[task_id]
        result = order[0] if score >= (879 if ask else 909) else -1
        assert executed[task_id] == (start + 1 + int(ask), result)
        assert row["labels"][i] == ("-" if sample["label"] == -1 else str(sample["label"]))
        if ask and deadline == 2:
            assert expired[task_id] == start + 3 and row["predictions"][i] == "x"
        else:
            assert submissions[task_id]["result"] == result
            assert decisions[task_id]["accepted"] == (result == sample["label"])
            assert decisions[task_id]["completedTick"] == start + 2 + int(ask)
            assert row["predictions"][i] == ("-" if result == -1 else str(result))
    return events


def main(panel, root, data):
    raw = Path(panel).read_bytes()
    assert sha256(raw).hexdigest() == PANEL
    libs, rows = json.loads(raw)["libraries"][20:], json.loads(Path(data).read_bytes())
    assert len(libs) == 20 and len(rows) == len({r["runId"] for r in rows}) == 340
    total = 0
    for i, row in enumerate(rows):
        lib = libs[i // 17]
        assert lib["library"] == row["library"] == i // 17 + 30
        slot = i % 17
        universe = slot + 1 if slot < 3 else 2
        journal = Path(root) / "genesis-1" / f"U{universe:04d}" / row["runId"] / "events.jsonl"
        if slot < 3:
            assert row["arm"] == ["independent", "targeted", "random"][slot]
            total += original(lib, row, journal)
        else:
            assert row["deadline"] == (3 if slot < 10 else 2)
            assert row["arm"] == CAPS[(slot - 3) % 7]
            total += inspect(lib, row, journal)
    print(f"Audited {len(rows)} runs, {total} events and {len(rows)*80} task opportunities")


if __name__ == "__main__":
    main(*sys.argv[1:])
