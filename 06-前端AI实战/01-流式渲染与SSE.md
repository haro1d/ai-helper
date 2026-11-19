# 流式渲染与 SSE：把 Token 稳定地送到用户眼前

> 模块：前端 AI 实战 ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：SSE、ReadableStream、增量解析、AbortController、首 Token 延迟

## 一句话答案

大模型的首字延迟（Time To First Token, TTFT）通常在 0.5–2 秒量级，流式输出把"等整段答案"变成"等第一个字"；前端要做的是用 `fetch` + `ReadableStream` 手写增量解析器，按帧批量更新 UI，支持中断与续写，并确保链路中间没有任何一层在缓冲数据。

## 面试官为什么问这个

1. 对 HTTP 分块传输、流（stream）语义的真实理解，而不是"调过 SDK"；
2. 对编码细节的敏感度：chunk 边界任意切、UTF-8 多字节被截断、`\r\n` 与 `\n` 混用；
3. 对渲染性能的判断：为什么不能每来一个 token 就 `setState`；
4. 对线上部署的理解：本地能流、上了 Nginx 就不流了，这类问题只有做过才答得出。

## 机制拆解

### 三种"实时"方案怎么选

| 维度 | EventSource | fetch + ReadableStream | WebSocket |
| --- | --- | --- | --- |
| 请求方法 | 只能 GET | 任意（POST + JSON body） | 握手后自定义协议 |
| 自定义 Header | 不支持（仅 cookie） | 支持 `Authorization` | 握手时可带 |
| 服务端实现 | 简单，纯 HTTP | 简单，纯 HTTP | 需 WS 服务、心跳、连接管理 |
| 自动重连 | 浏览器内置（`retry:` + Last-Event-ID） | 需自己写 | 需自己写 |
| 代理/CDN 兼容 | 一般 | 一般（取决于缓冲配置） | 较差（部分网关不支持 upgrade） |
| 适合场景 | 公开的只读推送 | LLM 对话（主流） | 语音、协同编辑、双向实时 |

结论：绝大多数 OpenAI 兼容接口是 `POST /v1/chat/completions` + JSON body + `Authorization` 头，`EventSource` 根本发不出去，所以生产几乎都用 `fetch` 读流。`EventSource` 只适合"带 cookie 鉴权的 GET 订阅"，比如通知中心。

> 面试视角：说得出"EventSource 不能 POST、不能带自定义 header，所以聊天场景用 fetch 读流"，就已经超过一半候选人。

### SSE 协议格式：它比你想的简单

SSE（Server-Sent Events）本质是 `Content-Type: text/event-stream` 的纯文本长响应，按行解析，空行表示一个事件结束：

```text
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache

: ping                      ← 以冒号开头是注释，常用来做心跳

event: message              ← 可选，事件类型
id: 42                      ← 可选，用于 Last-Event-ID 续传
retry: 3000                 ← 可选，重连间隔毫秒
data: {"delta":"你"}        ← 可以有多个 data 行，拼接时用 \n
data: {"delta":"好"}

data: [DONE]                ← OpenAI 兼容的结束哨兵，不是协议标准
```

- 一个事件可以有**多行 `data:`**，客户端要用 `\n` 拼起来；直接取第一行会在某些服务端实现上丢内容。
- 空行才是事件边界，`\n` 只是行边界。所以"按行 split 然后逐行处理"是不够的，要按 `\n\n` 切。
- `[DONE]` 是 OpenAI/Anthropic 等厂商的约定，不是 SSE 标准；有的网关会把它改写成 JSON，有的直接断开连接，这两种都要容错。

### 增量解析：真正的难点是"半行"

TCP / HTTP 的 chunk 边界是任意的。你调用一次 `reader.read()` 拿到的 `Uint8Array` 可能：

```text
chunk1: data: {"choi
chunk2: ces":[{"delta":{"content":"你"}}]}\n\ndata: {"choi
chunk3: ces":[{"delta":{"content":"好"}}]}\n\n
```

甚至一个中文字符（UTF-8 占 3 字节）被切成 `E4 BD` | `A0`。要处理两层：

