"""Audit each signal, signed-off prediction and send cost from Genesis journals."""
from collections import defaultdict
from fractions import Fraction
from math import isqrt
from pathlib import Path
import json
import sys

if not __debug__:
    raise RuntimeError("Assertions are required for this audit")


def rank(templates, cue, mask):
    visible = cue & mask
    scores = []
    for template in templates:
        den = visible.bit_count() * (template & mask).bit_count()
        scores.append(Fraction((template & visible).bit_count() ** 2, max(1, den)))
    order = sorted(range(8), key=scores.__getitem__, reverse=True)
    return order, isqrt(scores[order[0]] * 1_000_000 // 1)


def audit(lib, row, path):
    decisions, requests, costs, payments = {}, defaultdict(list), set(), set()
    created, submissions, events = {}, {}, 0
    for line in path.open():
        event = json.loads(line)
        data, kind = event["data"], event["type"]
        events += 1
        assert event["runId"] == row["runId"] and event["seq"] == events
        if kind == "task.created":
            item = data["task"]
            created[item["id"]] = item
        elif kind == "resource.spent" and data["action"] == "send":
            assert data["cost"]["credits"] == 1 and data["cost"]["bandwidthBytes"] == 256
            costs.add(event["eventId"])
        elif kind == "message.sent":
            message = data["message"]
            requests[message["payload"]["taskId"]].append(message)
            payments.add(event["causationId"])
        elif kind == "task.submitted":
            answer = data["submission"]
            submissions[answer["taskId"]] = answer
        elif kind == "task.evaluated":
            decisions[data["taskId"]] = data
    assert len(costs) == row["messages"] and payments == costs
    assert events == row["events"] and event["hash"] == row["finalEventHash"]
    assert len(created) == len(submissions) == len(decisions) == len(lib["samples"]) == 80
    templates = [int(value, 16) for value in lib["templates"]]
    queries = 0
    for i, (task_id, task) in enumerate(created.items()):
        sample = lib["samples"][i]
        mask, cue = int(sample["mask"], 16), int(sample["cue"], 16)
        assert task["input"] == {
            "templates": lib["templates"], "mask": sample["mask"],
            "observed": f"{cue & mask:032x}", "blocks": sample["blocks"],
        }
        order, score = rank(templates, cue, mask)
        choice = "-"
        if row["arm"] != "independent" and 829 <= score <= 989:
            queries += 1
            request, reply = requests[task_id]
            assert request["sentTick"] == i + 2 and reply["sentTick"] == i + 3
            assert request["senderId"] == reply["recipientId"] == "N0001"
            assert request["recipientId"] == reply["senderId"]
            index = int(reply["senderId"][1:]) - 2
            assert 0 <= index < 3
            choice = str(index)
            blocks = [int(value, 16) for value in sample["blocks"]]
            if row["arm"] == "targeted":
                split = templates[order[0]] ^ templates[order[1]]
                assert index == max(range(3), key=lambda k: (split & blocks[k]).bit_count())
            values = "".join(str((cue >> j) & 1) for j in range(128) if blocks[index] & (1 << j))
            assert request["payload"] == {"kind": "request", "taskId": task_id}
            assert reply["payload"] == {"kind": "measurement", "taskId": task_id, "values": values}
            order, score = rank(templates, cue, mask | blocks[index])
            cutoff = 879
        else:
            assert not requests[task_id]
            cutoff = 909
        result = order[0] if score >= cutoff else -1
        assert choice == row["choices"][i] and result == submissions[task_id]["result"]
        assert row["predictions"][i] == ("-" if result == -1 else str(result))
        assert row["labels"][i] == ("-" if sample["label"] == -1 else str(sample["label"]))
        assert decisions[task_id]["accepted"] == (result == sample["label"])
        assert decisions[task_id]["completedTick"] == i + 4 + (choice != "-") <= task["deadlineTick"]
    assert 2 * queries == row["messages"]
    return events


def main(panel, root, rows):
    libs = json.loads(Path(panel).read_text())["libraries"]
    rows = json.loads(Path(rows).read_text())
    arms = ("independent", "targeted", "random")
    assert len(rows) == 120 and len(libs) == 40
    events = 0
    for index, row in enumerate(rows):
        lib = libs[index // 3]
        arm = index % 3
        assert lib["library"] == row["library"] == index // 3 + 10 and row["arm"] == arms[arm]
        journal = Path(root) / "genesis-1" / f"U000{arm+1}" / row["runId"] / "events.jsonl"
        events += audit(lib, row, journal)
    print(f"Audited {len(rows)} runs, {events} events and {len(rows)*80} classifications")


if __name__ == "__main__":
    main(*sys.argv[1:])
