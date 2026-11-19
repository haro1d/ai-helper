# Agent 的三种范式：从固定流程到自主决策

> 模块：Agent ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：workflow、Agent、ReAct、Plan-and-Execute、Reflection、终止条件、失败模式

## 一句话答案

Workflow 是「人把步骤写死、模型只填空」，Agent 是「模型自己决定下一步做什么」；两者的分界线是**控制流归谁**。工程上默认从 workflow 起步，只有当「下一步无法预先枚举」时才引入 Agent。

## 面试官为什么问这个

Agent 是当下最容易注水的概念：demo 里一个循环调工具很惊艳，上线后延迟、成本、不可复现全部失控。面试官问范式，本质是问两件事：你知不知道 Agent 的适用边界，以及你有没有处理过「模型走错路」的工程问题。答不出终止条件和失败模式，基本等于没上过线。

## 机制拆解

### 定义边界：控制流归属

```
Workflow：人定流程，模型填内容
   [抽取] -> [分类] -> [查询] -> [模板生成]
   分支、重试、并行都由代码决定；模型只做单点判断

Agent：模型定流程，代码提供工具与约束
   用户目标 -> 模型思考 -> 选工具 -> 观察 -> 再思考 -> ...
   下一步做什么由模型输出决定；代码只负责执行、限流、止损
```

| 维度 | Workflow | Agent |
| --- | --- | --- |
| 控制流 | 代码 | 模型 |
| 可预测性 | 高 | 低 |
| 延迟/成本 | 可预算 | 随步数波动 |
| 可测试性 | 单步可单测 | 需轨迹（trace）级测试 |
| 适合 | 步骤稳定、合规要求高 | 步骤不确定、需动态取数 |

> 面试视角：一句话概括「控制流归谁」，比罗列两者优缺点更抓人。

### 范式一：ReAct（Reason + Act）

最基础的 Agent 循环：模型输出「思考 + 动作」，系统执行动作并把结果作为观察喂回，直到模型给出最终答案。

```
Goal（目标 + 工具清单 + 约束）
   |
   v
Thought: 我还缺什么信息？
   |
   v
Action: tool_name + args ---> 系统执行（schema 校验、超时、权限）
   |                                    |
   v                                    v
Observation: 结构化结果 <---------------+
   |
   +--> 未完成且未超限 -> 回到 Thought
   |
   +--> 完成 / 达到最大步数 / 超时 -> Final Answer（附依据）
```

代码骨架（TypeScript，OpenAI 兼容 tool calling）：

```ts
import OpenAI from "openai";
import { z } from "zod";

const client = new OpenAI();

const tools = {
  searchDocs: {
    schema: z.object({ query: z.string(), topK: z.number().int().min(1).max(10).default(3) }),
    run: async (a: z.infer<typeof tools.searchDocs.schema>) => searchDocs(a.query, a.topK),
  },
};

export async function runAgent(goal: string, maxSteps = 8, timeoutMs = 60_000) {
  const started = Date.now();
  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: "system", content: "你是运维助手。先用工具取证，再下结论；信息不足时明确说明。" },
    { role: "user", content: goal },
  ];

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() - started > timeoutMs) return { status: "timeout", messages };

    const resp = await client.chat.completions.create({
      model: "gpt-4o-mini", temperature: 0, messages,
      tools: Object.entries(tools).map(([name, t]) => ({
        type: "function",
        function: { name, description: name, parameters: zodToJsonSchema(t.schema) },
      })),
    });

    const msg = resp.choices[0].message;
    messages.push(msg);
    if (!msg.tool_calls?.length) return { status: "ok", answer: msg.content, messages };

    for (const call of msg.tool_calls) {
      const t = tools[call.function.name as keyof typeof tools];
      const parsed = t?.schema.safeParse(JSON.parse(call.function.arguments));
      const output = parsed?.success ? await t.run(parsed.data) : { error: "参数不合法" };
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(output) });
    }
  }
  return { status: "max_steps", messages };
}
```

关键点：`maxSteps` 与 `timeoutMs` 是**止损线不是优化项**；工具参数用 schema 校验，拒绝幻觉参数；每次循环都要把完整轨迹落盘，否则线上无法归因。

> 面试视角：ReAct 的代价是「每一步都是一次 LLM 调用」，步数翻倍、成本与延迟线性上涨，且误差会累积。

### 范式二：Plan-and-Execute

先让模型一次性产出计划（步骤列表），再由执行器逐步执行，执行中可按需重规划。

| 对比 | ReAct | Plan-and-Execute |
| --- | --- | --- |
| LLM 调用次数 | 每步一次 | 规划一次 + 每步少量 |
| 全局视野 | 弱，容易绕圈 | 强，能并行/复用 |
| 适应变化 | 强 | 弱，需重规划机制 |
| 适合 | 探索型、信息逐步揭示 | 步骤可预先拆解、长任务 |

