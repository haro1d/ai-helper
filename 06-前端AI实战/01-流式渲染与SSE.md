# 流式渲染与 SSE：把 Token 稳定地送到用户眼前

> 模块：前端 AI 实战 ｜ 阅读约 15 分钟 ｜ 面试相关度 ★★★★★ ｜ 关键词：SSE、ReadableStream、增量解析、AbortController、首 Token 延迟

## 先用人话说一遍

1. 模型是逐字生成的，可如果等它写完再一次性返回，用户要盯着空白屏幕好几秒。
2. 流式就是边生成边往回吐，用户看到第一个字的时间从"整段写完"变成"半秒"。
3. 但数据在路上会被切成大小随意的碎片，前端得自己拼回来，还得保证不卡、能停。

这一章讲的就是这条链路上，前端到底要做哪几件事。

## 一句话答案

大模型的首字延迟（Time To First Token，TTFT）通常在 0.5～2 秒量级，流式把"等整段答案"变成"等第一个字"；前端要做的是用 `fetch` + `ReadableStream`（可逐块读取的响应体）手写增量解析，按帧批量更新界面，支持中断，并确保链路中间没有一层在偷偷缓冲。

## 面试官为什么问这个

面试官在这题上看四件事：你对 HTTP 分块传输和"流"的真实理解、对编码细节的敏感度（chunk 边界任意切、UTF-8 多字节被截断）、对渲染性能的判断（为什么不能每来一个 token 就 `setState`）、以及线上部署经验（本地能流、上了 Nginx 就不流了）。

前三条可以通过看书补，第四条只能靠真部署过。

## 机制拆解

### 一、三种"实时"方案怎么选

这张表回答：聊天场景为什么不用 WebSocket，也不用 EventSource。

| 维度 | EventSource | fetch + ReadableStream | WebSocket |
| --- | --- | --- | --- |
| 请求方法 | 只能 GET | 任意，可 POST + JSON | 握手后自定义协议 |
| 自定义 Header | 不支持，只能带 cookie | 支持 `Authorization` | 握手时可带 |
| 服务端实现 | 简单，纯 HTTP | 简单，纯 HTTP | 要 WS 服务、心跳、连接管理 |
| 自动重连 | 浏览器内置 | 要自己写 | 要自己写 |
| 代理 / CDN 兼容 | 一般 | 一般，看缓冲配置 | 较差，部分网关不支持 upgrade |
| 适合 | 公开的只读推送 | LLM 对话（主流） | 语音、协同编辑 |

绝大多数 OpenAI 兼容接口是 `POST /v1/chat/completions` 加 JSON body 加 `Authorization` 头。`EventSource` 这两样都做不到，所以生产环境几乎都用 `fetch` 读流。

`EventSource` 只适合"靠 cookie 鉴权的 GET 订阅"，比如站内通知。

### 二、SSE 长什么样

SSE（Server-Sent Events，服务端推送事件）本质就是一段 `Content-Type: text/event-stream` 的纯文本长响应，按行读，空行表示一个事件结束。

```text
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache

: ping                      <- 冒号开头是注释，常用来做心跳

event: message              <- 可选，事件类型
id: 42                      <- 可选，用于 Last-Event-ID 续传
retry: 3000                 <- 可选，重连间隔毫秒
data: {"delta":"你"}        <- 可以有多个 data 行，拼接时用 \n
data: {"delta":"好"}

data: [DONE]                <- 厂商约定的结束哨兵，不是协议标准
```

三个必须记住的细节：

- 一个事件可以有**多行 `data:`**，客户端要用 `\n` 拼起来；只取第一行，在某些服务端实现上会丢内容。
- 空行才是事件边界，`\n` 只是行边界。所以"按行 split 逐行处理"不够，要按空行切。
- `[DONE]` 是 OpenAI 之类的厂商约定，不是 SSE 标准；有的网关会改写成 JSON，有的直接断连，两种都要容错。

### 三、真正的难点：一个 chunk 可能切在任意位置

TCP 和 HTTP 的 chunk 边界完全任意，你 `reader.read()` 一次拿到的字节可能长这样：

```text
chunk1: data: {"choi
chunk2: ces":[{"delta":{"content":"你"}}]}\n\ndata: {"choi
chunk3: ces":[{"delta":{"content":"好"}}]}\n\n
```

