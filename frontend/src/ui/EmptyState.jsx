// Friendly "nothing here yet" block with a mascot.
//   <EmptyState mascot="cat" title="No pets yet" message="Let's add your first furry friend!"
//               action={{ label: 'Add Pet', onPress: () => navigation.navigate('PetHealth') }} />
//   <EmptyState mascot="bowl" title="No meals logged" compact />
//   <EmptyState emoji="🔍" title="No vets match your search" />
// mascot: cat | dog | paw | bowl | heart | oops   (see Mascot.jsx)
// action: { label, onPress, icon?, variant? } or any element.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { Button } from './Button';

export const EmptyState = ({
  mascot = 'cat',
  emoji,
  title,
  message,
  action,
  actionLabel,
  onAction,
  compact = false,
  tone,
  style,
}) => {
  const { theme, type } = useTheme();
  const blob = tone ? theme.pastel[tone]?.bg : theme.primaryLight;
  const size = compact ? 88 : 136;
  const act = action || (actionLabel && onAction ? { label: actionLabel, onPress: onAction } : null);

  return (
    <Animated.View entering={FadeIn.duration(300)} style={[styles.wrap, compact && styles.compact, style]}>
      <View style={[styles.blob, { width: size + 24, height: size + 24, borderRadius: (size + 24) / 2, backgroundColor: blob }]}>
        {emoji ? (
          <Text style={{ fontSize: size * 0.45 }}>{emoji}</Text>
        ) : (
          <Mascot name={mascot} size={size} />
        )}
      </View>
      <Animated.View entering={FadeInDown.delay(120).springify().damping(18)} style={styles.texts}>
        {title ? (
          <Text style={[compact ? type.title : type.h3, { color: theme.text, textAlign: 'center' }]}>{title}</Text>
        ) : null}
        {message ? (
          <Text style={[type.body, { color: theme.textSecondary, textAlign: 'center', marginTop: 6 }]}>{message}</Text>
        ) : null}
      </Animated.View>
      {act ? (
        React.isValidElement(act) ? (
          <View style={styles.action}>{act}</View>
        ) : (
          <Button
            title={act.label}
            onPress={act.onPress}
            icon={act.icon}
            variant={act.variant || 'primary'}
            size={compact ? 'sm' : 'md'}
            style={styles.action}
          />
        )
      ) : null}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 32, paddingHorizontal: 24 },
  compact: { paddingVertical: 16 },
  blob: { alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  texts: { alignItems: 'center', maxWidth: 320 },
  action: { marginTop: 18, alignSelf: 'center' },
});

export default EmptyState;
