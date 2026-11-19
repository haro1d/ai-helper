# Function Call 与工具调用
> 模块：工程接入 ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：tool_calls、JSON Schema、并行调用、最大步数、人工确认、MCP
## 一句话答案
工具调用（tool calling / function calling）是把"模型决定做什么"和"代码实际执行"分开：模型返回结构化的 `tool_calls`，本地校验并执行，再把结果以 `tool` 消息回填，模型基于观察继续推理；工程上的关键是 schema 设计、循环上限、重复检测和危险操作确认。
## 面试官为什么问这个
- 这是 Agent 的底座。能画出完整时序、说清 `tool_call_id` 的对应关系，说明你真正实现过而不是只会调框架。
- 工具调用把"模型的不确定性"引入了后端，安全、幂等、死循环、上下文膨胀都会在这里集中爆发。
- 考察你能否在"模型自主"和"系统可控"之间做取舍，这是 AI 工程的核心张力。
## 机制拆解
### 完整时序
```
用户            应用后端                     模型服务
 |                 |                            |
 |-- 问题 -------->|                            |
 |                 |-- messages + tools ------->|
 |                 |<-- assistant.tool_calls ---|  (可能多个，并行)
 |                 |                            |
 |                 |-- 校验参数 / 鉴权 / 执行 --|
 |                 |-- assistant + tool 结果 -->|
 |                 |<-- 最终回答或更多 tool_calls|
 |<-- 回答 --------|                            |
```
展开成步骤：

1. 应用把用户消息和工具 schema（JSON Schema 描述）一起发给模型。
2. 模型返回 `finish_reason: "tool_calls"`，消息里带一个或多个 `tool_calls`，每个有唯一 `id`、函数名和 JSON 字符串参数。
3. 应用解析参数、校验、鉴权，再执行本地函数。
4. 每个结果包装成 `{ role: "tool", tool_call_id: "<id>", content: "<结果>" }` 回填。
5. 模型基于结果继续；如果还需要工具，重复 2~4；否则输出最终自然语言回答。

注意：**assistant 的 tool_calls 消息必须原样回填**，否则后续 `tool` 消息找不到对应调用，模型会困惑或报错。

> 面试视角：`tool_call_id` 是调用与结果的唯一关联，多工具并行时尤其不能错配。
### 工具 schema 设计
工具描述是写给模型看的 API 文档，不是写给人看的。

| 设计项 | 建议 | 反例 |
| --- | --- | --- |
| 命名 | `动词_名词`，如 `get_order`、`refund_order` | `handle`、`doStuff` |
| 描述 | 写清"什么时候用、什么时候不用、返回什么" | "查询订单" |
| 参数 | 少而必要，枚举优先，避免大段自由文本 | 一个 `payload: string` 塞所有东西 |
| 粒度 | 一个工具一个动作 | `manage_order(action, ...)` |
| 必填 | 真正必填才 required | 全选 required，模型只能编 |

经验值：常驻工具数量控制在 20 个以内比较稳；工具越多，模型选错的概率越高，上下文占用也越大。工具很多时，先做一层"工具检索"，只把相关的几个放进本轮请求。

> 面试视角：工具描述的质量，直接决定模型选得对不对、参数填得准不准。
### 并行调用
模型可以在同一轮返回多个 `tool_calls`，表示这些调用互不依赖。

- 应用可以并发执行，但要注意限流和下游压力；每个结果按 `tool_call_id` 回填，顺序不重要，id 必须对。
- 有依赖关系的调用不应并行；如果模型错误地并行了，代码层要能识别并串行化或报错。
- 部分供应商支持关闭并行（如 `parallel_tool_calls: false`），在副作用场景可以强制串行。

> 面试视角：并行调用提升延迟，但副作用工具并行会放大风险，读操作可并行、写操作要谨慎。
### 多轮循环与最大步数
工具调用本质是一个循环：请求 → 执行 → 回填 → 再请求。必须设硬上限：

| 限制 | 经验值 | 目的 |
| --- | --- | --- |
| 最大步数 | 5~10 步 | 防止无限循环 |
| 总 token 预算 | 按业务定 | 防止上下文与费用失控 |
| 总时间预算 | 30~120 秒 | 保证用户体验 |
| 单工具超时 | 5~30 秒 | 防止一个慢工具拖死全局 |

超过上限时的行为要定义：返回"任务未完成 + 已完成的部分"，而不是静默失败。

> 面试视角：任何"模型自己决定何时停"的循环，都必须在代码层有硬上限。
### 死循环与重复调用防护
常见死循环模式：

