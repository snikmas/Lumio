"""Explicit simulation adapter: never sends an application to an institution."""

from typing import Literal
from uuid import UUID

from study_abroad.domain.workflow import ReviewPackage


class FixtureSubmissionAdapter:
    mode = "fixture"

    def __init__(
        self, outcome: Literal["success", "rejection", "timeout", "handoff"] = "handoff"
    ) -> None:
        if outcome not in {"success", "rejection", "timeout", "handoff"}:
            raise ValueError("Unknown simulated submission outcome.")
        self.outcome = outcome
        self.calls = 0

    def submit(self, package: ReviewPackage, operation_id: UUID) -> tuple[str, str | None, str]:
        self.calls += 1
        if self.outcome == "timeout":
            raise TimeoutError("Simulated possible acceptance; reconcile before retrying.")
        if self.outcome == "success":
            return (
                "simulated_success",
                f"fixture-receipt:{operation_id}",
                "Simulated acceptance only; no live institution received this package.",
            )
        if self.outcome == "rejection":
            return "failed", None, "The fixture route rejected the package."
        return "human_handoff", None, "The route requires applicant-owned completion."
