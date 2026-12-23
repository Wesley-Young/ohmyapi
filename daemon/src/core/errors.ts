/** 业务错误的类别，由各传输层映射为协议状态。 */
export type AppErrorKind =
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'precondition_failed'
  | 'too_many_requests'
  | 'bad_gateway';

/** 可直接展示给用户的业务错误；业务层不依赖 tRPC 等传输层的错误类型。 */
export class AppError extends Error {
  override readonly name = 'AppError';
  readonly kind: AppErrorKind;
  constructor(kind: AppErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}

const requestErrors: Record<string, string> = {
  aggregate_unavailable: '聚合渠道无可用子渠道',
  aggregate_request_unsupported: '聚合渠道无同时支持该模型和端点的子渠道',
  websocket_not_enabled: '当前渠道未开启 Responses WebSocket',
  ws_connection_limit_exceeded: 'WebSocket 连接数已达上限',
  channel_changed: '渠道连接配置已变更，需重建 WebSocket 连接',
  channel_concurrency_exceeded: '渠道已达并发上限',
  subscription_unavailable: '订阅账号未启用、已删除或需重新授权',
  subscription_reauthorization_required: '订阅凭据已失效，需重新授权或导入凭据',
  subscription_refresh_failed: '订阅令牌刷新失败',
  subscription_concurrency_exceeded: '订阅账号已达并发上限',
  subscription_rate_limited: '订阅账号限流冷却中',
  subscription_project_missing: 'Antigravity 账号未初始化项目',
  response_too_large: '非流式响应超出大小限制',
  usage_missing: '上游未返回计费用量',
  usage_not_final: '上游未返回完整最终用量',
  invalid_usage: '上游用量格式或计数无效',
  unsupported_usage: '上游报告了未覆盖的用量或工具费用',
  usage_observation_limit: '上游响应超出用量观察容量',
  upstream_error: '上游返回错误',
  upstream_http_error: '上游返回失败的 HTTP 状态',
  upstream_unreachable: '无法连接上游',
  upstream_timeout: '等待上游响应超时',
  upstream_idle_timeout: '上游流式响应超时',
  upstream_disconnected: '上游连接中断',
  client_disconnected: '客户端断开连接',
  request_cancelled: '请求已取消',
  server_shutdown: '服务关闭导致请求中断',
  process_interrupted: '服务重启导致请求中断',
  empty_response: '上游返回空响应',
  unexpected_response_type: '上游响应类型与请求不符',
  upstream_redirect: '上游返回不支持的重定向',
  gateway_error: '网关调用上游失败',
  billing_processing_failed: '计费处理失败，需人工核对',
  price_unconfigured: '保存的价格快照无法计算费用',
};

export function requestErrorMessage(code: string | null | undefined) {
  return code ? requestErrors[code] : undefined;
}
