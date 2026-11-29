"""Measure local benchmark latency and sampled resident memory by engine."""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryFile
import time

import psutil


def run_engine(node, engine):
    script = Path(__file__).resolve().parents[1] / "scripts" / "receiptOcrBenchmark.js"
    with TemporaryFile() as output:
        with psutil.Popen(
            [node, str(script), engine], stdout=output, stderr=subprocess.DEVNULL
        ) as process:
            peak = 0
            members = [process]
            next_refresh = 0
            while process.poll() is None:
                now = time.monotonic()
                if now >= next_refresh:
                    members = [process, *process.children(recursive=True)]
                    next_refresh = now + 0.25
                rss = 0
                for member in members:
                    try:
                        rss += member.memory_info().rss
                    except psutil.NoSuchProcess:
                        continue
                peak = max(peak, rss)
                time.sleep(0.025)
            if process.returncode:
                output.seek(0)
                try:
                    failure = json.load(output)
                except (ValueError, UnicodeError):
                    failure = {}
                raise RuntimeError(f"{engine} benchmark failed: {failure.get('code', f'EXIT_{process.returncode}')}")
        output.seek(0)
        result = json.load(output)
    result["peakTreeMiB"] = round(peak / (1024 * 1024), 1)
    return result


if __name__ == "__main__":
    results = []
    for engine in ("rapidocr", "tesseract"):
        print(f"Benchmarking {engine} on the synthetic fixtures...", file=sys.stderr, flush=True)
        results.append(run_engine(sys.argv[1], engine))
    print(json.dumps(results, indent=2))
