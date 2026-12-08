// Vaccine status pill + theme-aware colours for the vaccination screens.
//   <VaccineStatusBadge status="overdue" />            OVERDUE (red, alert icon)
//   <VaccineStatusBadge status="due_soon" size="sm" />
//   const tone = useVaccineTone(item.status);          { bg, fg, icon, label, emoji }
// Overdue = red, due soon = amber, upcoming = blue, up to date = green,
// not started = grey. Colours come from theme.status so dark mode works.
import React from 'react';
import { Badge } from '../ui';
import { useTheme } from '../context/ThemeContext';
import { statusMeta } from '../utils/vaccineFormat';

// vaccine status -> [theme.status key, Ionicons name]
const TONES = {
  overdue: ['critical', 'alert-circle'],
  due_soon: ['pending', 'time'],
  upcoming: ['confirmed', 'calendar'],
  up_to_date: ['completed', 'shield-checkmark'],
  not_started: ['closed', 'ellipse-outline'],
};

export const vaccineTone = (theme, status) => {
  const [key, icon] = TONES[status] || TONES.not_started;
  const colors = (theme.status && theme.status[key]) || { bg: theme.surfaceAlt, fg: theme.textSecondary };
  const meta = statusMeta(status);
  return { bg: colors.bg, fg: colors.fg, icon, label: meta.label, emoji: meta.emoji };
};

export const useVaccineTone = (status) => {
  const { theme } = useTheme();
  return vaccineTone(theme, status);
};

export const VaccineStatusBadge = ({ status, style, size = 'md', showIcon = true }) => {
  const { theme } = useTheme();
  const [key] = TONES[status] || TONES.not_started;
  const tone = vaccineTone(theme, status);
  return (
    <Badge
      label={tone.label.toUpperCase()}
      status={key}
      icon={showIcon ? tone.icon : undefined}
      size={size}
      style={style}
    />
  );
};

export default VaccineStatusBadge;
