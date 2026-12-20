import { Button, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { AdminTokens } from '../components/admin-tokens';
import { ChangePasswordDialog } from '../components/change-password';
import { ErrorText, Panel, Title } from '../components/ui';
import { ViewSwitch } from '../components/view-switch';
import { useAuth } from '../lib/auth';
import { type ColorModePreference, pickColorModeLabels, useColorMode } from '../lib/color-mode';
import { formError } from '../lib/format';
import { setSession, trpc } from '../lib/trpc';

const colorModePreferences: readonly ColorModePreference[] = ['system', 'light', 'dark'];

export default function Profile() {
  const { data: user } = useAuth();
  const { preference, setPreference } = useColorMode();
  const [colorModeLabels] = useState(pickColorModeLabels);
  const colorModeOptions = colorModePreferences.map((value) => ({ value, label: colorModeLabels[value] }));
  const [changingPassword, setChangingPassword] = useState(false);
  const logout = useMutation(trpc.auth.logout.mutationOptions({ onSuccess: () => setSession(null) }));
  if (!user) return null;

  return (
    <Stack gap="7" w="full">
      <Stack gap="7" w="full" maxW="640px">
        <Title>个人信息</Title>
        <Panel>
          <Stack gap="6">
            <Stack gap="2">
              <Text fontSize="sm" color="fg.muted">
                用户名
              </Text>
              <Text fontWeight="500" overflowWrap="anywhere">
                {user.username}
              </Text>
            </Stack>
            <Stack gap="2" align="start">
              <Text fontSize="sm" color="fg.muted">
                账号角色
              </Text>
              <Text fontWeight="500">{user.role === 'admin' ? '管理员' : '普通用户'}</Text>
            </Stack>
            <Stack gap="2" align="start">
              <Text fontSize="sm" color="fg.muted">
                外观
              </Text>
              <ViewSwitch label="外观" items={colorModeOptions} value={preference} onChange={setPreference} />
            </Stack>
          </Stack>
        </Panel>
        <Stack gap="3" align="start">
          <ErrorText>{formError(logout.error)?.message}</ErrorText>
          <HStack gap="3">
            <Button variant="outline" size="sm" borderRadius="full" onClick={() => setChangingPassword(true)}>
              修改密码
            </Button>
            <Button
              variant="outline"
              size="sm"
              borderRadius="full"
              loading={logout.isPending}
              onClick={() => logout.mutate()}
            >
              退出登录
            </Button>
          </HStack>
        </Stack>
      </Stack>
      {user.role === 'admin' && <AdminTokens />}
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
    </Stack>
  );
}
