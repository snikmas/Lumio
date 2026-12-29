Lumio setup and operations guide
================================

Use this guide to run the browser app or terminal, try the synthetic demo, and
back up a local workspace. For the project overview, see the
`README <../README.md>`_. All shell commands below start in the repository root
unless a step says otherwise.

.. contents:: On this page
	:local:
	:depth: 2

Install and open the demo
-------------------------

Use Linux with Python 3.12, uv, Node.js 22.13.0 or later, and pnpm 11.15.1.
Setup installs the locked dependencies, builds the browser app, and installs
an offline English-to-Chinese display pack. Downloads require internet access.
Run these commands from the repository root.

.. code-block:: sh

	python3 scripts/lumio.py setup
	python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes

Open the printed URL (http://127.0.0.1:3000 by default). The launcher runs
the browser app, API, and one background research worker on this computer.
The API uses port 8769 by default.

The launcher refuses occupied ports instead of choosing replacements. Check
the service that owns a port before starting another instance. To select ports
for a separate installation, use ``--api-port`` and ``--web-port``. Both accept
loopback ports from 1024 to 65535, and the two ports must differ.

Fixture mode uses local programme evidence and needs no model account.
The demo does not send mail or submit an application.
演示使用本地样例资料，无需模型账号，不会发送邮件或提交申请。

Check document-rendering support
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

For document previews and Chinese PDF export, use a Linux kernel with Landlock
enabled and a ``setpriv`` that supports Landlock. The renderers also use libseccomp,
Pillow for system ``/usr/bin/python3``, Poppler, fontconfig with Chinese fonts,
and LibreOffice Writer. The system renderer uses LibreOfficeKit from
``/usr/lib/libreoffice/program/libmergedlo.so`` because the standard desktop
launcher needs a socket even in headless mode. Debian-family package names include ``util-linux``,
``libseccomp2``, ``python3-pil``, ``poppler-utils``, ``fontconfig``,
``fonts-noto-cjk`` and ``libreoffice-writer``. Check your distribution's
``setpriv --help`` for ``--landlock-access``. Setup reports the result of a
synthetic PDF preview and Chinese writing export before building the app.

Recover an offline display-pack download
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

If setup builds the app but the offline display-pack download returns HTTP 403,
download the same pinned package with ``curl``. Run the install helper from the
repository root. The helper verifies the shipped checksum and tests the model
before installing it.

.. code-block:: sh

	lumio_pack_dir=$(mktemp -d)
	curl -fsSL https://argos-net.com/v1/translate-en_zh-1_9.argosmodel -o "$lumio_pack_dir/translate-en_zh-1_9.argosmodel"
	.venv/bin/python -c 'from study_abroad.clients.local_translation_setup import install; import sys; install(sys.argv[1])' "$lumio_pack_dir/translate-en_zh-1_9.argosmodel"

After the helper succeeds, use the usual ``run`` command. Do not bypass a failed
checksum or model check.

Try the offline demo
--------------------

Use the fixture workspace from setup for these steps. Catalogue entries retain
public source records. The Manchester BSc preparation uses synthetic evidence.

Explore and save catalogue records
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

1. Open **Explore / 探索**. Search for ``Manchester`` or ``曼彻斯特大学``, then select
   the University of Manchester.
2. Open **MSc Advanced Computer Science** (September 2027). Read its source
   and intake details, then use **Saved / 收藏**.
3. Find the separate **Alumni Loyalty Discount** in the university's funding
   records. Open the detail, review its conditions and save it. The retained
   record describes a 10% tuition fee discount, conditional on the alumni scheme rules.
4. Open **Saved / 收藏** from the workspace navigation and confirm both records appear.
   These catalogue records retain their sources and check dates. Check the
   official source again before using a fee or award in an application decision.

Save a synthetic application
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

1. Open **Applications / 申请** and choose **Prepare from an official link / 已有官方项目链接？手动准备**. Choose
   **Create a preparation conversation / 创建准备对话** if the panel asks you to create one.
2. Paste the following URL into **Official programme link / 官方项目链接**. In fixture mode this acts
   as the key for a shipped synthetic programme. The worker reads local evidence.

   .. code-block:: text

	https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/

3. Enter ``September 2027`` in **Intake / 入学时间** and click **Research programme requirements / 研究项目要求**.
   To try the clarification path, leave **Intake / 入学时间** empty and answer the
   resulting research question with ``September 2027``.
4. In **Programme research / 项目研究**, open the job and review the **BSc Computer Science and
   Mathematics** preview and its **Sample source / 样例来源**. Choose **Confirm and save application / 确认保存申请**.
5. Open **Applications / 申请**, or click **View saved applications / 查看已保存的申请**, and reopen the BSc
   preparation. The MSc and the award are still in **Saved / 收藏**.

Prepare with live university sources
------------------------------------

Keep personal preparation separate from the synthetic demo. Stop the demo
launcher before starting the following command on the same ports. This example
uses the Southampton course site and the existing Codex subscription provider. It requires an authorized local Codex sign-in and internet access.
Open the printed local URL.

.. code-block:: sh

	python3 scripts/lumio.py run --workspace ./my-applications --provider codex-subscription-sol --source-host www.southampton.ac.uk

To use GPT-6.3 Astra with high reasoning, replace the provider above with
``codex-subscription-astra``. In Wren, open **Model settings / 模型设置** to
check the default for new chats. If you see only **Local demo / 本地样例**,
the server is still running in offline mode. An existing chat keeps its
original model. Start a new chat and review the consent prompt before sending.

1. In **Explore / 探索**, open the university and programme. Check the degree, intake,
   fees and funding conditions. The catalogue shows when its sources were
   checked. **Saved / 收藏** bookmarks the entry.
2. Open the preparation panel, create or select your chat, and review the
   cloud-context consent for that chat. Start research only after checking the
   programme URL and desired intake. Keep Lumio running while the job works.
3. Open the result in **Programme research / 项目研究**. Check the official sources and any
   unresolved requirements. **Confirm and save application / 确认保存申请** creates a local preparation.
   You can reopen it from **Applications / 申请**, link a document and record a next action.
   Complete submission through the university's own portal. Saving a preparation
   in Lumio does not submit it or confirm institutional receipt.
4. If an official page blocks the research worker, open the blocked job in
   **Programme research / 项目研究** and expand **自动研究受阻或范围不全？补充官方来源核对**. A saved
   provisional result can also accept a review. Open the official source
   yourself and select how you checked it. For each finding, enter its URL,
   a short supporting excerpt, its scope and the date you checked it. Record
   any unresolved questions. Use an intake finding when the source identifies
   an intake or a window.
5. Choose **Preview source review / 预览这次来源核对**. Check the programme, destination and evidence,
   then confirm the save. Reopen **Applications / 申请** to see the source record, method
   and remaining questions. This saves a local preparation record. The
   original research attempt keeps its outcome.

For another university, use its exact official host with ``--source-host``.
Repeat the flag for an official department or handbook host you need.
A source host grants permission to attempt a fetch. It cannot guarantee access
or confirm that a page applies to a particular applicant. Reopen a live
workspace with the same launcher command and source hosts.

Stop, restart and recover
-------------------------

Press Ctrl+C in the launcher terminal and wait for it to exit. Shutdown can
wait for an in-flight provider request and its cleanup. Run the same
command to reopen the same workspace at the same ports. The shortlist and
saved application are available after reopening.

.. code-block:: sh

	python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes

Back up and restore a stopped workspace
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

After checking the saved records, press Ctrl+C again. Make an offline backup
once the app and all manual workers have stopped. Use an archive path outside
the workspace and a fresh destination path on a local Linux filesystem that
supports exclusive directory rename.

.. code-block:: sh

	python3 scripts/lumio.py backup --workspace ./judge-demo --archive ./judge-demo-backup.zip --stopped
	python3 scripts/lumio.py restore --archive ./judge-demo-backup.zip --destination ./judge-restored
	python3 scripts/lumio.py run --workspace ./judge-restored --provider fixture --fixtures-dir tests/fixtures/programmes

Backup and restore use this checkout's installed ``.venv`` to validate schemas
and reopen saved application records before reporting success. Run setup first
if that environment is absent. Unsupported records or unreferenced originals
stop recovery with the original files preserved for repair. Bounded terminal
activity history is included with chat state.

Reopen **Saved / 收藏** and **Applications / 申请** in the restored workspace.
Backups can contain application data, chat, and original documents. The ZIP is
unencrypted. Store it in a private location, preferably on encrypted storage.

See the `local research worker guide <research-jobs.md>`_ for offline
queue controls and retaining a queued job across a move.

Use the terminal without starting a web server
----------------------------------------------

After Python dependencies are installed in this checkout's ``.venv``:

.. code-block:: sh

	.venv/bin/python scripts/lumio.py --term

For a convenient user-bin command, explicitly install a launcher (existing files
are never overwritten), then ensure the chosen bin directory is on ``PATH``:

.. code-block:: sh

	.venv/bin/python scripts/lumio.py install-terminal --bin-dir ~/.local/bin
	lumio --term

The launcher uses this checkout's existing interpreter and works from any current
directory. Installed Python packages also expose ``lumio`` as a console entry.
Use ``scripts/lumio.py`` for setup, launch, backup, and restore.
The ``study-abroad`` entry point exposes lower-level terminal commands.

Choose a provider and approve a chat
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Every terminal launch opens a compact Lumio menu: start/resume chat, provider & model,
display, help and advanced settings. Use Up/Down and Enter; Esc/Back returns to
the parent. Current provider/model choices are marked and preselected. A plain
numbered fallback supports redirected input and dumb terminals: Enter accepts
the highlighted default, ``0`` cancels. ``NO_COLOR`` disables menu color.
The ChatGPT subscription options are GPT-6.3 Astra, GPT-6.1 Sol and GPT-6 Luna.
DeepSeek offers Flash.
Live models use high reasoning. Access is checked only when sending, using the
existing Codex/OMP sign-ins; choosing a model does not mean it is connected.
The terminal uses those existing sign-ins rather than asking you to enter
credentials in its menu.

Starting a cloud chat asks **Allow for this chat** before opening the composer.
Back/Not now is the safe default. Consent covers messages and application-tool
results, not private document contents, submission or payment. Fresh chats never
inherit approval; resume restores the recorded route/policy and requires approval
again if revoked. Pending work is never automatically replayed. Changing a live
chat's route requires scoped approval; cancel keeps the old route.
If an unapproved chat reaches send directly, the same approval menu retains the
draft without sending it—even after Allow. Use ``/send-draft`` or explicitly type
the message to send. Drafts stay in this terminal's memory, scoped to each chat.
Input already accepted into a checkpoint is recovered with ``/continue`` or
``/stop``; it is not offered again as an unsent draft. If checkpoint status cannot
be read, sending waits until it can be checked.

Navigate chats and settings
~~~~~~~~~~~~~~~~~~~~~~~~~~~

``/menu`` and ``/setup`` reopen the home menu; ``/settings`` opens readable settings.
``/help`` is a short guide; ``/help all`` retains the full command reference.
``/provider`` and ``/model`` open the same supported choices.
Advanced settings contain workspace/source hosts, route details and research limits.
Saved-chat choices include a short reference; resume shows the title and recent
conversation so repeated titles can be distinguished. Menu errors and empty
results remain visible until acknowledged. Existing saved preferences and workspace
are kept on menu open/back/exit.
``/sources`` edits the exact research-host allowlist for new chats (initially
``www.manchester.ac.uk``). ``/workspace`` shows or changes storage, detaching the
active chat and approval.
Live and synthetic fixture workspaces are separate by default under
``$XDG_DATA_HOME/lumio`` (fallback ``~/.local/share/lumio``). A fixture selection
asks for a synthetic programme JSON directory; the repository demo fixtures are
in ``tests/fixtures/programmes``.

Only app-owned, non-secret terminal preferences are stored atomically in
``$XDG_CONFIG_HOME/lumio/terminal.json`` (fallback ``~/.config/lumio``), with
owner-only permissions. Set ``XDG_CONFIG_HOME`` and ``XDG_DATA_HOME`` to separate
absolute directories for an isolated run. Malformed preferences are retained;
``/workspace`` can reconnect temporarily and ``/settings reset`` explicitly saves
the displayed replacement preferences.

Inspect activity and reported usage
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Each send has a chronological timeline: ``<human-message>``, real model/tool
events, a Markdown-readable ``<ai-message>``, and ``<turn-status>`` with elapsed
seconds and reported token counters. Times restart for each request. ``/continue``
shows a separate recovery request, without inventing another human message.
Rejected sends, failures, interruptions and pending checkpoints are distinguished.
Synchronous preparation commands report request completion, not workflow success.

Input includes cached input; cached tokens are a subset, never added twice.
Missing counters say ``not reported``; explicit zero remains zero. Partial coverage
shows how many model calls supplied that counter, including calls inside tools.
Codex counters come only from recognized native completion usage events.
DeepSeek reports normalized input/output/cache counters; a separate reasoning
counter is not established for that route and is not inferred. No costs are shown.

``/history`` shows messages and retained timeline groups; old messages keep their
untimed format. ``/tools`` inspects bounded, credential-redacted tool arguments and
results, which are not dumped into the timeline. ``/activity`` inspects retained
events (latest 200 per chat); ``/activity off`` hides intermediate live events,
not messages or the request summary. Menus and inspection never rerun work.

Inspect provider-supplied summaries
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Display settings also offer thinking:
``/thinking on`` opts in for this terminal's future calls: Codex's recognized
provider reasoning summaries, or DeepSeek's provider-returned reasoning (not
necessarily a summary). ``/thinking`` inspects only that local history;
``/thinking off`` stops capture. Nothing captured enters future model input.
Absent provider text is reported explicitly; no private reasoning is requested
or reconstructed. DeepSeek streams complete lines, then an authoritative final
block; incomplete lines wait to avoid exposing credentials split across deltas.
Capture is bounded to 16 blocks, 8,000 characters per block, 32 snapshots and
32,000 displayed characters per call (half reserved for final blocks).
Oversize/unknown native events and all
diagnostics are ignored. Terminal controls are escaped and common credentials
redacted before local storage/display. The interactive ``lumio --term`` client
does not enable LangSmith export or remote telemetry. Synthetic event tests verify plumbing, not live provider support.

