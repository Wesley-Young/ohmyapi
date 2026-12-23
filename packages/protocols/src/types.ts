import type { Endpoint, ProtocolFamily } from './endpoints.ts';

export type Data = Record<string, unknown>;

export type SearchKind = 'webSearch' | 'webSearchPreview';
/** 客户端执行的工具，或按调用次数计费的搜索工具。 */
export type ToolKind = 'client' | SearchKind;

/**
 * 一个响应事件中的搜索活动。queries 是上游报告的查询，同一响应内按不同查询计数，非字符串的值表示格式错误；
 * calls 是响应内容中的搜索调用数，用于发现上游执行了搜索却未报告查询；unknownCosts 表示出现了无法计价的服务端工具。
 */
export type SearchActivity = { queries: unknown[]; calls: number; unknownCosts: boolean };

/** 一次请求调用的模型和响应方式。 */
export type RequestTarget = {
  model: string;
  streaming: boolean;
  /** 协议内的操作名，由协议自己的上游地址使用，例如 Gemini 的 countTokens。 */
  operation?: string;
  /** 不产生费用的辅助操作：校验 Key、限流和渠道权限后原样转发，不预占也不结算。 */
  unbilled?: boolean;
};

/** 模型列表中公开的模型信息。 */
export type ModelInfo = {
  name: string;
  createdAt: Date;
  inputTokenLimit: number | null;
  outputTokenLimit: number | null;
};

/** 构造上游请求时的会话状态。 */
export type UpstreamContext = {
  /**
   * 会话历史开头产生于其他上游的条数，按协议的 session.historyLength 计数；0 表示全部产生于当前上游。
   * 聚合渠道换了成员或无法确认此前的成员时，此前的历史都计入；之后的请求沿用这个条数，直到再次换成员。
   * 这部分历史中与上游账号绑定的不透明状态（如 Gemini 的 thoughtSignature）需要失效处理。
   */
  foreignHistory: number;
};

/** 协议的主输出形态。 */
export type OutputKind = 'text' | 'image';

/** 协议支持的传输层能力。 */
export type ProtocolTransportCapabilities = {
  /** 是否支持 WebSocket 升级与透传。 */
  readonly websocket?: boolean;
  /** 是否支持出站请求体压缩。 */
  readonly requestCompression?: boolean;
};

export type RequestTransport = 'http' | 'websocket';

/** 请求的任务形态：按协议语义区分，避免把非对话请求强行套入对话结构。 */
export type RequestOperationKind = 'conversation' | 'compaction' | 'image' | 'decision' | 'auxiliary';

export type RequestSession = {
  readonly family: string;
  readonly value: string;
};

export type RequestReasoningRule = {
  readonly from: string;
  readonly to: string;
};

export type WebSocketRequestMeta = {
  readonly eventId?: string;
  readonly streamId?: string;
  readonly generate?: boolean;
};

/** 协议提取的输出上限状态；互斥字段冲突与范围校验由业务准入层执行。 */
export type RequestOutputLimit = {
  readonly fields: readonly string[];
  readonly required: boolean;
  readonly minimum: number;
  /** 客户端实际提供的字段名列表；长度超过 1 表示提供了多个互斥字段。 */
  readonly suppliedFields: readonly string[];
  /** 仅提供一个上限字段时的原始值。 */
  readonly value: unknown;
};

/** 协议提取的搜索声明与上限原值；计价与调用上限策略由业务层评估。 */
export type RequestSearchFacts = {
  readonly vendorEnableSearch: boolean;
  readonly webSearchOptions: 'none' | 'valid' | 'unsupported' | 'invalid';
  readonly implicitKind?: SearchKind;
  /** 请求中显式声明的不重复搜索工具变体。 */
  readonly toolKinds: readonly SearchKind[];
  readonly searchToolCount: number;
  readonly perToolLimits?: readonly { readonly field: string; readonly value: unknown }[];
  readonly requestLimit?: { readonly field: string; readonly value: unknown };
};

/** 跨轮次延续和服务端状态引用。 */
export type RequestContinuity = {
  readonly hasPreviousResponseId: boolean;
  readonly previousResponseId?: unknown;
  readonly blockedFields: readonly string[];
};

/** 请求涉及的模态、工具与协议内容块边界检查结果。 */
export type RequestCapabilities = {
  readonly continuity: RequestContinuity;
  readonly outputModalities: unknown;
  readonly toolsNotArray: boolean;
  readonly hasUnsupportedTool: boolean;
  readonly hasMessageAudio: boolean;
  readonly mismatchedImageType?: { readonly found: string; readonly expected: string };
  readonly hasUnsupportedContent: boolean;
};

/** 图像请求的标准化元信息。 */
export type RequestImageMeta = {
  readonly action: 'generations' | 'edits';
  readonly count: number;
  readonly size?: string;
  readonly quality?: string;
  readonly sourceImageCount: number;
};

/** 供准入、计费和路由读取的协议语义事实集合。 */
export type RequestFacts = {
  readonly outputLimit: RequestOutputLimit;
  readonly search: RequestSearchFacts;
  readonly capabilities: RequestCapabilities;
  readonly image?: RequestImageMeta;
};