1. **字节层**：用 `new TextDecoder('utf-8')` 并调用 `decode(chunk, { stream: true })`，它会把不完整的字节序列留在内部缓冲区，下次拼上再解码。忘了 `stream: true` 会得到替换字符 `�`。
2. **事件层**：维护一个字符串 `buffer`，每次追加新解码的文本，然后循环找 `\n\n`（或 `\r\n\r\n`）切出完整事件，剩下的半截留在 buffer 里等下一个 chunk。

### 增量更新 UI：按帧合并，而不是按 token

一个快模型每秒能吐 50–150 个 token。每个 token 都触发一次响应式更新 + Markdown 重渲染，主线程会直接饱和。正确做法是"生产者-消费者"降频（rAF 或 30–60ms 时间片）：

```text
SSE 回调（高频） → 写入 pending 字符串（不触发渲染）
requestAnimationFrame（约 60fps）→ 把 pending flush 成一次赋值
```

### 中断、续写与重连

- **中断**：`AbortController` 的 signal 传给 `fetch`，`abort()` 之后 `reader.read()` 会抛 `AbortError`。注意两点：已经收到的内容要保留（用户要看到"我停在哪里"）；`AbortError` 不是错误，不要弹红色 toast。
- **服务端是否停止**：断开连接只保证客户端不再收数据，服务端是否立刻停止推理取决于实现。主流厂商会在检测到连接断开后终止生成，但计费可能已按已生成 token 结算。要严格控成本，需要服务端在 `req.on('close')` 里主动 `abort` 上游请求。
- **继续生成**：两种做法——(a) 把已生成内容作为最后一条 `assistant` 消息回传并追加"继续"的用户指令（通用，但会重复开头几个字）；(b) 用 assistant prefill（Anthropic 的 `messages` 末尾允许 assistant 角色，OpenAI 不支持），让模型从截断处接着写。
- **断线重连**：`fetch` 流没有内置重连。要么在 UI 上提供"重试"，要么用上游的 stream id / `Last-Event-ID` 去服务端做"从第 N 个 token 续传"。后者需要服务端把生成结果落库或放入 Redis，成本不低，多数产品只做到"重新生成"。

### 首 Token 延迟（TTFT）的优化顺序

| 手段 | 典型收益 | 代价 |
| --- | --- | --- |
| 换更快的模型 / 减少 prompt 长度 | 数百毫秒到秒级 | 质量下降 |
| 服务端不做多余 await、立刻 flush 第一个 SSE 事件 | 100–500ms | 需要改造现有 handler |
| 关闭网关/代理缓冲 | 可能从"不流"变成"流" | 配置改动 |
| 前端先渲染骨架和光标 | 感知上的 0ms | 无 |
| 首 token 前不加载 Markdown/高亮库（动态 import） | 50–200ms | 代码拆分 |

注意最后一条：如果 `marked` + `shiki` 在首屏同步加载，几百 KB 的解析会直接把首字推到 1 秒之后。做法是正文先以纯文本显示，渲染器 `await import()` 完成后再接管。

**与 WebSocket 的取舍**：SSE 是单向的（服务端 → 客户端），复用 HTTP/1.1 或 HTTP/2 连接，对代理、CDN、鉴权中间件都友好，`EventSource` 还自带重连；WebSocket 是双向的，但要自己处理心跳、重连、消息分片、鉴权续期，且不少企业网关默认不允许 `Upgrade`。LLM 对话本质是"一问一答的长响应"，SSE 的形态完全匹配，没必要上 WS。真正需要 WS 的是语音实时对话、多人协同这类双向高频场景。

### 为什么线上"不流式"：缓冲排查清单

1. **Nginx**：默认 `proxy_buffering on` 会攒满 buffer 再发。两种解法——对 SSE 路由关掉 `proxy_buffering off;`，或由上游响应头带 `X-Accel-Buffering: no`（后者更通用，不需要改 Nginx）。
2. **CDN / 云网关**：Cloudflare、API Gateway、ALB 对"响应体持续输出"的支持不一，有的会压缩或攒包。确认 `Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`。
3. **Node 中间件**：`compression` 中间件默认会缓冲，因为 gzip 需要攒数据。要么排除该路由（`compression({ filter })`），要么确保每写一次就 `res.flush()`。
4. **Serverless 超时**：Vercel/Netlify 的流式响应受函数最大执行时长限制（免费/低档通常 10–60 秒量级，视平台与套餐），长回答会被硬截断。做法是改用流式平台（如 edge runtime）或自建 Node 服务。
5. **HTTP/2 与 gzip**：HTTP/2 多路复用本身没问题；gzip 也不会"破坏"流式，只要每一块都 flush。真正的问题是中间层攒包，而不是压缩算法本身。

