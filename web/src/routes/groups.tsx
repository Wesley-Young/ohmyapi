import { Box, Grid, HStack, Stack, Text } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Settings2, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { GroupDialog } from '../components/group-dialog';
import { GroupForm } from '../components/group-form';
import { IconButton } from '../components/icon-button';
import { ConfirmAction, ErrorText, Loading, NameAction, PrimaryButton, Title } from '../components/ui';
import { refreshGrants } from '../lib/cache';
import { formError, localDate } from '../lib/format';
import { textColor } from '../lib/theme';
import { trpc, trpcClient } from '../lib/trpc';

const groupOuterColumns = {
  base: 'minmax(0, 1fr) auto',
  md: 'minmax(0, 1.6fr) minmax(0, 1.4fr) 108px',
};
const groupOuterAreas = {
  base: `"identity actions" "metrics metrics"`,
  md: `"identity metrics actions"`,
};
const groupMetricColumns = {
  base: 'repeat(2, minmax(0, 1fr))',
  md: '88px minmax(140px, 1fr)',
};

export default function Groups() {
  const data = useQuery(trpc.admin.groups.list.queryOptions());
  const [edit, setEdit] = useState<{ id?: string; name: string }>();
  const [managing, setManaging] = useState<string>();
  return (
    <Stack gap="7">
      <Title
        action={
          <PrimaryButton size="sm" onClick={() => setEdit({ name: '' })}>
            创建用户组
          </PrimaryButton>
        }
      >
        用户组
      </Title>
      {edit && (
        <GroupForm
          key={edit.id ?? 'new'}
          group={edit.id ? { id: edit.id, name: edit.name } : undefined}
          onClose={() => setEdit(undefined)}
          onSaved={(group) => {
            if (!edit.id) setManaging(group.id);
          }}
        />
      )}
      {managing && <GroupDialog key={managing} groupId={managing} onClose={() => setManaging(undefined)} />}
      <ErrorText>{formError(data.error)?.message}</ErrorText>
      {data.isPending ? (
        <Loading />
      ) : (
        data.data &&
        (data.data.length ? (
          <Box borderWidth="1px" borderColor="border" borderRadius="xl" bg="bg.panel" overflow="hidden">
            <Grid
              display={{ base: 'none', md: 'grid' }}
              templateColumns={groupOuterColumns}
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
              <Grid templateColumns={groupMetricColumns} columnGap={{ base: '3', xl: '5' }} minW="0">
                <Text textAlign="end">成员数</Text>
                <Text>创建时间</Text>
              </Grid>
              <Box />
            </Grid>
            <Box>
              {data.data.map((group) => (
                <Box
                  key={group.id}
                  as="article"
                  aria-label={group.name}
                  bg="bg.panel"
                  borderTopWidth="1px"
                  borderColor="border.muted"
                  _first={{ borderTopWidth: '0' }}
                  transition="background-color 0.15s ease"
                  css={{ '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }}
                  _hover={{ bg: 'bg.subtle' }}
                >
                  <Grid
                    templateColumns={groupOuterColumns}
                    templateAreas={groupOuterAreas}
                    columnGap={{ base: '3', xl: '5' }}
                    rowGap="2"
                    px={{ base: '3.5', xl: '4' }}
                    py="2.5"
                    alignItems="center"
                  >
                    <Box gridArea="identity" minW="0">
                      <NameAction
                        fontSize="sm"
                        fontWeight="600"
                        color={textColor}
                        onClick={() => setManaging(group.id)}
                      >
                        <Text as="span" truncate>
                          {group.name}
                        </Text>
                      </NameAction>
                    </Box>

                    <Grid
                      gridArea="metrics"
                      templateColumns={groupMetricColumns}
                      columnGap={{ base: '3', xl: '5' }}
                      rowGap="2"
                      alignItems="center"
                      minW="0"
                    >
                      <HStack justify={{ base: 'start', md: 'end' }} gap="1.5" minW="0">
                        <Text as="span" display={{ base: 'inline', md: 'none' }} fontSize="xs" color="fg.muted">
                          成员
                        </Text>
                        <Text fontSize="sm" fontWeight="500" color={textColor} fontVariantNumeric="tabular-nums">
                          {group.memberCount}
                        </Text>
                      </HStack>

                      <HStack gap="1.5" minW="0">
                        <Text as="span" display={{ base: 'inline', md: 'none' }} fontSize="xs" color="fg.muted">
                          创建
                        </Text>
                        <Text fontSize="sm" color="fg.muted" fontVariantNumeric="tabular-nums" truncate>
                          {localDate(group.createdAt)}
                        </Text>
                      </HStack>
                    </Grid>

                    <HStack gridArea="actions" justify="end" alignSelf={{ base: 'start', md: 'center' }} gap="1">
                      <IconButton
                        size="sm"
                        variant="ghost"
                        aria-label={`管理「${group.name}」`}
                        onClick={() => setManaging(group.id)}
                      >
                        <Settings2 size={16} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        size="sm"
                        variant="ghost"
                        aria-label={`重命名「${group.name}」`}
                        onClick={() => setEdit(group)}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </IconButton>
                      <ConfirmAction
                        label="删除"
                        icon={<Trash2 size={16} aria-hidden="true" />}
                        danger
                        description={`删除用户组「${group.name}」后，成员已有的渠道授权和屏蔽保持不变。`}
                        action={() => trpcClient.admin.groups.delete.mutate({ groupId: group.id })}
                        onSuccess={refreshGrants}
                      />
                    </HStack>
                  </Grid>
                </Box>
              ))}
            </Box>
          </Box>
        ) : (
          <Text py="8" color="fg.muted" fontSize="sm">
            暂无用户组
          </Text>
        ))
      )}
    </Stack>
  );
}
