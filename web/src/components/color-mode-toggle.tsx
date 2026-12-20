import { IconButton as ChakraIconButton, Menu, Portal } from '@chakra-ui/react';
import { Earth, Moon, Sun } from 'lucide-react';
import { useState } from 'react';

import { type ColorModePreference, pickColorModeLabels, useColorMode } from '../lib/color-mode';
import { brandColor } from '../lib/theme';

const options: { value: ColorModePreference; icon: typeof Sun }[] = [
  { value: 'system', icon: Earth },
  { value: 'light', icon: Sun },
  { value: 'dark', icon: Moon },
];

/** 顶栏外观切换菜单，支持跟随系统、浅色和深色模式。 */
export function ColorModeToggle() {
  const { preference, resolved, setPreference } = useColorMode();
  const [labels, setLabels] = useState(pickColorModeLabels);
  const TriggerIcon = resolved === 'dark' ? Moon : Sun;

  return (
    <Menu.Root
      positioning={{ placement: 'bottom-end', strategy: 'fixed', gutter: 8 }}
      onOpenChange={({ open }) => {
        if (open) setLabels(pickColorModeLabels());
      }}
    >
      <Menu.Trigger asChild>
        <ChakraIconButton
          type="button"
          variant="ghost"
          size="sm"
          borderRadius="lg"
          color="fg.muted"
          aria-label={`外观：${labels[preference]}`}
          title={`外观：${labels[preference]}`}
          _hover={{ bg: 'bg.subtle', color: 'fg' }}
          _focusVisible={{ outline: `2px solid ${brandColor}`, outlineOffset: '2px' }}
        >
          <TriggerIcon size={18} strokeWidth={1.6} aria-hidden="true" />
        </ChakraIconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="156px" borderRadius="xl" bg="bg.panel" borderWidth="1px" borderColor="border">
            <Menu.RadioItemGroup
              value={preference}
              onValueChange={({ value }) => {
                if (value === 'system' || value === 'light' || value === 'dark') setPreference(value);
              }}
            >
              <Menu.ItemGroupLabel fontSize="xs" color="fg.muted">
                外观
              </Menu.ItemGroupLabel>
              {options.map(({ value, icon: Icon }) => (
                <Menu.RadioItem key={value} value={value} borderRadius="lg">
                  <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
                  <Menu.ItemText>{labels[value]}</Menu.ItemText>
                  <Menu.ItemIndicator />
                </Menu.RadioItem>
              ))}
            </Menu.RadioItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
