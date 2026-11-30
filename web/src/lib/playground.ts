import { Chat } from '@ai-sdk/react';
import type { RouterOutputs } from '@ohmyapi/daemon/trpc';
import { type ChatTransport, streamText, toUIMessageStream, type UIMessage } from 'ai';

import { queryClient, trpc } from './trpc';

export type PlaygroundChannel = RouterOutputs['playground']['options'][number];
export type PlaygroundModel = PlaygroundChannel['models'][number];
export type PlaygroundEndpoint = PlaygroundModel['endpoints'][number];
export type PlaygroundOutputKind = PlaygroundModel['outputKind'];
export type PlaygroundMode = 'chat' | 'image';
export type ImageOperation = 'generate' | 'edit';
export type ImageModelChoice = { channelId: string; modelId: string };

/** 每条回复保留本轮使用的模型及 SDK 在完成时返回的 Token 用量。 */
export type PlaygroundMessage = UIMessage<{
  model?: string;
  usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
}>;
/** 发送消息时使用的渠道、模型和协议，由页面在选择变化后更新。 */
export type PlaygroundSelection = {
  channel?: PlaygroundChannel;
  model?: PlaygroundModel;
  endpoint?: PlaygroundEndpoint;
};
/** 保存在 localStorage 的选择，只保存 ID、模式和协议。 */
export type StoredPlaygroundSelection = {
  mode?: PlaygroundMode;
  channelId?: string;
  modelId?: string;
  endpoint?: string;
  imageGenerate?: ImageModelChoice;
  imageEdit?: ImageModelChoice;
};

export type ImageSource = {
  id: string;
  name: string;
  src: string;
  objectUrl: boolean;
  file?: File;
  remoteUrl?: string;
};

export type GeneratedImage = {
  id: string;
  src: string;
  objectUrl: boolean;
  blob?: Blob;
  mimeType: string;
  filename: string;
  remoteUrl?: string;
  revisedPrompt?: string;
};

export type ImageUsage = {
  generatedImages: number;
  inputTokens?: number;
  outputTokens?: number;
};

export type ImageTurn = {
  id: string;
  operation: ImageOperation;
  channelId: string;
  channelName: string;
  modelId: string;
  modelName: string;
  prompt: string;
  sources: ImageSource[];
  n: number;
  size?: string;
  quality?: string;
  status: 'pending' | 'done' | 'error';
  images: GeneratedImage[];
  usage?: ImageUsage;
  error?: string;
};

export const MAX_IMAGE_SOURCES = 8;
export const MAX_IMAGE_TOTAL_BYTES = 24 * 1024 * 1024;

export function filterPlaygroundChannels(
  channels: readonly PlaygroundChannel[] | undefined,
  outputKind: PlaygroundOutputKind,
): PlaygroundChannel[] {
  if (!channels?.length) return [];
  const filtered: PlaygroundChannel[] = [];
  for (const channel of channels) {
    const models = channel.models.filter((model) => model.outputKind === outputKind);
    if (models.length) filtered.push({ ...channel, models });
  }
  return filtered;
}

