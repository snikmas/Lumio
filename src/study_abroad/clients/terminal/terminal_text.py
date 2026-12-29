"""Terminal route labels and command reference text."""

from study_abroad.application.ai_settings import DEEPSEEK_ROUTE
from study_abroad.infrastructure.providers.routes import SUBSCRIPTION_ROUTES

ROUTES = {**SUBSCRIPTION_ROUTES, DEEPSEEK_ROUTE: "deepseek", "fixture": "fixture"}
MODELS = {
    "codex-subscription-sol": "ChatGPT subscription · GPT-6.1 Sol · High",
    "codex-subscription": "ChatGPT subscription · GPT-6 Luna · High",
    "codex-subscription-astra": "ChatGPT subscription · GPT-6.3 Astra · High",
    "deepseek": "DeepSeek · Flash · High",
    "fixture": "Offline demo · Synthetic model",
}
SUMMARY = (
    "Thinking shows only provider-supplied summaries or reasoning, never hidden reasoning. "
    "Opt-in for this terminal; kept locally and never sent as future model input."
)
QUICK_HELP = """Chat and navigation
  /new, /resume      Start or resume a chat
  /menu             Open the Lumio menu
  /provider, /model Choose AI
  /thinking on|off  Show provider thinking
  /tools, /activity Inspect tool calls and activity
  /settings         Open settings
  /continue, /stop  Recover pending work
  /send-draft       Send your retained draft
  /help all         See every command and examples
  /quit             Exit; chat stays saved
"""

HELP = """Chat and navigation
  Type a message to send; selecting a menu never sends a message.
  /new [title]             Fresh chat; no inherited cloud approval
  /sessions, /resume [ID]  List chats; resume their recorded route and source policy
  /history                Transcript; use /tools for bounded tool args/results
  /tools                  Inspect tool calls and results for this chat
  /send-draft             Explicitly send a retained unsent message
  /quit                   Exit; checkpoints are retained (also EOF/Ctrl+C)
Routes and settings
  /provider, /model        Supported provider/model menus; live models use high reasoning
  /setup, /menu, /settings Menus; /settings reset explicitly replaces malformed prefs
  /workspace [PATH]       Show/change workspace; detach chat and approval
  /sources [HOST ...]     Show/change exact source allowlist for NEW chats
  /local-only             Revoke this chat's cloud-context consent
  /activity [on|off]       Inspect events; toggle intermediate live events only
  /thinking [on|off]      Opt-in provider summaries/reasoning; inspect local history
Preparation (shared local controls, not another agent)
  /select APPLICATION_ID  Select a saved application
  /status [ID]            Read saved status (no model call)
  /application-status, /clarify, /pause, /resume-application, /prepare, /refresh [ID]
  /choose RESOLUTION_ID CHOICE [APPLICATION_ID]   Resolve an ambiguous target
  /workflows, /workflow [ID], /activate-workflow ID_OR_LABEL
  /start-workflow JSON    Synchronous admission-only source inspection; does not save
    /start-workflow {"source_url":"https://example.edu/p","allow_provisional":true}
  /answer-workflow TEXT, /retry-workflow, /continue-workflow, /refresh-workflow
  /save-workflow          Explicitly save the reviewed active preview
  /revise-workflow JSON   Revise the active request
  /documents [ID], /document DOCUMENT_ID [ID]
  /attach-document DOCUMENT_ID VERSION [ID], /refresh-saved VERSION [ID]
  /continue, /stop        Continue checkpointed work, or explicitly stop it
Research limits
  No background worker is started here. Queue tools are unavailable in this client;
  use synchronous /start-workflow and its retained controls. Existing web jobs are
  unchanged; use the web's job controls and worker for those jobs.
  Inspection reviews admission criteria and partial fee/funding terms.
  Personal eligibility, award receipt and total costs remain unknown.
  Offline fixtures are synthetic and stored separately from live sessions.
  Provider sign-in stays with Codex/OMP; no .env or credential editing here.
"""
