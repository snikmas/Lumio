"""Render preparation drafts, saved records, and status without changing them."""

from study_abroad.domain.models import Application, ApplicationDraft, ApplicationStatus


def render_fixture_preview(draft: ApplicationDraft) -> str:
    return _render_draft(draft, "fixture / not saved")


def render_application(application: Application) -> str:
    modes = (
        ", ".join(sorted({item.mode for item in application.draft.evidence})) or "source unknown"
    )
    return _render_draft(
        application.draft,
        f"{modes} / saved\nApplication: {application.application_id}\n"
        f"Version: {application.version}\nCreated: {application.created_at.isoformat()}\n"
        f"Updated: {application.updated_at.isoformat()}",
    )


def _render_draft(draft: ApplicationDraft, heading: str) -> str:
    lines = [
        heading,
        "Initial preparation preview; partial requirements, applicant eligibility unassessed.",
        "",
        "Target",
    ]
    for field in (
        "institution",
        "programme",
        "major",
        "qualification",
        "intake",
        "country",
        "campus",
        "study_mode",
        "official_programme_id",
        "candidate_url",
    ):
        lines.append(f"  {field}: {getattr(draft.target, field) or 'unknown'}")
    lines.extend([f"Preparation state: {draft.preparation_state}", "", "Initial requirements"])
    for item in draft.requirements:
        lines.extend(
            [
                f"  [{item.evidence_state}] {item.text}",
                f"    Scope: {item.applicable_scope}",
                f"    Evidence: {', '.join(map(str, item.evidence_ids)) or 'unavailable'}",
            ]
        )
    if not draft.requirements:
        lines.append("  No initial requirements supplied; checklist remains unknown.")
    lines.extend(["", "Fees (original currency; applicability must be reviewed)"])
    for fee in draft.fees:
        amount = "unknown" if fee.money.amount is None else str(fee.money.amount)
        lines.extend(
            [
                f"  [{fee.evidence_state}] {fee.description}: {amount} {fee.money.currency}",
                f"    Period: {fee.period}; academic year: {fee.academic_year or 'unknown'}",
                f"    Student category: {fee.student_category}; fee category: "
                f"{fee.fee_category or 'unknown'}",
                f"    Scope: {fee.applicable_scope}",
                f"    Evidence: {', '.join(map(str, fee.evidence_ids)) or 'unavailable'}",
                f"    Note: {fee.note}",
            ]
        )
    if not draft.fees:
        lines.append("  No fee estimates supplied.")
    lines.extend(["", "Candidate scholarships (not awards)"])
    for scholarship in draft.scholarships:
        lines.extend(
            [
                f"  [{scholarship.evidence_state}; "
                f"{scholarship.consideration_state}] {scholarship.name}",
                f"    Qualification: {scholarship.qualification}; "
                f"scope: {scholarship.applicable_scope}",
            ]
        )
        for benefit in scholarship.benefits:
            amount = "amount unspecified"
            if benefit.money is not None:
                value = "unknown" if benefit.money.amount is None else str(benefit.money.amount)
                amount = f"{value} {benefit.money.currency}"
            elif benefit.tuition_percent is not None:
                amount = f"{benefit.tuition_percent}% tuition"
            period = benefit.period or "duration unverified"
            lines.append(f"    Benefit: {benefit.description}; {amount}; {period}")
        lines.extend(f"    Condition: {condition}" for condition in scholarship.conditions)
        lines.extend(
            [
                f"    Application method: {scholarship.application_method}",
                f"    Evidence: {', '.join(map(str, scholarship.evidence_ids)) or 'unavailable'}",
                f"    Note: {scholarship.note}",
            ]
        )
    if not draft.scholarships:
        lines.append("  No candidates supplied; funding availability is unassessed.")
    lines.extend(["", "Source evidence (stored excerpts; source modes shown per item)"])
    for evidence in draft.evidence:
        lines.extend(
            [
                f"  {evidence.evidence_id}: {evidence.url}",
                f"    Mode: {evidence.mode}",
                f"    Excerpt: {evidence.excerpt}",
                f"    Checked: {evidence.checked_at.isoformat()}; "
                f"version: {evidence.source_version}",
                f"    Scope: {evidence.applicable_scope}",
            ]
        )
    if not draft.evidence:
        lines.append("  No evidence supplied.")
    action = draft.next_action
    lines.extend(
        [
            "",
            "Next action",
            f"  {action.description}",
            f"  Owner: {action.owner}",
            f"  Reason: {action.reason}",
            f"  Blocker: {action.blocker or 'none recorded'}",
        ]
    )
    return "\n".join(lines)


def render_application_list(applications: list[Application]) -> str:
    if not applications:
        return "No saved applications."
    lines = ["Saved applications"]
    for application in applications:
        draft = application.draft
        modes = ", ".join(sorted({item.mode for item in draft.evidence})) or "source unknown"
        lines.extend(
            [
                f"  {application.application_id} (version {application.version}; {modes})",
                f"    {draft.target.institution or 'unknown institution'} / "
                f"{draft.target.programme or 'unknown programme'} / "
                f"{draft.target.intake or 'unknown intake'}",
                f"    State: {draft.preparation_state}",
                f"    Next: {draft.next_action.description}",
                f"    Owner: {draft.next_action.owner}; blocker: "
                f"{draft.next_action.blocker or 'none recorded'}",
            ]
        )
    return "\n".join(lines)


def render_application_status(status: ApplicationStatus) -> str:
    modes = ", ".join(status.source_modes) or "source unknown"
    lines = [
        f"Application: {status.application_id} (version {status.version}; {modes} / saved)",
        f"Target: {status.target.institution or 'unknown'} / "
        f"{status.target.programme or 'unknown'} / {status.target.intake or 'unknown intake'}",
        f"State: {status.preparation_state}",
        status.progress,
        "Blockers:",
    ]
    lines.extend(f"  - {item}" for item in status.blockers)
    if not status.blockers:
        lines.append("  None recorded; readiness remains unassessed.")
    lines.append("Unknowns and review items:")
    lines.extend(f"  - {item}" for item in status.unknowns)
    if not status.unknowns:
        lines.append("  No additional items recorded; checklist completeness is unassessed.")
    lines.extend(
        [
            f"Next action: {status.next_action.description}",
            f"Owner: {status.next_action.owner}",
            f"Reason: {status.next_action.reason}",
        ]
    )
    return "\n".join(lines)
