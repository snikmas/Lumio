"""Local mail records and validation shared by Gmail operations."""

from __future__ import annotations

import hashlib
import json
import re
from typing import overload

from pydantic import JsonValue, TypeAdapter
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert

from study_abroad.domain.json_data import json_value
from study_abroad.infrastructure.gmail_provider import GmailError
from study_abroad.infrastructure.persistence.models import GmailPilotRow
from study_abroad.infrastructure.persistence.workflow import WorkflowTransaction

ADDRESS = re.compile(
    r"[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}\Z"
)
PROVIDER_ID = re.compile(r"[a-zA-Z0-9_-]{1,128}\Z")


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def address(value: object) -> str:
    if not isinstance(value, str) or len(value) > 254 or not ADDRESS.fullmatch(value):
        raise GmailError("gmail_single_address_required")
    return value.lower()


def header(value: str) -> str:
    if not value or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise GmailError("gmail_invalid_header")
    return value


class MailTx:
    def __init__(self, tx: WorkflowTransaction) -> None:
        self.tx = tx

    def get(self, key: str, default: JsonValue = None) -> JsonValue:
        row = self.tx.session.execute(
            select(GmailPilotRow.payload).where(GmailPilotRow.key == key)
        ).first()
        return row[0] if row is not None else default

    def put(self, key: str, value: object) -> None:
        payload = json_value(value)
        statement = insert(GmailPilotRow).values(key=key, payload=payload)
        self.tx.session.execute(
            statement.on_conflict_do_update(
                index_elements=[GmailPilotRow.key], set_={"payload": statement.excluded.payload}
            )
        )

    def items(self, prefix: str) -> list[tuple[str, JsonValue]]:
        return [
            (key, payload)
            for key, payload in self.tx.session.execute(
                select(GmailPilotRow.key, GmailPilotRow.payload)
                .where(GmailPilotRow.key.like(prefix + "%"))
                .order_by(GmailPilotRow.key)
            )
        ]

    @overload
    def record[T](self, key: str, schema: type[T], default: object) -> T: ...

    @overload
    def record[T](self, key: str, schema: type[T]) -> T | None: ...

    def record[T](self, key: str, schema: type[T], default: object = None) -> T | None:
        value = self.get(key)
        return (
            TypeAdapter(schema).validate_python(value if value is not None else default)
            if value is not None or default is not None
            else None
        )

    def records[T](self, prefix: str, schema: type[T]) -> list[tuple[str, T]]:
        adapter = TypeAdapter(schema)
        return [(key, adapter.validate_python(value)) for key, value in self.items(prefix)]
