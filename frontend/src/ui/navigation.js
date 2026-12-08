// Navigation styling presets (no routes here — navigators own those).
import { DarkTheme, DefaultTheme } from '@react-navigation/native';
import { TransitionPresets } from '@react-navigation/stack';

// Default for every stack: iOS-style slide from the right, header-less,
// themed card background (no white flash between screens in dark mode).
export const buildStackScreenOptions = (theme) => ({
  headerShown: false,
  ...TransitionPresets.SlideFromRightIOS,
  cardStyle: { backgroundColor: theme.background },
});

// Forms / "create" flows: slide up from the bottom like a sheet.
//   <Stack.Screen name="BookAppointment" component={…} options={sheetScreenOptions} />
export const sheetScreenOptions = {
  ...TransitionPresets.ModalSlideFromBottomIOS,
};

// Results / receipts: soft fade-up.
export const fadeScreenOptions = {
  ...TransitionPresets.FadeFromBottomAndroid,
};

// Theme for <NavigationContainer theme={…}> so navigator backgrounds match.
export const buildNavigationTheme = (theme, isDark) => {
  const base = isDark ? DarkTheme : DefaultTheme;
  return {
    ...base,
    dark: !!isDark,
    colors: {
      ...base.colors,
      primary: theme.primary,
      background: theme.background,
      card: theme.surface,
      text: theme.text,
      border: theme.border,
      notification: theme.error,
    },
  };
};
