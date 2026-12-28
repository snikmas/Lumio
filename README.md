# Lumio · 知渡

Lumio helps students compare the cost of studying abroad and prepare applications in English or Simplified Chinese. Ask Wren, the AI assistant, or browse the same university and scholarship listings in **Explore**.

[简体中文](docs/README.zh-CN.md) · [Run the demo](#run-the-demo) · [How it works](#how-it-works) · [Full guide](docs/guide.rst)

> Can I study computer science in China on CNY 30,000 a year if I don’t win a scholarship?

![Lumio compares first-year fees at Northwestern Polytechnical University and Harbin Institute of Technology, with and without a tuition waiver.](docs/funding-en.png)

In this example, even the cheaper option costs **CNY 31,800–32,800** before food and travel. A competitive tuition waiver brings the listed fees down to **CNY 6,800–7,800**. Lumio shows the refundable deposit separately and flags costs the student still needs to check.

Save the comparison, check the dated sources, then start a separate application for each programme. Each application keeps its own checklist, document versions, writing drafts, and deadlines.

## Run the demo

Use Linux, Python 3.12, uv, Node.js 22.13 or later, and pnpm 11.15.1. From the repository root, install the dependencies and build the web app.

```sh
uv sync --locked
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes
```

Open the [local app](http://127.0.0.1:3000). The demo runs offline with scripted replies and sample data. It needs no model account and sends no email or applications. The [full setup](docs/guide.rst) adds offline translation of English source text.

1. Ask **Wren** “I need a scholarship for a bachelor’s in computer science taught in English in China. My budget is CNY 30,000 a year.”
2. Choose **View matching programmes**. Enter `30000` in **Maximum out of pocket** and select **Compare matching routes**.
3. Open **How these subtotals work** to see which fees change if you win the award.

These two undergraduate examples use a dated catalogue. Check the university’s current fees, deadlines, and eligibility rules before applying.

## How it works

The Next.js frontend talks to a local FastAPI service. A [LangGraph workflow](src/study_abroad/agent/chat.py) routes Wren’s messages and tool calls. A Python worker runs programme research. SQLite stores application records and workflow checkpoints.

| Engineering question | Implementation | Test |
| --- | --- | --- |
| How does a chat become a search? | [Wren’s directory tools](src/study_abroad/agent/directory_tools.py) pass the same filters to Explore when it can reproduce the search. | [Bilingual browser journey](frontend/tests/student-decision.cjs) |
| How are fees calculated? | [The TypeScript calculator](frontend/lib/funding-example.ts) adds tuition, housing, insurance, and application fees using integer amounts. It keeps the deposit separate. | [Annual and monthly housing](frontend/tests/funding-example.test.cjs) |
| What if research stops halfway? | The [preparation graph](src/study_abroad/application/preparation_graph.py) checks saved work before it resumes a stage. | [Restart between a commit and a checkpoint](tests/test_preparation_graph.py) |
| What if the browser loses a response? | [Chat recovery](frontend/lib/chat-creation.ts) looks up the original action ID before retrying chat creation or linking an application. | [Lost responses](frontend/tests/application-context.browser.cjs) |

Run the focused checks from the repository root.

```sh
uv run --locked pytest -q tests/test_fixture_discovery.py tests/test_funding_comparisons.py tests/test_preparation_graph.py
node --test frontend/tests/funding-example.test.cjs
```

## Using Lumio with your own data

Lumio runs locally for one applicant. Live research requires an authorized provider and a list of allowed source hosts. Review what a cloud chat can share before you approve it. Saving an application creates a local record. Submit through the university’s portal.

[Setup, terminal, and backups](docs/guide.rst) · [Research worker](docs/research-jobs.md) · [CI checks](.github/workflows/verify.yml)