- 模型反复调用同一个工具、同样的参数期待不同结果；工具报错后不换策略，原样重试。
- 两个工具互相触发，来回调用。

防护手段：

1. 对 `(tool_name, canonical_json_args)` 做指纹，记录本会话已调用集合；重复时直接返回缓存结果或结构化提示"该调用已执行，请换策略"。
2. 检测"连续 N 步没有新增信息"或"达到步数上限"，提前熔断并返回部分结果。
3. 工具错误信息要具体（缺什么参数、什么权限），引导模型修正而不是重试。

> 面试视角：防死循环靠代码，不靠提示词里写"不要重复调用"。
### 危险操作的人工确认
把工具按风险分级：

| 级别 | 例子 | 策略 |
| --- | --- | --- |
| 只读 | 查订单、搜文档 | 可直接执行，限流 |
| 可逆写 | 创建草稿、加标签 | 执行 + 审计日志 |
| 不可逆写 | 退款、删除、发邮件 | 必须人工确认 |

实现方式：

- 两阶段提交：先 `prepare_refund` 生成待确认操作和令牌，用户确认后 `commit_refund(token)`。
- dry-run 先返回"将会发生什么"；幂等键保证同一操作重复提交只生效一次。
- 审计：记录谁、在什么上下文、调用了什么、参数是什么。

不要依赖模型自己判断"这个操作很危险"。模型可以被注入诱导，权限判断必须在代码层。

> 面试视角：模型负责提议，代码负责授权，人负责不可逆决策。
### 工具结果裁剪
工具返回会进入上下文，直接决定下一轮的成本和效果。

- 只返回模型决策需要的字段，不要把整张表丟进去。
- 大列表分页并返回 `items` 加 `next_cursor`；超长文本截断并标记，例如 `"...[truncated 1200 chars]"`。
- 错误也结构化：`{ "error": "not_found", "hint": "订单号应为 12 位数字" }`。
- 超大结果存到外部，只回传引用 ID，需要时再查。

工具结果同样是**不可信输入**：第三方 API 返回的文本里可能藏指令，回填前要做清洗或至少用标签包裹并在系统提示中声明。

> 面试视角：工具结果裁剪既是成本优化，也是上下文质量和注入防护问题。
### 与 MCP 的关系
MCP（Model Context Protocol）是工具与资源接入的标准化协议，让同一批工具能被不同应用复用；对模型来说，它最终仍然表现为可调用的工具，底层还是 tool calling。细节在 Agent 模块展开。

> 面试视角：一句话说清"MCP 是工具供给的标准化，不改变调用循环的本质"即可。
### 与传统 API 编排的区别
| 维度 | 传统 API 编排 | 工具调用 |
| --- | --- | --- |
| 谁决定调用哪个 | 开发者写死 | 模型选择 |
| 调用顺序 | 代码固定 | 模型动态决定 |
| 错误处理 | 异常分支 | 回填给模型 + 代码兜底 |
| 可测试性 | 高，路径确定 | 低，需要评测集覆盖 |

生产系统常是混合的：关键路径固定编排，开放分支交给模型；不要为了"Agent 感"把确定性流程改成模型决策。

> 面试视角：能说出"确定性优先，模型只处理不确定的部分"，是成熟的架构判断。
## 工程落地
### 最小工具调用循环
```ts
import OpenAI from "openai";
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const tools: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_order",
      description: "按订单号查询订单状态。仅在用户提供了订单号时调用。",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["order_id"],
        properties: {
          order_id: { type: "string", description: "12 位数字订单号" },
        },
      },
    },
  },
];
const handlers: Record<string, (args: unknown) => Promise<unknown>> = {
  get_order: async (args) => {
    const { order_id } = args as { order_id: string };
    return { order_id, status: "shipped", eta: "2026-11-21" };
  },
};
function trimResult(result: unknown) {
  const text = JSON.stringify(result);
  return text.length > 2000 ? { truncated: true, preview: text.slice(0, 2000) } : result;
}
export async function runAgent(question: string, maxSteps = 6) {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "user", content: question },
  ];
  const seen = new Set<string>();
  for (let step = 0; step < maxSteps; step++) {
    const res = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages,
      tools,
      tool_choice: "auto",
    });
    const msg = res.choices[0].message;
    messages.push(msg);
    if (!msg.tool_calls?.length) return msg.content ?? "";
    for (const call of msg.tool_calls) {
      if (call.type !== "function") continue;
      const key = `${call.function.name}:${call.function.arguments}`;
      let content: string;
      if (seen.has(key)) {
        content = JSON.stringify({ error: "duplicate_call", hint: "该调用已执行，请换策略" });
      } else {
        seen.add(key);
        try {
          const args = JSON.parse(call.function.arguments);
          const handler = handlers[call.function.name];
          content = JSON.stringify(
            handler ? await handler(args) : { error: "unknown_tool" },
          );
        } catch (e) {
          content = JSON.stringify({ error: "invalid_arguments", detail: String(e) });
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content });
    }
  }
  return "已达到最大步数，任务未完成。";
}
```
这段代码刻意省略了参数 schema 校验、鉴权和危险操作确认；生产环境必须补上，尤其是 `handlers` 内部要按当前用户做权限校验。
### 工具执行的护栏清单
- 参数用 zod 再校验一次，不信任模型生成的 JSON。
- 每个工具声明风险级别，写操作走确认流程；调用与结果都写审计日志。
- 单工具超时、并发上限、失败重试策略独立配置。
- 结果裁剪后再回填，避免上下文爆炸。
## 常见误区
1. **误区：工具越多，Agent 能力越强。**
   实际：工具过多会降低选择准确率、占用上下文；常驻工具控制在 20 个以内，更多时先做检索和分组。

