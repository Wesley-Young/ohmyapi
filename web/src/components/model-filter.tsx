import { Input, Stack, type StackProps } from '@chakra-ui/react';
import { useMemo } from 'react';

import { type BrandFilter, brandOptions } from '../lib/model-brands';
import { SelectCombobox } from './combobox';

export type ModelFilterValue = { search: string; brand: BrandFilter | '' };
export const emptyModelFilter: ModelFilterValue = { search: '', brand: '' };

/** 模型名关键字和厂商筛选；厂商选项取自当前列表。 */
export function ModelFilter({
  models,
  value,
  onChange,
  ...props
}: {
  models: readonly { name: string }[];
  value: ModelFilterValue;
  onChange: (value: ModelFilterValue) => void;
} & Omit<StackProps, 'onChange'>) {
  const options = useMemo(() => brandOptions(models), [models]);
  return (
    <Stack direction={{ base: 'column', sm: 'row' }} gap="2" {...props}>
      <Input
        size="sm"
        type="search"
        aria-label="搜索模型"
        placeholder="搜索模型…"
        value={value.search}
        onChange={(e) => onChange({ ...value, search: e.target.value })}
      />
      <SelectCombobox
        size="sm"
        label="厂商"
        hideLabel
        placeholder="全部厂商"
        emptyText="没有匹配的厂商"
        clearable
        value={value.brand}
        options={options}
        onChange={(next) => onChange({ ...value, brand: options.find((option) => option.id === next)?.id ?? '' })}
      />
    </Stack>
  );
}