export type RequestContentTurn = {
  readonly role: 'user' | 'assistant';
  readonly text: string;
};

/** 请求内容的纯文本投影，用于审计等按需提取场景。 */
export type RequestContent = {
  readonly system: readonly string[];
  readonly turns: readonly RequestContentTurn[];
  readonly images: number;
};

/**
 * 网关请求的通用概念模型：
 * - 上层字段提供不可变的标准化语义事实，供路由、准入、计费和审计统一消费；
 * - raw 保留原始传输载体与规范化对象，未改写时可直接零拷贝透传字节。
 */
export type GatewayRequest = {
  readonly endpoint: Endpoint;
  readonly family: ProtocolFamily;
  readonly transport: RequestTransport;
  readonly operation: RequestOperationKind;
  readonly target: RequestTarget;
  readonly session?: RequestSession;
  readonly historyLength: number;
  readonly reasoningEffort: string | null;
  readonly background: boolean;
  readonly facts: RequestFacts;
  readonly raw: {
    readonly request: Request;
    readonly parsed: Data;
    readonly bytes: Buffer<ArrayBuffer>;
    readonly form?: FormData;
    readonly contentType?: string;
    readonly websocket?: WebSocketRequestMeta;
  };
};

export type ErrorDetails = { status: number; type: string; code: string; message: string; id: string };

/** 接收流式生成内容，用于估算输出 Token 和首字时间。 */
export interface OutputSink {
  readonly hasOutput: boolean;
  /** 上游已开始生成响应。 */
  start(): void;
  /** 模型已进入推理阶段（无可见推理文本时也计入首字时间，不视为已产生可见内容）。 */
  startReasoning?(): void;
  append(value: unknown, reasoning?: boolean): void;
}

/**
 * 协议报告的用量。input 和 output 缺失时用量不完整；valid 为 false 表示字段存在但无法解析。
 * inputIncludesCache 表示输入总量是否已包含缓存读写部分。
 */
export type NormalizedUsage =
  | { valid: false; unknownCosts: boolean }
  | {
      valid: true;
      unknownCosts: boolean;
      input?: bigint;
      output?: bigint;
      read: bigint;
      write: bigint;
      image: bigint;
      /** 响应中实际返回的成品图张数。 */
      generatedImages?: bigint;
      inputIncludesCache: boolean;
      /** 附加到原始用量中的合计数据，便于核对账单。 */
      extraRaw?: Data;
    };

/** 按请求创建，读取响应事件中的状态和用量；只保存计数，不保存内容。 */
export interface UsageReader {
  readonly inputKey: string;
  readonly outputKey: string;
  /** 根据请求体配置需要关注的用量项。 */
  configure?(body: Data): void;
  /** 事件中承载 id、usage 和状态的对象。 */
  envelope(data: Data): Data;
  /** 用量对象，缺省读取 envelope.usage。 */
  usage?(envelope: Data): unknown;
  /** 上游响应标识，缺省读取 envelope.id。 */
  upstreamId?(envelope: Data): unknown;
  /** 协议特有的失败标记；error 字段和 error 事件由调用方统一处理。 */
  failed?(data: Data, envelope: Data): boolean;
  terminal(data: Data, envelope: Data): boolean;
  /**
   * 事件携带最终用量，终止事件随后才到达，例如 Messages 带 stop_reason 的 message_delta。
   * 不影响响应转发，只用于在终止事件缺失时确认用量。
   */
  reportsFinalUsage?(data: Data): boolean;
  /** 当前事件之后已有用量是否为最终用量。complete 为累计的完成状态或已收到最终用量，hasUsage 表示本事件带有用量。 */
  finalizes(data: Data, complete: boolean, hasUsage: boolean): boolean;
  /** 收到 [DONE] 或非流式响应结束时即视为完成。 */
  readonly completesOnDone: boolean;
  /** 合并此前报告的用量和本事件的用量。 */
  merge(previous: Data, next: Data): Data;
  normalize(raw: Data): NormalizedUsage;
  /** 用量包含请求中途的额外轮次，断连时无法从顶层用量估算。 */
  blocksDisconnectEstimate?(): boolean;
}

export interface ApiProtocol {
  readonly endpoint: Endpoint;
  readonly family: ProtocolFamily;
  /** 协议的主输出形态，缺省为文本。 */
  readonly outputKind?: OutputKind;
  /** 端点默认承载的任务形态，未指定时按协议族推断。 */
  readonly operationKind?: RequestOperationKind;
  /** 协议支持的传输层能力，缺省均不支持。 */
  readonly transportCapabilities?: ProtocolTransportCapabilities;

  // 入站请求

