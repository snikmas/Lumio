# 知渡 · Lumio

知渡帮你比较留学费用、筛选奖学金，并为每个专业单独准备申请。你可以直接问 AI 助手小渡，也可以在**探索**页自己查找。两种方式使用同一份院校和奖学金目录，界面支持简体中文和英文。

[English](../README.md) · [运行演示](#运行演示) · [技术实现](#技术实现) · [完整指南（英文）](guide.rst)

> 我想在中国读计算机科学本科，每年预算 3 万元。如果没拿到奖学金，够用吗？

![知渡并排展示西北工业大学和哈尔滨工业大学两个本科项目的首年费用，分别列出自费和获得学费减免后的金额。](funding-zh.png)

在这个例子中，费用较低的项目首年也要 **31,800 到 32,800 元**，还没算餐费和交通费。如果拿到学费全免的奖学金，已列出的费用会降到 **6,800 到 7,800 元**。奖学金需要竞争。知渡会单独列出可退押金，并标明还有哪些开支需要核实。

保存对比结果后，你可以查看来源和核对日期，再为每个专业分别建立申请记录，跟踪材料清单、文件版本、文书草稿和截止日期。

## 运行演示

在 Linux 上准备好 Python 3.12、uv、Node.js 22.13 或更高版本，以及 pnpm 11.15.1。在仓库根目录运行以下命令。

```sh
uv sync --locked
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend build
python3 scripts/lumio.py run --workspace ./judge-demo --provider fixture --fixtures-dir tests/fixtures/programmes
```

在浏览器中打开[本地演示](http://127.0.0.1:3000)。如果界面为英文，点击 **EN**，选择**中文**。安装完成后，演示使用本地样例数据和预设回复，无需联网或登录模型账号，也不会发送邮件或提交申请。如需离线翻译英文资料，可按[完整指南](guide.rst)安装翻译包。

1. 打开**小渡**，输入“我想在中国读英文授课的计算机科学本科，需要奖学金，每年预算为人民币30000元。”
2. 选择**查看匹配的项目**，在**自付上限**中输入 `30000`，点击**对比匹配方案**。
3. 展开**查看小计明细**，看看拿到奖学金后哪些费用会变。

这两个本科示例使用的是之前核对过的目录数据。正式申请前，请到学校官网确认最新费用、时间和申请资格。

## 技术实现

Next.js 前端通过 FastAPI 访问本地服务。[LangGraph 工作流](../src/study_abroad/agent/chat.py)负责处理小渡的对话和工具调用，Python 后台进程负责查询专业要求。SQLite 保存申请记录和工作流检查点。

| 问题 | 实现 | 测试 |
| --- | --- | --- |
| 如何把对话中的条件带到探索页？ | 只要探索页能完整复现查询，[小渡的目录工具](../src/study_abroad/agent/directory_tools.py)就会传递相同的筛选条件。 | [中英文浏览器流程](../frontend/tests/student-decision.cjs) |
| 费用如何计算？ | [TypeScript 计算逻辑](../frontend/lib/funding-example.ts)按货币的最小单位汇总学费、住宿费、保险费和申请费，另列押金。 | [按年和按月计费的住宿](../frontend/tests/funding-example.test.cjs) |
| 查询中断后怎么办？ | [申请准备流程](../src/study_abroad/application/preparation_graph.py)在恢复各阶段前先核对已经保存的结果。 | [写入结果后、保存检查点前重启](../tests/test_preparation_graph.py) |
| 浏览器没收到响应怎么办？ | [对话恢复逻辑](../frontend/lib/chat-creation.ts)先按原操作编号查回执，再决定是否重新创建对话或关联申请。 | [响应丢失](../frontend/tests/application-context.browser.cjs) |

在仓库根目录运行以下测试。

```sh
uv run --locked pytest -q tests/test_fixture_discovery.py tests/test_funding_comparisons.py tests/test_preparation_graph.py
node --test frontend/tests/funding-example.test.cjs
```

## 使用自己的申请资料

知渡在本机为一名申请者保存资料。在线查询需要已授权的模型服务，并且要指定允许访问的网站。批准云端对话前，请先核对会共享哪些内容。保存申请只会在本地建立记录，正式提交仍需通过学校的申请系统完成。

[安装、终端与备份（英文）](guide.rst) · [后台查询任务（英文）](research-jobs.md) · [持续集成检查](../.github/workflows/verify.yml)
