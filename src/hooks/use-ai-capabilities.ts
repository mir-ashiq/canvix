'use client'

import { useEffect, useState } from 'react'
import { noteImageEditAvailability } from '@/lib/image-tools-engine'

/**
 * Client-side AI capability probe (public, secret-free).
 * `configured=false` → panels show "requires server AI provider" states.
 *
 * v0.36.2 (issue #156): the probe also feeds the image-tools engine
 * auto-default — when the instance has NO image-edit provider, BG
 * remover / Upscale default to the on-device engine instead of a
 * guaranteed NO_PROVIDER error on first click. A stored user
 * preference still wins; provider-bearing instances keep today's
 * 'provider' default.
 */
export function useAICapabilities() {
  const [state, setState] = useState<{
    loaded: boolean
    configured: boolean
    vision: boolean
    designAgent: boolean
  }>({ loaded: false, configured: false, vision: false, designAgent: false })

  useEffect(() => {
    let cancelled = false
    fetch('/api/ai/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            configured?: boolean
            capabilities?: { vision?: boolean; designAgent?: boolean; imageEditing?: boolean }
          } | null,
        ) => {
          if (cancelled || !data) return
          // issue #156: record the image-edit availability (a failed probe
          // keeps the historical default — see noteImageEditAvailability)
          if (typeof data.capabilities?.imageEditing === 'boolean') {
            noteImageEditAvailability(data.capabilities.imageEditing)
          }
          setState({
            loaded: true,
            configured: Boolean(data.configured),
            vision: Boolean(data.capabilities?.vision),
            designAgent: Boolean(data.capabilities?.designAgent),
          })
        },
      )
      .catch(() => {
        if (!cancelled) setState({ loaded: true, configured: false, vision: false, designAgent: false })
      })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
