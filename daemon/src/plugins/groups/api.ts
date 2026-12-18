import { createRoute, z } from '@hono/zod-openapi';

import {
  type ApiAuth,
  adminErrors,
  createApi,
  errorResponse,
  jsonBody,
  jsonResponse,
  userIdParams,
} from '../../openapi/common.ts';
import type { GroupService } from './service.ts';

const groupSummarySchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
  })
  .meta({ id: 'UserGroupSummary' });

const groupSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    memberCount: z.number().int().meta({ description: '成员数量' }),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'UserGroup' });

const setUserGroupsBody = z
  .object({
    groupIds: z.array(z.uuid()).max(100).meta({ description: '用户所属的全部用户组标识，覆盖原有分组' }),
    sync: z
      .boolean()
      .default(false)
      .meta({ description: '是否为新加入的组同步现有成员共有的渠道授权和屏蔽；默认 false' }),
  })
  .meta({ id: 'SetUserGroups' });

const notFound = errorResponse('用户不存在或已删除');

export function groupApi(groups: GroupService, auth: ApiAuth) {
  const read = auth.admin('users:read');
  const write = auth.admin('users:write');
  return createApi()
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/groups',
        tags: ['Users'],
        summary: '用户组列表',
        description: '全部用户组，按名称升序。需要权限 `users:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        responses: {
          200: jsonResponse(z.object({ items: z.array(groupSchema) }).meta({ id: 'UserGroupList' }), '用户组列表'),
          ...adminErrors,
        },
      }),
      async (c) => {
        const items = (await groups.list()).map(({ id, name, memberCount, createdAt }) => ({
          id,
          name,
          memberCount,
          createdAt,
        }));
        return c.json({ items }, 200);
      },
    )
    .openapi(
      createRoute({
        method: 'get',
        path: '/admin/users/{userId}/groups',
        tags: ['Users'],
        summary: '用户所属的用户组',
        description: '返回未删除用户当前所属的用户组，按名称升序。需要权限 `users:read`。',
        security: read.security,
        middleware: [read.middleware] as const,
        request: { params: userIdParams },
        responses: {
          200: jsonResponse(
            z.object({ items: z.array(groupSummarySchema) }).meta({ id: 'UserMembershipList' }),
            '用户所属的用户组',
          ),
          400: errorResponse('用户标识无效'),
          ...adminErrors,
          404: notFound,
        },
      }),
      async (c) => {
        const items = (await groups.activeUserGroups(c.req.valid('param').userId)).map(({ id, name }) => ({
          id,
          name,
        }));
        return c.json({ items }, 200);
      },
    )
    .openapi(
      createRoute({
        method: 'put',
        path: '/admin/users/{userId}/groups',
        tags: ['Users'],
        summary: '设置用户所属的用户组',
        description:
          '适用于普通用户。以提供的 `groupIds` 覆盖该用户的分组；`sync` 为 true 时为新加入的组同步现有成员共有的渠道授权和屏蔽。需要权限 `users:write`。',
        security: write.security,
        middleware: [write.middleware] as const,
        request: {
          params: userIdParams,
          body: jsonBody(setUserGroupsBody),
        },
        responses: {
          200: jsonResponse(
            z
              .object({
                groups: z.array(groupSummarySchema),
                joined: z.number().int().meta({ description: '新加入的用户组数量' }),
                left: z.number().int().meta({ description: '移出的用户组数量' }),
                syncedChannels: z.number().int().meta({ description: '同步的渠道授权和屏蔽数量' }),
              })
              .meta({ id: 'UserMembershipUpdated' }),
            '更新后的分组状态',
          ),
          400: errorResponse('参数无效，或包含不存在的用户组'),
          401: adminErrors[401],
          403: errorResponse('令牌缺少所需权限，或目标是管理员'),
          404: notFound,
        },
      }),
      async (c) => {
        const { userId } = c.req.valid('param');
        const { groupIds, sync } = c.req.valid('json');
        const result = await groups.setUserGroups(c.get('principal'), userId, groupIds, sync);
        const current = (await groups.activeUserGroups(userId)).map(({ id, name }) => ({ id, name }));
        return c.json(
          {
            groups: current,
            joined: result.joined,
            left: result.left,
            syncedChannels: result.syncedChannels,
          },
          200,
        );
      },
    );
}
