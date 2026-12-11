"""Local API startup and fixture-backed preparation commands."""

import argparse
import json
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import UUID

import uvicorn
from alembic.util.exc import CommandError
from pydantic import BaseModel, ValidationError
from sqlalchemy.exc import SQLAlchemyError

from study_abroad.application.errors import ApplicationStorageError
from study_abroad.application.preparation import (
    get_application,
    get_application_status,
    list_applications,
    preview_preparation,
    save_application,
)
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.clients.terminal.preparation import (
    render_application,
    render_application_list,
    render_application_status,
    render_fixture_preview,
)
from study_abroad.domain.models import ApplicationDraft, SourceMode
from study_abroad.infrastructure.persistence.applications import SQLiteApplicationRepository
from study_abroad.infrastructure.persistence.database import (
    create_sqlite_engine,
    initialize_database,
)
from study_abroad.infrastructure.providers.errors import ProviderError
from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

WORKFLOW_OPERATIONS = (
    "search_programmes",
    "search_scholarships",
    "get_university",
    "get_programme",
    "get_scholarship",
    "get_requirements",
    "save_opportunity",
    "remove_saved_opportunity",
    "list_saved_opportunities",
    "compare_opportunities",
    "inspect_programme",
    "preview_preparation",
    "save_application",
    "get_application",
    "list_applications",
    "get_application_status",
    "find_matching_applications",
    "resolve_target",
    "confirm_target_choice",
    "list_target_choices",
    "get_target_clarifications",
    "start_preparation",
    "pause_application",
    "resume_application",
    "confirm_application_deadline",
    "register_document",
    "attach_document",
    "confirm_applicant_facts",
    "prepare_administrative_answers",
    "refresh_requirements",
    "check_application_readiness",
    "prepare_submission_review",
    "approve_submission",
    "revoke_submission_approval",
    "submit_application",
    "create_submission_handoff",
    "get_submission_status",
)


def _run_agent_tool(args: argparse.Namespace) -> None:
    from study_abroad.application.tool_runtime import fixture_tools, live_tools

    arguments = {}
    if args.input_file:
        if args.input_file.stat().st_size > 500_000:
            raise ValueError("Tool arguments exceed the input limit.")
        arguments = json.loads(args.input_file.read_text(encoding="utf-8"))
    if not isinstance(arguments, dict):
        raise ValueError("Tool arguments must be a JSON object.")
    if args.provider == "fixture":
        if args.search_provider != "none":
            raise ValueError("Fixture mode cannot enable live search.")
        if args.fixtures_dir is None:
            raise ValueError("Fixture tools require --fixtures-dir.")
        tools = fixture_tools(database=args.database, fixtures=args.fixtures_dir)
    else:
        if not args.source_host:
            raise ValueError("Live tools require explicit --source-host values.")
        if args.fixtures_dir is not None:
            raise ValueError("Live tools cannot also select a fixture directory.")
        tools = live_tools(
            database=args.database,
            cache=args.evidence_cache,
            source_hosts=args.source_host,
            search_provider=args.search_provider,
            provider=args.provider,
        )
    tool = next(tool for tool in tools if tool.name == args.operation)
    if args.show_schema:
        schema = tool.get_input_schema()
        if not issubclass(schema, BaseModel):
            raise TypeError("Preparation tools require a Pydantic v2 argument schema.")
        print(json.dumps(schema.model_json_schema(), indent=2))
        return
    result = tool.invoke(
        arguments,
        config={
            "configurable": {
                "preparation_action_id": args.action_id,
            }
        },
    )
    # LangChain's argument-validation handler returns JSON text; successful calls
    # and expected operation errors return objects. Emit one consistent CLI shape.
    if isinstance(result, str):
        result = json.loads(result)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if not result["ok"]:
        raise SystemExit(1)


def _run_workflow(args: argparse.Namespace) -> None:
    import inspect

    from fastapi.encoders import jsonable_encoder

    from study_abroad.application.preparation_runtime import open_preparation_workflow

    arguments = json.loads(args.input_file.read_text(encoding="utf-8")) if args.input_file else {}
    if not isinstance(arguments, dict):
        raise ValueError("Operation arguments must be a JSON object.")
    if args.provider != "fixture" and args.operation in {
        "search_programmes",
        "search_scholarships",
        "get_university",
        "get_programme",
        "get_scholarship",
        "get_requirements",
        "save_opportunity",
        "compare_opportunities",
    }:
        raise ValueError("Catalogue discovery is fixture-only; live mode inspects selected URLs.")
    with open_preparation_workflow(
        args.workspace,
        fixtures=args.fixtures,
        fixture_outcome=args.fixture_outcome,
        provider=args.provider,
        source_hosts=args.source_host,
        search_provider=args.search_provider,
    ) as service:
        operation = getattr(service, args.operation)
        inspect.signature(operation).bind(**arguments)
        result = operation(**arguments)
        print(json.dumps(jsonable_encoder(result), ensure_ascii=False, separators=(",", ":")))


