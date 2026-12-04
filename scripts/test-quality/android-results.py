"""Reject missing, empty, skipped-only, malformed, or unsuccessful Gradle reports."""

import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


def summarize(directory):
    files = sorted(Path(directory).glob("TEST-*.xml"))
    if not files:
        raise ValueError("Android JUnit reports are missing")
    totals = dict(tests=0, executed=0, skipped=0, failures=0, errors=0)
    for file in files:
        root = ET.parse(file).getroot()
        if root.tag != "testsuite":
            raise ValueError(f"Unexpected JUnit root in {file}")
        counts = {name: int(root.get(name, "0")) for name in ("tests", "skipped", "failures", "errors")}
        cases = root.findall("testcase")
        observed = dict(tests=len(cases), skipped=sum(case.find("skipped") is not None for case in cases),
                        failures=sum(case.find("failure") is not None for case in cases),
                        errors=sum(case.find("error") is not None for case in cases))
        if any(value < 0 for value in counts.values()) or counts != observed:
            raise ValueError(f"Inconsistent JUnit counts in {file}: {counts} vs {observed}")
        for name, value in counts.items():
            totals[name] += value
    totals["executed"] = totals["tests"] - totals["skipped"]
    if totals["executed"] <= 0 or totals["failures"] or totals["errors"]:
        raise ValueError(f"Android tests did not execute successfully: {totals}")
    return {**totals, "files": len(files)}


if __name__ == "__main__":
    try:
        print(json.dumps(summarize(sys.argv[1] if len(sys.argv) > 1 else
                                   "android/app/build/test-results/testDebugUnitTest"), indent=2))
    except (ValueError, ET.ParseError, OSError) as error:
        sys.exit(str(error))
