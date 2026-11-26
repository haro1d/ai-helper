# 模型 API 与流式输出
> 模块：工程接入 ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：Chat Completions、SSE、messages、重试退避、TTFT

## 先用人话说一遍

1. 调模型就是往一个固定网址发一段"聊天记录"，它回你一段文字。
2. 想让它边想边说，就开"推流"：答案像水龙头一样一点点流回来。
3. 上线真正要操心的不是调通，而是超时怎么算、报错重不重试、流断了怎么接。

这三句分别对应协议、流式、可靠性，下面逐个拆。

## 一句话答案

多数模型服务都提供 OpenAI 兼容的 Chat Completions 协议：用 messages 数组表达多轮对话，用参数控制采样，用 SSE 流式返回增量。工程上真正难的不是调通，而是超时分层、重试分类、多供应商适配，以及流断之后的恢复。

## 面试官为什么问这个

- 这是 AI 应用最基础的一层。能说清 messages 的角色、参数含义、SSE 分帧，说明你不是只会调封装好的 SDK。
- 流式牵扯"感知延迟"和"断流恢复"两个真实体验问题，是很好的系统设计题。
- 多供应商抽象、重试与幂等，考察通用后端能力能不能迁移到 AI 场景。

## 机制拆解

### 一、协议：本质就是一个 messages 数组

主流供应商大多提供 `POST /v1/chat/completions` 兼容接口，请求体核心就是 `messages` 数组。

这张表回答：四种角色分别由谁写、用来干什么。

| 角色 | 作用 | 谁生成 | 注意 |
| --- | --- | --- | --- |
| `system` | 全局规则、身份、安全策略 | 开发者 | 部分新模型改用 `developer` 角色，语义相同 |
| `user` | 本次用户输入 | 用户 | 不可信，要防注入 |
| `assistant` | 模型历史回复 | 模型 | 多轮必须回填，否则模型没有上下文 |
| `tool` | 工具执行结果 | 本地代码 | 必须带 `tool_call_id`，对上某次调用 |

`content` 既可以是字符串，也可以是内容块数组（文本、图片等），多模态输入走数组。各家差异主要在：支不支持 `developer` 角色、`response_format`、`seed`、并行工具调用；输出上限叫 `max_tokens` 还是 `max_completion_tokens`；system 提示的权重也不同。

> 面试视角：能顺口说出"tool 消息必须带 tool_call_id"，说明你真写过工具调用循环。

### 二、参数：别把它当玄学

这张表回答：每个参数动的是什么、什么时候该动。

| 参数 | 作用 | 常用取值 | 取舍 |
| --- | --- | --- | --- |
| `temperature` | 采样随机性 | 抽取 0~0.3，创作 0.7~1 | 越低越稳，但可能重复、呆板 |
| `top_p` | 核采样范围 | 0.9~1 | 一般只调 `temperature` 或 `top_p` 之一 |
| `max_tokens` | 输出上限 | 按任务设 | 太小会截断，太大只是抬高预算上限 |
| `stop` | 停止序列 | 少数场景 | 各家支持不一致，优先用结构化输出 |
| `seed` | 尽力复现 | 评测时固定 | 不保证一致，模型版本一变就失效 |
| `frequency_penalty` | 降低重复 | 0~0.5 | 过高会让表达不自然 |

经验值：分类、抽取、结构化输出用 0~0.2；头脑风暴 0.8~1；代码生成 0.2~0.5。没有绝对最优，要在自己的评测集上验证。

> 面试视角：temperature 不是"创造力开关"，它改变的是采样分布的平坦程度。

### 三、流式：SSE 到底流的是什么

流式响应的 `Content-Type` 是 `text/event-stream`，用的是 SSE（Server-Sent Events，服务器持续往客户端写文本的简单协议）。规矩就两条：每个事件以 `data:` 开头，以**空行**结束。

```text
data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}

data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}

data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}

data: {"id":"chatcmpl-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]
```

四个要点：