Run synchronous source inspection
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

The terminal starts no worker or server. Its background research queue tool is
disabled rather than enqueueing work with no worker. Use shared synchronous
``/start-workflow`` and the answer/preview/save controls listed in ``/help all`` for
initial admission-requirement inspection. Fees, funding and eligibility are not
assessed by that inspection. Existing web jobs remain unchanged; manage them
through the web and its separately launched worker.

Bilingual public catalogue names
--------------------------------

Programme and scholarship records retain their exact original ``name`` or
``title`` and identity. Optional ``name_en``/``name_zh`` (or
``title_en``/``title_zh`` for scholarship listings) are persisted display
translations, not official-name claims. Explore, directories, saved cards and
comparisons use the selected language and search all three variants. Original
names remain accessible in details. Missing translations fall back to the
original; they do not count as translated coverage. Existing reviewed academic
Chinese labels are retained in the source-bound public-name registry.

To update public display names offline, export the names and import reviewed
translations. These commands need no provider credentials or runtime translation
service:

.. code-block:: sh

	PYTHONPATH=src .venv/bin/python -m study_abroad.infrastructure.sources.catalogue_names export --output /tmp/lumio-names --batch-size 100
	PYTHONPATH=src .venv/bin/python -m study_abroad.infrastructure.sources.catalogue_names import --manifest /tmp/lumio-names/manifest.json --translations '/tmp/lumio-translations/output-*.json'
	PYTHONPATH=src .venv/bin/python -m study_abroad.infrastructure.sources.catalogue_names coverage

