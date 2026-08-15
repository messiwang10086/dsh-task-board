# dsh-task-board

DeepSeek Harness 的「任务看板 + 任务类型」特性包，从 dsh monorepo 抽取出来的独立仓库。

> ⚠️ 这些是 **dsh 插件**，不是可独立运行的项目。它们依赖 dsh 本体的核心包（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-storage-domain`、`@deepseek-ai/dsh-typert-protocol`、客户端 primitives/slots/api-remotes 等）。要构建或运行，需要把它们放回一个完整的 dsh checkout 里。

## 包含的包

| 包 | 说明 |
|---|---|
| `packages/board/task-board` | 看板服务：卡片持久化、`run` 执行组合、`agent/status` 自动流转 |
| `packages/board/task-type` | 任务类型契约：`ctx.taskTypes` 注册表 + `TaskType` 接口，内置 `generic` |
| `packages/board/task-type-research` | 示例类型插件：`research` |
| `packages/board/task-type-implement` | 示例类型插件：`implement` |
| `packages/client/ui-task-board` | 看板 UI：列/卡片/拖拽/类型选择/「运行」按钮 |

## 特性

- **任务类型插件契约**：一个插件 = 一种可执行任务类型（`buildPrompt` + 可选 `agentOptions`/`meta`/`setup`）。
- **run 执行组合**：按卡片 `type` 创建 agent、注入提示词、链接会话，跑完靠 `agent/status` 自动流转到「待验收」并回填结果。
- **看板 UI**：五列染色看板、拖拽改列、列内新建 + 类型下拉、卡片运行按钮与类型标签。

## 怎么用

这些包按 dsh monorepo 的目录约定组织，使用时把它们覆盖回一个 dsh checkout 的 `packages/` 下：

```sh
# 假设你有一个 dsh checkout
cp -R packages/* /path/to/deepseek-harness/packages/
# 然后照常构建 + 启动
```

任务类型插件本身可独立发布：参见 `packages/board/task-type-*`（以及本仓库外的一个完整第三方模板
`dsh-task-type-examples`）。

## 来源

从 `deepseek-ai/deepseek-harness` 的 `feat/task-board` 分支抽取，对应提交 `233c724746`。
