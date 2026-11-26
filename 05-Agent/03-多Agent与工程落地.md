# 多 Agent 与工程落地：让协作不变成放大器

> 模块：Agent ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★☆ ｜ 关键词：supervisor、handoff、fan-out/fan-in、辩论、上下文隔离、trace、HITL、成本

## 先用人话说一遍

1. 一个 Agent 干长任务，会把目标、一堆工具结果、中间结论全塞进同一个对话，越聊越乱。
2. 拆成几个角色，每人只拿自己那份材料、只交一份结构化结论，反而更清楚。
3. 但每多一个角色，就多一份调用、多一层误差，账单和延迟跟着涨。

这一章讲什么时候值得拆、怎么拆不失控，以及怎么证明拆完确实更好。

## 一句话答案

多 Agent 的本质是**把一个大而模糊的任务拆成多个上下文更干净的子任务**；收益是可维护性和并行度，代价是成本、延迟、误差传播成倍增长——只有「单 Agent 上下文爆炸或角色冲突」时才值得上。

## 面试官为什么问这个

"我们用 LangGraph 搭了 7 个 Agent 协同"这句话，现在很多简历上都有。面试官会追问：上下文怎么隔离？共享状态怎么定义？成本涨了几倍？某一步失败怎么兜？

多 Agent 最容易变成"看起来先进、实际更差"的架构。这一节考的是你有没有真上线过，并且算过账。

## 机制拆解

### 一、四种编排：谁派活、谁汇总

- **supervisor（主管分发）**：主管决定派给谁，再收回结果。像项目经理拆活、验收、拼交付。
- **handoff（交接）**：把控制权整个交给下一个。像客服转接专家，电话直接转到别人手上。
- **fan-out / fan-in（并行分发再汇总）**：几路同时干再合并。像分头调研，回来汇总成报告。
- **debate（辩论）**：多个 Agent 各出观点、互相质疑。像评审会，靠对立暴露盲点。

这张表回答：四种模式各适合什么，代价在哪。

| 模式 | 结构 | 优点 | 风险 | 典型场景 |
| --- | --- | --- | --- | --- |
| Supervisor | 主管决定派给谁 | 全局可控、好加审计点 | 主管是单点瓶颈和错误源 | 工单处理、复杂问答 |
| Handoff | 控制权移交给下一个 | 流程自然、贴近真人客服 | 交接链太长会丢上下文 | 客服转人工、转专家 |
| Fan-out / Fan-in | 并行分发再合并 | 延迟低、覆盖面广 | 汇总易丢信息、成本翻倍 | 多文件审查、多源调研 |
| Debate | 多方提观点互相质疑 | 判断质量高、能暴露盲点 | 最贵，可能收敛到错误共识 | 高风险决策、方案评审 |

```text
Supervisor:
        ┌──────────┐
        │Supervisor│<-----------+
        └──┬───┬───┘            |
           │   │ 分发 / 收结果    |
     ┌─────┘   └─────┐          |
     v               v          |
 [检索Agent]     [分析Agent] ----+

Fan-out / Fan-in:
              ┌─> [子任务A] ─┐
 [Planner] ───┼─> [子任务B] ─┼──> [汇总] -> 输出
              └─> [子任务C] ─┘
```

supervisor 的瓶颈是主管自己：所有子结果往它那儿汇，它的上下文最先爆。

### 二、多 Agent 真正值钱的地方：上下文隔离

单个 Agent 做长任务时，上下文同时堆着目标、历史工具结果、中间结论和噪声，于是三件事一起发生：

1. **上下文爆炸**：工具返回越积越多，超出窗口被截断，早期信息丢失。
2. **注意力稀释**：无关内容挤占有效信息，模型抓错重点。
3. **角色冲突**：同一段 prompt 既要"大胆探索"又要"严格审核"，模型两头不讨好。

多 Agent 的解法很朴素：**每个 Agent 只拿自己需要的输入，产出结构化结果，不共享轨迹**。

这张表回答：三种常见反模式，各自把问题搞砸在哪。

| 反模式 | 后果 | 正确做法 |
| --- | --- | --- |
| 所有 Agent 共享完整对话 | 上下文爆炸、互相污染 | 只传结构化摘要和必要原文 |
| 子 Agent 直接改全局状态 | 竞态、事后无法复现 | 子 Agent 只返回结果，编排层统一写入 |
| 用自然语言传中间结果 | 信息丢失、格式漂移 | 定 schema（JSON 结构约定）并校验 |