甚至一个中文字（UTF-8 占 3 字节）被切成 `E4 BD` 和 `A0` 两半。所以要分两层处理：

1. **字节层**：用 `TextDecoder` 解码，并带上 `{ stream: true }`。它会把不完整的尾部字节留在内部缓冲区，等下一块拼上再解。忘了这个参数，你会看到满屏 `�`。
2. **事件层**：自己维护一个字符串 `buffer`，每次追加新解出的文本，然后循环找 `\n\n`（或 `\r\n\r\n`）切出完整事件，剩下的半截留在 buffer 等下一次。

这两层是这道题的核心：**永远不要假设"一次 read 等于一个事件""一个 chunk 等于一行"**。

### 四、别每个 token 都更新界面

一个快模型每秒能吐 50～150 个 token。每个 token 都触发一次响应式更新加 Markdown 重渲染，主线程直接饱和，用户看到的反而是卡顿。

正确做法是"生产者—消费者"降频：SSE 回调只管把文本写进 `pending` 字符串（不碰渲染），再用 `requestAnimationFrame` 或 30～60ms 的时间片，把 `pending` 一次性刷给界面。

浏览器一帧是 16.7ms 左右，人眼分辨不出更细的更新，多刷的那些纯属浪费。

### 五、中断、续写、重连

- **中断**：把 `AbortController` 的 signal 传给 `fetch`，`abort()` 之后 `reader.read()` 会抛 `AbortError`。注意两点：已经收到的内容要保留（用户得看到"我停在哪"）；`AbortError` 不是错误，别弹红色 toast。
- **服务端是否真停**：断开只保证你不再收数据。主流厂商检测到断连会终止生成，但可能已按已生成 token 计费。要严格控成本，得服务端在 `req.on('close')` 里主动 abort 上游。
- **继续生成**：两种做法。(a) 把已生成内容作为最后一条 assistant 消息回传，再加"继续"指令，通用但会重复开头几个字；(b) 用 assistant prefill（让模型以一段 assistant 内容开头续写，Anthropic 支持，OpenAI 不支持），从截断处接着写。
- **断线重连**：`fetch` 流没有内置重连。要么界面给"重试"按钮，要么用 stream id / `Last-Event-ID` 去服务端"从第 N 个 token 续传"。后者要服务端把结果落库，成本不低，多数产品只做到"重新生成"。

### 六、首字延迟怎么抠

这张表回答：想快点看到第一个字，按什么顺序下手。

| 手段 | 典型收益 | 代价 |
| --- | --- | --- |
| 换更快的模型 / 缩短 prompt | 数百毫秒到秒级 | 质量下降 |
| 服务端不做多余 await，立刻 flush 第一个事件 | 100～500ms | 要改现有 handler |
| 关掉网关 / 代理缓冲 | 可能从"不流"变成"流" | 配置改动 |
| 前端先渲染骨架和光标 | 感知上的 0ms | 无 |
| 首 token 前不加载 Markdown、高亮库 | 50～200ms | 要代码拆分 |

最后一条最容易被忽略：如果 `marked` + `shiki` 在首屏同步加载，几百 KB 的解析会把首字推到 1 秒之后。做法是正文先按纯文本显示，渲染器 `await import()` 完成后再接管。

顺带说说 WebSocket 的取舍：SSE 是单向下行，复用 HTTP，对代理、CDN、鉴权中间件都友好；WebSocket 双向，但要自己管心跳、重连、分片、鉴权续期，不少企业网关还默认不放行 `Upgrade`。LLM 对话本质是"一问一答的长响应"，没必要上 WS。

### 七、线上"不流了"排查清单

按这个顺序查，基本能定位：

1. **Nginx**：默认 `proxy_buffering on`，会攒满缓冲区再发。两种解法：对该路由 `proxy_buffering off;`，或让上游响应头带 `X-Accel-Buffering: no`（更通用，不用改 Nginx 配置）。
2. **CDN / 云网关**：Cloudflare、API Gateway、ALB 对"持续输出"的支持不一，有的会压缩或攒包。确认响应头是 `text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`。
3. **Node 中间件**：`compression` 默认会缓冲，因为 gzip 需要攒数据。要么排除该路由，要么每写一次就 `res.flush()`。
4. **Serverless 超时**：Vercel、Netlify 的流式响应受函数最大执行时长限制（常见 10～60 秒，看套餐），长回答会被硬截断。
5. **HTTP/2 与 gzip**：多路复用本身没问题，gzip 也不破坏流式，只要每块都 flush。真正的元凶始终是中间层攒包，而不是压缩算法。

