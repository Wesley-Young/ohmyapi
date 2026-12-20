import { Badge, Box, Grid, Heading, HStack, Stack, Text } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';

import { adminScopeLabels, adminScopes } from '../lib/admin-scopes';
import { formError, localDate } from '../lib/format';
import { textColor } from '../lib/theme';
import { queryClient, trpc, trpcClient } from '../lib/trpc';
import { AdminTokenForm } from './admin-token-form';
import { ConfirmAction, ErrorText, Loading, PrimaryButton } from './ui';

const tokenOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  lg: 'minmax(0, 1.2fr) minmax(0, 2.8fr) 44px',
};
const tokenOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  lg: `"identity metrics actions"`,
};
const tokenMetricColumns = {
  base: 'minmax(0, 1fr)',
  sm: 'repeat(2, minmax(0, 1fr))',
  lg: 'minmax(0, 1.4fr) minmax(120px, 0.9fr) minmax(120px, 0.9fr)',
};

/** 当前管理员的公开 API 管理令牌。 */
export function AdminTokens() {
  const [creating, setCreating] = useState(false);
  const tokens = useQuery(trpc.admin.tokens.list.queryOptions());
  return (
    <Stack gap="4">
      <HStack justify="space-between" gap="4" flexWrap="wrap">
        <Heading as="h2" fontSize="lg">
          管理令牌
        </Heading>
        <PrimaryButton size="sm" onClick={() => setCreating(true)}>
          创建令牌
        </PrimaryButton>
      </HStack>
      <ErrorText>{formError(tokens.error)?.message}</ErrorText>
      {creating && <AdminTokenForm onClose={() => setCreating(false)} />}
      {tokens.isPending ? (
        <Loading />
      ) : tokens.data?.length ? (
        <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
          <Grid
            display={{ base: 'none', lg: 'grid' }}
            templateColumns={tokenOuterColumns}
            columnGap={{ base: '3', xl: '5' }}
            px={{ base: '3.5', xl: '4' }}
            py="2"
            bg="bg.subtle"
            borderBottomWidth="1px"
            borderColor="border"
            fontSize="xs"
            fontWeight="500"
            color="fg.muted"
            aria-hidden="true"
          >
            <Text>名称</Text>
            <Grid templateColumns={tokenMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
              <Text>权限</Text>
              <Text>有效期</Text>
              <Text>最近使用</Text>
            </Grid>
            <Box />
          </Grid>
          <Box>
            {tokens.data.map((token) => {
              const expired = token.expiresAt !== null && new Date(token.expiresAt).getTime() <= Date.now();
              return (
                <Box
                  key={token.id}
                  as="article"
                  aria-label={token.name}
                  bg={expired ? 'bg.subtle' : 'bg.panel'}
                  borderTopWidth="1px"
                  borderColor="border.muted"
                  _first={{ borderTopWidth: '0' }}
                  transition="background-color 0.15s ease"
                  css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                  _hover={{ bg: expired ? undefined : 'bg.subtle' }}
                >
                  <Grid
                    templateColumns={tokenOuterColumns}
                    templateAreas={tokenOuterAreas}
                    columnGap={{ base: '3', xl: '5' }}
                    rowGap="2.5"
                    px={{ base: '3.5', xl: '4' }}
                    py="2.5"
                    alignItems="center"
                  >
                    <Stack gridArea="identity" gap="0.5" minW="0">
                      <Text fontSize="sm" fontWeight="600" color={expired ? 'fg.muted' : textColor} truncate>
                        {token.name}
                      </Text>
                      <Text fontFamily="mono" fontSize="xs" color="fg.muted" truncate>
                        oma_admin_…{token.hint}
                      </Text>
                    </Stack>

                    <Grid
                      gridArea="metrics"
                      templateColumns={tokenMetricColumns}
                      columnGap={{ base: '3', xl: '5' }}
                      rowGap="2"
                      alignItems="center"
                      minW="0"
                    >
                      <HStack gap="1.5" flexWrap="wrap" minW="0">
                        <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                          权限
                        </Text>
                        <Text
                          fontSize="sm"
                          color={expired ? 'fg.muted' : textColor}
                          title={adminScopes.filter((scope) => token.scopes.includes(scope)).join(', ')}
                        >
                          {adminScopes
                            .filter((scope) => token.scopes.includes(scope))
                            .map((scope) => adminScopeLabels[scope])
                            .join('、')}
                        </Text>
                      </HStack>

                      <HStack gap="1.5" flexWrap="wrap" minW="0">
                        <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                          有效期
                        </Text>
                        <Text
                          fontSize="sm"
                          color={expired ? 'fg.muted' : textColor}
                          fontVariantNumeric="tabular-nums"
                          truncate
                        >
                          {token.expiresAt ? localDate(token.expiresAt) : '长期'}
                        </Text>
                        {expired && (
                          <Badge flexShrink="0" colorPalette="red">
                            已过期
                          </Badge>
                        )}
                      </HStack>

                      <HStack gap="1.5" minW="0">
                        <Text as="span" display={{ base: 'inline', lg: 'none' }} fontSize="xs" color="fg.muted">
                          最近使用
                        </Text>
                        <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums" truncate>
                          {token.lastUsedAt ? localDate(token.lastUsedAt) : '从未使用'}
                        </Text>
                      </HStack>
                    </Grid>

                    <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', lg: 'center' }}>
                      <ConfirmAction
                        label="吊销"
                        icon={<Trash2 size={16} aria-hidden="true" />}
                        danger
                        description={`吊销「${token.name}」后，使用它的程序将立即无法调用 API，且无法恢复。`}
                        action={() => trpcClient.admin.tokens.revoke.mutate({ tokenId: token.id })}
                        onSuccess={() => queryClient.invalidateQueries(trpc.admin.tokens.list.queryFilter())}
                      />
                    </HStack>
                  </Grid>
                </Box>
              );
            })}
          </Box>
        </Box>
      ) : (
        <Text color="fg.muted" fontSize="sm">
          暂无令牌
        </Text>
      )}
    </Stack>
  );
}