- `delta` 是增量不是全量，客户端得自己拼。
- 结束标志有两个：`finish_reason` 非空，以及 `data: [DONE]`。有些供应商只给一个，代码要都接住。
- 工具调用时，`delta.tool_calls` 按 `index` 分片，`function.arguments` 是一段段字符串，必须**累积完再统一 `JSON.parse`**。
- token 用量默认不返回，要显式开（如 `stream_options: { include_usage: true }`），通常在最后一个 chunk 给出。

> 面试视角：SSE 的分片边界和业务数据边界无关，这是流式解析所有坑的根源。

### 四、手撕一个 SSE 解析器

```ts
export async function* streamChat(
  body: Record<string, unknown>,
  opts: { baseURL: string; apiKey: string; signal: AbortSignal },
): AsyncGenerator<string> {
  const res = await fetch(`${opts.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify({ ...body, stream: true }),
    signal: opts.signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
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
        const delta = JSON.parse(payload).choices?.[0]?.delta?.content;
        if (delta) yield delta;
      }
    }
  }
}
```

四个坑，按踩到概率排序：

- `TextDecoder` 必须带 `{ stream: true }`，否则多字节汉字会被切成乱码。
- 必须处理 `\r\n`，不同代理和供应商的换行不一致。
- 调用方要能用 `AbortController` 取消；用户关页面就及时断开，别继续计费。
- 网络异常可能在 `reader.read()` 里抛出，要和外层重试逻辑配合。

### 五、超时与重试：该放弃时才放弃

超时要分三层，别用一个总超时糊过去。

这张表回答：三段等待各该给多少时间。

| 超时 | 含义 | 典型值（经验值） |
| --- | --- | --- |
| 连接超时 | 建立 TCP/TLS 连接 | 3~5 秒 |
| 首 token 超时 | 请求发出到第一个 delta | 10~30 秒 |
| 总超时 | 整个请求完成 | 60~300 秒，按任务调 |

重试原则一句话：**只重试下次可能成功的错误**。

- 可以重试：429 限流、5xx、网络中断、超时。
- 不要重试：400/401/403/404/422，重试多少次都一样，只多烧钱。
- 退避加抖动：`delay = min(cap, base * 2^attempt) * (0.5 + random() * 0.5)`。
- 尊重 `Retry-After`（429 常见），重试要有次数上限和总时间预算。

幂等性也要提一句：Chat Completions 通常没有业务副作用，重试相对安全但会重复计费；支持幂等键就带上。真正的副作用在工具层，重试前先确认上一次调用没执行过（按调用 ID 去重）。

> 面试视角：重试的边界是"这个操作重放一次是否安全"，不是"这个错误看起来能不能修"。

### 六、错误分类：先分清是谁的锅

这张表回答：拿到一个错误码，该修代码、该退避、还是该换供应商。

| 状态或类型 | 含义 | 是否重试 | 处理 |
| --- | --- | --- | --- |
| 400 | 参数错误、schema 不合法 | 否 | 修代码，记录请求体 |
| 401 / 403 | 密钥无效或无权限 | 否 | 查配置，告警 |
| 404 | 模型名不存在 | 否 | 核对模型清单 |
| 413 | 上下文过长 | 否 | 截断、摘要，或换长上下文模型 |
| 422 | 语义校验失败 | 否 | 修参数 |
| 429 | 限流或配额 | 是 | 退避，读 Retry-After |
| 500 / 502 / 503 / 504 | 服务端或网关错误 | 是 | 退避重试，必要时切供应商 |
| 529 | 过载（部分供应商） | 是 | 退避，降级小模型 |
| 网络中断 / 超时 | 连接层问题 | 是 | 重试；流式场景考虑续写 |
| `finish_reason: "length"` | 输出被截断 | 视情况 | 提高上限或缩短任务 |
| `finish_reason: "content_filter"` | 内容被拦截 | 否 | 走安全兜底话术 |

分类口诀：客户端错、服务端错、网络错、内容策略错。归好类，处理策略自然就出来了。

### 七、多供应商抽象：把差异关进一层里

别在业务代码里直接写某家 SDK，抽一层接口，把差异收敛掉。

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

适配器负责四件事：参数名映射（`max_tokens` 与 `max_completion_tokens`）、错误归一化、能力探测（strict schema、并行工具调用）、重试策略。业务层只依赖接口，换供应商时改配置而不是改代码。

> 面试视角：抽象层的价值不是"支持多供应商"这个名头，而是把各家差异变成显式的 capability。

### 八、TTFT 与总延迟：两件不同的事

- 首 token 延迟（TTFT，从发请求到看见第一个字）≈ 排队时间 + 预填充（prefill，模型并行读完你整段输入的阶段）。
- 总延迟 ≈ TTFT + 输出 token 数 ÷ 每秒输出 token 数。
- 流式**不降低总延迟**，它降低的是用户感知到的等待：先看到字，心理上就觉得快。
- 经验值：小模型的 TTFT 在数百毫秒级，大模型在秒级；输出速度大致每秒几十 token。

优化顺序通常是：缩短输入、换更快的模型、并行化、流式展示，最后才是调参。

> 面试视角：能区分"真实延迟"和"感知延迟"，说明你理解流式的产品价值。

### 术语速查

这张表回答：读完后忘了哪个词，回来查一眼。

| 术语 | 一句话解释 |
| --- | --- |
| Chat Completions | 主流对话接口的事实标准，请求体是 messages 数组 |
| messages | 按角色记录对话的数组，模型据此理解上下文 |
| SSE | 服务器持续推送文本片段的一种简单协议，每条以 `data:` 开头 |
| delta | 本次新增的片段，需要客户端自己拼接 |
| `[DONE]` | 部分供应商的流结束标记，另一个标记是 `finish_reason` |
| TTFT | 从发请求到收到第一个 token 的时间 |
| prefill | 模型一次性并行读完整个输入的阶段 |
| 指数退避 | 每次重试等待翻倍，加随机抖动避免所有实例齐步走 |
| 幂等键 | 让同一个请求重发多次也只生效一次的标识 |

## 工程落地

### 流断了怎么办

这是本节最值得准备的开放题。先判断断在哪：

1. **一个 delta 都没收到**：按普通请求重试，注意退避。
2. **收到一半后断开**：三种处理，按成本与体验取舍。
   - 整体重试、UI 用新结果替换：简单，但重复计费、内容可能接不上。
   - 续写：把已生成文本当作 assistant 历史，要求"接着写"。不是所有模型都支持任意前缀续写。
   - 保留半成品，给"继续生成"按钮由用户触发：体验可控，成本最低。
3. **工具调用断在半截**：参数 JSON 是残的，不能执行，应丢弃这次调用重新请求。
4. **结构化输出断在半截**：不入库、不解析，等完整后统一校验。

工程上再补四条：记录 `request_id` 方便对账；断线时给前端发明确的 `error` 事件，别静默挂起；前端有"生成中"状态和超时兜底；关键业务落一份草稿，断了能恢复。

## 常见误区

- 误区：流式就是每个 chunk 直接 `JSON.parse` → 实际：chunk 是 SSE 帧，帧内才是 JSON，JSON 还可能被切在多个 delta 里。
- 误区：重试次数越多越可靠 → 实际：4xx 重试毫无意义，无限重试只会放大成本和延迟。
- 误区：流式能降低总耗时 → 实际：总耗时基本不变，改善的是首屏感知。
- 误区：`seed` 固定就能完全复现 → 实际：它只是尽力而为，版本、硬件、并发都会让结果漂移。
- 误区：一套 SDK 能无缝切换所有供应商 → 实际：参数名、错误码、工具细节、结束标志都有差异。

## 面试怎么答

- **30 秒版（口语）**：接入层就是往一个兼容接口发 messages，四种角色，工具结果必须带 tool_call_id 对回去。流式走 SSE，一块一块 delta 回来，得自己拼，结束可能靠 finish_reason 也可能靠 [DONE]，两个都得认。工程上做三层超时，只对 429、5xx、网络错误退避重试，用适配层把各家差异挡在外面。流断了先看断在哪，再决定重试、续写还是让用户点继续。

- **3 分钟版（分四层，每层先人话再细节）**：
  1. 协议：就是一问一答的聊天记录，按角色分了 system、user、assistant、tool。细节是 tool 消息必须靠 tool_call_id 对上调用，多轮要把 assistant 历史回填。
  2. 数据流：流式不是模型想一句发一句，而是服务端把增量塞进 SSE 帧。细节是 delta 要累积、工具参数要拼完再解析、多字节汉字要按流解码。
  3. 可靠性：把等待拆成连接、首字、总时长三段，把错误分成客户端、服务端、网络、内容四类。只重试可能恢复的，退避加抖动，并设总预算。
  4. 体验：TTFT 和总延迟是两件事，流式只改善观感。断流按"没开始、进行中、工具半截"分别处理，半成品不执行也不入库。

## 自测题

**1. SSE 流式响应里，`delta` 和最终消息有什么区别？**

<details><summary>看答案</summary>

先给结论：`delta` 是"这一口"，最终消息是"整瓶水"，客户端不拼就永远是碎片。
- `delta.content` 只包含本次新增字符，`delta.tool_calls` 也只带本次新增的参数片段。
- 工具参数要按 `index` 累积成字符串，拼完整再 `JSON.parse`，否则一定解析失败。
- 结束可能由 `finish_reason` 标记，也可能由 `data: [DONE]` 标记，各家给的不一样。
- 用量默认不返回，开了 `include_usage` 也通常在最后一个 chunk 才出现。
验收：把"帧结束"和"流结束"当成两个独立状态，谁先到都能正确收尾。

</details>

**2. 哪些错误应该重试，哪些不应该？**

<details><summary>看答案</summary>

先给结论：只重试"下次可能成功"的，其他重试都是在交学费。
- 该重试：429、500/502/503/504、529、网络中断、超时。
- 不该重试：400、401、403、404、413、422，以及 `content_filter` 拦截。
- 429 要读 `Retry-After`，退避要加随机抖动，避免所有实例同时打过去。
- 重试必须有次数上限和总时间预算，否则故障时成本会被放大好几倍。
验收：在重试入口按状态码分流，4xx（除 429）直接抛出不进重试分支。

</details>

**3. 流式输出到一半断开了，你会怎么处理？**

<details><summary>看答案</summary>

先给结论：按"断点位置"分三种处理，不能一断了之。
- 一个 delta 都没有：等同普通请求失败，直接退避重试。
- 已有一半内容：整体重试替换、拿已生成文本请求续写、或保留半成品加"继续生成"。
- 工具调用断在半截：参数不完整，这次调用作废，绝不能拿残缺 JSON 去执行。
- 结构化输出断在半截：不入库、不解析，等完整结果统一校验。
验收：断流时记录 `request_id` 和已生成 token 数，再按分支处理并同步前端状态。

</details>

**4. TTFT 和总延迟分别受什么影响？**

<details><summary>看答案</summary>

先给结论：TTFT 卡在"开始之前"，总延迟卡在"开始之后"，流式只优化观感。
- TTFT ≈ 排队 + prefill 时间，输入越长、模型越大、负载越高，首字越慢。
- 总延迟 ≈ TTFT + 输出 token 数 ÷ 输出速度，输出越长线性增长。
- 批处理能提高整体吞吐，但不改变单个请求内部的串行生成。
- 流式让用户提前看到字，感知变快，实际总耗时基本不变。
验收：线上把 TTFT 和总耗时分开打点，先判断是首字慢还是吐字慢，再决定优化方向。

</details>

## 动手任务

**任务：不用 SDK，用 Node 的 `fetch` 写一个流式聊天客户端（约 40 分钟）**

1. 用 `fetch` 调任意 OpenAI 兼容接口，开 `stream: true`。
2. 自己实现 SSE 帧解析，正确处理 `\r\n`、`[DONE]`、多字节中文。
3. 用 `AbortController` 做 30 秒首 token 超时，超时后打印已收到的内容。
4. 加一层重试：只对 429/5xx/网络错误重试，最多 3 次，指数退避加抖动。
5. 终端实时打印每个 delta，并记录 TTFT 与总耗时。

**验收标准**：

- 中文不出现乱码，拼接结果和一次性返回一致。
- 故意设一个不存在的 baseURL，能触发重试并最终给出明确错误。
- 打印出的 TTFT 与总耗时明显不同。
- 代码里没有对 400 类错误做重试。

## 下一节

[下一节：Function Call 与工具调用](./02-FunctionCall与工具调用.md)
