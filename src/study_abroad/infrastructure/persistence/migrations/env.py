"""Migration configuration. No runtime settings or secret files are loaded."""

from pathlib import Path
from typing import Literal

from alembic import context
from alembic.autogenerate.api import AutogenContext
from sqlalchemy.engine import make_url

from study_abroad.infrastructure.persistence.database import create_sqlite_engine
from study_abroad.infrastructure.persistence.models import Base, UTCDateTime

config = context.config
target_metadata = Base.metadata


def render_item(kind: str, value: object, autogen_context: AutogenContext) -> str | Literal[False]:
    # Freeze the SQL representation into migrations instead of importing a
    # runtime type whose implementation may change after a revision is shipped.
    if kind == "type" and isinstance(value, UTCDateTime):
        return "sa.DateTime()"
    return False


def run_migrations() -> None:
    url = config.get_main_option("sqlalchemy.url")
    assert url is not None
    parsed = make_url(url)
    if parsed.get_backend_name() != "sqlite" or not parsed.database:
        raise ValueError("Migrations require an explicit SQLite database path")
    if context.is_offline_mode():
        context.configure(
            url=url,
            target_metadata=target_metadata,
            literal_binds=True,
            render_as_batch=True,
        )
        with context.begin_transaction():
            context.run_migrations()
    else:
        engine = create_sqlite_engine(Path(parsed.database))
        try:
            # Reserve the writer before reading the revision, so separate processes
            # cannot both plan the same additive migration from an old revision.
            with engine.connect().execution_options(sqlite_immediate=True) as connection:
                context.configure(
                    connection=connection,
                    target_metadata=target_metadata,
                    render_as_batch=True,
                    compare_type=True,
                    # The engine explicitly begins SQLite transactions, including
                    # DDL. Keep the revision read and the whole migration chain
                    # under one writer reservation, not one transaction per step.
                    transactional_ddl=True,
                    render_item=render_item,
                )
                with context.begin_transaction():
                    context.run_migrations()
        finally:
            engine.dispose()


run_migrations()
