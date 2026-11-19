# 模型 API 与流式输出
> 模块：工程接入 ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：Chat Completions、SSE、messages、重试退避、TTFT
## 一句话答案
绝大多数模型服务提供 OpenAI 兼容的 Chat Completions 协议：用 messages 数组表达多轮对话，用参数控制采样，用 SSE 流式返回增量；工程上真正难的不是调通，而是超时、重试、错误分类、多供应商兼容，以及流断了的恢复策略。
## 面试官为什么问这个
- 这是 AI 应用最基础的一层。能说清 messages 的角色、参数含义、SSE 分帧格式，说明你不是只会调封装好的 SDK。
- 流式输出涉及"感知延迟"和"断流恢复"两个真实体验问题，是很好的系统设计题。
- 多供应商抽象、重试与幂等，考察的是通用后端工程能力在 AI 场景下的迁移。
## 机制拆解
### OpenAI 兼容协议与 messages 结构
主流供应商大多提供 `POST /v1/chat/completions` 兼容接口，请求体核心是 `messages` 数组。

| 角色 | 作用 | 谁生成 | 注意 |
| --- | --- | --- | --- |
| `system` | 全局规则、身份、安全策略 | 开发者 | 部分新模型用 `developer` 角色替代，语义相同 |
| `user` | 本次用户输入 | 用户 | 不可信，需防注入 |
| `assistant` | 模型历史回复 | 模型 | 多轮对话必须回填，否则模型没有上下文 |
| `tool` | 工具执行结果 | 本地代码 | 必须带 `tool_call_id` 对应某次调用 |

`content` 既可以是字符串，也可以是内容块数组（文本、图片等），多模态输入走数组形式。不同供应商的差异主要在：

- 是否支持 `developer` 角色、`response_format`、`seed`、并行工具调用。
- 输出长度参数是 `max_tokens` 还是 `max_completion_tokens`。
- system 提示的权重与合并方式不同。

> 面试视角：能说出"tool 消息必须带 tool_call_id"，说明你真的写过工具调用循环。
### 关键参数与取舍
| 参数 | 作用 | 常用取值 | 取舍 |
| --- | --- | --- | --- |
| `temperature` | 采样随机性 | 0~0.3 抽取，0.7~1 创作 | 越低越稳定，但可能重复、缺乏多样性 |
| `top_p` | 核采样范围 | 0.9~1 | 通常只调 temperature 或 top_p 之一 |
| `max_tokens` | 输出上限 | 按任务设 | 设太小会截断，设太大会浪费预算上限 |
| `stop` | 停止序列 | 少数场景 | 供应商支持不一致，优先用结构化输出 |
| `seed` | 尽力复现 | 评测时固定 | 不保证完全一致，模型版本变化即失效 |
| `frequency_penalty` | 降低重复 | 0~0.5 | 过高会让表达不自然 |

经验值：分类、抽取、结构化输出用 `temperature` 0~0.2；头脑风暴用 0.8~1；代码生成常用 0.2~0.5。参数没有绝对最优，要在自己的评测集上验证。

> 面试视角：temperature 不是"创造力开关"，它改变的是采样分布的平坦程度。
### 流式返回的数据格式
流式响应的 `Content-Type` 是 `text/event-stream`，采用 Server-Sent Events（SSE）分帧：每个事件以 `data:` 开头，以空行结束。
```
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}
data: [DONE]
```
要点：

- `delta` 是增量，不是全量；要自己拼接。
- 结束标志有两个：`finish_reason` 非空，以及 `data: [DONE]`。不同供应商可能只给其中一个，代码要都兼容。
- 工具调用时，`delta.tool_calls` 按 `index` 分片，`function.arguments` 是一段段字符串，必须累积后统一 `JSON.parse`。
- token 用量默认不返回，需要显式开启（如 `stream_options: { include_usage: true }`），且通常在最后一个 chunk 给出。

> 面试视角：SSE 分片边界和业务数据边界无关，这是流式解析所有坑的根源。
### Node 侧用 fetch 解析 SSE
```ts
type ChatBody = Record<string, unknown>;
export async function* streamChat(
  body: ChatBody,
  opts: { baseURL: string; apiKey: string; signal: AbortSignal },
): AsyncGenerator<string> {
  const res = await fetch(`${opts.baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.apiKey}`,
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal: opts.signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  if (!res.body) throw new Error("response body is empty");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of frame.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return;
        const json = JSON.parse(payload);
        const delta: string | undefined = json.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      }
    }
  }
}
```
注意事项：

- `TextDecoder` 必须用 `{ stream: true }`，否则多字节汉字会被截断成乱码。
- 必须处理 `\r\n`，不同代理和供应商的换行不一致。
- 调用方要能用 `AbortController` 取消；用户关页面时及时断开，避免继续计费。
- 网络层异常可能在 `reader.read()` 里抛出，要和外层重试逻辑配合。
### 超时、重试与指数退避
超时要分三层，而不是一个总超时：

