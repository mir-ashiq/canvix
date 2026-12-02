import { NextRequest, NextResponse } from 'next/server'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { withLogging } from '@/lib/observability'
import { getSiteFonts } from '@/lib/fonts/site-fonts'

export const runtime = 'nodejs'

// /api/fonts/site/<file> — serve an operator-registered font file
// (issue #127). The file must be referenced by the manifest: the
// lookup walks the registry, not the file system, so path traversal
// and unmanifested files both 404. Manifest is mtime-cached, so this
// is one stat + one read on the hot path.

const MIME_BY_EXT: Record<string, string> = {
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

async function __canvix_get(_req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params
  const dir = process.env.CANVIX_CUSTOM_FONTS
  if (!dir || !dir.trim()) return NextResponse.json({ error: 'not configured' }, { status: 404 })
  if (!/^[A-Za-z0-9._-]+$/.test(file) || file.includes('..')) {
    return NextResponse.json({ error: 'invalid file name' }, { status: 400 })
  }
  // the file must be part of the registry — this is the authorization
  // AND the traversal guard (only manifest names are ever resolved)
  const fonts = await getSiteFonts()
  if (!fonts.some((f) => Object.values(f.weights).includes(file))) {
    return NextResponse.json({ error: 'unknown font file' }, { status: 404 })
  }
  try {
    const bytes = await readFile(path.resolve(dir.trim(), file))
    const ext = file.split('.').pop()?.toLowerCase() ?? 'ttf'
    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': MIME_BY_EXT[ext] ?? 'font/ttf',
        // operator files only change with a manifest touch + restart —
        // safe to cache hard
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': String(bytes.length),
      },
    })
  } catch {
    return NextResponse.json({ error: 'font file missing' }, { status: 404 })
  }
}

export const GET = withLogging('GET /api/fonts/site/[file]', __canvix_get)
