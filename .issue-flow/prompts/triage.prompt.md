阅读当前 Issue 的标题、正文、评论和当前对话，确定用户想了解什么或希望改变什么。先查阅仓库代码、配置、文档和提交历史，核实可以自行确认的事实。

- 用户只想了解现状时，整理结论和依据到仓库外的临时文件，用 `node .issue-flow/cli.cjs issue comments create --issue ISSUE_NUMBER --body-file BODY_FILE` 回复原 Issue。不要修改需求正文，也不要推进工作流。

- 缺少必须由用户提供、且会影响目标、范围、约束或验收的信息时，先用 `node .issue-flow/cli.cjs issue apply --issue ISSUE_NUMBER --flow flow::clarify` 标记等待澄清，再提出具体问题。说明已经查到什么、答案会影响什么。有明确选项时给出推荐。

用户意图已经足够明确时，重新读取 Issue，整理并写回确认的需求，再推进到 `flow::build`。

写回需求时，按 `.issue-flow/templates/type-<type>.md` 整理正文。写明目标、范围、约束、已确认的决定和可逐条检查的验收标准。保留原有背景、复现步骤、证据、日志、链接和讨论结论，必要时增补模板章节。文档需求写明文档目标和目标读者。

把正文存到仓库外的临时文件。用一次 `node .issue-flow/cli.cjs issue apply --issue ISSUE_NUMBER --flow flow::build --normalized-body-file BODY_FILE` 写回正文，按下列规则补充标签参数：

- 按工作内容选择 `type::feature`、`type::bug`、`type::debt`、`type::ops` 或 `type::docs`。纯文档改动使用 `type::docs`。
- 保留已确认的优先级和规模。没有优先级信号时用 `priority::p2`。保留或设置唯一的 `size::`，无法估算时用 `size::M`，并说明估算缺少哪些信息。
- 保留现有自动化设置。用户明确要求暂停时设置 `automation::off`。

所有 `issue-flow` 命令从仓库根目录执行。将 `ISSUE_NUMBER` 和 `BODY_FILE` 替换为实际值。