const generateDefaultPattern = /(^|\/)gpt-image-(?:.*-)?flare$/i;
const editDefaultPattern = /(^|\/)gpt-image-(?:.*-)?sunburst$/i;
const modelVersionCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export function resolveImageSelection(
  channels: readonly PlaygroundChannel[],
  choice: ImageModelChoice | undefined,
  operation: ImageOperation,
  options?: { preferredChannelId?: string; fallback?: { channel: PlaygroundChannel; model: PlaygroundModel } },
): { channel: PlaygroundChannel; model: PlaygroundModel } | undefined {
  if (!channels.length) return undefined;
  if (choice) {
    const channel = channels.find((item) => item.id === choice.channelId);
    const model = channel?.models.find((item) => item.id === choice.modelId);
    if (channel && model) return { channel, model };
  }
  const preferredChannelId = options?.preferredChannelId;
  const pattern = operation === 'edit' ? editDefaultPattern : generateDefaultPattern;
  const matches: { channel: PlaygroundChannel; model: PlaygroundModel }[] = [];
  for (const channel of channels) {
    for (const model of channel.models) {
      if (pattern.test(model.name)) matches.push({ channel, model });
    }
  }
  if (matches.length) {
    matches.sort(
      (a, b) =>
        Number(b.channel.id === preferredChannelId) - Number(a.channel.id === preferredChannelId) ||
        modelVersionCollator.compare(b.model.name, a.model.name),
    );
    return matches[0];
  }
  if (operation === 'edit' && options?.fallback) return options.fallback;
  if (operation === 'generate') {
    const nonEdit: { channel: PlaygroundChannel; model: PlaygroundModel }[] = [];
    for (const channel of channels) {
      for (const model of channel.models) {
        if (!editDefaultPattern.test(model.name)) nonEdit.push({ channel, model });
      }
    }
    if (nonEdit.length) {
      const preferred = preferredChannelId ? nonEdit.find((item) => item.channel.id === preferredChannelId) : undefined;
      return preferred ?? nonEdit[0];
    }
  }
  const preferredChannel = preferredChannelId ? channels.find((item) => item.id === preferredChannelId) : undefined;
  const firstChannel = preferredChannel ?? channels[0];
  const firstModel = firstChannel?.models[0];
  return firstChannel && firstModel ? { channel: firstChannel, model: firstModel } : undefined;
}

export function messageText(message: PlaygroundMessage) {
  return message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
}

const playgroundFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  for (const name of ['authorization', 'x-api-key', 'x-goog-api-key']) headers.delete(name);
  headers.set('X-Ohmyapi-Request', '1');
  const response = await fetch(input, { ...init, headers, credentials: 'same-origin' });
  if (response.status === 401) void queryClient.invalidateQueries(trpc.auth.me.queryFilter());
  return response;
};

function playgroundTransport(selection: PlaygroundSelection): ChatTransport<PlaygroundMessage> {
  return {
    async sendMessages({ messages, abortSignal }) {
      const { channel, model: selectedModel, endpoint } = selection;
      if (!channel || !selectedModel || !endpoint || endpoint === '/v1/images')
        throw new Error('请选择可用的渠道和模型');
      const base = `${window.location.origin}/api/playground/${channel.id}`;
      // SDK 要求填写凭据；走控制台入口时只发送登录 Cookie 和同源校验头。
      const settings = { baseURL: `${base}/v1`, apiKey: 'playground', fetch: playgroundFetch };
      const model =
        endpoint === '/v1/responses'
          ? (await import('@ai-sdk/openai')).createOpenAI(settings).responses(selectedModel.name)
          : endpoint === '/v1/messages'
            ? (await import('@ai-sdk/anthropic')).createAnthropic(settings).messages(selectedModel.name)
            : endpoint === '/v1beta/generateContent'
              ? (await import('@ai-sdk/google'))
                  .createGoogleGenerativeAI({ ...settings, baseURL: `${base}/v1beta` })
                  .chat(selectedModel.name)
              : (await import('@ai-sdk/openai-compatible'))
                  .createOpenAICompatible({ ...settings, name: 'ohmyapi', includeUsage: true })
                  .chatModel(selectedModel.name);

      const result = streamText({
        model,
        // 每轮发送完整文字历史，避免引用供应商保存的消息或推理状态。
        messages: messages
          .map((message) => ({ role: message.role, content: messageText(message) }))
          .filter((message) => message.content.trim().length > 0),
        abortSignal,
        maxRetries: 0,
        // Messages 要求输出上限；其余协议保留上游缺省行为。
        maxOutputTokens:
          endpoint === '/v1/messages' ? Math.min(4096, selectedModel.outputTokenLimit ?? 4096) : undefined,
        providerOptions: endpoint === '/v1/responses' ? { openai: { store: false } } : undefined,
        onError: () => {},
      });
      return toUIMessageStream({
        stream: result.stream,
        originalMessages: messages,
        messageMetadata: ({ part }) => {
          if (part.type === 'start') return { model: selectedModel.name };
          if (part.type === 'finish' && part.finishReason !== 'error') {
            const { inputTokens, outputTokens, inputTokenDetails } = part.totalUsage;
            return {
              usage: {
                input: inputTokens,
                output: outputTokens,
                cacheRead: inputTokenDetails.cacheReadTokens,
                cacheWrite: inputTokenDetails.cacheWriteTokens,
              },
            };
          }
        },
        sendReasoning: false,
        sendSources: false,
        onError: (error) => (error instanceof Error ? error.message : '请求失败，请重试'),
      });
    },
    async reconnectToStream() {
      return null;
    },
  };
}