| 超时 | 含义 | 典型值（经验值） |
| --- | --- | --- |
| 连接超时 | 建立 TCP/TLS | 3~5 秒 |
| 首 token 超时 | 请求发出到第一个 delta | 10~30 秒 |
| 总超时 | 整个请求完成 | 60~300 秒，按任务调整 |

重试原则：

- 只重试**可恢复错误**：429 限流、5xx、网络中断、超时。
- 不重试 400/401/403/404/422，这些重试多少次都一样，只会浪费钱。
- 指数退避加随机抖动：`delay = min(cap, base * 2^attempt) * (0.5 + random() * 0.5)`。
- 尊重 `Retry-After` 响应头（429 常见）。
- 重试要有次数上限和总时间预算。

幂等性：

- Chat Completions 本身通常不产生业务副作用，重试相对安全，但会重复计费。
- 如果供应商支持幂等键（idempotency key），带上它可避免重复扣费。
- 真正的副作用在工具执行层：重试模型请求前，要确认之前的工具调用没有已经执行（用调用 ID 去重）。

> 面试视角：重试的边界是"这个操作重放一次是否安全"，不是"这个错误看起来能不能修"。
### 错误分类与处理
| 状态或类型 | 含义 | 是否重试 | 处理 |
| --- | --- | --- | --- |
| 400 | 参数错误、schema 不合法 | 否 | 修代码，记录请求体 |
| 401 / 403 | 密钥无效或无权限 | 否 | 检查配置，告警 |
| 404 | 模型名不存在 | 否 | 核对模型清单 |
| 413 | 上下文过长 | 否 | 截断、摘要或换长上下文模型 |
| 422 | 语义校验失败 | 否 | 修参数 |
| 429 | 限流或配额 | 是 | 退避，读 Retry-After |
| 500 / 502 / 503 / 504 | 服务端或网关错误 | 是 | 退避重试，必要时切供应商 |
| 529 | 过载（部分供应商） | 是 | 退避，降级小模型 |
| 网络中断 / 超时 | 连接层问题 | 是 | 重试；流式场景考虑续写 |
| `finish_reason: "length"` | 输出被截断 | 视情况 | 提高上限或缩短任务 |
| `finish_reason: "content_filter"` | 内容被拦截 | 否 | 走安全兜底话术 |

> 面试视角：把错误分成"客户端错、服务端错、网络错、内容策略错"，处理策略自然就出来了。
### 多供应商抽象层
不要在业务代码里直接写某家 SDK。抽象一层，把差异收敛掉：
```ts
export interface ChatRequest {
  messages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string; tool_call_id?: string }>;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
}
export interface ChatProvider {
  name: string;
  chat(req: ChatRequest): Promise<{ text: string; usage?: { input: number; output: number } }>;
  stream(req: ChatRequest, signal: AbortSignal): AsyncGenerator<string>;
}
```
适配器负责：参数名映射（`max_tokens` 与 `max_completion_tokens`）、错误归一化、能力探测（是否支持 strict schema、并行工具调用）、重试策略。业务层只依赖接口，切换供应商时改配置而不是改业务代码。

> 面试视角：抽象层的价值不是"支持多供应商"这个名头，而是把各家的行为差异变成显式的 capability。
### TTFT 与总延迟
- 首 token 延迟（Time To First Token, TTFT）≈ 排队时间 + 预填充（prefill）时间，主要受输入长度、模型大小、服务负载影响。
- 总延迟 ≈ TTFT + 输出 token 数 / 每秒输出 token 数。
- 流式**不降低总延迟**，它降低的是用户感知到的等待：先看到字，心理上更快。
- 经验值：小模型 TTFT 可能在数百毫秒级，大模型在秒级；输出速度大致在每秒几十 token 的量级，随模型和服务波动很大。

优化顺序通常是：缩短输入（RAG 精准召回）、换更快的模型、并行化、流式展示，最后才是调参数。

> 面试视角：能区分"真实延迟"和"感知延迟"，说明你理解流式的产品价值。
## 工程落地
### 流中断了怎么办
这是本节最值得准备的开放题。先判断断在哪：

1. **没有任何 delta**：直接按普通请求重试，注意退避。
2. **有部分 delta 后断开**：用户已经看到了一半。三种处理：
   - 重试整个请求，UI 用新结果替换（简单，但重复计费、可能内容不一致）。
   - 从已有文本续写：把已生成内容作为 assistant 历史，要求"接着写"。并非所有模型都支持任意前缀续写，效果需要验证。
   - 保留半成品，提供"继续生成"按钮，由用户触发。体验可控，成本最低。
