import { createSystem, defaultConfig } from '@chakra-ui/react';

/** 品牌主色，仅用于主要操作和少量强调。 */
export const brandColor = '#635bff';
export const brandHoverColor = '#5146e6';
/** 主文字颜色（跟随亮暗模式语义 token）。 */
export const textColor = 'fg';

const systemFont = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** 全站 Chakra 主题配置，将默认字体与亮暗语义色统一收口到 design tokens。 */
export const system = createSystem(defaultConfig, {
  theme: {
    tokens: {
      fonts: {
        heading: { value: systemFont },
        body: { value: systemFont },
      },
    },
    semanticTokens: {
      colors: {
        bg: {
          DEFAULT: { value: { _light: '#ffffff', _dark: '#0f0f11' } },
          panel: { value: { _light: '#ffffff', _dark: '#161618' } },
          subtle: { value: { _light: '{colors.gray.50}', _dark: '#1c1c1f' } },
          muted: { value: { _light: '{colors.gray.100}', _dark: '#242428' } },
          emphasized: { value: { _light: '{colors.gray.200}', _dark: '#2e2e34' } },
          nested: { value: { _light: '#fafafa', _dark: '#121214' } },
          inverted: { value: { _light: '#171717', _dark: '#f4f4f5' } },
        },
        fg: {
          DEFAULT: { value: { _light: '#171717', _dark: '#f4f4f5' } },
          muted: { value: { _light: '{colors.gray.500}', _dark: '{colors.gray.400}' } },
          subtle: { value: { _light: '{colors.gray.400}', _dark: '{colors.gray.500}' } },
          inverted: { value: { _light: '#ffffff', _dark: '#171717' } },
        },
        border: {
          DEFAULT: { value: { _light: '{colors.gray.200}', _dark: '#27272a' } },
          muted: { value: { _light: '{colors.gray.100}', _dark: '#1f1f23' } },
          subtle: { value: { _light: '{colors.gray.50}', _dark: '#18181b' } },
          emphasized: { value: { _light: '{colors.gray.300}', _dark: '#3f3f46' } },
        },
      },
    },
  },
});
