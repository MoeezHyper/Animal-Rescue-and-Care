import React, { createContext, useContext, useState, useEffect } from 'react';
import { supabase } from '../config/supabase';
import { axiosClient } from '../api/axiosClient';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';

WebBrowser.maybeCompleteAuthSession();

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Get initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      handleSession(session);
    });

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      handleSession(session);
    });

    // Deep link handling if app was opened via OAuth redirect directly
    const handleDeepLink = (event) => {
      if (event.url) {
        const urlParams = new URL(event.url.replace('#', '?'));
        const access_token = urlParams.searchParams.get('access_token');
        const refresh_token = urlParams.searchParams.get('refresh_token');
        if (access_token && refresh_token) {
          supabase.auth.setSession({ access_token, refresh_token });
        }
      }
    };
    
    const linkingSub = Linking.addEventListener('url', handleDeepLink);

    return () => {
      subscription.unsubscribe();
      linkingSub.remove();
    };
  }, []);

  const handleSession = (session) => {
    setSession(session);
    setUser(session?.user || null);
    if (session?.access_token) {
      axiosClient.defaults.headers.common['Authorization'] = `Bearer ${session.access_token}`;
    } else {
      delete axiosClient.defaults.headers.common['Authorization'];
    }
    setLoading(false);
  };

  const login = async (email, password) => {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  };

  const register = async (name, email, password, role = 'user') => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { name, role } // passed to user_metadata for the SQL trigger
      }
    });
    if (error) throw error;
    return data;
  };

  const googleLogin = async () => {
    // 1. Create a native redirect URL for your Expo App
    const redirectUrl = Linking.createURL('/auth/callback');
    
    // TEMPORARY DEBUG: Show the exact URL being generated so we can verify it against Supabase
    alert(`DEBUG: The generated redirect URL is: \n\n${redirectUrl}\n\nMake sure this EXACT URL (or a wildcard that matches it) is in your Supabase Redirect URLs list!`);

    // 2. Initial OAuth handshake with Supabase
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: redirectUrl,
        skipBrowserRedirect: true, // Prevents Supabase from trying to redirect Window natively
      },
    });
    
    if (error) throw error;

    // 3. Open the secure web browser for User Consent
    if (data?.url) {
      const result = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl);

      // 4. Parse the returning Session from the redirect URL
      if (result.type === 'success' && result.url) {
        const urlObj = new URL(result.url.replace('#', '?'));
        const access_token = urlObj.searchParams.get('access_token');
        const refresh_token = urlObj.searchParams.get('refresh_token');
        
        if (access_token && refresh_token) {
          await supabase.auth.setSession({ access_token, refresh_token });
        }
      }
    }
    return data;
  };

  const logout = async () => {
    await supabase.auth.signOut();
  };

  return (
    <AuthContext.Provider value={{ user, session, loading, login, register, googleLogin, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