  /** 网关注册的 POST 路由，支持 Hono 路径参数。 */
  readonly routes: readonly string[];
  /** 接受文件上传的路由及其表单字段解析。 */
  readonly multipart?: { path: string; parse(form: FormData): Data };
  /** 除 Authorization: Bearer 外接受 API Key 的请求头。 */
  readonly apiKeyHeaders: readonly string[];
  /** 接受 API Key 的查询参数。 */
  readonly apiKeyQuery?: readonly string[];
  /** 不接受的 API Key 查询参数；出现时直接拒绝，提示改用支持的方式。 */
  readonly rejectedApiKeyQuery?: readonly string[];
  target(request: Request, body: Data, params: Readonly<Record<string, string>>): RequestTarget;
  /**
   * 把请求改为调用另一个模型名，用于渠道把模型映射为上游名称；不修改传入的对象。
   * 返回新的请求目标；请求体中有模型名时同时返回改写后的请求体，否则 body 为 undefined，表示请求体不变。
   */
  withModel(target: RequestTarget, body: Data, model: string): { target: RequestTarget; body?: Data };
  /** 统一请求体的字段写法，供计费和路由读取；上游不需要改写时仍转发原始字节。字段重复时抛出错误。 */
  canonicalBody?(body: Data): Data;
  /** 请求中的推理强度原值，由调用方校验格式。 */
  reasoningEffort(body: Data): unknown;
  /**
   * 把 reasoningEffort 读取的字段改为 effort，用于渠道改写推理强度；不修改传入的对象。
   * 请求中没有可改写的字符串强度时返回 undefined，表示请求体不变。
   */
  withReasoningEffort(body: Data, effort: string): Data | undefined;
  /**
   * 会话标识的候选值，按优先级排列；family 区分不同协议的会话空间。
   * historyLength 是请求中会话历史的条数，用于计算 UpstreamContext.foreignHistory；未提供时 foreignHistory 为 0。
   */
  readonly session?: {
    readonly family: string;
    candidates(request: Request, body: Data): unknown[];
    historyLength?(body: Data): number;
  };
  errorBody(error: ErrorDetails): unknown;
  /** 协议自带的模型列表接口：path 返回列表，`${path}/:model` 返回单个模型。 */
  readonly modelList?: {
    readonly path: string;
    list(models: ModelInfo[]): unknown;
    get(model: ModelInfo): unknown;
  };

  // 计费准入

  readonly request: {
    readonly outputLimit: {
      /** 字段路径，嵌套字段以点分隔。 */
      readonly fields: readonly string[];
      readonly required: boolean;
      /** 客户端显式提供上限时的最小值。 */
      readonly minimum: number;
    };
    readonly imageType: string;
    /** 消息数组中的对象。 */
    messages(body: Data): Data[];
    /** 内容遍历的起点，按顺序入栈。 */
    contentRoots(body: Data): unknown[];
    /** 内容块的类型，缺省读取 block.type；没有 type 字段的协议按内容推断。 */
    blockType?(block: Data): unknown;
    /** 请求的输出模态，缺省读取 modalities；文本模态为 'text'。 */
    outputModalities?(body: Data): unknown;
    toolKind(tool: Data): ToolKind | undefined;
    readonly search: {
      /** 每个搜索工具声明调用次数上限的字段。 */
      readonly perToolLimit?: string;
      /** 请求级工具调用次数上限的字段，存在时覆盖按工具累计的值。 */
      readonly requestLimit?: string;
      /** 通过模型或请求选项隐式启用的搜索；只有支持 web_search_options 的协议提供。 */
      implicit?(body: Data): SearchKind | undefined;
    };
    /** 协议定义的服务端搜索内容块（服务端搜索调用或结果）。 */
    serverSearchBlock?(block: Data): boolean;
    /** 输入音频是否并入输入 Token 计价（如 Responses）。 */
    readonly allowInputAudio?: boolean;
  };
  /** 按需提取请求中的系统提示、对话轮次与图像数，供审计等消费方使用。 */
  extractContent?(body: Data): RequestContent | undefined;

  // API 渠道上游

  readonly upstream: {
    url(baseUrl: string, target: RequestTarget): string;
    /** 鉴权和协议相关的请求头；Content-Type 与 Accept 由调用方设置。 */
    headers(request: Request, credential: string): Headers;
    /** 改写发往上游的请求体；不需要改写时返回原始字节。 */
    body?(parsed: Data, bytes: Buffer<ArrayBuffer>, context: UpstreamContext): Buffer<ArrayBuffer>;
  };

  // 响应观察

  readonly responseFeatures: {
    /** 输出项中的 web_search_call 按调用计数。 */
    readonly searchOutputItems: boolean;
    /** 内容块中的服务端工具调用和搜索结果。 */
    readonly serverTools: boolean;
    /** 事件中按查询计费的服务端搜索，例如 Gemini 的 groundingMetadata；事件不涉及搜索时返回 undefined。 */
    searchActivity?(data: Data): SearchActivity | undefined;
  };
  observeOutput(data: Data, sink: OutputSink): void;
  createUsageReader(): UsageReader;
  /** 原始用量中的缓存读取 Token 原值。 */
  cacheReadTokens(raw: Data): unknown;
  /** 原始用量中的推理 Token 原值。 */
  reasoningTokens(raw: Data): unknown;
}
