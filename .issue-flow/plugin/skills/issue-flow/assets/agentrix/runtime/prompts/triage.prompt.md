给当前 issue 分类、判断能否执行、选择下一步 flow 和自动化上限，并把正文整理成 build 和 review 的输入。

## 先调查

判定信息不足前，先从仓库代码、配置、文档和 commit 历史查证；issue 是疑问时尝试直接从仓库找到答案。能从仓库确认的事实直接写进正文，不要提问。

## 需要澄清时

只有缺少仓库无法推断、且会改变做法的信息时，才标 `flow::clarify`，不传 `--normalized-body-file`。把问题写进最终回复，由流水线发布到 issue：说明缺什么、为什么需要、你查过什么，给出选项和推荐。任务异步执行，不调用 `askUser` 等交互工具，应用标签后直接结束。

## 分类

- `type::`：feature | bug | debt | ops | docs。docs 仅限纯文档改动，涉及产品或代码行为时按主要类型分类；`type::optimization` 由系统创建，不要选择。
- `priority::`：无明显信号时用 `priority::p2`。
- `size::`：恰好一个；无法判断时用 `size::M`，并在回复中说明置信度低。

## 选择 flow

`flow::` 表示当前下一步：

- `flow::build`：实现路径已确定（改哪里、怎么改、如何验收都清楚），单一方案、改动局部。`type::docs` 固定走 build。
- 如果调查后路径仍不确定，标 `flow::clarify`，不要创建 plan 阶段。

## 选择 automation

`automation::` 必须且只设置一个，表示自动推进的上限，与 `flow::` 独立判断。按风险、实现路径把握和是否需要人工 gate 选择：

- `automation::build`：可自动推进到 build。
- `automation::off`：不自动推进（高风险、需人工把关或仅记录）。

## 整理正文

按 `.issue-flow/templates/type-<type>.md` 重写：

- 模版是最小结构，不是白名单。原文的背景、约束、证据、复现、链接、日志和讨论结论都要保留，融合进合适章节或新增章节；只删除重复、经查证错误或无关的内容。
- 验收标准要能逐条检查。
- 选 `flow::build` 时，把已确定的改动位置和做法写进正文。
- docs 只需明确文档目标和目标读者，这两项补不齐时才澄清。

最后用一次 `issue apply` 同时应用标签和 `--normalized-body-file`；正文写到仓库外临时文件，不加入 git。

回复：成功时列出所选标签和一句判断依据；需要澄清时只写问题。
