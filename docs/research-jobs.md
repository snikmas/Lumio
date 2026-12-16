# Run programme research in a local worker

Use one local Linux workspace and Python 3.12. Install the locked dependencies with `uv sync --locked` before these commands. Run commands from the repository root. See the [public demo guide](../README.rst) for the browser setup and backup prerequisites.

## Enqueue an offline fixture job

1. Create a request file and a chat namespace:

	```sh
	mkdir -p data/job-demo-inputs
	uv run --locked python - <<'PY'
	import json
	from pathlib import Path
	from uuid import uuid4
	target = json.loads(Path('tests/fixtures/programmes/manchester.json').read_text())['target']
	Path('data/job-demo-inputs/request.json').write_text(json.dumps({
	    'source_url': target['candidate_url'], 'intake': target['intake']
	}))
	Path('data/job-demo-inputs/chat-id.txt').write_text(str(uuid4()))
	PY
	```

2. Enqueue research with a stable action ID:

	```sh
	uv run --locked study-abroad research-job enqueue \
	  --workspace data/job-demo --provider fixture \
	  --fixtures tests/fixtures/programmes \
	  --chat-id "$(cat data/job-demo-inputs/chat-id.txt)" \
	  --action-id initial-research --input-file data/job-demo-inputs/request.json
	```

	Copy `data.job_id` from the JSON reply. The state is `queued`. Enqueue performs no fetch, search, or model call. Repeating this exact command returns the original job. Reusing its action ID with different arguments returns `action_conflict`.

3. Run one job in a separate terminal or process:

	```sh
	uv run --locked study-abroad research-worker --workspace data/job-demo --once
	```

	A successful fixture job reports `completed` and a `result_ref`. No application has been saved.

4. Inspect the durable result in a fresh process:

	```sh
	uv run --locked study-abroad research-job list --workspace data/job-demo
	uv run --locked study-abroad research-job show JOB_ID --workspace data/job-demo
	```

	Replace `JOB_ID` with the copied ID. The `preview` contains the preserved draft and provenance. Fixture results describe synthetic sources. Live results remain incomplete initial checklists, with their evidence gaps intact.

5. Save the preview explicitly:

	```sh
	uv run --locked study-abroad research-job save JOB_ID \
	  --workspace data/job-demo --action-id accept-preview
	uv run --locked study-abroad get APPLICATION_ID \
	  --database data/job-demo/applications.sqlite3 --json
	```

	Copy `APPLICATION_ID` from the save reply. Repeating the save with the same action ID returns the same application. A historical or stale preview remains inspectable, but must pass current workflow checks before saving.

## Keep the worker running

Start continuous polling if the browser launcher is stopped:

```sh
uv run --locked study-abroad research-worker --workspace data/job-demo
```

Use `Ctrl+C` or `SIGTERM` to request shutdown. The current external call may finish; later boundaries stop. Restart with the same workspace. An abruptly terminated worker leaves uncertain work `interrupted`. Restart never repeats that work automatically. A preview committed before termination is reconciled as `completed`.

Only one worker can own a workspace. A second worker reports `worker_busy`. Linux keeps ownership while the process sleeps, so laptop sleep does not start a replacement worker or imply progress. The queue makes no progress while its worker is stopped or the laptop is asleep. Offline fixtures and local operations can run without internet. Live fetches require a connection.

The browser launcher already runs a supervised worker. Its terminal output
reports worker states and error codes. Use the browser or the explicit
`research-job show` command to inspect the request, preview or failure details
privately. Standalone worker commands print their full results.

## Back up and continue a fixture job after a move

The input files above live alongside the workspace. Leave them there and use
the archive commands after all clients and workers have stopped:

```sh
python3 scripts/lumio.py backup --workspace data/job-demo --archive data/job-demo-backup.zip --stopped
python3 scripts/lumio.py restore --archive data/job-demo-backup.zip --destination data/job-restored
```

To retain a queued job, stop after the enqueue step and make the backup before
running a worker. In a differently located checkout, restore to a fresh path.
Launch the browser app with `--fixtures-dir tests/fixtures/programmes`, or
continue directly with the terminal worker:

```sh
uv run --locked study-abroad research-worker --workspace data/job-restored \
  --fixtures tests/fixtures/programmes --once
```

If you use the terminal to answer, retry or save a retained fixture job, add
`--fixtures tests/fixtures/programmes` to that `research-job` command too.
Relocation from the shipped fixture path requires the same fixture files and
content fingerprint. If the files are missing or changed, restore the
matching set before retrying.

## Cancel or retry deliberately

Cancel a queued or running job:

```sh
uv run --locked study-abroad research-job cancel JOB_ID \
  --workspace data/job-demo --action-id cancel-research
```

Queued cancellation prevents dispatch. Running cancellation blocks later calls and result writes at safe boundaries. Already-dispatched work cannot be recalled. If a preview was already committed, that result wins over a later cancellation.

Inspect `allowed_actions` before retrying. For a retryable failure or interruption, enqueue a deliberate retry:

```sh
uv run --locked study-abroad research-job retry JOB_ID \
  --workspace data/job-demo --action-id retry-research-1
uv run --locked study-abroad research-worker --workspace data/job-demo --once
```

Retries preserve valid prior stages and allow at most two additional attempts. An uncertain provider call may have been charged; retry authorizes another attempt. Repeating a retry command with its existing action ID does not add another attempt. Stale evidence or changed policy requires an explicit new research task. Clarification uses the existing workflow answer control, rather than a technical retry.

## Use a live origin chat

Create a live chat through the existing terminal chat command with its exact provider, source hosts, optional search provider, and explicit cloud consent. Enqueue using that chat ID and the same policy. For example, an already authorized Sol subscription chat with an approved source host and no search can use:

```sh
uv run --locked study-abroad research-job enqueue \
  --workspace data --chat-id CHAT_ID --provider codex-subscription-sol \
  --source-host APPROVED_SOURCE_HOST --action-id research-selected-programme \
  --input-file REQUEST_JSON
```

Standalone workers default to offline fixture mode. A saved live job remains queued
with `worker_mode_held` until you deliberately select its saved route and hosts:

```sh
uv run --locked study-abroad research-worker --workspace data \
  --provider codex-subscription-sol --source-host APPROVED_SOURCE_HOST
```

Include the matching `--search-provider` when the saved job uses one. Custom
fixtures require `--fixtures PATH`; the default uses the shipped fixture set.

The worker uses the captured provider, model, search route, host restrictions, and existing call limits. It never substitutes another route. No live calls are needed to list, show, cancel, or retry job status. Enqueue and retry also make no live calls.

Switching the active workflow or creating a new chat leaves authorized jobs attached to their original workflows. Synchronous mutations of an owned workflow return `research_job_busy`. The original chat's explicit stop or consent revocation cancels its active jobs. Later consent restoration does not silently resume them. Changed application versions, paused applications, stale sources, and changed research policy block new dispatch.

The queue, workflow records, stages, and previews share `applications.sqlite3`. Use an offline workspace backup to keep that database and the graph checkpoints together during a move. The browser and terminal use the same durable queue and explicit local save controls. Use the institution's own process for final submission.
