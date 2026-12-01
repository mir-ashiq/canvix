/**
 * Brand icons removed from lucide-react v1.
 *
 * lucide-react 1.82 dropped the deprecated brand icons (`Github`,
 * `Instagram`, `Youtube` — deprecated since 0.4xx, removed in the 1.0
 * release along with the other logo marks). The editor uses them for
 * GitHub links, the social-template presets and the YouTube quick-embed,
 * so we rebuild the exact same SVG geometry here via lucide's own
 * `createLucideIcon` factory (ISC-licensed; geometry taken from
 * lucide-react 0.525.0, the version pinned before the 1.x bump).
 *
 * Building with the factory keeps the components identical to the old
 * lucide exports — full LucideProps (size, strokeWidth, className),
 * forwardRef, and the LucideIcon type shape call sites rely on.
 */

import { createLucideIcon } from 'lucide-react'

type IconNode = [string, Record<string, string>][]

/** GitHub mark — lucide `github` geometry. */
export const Github = createLucideIcon('github', [
  [
    'path',
    {
      d: 'M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4',
    },
  ],
  ['path', { d: 'M9 18c-4.51 2-5-2-7-2' }],
] as IconNode)

/** Instagram mark — lucide `instagram` geometry. */
export const Instagram = createLucideIcon('instagram', [
  ['rect', { width: '20', height: '20', x: '2', y: '2', rx: '5', ry: '5' }],
  ['path', { d: 'M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z' }],
  ['line', { x1: '17.5', x2: '17.51', y1: '6.5', y2: '6.5' }],
] as IconNode)

/** YouTube mark — lucide `youtube` geometry. */
export const Youtube = createLucideIcon('youtube', [
  [
    'path',
    {
      d: 'M2.5 17a24.12 24.12 0 0 1 0-10 2 2 0 0 1 1.4-1.4 49.56 49.56 0 0 1 16.2 0A2 2 0 0 1 21.5 7a24.12 24.12 0 0 1 0 10 2 2 0 0 1-1.4 1.4 49.55 49.55 0 0 1-16.2 0A2 2 0 0 1 2.5 17',
    },
  ],
  ['path', { d: 'm10 15 5-3-5-3z' }],
] as IconNode)
