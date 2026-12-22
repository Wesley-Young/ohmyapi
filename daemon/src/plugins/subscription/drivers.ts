import type { SubscriptionProvider } from '../database/schema/index.ts';
import { createAntigravityDriver } from './antigravity/driver.ts';
import { createClaudeDriver } from './claude/driver.ts';
import type { SubscriptionDriver, SubscriptionDriverContext } from './driver.ts';
import { createOpenAIDriver } from './openai/driver.ts';
import { createZhipuDriver } from './zhipu/driver.ts';

export type SubscriptionDrivers = Record<SubscriptionProvider, SubscriptionDriver>;

/** 注册各订阅平台驱动；新增平台只需在此处加入驱动实现与能力声明。 */
export function createSubscriptionDrivers(ctx: SubscriptionDriverContext): SubscriptionDrivers {
  return {
    openai: createOpenAIDriver(ctx),
    claude: createClaudeDriver(ctx),
    antigravity: createAntigravityDriver(ctx),
    zhipu: createZhipuDriver(ctx),
  };
}
