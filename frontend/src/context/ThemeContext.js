import React, { createContext, useContext, useState } from 'react';

const ThemeContext = createContext(null);

export const COLORS = {
  light: {
    background: '#f8fafc',
    surface: '#ffffff',
    card: '#ffffff',
    primary: '#16a34a',
    primaryLight: '#f0fdf4',
    accent: '#2563eb',
    text: '#0f172a',
    textSecondary: '#64748b',
    border: '#e2e8f0',
    success: '#16a34a',
    warning: '#d97706',
    error: '#dc2626',
    tabBar: '#ffffff',
    icon: '#64748b',
  },
  dark: {
    background: '#0f172a',
    surface: '#1e293b',
    card: '#1e293b',
    primary: '#22c55e',
    primaryLight: '#052e16',
    accent: '#60a5fa',
    text: '#f1f5f9',
    textSecondary: '#94a3b8',
    border: '#334155',
    success: '#22c55e',
    warning: '#fbbf24',
    error: '#f87171',
    tabBar: '#1e293b',
    icon: '#94a3b8',
  },
};

export const ThemeProvider = ({ children }) => {
  const [isDark, setIsDark] = useState(false);
  const theme = isDark ? COLORS.dark : COLORS.light;
  const toggleTheme = () => setIsDark(prev => !prev);

  return (
    <ThemeContext.Provider value={{ theme, isDark, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
};
