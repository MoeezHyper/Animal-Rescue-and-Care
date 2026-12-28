import { createClient } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabasePublishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export const supabase = createClient(supabaseUrl, supabasePublishableKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    // Implicit flow (the supabase-js default): OAuth, email-confirm and recovery
    // links come back as #access_token=...&refresh_token=.... AuthContext also
    // accepts ?code= (PKCE) links in case this is ever switched to 'pkce'.
    flowType: 'implicit',
  },
});

// React Native has no page-visibility events, so the refresh timer has to be
// driven by AppState: refresh while foregrounded, pause in the background.
// Without this a resumed app can keep sending an expired access token.
AppState.addEventListener('change', (state) => {
  if (state === 'active') {
    supabase.auth.startAutoRefresh();
  } else {
    supabase.auth.stopAutoRefresh();
  }
});
