// The backend address in use (Profile → Server address), live.
//   const { url, override, isDefault } = useServerAddress();
import { useSyncExternalStore } from "react";
import {
  DEFAULT_API_URL,
  getApiBaseUrl,
  getServerAddressOverride,
  subscribeServerAddress,
} from "../services/serverAddress";

export function useServerAddress() {
  const url = useSyncExternalStore(subscribeServerAddress, getApiBaseUrl, getApiBaseUrl);
  const override = getServerAddressOverride();
  return { url, override, isDefault: !override, defaultUrl: DEFAULT_API_URL };
}

export default useServerAddress;
