import { z } from 'zod';

import { parseMoney } from '../../core/money.ts';
import { pageInput, searchInput } from '../../core/pagination.ts';
import { passwordInput, usernameInput } from '../auth/schemas.ts';

export const userIdInput = z.object({ userId: z.uuid('用户标识无效') });
export const listUsersInput = z.object({ page: pageInput, search: searchInput }).default({ page: 0, search: '' });
export const createUserInput = z.object({
  username: usernameInput,
  password: passwordInput.optional(),
  groupIds: z.array(z.uuid()).max(100).default([]),
  sync: z.boolean().default(true),
  /** 留空时使用 USER_INITIAL_BALANCE。 */
  initialBalance: z
    .string()
    .trim()
    .refine((value) => {
      try {
        return parseMoney(value) >= 0n;
      } catch {
        return false;
      }
    }, '请输入不小于零的金额，最多六位小数')
    .optional(),
  allowOverdraft: z.boolean().default(false),
});
export const renameUserInput = userIdInput.extend({ username: usernameInput });
export const setRoleInput = userIdInput.extend({ role: z.enum(['admin', 'user']) });
export const setStatusInput = userIdInput.extend({ status: z.enum(['active', 'disabled']) });
export const resetPasswordInput = userIdInput.extend({ password: passwordInput });
/** null 表示使用全局配置 GATEWAY_USER_CONCURRENCY。 */
export const userConcurrencyInput = z.number().int().min(1).max(1000).nullable();
export const setConcurrencyInput = userIdInput.extend({ maxConcurrent: userConcurrencyInput });
export const setOverdraftInput = userIdInput.extend({ allowOverdraft: z.boolean() });