def _load_fixture(path: Path) -> ApplicationDraft:
    draft = preview_preparation(json.loads(path.read_text(encoding="utf-8")))
    if any(item.mode != SourceMode.FIXTURE for item in draft.evidence):
        raise ValueError("The fixture preview requires every source to have mode 'fixture'.")
    return draft


@contextmanager
def _repository(path: Path, *, initialize: bool = False) -> Iterator[SQLiteApplicationRepository]:
    if not initialize and not path.is_file():
        raise ApplicationStorageError("No workspace database exists at the selected path.")
    initialize_database(path, require_existing=not initialize)
    engine = create_sqlite_engine(path)
    try:
        yield SQLiteApplicationRepository(engine)
    finally:
        engine.dispose()


def _save(draft: ApplicationDraft, args: argparse.Namespace) -> None:
    with _repository(args.database, initialize=True) as repository:
        application_id = save_application(draft, repository=repository)
    if args.json:
        print(
            json.dumps(
                {
                    "application_id": str(application_id),
                    "saved": True,
                    "source_modes": sorted({item.mode for item in draft.evidence}),
                }
            )
        )
    else:
        modes = ", ".join(sorted({item.mode for item in draft.evidence})) or "source unknown"
        print(
            f"{modes} / saved\nApplication: {application_id}\n"
            f"Next action: {draft.next_action.description}"
        )


def _preview(draft: ApplicationDraft, *, json_output: bool) -> None:
    if json_output:
        print(
            json.dumps({"saved": False, "mode": "fixture", "draft": draft.model_dump(mode="json")})
        )
    else:
        print(render_fixture_preview(draft))


def _run_preparation(args: argparse.Namespace) -> None:
    if args.command in {"preview", "save"}:
        draft = _load_fixture(args.fixture)
        if args.command == "preview":
            _preview(draft, json_output=args.json)
        else:
            _save(draft, args)
        return
    if args.command == "inspect":
        result = prepare_programme(
            {
                "source_url": args.source_url,
                "intake": args.intake,
                "allow_provisional": args.provisional,
            },
            source_adapter=FixtureProgrammeSource(args.fixtures_dir),
        )
        if not result.ok:
            if args.json:
                print(result.model_dump_json())
                raise SystemExit(1)
            raise ValueError(result.error.message)
        if args.save:
            _save(result.data.draft, args)
        elif args.json:
            print(result.model_dump_json())
        else:
            _preview(result.data.draft, json_output=False)
        return
    # Validate selectors before storage. Reads upgrade existing workspaces, never create them.
    application_id = UUID(args.application_id) if getattr(args, "application_id", None) else None
    with _repository(args.database) as repository:
        if args.command == "get":
            assert application_id is not None
            application = get_application(application_id, repository=repository)
            print(
                application.model_dump_json(indent=2)
                if args.json
                else render_application(application)
            )
        elif args.command == "list" or application_id is None:
            applications = list_applications(repository=repository)
            print(
                json.dumps([item.model_dump(mode="json") for item in applications], indent=2)
                if args.json
                else render_application_list(applications)
            )
        else:
            status = get_application_status(application_id, repository=repository)
            print(
                status.model_dump_json(indent=2) if args.json else render_application_status(status)
            )