2. **误区：工具描述随便写，模型能猜。**
   实际：描述是模型唯一的决策依据，必须写清触发条件、参数含义、返回结构和不适用场景。

3. **误区：模型返回的 tool_calls 可以直接执行。**
   实际：参数要校验、调用要鉴权、写操作要确认；模型可能被注入，也可能生成越权参数。

4. **误区：工具结果越完整越好。**
   实际：大结果会挤爆上下文、增加成本，还可能带入不可信指令；只回填决策所需字段。
## 面试怎么答
- **30 秒版**：工具调用是模型返回 tool_calls、本地执行、再用带 tool_call_id 的 tool 消息回填，循环到模型不再调用为止。关键是三件事：schema 写清触发条件和参数；循环有最大步数和重复检测；危险操作必须人工确认。MCP 只是工具供给的标准化，不改变这个循环。

- **3 分钟版**：先画时序，强调 assistant 的 tool_calls 要原样回填、id 必须对应。再讲 schema 设计：命名、描述、参数粒度、工具数量。然后讲控制：并行只用于无依赖的读操作，循环设步数、时间、token 三重预算，用指纹去重防死循环。安全部分讲风险分级和两阶段确认，明确"模型提议、代码授权、人确认不可逆操作"。最后讲结果裁剪和与传统编排的区别：确定性流程优先写死，模型只处理不确定分支。
## 自测题
<details>
<summary>1. 为什么 tool 消息必须带 tool_call_id？</summary>

模型可能在同一轮发起多个调用，tool_call_id 是结果与调用的唯一关联。缺了它或对不上，模型无法判断哪个结果属于哪个调用，容易把结果张冠李戴，甚至报协议错误。
</details>

<details>
<summary>2. 如何防止工具调用死循环？</summary>

代码层做三件事：对工具名加规范化参数做指纹，重复调用直接返回提示或缓存；设置最大步数、总时间和 token 预算，超限熔断；检测连续多步无新增信息。工具错误要返回具体原因，引导模型换策略，而不是原样重试。
</details>

<details>
<summary>3. 危险操作为什么不能只靠提示词约束？</summary>

模型可能被提示注入诱导，也可能生成越权参数；提示词是软约束，无法作为权限边界。正确做法是工具分级、代码层鉴权、两阶段提交与人工确认、幂等键和审计日志。
</details>

<details>
<summary>4. 工具返回结果太大时怎么处理？</summary>

只返回决策所需字段；列表分页并给 cursor；超长文本截断并标记；超大对象存外部只回传引用 ID；错误结构化返回。同时把工具结果视为不可信输入，防间接注入。
</details>
## 动手任务
**任务**：实现一个只有两个工具的最小助手：`get_weather(city)` 和 `create_reminder(title, time)`。

步骤：

1. 写两个工具的 JSON Schema，描述里写清触发条件和不适用场景。
2. 实现循环：最多 5 步，回填 tool 消息，结束时输出最终回答。
3. 给 `create_reminder` 加人工确认：先返回"待确认"，用户输入 `yes` 后才真正写入内存数组。
4. 加重复调用指纹检测，重复时返回提示；构造单工具、双工具、模型重复调用三个测试。

**验收标准**：

- 3 个测试都能在 5 步内结束，且没有重复执行副作用。
- `create_reminder` 在未确认前不会写入数据。
- 每次调用都有日志，包含 tool_call_id、工具名、参数摘要。
- 能指出一次模型生成的错误参数，并说明代码如何拦住它。
## 下一节
[下一节：上下文工程与记忆](./03-上下文工程与记忆.md)
