import { useSyncExternalStore } from "react";

/**
 * Touch phones get the phone editor in both orientations. Width alone flipped a landscape phone
 * (915px wide) into the cramped desktop workspace; a short touch screen is still a phone.
 */
export const PHONE_QUERY = "(hover: none) and (pointer: coarse) and ((max-width: 600px) or (max-height: 500px))";
const subscribe = (change: () => void) => {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};

export function usePhoneEditor(): boolean {
  return useSyncExternalStore(subscribe,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false);
}
