import React from 'react';
import { Text } from 'react-native';
import { useTheme } from '../context/ThemeContext';

// Themed text. Prefer this in restyled screens:
//   <AppText variant="h2">Your pets</AppText>
//   <AppText variant="small" color="textSecondary">Last fed 2h ago</AppText>
//   <AppText variant="caption" color="#BE123C" center>Overdue</AppText>
// `variant` = any key of `type` (display, h1, h2, h3, title, body, bodyStrong,
// small, smallStrong, caption, overline, button, number).
// `color` = a theme key ('text', 'textSecondary', 'primary', …) or any colour.
export function AppText({ variant = 'body', color = 'text', center = false, style, children, ...rest }) {
  const { theme, type } = useTheme();
  const resolved = (typeof theme[color] === 'string' && theme[color]) || color;
  return (
    <Text
      style={[type[variant] || type.body, { color: resolved }, center && { textAlign: 'center' }, style]}
      {...rest}
    >
      {children}
    </Text>
  );
}

export default AppText;