let session: { userId: string; chat: Chat<PlaygroundMessage>; selection: PlaygroundSelection } | undefined;

/** 当前用户的 Playground 对话会话。只保存在内存中：切换页面后保留，刷新或切换账号后丢弃。 */
export function playgroundSession(userId: string) {
  if (session?.userId !== userId) {
    void session?.chat.stop();
    const selection: PlaygroundSelection = {};
    session = {
      userId,
      selection,
      chat: new Chat<PlaygroundMessage>({
        transport: playgroundTransport(selection),
        onFinish: () => {
          void queryClient.invalidateQueries(trpc.wallet.pathFilter());
          void queryClient.invalidateQueries(trpc.requests.pathFilter());
        },
      }),
    };
  }
  return session;
}

const imageExtensionPattern = /\.(png|jpe?g|webp|gif)$/i;

export function isSupportedImageFile(file: File): boolean {
  return file.type.startsWith('image/') || imageExtensionPattern.test(file.name);
}

function extensionForMime(mime: string): string {
  switch (mime.toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'png';
  }
}

function mimeFromFormat(format?: string): string | undefined {
  switch (format?.trim().toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpeg':
    case 'jpg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return undefined;
  }
}

function detectImageMime(bytes: Uint8Array, formatHint?: string): string {
  const hinted = mimeFromFormat(formatHint);
  if (hinted) return hinted;
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp';
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38)
    return 'image/gif';
  return 'image/png';
}

function decodeBase64Image(raw: string, formatHint?: string): { blob: Blob; mimeType: string } {
  const match = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  const explicitMime = match?.[1];
  const base64 = (match?.[2] ?? raw).replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const mimeType = explicitMime ?? detectImageMime(bytes, formatHint);
  return { blob: new Blob([bytes], { type: mimeType }), mimeType };
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('无法读取图片文件'));
    };
    reader.onerror = () => reject(new Error('无法读取图片文件'));
    reader.readAsDataURL(file);
  });
}

export function createImageSourceFromFile(file: File): ImageSource {
  return {
    id: crypto.randomUUID(),
    name: file.name || `image.${extensionForMime(file.type)}`,
    src: URL.createObjectURL(file),
    objectUrl: true,
    file,
  };
}

export function createImageSourceFromGenerated(image: GeneratedImage): ImageSource {
  if (image.blob) {
    const file = new File([image.blob], image.filename, { type: image.mimeType });
    return {
      id: crypto.randomUUID(),
      name: image.filename,
      src: URL.createObjectURL(file),
      objectUrl: true,
      file,
    };
  }
  return {
    id: crypto.randomUUID(),
    name: image.filename,
    src: image.src,
    objectUrl: false,
    remoteUrl: image.remoteUrl ?? image.src,
  };
}

export function cloneImageSource(source: ImageSource): ImageSource {
  if (source.file) return createImageSourceFromFile(source.file);
  return { ...source, id: crypto.randomUUID(), objectUrl: false };
}

function revokeSource(source: ImageSource) {
  if (source.objectUrl) URL.revokeObjectURL(source.src);
}

function revokeGenerated(image: GeneratedImage) {
  if (image.objectUrl) URL.revokeObjectURL(image.src);
}