Each exported input array contains distinct ``id``, ``kind`` and ``original``
names. Return JSON arrays containing exactly ``id``, ``original``, ``en`` and
``zh``; ``zh`` must use Simplified Chinese. The ID is SHA-256 of the UTF-8 bytes
of ``kind``, a NUL byte, and ``original``; kinds are ``programme`` and ``scholarship``.
Keep exact originals, numeric tokens/years, currency symbols/codes and degree
codes (reviewed Chinese degree expansions are accepted). Family-named awards
such as ``MA FAMILY SCHOLARSHIP`` do not make the surname a qualification;
explicit degree annotations remain protected. The validator also protects
parenthesized acronyms; uppercase words are not automatically acronyms.
English labels for alphabetic originals must contain Latin letters, not just
punctuation. Number-/symbol-only originals can retain those English labels.
Review other acronyms and translated terms semantically. Use batches
of at most 500 rows. Pass multiple paths/glob patterns after ``--translations``
when outputs are split across workers. The manifest binds names to exact source
records, including both programme URLs and their resolved directory source URLs;
source-URL changes require a fresh export. Never edit the manifest or match
translated labels to records.

Import validates the entire export against current sources, rejects missing,
extra or duplicate translations and changed names/tokens, then atomically
replaces ``src/study_abroad/infrastructure/sources/data/catalogue_names.json``.
Review semantic quality and Simplified Chinese separately; structural checks
cannot prove linguistic accuracy. Restart Lumio after import to reload curated
records. Legacy saved snapshots can acquire names from their exact source
binding without replacing saved facts. Persisted ``name_translation_reference``
binds snapshot labels to their original, source URL and identity; edited
originals or sources cannot inherit them. Display-only updates do not mark
bookmarks or funding preparation changed, or invalidate source review tokens.
Keep manifests and changing worker outputs in ``/tmp`` or the ignored
``.scratch`` directory.

