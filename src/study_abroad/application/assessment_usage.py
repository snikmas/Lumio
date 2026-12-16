"""Only combine counters explicitly reported by the assessment providers."""

from collections.abc import Mapping, Sequence

type Usage = dict[str, int | dict[str, int]]


def usage_counters(value: object) -> dict[str, int | dict[str, int]] | None:
    """Only preserve numeric provider-reported counters, never raw diagnostics."""
    allowed = {
        "input_tokens",
        "output_tokens",
        "total_tokens",
        "cached_input_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
        "prompt_tokens",
        "completion_tokens",
        "reasoning_tokens",
        "cache_hit_tokens",
        "prompt_cache_hit_tokens",
        "prompt_cache_miss_tokens",
    }
    if not isinstance(value, dict):
        return None
    counters_input: Mapping[object, object] = value
    result: dict[str, int | dict[str, int]] = {
        key: item
        for key, item in counters_input.items()
        if isinstance(key, str) and key in allowed and type(item) is int and item >= 0
    }
    for key in (
        "input_tokens_details",
        "prompt_tokens_details",
        "output_tokens_details",
        "completion_tokens_details",
    ):
        detail = counters_input.get(key)
        if isinstance(detail, dict):
            detail_input: Mapping[object, object] = detail
            counters = {
                name: count
                for name, count in detail_input.items()
                if isinstance(name, str)
                and name in {"cached_tokens", "reasoning_tokens"}
                and type(count) is int
                and count >= 0
            }
            if counters:
                result[key] = counters
    return result or None


def total_usage(reports: Sequence[Usage | None]) -> Usage | None:
    totals: Usage = {}
    for report in reports:
        if report is None:
            continue
        for name, value in report.items():
            if isinstance(value, int):
                count = totals.get(name, 0)
                if isinstance(count, int):
                    totals[name] = count + value
            else:
                detail = totals.setdefault(name, {})
                if isinstance(detail, dict):
                    for key, count in value.items():
                        detail[key] = detail.get(key, 0) + count
    return totals or None
