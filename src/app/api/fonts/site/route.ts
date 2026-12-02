import { NextRequest, NextResponse } from 'next/server'
import { withLogging } from '@/lib/observability'
import { getSiteFonts } from '@/lib/fonts/site-fonts'

export const runtime = 'nodejs'

// /api/fonts/site — the operator-registered font families (issue #127).
// Public and cacheable like the font catalog itself: the list carries
// no user data, and the font files it points at are immutable assets
// served with hard cache headers by /api/fonts/site/<file>.
async function __canvix_get(_req: NextRequest) {
  try {
    const fonts = await getSiteFonts()
    return NextResponse.json(
      { fonts },
      { headers: { 'Cache-Control': 'public, max-age=300' } },
    )
  } catch {
    return NextResponse.json({ fonts: [] })
  }
}

export const GET = withLogging('GET /api/fonts/site', __canvix_get)