Inspect assistant turns with LangSmith
--------------------------------------

Set ``LANGSMITH_API_KEY`` in the local launch environment, then add
``--langsmith-project study-abroad`` to your usual Lumio ``run`` command.
Send a message in Lumio and open the latest ``chat.turn`` run in that
LangSmith project. The trace shows the graph steps, model and tool calls,
timings and outcomes. Lumio omits message text, tool arguments, and tool results
from these traces. A live model provider still receives the context you approve.

Debug the fixture graph in Studio
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Studio uses a separate synthetic workspace. To step through that graph, run
this from the repository root:

.. code-block:: sh

	uv run --with 'langgraph-cli[inmem]' langgraph dev --host 127.0.0.1 --no-browser

Open the `local Studio session <https://smith.langchain.com/studio/?baseUrl=http%3A%2F%2F127.0.0.1%3A2024>`_,
select the ``lumio`` graph, and send ``list`` to watch the model call
``list_applications``. Studio stores its fixture records and threads under
``.langgraph_api/``. Studio does not attach to an existing browser chat. The browser
launcher's explicit tracing option controls browser-turn export.

Development checks
------------------

Install the locked development dependencies, then check the Python source and
scripts with strict typing and linting::

	uv sync --locked
	uv run mypy
	uv run ruff check src scripts tests
	uv run pytest

