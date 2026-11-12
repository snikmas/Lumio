"""Synthetic LangSmith connectivity check, independent of model credentials/data."""

from uuid import uuid4

from study_abroad.infrastructure.tracing import LangSmithTracing, trace_step


def add_tracing_commands(commands):
    check = commands.add_parser(
        "tracing-check", help="Send and read back a synthetic LangSmith trace; no model calls"
    )
    check.add_argument("--project", help="Defaults to LANGSMITH_PROJECT or study-abroad-dev")
    check.add_argument(
        "--region", choices=("us", "eu"), help="Defaults to LANGSMITH_ENDPOINT or US"
    )


def run_tracing_check(args):
    tracing = LangSmithTracing.configured(project=args.project, region=args.region)
    with tracing.turn(str(uuid4())):
        with trace_step("synthetic.connection_check", "tool"):
            pass
    print(f"Verified synthetic LangSmith trace: {tracing.verify()}")
