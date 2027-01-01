"""Represent the verified portal preparation in the shared public programme search."""

from uuid import UUID

from study_abroad.application import hit_portal_route as hit
from study_abroad.application.support_views import ProgrammeView
from study_abroad.infrastructure.sources.catalogue_data import identity


def prepared_programme(university_id: UUID) -> ProgrammeView | None:
    if university_id != identity("university:cn-harbin-technology"):
        return None
    return {
        "name": hit.PROGRAMME,
        "name_en": hit.PROGRAMME,
        "name_zh": "计算机科学与技术",
        "levels": ["master"],
        "languages": ["Chinese", "English"],
        "campus": None,
        "url": hit.MASTER_GUIDE,
        "source_key": hit.ROUTE_ID,
        "source_url": hit.MAJORS,
        "applicant_scope": None,
        "admissions_note": None,
        "checked_on": hit.GUIDES_REVIEWED.date().isoformat(),
        "source_scope": hit.SCOPE,
        "opportunity_id": None,
        "intake": hit.INTAKE,
        "preparation_route": hit.ROUTE_ID,
    }
