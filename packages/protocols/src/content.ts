import type { RequestContent, RequestContentTurn } from './types.ts';
import { object } from './util.ts';

const imageBlockTypes = new Set(['image', 'image_url', 'input_image']);
const contentToolCallTypes = new Set(['tool_use', 'server_tool_use', 'function_call', 'custom_tool_call']);
const contentTextTypes = new Set(['text', 'input_text', 'output_text']);

/** 收集内容块中的文本；图像只计数，工具调用只记名称，工具结果和推理内容跳过。 */
export function collectContentText(value: unknown, parts: string[], counter: { images: number }): void {
  if (typeof value === 'string') {
    if (value.trim()) parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectContentText(item, parts, counter);
    return;
  }
  const block = object(value);
  if (!block || block.thought === true) return;
  const type = typeof block.type === 'string' ? block.type : undefined;
  if ((type && imageBlockTypes.has(type)) || block.inlineData || block.fileData) {
    counter.images++;
    return;
  }
  const call = type && contentToolCallTypes.has(type) ? block : object(block.functionCall);
  if (call) {
    if (typeof call.name === 'string') parts.push(`[tool call: ${call.name.slice(0, 64)}]`);
    return;
  }
  if ((type === undefined || contentTextTypes.has(type)) && typeof block.text === 'string' && block.text.trim())
    parts.push(block.text);
}

/** 供协议族按统一语义收集系统提示、对话轮次与图像数量。 */
export function createContentCollector() {
  const counter = { images: 0 };
  const system: string[] = [];
  const turns: RequestContentTurn[] = [];
  return {
    setImages(count: number) {
      counter.images = count;
    },
    push(role: string | undefined, value: unknown) {
      const parts: string[] = [];
      collectContentText(value, parts, counter);
      const text = parts.join('\n');
      if (!text) return;
      if (role === 'system' || role === 'developer') system.push(text);
      else if (role === 'user' || role === 'assistant' || role === 'model')
        turns.push({ role: role === 'user' ? 'user' : 'assistant', text });
    },
    finish(): RequestContent | undefined {
      if (!turns.some((turn) => turn.role === 'user')) return undefined;
      return { system, turns, images: counter.images };
    },
  };
}

export const isContentToolCallType = (type: unknown): boolean =>
  typeof type === 'string' && contentToolCallTypes.has(type);
