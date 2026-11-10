# Study Abroad CN

A local study-abroad application agent for Chinese applicants.

The repository currently contains the development environment, package boundaries, and a local API health check. Application workflows, model integrations, storage adapters, WeChat, and the web dashboard are not implemented yet.

## Set up the development environment

Use Linux, Python 3.12, and [uv](https://docs.astral.sh/uv/getting-started/installation/).

1. Install the locked dependencies:

	```sh
	uv sync --locked
	```

2. If `.env` does not exist, create it from the blank template:

	```sh
	(umask 077; cp -n .env.example .env)
	```

3. Start the local API:

	```sh
	uv run --locked --env-file .env study-abroad serve --reload
	```

4. Check [local service health](http://127.0.0.1:8000/health). The response is `{"status":"ok","stage":"bootstrap"}`.

Stop the service with `Ctrl+C`. The server binds to `127.0.0.1`. The health endpoint checks process startup only.

The bootstrap loads `STUDY_ABROAD_ENVIRONMENT` and `STUDY_ABROAD_DATA_DIR` from `.env`. Provider, model, and budget entries reserve names for upcoming integrations. They do not enable calls or enforce a spending limit yet. Keys are blank, tracing is disabled in the template, and startup makes no model calls.

## Check changes

```sh
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked pytest
```

The bootstrap test supplies settings directly and skips `.env` loading.

## Package boundaries

```text
src/study_abroad/
  config.py             Local runtime settings
  domain/               Application records and policy
  application/          Shared application operations
  agent/                LangChain tools and LangGraph orchestration
  infrastructure/
    persistence/        SQLite adapters and migrations
    retrieval/          Rebuildable Chroma index
    providers/          Explicit model-provider adapters
  api/                  FastAPI transport
  clients/
    terminal/           Installed command-line entry point
    wechat/             Reserved client boundary
    web/                Reserved client boundary
tests/
  fixtures/             Synthetic source and model data
data/                   Ignored runtime workspace
```

Regenerate the source directory list with `find src tests -type d -not -path '*/__pycache__*'`.

Clients and agent tools call shared application operations. Domain rules stay independent of FastAPI and agent frameworks. SQLite owns application records. Graph checkpoints own conversational continuation, and Chroma holds a rebuildable reference index. These storage adapters are reserved boundaries at this stage.

Keep SQLite files, graph checkpoints, originals, retrieval indexes, and logs under the ignored `data/` workspace. The bootstrap does not create databases or ingest documents.

## Repository contents

Commit source, tests, this README, `.env.example`, `.python-version`, `pyproject.toml`, and `uv.lock`.

Internal planning lives in ignored `docs/`, `.scratch/`, `.project-workflow/`, and `*.local.*` files. Keep `.env`, applicant files, runtime data, and local credentials outside Git.
