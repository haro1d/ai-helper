# 多 Agent 与工程落地：让协作不变成放大器

> 模块：Agent ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★☆ ｜ 关键词：supervisor、handoff、fan-out/fan-in、辩论、上下文隔离、trace、HITL、成本

## 一句话答案

多 Agent 的本质是**把一个大而模糊的任务拆成多个上下文更干净的子任务**；它带来的是可维护性和并行度，代价是成本、延迟、误差传播成倍增长——所以只有当「单 Agent 上下文爆炸或角色冲突」时才值得上。

## 面试官为什么问这个

「我们用 LangGraph 搭了 7 个 Agent 协同」现在在很多简历上都写着。面试官会追问：每个 Agent 的上下文怎么隔离？共享状态怎么定义？成本涨了几倍？某一步失败怎么兜底？多 Agent 最容易变成「看起来先进、实际更差」的架构，这一节考的是你有没有真的上线并算过账。

## 机制拆解

### 四种编排模式

| 模式 | 结构 | 优点 | 风险 | 典型场景 |
| --- | --- | --- | --- | --- |
| Supervisor（主管分发） | 一个主管决定把子任务派给谁 | 全局可控、易加审计点 | 主管成为单点瓶颈与错误源 | 工单处理、复杂问答 |
| Handoff（交接） | 当前 Agent 把控制权交给下一个 | 流程自然、贴近人类客服 | 交接链过长会丢失上下文 | 客服转人工/转专家 |
| Fan-out / Fan-in | 并行分发多个子任务再汇总 | 延迟低、覆盖面广 | 汇总阶段易丢信息、成本翻倍 | 多文件审查、多源调研 |
| Debate（辩论） | 多个 Agent 提出观点互相质疑 | 提升判断质量、暴露盲点 | 成本最高、可能收敛到错误共识 | 高风险决策、方案评审 |

```
Supervisor:
        ┌──────────┐
        │Supervisor│<-----------+
        └──┬───┬───┘            |
           │   │  分发/收结果     |
     ┌─────┘   └─────┐          |
     v               v          |
 [检索Agent]     [分析Agent] ----+

Fan-out / Fan-in:
              ┌─> [子任务A] ─┐
 [Planner] ───┼─> [子任务B] ─┼──> [汇总] -> 输出
              └─> [子任务C] ─┘
```

> 面试视角：能说清「supervisor 的瓶颈是主管自己的上下文」——它要收所有子结果，最容易爆。

### 上下文隔离：多 Agent 的第一性原理

单个 Agent 做长任务时，上下文会同时包含：目标、历史工具结果、中间结论、无关噪声。三个问题会同时出现：

1. **上下文爆炸**：工具返回越积越多，超出窗口或被截断。
2. **注意力稀释**：无关信息挤占有效信息，模型抓错重点。
3. **角色冲突**：同一个 prompt 既要「大胆探索」又要「严格审核」，模型两头不讨好。

多 Agent 的解法是：**每个 Agent 只拿到自己需要的输入，产出结构化结果，不共享原始轨迹。**

| 反模式 | 后果 | 正确做法 |
| --- | --- | --- |
| 所有 Agent 共享完整对话历史 | 上下文爆炸、互相污染 | 只传结构化摘要与必要原文 |
| 子 Agent 直接改全局状态 | 竞态、难以复现 | 子 Agent 只返回结果，由编排层写入 |
| 用自然语言传递中间结果 | 信息丢失、格式漂移 | 定义 schema（JSON），做校验 |

> 面试视角：这句话很值钱——「多 Agent 的收益主要来自上下文隔离，而不是来自『多个模型讨论』」。

### 共享状态怎么设计

编排层需要一个明确的 state 结构，原则是**可序列化、可版本化、可回放**：

```ts
type RunState = {
  runId: string;
  goal: string;
  status: "running" | "waiting_human" | "done" | "failed";
  steps: Array<{ agent: string; input: unknown; output: unknown; ms: number; tokens: number }>;
  artifacts: Record<string, unknown>;   // 只放结构化产物，如 patch、报告
  budget: { maxSteps: number; maxTokens: number; usedTokens: number };
};
```