实践里常见折中：**外层计划 + 内层 ReAct**。计划给出里程碑，每个里程碑内部允许自主探索。

> 面试视角：长任务用计划、短任务用 ReAct，是成本与可控性之间的标准取舍。

### 范式三：反思 / 重试（Reflection）

让模型或另一个模型审视自己的输出，给出问题与修改建议，再重写。适用于「有明确验收标准」的任务：代码要能跑、SQL 要能执行、答案要与材料一致。

它的流程是「初稿 -> 评审(critic) -> 问题清单 -> 修订 -> 再评审 -> 通过/达上限」。收益来自「把一次性生成变成有反馈的迭代」，代价是 2~3 倍 token。注意：**没有外部信号（测试、执行结果、检索校验）的自我反思，容易变成自我肯定**，模型经常认为自己的错误答案是对的。

> 面试视角：反思必须挂靠外部可验证信号，这是它和「让模型再想一遍」的本质区别。

### 工具数量带来的选择困难

| 工具数 | 现象 | 对策 |
| --- | --- | --- |
| 1~5 | 选择稳定 | 直接全量给模型 |
| 6~15 | 偶发选错、参数错 | 工具命名/描述规范化，按场景分组 |
| 16~50 | 明显退化，误选增多 | 检索式工具选择（先选工具组再给详情）、按角色拆分 Agent |
| > 50 | 基本不可用 | 必须做工具路由层，不能全量塞进 prompt |

工具描述是「给模型的 API 文档」，要写清：什么时候用、什么时候不要用、参数含义、返回结构、失败语义。描述含糊是选错工具的第一大原因。

> 面试视角：说「工具多了先做路由和分组，而不是换更大模型」，是工程思维的体现。

### 终止条件与止损

必须显式设置，缺一不可：

1. **最大步数**：经验值 5~10 步；超过还没结论，多半是任务定义有问题。
2. **超时**：端到端 30~120 秒（视场景），单工具调用也要单独超时。
3. **token / 成本预算**：按会话累计，超预算降级为「给出当前进展 + 请用户补充」。
4. **无进展 / 重复动作检测**：连续两步调用同一工具且参数几乎相同，或同一 (tool, args) 哈希出现两次，即强制停止。

> 面试视角：能列出四类止损机制，直接证明你处理过失控的 Agent。

### 决策表：什么时候才上 Agent

| 场景特征 | 建议 |
| --- | --- |
| 步骤固定、输入格式稳定（如发票抽取） | Workflow，单次 LLM 调用 |
| 步骤固定但有分支（如客服意图分流） | Workflow + 路由分类器 |
| 需要动态决定查哪个系统、查几次 | Agent（ReAct） |
| 长任务、步骤可预先拆解 | Plan-and-Execute |
| 高合规、结果需可复现 | Workflow，Agent 只做建议不做执行 |
| 工具 > 15 个 | 先做工具路由，再考虑 Agent |

> 面试视角：被问「你会怎么设计这个功能」，先问「步骤能否枚举」，这是最有效的分流问题。

### 常见失败模式

| 失败模式 | 表现 | 根因 | 缓解 |
| --- | --- | --- | --- |
| 无限循环 | 反复查同一数据 | 无进展检测缺失 | 哈希去重 + 最大步数 |
| 工具误选 | 该查订单却去查日志 | 描述模糊、工具过多 | 描述规范化、路由分组 |
| 幻觉参数 | 编造不存在的 ID | 参数无校验 | schema 校验 + 报错回灌 |
| 过早收敛 | 只查一次就给结论 | prompt 未要求取证充分 | 强制最少证据数、检查清单 |
| 误差累积 | 第 5 步已偏离目标 | 上下文被中间结果污染 | 每步重述目标、摘要压缩 |

## 工程落地

落地顺序建议（按投入产出排序）：

1. **先把 workflow 写出来**，测出准确率基线；再用 Agent 做对照实验。
2. **工具层做成纯函数 + schema 校验**，与 Agent 解耦，便于单测和复用。
3. **轨迹落盘**：每步的 thought、tool、args、result、耗时、token 全记，字段固定。
4. **加止损**：步数、超时、预算、无进展检测，四件套先上再优化 prompt。
5. **灰度与降级**：Agent 失败时回落到 workflow 路径或人工，而不是直接报错。

注意事项：

- 工具返回**必须截断与结构化**，原始 HTML/日志塞回上下文会迅速撑爆窗口。
- 系统 prompt 里写清「不确定就停下来问」，比要求「尽力完成」更安全。
- 对写操作（下单、发消息、删数据）默认要**人工确认**，读操作才允许自主执行。
- 别用 Agent 做「分类」这种一次调用就能解决的事，纯属浪费。

## 常见误区