export async function downloadGeneratedImage(image: GeneratedImage) {
  if (image.blob) {
    const link = document.createElement('a');
    link.href = image.src;
    link.download = image.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  const url = image.remoteUrl ?? image.src;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = image.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

async function resolveSourceFile(source: ImageSource, signal?: AbortSignal): Promise<File | undefined> {
  if (source.file) return source.file;
  if (!source.remoteUrl) return undefined;
  try {
    const response = await fetch(source.remoteUrl, { signal });
    if (!response.ok) return undefined;
    const blob = await response.blob();
    const mimeType = blob.type.startsWith('image/') ? blob.type : 'image/png';
    return new File([blob], source.name || `image.${extensionForMime(mimeType)}`, { type: mimeType });
  } catch {
    return undefined;
  }
}

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const data: unknown = await response.json();
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      if (record.error && typeof record.error === 'object') {
        const message = (record.error as Record<string, unknown>).message;
        if (typeof message === 'string' && message.trim()) return message;
      }
      if (typeof record.error === 'string' && record.error.trim()) return record.error;
      if (typeof record.message === 'string' && record.message.trim()) return record.message;
    }
  } catch {
    // 响应不是 JSON 时回退到状态码文案。
  }
  return `请求失败（HTTP ${response.status}）`;
}

async function callImageApi(params: {
  channelId: string;
  modelName: string;
  operation: ImageOperation;
  prompt: string;
  sources: ImageSource[];
  n: number;
  size?: string;
  quality?: string;
  signal: AbortSignal;
}): Promise<{ images: GeneratedImage[]; usage: ImageUsage }> {
  const { channelId, modelName, operation, prompt, sources, n, size, quality, signal } = params;
  const base = `${window.location.origin}/api/playground/${channelId}/v1/images`;
  let response: Response;
  if (operation === 'edit') {
    const resolvedFiles = await Promise.all(sources.map((source) => resolveSourceFile(source, signal)));
    const allFiles = resolvedFiles.every((file): file is File => Boolean(file));
    if (allFiles) {
      const form = new FormData();
      form.append('model', modelName);
      form.append('prompt', prompt);
      if (n > 1) form.append('n', String(n));
      if (size) form.append('size', size);
      if (quality) form.append('quality', quality);
      const field = resolvedFiles.length === 1 ? 'image' : 'image[]';
      for (const file of resolvedFiles) form.append(field, file, file.name);
      response = await playgroundFetch(`${base}/edits`, { method: 'POST', body: form, signal });
    } else {
      const images = await Promise.all(
        sources.map(async (source, index) => {
          const file = resolvedFiles[index];
          return { image_url: file ? await fileToDataUrl(file) : source.remoteUrl };
        }),
      );
      const body: Record<string, unknown> = { model: modelName, prompt, images };
      if (n > 1) body.n = n;
      if (size) body.size = size;
      if (quality) body.quality = quality;
      response = await playgroundFetch(`${base}/edits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    }
  } else {
    const body: Record<string, unknown> = { model: modelName, prompt };
    if (n > 1) body.n = n;
    if (size) body.size = size;
    if (quality) body.quality = quality;
    response = await playgroundFetch(`${base}/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  }

  if (!response.ok) throw new Error(await parseErrorMessage(response));
  const payload = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    output_format?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
    error?: { message?: string };
  };
  if (payload.error?.message) throw new Error(payload.error.message);
  const items = Array.isArray(payload.data) ? payload.data : [];
  const timestamp = Date.now();
  const images: GeneratedImage[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const suffix = items.length > 1 ? `-${index + 1}` : '';
    if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
      const { blob, mimeType } = decodeBase64Image(item.b64_json, payload.output_format);
      images.push({
        id: crypto.randomUUID(),
        src: URL.createObjectURL(blob),
        objectUrl: true,
        blob,
        mimeType,
        filename: `ohmyapi-${timestamp}${suffix}.${extensionForMime(mimeType)}`,
        revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
      });
    } else if (typeof item.url === 'string' && item.url.trim()) {
      const url = item.url.trim();
      if (url.startsWith('data:image/')) {
        const { blob, mimeType } = decodeBase64Image(url, payload.output_format);
        images.push({
          id: crypto.randomUUID(),
          src: URL.createObjectURL(blob),
          objectUrl: true,
          blob,
          mimeType,
          filename: `ohmyapi-${timestamp}${suffix}.${extensionForMime(mimeType)}`,
          revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
        });
      } else {
        images.push({
          id: crypto.randomUUID(),
          src: url,
          objectUrl: false,
          mimeType: mimeFromFormat(payload.output_format) ?? 'image/png',
          filename: `ohmyapi-${timestamp}${suffix}.${extensionForMime(mimeFromFormat(payload.output_format) ?? 'image/png')}`,
          remoteUrl: url,
          revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
        });
      }
    }
  }
  if (!images.length) throw new Error('上游未返回图片数据');
  const usage: ImageUsage = {
    generatedImages: images.length,
    inputTokens: typeof payload.usage?.input_tokens === 'number' ? payload.usage.input_tokens : undefined,
    outputTokens: typeof payload.usage?.output_tokens === 'number' ? payload.usage.output_tokens : undefined,
  };
  return { images, usage };
}

