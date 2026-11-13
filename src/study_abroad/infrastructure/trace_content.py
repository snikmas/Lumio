"""Redact secret fields and common credential formats without inspecting credentials."""

import json
import re

_SECRET_FIELD = re.compile(
    r"api.?key|authorization|password|passwd|secret|credential|private.?key|"
    r"access.?token|refresh.?token|(^|_)token$|cookie",
    re.IGNORECASE,
)
_SECRET_TEXT = re.compile(
    r"-----BEGIN [\w ]*PRIVATE KEY-----.*?-----END [\w ]*PRIVATE KEY-----"
    r"|\b(?:sk-|lsv2_)[a-zA-Z0-9_-]{8,}"
    r"|[\"']?(?:authorization|proxy-authorization|cookie|set-cookie)[\"']?\s*[:=]\s*[^\r\n]+"
    r"|\b(?:Bearer|Basic)\s+[a-zA-Z0-9._~+/=-]+"
    r"|[\"']?(?:api[ _-]?key|authorization|password|passwd|secret|access[ _-]?token|"
    r"refresh[ _-]?token|private[ _-]?key|credentials?|cookie)[\"']?\s*[:=]\s*"
    r"(?:\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)",
    re.IGNORECASE | re.DOTALL,
)


def redact(value):
    """Keep JSON-compatible trace content; do not reflect arbitrary object reprs."""
    if isinstance(value, dict):
        # A raw provider decision is traced before the host parses its tool
        # arguments. Apply the same document projection at this export boundary.
        from study_abroad.application.saved_preparation import REQUESTS, safe_arguments

        if (
            isinstance(value.get("name"), str)
            and value["name"] in REQUESTS
            and "arguments_json" in value
        ):
            try:
                arguments = json.loads(value["arguments_json"])
            except (ValueError, TypeError):
                arguments = None
            value = {
                **value,
                "arguments_json": json.dumps(
                    safe_arguments(value["name"], arguments),
                    ensure_ascii=False,
                ),
            }
        return {
            str(key): "[REDACTED]" if _SECRET_FIELD.search(str(key)) else redact(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [redact(item) for item in value]
    if isinstance(value, str):
        if value.lstrip().startswith(("{", "[")):
            try:
                return json.dumps(redact(json.loads(value)), ensure_ascii=False)
            except (ValueError, RecursionError):
                pass
        return _SECRET_TEXT.sub("[REDACTED]", value)
    if value is None or type(value) in (bool, int, float):
        return value
    return "[OMITTED]"