被问"上线后不流式怎么办"，能把这条排查链报出来，说明你真部署过。

### 术语速查

| 术语 | 一句话解释 |
| --- | --- |
| SSE | 服务端用纯文本持续推送事件的机制 |
| EventSource | 浏览器内置的 SSE 客户端，只能 GET |
| ReadableStream | 可以逐块读取的响应体对象 |
| chunk | 传输层切出的一块数据，边界任意 |
| TextDecoder | 把字节解码成文本，stream 模式能跨块拼接 |
| AbortController | 用来取消请求的控制器，abort 后读取会抛错 |
| TTFT | 从发请求到看见第一个字的时间 |
| rAF | 下一帧执行的回调，常用来做渲染节流 |
| proxy_buffering | Nginx 的响应缓冲开关，开着就不流 |
| X-Accel-Buffering | 由上游响应头关闭 Nginx 缓冲的开关 |

## 工程落地

一个能用的 `streamChat()`，字节层和事件层都在里面：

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

      // 空行才是事件边界；用 exec 循环取，避免 split 丢掉半截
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

消费侧只需要两件事：

- `onDelta` 里把新全文写进 `pending`，用 `raf ||= requestAnimationFrame(...)` 合并成一次赋值。用 `shallowRef` 存字符串，别让框架对长字符串做深度代理。
- 不要在 `onDelta` 里解析 Markdown，那是下一节的事；超时用 `AbortSignal.timeout()` 和用户中断的 signal 合并。

内容超过上百 KB 时，"整串替换"会开始吃力，再改成"分段数组 + 只重渲染最后一段"。

## 常见误区

- 误区：SSE 必须用 EventSource → 实际：EventSource 只是其中一种客户端，还限制 GET 和无自定义头；生产主力是 `fetch` 读流。
- 误区：一个 chunk 就是一行或一个 token → 实际：可能切在 JSON 中间、切在中文字符中间。
- 误区：每个 token 都 setState 才最跟手 → 实际：高频渲染反而卡，按帧合并才是流畅的做法。
- 误区：abort 之后服务端就停止计费 → 实际：断开只停止传输，服务端要自己监听 close 并 abort 上游。
- 误区：本地能流线上就能流 → 实际：反向代理缓冲、compression、Serverless 超时都会让流式失效。

## 面试怎么答

- **30 秒版（口语）**：前端一般用 `fetch` 读返回体，一块块拿，因为要 POST、要带鉴权头，浏览器自带的 EventSource 做不到。拿到的是字节流，得先用解码器拼中文（一个字可能被切两半），再自己按空行切事件、把多条 data 行接起来。界面别收到一点就刷一次，攒到下一帧一起画。用户点停止就用 AbortController 掐掉，已经出的内容留着。最后上线还要确认 Nginx 和中间件没在背后攒包，不然本地好好的，线上全卡住。
- **3 分钟版（分四层，每层先人话再细节）**：
  1. 为什么用 SSE。人话：一问一答的长响应，单向就够。细节：纯 HTTP、对代理和鉴权友好，WebSocket 要自己搞定心跳重连，适合语音和协同。
  2. 解析怎么做。人话：路上被切碎了，得自己拼。细节：TextDecoder 的 stream 模式处理跨块字节，自维护 buffer 按空行切事件，兼容 CRLF 和多行 data，`[DONE]` 要做兜底。
  3. 渲染怎么做。人话：生成比屏幕快，攒帧再画。细节：rAF 或 30～60ms 节流，避免每 token 重渲染，Markdown 和高亮延后。
  4. 稳定性与部署。人话：断开要能收尾，上线要能真的流。细节：AbortController 区分用户中断和错误，重连要么重试要么服务端存流；Nginx 关缓冲或加 `X-Accel-Buffering: no`，排除 compression，注意 Serverless 时长上限。取舍：续传体验好但成本高，多数产品只做"重新生成"。

