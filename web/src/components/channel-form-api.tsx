import { Button, Field, HStack, Text } from '@chakra-ui/react';
import { KeyRound } from 'lucide-react';

import type { CatalogChannelItem } from './channel-form-state';
import { SelectCombobox } from './combobox';
import { FormInput } from './ui';

/** API 渠道接入配置区块：模板复用、Base URL 与上游凭据。 */
export function ApiChannelSection({
  editing,
  fromTemplate,
  busy,
  reusableTemplates,
  pickedTemplateId,
  pickedTemplate,
  availableCount,
  onPickTemplate,
  baseUrl,
  onBaseUrlChange,
  replacingCredential,
  onToggleReplaceCredential,
  credential,
  onCredentialChange,
}: {
  editing: boolean;
  fromTemplate: boolean;
  busy: boolean;
  reusableTemplates: readonly CatalogChannelItem[];
  pickedTemplateId: string;
  pickedTemplate?: CatalogChannelItem;
  availableCount: number;
  onPickTemplate: (id: string) => void;
  baseUrl: string;
  onBaseUrlChange: (value: string) => void;
  replacingCredential: boolean;
  onToggleReplaceCredential: () => void;
  credential: string;
  onCredentialChange: (value: string) => void;
}) {
  return (
    <>
      {!editing && !fromTemplate && reusableTemplates.length > 0 && (
        <SelectCombobox
          label="复用已有配置（可选）"
          placeholder="不复用（使用默认配置）"
          clearable
          disabled={busy}
          value={pickedTemplateId}
          options={reusableTemplates.map((channel) => ({
            id: channel.id,
            name: channel.name,
            description: channel.baseUrl ?? undefined,
          }))}
          helper={
            pickedTemplate
              ? `已预填「${pickedTemplate.name}」的 Base URL、${availableCount} 个模型、端点及运行配置`
              : undefined
          }
          onChange={onPickTemplate}
        />
      )}
      <FormInput
        label="Base URL"
        value={baseUrl}
        onChange={(e) => onBaseUrlChange(e.target.value)}
        type="url"
        required
        helper="支持服务根地址或以 /v1、/v1beta 结尾的 SDK 地址"
      />

      {editing && (
        <Field.Root>
          <Field.Label>上游凭据</Field.Label>
          <HStack w="full" borderWidth="1px" px="3" py="1" borderRadius="lg">
            <KeyRound size={15} aria-hidden="true" />
            <Text flex="1" fontSize="sm">
              已配置凭据
            </Text>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={replacingCredential}
              onClick={onToggleReplaceCredential}
            >
              {replacingCredential ? '取消更换' : '更换凭据'}
            </Button>
          </HStack>
        </Field.Root>
      )}
      {(!editing || replacingCredential) && (
        <FormInput
          label={editing ? '新凭据' : '上游凭据'}
          type="password"
          autoComplete="new-password"
          value={credential}
          onChange={(e) => onCredentialChange(e.target.value)}
          required={!editing}
          maxLength={4096}
        />
      )}
    </>
  );
}
