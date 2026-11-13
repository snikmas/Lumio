"""Explicit preparation controls inside terminal chat; no model decision required."""

from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatError
from study_abroad.application.preparation_runtime import open_preparation_workflow

CONTROLS = {
    "/application-status": "get_application_status",
    "/clarify": "get_target_clarifications",
    "/pause": "pause_application",
    "/resume-application": "resume_application",
    "/prepare": "start_preparation",
    "/refresh": "refresh_requirements",
}


def run_preparation_control(command, argument, *, args, runtime, session_id):
    if command in {"/documents", "/document", "/attach-document", "/refresh-saved", "/refresh"}:
        parts = argument.split()
        view = runtime.view(session_id)
        selected = view["selected_application_id"]
        try:
            if command == "/documents":
                if len(parts) > 1:
                    raise ValueError
                operation = "list_application_documents"
                values = {"application_id": parts[0] if parts else selected}
            elif command == "/document":
                if len(parts) not in {1, 2}:
                    raise ValueError
                operation = "get_document_metadata"
                values = {
                    "application_id": parts[1] if len(parts) == 2 else selected,
                    "document_id": parts[0],
                }
            elif command == "/refresh":
                if len(parts) > 1:
                    raise ValueError
                application_id = parts[0] if parts else selected
                from uuid import UUID

                app = runtime.applications.get(UUID(application_id))
                operation = "refresh_saved_requirements"
                values = {
                    "application_id": application_id,
                    "expected_application_version": app.version,
                }
            else:
                count = 2 if command == "/attach-document" else 1
                if len(parts) not in {count, count + 1}:
                    raise ValueError
                values = {
                    "application_id": parts[count] if len(parts) > count else selected,
                    "expected_application_version": int(parts[count - 1]),
                }
                operation = "refresh_saved_requirements"
                if command == "/attach-document":
                    values["document_id"] = parts[0]
                    operation = "attach_application_document"
        except (ValueError, TypeError):
            raise ChatError(
                "invalid_arguments", "Supply exact IDs and an integer version."
            ) from None
        result = runtime.saved_preparation_control(session_id, operation, values)
        print(TypeAdapter(object).dump_json(result).decode())
        return True
    if command not in CONTROLS and command != "/choose":
        return False
    view = runtime.view(session_id)
    if command == "/choose":
        parts = argument.split()
        if len(parts) not in {2, 3}:
            raise ChatError(
                "invalid_target_choice", "/choose RESOLUTION_ID CHOICE [APPLICATION_ID]"
            )
        if view["pending"]:
            raise ChatError(
                "pending_turn", "Continue or stop pending work before choosing a target."
            )
        with open_preparation_workflow(
            args.workspace,
            provider=args.provider,
            fixtures=args.fixtures_dir,
            source_hosts=args.source_host,
            search_provider=getattr(args, "search_provider", "none"),
        ) as service:
            result = service.confirm_target_choice(
                parts[0], parts[1], application_id=parts[2] if len(parts) == 3 else None
            )
        runtime.select(session_id, str(result.application_id))
        print(TypeAdapter(object).dump_json(result).decode())
        return True
    application_id = argument.strip() or view["selected_application_id"]
    if not application_id:
        raise ChatError("application_required", "Select an application or supply its ID.")
    if view["pending"] and command not in {"/application-status", "/clarify", "/pause"}:
        raise ChatError("pending_turn", "Continue or stop pending work before preparing.")
    with open_preparation_workflow(
        args.workspace,
        provider=args.provider,
        fixtures=args.fixtures_dir,
        source_hosts=args.source_host,
        search_provider=getattr(args, "search_provider", "none"),
    ) as service:
        result = getattr(service, CONTROLS[command])(application_id)
    if command == "/pause" and view["pending"]:
        runtime.stop(session_id)
    print(TypeAdapter(object).dump_json(result).decode())
    return True