export type ImageSessionSnapshot = {
  turns: readonly ImageTurn[];
  draftSources: readonly ImageSource[];
  busy: boolean;
};

export class PlaygroundImageSession {
  readonly userId: string;
  private turns: ImageTurn[] = [];
  private draftSources: ImageSource[] = [];
  private abortController?: AbortController;
  private snapshot: ImageSessionSnapshot = { turns: [], draftSources: [], busy: false };
  private readonly listeners = new Set<() => void>();

  constructor(userId: string) {
    this.userId = userId;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = {
      turns: this.turns,
      draftSources: this.draftSources,
      busy: Boolean(this.abortController),
    };
    for (const listener of this.listeners) listener();
  }

  addFiles(files: readonly File[]): string | undefined {
    const valid: File[] = [];
    for (const file of files) {
      if (!isSupportedImageFile(file)) return '请上传 PNG、JPEG、WebP 或 GIF 图片';
      valid.push(file);
    }
    if (!valid.length) return undefined;
    if (this.draftSources.length + valid.length > MAX_IMAGE_SOURCES) {
      return `最多同时添加 ${MAX_IMAGE_SOURCES} 张参考图`;
    }
    const currentBytes = this.draftSources.reduce((sum, item) => sum + (item.file?.size ?? 0), 0);
    const addedBytes = valid.reduce((sum, file) => sum + file.size, 0);
    if (currentBytes + addedBytes > MAX_IMAGE_TOTAL_BYTES) {
      return '图片总大小不能超过 24 MB';
    }
    this.draftSources = [...this.draftSources, ...valid.map(createImageSourceFromFile)];
    this.emit();
    return undefined;
  }

  setSourceFromGenerated(image: GeneratedImage) {
    for (const source of this.draftSources) revokeSource(source);
    this.draftSources = [createImageSourceFromGenerated(image)];
    this.emit();
  }

  removeDraftSource(id: string) {
    const removed = this.draftSources.find((item) => item.id === id);
    if (!removed) return;
    revokeSource(removed);
    this.draftSources = this.draftSources.filter((item) => item.id !== id);
    this.emit();
  }

  clearDraftSources() {
    if (!this.draftSources.length) return;
    for (const source of this.draftSources) revokeSource(source);
    this.draftSources = [];
    this.emit();
  }

  stop() {
    if (!this.abortController) return;
    this.abortController.abort();
    this.abortController = undefined;
    for (const turn of this.turns) {
      if (turn.status !== 'pending') continue;
      for (const source of turn.sources) revokeSource(source);
    }
    this.turns = this.turns.filter((turn) => turn.status !== 'pending');
    this.emit();
  }

  clear() {
    this.stop();
    for (const turn of this.turns) {
      for (const source of turn.sources) revokeSource(source);
      for (const image of turn.images) revokeGenerated(image);
    }
    this.turns = [];
    this.clearDraftSources();
    this.emit();
  }