## 自测题

**1. 为什么 `TextDecoder` 要传 `{ stream: true }`？不传会怎样？**

<details><summary>看答案</summary>

先给结论：不传就会把被切开的中文解成乱码。

推导：
- UTF-8 里一个汉字占 3 字节，emoji 可能占 4 字节。
- chunk 边界是任意的，很可能正好切在多字节字符中间。
- `stream: true` 让解码器把不完整的尾部字节留在内部，等下一块拼上再解，输出才不会错。
- 不传则每次独立解码，残缺字节直接变成替换字符 `�`，中文和 emoji 会随机损坏。
- 流结束时还要用一次不带 stream（或空 buffer）的调用把残留 flush 出来。

验收建议：测试数据一定要中英混排加 emoji，并且故意把一条事件拆成两次 `res.write`。

</details>

**2. 用户点"停止生成"，前端需要做哪几件事？**

<details><summary>看答案</summary>

先给结论：断开连接、留住内容、状态标成 stopped，三件事缺一不可。

推导：
- 调 `controller.abort()`，让 `reader.read()` 抛 `AbortError`，结束循环。
- 捕获 `AbortError` 时不要当错误处理，不弹提示。
- 已渲染的文本原样保留，消息上标 `stopped`，让用户知道这是半截。
- 停止 rAF 循环，把最后一次 `pending` flush 出去，否则最后一两个字会丢。
- 恢复输入框和"重新生成"按钮；若要求服务端立即停止计费，需要服务端监听连接关闭。

验收建议：写一条端到端用例——点停止后断言文本长度不为 0、没有错误 toast、能立刻再发一条。

</details>

**3. 为什么"按 `\n` 逐行处理"的解析器会偶发丢内容？**

<details><summary>看答案</summary>

先给结论：事件边界是空行，不是换行，而且半行不该被消费。

推导：
- 一个事件可以由多行 `data:` 组成，需要用 `\n` 拼起来，只取一行就丢内容。
- 事件真正的结束标志是一个空行，按换行切会把一个事件拆成好几段。
- 如果每次 read 就直接 split 并丢掉最后一段，那个半行等下次到达时已经没了。
- 正确做法是维护 buffer，只有见到空行才认为事件完整，剩余部分留着。
- 还要同时兼容 `\r\n\r\n` 和 `\n\n`，否则 Windows 风格的响应会解析失败。

验收建议：mock 服务里把一条事件拆成两次写入，并混用 CRLF，看解析结果是否一致。

</details>

**4. 本地开发流式正常，部署到 Nginx 后一次性返回，怎么定位？**

<details><summary>看答案</summary>

先给结论：某层在攒包，从上游往下逐层排除。

推导：
- 先用 `curl -N` 直连服务，确认上游本身是流式的；如果这里就不流，问题在应用或模型调用。
- 再套 Nginx：默认 `proxy_buffering on` 会攒满再发，对该 location 设 `proxy_buffering off`，或让上游带 `X-Accel-Buffering: no`。
- 接着查 Node 的 `compression` 中间件，gzip 需要攒数据，要么排除该路由，要么每块 flush。
- 再看 CDN 或云网关是否压缩、攒包，以及 Serverless 是否有执行时长上限。
- 最后确认响应头是 `text/event-stream` 且没被缓存。

验收建议：把这条排查链写进上线检查清单，每加一层代理就 `curl -N` 验一次。

</details>

## 动手任务

用 Node 写一个 mock SSE 服务（`express` 即可），再写页面消费它，**故意制造三个坑**再修掉：

1. 服务端每 30ms 发一个字符，内容中英混排带 emoji，并把一条事件拆成两次 `res.write`，验证解析不丢字。
2. 前端做"停止生成"，点击后保留内容且不报错。
3. 中间加一层 `compression()`，复现"不流式"，再用 `filter` 排除该路由修好。

验收标准：

- 中文与 emoji 无乱码；
- 停止后状态是 stopped，能立刻重发；
- 开关 compression 前后，在 Network 面板能看到首字节时间差异；
- 代码里没有"每个 token 直接赋值"的写法，改成了 rAF 合并，并能口述 Nginx 缓冲的两种修法。

## 下一节

[下一节：Markdown 与代码渲染](./02-Markdown与代码渲染.md)
