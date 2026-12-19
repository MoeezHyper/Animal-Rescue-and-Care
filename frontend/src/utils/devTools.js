// Developer options (on-device AI self-test, server address) in Profile.
//
// The iOS self-test build always shows them. Development builds hide them
// until unlocked by tapping the version on About & updates 5 times (tap 5
// times again to hide). Release builds never show them.
import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const DEV_TOOLS_ALWAYS = process.env.EXPO_PUBLIC_SELFTEST === '1';
// Whether this build can show developer options at all.
export const DEV_TOOLS_AVAILABLE = __DEV__ || DEV_TOOLS_ALWAYS;

const KEY = 'devtools:unlocked';
let unlocked = false;
let loaded = false;
const listeners = new Set();

function emit() {
  listeners.forEach((fn) => fn(unlocked));
}

function load() {
  if (loaded) return;
  loaded = true;
  AsyncStorage.getItem(KEY)
    .then((v) => {
      unlocked = v === '1';
      emit();
    })
    .catch(() => {});
}

export function setDevToolsUnlocked(on) {
  unlocked = !!on;
  emit();
  AsyncStorage.setItem(KEY, on ? '1' : '0').catch(() => {});
}

export function isDevToolsUnlocked() {
  return unlocked;
}

// True when the Developer section should be shown.
export function useDevToolsVisible() {
  const [on, setOn] = useState(unlocked);
  useEffect(() => {
    if (!DEV_TOOLS_AVAILABLE || DEV_TOOLS_ALWAYS) return undefined;
    load();
    setOn(unlocked);
    listeners.add(setOn);
    return () => listeners.delete(setOn);
  }, []);
  if (!DEV_TOOLS_AVAILABLE) return false;
  return DEV_TOOLS_ALWAYS || on;
}
