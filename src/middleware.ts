// ─────────────────────────────────────────────────────────────
// Canvix server middleware.
//
// Single responsibility today: the competition AI boundary guard
// (src/lib/hybrid/competition-ai-guard.ts). In the competition
// build (NEXT_PUBLIC_HYBRID_COMPETITION=1), BYO-provider AI routes
// are refused at the server boundary — UI hiding alone is not
// enforcement. Production builds pass through unchanged.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from 'next/server'
import { competitionAiGuard } from '@/lib/hybrid/competition-ai-guard'

export function middleware(req: NextRequest) {
  return competitionAiGuard(req) ?? NextResponse.next()
}

export const config = {
  // Only the AI boundary needs the guard — keep the matcher tight
  // so everything else skips middleware entirely.
  matcher: '/api/ai/:path*',
}