> 面试视角：被问"上线后不流式怎么办"，能报出"Nginx proxy_buffering / X-Accel-Buffering / CDN / compression 中间件 / Serverless 超时"这条排查链，说明你真部署过。

## 工程落地

### 一个可用的 `streamChat()`

```ts
export async function streamChat(o: {
  url: string; body: unknown; signal?: AbortSignal
  onDelta: (delta: string, full: string) => void
  onDone?: (full: string) => void; onError?: (err: unknown) => void
}) {
  let full = '', buffer = ''
  const decoder = new TextDecoder('utf-8')

  try {
    const res = await fetch(o.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(o.body),
      signal: o.signal,
    })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

    const reader = res.body.getReader()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      // 事件以空行分隔；用 indexOf 循环取，避免 split 丢掉半截
      for (;;) {
        const m = /\r?\n\r?\n/.exec(buffer)
        if (!m) break
        const raw = buffer.slice(0, m.index)
        buffer = buffer.slice(m.index + m[0].length)

        const data = raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n')
        if (!data) continue
        if (data === '[DONE]') { o.onDone?.(full); return }

        try {
          const json = JSON.parse(data)
          const delta: string = json.choices?.[0]?.delta?.content ?? ''
          if (delta) { full += delta; o.onDelta(delta, full) }
        } catch { /* 心跳、注释行、非 JSON 负载，跳过 */ }
      }
    }
    o.onDone?.(full)
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    o.onError?.(e)
  }
}
```

### 消费侧：rAF 批量 + 可中断

```ts
import { shallowRef } from 'vue'

const shown = shallowRef('')
let pending = '', raf = 0, ctrl: AbortController | null = null

async function send(text: string) {
  ctrl?.abort()
  ctrl = new AbortController()
  pending = ''; shown.value = ''

  await streamChat({
    url: '/api/chat',
    body: { messages: [{ role: 'user', content: text }] },
    signal: ctrl.signal,
    onDelta: (_, full) => {
      pending = full
      raf ||= requestAnimationFrame(() => { shown.value = pending; raf = 0 })
    },
    onError: (e) => { console.error(e); pending += '\n\n[生成中断，请重试]' },
  })
}
const stop = () => ctrl?.abort()
```

- `shallowRef` 避免 Vue 对长字符串做深度响应式代理；每次赋值仍是整串替换，几 KB 量级无感，上百 KB 要改为"分段数组 + 只重渲染最后一段"。
- 别在 `onDelta` 里直接做 Markdown 解析，解析放在渲染层按帧节流（下一节具体讲）。
- 断线后由 UI 提供"重新生成"，不要静默重连导致内容重复；超时可用 `AbortSignal.timeout()` 与用户中断的 signal 合并。

## 常见误区

1. **"SSE 必须用 EventSource"** → `EventSource` 只是 SSE 的一种客户端实现，且限制在 GET + 无自定义头；`fetch` 读流是生产主流。
2. **"一个 chunk 就是一行/一个 token"** → chunk 边界完全任意，可能切在 JSON 中间、UTF-8 字符中间。
3. **"每个 token 都 setState 才最流畅"** → 高频渲染反而卡顿，应按帧合并；这也是很多"手写打字机效果"卡顿的根因。
4. **"abort 之后服务端就停止计费"** → 断开只停止传输，服务端要自己监听 `close` 并 abort 上游，否则 token 照烧。
5. **"本地能流线上就能流"** → 反向代理缓冲、compression 中间件、Serverless 超时都会让流式失效。

## 面试怎么答

**30 秒版**：前端用 `fetch` + `ReadableStream` 读 `text/event-stream`，因为需要 POST 和 `Authorization` 头，`EventSource` 做不到。解析要维护 buffer 按空行切事件，用 `TextDecoder` 的 stream 模式处理跨 chunk 的 UTF-8。拿到增量后按帧批量更新，避免每个 token 触发一次渲染。中断用 `AbortController`，线上要确认 Nginx 和中间件没有缓冲。