要点：

- **artifacts 只存结构化结果**（diff、SQL、报告 JSON），不存自然语言长文。
- **steps 是 append-only 的轨迹**，用于回放与计费，不参与下一轮 prompt。
- **budget 在编排层扣减**，子 Agent 无权修改，防止单个 Agent 烧穿预算。
- 状态落库（Postgres/Redis），支持断点续跑与人工接管。

> 面试视角：被问「多 Agent 怎么保证可复现」，答案是「状态可序列化 + 每步输入输出落盘 + 固定模型版本」，而不是「temperature 设 0」。

### 成本随 Agent 数量增长

粗略模型（量级估算，非基准）：若单个 Agent 平均 3 次 LLM 调用、每次 4k token，则

```
单 Agent          3 次调用
Supervisor + 3 子  1 + 3×3 = 10 次调用（约 3.3 倍）
Debate(3 轮×2 方)  6 次 + 汇总 = 7 次，但每次上下文更长
```

再叠加「主管要看所有子结果」，主管那一次调用的输入 token 往往是最大的。实践上多 Agent 的总成本常是单 Agent 的 2~5 倍（经验值），延迟则取决于是否并行：串行 supervisor 的延迟接近各步之和，fan-out 才真正省时间。

> 面试视角：主动报「成本倍数」和「延迟是否并行」，比说「性能更好」可信。

### 可观测性：trace 每一跳

多 Agent 出问题时，最难的是定位「哪一跳开始错的」。最小可用的 trace 需要记录：

| 字段 | 用途 |
| --- | --- |
| trace_id / run_id | 串起整条链路 |
| 每个 agent 的 name、开始/结束时间 | 找耗时瓶颈 |
| 输入摘要（截断到 N token）与输出全文 | 定位错误传播 |
| 工具调用的 name、args、result、错误码 | 区分是模型错还是工具错 |
| token 数（input/output）与估算成本 | 计费与预算告警 |
| 模型与 prompt 版本 | 复现与 A/B |

推荐直接用 OpenTelemetry 的 span 语义：一个 run 是一个 trace，一个 agent 一步是一个 span。这样能接进现有的 APM，不用自造轮子。

> 面试视角：能说「按 span 拆分、挂在 OTel 上」，说明你考虑过和现有观测体系融合。

### Human-in-the-loop（HITL）

必须有人工节点的三个位置：

1. **不可逆操作前**：发消息、改数据、合并代码、产生费用。
2. **置信度低时**：子 Agent 返回 `needs_human` 或自评置信度低于阈值。
3. **预算将尽时**：不是静默失败，而是带着已完成的部分请求决策。

实现上，编排层把 `status` 置为 `waiting_human`，状态落库，通过审批 UI/IM 通知，人工操作后从断点恢复。**不要用「人盯着日志」当 HITL。**

> 面试视角：HITL 的关键是「可暂停、可恢复、可回放」，不是加一个确认弹窗。

### 失败兜底、超时与取消

| 机制 | 做法 | 注意 |
| --- | --- | --- |
| 单步重试 | 仅对幂等的读操作重试，指数退避 | 写操作重试可能重复下单 |
| 降级 | 子 Agent 失败 -> 用规则版/跳过该子任务并标注 | 汇总时必须显式声明缺失 |
| 超时 | 每个 agent、每个工具、整条 run 三层超时 | 超时要能真正中断底层请求 |
| 取消 | 用 AbortController / 上下文取消贯穿调用链 | 取消后要清理已产生的副作用 |
| 熔断 | 某工具连续失败则暂时移出候选 | 避免模型反复撞同一个错 |

## 工程落地

一个 supervisor 编排的最小骨架：主管输出结构化决策，编排层负责派发、记账、止损。

