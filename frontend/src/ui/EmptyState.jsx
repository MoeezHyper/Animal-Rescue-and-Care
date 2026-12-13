// Friendly "nothing here yet" block with a mascot.
//   <EmptyState mascot="cat" title="No pets yet" message="Let's add your first furry friend!"
//               action={{ label: 'Add Pet', onPress: () => navigation.navigate('PetHealth') }} />
//   <EmptyState mascot="bowl" title="No meals logged" compact />
//   <EmptyState emoji="🔍" title="No vets match your search" />
// mascot: cat | dog | paw | bowl | heart | oops   (see Mascot.jsx)
// action: { label, onPress, icon?, variant? } or any element.
// Motion: the blob pops in, the title/message rise in after it, the mascot
// bobs gently a few times and then rests (static with OS Reduce Motion), and a
// tap on the mascot makes it wiggle.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated from 'react-native-reanimated';
import { useTheme } from '../context/ThemeContext';
import { Mascot } from './Mascot';
import { Button } from './Button';
import { enteringFor, popIn } from './motion';

const WRAP_IN = enteringFor(0, { from: 'fade' });
const BLOB_IN = popIn(40);
const TEXT_IN = enteringFor(0, { delay: 120 });
const ACTION_IN = enteringFor(0, { delay: 200 });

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
  const [wiggle, setWiggle] = useState(0);

  return (
    <Animated.View entering={WRAP_IN} style={[styles.wrap, compact && styles.compact, style]}>
      <Animated.View
        entering={BLOB_IN}
        style={[styles.blob, { width: size + 24, height: size + 24, borderRadius: (size + 24) / 2, backgroundColor: blob }]}
      >
        {emoji ? (
          <Text style={{ fontSize: size * 0.45 }}>{emoji}</Text>
        ) : (
          // decorative: a tap just makes the mascot wiggle
          <Pressable onPress={() => setWiggle((n) => n + 1)} accessible={false}>
            <Mascot name={mascot} size={size} wiggle={wiggle} />
          </Pressable>
        )}
      </Animated.View>
      <Animated.View entering={TEXT_IN} style={styles.texts}>
        {title ? (
          <Text style={[compact ? type.title : type.h3, { color: theme.text, textAlign: 'center' }]}>{title}{' '}</Text>
        ) : null}
        {message ? (
          <Text style={[type.body, { color: theme.textSecondary, textAlign: 'center', marginTop: 6 }]}>{message}</Text>
        ) : null}
      </Animated.View>
      {act ? (
        <Animated.View entering={ACTION_IN} style={styles.action}>
          {React.isValidElement(act) ? (
            act
          ) : (
            <Button
              title={act.label}
              onPress={act.onPress}
              icon={act.icon}
              variant={act.variant || 'primary'}
              size={compact ? 'sm' : 'md'}
            />
          )}
        </Animated.View>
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
