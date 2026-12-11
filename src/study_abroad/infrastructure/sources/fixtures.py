"""Exact URL lookup over an explicitly supplied directory of programme fixtures."""

import json
from copy import deepcopy
from pathlib import Path

from study_abroad.application.errors import SourceNotFound
from study_abroad.domain.json_data import ModelData
from study_abroad.domain.models import ApplicationDraft, SourceMode


class FixtureProgrammeSource:
    def __init__(self, directory: Path) -> None:
        self._records: dict[str, ModelData] = {}
        paths = sorted(directory.glob("*.json"))
        if not paths:
            raise SourceNotFound("No programme fixtures found in the selected directory.")
        for path in paths:
            data = json.loads(path.read_text(encoding="utf-8"))
            draft = ApplicationDraft.model_validate(data)
            if any(item.mode != SourceMode.FIXTURE for item in draft.evidence):
                raise ValueError("The fixture source adapter rejects live-labelled evidence.")
            url = str(draft.target.candidate_url)
            if url in self._records:
                raise ValueError("Multiple fixtures use the same programme URL.")
            self._records[url] = draft.model_dump()

    def read(self, source_url: str) -> ModelData:
        try:
            return deepcopy(self._records[source_url])
        except KeyError:
            raise SourceNotFound(
                "No fixture supports this programme URL; no live fetch attempted."
            ) from None