- **3 分钟版（结论先行 + 取舍）**：结论：SSE 胜在"纯 HTTP、单向、易穿透"，WebSocket 胜在双向但运维成本高；LLM 对话选 SSE。
- 解析：协议简单但 chunk 边界任意，必须自己维护 buffer 和流式解码，不能假设一次 read 是一个事件。
- 渲染：token 生成频率高于帧率，用 rAF/时间片合并；Markdown 解析和代码高亮要对"最后一段"做降级处理。
- 稳定性：`AbortController` 管中断，超时与错误分开处理；断线重连要么重试要么服务端存 stream 支持续传，成本不同。
- 部署与取舍：Nginx `proxy_buffering off` 或 `X-Accel-Buffering: no`，关掉该路由的 compression，注意 Serverless 执行时长上限；续传能力强但成本高，多数产品只做"重新生成"。

## 自测题

**1. 为什么 `TextDecoder` 要传 `{ stream: true }`？不传会怎样？**

<details><summary>看答案</summary>
一个多字节字符（如中文 3 字节）可能被 chunk 边界切开。`stream: true` 会把不完整的尾部字节留在解码器内部，等下一次 `decode` 一起解码；不传则每次独立解码，残缺字节会被替换成 `�`，中文和 emoji 会随机损坏。最后一次 `decode()` 不传 stream 或传空 buffer 来 flush 残留。
</details>

**2. 用户点击"停止生成"，前端需要做哪几件事？**

<details><summary>看答案</summary>
调用 `controller.abort()`；捕获 `AbortError` 且不当作错误提示；保留已渲染内容并标记状态为 stopped；停止 rAF 循环并 flush 最后一次 pending；通知服务端（可选）以释放上游推理资源；恢复输入框与"重新生成"按钮。若产品要求服务端立即停止计费，需服务端监听连接关闭并 abort 上游。
</details>

**3. 为什么"按 `\n` 逐行处理"的解析器会偶发丢内容？**

<details><summary>看答案</summary>
因为 `data:` 事件可能跨多行（多个 `data:` 行需用 `\n` 拼接），且事件边界是空行而不是换行；如果每次 read 直接 split 换行并丢弃最后一段，半行会被丢掉。正确做法是保留 buffer，只有见到空行才认为事件完整，剩余部分留在 buffer。另外 `\r\n\r\n` 与 `\n\n` 都要兼容。
</details>

**4. 本地开发流式正常，部署到 Nginx 后一次性返回，怎么定位？**

<details><summary>看答案</summary>
先用 `curl -N` 直连服务确认上游是否流式；再逐层加代理。常见原因是 Nginx `proxy_buffering on`（默认开），解决为对该 location 设置 `proxy_buffering off` 或让上游返回 `X-Accel-Buffering: no`；其次检查 `compression` 中间件是否缓冲、CDN 是否攒包、Serverless 是否有执行时长上限；最后确认响应头是 `text/event-stream` 且未被 `Cache-Control` 缓存。
</details>

## 动手任务

用 Node 写一个 mock SSE 服务（`express` 即可），再写一个 Vue 页面消费它，**故意制造三个坑**并修复：

1. 服务端每 30ms 发一个字符，内容是一段中英混合文本（含 emoji），并把一条事件拆成两次 `res.write`，验证你的解析器不丢字；
2. 前端实现"停止生成"按钮，点击后保留已生成内容且不报错；
3. 在中间加一层 `compression()` 中间件，复现"不流式"，再用 `filter` 排除该路由修复。

- **验收标准**：中文与 emoji 无乱码；
- 停止后状态为 stopped，可重新发送；
- 关闭 compression 前后对比，能在 DevTools 的 Network → EventStream/Timing 中看到首字节时间差异；
- 代码里不存在"每个 token 直接赋值"的写法，改用 rAF 合并，并能口述 Nginx 缓冲的两种修复方式。

## 下一节

[下一节：Markdown 与代码渲染](./02-Markdown与代码渲染.md)