The offline translation adapter uses the checked CTranslate2 API subset declared
in ``typings/ctranslate2`` because the upstream extension does not ship a typing
marker. Update that contract when changing its translator calls.

Verify interruption recovery
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

With frontend dependencies installed, run this browser check against the
React workspace. It uses synthetic API responses and leaves your own workspace
untouched.

.. code-block:: sh

	cd frontend
	pnpm exec playwright install chromium
	JINGDONG_QA_ISOLATED_COMPONENTS=1 JINGDONG_QA_URL=http://127.0.0.1:3000 \
	  node --test --test-name-pattern='lost .* acknowledgement' tests/application-context.browser.cjs

The test simulates a lost acknowledgement and checks the original receipt before
creating further records. It verifies that chat creation and application binding
are not repeated. 以下测试模拟响应丢失，核对原操作回执，验证对话和申请关联均未重复创建。

.. code-block:: text

	Browser / 浏览器  -->  Local API / 本机服务  -->  SQLite record + receipt / 记录和回执
	      |                          |
	      +---- same action ID ------+---- lookup after interruption / 中断后核对原操作

A timeout leaves the outcome uncertain. Reusing an action ID lets the app look
up the result without duplicating work. A one-use file is released from the
composer. Its bytes are never replayed to recover a receipt.
超时后，系统使用原操作编号核对结果。仅使用一次的文件不会为了查询回执而再次上传。

Check evidence and claim boundaries offline
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Run these checks from the repository root:

.. code-block:: sh

	.venv/bin/python -m pytest -q tests/test_eligibility_evaluation.py tests/test_reviewer_claim_boundaries.py

They check source references, abstention when evidence is missing, and rejection
of unsupported claims. They do not measure live model quality.
离线测试检查来源引用、证据不足时保留未知状态以及对无依据结论的拦截。
线上模型的表现需要单独评估。
