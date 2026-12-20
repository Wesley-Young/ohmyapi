import { Box, type BoxProps } from '@chakra-ui/react';

import { brandColor } from '../lib/theme';

export function Logo(props: BoxProps) {
  return (
    <Box as="span" display="inline-flex" alignItems="center" w="4.5em" h="1.125em" flexShrink="0" color="fg" {...props}>
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 288 72"
        fill="none"
        role="img"
        aria-label="ohmyapi"
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        <g transform="translate(24 36) rotate(-45)" stroke={brandColor}>
          <path d="M-14.31-4.5a15 15 0 0 1 28.62 0" stroke="currentColor" strokeWidth="7" />
          <path d="M-14.31 4.5a15 15 0 0 0 28.62 0" strokeWidth="7" />
          <path d="M-20.5-6V6M20.5-6V6M-13 0H13" strokeWidth="1.5" />
          <path d="M-20.5 0l8-2.25v4.5zM20.5 0l-8-2.25v4.5z" fill={brandColor} stroke="none" />
        </g>
        <g stroke="currentColor" strokeWidth="7">
          <path d="M54 5v49M54 34a13 13 0 0 1 26 0v20" />
          <path d="M94 18v36M94 33a12 12 0 0 1 24 0v21M118 33a12 12 0 0 1 24 0v21" />
          <circle cx="205" cy="36" r="15" />
          <path d="M220 18v36M235 18v51" />
          <circle cx="250" cy="36" r="15" />
          <path d="M280 18v36" />
        </g>
        <path
          d="M150 18h7.65l10.55 23.45L178.44 18h7.64l-18.33 42A15 15 0 0 1 154 69h-1.5v-7h1.5a8 8 0 0 0 7.33-4.8l3.1-7.1Z"
          fill="currentColor"
        />
        <circle cx="280" cy="9" r="4.5" fill="currentColor" />
      </svg>
    </Box>
  );
}
