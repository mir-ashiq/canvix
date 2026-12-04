import * as React from "react"

/**
 * v0.35 (M1): true when the device's PRIMARY pointer is coarse (finger,
 * not mouse) — the signal for touch-first interaction sizing. Unlike
 * use-mobile this is viewport-agnostic: a narrow window on a desktop
 * stays "fine" (mouse chrome), a tablet in landscape stays "coarse"
 * (touch chrome). useSyncExternalStore like use-mobile: no
 * setState-in-effect, and the server snapshot (false) agrees with the
 * first client render.
 */
export function useIsTouch() {
  return React.useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia("(pointer: coarse)")
      mql.addEventListener("change", onChange)
      return () => mql.removeEventListener("change", onChange)
    },
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  )
}
