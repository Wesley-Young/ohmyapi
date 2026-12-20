import { type Data, object, objects } from './tools.ts';

export const cacheControl = () => ({ type: 'ephemeral' });

const validCacheControl = (value: unknown) => {
  const control = object(value);
  return control?.type === 'ephemeral' ? control : undefined;
};

const isBareEphemeral = (control: Data) => Object.keys(control).length === 1;

const cacheableBlock = (block: Data) => {
  const type = String(block.type ?? '');
  if (type === 'thinking' || type === 'redacted_thinking') return false;
  if (type === 'text' && block.text === '') return false;
  return true;
};

function findLastCacheTarget(messages: Data[]) {
  const last = messages.findLast((m) => {
    if (!['user', 'assistant'].includes(String(m.role))) return false;
    if (typeof m.content === 'string') return m.content.trim().length > 0;
    const blocks = objects(m.content);
    return blocks.some(cacheableBlock);
  });
  const final = messages.at(-1);
  return last && final?.role === 'system' && typeof final.content === 'string' && final.content.trim() ? final : last;
}

/** 将顶层自动缓存 cache_control 下沉到最后一个可缓存块，对齐 CPA materializeTopLevelCacheControlDoc。 */
function materializeTopLevelCacheControl(body: Data, tools: Data[], system: Data[], messages: Data[]) {
  const top = validCacheControl(body.cache_control);
  if (!top) return false;
  const apply = (block: Data) => {
    const existing = validCacheControl(block.cache_control);
    if (!existing || (isBareEphemeral(existing) && !isBareEphemeral(top))) block.cache_control = structuredClone(top);
    delete body.cache_control;
    return true;
  };
  const target = findLastCacheTarget(messages);
  if (target) {
    if (typeof target.content === 'string') {
      target.content = [{ type: 'text', text: target.content, cache_control: structuredClone(top) }];
      delete body.cache_control;
      return true;
    }
    const block = objects(target.content).findLast(cacheableBlock);
    if (block) return apply(block);
  }
  const sysBlock = system.findLast(cacheableBlock);
  if (sysBlock) return apply(sysBlock);
  const toolBlock = tools.findLast((tool) => tool.defer_loading !== true);
  if (toolBlock) return apply(toolBlock);
  return false;
}

export function prepareCache(body: Data, explicit: boolean) {
  const tools = objects(body.tools);
  const system = objects(body.system);
  const messages = objects(body.messages);
  const materializedInMessages = materializeTopLevelCacheControl(body, tools, system, messages);
  if (!explicit) {
    if (!system.some((b) => validCacheControl(b.cache_control))) {
      const sysTarget = system.findLast(cacheableBlock);
      if (sysTarget) sysTarget.cache_control = cacheControl();
    }
    if (!materializedInMessages) {
      const target = findLastCacheTarget(messages);
      if (target) {
        if (typeof target.content === 'string') target.content = [{ type: 'text', text: target.content }];
        const blocks = objects(target.content);
        if (!blocks.some((b) => validCacheControl(b.cache_control))) {
          const block = blocks.findLast(cacheableBlock);
          if (block) block.cache_control = cacheControl();
        }
      }
    }
  }
  const messageBlocks = messages.flatMap((m) => objects(m.content));
  // 忽略无效或 null 的 cache_control，不占用断点数量。
  const cached = (blocks: Data[]) => blocks.filter((b) => validCacheControl(b.cache_control));
  const sys = cached(system),
    tool = cached(tools),
    msg = cached(messageBlocks);
  let excess = sys.length + tool.length + msg.length - (body.thread != null ? 3 : 4);
  for (const block of [...sys.slice(0, -1), ...tool.slice(0, -1), ...msg, ...sys.slice(-1), ...tool.slice(-1)]) {
    if (excess-- <= 0) break;
    delete block.cache_control;
  }
  let seen5m = false;
  let seenNarrowerScope = false;
  for (const block of [...tools, ...system, ...messageBlocks]) {
    const control = validCacheControl(block.cache_control);
    if (!control) continue;
    // 对齐 CPA normalizeCacheControlScopeDoc：global 只能出现在更窄 scope 之前，否则上游报 400。
    if (control.scope !== 'global') seenNarrowerScope = true;
    else if (seenNarrowerScope) delete control.scope;
    if (explicit) continue;
    if (!control.ttl)
      block.cache_control = {
        type: control.type,
        ttl: '1h',
        ...(control.scope !== undefined ? { scope: control.scope } : {}),
      };
    const current = validCacheControl(block.cache_control);
    if (!current) continue;
    if (current.ttl !== '1h') seen5m = true;
    else if (seen5m) delete current.ttl;
  }
}
