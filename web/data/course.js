// 课程目录数据：学习站左侧目录就读这个文件
// 新增章节时，在这里加一条，并把 md 文件放到对应目录
window.COURSE = [
  {
    id: '00',
    name: '学习地图',
    desc: '先想清楚学什么、学到什么程度、怎么检验。',
    chapters: [
      {
        id: '00-01',
        title: '能力模型与学习路线',
        file: '00-学习地图/01-能力模型与学习路线.md',
        star: 1,
        minutes: 12,
        summary: '四层能力模型、三条学习原则、如何建立基线'
      }
    ]
  },
  {
    id: '01',
    name: '原理基础',
    desc: '够用的原理：能支撑工程决策即可，不推公式。',
    chapters: [
      {
        id: '01-01',
        title: '大模型到底在做什么',
        file: '01-原理基础/01-大模型到底在做什么.md',
        star: 4,
        minutes: 16,
        summary: 'next token 预测、温度与采样、prefill/decode'
      },
      {
        id: '01-02',
        title: 'Token 与上下文窗口',
        file: '01-原理基础/02-Token与上下文窗口.md',
        star: 5,
        minutes: 16,
        summary: '分词、计费、lost in the middle、长上下文 vs RAG'
      },
      {
        id: '01-03',
        title: 'Embedding 与向量检索',
        file: '01-原理基础/03-Embedding与向量检索.md',
        star: 4,
        minutes: 16,
        summary: '语义相似度、ANN 索引、混合检索、阈值怎么定'
      },
      {
        id: '01-04',
        title: '训练三阶段与幻觉',
        file: '01-原理基础/04-训练三阶段与幻觉.md',
        star: 5,
        minutes: 16,
        summary: '预训练/SFT/对齐、幻觉的三类成因与缓解'
      },
      {
        id: '01-05',
        title: '推理优化与微调',
        file: '01-原理基础/05-推理优化与微调.md',
        star: 3,
        minutes: 16,
        summary: 'KV Cache、量化、LoRA、Prompt/RAG/微调决策树'
      }
    ]
  },
  {
    id: '02',
    name: 'Prompt 工程',
    desc: '把「说清楚需求」变成可复现的工程能力。',
    chapters: [
      {
        id: '02-01',
        title: '结构化提示的五要素',
        file: '02-Prompt工程/01-结构化提示的五要素.md',
        star: 5,
        minutes: 15,
        summary: '角色/任务/上下文/约束/输出格式，系统提示的职责'
      },
      {
        id: '02-02',
        title: '进阶技巧',
        file: '02-Prompt工程/02-进阶技巧.md',
        star: 3,
        minutes: 15,
        summary: 'CoT、few-shot、自洽、反思、提示注入防护'
      },
      {
        id: '02-03',
        title: '结构化输出',
        file: '02-Prompt工程/03-结构化输出.md',
        star: 4,
        minutes: 15,
        summary: 'JSON mode、Schema、流式解析、校验与重试'
      },
      {
        id: '02-04',
        title: 'Prompt 评测与迭代',
        file: '02-Prompt工程/04-Prompt评测与迭代.md',
        star: 4,
        minutes: 15,
        summary: '黄金集、指标、A/B、回归测试、LLM as judge'
      }
    ]
  },
  {
    id: '03',
    name: '工程接入',
    desc: '前端转型的主战场：把模型接进系统并扛住线上。',
    chapters: [
      {
        id: '03-01',
        title: '模型 API 与流式输出',
        file: '03-工程接入/01-模型API与流式输出.md',
        star: 5,
        minutes: 18,
        summary: 'messages 结构、SSE 分帧、重试退避、多供应商抽象'
      },
      {
        id: '03-02',
        title: 'Function Call 与工具调用',
        file: '03-工程接入/02-FunctionCall与工具调用.md',
        star: 5,
        minutes: 18,
        summary: '完整时序、schema 设计、循环终止、危险操作确认'
      },
      {
        id: '03-03',
        title: '上下文工程与记忆',
        file: '03-工程接入/03-上下文工程与记忆.md',
        star: 4,
        minutes: 16,
        summary: '预算分配、摘要压缩、状态外置、长期记忆'
      },
      {
        id: '03-04',
        title: '成本、延迟与缓存',
        file: '03-工程接入/04-成本延迟与缓存.md',
        star: 4,
        minutes: 16,
        summary: '计费口径、prompt caching、语义缓存、模型路由'
      }
    ]
  },
  {
    id: '04',
    name: 'RAG',
    desc: '面试最高频的应用方案，重点在切分、召回和评测。',
    chapters: [
      {
        id: '04-01',
        title: 'RAG 全链路',
        file: '04-RAG/01-RAG全链路.md',
        star: 5,
        minutes: 18,
        summary: '建库与查询两链路、与微调/长上下文对比'
      },
      {
        id: '04-02',
        title: '切分、检索与重排',
        file: '04-RAG/02-切分检索与重排.md',
        star: 5,
        minutes: 18,
        summary: '切分策略、混合召回、rerank、query 改写'
      },
      {
        id: '04-03',
        title: 'RAG 的坑与评测',
        file: '04-RAG/03-RAG的坑与评测.md',
        star: 4,
        minutes: 16,
        summary: 'badcase 分类、Ragas 指标、评测集构建'
      }
    ]
  },
  {
    id: '05',
    name: 'Agent',
    desc: '工具调用之上的自主决策：能上也能判断何时不该上。',
    chapters: [
      {
        id: '05-01',
        title: 'Agent 的三种范式',
        file: '05-Agent/01-Agent的三种范式.md',
        star: 4,
        minutes: 16,
        summary: 'workflow vs agent、ReAct、Plan-Execute、终止条件'
      },
      {
        id: '05-02',
        title: 'MCP 与工具生态',
        file: '05-Agent/02-MCP与工具生态.md',
        star: 4,
        minutes: 16,
        summary: '协议架构、三类能力、与 function calling 的关系、安全'
      },
      {
        id: '05-03',
        title: '多 Agent 与工程落地',
        file: '05-Agent/03-多Agent与工程落地.md',
        star: 3,
        minutes: 16,
        summary: '编排模式、上下文隔离、可观测、人工介入'
      }
    ]
  },
  {
    id: '06',
    name: '前端 AI 实战',
    desc: '你的主场：流式渲染、渲染性能、交互状态机、架构分层。',
    chapters: [
      {
        id: '06-01',
        title: '流式渲染与 SSE',
        file: '06-前端AI实战/01-流式渲染与SSE.md',
        star: 5,
        minutes: 18,
        summary: 'ReadableStream 解析、跨 chunk 分帧、中断与重连'
      },
      {
        id: '06-02',
        title: 'Markdown 与代码渲染',
        file: '06-前端AI实战/02-Markdown与代码渲染.md',
        star: 4,
        minutes: 18,
        summary: '未闭合代码块、增量渲染、高亮性能、XSS'
      },
      {
        id: '06-03',
        title: 'AI 交互设计与体验',
        file: '06-前端AI实战/03-AI交互设计与体验.md',
        star: 4,
        minutes: 16,
        summary: '对话状态机、停止/重试/编辑、滚动与输入框'
      },
      {
        id: '06-04',
        title: '前端 AI 应用架构',
        file: '06-前端AI实战/04-前端AI应用架构.md',
        star: 5,
        minutes: 16,
        summary: 'BFF 与密钥保护、配额、存储、多模型适配、部署'
      }
    ]
  },
  {
    id: '07',
    name: '评测与可观测',
    desc: '从「感觉不错」到「可量化、可回归」。',
    chapters: [
      {
        id: '07-01',
        title: '离线评测与 LLM as judge',
        file: '07-评测与可观测/01-离线评测与LLM-as-judge.md',
        star: 4,
        minutes: 16,
        summary: '黄金集、指标设计、judge 偏差、CI 回归'
      },
      {
        id: '07-02',
        title: '线上可观测与反馈闭环',
        file: '07-评测与可观测/02-线上可观测与反馈闭环.md',
        star: 4,
        minutes: 16,
        summary: 'trace、核心指标、脱敏、badcase 回流'
      }
    ]
  },
  {
    id: '08',
    name: '面试冲刺',
    desc: '把前七个模块压缩成能在压力下说出口的答案。',
    chapters: [
      {
        id: '08-01',
        title: '答题框架',
        file: '08-面试冲刺/01-答题框架.md',
        star: 5,
        minutes: 14,
        summary: '结论-原理-取舍-落地-踩坑，不会时怎么答'
      },
      {
        id: '08-02',
        title: '原理高频 20 问',
        file: '08-面试冲刺/02-原理高频20问.md',
        star: 5,
        minutes: 25,
        summary: '20 个必背问答，每题要点 + 加分项 + 坑'
      },
      {
        id: '08-03',
        title: '系统设计题',
        file: '08-面试冲刺/03-系统设计题.md',
        star: 5,
        minutes: 25,
        summary: '知识库、代码助手、智能客服、长文档总结'
      },
      {
        id: '08-04',
        title: '前端工程师专属题',
        file: '08-面试冲刺/04-前端工程师专属题.md',
        star: 5,
        minutes: 18,
        summary: 'AI 取代前端、如何提效、前后端分工'
      },
      {
        id: '08-05',
        title: '项目包装与 STAR',
        file: '08-面试冲刺/05-项目包装与STAR.md',
        star: 5,
        minutes: 16,
        summary: '简历 bullet、3 分钟讲解、可追问点预演'
      }
    ]
  },
  {
    id: '09',
    name: 'AI 使用高手',
    desc: '第二个目标的落地部分：把 AI 变成稳定产出。',
    chapters: [
      {
        id: '09-01',
        title: '个人 AI 工作流',
        file: '09-AI使用高手/01-个人AI工作流.md',
        star: 3,
        minutes: 15,
        summary: '需求→方案→编码→review→文档，每步怎么给上下文'
      },
      {
        id: '09-02',
        title: '提示词模板库',
        file: '09-AI使用高手/02-提示词模板库.md',
        star: 4,
        minutes: 20,
        summary: '12 个可直接复制的模板 + 坏味道清单'
      },
      {
        id: '09-03',
        title: '用 AI 当面试陪练',
        file: '09-AI使用高手/03-用AI当面试陪练.md',
        star: 5,
        minutes: 16,
        summary: '模拟面试提示词、评分表、每周训练节奏'
      }
    ]
  }
];
