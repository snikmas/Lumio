"""Backfill explicit submission attempt order from existing SQLite insertion order."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import context, op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_RECORDS = sa.table(
    "workflow_records",
    sa.column("rowid", sa.Integer),
    sa.column("kind", sa.String),
    sa.column("record_id", sa.Uuid),
    sa.column("application_id", sa.Uuid),
    sa.column("payload", sa.JSON),
)


def upgrade() -> None:
    # The JSON payload keeps the order with the submission. Legacy rows have no
    # attempt field, so assign it from SQLite's insertion order per application
    # rather than from wall-clock timestamps or random identifiers.
    if context.is_offline_mode():
        raise RuntimeError(
            "Migration 0005 requires online SQLite access to backfill attempt order."
        )
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(
            _RECORDS.c.application_id,
            _RECORDS.c.record_id,
            _RECORDS.c.payload,
        )
        .where(_RECORDS.c.kind == "submission")
        .order_by(_RECORDS.c.rowid)
    )
    counters: dict[object, int] = {}
    for row in rows:
        payload = dict(row.payload)
        existing = payload.get("attempt")
        if not isinstance(existing, int) or isinstance(existing, bool) or existing < 1:
            existing = counters.get(row.application_id, 0) + 1
        counters[row.application_id] = max(counters.get(row.application_id, 0), existing)
        if payload.get("attempt") == existing:
            continue
        payload["attempt"] = existing
        connection.execute(
            _RECORDS.update()
            .where(
                _RECORDS.c.kind == "submission",
                _RECORDS.c.record_id == row.record_id,
            )
            .values(payload=payload)
        )


def downgrade() -> None:
    if context.is_offline_mode():
        raise RuntimeError(
            "Migration 0005 requires online SQLite access to restore legacy payloads."
        )
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(_RECORDS.c.record_id, _RECORDS.c.payload).where(_RECORDS.c.kind == "submission")
    )
    for row in rows:
        payload = dict(row.payload)
        payload.pop("attempt", None)
        connection.execute(
            _RECORDS.update()
            .where(
                _RECORDS.c.kind == "submission",
                _RECORDS.c.record_id == row.record_id,
            )
            .values(payload=payload)
        )
