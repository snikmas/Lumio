"""Allowlisted token counters; missing data is never an implicit zero."""

from typing import TypedDict

# Native JSON numbers must be exact across the Python/JavaScript boundary.
MAX_COUNTER = 2**53 - 1


class UsageSnapshot(TypedDict):
    calls: int
    totals: dict[str, int]
    coverage: dict[str, int]


COUNTERS = ("input_tokens", "output_tokens", "cached_input_tokens", "reasoning_output_tokens")


def validated_usage(value: object, *, format: str = "codex") -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    names = COUNTERS if format == "codex" else ("input", "output", "cacheRead", "cacheWrite")
    counts: dict[str, int] = {}
    for key in names:
        if key in value:
            count: object = value[key]
            if (
                not isinstance(count, int)
                or type(count) is not int
                or not 0 <= count <= MAX_COUNTER
            ):
                return {}
            counts[key] = count
    if format == "codex":
        result = {key: counts[key] for key in names if key in counts}
    else:
        # OMP input, cacheRead and cacheWrite are disjoint, not a total plus cache.
        result = {"output_tokens": counts["output"]} if "output" in counts else {}
        if all(key in counts for key in ("input", "cacheRead", "cacheWrite")):
            total_input = counts["input"] + counts["cacheRead"] + counts["cacheWrite"]
            if total_input > MAX_COUNTER:
                return {}
            result.update(input_tokens=total_input, cached_input_tokens=counts["cacheRead"])
        # OMP's output counter does not establish a separate reasoning count.
    incoming = result.get("input_tokens")
    cached = result.get("cached_input_tokens")
    output = result.get("output_tokens")
    reasoning = result.get("reasoning_output_tokens")
    if (incoming is not None and cached is not None and cached > incoming) or (
        output is not None and reasoning is not None and reasoning > output
    ):
        return {}
    if incoming is None:
        result.pop("cached_input_tokens", None)
    return result


class TurnUsage:
    """Count leaf model requests once, with per-counter coverage."""

    def __init__(self) -> None:
        self.calls = 0
        self.totals: dict[str, int] = dict.fromkeys(COUNTERS, 0)
        self.coverage: dict[str, int] = dict.fromkeys(COUNTERS, 0)

    def add(self, usage: object) -> None:
        self.calls += 1
        for key, count in validated_usage(usage).items():
            self.totals[key] += count
            self.coverage[key] += 1

    def snapshot(self) -> UsageSnapshot:
        return {"calls": self.calls, "totals": dict(self.totals), "coverage": dict(self.coverage)}
