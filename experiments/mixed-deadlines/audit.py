"""Check deadlines and independently reconstruct decisions and costs from raw Genesis events."""
from hashlib import sha256
import json
from pathlib import Path
from runpy import run_path
import sys

sys.dont_write_bytecode = True
inspect = run_path(str(Path(__file__).resolve().parents[1] / "message-budget/audit.py"))["inspect"]


def main(panel, root, data):
    raw = Path(panel).read_bytes()
    assert sha256(raw).hexdigest() == "9eef91464cd9c77331b5f633e724ff0dcf695aa5e6f2f6d7e5ac2fcdb126f88f"
    libs, rows = json.loads(raw)["libraries"], json.loads(Path(data).read_bytes())
    assert len(libs) == 40 and len(rows) == len({r["runId"] for r in rows}) == 120
    total = 0
    for i, row in enumerate(rows):
        lib = libs[i // 3]
        assert lib["library"] == row["library"] == i // 3 + 50
        assert row["deadline"] == lib["deadlines"]
        assert row["arm"] == [0, 32, "deadline-32"][i % 3]
        journal = Path(root) / "genesis-1" / "U0002" / row["runId"] / "events.jsonl"
        total += inspect(lib, row, journal)
    print(f"Audited {len(rows)} runs, {total} events and {len(rows)*80} task opportunities")


if __name__ == "__main__":
    main(*sys.argv[1:])
