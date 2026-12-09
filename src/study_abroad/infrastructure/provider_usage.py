"""Allowlisted token counters; missing data is never an implicit zero."""

# Native JSON numbers must be exact across the Python/JavaScript boundary.
MAX_COUNTER = 2**53 - 1
COUNTERS = ("input_tokens", "output_tokens", "cached_input_tokens", "reasoning_output_tokens")


def validated_usage(value, *, format="codex"):
    if not isinstance(value, dict):
        return {}
    names = COUNTERS if format == "codex" else ("input", "output", "cacheRead", "cacheWrite")
    if any(
        key in value and (type(value[key]) is not int or not 0 <= value[key] <= MAX_COUNTER)
        for key in names
    ):
        return {}
    if format == "codex":
        result = {key: value[key] for key in names if key in value}
    else:
        # OMP input, cacheRead and cacheWrite are disjoint, not a total plus cache.
        result = {"output_tokens": value["output"]} if "output" in value else {}
        if all(key in value for key in ("input", "cacheRead", "cacheWrite")):
            incoming = value["input"] + value["cacheRead"] + value["cacheWrite"]
            if incoming > MAX_COUNTER:
                return {}
            result.update(input_tokens=incoming, cached_input_tokens=value["cacheRead"])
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

    def __init__(self):
        self.calls = 0
        self.totals: dict[str, int] = dict.fromkeys(COUNTERS, 0)
        self.coverage: dict[str, int] = dict.fromkeys(COUNTERS, 0)

    def add(self, usage):
        self.calls += 1
        for key, count in validated_usage(usage).items():
            self.totals[key] += count
            self.coverage[key] += 1

    def snapshot(self):
        return {"calls": self.calls, "totals": dict(self.totals), "coverage": dict(self.coverage)}
