知渡 | Lumio
============

知渡 is a local study-abroad preparation workspace. Browse a sourced catalogue,
save programmes and funding options, and keep preparation checklists, documents
and writing revisions in one Linux workspace. This walkthrough uses synthetic
application data and needs no model account.

Install and open the demo
-------------------------

Use Linux with Python 3.12, uv, Node.js 22.13.0 or later, and pnpm 11.15.1.
The first setup may download the locked dependencies. Run these commands from
the repository root.

.. code-block:: sh

   python3 scripts/lumio.py setup
   python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes

Open the printed URL (http://127.0.0.1:3000 by default). The 知渡 Home screen
has a study-abroad journey map and a destination map. The API, browser app
and background research worker run together on this computer. You can choose
different loopback ports with ``--api-port`` and ``--web-port`` if either is
occupied.

For document previews and Chinese PDF export, use a Linux kernel with Landlock
enabled and a ``setpriv`` that supports Landlock. The renderers also use libseccomp,
Pillow for system ``/usr/bin/python3``, Poppler, fontconfig with Chinese fonts,
and LibreOffice Writer. Debian-family package names include ``util-linux``,
``libseccomp2``, ``python3-pil``, ``poppler-utils``, ``fontconfig``,
``fonts-noto-cjk`` and ``libreoffice-writer``. Check your distribution's
``setpriv --help`` for ``--landlock-access``. Setup reports the result of a
synthetic PDF preview and Chinese writing export before building the app.

Explore and save maintained Manchester records
----------------------------------------------

1. Open **探索**. Search for ``Manchester`` or ``曼彻斯特大学``, then select
   the University of Manchester.
2. Open **MSc Advanced Computer Science** (September 2027). Read its source
   and intake details, then use **收藏**.
3. Find the separate **Alumni Loyalty Discount** in the university's funding
   records. Open the detail, review its conditions and save it. The 10%
   tuition fee discount depends on meeting the alumni scheme conditions.
4. Open **收藏** from the workspace navigation and confirm both records appear.
   The maintained records show retained sources and their check dates.

Prepare a synthetic Manchester BSc application
-----------------------------------------------

1. Return to **探索** and open **已有官方项目链接？手动准备**. Choose
   **创建准备对话** if the panel asks you to create one.
2. Paste the following URL into **官方项目链接**. In fixture mode this acts
   as the key for a shipped synthetic programme. The worker reads local evidence.

   .. code-block:: text

      https://www.manchester.ac.uk/study/undergraduate/courses/2027/00558/bsc-computer-science-and-mathematics/

3. Enter ``September 2027`` in **入学时间** and click **研究项目要求**.
   To try the clarification path, leave **入学时间** empty and answer the
   resulting research question with ``September 2027``.
4. In **项目研究**, open the job and review the **BSc Computer Science and
   Mathematics** preview and its **样例来源**. Choose **确认保存申请**.
5. Open **我的申请**, or click **查看已保存的申请**, and reopen the BSc
   preparation. The MSc and the award are still in **收藏**.

Stop, restart and recover
-------------------------

Press Ctrl+C in the launcher terminal and wait for it to exit. Run the same
command to reopen the same workspace at the same ports. The shortlist and
saved application are available after reopening.

.. code-block:: sh

   python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes

After checking the saved records, press Ctrl+C again. Make an offline backup
once the app and all manual workers have stopped. Use an archive path outside
the workspace and a fresh destination path on a local Linux filesystem that
supports exclusive directory rename.

.. code-block:: sh

   python3 scripts/lumio.py backup --workspace ./judge-demo --archive ./judge-demo-backup.zip --stopped
   python3 scripts/lumio.py restore --archive ./judge-demo-backup.zip --destination ./judge-restored
   python3 scripts/lumio.py run --workspace ./judge-restored --provider fixture --fixtures-dir tests/fixtures/programmes

Reopen **收藏** and **我的申请** in the restored workspace. Backups can contain
application data and original documents. Keep them private.

See the `local research worker guide <docs/research-jobs.md>`_ for offline
queue controls and retaining a queued job across a move.