```ts
import OpenAI from "openai";
import { z } from "zod";

const client = new OpenAI();
const Decision = z.object({
  action: z.enum(["dispatch", "finish", "need_human"]),
  agent: z.enum(["retriever", "analyzer"]).optional(),
  task: z.string().optional(),
  answer: z.string().optional(),
});

const workers = { retriever: runRetriever, analyzer: runAnalyzer }; // (task) => Promise<Result>

export async function runSupervisor(goal: string, maxSteps = 6) {
  const trace: Array<Record<string, unknown>> = [];
  let notes: string[] = [];

  for (let step = 0; step < maxSteps; step++) {
    const resp = await client.chat.completions.create({
      model: "gpt-4o-mini", temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "你是主管。输出 JSON：{action, agent, task, answer}。" +
            "只依据已完成步骤的摘要决策；信息足够就 finish，无法判断就 need_human。" },
        { role: "user", content: `目标：${goal}\n已完成：${JSON.stringify(notes)}` },
      ],
    });
    const d = Decision.parse(JSON.parse(resp.choices[0].message.content!));

    if (d.action === "finish") return { status: "done", answer: d.answer, trace };
    if (d.action === "need_human") return { status: "waiting_human", trace };
    const worker = d.agent && workers[d.agent];
    if (!worker) return { status: "failed", reason: "invalid agent", trace };

    const t0 = Date.now();
    const out = await worker(d.task ?? "");          // 子 Agent 独立上下文，只返回结构化结果
    trace.push({ agent: d.agent, task: d.task, output: out, ms: Date.now() - t0 });
    notes = notes.concat(`${d.agent}: ${JSON.stringify(out).slice(0, 800)}`); // 摘要，不放原始轨迹
  }
  return { status: "max_steps", notes, trace };
}
```

落地案例：**「自动修复 CI 失败」Agent**

| 维度 | 设计 |
| --- | --- |
| 目标 | 拿到失败的 CI 日志，定位原因，产出最小修复 PR，通过测试后提交人工审核 |
| 分工 | Supervisor + 日志分析 Agent + 代码检索 Agent + 修复 Agent |
| 工具 | 拉取 CI 日志、git diff、代码搜索、跑单测（沙箱）、创建 PR（需人工确认） |
| 流程 | 取日志 -> 分类（环境/依赖/代码/测试）-> 定位文件 -> 生成 patch -> 沙箱跑测 -> 失败则带错误重试（最多 2 次）-> 通过则开 PR 待审 |
| 指标 | 定位准确率、patch 通过率、平均耗时、误改率、人工返工率 |
| 踩坑 | 日志过长需先摘要；环境类失败无法靠改代码解决，需提前分类；沙箱跑测成本高，只对 patch 涉及模块跑；模型倾向「注释掉失败测试」，必须在 prompt 与校验里禁止 |

> 面试视角：案例题的重点不是技术栈，而是「你用什么指标证明它有用」和「你限制了它哪些行为」。

## 常见误区

1. **误区：Agent 越多越智能。** 实际情况：每个 Agent 都是一次有损压缩，误差会沿链路放大；多数任务 2~4 个角色就够。
2. **误区：多 Agent 能提升准确率。** 实际情况：只有在「任务需要不同视角/不同上下文」时才可能提升；同一任务多个 Agent 投票，收益远小于成本。
3. **误区：共享完整上下文能让协作更顺畅。** 实际情况：共享越多，上下文越脏，角色越模糊；正确的共享是结构化状态而非原始对话。
4. **误区：多 Agent 一定更慢。** 实际情况：fan-out 并行可以降延迟；慢的通常是串行 supervisor 和汇总阶段的大上下文。
5. **误区：有了 HITL 就安全了。** 实际情况：如果没有断点恢复、操作回放和权限校验，人工确认只是形式；且人也会点「同意」而不看。

## 面试怎么答

