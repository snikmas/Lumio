"""Project retained evidence from trusted tool results in the current turn."""

import json
from uuid import UUID

from langchain_core.messages import HumanMessage, ToolMessage
from pydantic import ValidationError

from study_abroad.domain.models import SourceEvidence, SourceMode


def answer_citations(messages):
    current = []
    for message in reversed(messages):
        if isinstance(message, HumanMessage):
            break
        if isinstance(message, ToolMessage):
            current.append(message)
    citations = {}
    for message in reversed(current):
        for record in _evidence_records(message):
            target = record.get("target", {})
            requirements = (record.get("catalogue") or record).get("requirements", [])
            requirement_sources = {
                identifier for item in requirements for identifier in item.get("evidence_ids", [])
            }
            sources = sorted(
                record.get("evidence", []),
                key=lambda source: source.get("evidence_id") not in requirement_sources,
            )
            for source in sources:
                try:
                    evidence = SourceEvidence.model_validate(source)
                except ValidationError:
                    continue
                identifier = str(evidence.evidence_id)
                opportunity_id = record.get("opportunity_id")
                citations[opportunity_id, identifier] = {
                    "evidence_id": identifier,
                    "opportunity_id": opportunity_id,
                    "title": record.get("name")
                    or target.get("programme")
                    or target.get("institution")
                    or "Programme evidence",
                    "url": str(evidence.url),
                    "excerpt": evidence.excerpt,
                    "checked_at": evidence.checked_at.isoformat(),
                    "applicability": evidence.applicable_scope,
                    "intake": target.get("intake"),
                    **_manual_attribution(evidence),
                    "provenance": (
                        "maintained"
                        if opportunity_id
                        and record.get("mode") == "maintained"
                        and evidence.mode.value == "live"
                        else evidence.mode.value
                    ),
                }
    return list(citations.values())


def _manual_attribution(evidence):
    if evidence.mode != SourceMode.MANUAL:
        return {}
    method = "unspecified"
    parts = evidence.source_version.split(":")
    if len(parts) == 3 and parts[0] == "operator-review":
        try:
            UUID(parts[1])
        except ValueError:
            pass
        else:
            method = {"human": "human_checked", "ai_assisted_operator": "ai_assisted"}.get(
                parts[2], "unspecified"
            )
    return {"source_version": evidence.source_version, "review_method": method}


def _evidence_records(message):
    if message.name not in {
        "get_catalogue_detail",
        "get_application",
        "compare_catalogue",
        "inspect_programme",
        "preview_preparation",
        "preparation_workflow",
        "research_job",
    }:
        return
    result = json.loads(message.content)
    if not result.get("ok"):
        return
    data = result["data"]
    if message.name in {"get_catalogue_detail", "compare_catalogue"}:
        entries = [data] if message.name == "get_catalogue_detail" else data["entries"]
        for entry in entries:
            yield entry["record"]
    else:
        draft = (
            data.get("draft")
            or (data.get("preview") or {}).get("draft")
            or (data.get("application") or {}).get("draft")
        )
        if draft:
            yield draft
