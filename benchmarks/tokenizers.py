"""Optional offline comparison of synthetic fixtures and prior Codex increments."""
import json
import statistics
import sys
import time

import psutil
import tiktoken


def errors(rows, key):
    if not rows:
        return None
    absolute = [abs(row[key] - row["actual"]) for row in rows]
    return {
        "n": len(rows),
        "wape": sum(absolute) / sum(row["actual"] for row in rows),
        "medianRelative": statistics.median(error / row["actual"] for row, error in zip(rows, absolute)),
        "maxRelative": max(error / row["actual"] for row, error in zip(rows, absolute)),
    }


def compare(fixture_path, name):
    with open(fixture_path, encoding="utf-8-sig") as source:
        data = json.load(source)
    rows = data["fixtures"]
    process = psutil.Process()
    before = process.memory_info().rss
    start = time.perf_counter()
    encoding = tiktoken.get_encoding(name)
    initialization_ms = 1000 * (time.perf_counter() - start)
    after = process.memory_info().rss
    for row in rows:
        row["estimate"] = len(encoding.encode_ordinary(row["text"]))
    start = time.perf_counter()
    checksum = sum(len(encoding.encode_ordinary(row["text"])) for _ in range(500) for row in rows)
    elapsed_ms = 1000 * (time.perf_counter() - start)
    comparable = [row for row in rows if row["actual"] and row["actual"] > 0]
    return {
        "encoding": name,
        "evaluations": len(rows) * 500,
        "elapsedMs": elapsed_ms,
        "initializationMs": initialization_ms,
        "rssAfterInitBytes": after,
        "rssIncreaseBytes": after - before,
        "checksum": checksum,
        "estimated": errors(comparable, "estimate"),
        "proxy": errors(comparable, "proxy"),
        "byCategory": {
            kind: {
                "estimates": [row["estimate"] for row in rows if row["kind"] == kind],
                "proxy": [row["proxy"] for row in rows if row["kind"] == kind],
                "error": errors([row for row in comparable if row["kind"] == kind], "estimate"),
            }
            for kind in sorted({row["kind"] for row in rows})
        },
    }


if __name__ == "__main__":
    print(json.dumps(compare(sys.argv[1], sys.argv[2])))