- **30 秒版**：多 Agent 的价值是上下文隔离和角色分工，不是「让多个模型讨论」。常用四种编排：supervisor 分发、handoff 交接、fan-out/fan-in 并行、debate 辩论。落地要点是结构化共享状态、每步 trace、三层超时、预算上限和写操作人工确认。成本通常是单 Agent 的 2~5 倍，所以我只在单 Agent 上下文爆炸或角色冲突时才拆。
- **3 分钟版**：结论先行——多 Agent 是复杂度换可维护性，多数场景是过度设计。展开：先讲判断标准（单 Agent 是否已因上下文过长或职责混杂而明显掉点，如果是才拆）；再讲编排模式与取舍（supervisor 可控但主管是瓶颈，handoff 自然但链长易丢上下文，fan-out 省延迟但汇总易丢信息，debate 提质量但最贵）；再讲工程（子 Agent 独立上下文、只回传 schema 化结果、编排层统一写状态与扣预算、OTel span 级 trace、HITL 支持断点恢复）；最后给指标（任务成功率、patch 通过率、单位成功成本、人工返工率）和一个真实踩坑。收尾：我会先做单 Agent 基线，用数据证明拆分有收益再拆。

## 自测题

**1. 多 Agent 的核心收益来自哪里？**

<details><summary>看答案</summary>

主要来自上下文隔离：每个子 Agent 只接收自己需要的输入、只产出结构化结果，避免单个 Agent 的上下文膨胀、注意力稀释与角色冲突。并行带来的延迟下降是次要收益。如果任务本身上下文不大、职责单一，拆多 Agent 只会增加成本与误差传播。
</details>

**2. supervisor 模式的主要瓶颈是什么？怎么缓解？**

<details><summary>看答案</summary>

瓶颈是主管本身：它要接收所有子 Agent 的结果做决策，上下文最容易爆，且它是单点，判断错误会传导到全局。缓解：子 Agent 只回传 schema 化的摘要与关键产物；主管维护显式计划与已完成清单而非原始轨迹；超过阈值时分层（主管管组长）；给主管设置预算与最大步数，超限转人工。
</details>

**3. 为什么子 Agent 不应该直接修改共享状态？**

<details><summary>看答案</summary>

直接修改会产生竞态（并行时互相覆盖）、难以回放（不知道谁改了哪一步）、难以计费与审计。正确做法是子 Agent 只返回结果，由编排层校验后统一写入 append-only 的轨迹与结构化 artifacts，这样状态可序列化、可回放、可断点恢复。
</details>

**4. 什么信号说明「多 Agent 是过度设计」？**

<details><summary>看答案</summary>

单 Agent 在评测集上已能达到业务要求；任务步骤可用 workflow 枚举；子 Agent 之间没有真正不同的上下文需求；拆分后成功率没有提升而成本翻倍；难点在于工具不可靠而非任务复杂。出现这些信号应回到单 Agent + 更好的工具与 prompt。
</details>

## 动手任务

用 45~60 分钟搭一个两角色编排并对比单 Agent：

1. 任务：「给定一个仓库的 CI 失败日志，定位可能的失败文件并给出修复建议」。
2. 版本 A：单 Agent，工具全给它（拉日志、搜代码、读文件）。
3. 版本 B：supervisor + 「日志分析 Agent」+「代码定位 Agent」，子 Agent 只返回 JSON 摘要。
4. 对 8 条模拟日志各跑一次，记录：定位是否正确、总调用次数、总 token、端到端耗时。
5. 给 supervisor 加 `maxSteps=5` 与「连续两次同 agent 同 task 则停止」的保护。

**验收标准**：

- 产出 A/B 对比表（正确数、调用次数、token、耗时）；
- 至少一条日志能看出「子 Agent 上下文更干净带来的收益」或「拆分带来的信息丢失」；
- 能展示一次触发 maxSteps 或重复检测被中止的 trace；
- 写一句结论：这个任务是否值得拆多 Agent，依据是哪组数据。

## 下一节

[下一节：流式渲染与 SSE](../06-前端AI实战/01-流式渲染与SSE.md) —— 回到前端视角，处理流式输出的工程细节。