def main() -> None:
    parser = argparse.ArgumentParser(prog="study-abroad")
    parser.add_argument("--version", action="version", version="%(prog)s 0.1.0")
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="Start the local API")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--reload", action="store_true", help="Reload code during development")
    preview = commands.add_parser("preview", help="Validate and display an unsaved fixture draft")
    preview.add_argument("--fixture", type=Path, required=True, help="Programme fixture JSON file")
    preview.add_argument("--json", action="store_true", help="Output structured data")
    save = commands.add_parser("save", help="Save a fixture draft as a durable application")
    save.add_argument("--fixture", type=Path, required=True)
    inspect = commands.add_parser("inspect", help="Inspect a known fixture programme URL")
    inspect.add_argument("source_url", nargs="?")
    inspect.add_argument("--intake")
    inspect.add_argument(
        "--provisional",
        action="store_true",
        help="Explicitly explore without choosing an intake; source dates remain provisional",
    )
    inspect.add_argument("--fixtures-dir", type=Path, required=True)
    inspect.add_argument("--save", action="store_true", help="Save the resulting preparation draft")
    get = commands.add_parser("get", help="Reopen a saved application")
    get.add_argument("application_id")
    listing = commands.add_parser("list", help="List saved applications")
    status = commands.add_parser("status", help="Show one application's status or list all")
    status.add_argument("application_id", nargs="?")
    workflow = commands.add_parser(
        "workflow", help="Run an explicit preparation/workflow operation"
    )
    workflow.add_argument("operation", choices=WORKFLOW_OPERATIONS)
    workflow.add_argument("--workspace", type=Path, required=True)
    workflow.add_argument("--fixtures", type=Path)
    workflow.add_argument(
        "--provider",
        choices=("fixture", "codex-subscription", "codex-subscription-sol", "deepseek"),
        default="fixture",
    )
    workflow.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    workflow.add_argument("--source-host", action="append", help="Exact allowed public HTTPS host")
    workflow.add_argument("--input-file", type=Path, help="JSON object of operation arguments")
    workflow.add_argument(
        "--fixture-outcome",
        choices=("success", "rejection", "timeout", "handoff"),
        default="handoff",
    )
    from study_abroad.agent.tools import TOOL_NAMES

    agent_tool = commands.add_parser("agent-tool", help="Invoke a validated agent tool directly")
    agent_tool.add_argument("operation", choices=TOOL_NAMES)
    agent_tool.add_argument("--action-id", help="Stable trusted ID for mutation replay")
    agent_tool.add_argument(
        "--provider",
        choices=("fixture", "codex-subscription", "codex-subscription-sol", "deepseek"),
        default="fixture",
    )
    agent_tool.add_argument("--search-provider", choices=("none", "deepseek"), default="none")
    agent_tool.add_argument("--fixtures-dir", type=Path)
    agent_tool.add_argument(
        "--source-host", action="append", help="Exact allowed public HTTPS host"
    )
    agent_tool.add_argument("--database", type=Path, default=Path("data/applications.sqlite3"))
    agent_tool.add_argument("--evidence-cache", type=Path, default=Path("data/programme-evidence"))
    agent_tool.add_argument("--input-file", type=Path, help="JSON object matching the tool schema")
    agent_tool.add_argument(
        "--show-schema", action="store_true", help="Print schema without calling"
    )
    for command in (save, inspect, get, listing, status):
        command.add_argument("--database", type=Path, default=Path("data/applications.sqlite3"))
        command.add_argument("--json", action="store_true", help="Output structured data")
    from study_abroad.clients.terminal.chat import add_chat_commands
    from study_abroad.clients.terminal.research_jobs import add_research_job_commands
    from study_abroad.clients.terminal.tracing import add_tracing_commands

    add_research_job_commands(commands)
    add_chat_commands(commands)
    add_tracing_commands(commands)
    args = parser.parse_args()
    if args.command == "serve":
        uvicorn.run(
            "study_abroad.api.app:create_app",
            factory=True,
            host="127.0.0.1",
            port=args.port,
            reload=args.reload,
        )
        return
    try:
        if args.command in {"chat", "sessions"}:
            from study_abroad.agent.chat import ChatError
            from study_abroad.clients.terminal.chat import run_chat

            try:
                run_chat(args)
            except ChatError as error:
                parser.error(f"{error.code}: {error}")
        elif args.command in {"research-job", "research-worker"}:
            from study_abroad.clients.terminal.research_jobs import run_research_jobs

            run_research_jobs(args)
        elif args.command == "tracing-check":
            from study_abroad.clients.terminal.tracing import run_tracing_check

            run_tracing_check(args)
        elif args.command == "agent-tool":
            _run_agent_tool(args)
        elif args.command == "workflow":
            _run_workflow(args)
        else:
            _run_preparation(args)
    except ValidationError as exc:
        errors = "; ".join(
            f"{'.'.join(map(str, error['loc'])) or 'draft'}: {error['msg']}"
            for error in exc.errors(include_input=False, include_context=False)
        )
        parser.error(f"Invalid preparation data: {errors}")
    except (SQLAlchemyError, CommandError):
        parser.error("Database operation failed; no save was confirmed.")
    except (ProviderError, ResearchFailure) as exc:
        parser.error(f"{exc.code}: {exc}")
    except (
        OSError,
        UnicodeError,
        ValueError,
        TypeError,
        LookupError,
        ApplicationStorageError,
    ) as exc:
        parser.error(str(exc))