  async submit(params: {
    channel: PlaygroundChannel;
    model: PlaygroundModel;
    prompt: string;
    n: number;
    size?: string;
    quality?: string;
    sources?: ImageSource[];
    consumeDraft?: boolean;
  }) {
    if (this.abortController) return;
    const sources = params.sources
      ? params.sources.map(cloneImageSource)
      : params.consumeDraft
        ? this.draftSources
        : [];
    if (params.consumeDraft) this.draftSources = [];
    const operation: ImageOperation = sources.length > 0 ? 'edit' : 'generate';
    const turnId = crypto.randomUUID();
    const turn: ImageTurn = {
      id: turnId,
      operation,
      channelId: params.channel.id,
      channelName: params.channel.name,
      modelId: params.model.id,
      modelName: params.model.name,
      prompt: params.prompt,
      sources,
      n: params.n,
      size: params.size,
      quality: params.quality,
      status: 'pending',
      images: [],
    };
    const controller = new AbortController();
    this.abortController = controller;
    this.turns = [...this.turns, turn];
    this.emit();

    try {
      const { images, usage } = await callImageApi({
        channelId: params.channel.id,
        modelName: params.model.name,
        operation,
        prompt: params.prompt,
        sources,
        n: params.n,
        size: params.size,
        quality: params.quality,
        signal: controller.signal,
      });
      if (this.abortController !== controller) {
        for (const image of images) revokeGenerated(image);
        return;
      }
      this.abortController = undefined;
      this.turns = this.turns.map((item) => (item.id === turnId ? { ...item, status: 'done', images, usage } : item));
      this.emit();
    } catch (error) {
      if (controller.signal.aborted || this.abortController !== controller) return;
      this.abortController = undefined;
      const message = error instanceof Error ? error.message : '请求失败，请重试';
      this.turns = this.turns.map((item) => (item.id === turnId ? { ...item, status: 'error', error: message } : item));
      this.emit();
    } finally {
      void queryClient.invalidateQueries(trpc.wallet.pathFilter());
      void queryClient.invalidateQueries(trpc.requests.pathFilter());
    }
  }
}

let imageSession: PlaygroundImageSession | undefined;

/** 当前用户的 Playground 生图会话。只保存在内存中：切换页面后保留，刷新或切换账号后丢弃。 */
export function playgroundImageSession(userId: string) {
  if (imageSession?.userId !== userId) {
    imageSession?.clear();
    imageSession = new PlaygroundImageSession(userId);
  }
  return imageSession;
}

const selectionStorageKey = (userId: string) => `ohmyapi:playground:${userId}`;
const optionalString = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
const optionalChoice = (value: unknown): ImageModelChoice | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const channelId = optionalString(record.channelId);
  const modelId = optionalString(record.modelId);
  return channelId && modelId ? { channelId, modelId } : undefined;
};

/** 读取用户上次的渠道、模型和协议选择；存储不可用或内容无效时返回空选择。 */
export function loadPlaygroundSelection(userId: string): StoredPlaygroundSelection {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(selectionStorageKey(userId)) ?? 'null');
    if (!value || typeof value !== 'object') return {};
    const stored = value as Record<string, unknown>;
    return {
      mode: stored.mode === 'image' ? 'image' : stored.mode === 'chat' ? 'chat' : undefined,
      channelId: optionalString(stored.channelId),
      modelId: optionalString(stored.modelId),
      endpoint: optionalString(stored.endpoint),
      imageGenerate: optionalChoice(stored.imageGenerate),
      imageEdit: optionalChoice(stored.imageEdit),
    };
  } catch {
    return {};
  }
}

export function savePlaygroundSelection(userId: string, selection: StoredPlaygroundSelection) {
  try {
    localStorage.setItem(selectionStorageKey(userId), JSON.stringify(selection));
  } catch {
    // 存储不可用时只影响下次打开的默认选择。
  }
}
