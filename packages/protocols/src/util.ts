import { GatewayError } from './errors.ts';
import type { Data, RequestTarget } from './types.ts';

export const object = (value: unknown): Data | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : undefined;

/** 去掉值为 null 的字段。上游用 null 表示没有报告，合并流式用量时不能覆盖此前报告的值。 */
export const reportedFields = (value: unknown): Data =>
  Object.fromEntries(Object.entries(object(value) ?? {}).filter(([, item]) => item !== null));

/** 按点分隔的路径读取嵌套字段。 */
export function valueAt(body: Data, path: string): unknown {
  let value: unknown = body;
  for (const key of path.split('.')) value = object(value)?.[key];
  return value;
}

/** 非负安全整数转为 bigint，其余返回 undefined。 */
export const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;

/** 拼接上游地址；渠道地址已以 /v1 结尾时不重复版本段。 */
export function versionedUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${base.endsWith('/v1') ? path.slice(3) : path}`;
}

/** 模型和流式选项位于请求体的协议使用的目标解析。 */
export function bodyTarget(body: Data): RequestTarget {
  if (
    typeof body.model !== 'string' ||
    !body.model ||
    body.model.length > 128 ||
    (body.stream !== undefined && typeof body.stream !== 'boolean')
  )
    throw new GatewayError(400, 'invalid_request', 'A model name and a boolean stream option are required');
  return { model: body.model, streaming: body.stream === true };
}

/** 模型名位于请求体 model 字段的协议改用另一个模型名。 */
export const withBodyModel = (target: RequestTarget, body: Data, model: string) => ({
  target: { ...target, model },
  body: { ...body, model },
});

/** 函数和自定义工具在各协议中写法一致。 */
export const isFunctionTool = (tool: Data) => tool.type === 'function' || tool.type === 'custom';

/** 消息数组中的对象，供 Chat Completions 和 Messages 遍历内容。 */
export const messageObjects = (body: Data): Data[] =>
  Array.isArray(body.messages) ? body.messages.filter((message): message is Data => object(message) !== undefined) : [];

/** 用量中出现未定价的音视频或非输入方向的图像 Token 时，费用无法按文本价格结算。 */
export function hasUnpricedMedia(
  raw: Data,
  inputDetails: Data | undefined,
  { allowInputAudio = false }: { allowInputAudio?: boolean } = {},
): boolean {
  const outputDetails = [object(raw.completion_tokens_details), object(raw.output_tokens_details)];
  const unpricedInputKeys = allowInputAudio ? ['video_tokens'] : ['audio_tokens', 'video_tokens'];
  const unpricedOutputKeys = ['audio_tokens', 'video_tokens', 'image_tokens'];
  return (
    (inputDetails !== undefined &&
      unpricedInputKeys.some((key) => typeof inputDetails[key] === 'number' && inputDetails[key] > 0)) ||
    // 输入图像（以及放行输入音频的协议中的输入音频）已包含在输入总量中；输出方向和未标明方向的媒体费用仍需核对。
    [raw, ...outputDetails].some(
      (part) => part && unpricedOutputKeys.some((key) => typeof part[key] === 'number' && part[key] > 0),
    )
  );
}
