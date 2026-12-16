// Mounts the in-app updater once at the app root (App.js): starts it (restore,
// clean-up after an update, first check ~5 s after start, re-check on coming
// back to the app at most every 6 h) and renders the banner + sheet.
// Renders nothing where the updater is off (iOS, web, dev builds, builds
// without the app-updater native module). A render error in the updater UI
// only hides it; it never takes the app down.
import React, { useEffect } from 'react';
import { useToast } from '../ui';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { consumeUpdatedNotice, isEnabled, start } from '../services/appUpdate';
import { UpdateBanner } from './UpdateBanner';
import { UpdateSheet } from './UpdateSheet';

class QuietBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    if (__DEV__) console.warn('[appUpdate] updater UI crashed:', error?.message || error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function AppUpdateUi() {
  const update = useAppUpdate();
  const toast = useToast();

  useEffect(() => {
    if (isEnabled()) start();
  }, []);

  useEffect(() => {
    if (!update.updatedTo) return;
    toast.success(`Updated to v${update.updatedTo}`);
    consumeUpdatedNotice();
  }, [update.updatedTo, toast]);

  if (!update.enabled) return null;
  return (
    <>
      <UpdateBanner update={update} />
      <UpdateSheet update={update} />
    </>
  );
}

export default function AppUpdateHost() {
  return (
    <QuietBoundary>
      <AppUpdateUi />
    </QuietBoundary>
  );
}