1. **误区：Agent 比 workflow 高级。** 实际情况：Agent 是用不确定性换灵活性，绝大多数业务步骤可枚举，workflow 更便宜、更快、更可测。
2. **误区：加更多工具能让 Agent 更强。** 实际情况：工具数超过十几个后选择准确率明显下降，需要路由、分组或拆分 Agent。
3. **误区：让模型「再检查一遍」就能纠错。** 实际情况：无外部信号的自我反思常强化原答案；有效反思依赖测试、执行结果或检索比对。
4. **误区：Agent 失败是 prompt 写得不够好。** 实际情况：多数失败来自缺止损、缺 schema 校验、工具返回未压缩、目标描述不清，属于工程问题。

## 面试怎么答

- **30 秒版**：我按「控制流归谁」区分 workflow 和 Agent：workflow 由代码定步骤、模型只做单点判断，可预测、可测试；Agent 由模型决定下一步，适合步骤无法预先枚举的场景。Agent 的三种常见形态是 ReAct、Plan-and-Execute 和反思重试。落地时我默认先做 workflow，只有动态取数、路径不确定时才上 Agent，并且必须配最大步数、超时、成本预算和无进展检测。
- **3 分钟版**：结论先行——大多数所谓 Agent 产品其实是 workflow，因为业务步骤是可枚举的，而 Agent 的收益只在「路径不确定」时出现，代价是延迟、成本和不可复现。展开：先讲范式（ReAct 逐 step 决策、Plan-and-Execute 先规划后执行、Reflection 借外部信号迭代），再讲取舍（短任务 ReAct、长任务计划、有测试信号才反思）；再讲工程约束（工具 schema 校验、返回截断、轨迹落盘、四类止损、写操作人工确认）；最后讲失败模式与降级（工具误选靠描述规范化与路由，死循环靠哈希去重，成本爆炸靠预算）。一句话收尾：我判断是否上 Agent 的标准是「下一步能否用 if-else 写出来」，能就别上。

## 自测题

**1. Workflow 和 Agent 的本质区别是什么？**

<details><summary>看答案</summary>

控制流归属：workflow 的步骤、分支、重试由代码预先定义，模型只在单步内做判断或生成；Agent 的下一步动作由模型输出决定，代码只提供工具、执行环境和约束。由此带来可预测性、成本、可测试性的全面差异。
</details>

**2. ReAct 循环由哪几部分组成？为什么必须设置最大步数？**

<details><summary>看答案</summary>

Thought（当前缺什么信息）-> Action（工具名 + 参数）-> Observation（工具结果）-> 回到 Thought，直到给出最终答案。必须设最大步数是因为模型可能陷入重复查询、偏离目标或无法判断何时结束，步数上限是止损线，同时控制成本与延迟；经验值 5~10 步。
</details>

**3. 什么情况下 Reflection 有效，什么情况下是自欺欺人？**

<details><summary>看答案</summary>

有效的前提是有外部可验证信号：代码能跑测试、SQL 能执行、答案能与检索材料比对、格式能被 schema 校验。没有外部信号时，模型只是重新读一遍自己的输出，倾向于确认原答案，甚至编造「已修正」的理由，此时反思只是多花 token。
</details>

**4. 工具从 5 个增加到 30 个，你会怎么处理？**

<details><summary>看答案</summary>

先做工具描述规范化（何时用/何时不用/参数语义/返回结构/失败语义），再做路由分层：先按场景或角色把工具分组，用一次轻量分类或检索选出候选组，只把该组工具暴露给模型；必要时按角色拆多个 Agent。不要把所有工具塞进一个 prompt，也不要直接换更大模型，因为问题在候选空间过大而非模型能力。
</details>

## 动手任务

用 45 分钟实现一个带止损的 ReAct Agent，并与 workflow 对比：

1. 选一个真实小任务：「根据错误日志查知识库 + 查工单，给出根因和建议」。准备 3 个工具：`searchDocs`、`getTicket`、`listRecentDeploys`。
2. 先写 workflow 版本：固定顺序调三个工具，再让模型总结。
3. 再写 ReAct 版本：允许模型自行决定调用顺序与次数，加上 `maxSteps=6`、`timeout=60s`、同参数调用去重。
4. 准备 10 条测试输入（含 2 条信息不足、1 条工具会报错）。
5. 记录两版的：正确答案数、平均延迟、平均 token、失败原因。

**验收标准**：

- 10 条输入下，两版正确数差距不超过 2 条（否则说明 Agent 没带来收益）；
- Agent 版本在「工具报错」的样本上能自行换策略或明确说明，不崩溃；
- 有一条样本触发「无进展检测」被强制停止，且日志能看出原因；
- 输出一张对比表，并写一句你的结论：这个任务该用哪个范式，为什么。

## 下一节

[下一节：MCP 与工具生态](./02-MCP与工具生态.md) —— 把工具从「硬编码」升级为「标准化供给」。
