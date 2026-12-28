"""Materialize the frozen ANU panel from a local MagicBrain Git object."""
import csv
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory

import numpy as np

REVISION = "310b8866f0b8719d63615a15622215e3c4624a44"
TEST_HASH = "829de7373fe45b0b3e3d0181ff0a03c86799da7b71f4b79c205abc391a239c06"


def prepare(source, *, mixed=False):
    from scripts.masked_recall import bits, corrupt, masked_match, sources

    data = source / "docs/masked-recall"
    raw = (data / "test.csv.gz").read_bytes()
    calibration = json.loads((data / "calibration.json").read_text())
    thresholds = calibration["thresholds"]
    if (np.__version__ != "1.26.4" or hashlib.sha256(raw).hexdigest() != TEST_HASH
            or thresholds["96"]["direct"] != 909 or thresholds["64"]["direct"] != 879):
        raise ValueError("Unexpected MagicBrain version or calibration")
    prior = iter(csv.DictReader(io.StringIO(gzip.decompress(raw).decode())))
    libraries = []
    for library in (range(50, 90) if mixed else range(10, 50)):
        seed = [20261227, 12, library] if mixed else [20261222, 2, library]
        rng = np.random.Generator(np.random.PCG64(seed))
        clean, _ = sources(rng)
        templates = clean[:8]
        samples = []
        for label, pattern in enumerate(clean):
            for draw in range(5):
                cue = corrupt(rng, pattern, 8)
                order = rng.permutation(128)
                pieces = [np.isin(np.arange(128), indices) for indices in np.split(order, 4)]
                if library < 30:
                    for missing in (0, 32, 64, 96):
                        visible = np.isin(np.arange(128), order[missing:])
                        best, score = masked_match(templates, cue, visible)
                        row = next(prior)
                        observed = [row[k] for k in (
                            "library", "source", "draw", "missing", "mask", "observed",
                            "direct_label", "direct_score",
                        )]
                        expected = [library, label, draw, missing, bits(visible),
                                    bits(cue * visible), best, score]
                        if observed != list(map(str, expected)):
                            raise ValueError("MagicBrain transfer mismatch")
                samples.append(dict(cue=bits(cue), mask=bits(pieces[3]),
                                    blocks=[bits(p) for p in pieces[:3]], label=label if label < 8 else -1))
        np.random.default_rng([20261227, 13, library] if mixed else [20261222, 3, library]).shuffle(samples)
        libraries.append(dict(library=library, templates=[bits(t) for t in templates], samples=samples))
        if mixed:
            deadlines = [2] * 40 + [3] * 40
            np.random.default_rng([20261227, 14, library]).shuffle(deadlines)
            libraries[-1]["deadlines"] = deadlines
    if not mixed and next(prior, None) is not None:
        raise ValueError("Extra rows in the transfer table")
    return dict(revision=REVISION, testHash=TEST_HASH, libraries=libraries)


def main(repo, *, mixed=False):
    with TemporaryDirectory() as tmp:
        archive = subprocess.check_output([
            "git", "-C", repo, "archive", REVISION, "--", "magicbrain", "scripts/masked_recall.py",
            "scripts/memory_rejection.py", "docs/masked-recall/test.csv.gz",
            "docs/masked-recall/calibration.json",
        ])
        with tarfile.open(fileobj=io.BytesIO(archive)) as files:
            files.extractall(tmp, filter="data")
        sys.path.insert(0, tmp)
        print(json.dumps(prepare(Path(tmp), mixed=mixed), separators=(",", ":")))


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo")
    parser.add_argument("--mixed", action="store_true", help="Holdout libraries 50–89 for mixed deadlines")
    args = parser.parse_args()
    main(args.repo, mixed=args.mixed)