这句话很值钱：**多 Agent 的收益主要来自上下文隔离，不是来自"多个模型讨论"**。

### 三、共享状态怎么设计

编排层要有一份明确的 state，原则是**可序列化、可版本化、可回放**（能存、能标版本、能照着重跑）。

```ts
type RunState = {
  runId: string;
  goal: string;
  status: "running" | "waiting_human" | "done" | "failed";
  steps: Array<{ agent: string; input: unknown; output: unknown; ms: number; tokens: number }>;
  artifacts: Record<string, unknown>;   // 只放结构化产物：patch、报告
  budget: { maxSteps: number; maxTokens: number; usedTokens: number };
};
```

四条要点：

- **artifacts 只存结构化结果**（diff、SQL、报告 JSON），不存自然语言长文。
- **steps 是只追加的轨迹**，用于回放和计费，不再塞回下一轮 prompt。
- **budget 在编排层扣减**，子 Agent 无权改，防止烧穿预算。
- 状态落库（Postgres / Redis），支持断点续跑和人工接管。

被问复现怎么保证，答案是"状态可序列化 + 每步输入输出落盘 + 固定模型版本"，而不是"把 temperature 设 0"。

### 四、成本是怎么翻倍的

粗算一下（量级估算，不是基准）：假设单 Agent 平均 3 次调用、每次 4k token。

```text
单 Agent            3 次调用
Supervisor + 3 子    1 + 3×3 = 10 次（约 3.3 倍）
Debate（3 轮×2 方）   6 次 + 汇总，但每次上下文更长
```

再叠加主管要看所有子结果，它那一次调用的输入往往最大。实践里总成本常是单 Agent 的 2～5 倍。

延迟看是否并行：串行 supervisor 接近各步之和，只有 fan-out 才真正省时间。

主动报出成本倍数和"是否并行"，比说"性能更好"可信得多。

### 五、出问题怎么查：trace 每一跳

多 Agent 出故障，最难是定位"哪一跳开始错的"。

这张表回答：最小可用的 trace 该记哪些字段。

| 字段 | 用途 |
| --- | --- |
| trace_id / run_id | 把整条链路串起来 |
| agent 名、开始与结束时间 | 找耗时瓶颈 |
| 输入摘要与输出全文 | 定位错误从哪传开 |
| 工具名、参数、结果、错误码 | 分清是模型错还是工具错 |
| input / output token 与估算成本 | 计费与预算告警 |
| 模型版本与 prompt 版本 | 复现与 A/B |

推荐用 OpenTelemetry 的 span 语义：一次 run 一个 trace、一步一个 span，直接接进现有 APM。

### 六、哪些地方必须留人

**HITL**（Human-in-the-loop，人留在回路里）不是加个确认弹窗，而是"可暂停、可恢复、可回放"。

三个必须有人工节点的位置：

1. **不可逆操作前**：发消息、改数据、合并代码、产生费用。
2. **置信度低时**：子 Agent 返回 `needs_human`，或自评分数低于阈值。
3. **预算将尽时**：不是静默失败，而是带着已完成部分请人决策。

实现上把 `status` 置为 `waiting_human`，状态落库，通过审批界面或 IM 通知，处理完从断点恢复。**别把"人盯着日志"叫 HITL。**

### 七、失败、超时、取消怎么兜

这张表回答：五个兜底机制各管什么，容易踩什么坑。

| 机制 | 做法 | 注意 |
| --- | --- | --- |
| 单步重试 | 只对幂等读操作重试，指数退避 | 写操作重试会重复下单 |
| 降级 | 失败就换规则版或跳过并标注 | 汇总时必须说明缺失 |
| 超时 | Agent、工具、整条 run 都要设 | 超时得能真正中断底层请求 |
| 取消 | 用 AbortController 贯穿调用链 | 取消后要清理副作用 |
| 熔断 | 某工具连续失败就暂时移出候选 | 避免模型反复撞同一个错 |

**幂等**指同一操作执行多次，结果与一次相同；**熔断**是连续失败到阈值就暂时停用，像保险丝跳闸。

### 术语速查

| 术语 | 一句话解释 |
| --- | --- |
| supervisor | 由主管统一派活和验收的编排方式 |
| handoff | 把控制权整体交给下一个 Agent |
| fan-out / fan-in | 并行分发子任务再合并结果 |
| debate | 多个 Agent 互相对立观点后收敛 |
| 上下文隔离 | 每个 Agent 只拿自己那份输入与结论 |
| 共享状态 | 编排层统一维护的可序列化结构 |
| artifacts | 结构化产物，如 patch、SQL、报告 |
| trace / span | 整条链路的记录与其中一跳 |
| HITL | 关键节点暂停等人工决策 |
| 熔断 | 连续失败到阈值就暂时停用 |

