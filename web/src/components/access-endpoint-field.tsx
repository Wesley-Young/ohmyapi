import { Text } from '@chakra-ui/react';
import { useMemo } from 'react';

import { type AccessEndpoint, storeAccessEndpointId } from '../lib/access-endpoints';
import { SelectCombobox } from './combobox';

function removeScheme(url: string) {
  return url.replace(/^[a-z]+:\/\//, '');
}

/** 接入点选择；只有一个接入点时只显示它的说明。 */
export function AccessEndpointField({
  options,
  value,
  onChange,
}: {
  options: AccessEndpoint[];
  value: AccessEndpoint;
  onChange: (id: string) => void;
}) {
  const items = useMemo(
    () =>
      options.map((option) => ({
        id: option.id,
        name: `${option.label} (${removeScheme(option.baseUrl)})`,
      })),
    [options],
  );
  if (options.length < 2) {
    return (
      value.description && (
        <Text color="fg.muted" fontSize="sm" whiteSpace="pre-line">
          {value.description}
        </Text>
      )
    );
  }
  return (
    <SelectCombobox
      label="接入节点"
      value={value.id}
      options={items}
      helper={value.description || undefined}
      onChange={(nextId) => {
        storeAccessEndpointId(nextId);
        onChange(nextId);
      }}
    />
  );
}