3. **工具调用流中断**：参数 JSON 不完整，不能执行；应丢弃这次调用，重新请求或提示用户重试。
4. **结构化输出流中断**：半成品不能入库，等完整后统一校验。

工程上还要：

- 记录 `request_id`，方便和供应商对账、排查。
- 服务端做断线检测，向前端发送明确的事件（如 `error`），不要静默挂起。
- 前端设置"生成中"状态和超时兜底，避免用户无限等待。
- 对关键业务，落一份"生成中"草稿，断线后可恢复。
## 常见误区
1. **误区：流式就是每个 chunk 直接 `JSON.parse`。**
   实际：chunk 是 SSE 帧，帧内才是 JSON；而且 JSON 本身可能被切分在多个 delta 里（尤其是 tool arguments）。

2. **误区：重试次数越多越可靠。**
   实际：4xx 重试没有意义；无限重试会放大成本和延迟，必须设上限和总预算。

3. **误区：流式会降低总耗时。**
   实际：总耗时基本不变，流式改善的是首屏感知；真正的延迟优化要靠缩短输入、换模型、并行。

4. **误区：`seed` 固定就能完全复现。**
   实际：`seed` 是尽力而为，模型版本、后端硬件、并发都可能改变结果，不能作为严格复现手段。

5. **误区：一套 SDK 调用可以无缝切换所有供应商。**
   实际：兼容协议只覆盖主路径，参数名、错误码、工具调用细节、流式结束标志都有差异，需要适配层。
## 面试怎么答
- **30 秒版**：接入层核心是 Chat Completions 协议，messages 分 system、user、assistant、tool，工具结果必须带 tool_call_id。流式用 SSE，`data:` 帧加空行，末尾可能有 `[DONE]`，增量要自己拼。工程上做三层超时、只对 429/5xx/网络错误做指数退避重试，用适配层收敛多供应商差异。流式中断时保留半成品，按场景选择重试、续写或让用户手动继续。

- **3 分钟版**：先说协议和数据流，再讲工程边界。协议部分强调 messages 的角色语义和流式 delta。工程部分讲超时分层、重试分类、幂等与副作用边界。然后回答断流：先分清是没开始、生成到一半、还是工具调用不完整；分别对应重试、续写或保留半成品，工具调用和结构化输出不能拿半成品执行。最后点一句延迟：TTFT 和总延迟是两件事，流式优化感知，真正降延迟靠缩短输入和模型路由。
## 自测题
<details>
<summary>1. SSE 流式响应中，`delta` 和最终消息有什么区别？</summary>

`delta` 是增量片段，内容、工具参数都只包含本次新增部分，需要客户端累积；最终消息是完整结果。结束可能由 `finish_reason` 或 `data: [DONE]` 标记，不同供应商不一致，代码要兼容两者。
</details>

<details>
<summary>2. 哪些错误应该重试，哪些不应该？</summary>

应重试：429、500、502、503、504、529、网络中断、超时。不应重试：400、401、403、404、413、422，以及 `content_filter`。重试要指数退避加抖动、尊重 Retry-After、设次数和总时间上限。
</details>

<details>
<summary>3. 流式输出到一半断开了，你会怎么处理？</summary>

先判断断点：没有 delta 就普通重试；有部分内容可保留半成品并提供继续生成，或把已生成内容作为 assistant 历史请求续写，或整体重试替换。工具调用参数不完整时不能执行，结构化输出半成品不能入库。同时记录 request_id、给前端明确错误事件、关键业务落草稿。
</details>

<details>
<summary>4. TTFT 和总延迟分别受什么影响？</summary>

TTFT 主要受排队、输入长度（prefill）和模型大小影响；总延迟等于 TTFT 加输出 token 数除以输出速度。流式只改善感知延迟，不改变总延迟。降延迟优先缩短输入、换快模型、并行化。
</details>
## 动手任务
**任务**：不借助 SDK，用 Node 的 `fetch` 写一个流式聊天客户端。

步骤：

1. 用 `fetch` 调用任意 OpenAI 兼容接口，开启 `stream: true`。
2. 实现 SSE 帧解析，正确处理 `\r\n`、`[DONE]`、多字节中文。
3. 用 `AbortController` 实现 30 秒首 token 超时，超时后打印已收到的内容。
4. 加一个重试包装：仅对 429/5xx/网络错误重试，最多 3 次，指数退避加抖动。
5. 在终端实时打印每个 delta，并记录 TTFT 与总耗时。

**验收标准**：

- 中文不出现乱码，输出与一次性返回的结果一致。
- 手动断网或设一个不存在的 baseURL 时，能触发重试并最终给出明确错误。
- 打印出 TTFT 与总耗时，两者有明显差异。
- 代码中没有对 400 类错误做重试。
## 下一节
[下一节：Function Call 与工具调用](./02-FunctionCall与工具调用.md)
