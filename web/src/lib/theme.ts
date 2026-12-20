import { createSystem, defaultConfig } from '@chakra-ui/react';

/** 品牌主色，仅用于主要操作和少量强调。 */
export const brandColor = '#635bff';
export const brandHoverColor = '#5146e6';
/** 主文字颜色。 */
export const textColor = '#171717';

const systemFont = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** 全站 Chakra 主题配置，将默认字体统一收口到 design tokens。 */
export const system = createSystem(defaultConfig, {
  theme: {
    tokens: {
      fonts: {
        heading: { value: systemFont },
        body: { value: systemFont },
      },
    },
  },
});
