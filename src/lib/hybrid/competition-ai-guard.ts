// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — competition server-boundary guard (v3 fix #9).
//
// The hackathon rules require ALL AI inference in the entry to run
// through Firebase AI Logic. The production Canvix app has its own
// BYO-provider server routes (/api/ai/*: magic layers, image tools,
// translate, agent, …) that are NOT part of the competition surface.
//
// NEXT_PUBLIC_HYBRID_COMPETITION=1 already hides those features in
// the UI — but a hidden button is not enforcement. This guard runs
// at the SERVER boundary: in the competition build, every request
// to a BYO-provider AI route is refused with 403 and a pointer to
// the rules, regardless of what any client (curl included) sends.
//
// The competition's own inference needs NO server AI route at all:
// /hybrid calls Firebase AI Logic from the browser (App Check
// enforced). /api/ai/capabilities is allowed through because it
// only REPORTS what is configured (it never runs inference).
//
// Production Canvix (flag unset) is completely unchanged.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { HYBRID_COMPETITION_BUILD } from '@/lib/hybrid/competition-flag'

/** BYO-provider inference routes that must refuse in the build. */
const AI_ROUTES = [
  '/api/ai/agent',
  '/api/ai/alt-text',
  '/api/ai/assistant',
  '/api/ai/design-agent',
  '/api/ai/image',
  '/api/ai/image-edit',
  '/api/ai/magic-layers',
  '/api/ai/notes',
  '/api/ai/plan',
  '/api/ai/theme',
  '/api/ai/translate',
  '/api/ai/video',
  '/api/ai/write',
]

/** Routes exempted: capabilities only REPORTS configuration — no
 *  inference, no provider call, needed by the editor UI shell. */
const EXEMPT = new Set(['/api/ai/capabilities'])

export function competitionAiGuard(req: NextRequest): NextResponse | null {
  if (!HYBRID_COMPETITION_BUILD) return null
  const path = req.nextUrl.pathname.replace(/\/+$/, '') || '/'
  if (EXEMPT.has(path)) return null
  if (AI_ROUTES.some((r) => path === r || path.startsWith(r + '/'))) {
    return NextResponse.json(
      {
        error:
          'Not available in the competition build: this entry runs all AI inference through Firebase AI Logic (App Check enforced). See docs/HYBRID.md.',
      },
      { status: 403 },
    )
  }
  return null
}
