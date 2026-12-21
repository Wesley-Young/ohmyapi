import { Checkbox } from '@chakra-ui/react';

import { SelectCombobox, type SelectComboboxProps } from './combobox';

export function EnabledField({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  return (
    <Checkbox.Root checked={value} onCheckedChange={(e) => onChange(e.checked === true)}>
      <Checkbox.HiddenInput />
      <Checkbox.Control />
      <Checkbox.Label>启用</Checkbox.Label>
    </Checkbox.Root>
  );
}

export function SelectField(props: SelectComboboxProps) {
  return <SelectCombobox {...props} />;
}