## 工程落地

一个 supervisor 编排的最小骨架：主管只输出结构化决策，编排层负责派发、记账、止损。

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

const workers = { retriever: runRetriever, analyzer: runAnalyzer };

export async function runSupervisor(goal: string, maxSteps = 6) {
  const trace: Array<Record<string, unknown>> = [];
  let notes: string[] = [];

  for (let step = 0; step < maxSteps; step++) {
    const resp = await client.chat.completions.create({
      model: "gpt-4o-mini", temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "你是主管，只输出 JSON {action, agent, task, answer}；" +
            "信息够了就 finish，判断不了就 need_human。" },
        { role: "user", content: `目标：${goal}\n已完成：${JSON.stringify(notes)}` },
      ],
    });
    const d = Decision.parse(JSON.parse(resp.choices[0].message.content!));

    if (d.action === "finish") return { status: "done", answer: d.answer, trace };
    if (d.action === "need_human") return { status: "waiting_human", trace };
    const worker = d.agent && workers[d.agent];
    if (!worker) return { status: "failed", reason: "invalid agent", trace };

    const t0 = Date.now();
    const out = await worker(d.task ?? "");   // 子 Agent 独立上下文，只回结构化结果
    trace.push({ agent: d.agent, task: d.task, output: out, ms: Date.now() - t0 });
    notes = notes.concat(`${d.agent}: ${JSON.stringify(out).slice(0, 800)}`); // 摘要，不放原始轨迹
  }
  return { status: "max_steps", notes, trace };
}
```

落地案例：**「自动修复 CI 失败」Agent**。

这张表回答：一个真实多 Agent 项目该怎么写清楚设计和指标。

| 维度 | 设计 |
| --- | --- |
| 目标 | 拿到失败的 CI 日志，定位原因，产出最小修复 PR，测试通过后交人工审核 |
| 分工 | Supervisor + 日志分析 Agent + 代码检索 Agent + 修复 Agent |
| 工具 | 拉日志、看 git diff、代码搜索、沙箱跑单测、创建 PR（需人工确认） |
| 流程 | 取日志 → 分类（环境 / 依赖 / 代码 / 测试）→ 定位文件 → 生成 patch → 沙箱跑测 → 失败带错重试 2 次 → 开 PR 待审 |
| 指标 | 定位准确率、patch 通过率、平均耗时、误改率、人工返工率 |
| 踩坑 | 日志要先摘要；环境类失败改代码没用；跑测只跑相关模块；模型爱"注释掉失败测试"，要双重禁止 |

案例题重点不是技术栈，而是「用什么指标证明它有用」和「限制了它哪些行为」。

## 常见误区

- 误区：Agent 越多越智能 → 实际：每个 Agent 都是一次有损压缩，误差沿链路放大，多数任务 2～4 个角色就够。
- 误区：多 Agent 必然提准确率 → 实际：只有任务真需要不同视角或不同上下文时才可能；同一任务多方投票，收益远小于成本。
- 误区：共享完整上下文协作更顺 → 实际：共享越多上下文越脏、角色越模糊，正确的共享是结构化状态。
- 误区：多 Agent 一定更慢 → 实际：fan-out 并行可以降延迟；慢的是串行 supervisor 和汇总时的大上下文。
- 误区：有 HITL 就安全 → 实际：没有断点恢复、操作回放和权限校验，确认按钮只是形式。

## 面试怎么答

- **30 秒版（口语）**：多 Agent 的好处不是"几个模型一起讨论"，而是把上下文拆干净：每个角色只带自己那份材料、只交结构化结论。常见编排有主管派活、交接、并行分发、辩论。真上线要配结构化状态、每步 trace、超时、预算上限和写操作确认。成本一般是单 Agent 的 2～5 倍，所以只在单 Agent 上下文爆了或角色打架时才拆。
- **3 分钟版（分四层，每层先人话再细节）**：
  1. 判断标准。人话：先看单 Agent 是不是"脑子装不下"了。细节：上下文过长或职责混杂导致评测掉点才拆，拆前先有单 Agent 基线。
  2. 编排方式。人话：主管派活、电话转接、分头调研、开会辩论。细节：supervisor 可控但主管是瓶颈，handoff 自然但链长易丢上下文，fan-out 省延迟但汇总易丢信息，debate 最贵。
  3. 工程做法。人话：每人只交一页结论，主管记账。细节：子 Agent 独立上下文、只回 schema 化结果、编排层统一写状态与扣预算、span 级 trace、HITL 可断点恢复。
  4. 验收方式。人话：拿数据说话。细节：看成功率、patch 通过率、单位成功成本、人工返工率；再讲个真实踩坑，比如模型爱注释掉失败测试。收尾：先跑单 Agent 基线，数据证明有收益再拆。

## 自测题

**1. 多 Agent 的核心收益来自哪里？**

<details><summary>看答案</summary>

先给结论：主要来自上下文隔离，不是"多个模型讨论"。

推导：
- 单 Agent 的痛点是三件事叠在一起：上下文膨胀、注意力稀释、角色冲突。
- 拆成子 Agent 后，每个只拿必要输入、只产出结构化结果，这三件事同时缓解。
- 并行带来的延迟下降是次要收益，且只有 fan-out 才有。
- 如果任务上下文不大、职责单一，拆了只会增加成本与误差传播。

验收建议：拆前先量单 Agent 的输入长度和职责边界，量不出问题就别拆。

</details>

**2. supervisor 模式的主要瓶颈是什么？怎么缓解？**

<details><summary>看答案</summary>

先给结论：瓶颈就是主管自己。

推导：
- 它要收所有子 Agent 的结果再决策，上下文最先爆。
- 它是单点，判断错会传导到全局，且难发现。
- 缓解第一步：子 Agent 只回 schema 化摘要和关键产物，不塞原始轨迹。
- 缓解第二步：主管维护显式计划和已完成清单，不背全部历史。
- 再不行就分层（主管管组长），并给主管设预算和最大步数，超限转人工。

验收建议：给主管那次调用单独监控输入 token，它是整条链路最该告警的地方。

</details>

**3. 为什么子 Agent 不应该直接修改共享状态？**

<details><summary>看答案</summary>

先给结论：并发写会毁掉可回放性，而可回放是唯一的事后保障。

推导：
- 并行时多个子 Agent 同时写，会互相覆盖，产生竞态。
- 谁改了哪一步没记录，出问题无法复现，也定位不到哪一跳。
- 计费和审计依赖"每步产出了什么"，就地改掉就全乱了。
- 正确做法是子 Agent 只返回结果，编排层校验后统一写入只追加的轨迹和 artifacts。

验收建议：状态写入只留编排层一个入口，代码评审时看到子 Agent 直接写库就退回。

</details>

**4. 什么信号说明「多 Agent 是过度设计」？**

<details><summary>看答案</summary>

先给结论：成功率没涨、成本先涨，就是过度设计。

推导：
- 单 Agent 已达标，说明瓶颈不在组织方式。
- 步骤能用 workflow 枚举，说明不需要模型自己定路线。
- 子 Agent 没有真正不同的上下文需求，拆了只是多几次调用。
- 难点在工具不可靠而非任务复杂，该修工具而不是加角色。

验收建议：做 A/B 时同时看正确数和单位成功成本；正确数打平而成本翻倍，就回退到单 Agent 加更好的工具。

</details>

## 动手任务

用 45～60 分钟搭一个两角色编排，并和单 Agent 对比：

1. 任务：「给定一个仓库的 CI 失败日志，定位可能的失败文件并给出修复建议」。
2. 版本 A：单 Agent，工具全给它（拉日志、搜代码、读文件）。
3. 版本 B：supervisor + 「日志分析 Agent」+「代码定位 Agent」，子 Agent 只返回 JSON 摘要。
4. 8 条模拟日志各跑一次，记录定位是否正确、调用次数、token、端到端耗时。
5. 给 supervisor 加 `maxSteps=5` 和同 Agent 同任务连发两次即停。

验收标准：

- 产出 A/B 对比表（正确数、调用次数、token、耗时）；
- 至少一条日志能看出"上下文更干净带来的收益"或"拆分带来的信息丢失"；
- 能展示一次触发 maxSteps 或重复检测被中止的 trace；
- 写一句结论：这个任务值不值得拆，依据是哪组数据。

## 下一节

[下一节：流式渲染与 SSE](../06-前端AI实战/01-流式渲染与SSE.md) —— 回到前端视角，处理流式输出的工程细节。
