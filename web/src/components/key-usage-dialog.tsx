import { Code, Link, Stack, Text } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { accessEndpointOptions, pickAccessEndpoint, storedAccessEndpointId } from '../lib/access-endpoints';
import { formError } from '../lib/format';
import { brandColor } from '../lib/theme';
import { trpc } from '../lib/trpc';
import { AccessEndpointField } from './access-endpoint-field';
import { ErrorText, FormDialog, Loading } from './ui';

export function KeyUsageDialog({ onClose }: { onClose: () => void }) {
  const configured = useQuery(trpc.keys.accessEndpoints.queryOptions());
  const [selectedId, setSelectedId] = useState(storedAccessEndpointId);
  const options = accessEndpointOptions(configured.data);
  const endpoint = pickAccessEndpoint(options, selectedId);
  const baseUrl = endpoint.baseUrl;

  return (
    <FormDialog open title="使用说明" onClose={onClose}>
      {configured.isPending ? (
        <Loading />
      ) : (
        <Stack gap="4" fontSize="sm">
          <ErrorText>{formError(configured.error)?.message}</ErrorText>
          <AccessEndpointField options={options} value={endpoint} onChange={setSelectedId} />
          <Stack gap="3">
            <Text fontWeight="600">Base URL</Text>
            {[
              { label: 'OpenAI Responses', url: `${baseUrl}/v1` },
              { label: 'Anthropic Messages', url: baseUrl },
              { label: 'Google Generative AI', url: `${baseUrl}/v1beta` },
            ].map(({ label, url }) => (
              <Stack key={label} gap="1" minW="0">
                <Text color="fg.muted">{label}</Text>
                <Code display="block" p="2" whiteSpace="normal" overflowWrap="anywhere">
                  {url}
                </Code>
              </Stack>
            ))}
          </Stack>
          <Text color="fg.muted">
            支持导出到{' '}
            <Link href="https://ccswitch.io/" color={brandColor}>
              CC Switch
            </Link>{' '}
            或{' '}
            <Link href="https://github.com/Wesley-Young/ohmyswitch" color={brandColor}>
              ohmyswitch
            </Link>
            。
          </Text>
          <Text color="fg.muted">
            <b>不支持 Claude Code</b>。
          </Text>
        </Stack>
      )}
    </FormDialog>
  );
}
