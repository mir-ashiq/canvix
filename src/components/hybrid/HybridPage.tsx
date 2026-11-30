// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — competition UI shell (single self-contained
// client surface at /hybrid). Everything Firebase-facing lives
// here; the production Canvix app is untouched.
//
// Sections:
//   1. Setup/onboarding — Firebase config check, App Check state,
//      on-device model status + download UX (user-gesture gated).
//   2. Mode selector — Auto (cloud fallback) / Local-only
//      (privacy) / Cloud-only, with honest availability info.
//   3. Poster generation — prompt → DesignAgent pipeline on hybrid
//      rails → deterministic validation report → live SVG preview
//      → "Open in full editor".
//   4. Text tools — rewrite/translate on the same hybrid rails.
//   5. Offline editing — a blank canvas the user can edit with the
//      full editor even with no connectivity (no AI).
// ─────────────────────────────────────────────────────────────

'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { useToast } from '@/hooks/use-toast'
import { useAppStore } from '@/store/app-store'
import { useT } from '@/lib/i18n'
import {
  Sparkles, Cloud, HardDrive, ShieldCheck, WifiOff, Loader2, Download,
  CheckCircle2, AlertTriangle, XCircle, ChevronDown, Pencil, RefreshCw,
  Languages, ArrowRight, Lock, Info,
} from 'lucide-react'
import {
  generatePoster,
  deterministicDraft,
  blankPage,
  toDesignRecord,
  rewriteText,
  translateText,
  type HybridMode,
  type InferenceEvent,
  type DeviceModelStatus,
} from '@/lib/hybrid/hybrid-service'
import { readFirebaseConfig, probeDeviceModel } from '@/lib/hybrid/hybrid-service'
import { getHybridAI } from '@/lib/hybrid/firebase-client'
import type { DesignAgentRun } from '@/lib/design-agent/pipeline'

// ── tiny local components ─────────────────────────────────────

function Badge({ tone, children }: { tone: 'local' | 'cloud' | 'muted'; children: React.ReactNode }) {
  const cls =
    tone === 'local'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
      : tone === 'cloud'
        ? 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30'
        : 'bg-muted text-muted-foreground border-border'
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  )
}

function PathIcon({ path }: { path: 'on_device' | 'in_cloud' }) {
  return path === 'on_device' ? <HardDrive className="h-3 w-3" /> : <Cloud className="h-3 w-3" />
}

export default function HybridPage() {
  const t = useT()
  const { toast } = useToast()
  const openEditor = useAppStore((s) => s.openEditor)
  const goLanding = useAppStore((s) => s.goLanding)

  const [firebaseReady, setFirebaseReady] = useState<boolean | null>(null)
  const [appCheckOk, setAppCheckOk] = useState<boolean | null>(null)
  const [deviceStatus, setDeviceStatus] = useState<DeviceModelStatus>({ state: 'no-api' })
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [mode, setMode] = useState<HybridMode>('auto')

  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [run, setRun] = useState<DesignAgentRun | null>(null)
  const [events, setEvents] = useState<InferenceEvent[]>([])
  const [previewSvg, setPreviewSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [toolBusy, setToolBusy] = useState(false)
  const [toolOutput, setToolOutput] = useState<{ text: string; path: 'on_device' | 'in_cloud' | null; kind: string } | null>(null)
  const [toolInput, setToolInput] = useState('')
  const [targetLang, setTargetLang] = useState('ko')
  const abortRef = useRef<AbortController | null>(null)

  // ── environment probing (honest, on mount) ──────────────────
  // Both updates are async-sourced (env read defers to the probe
  // microtask too) to avoid a synchronous setState cascade in the
  // effect — the lint rule exists for exactly this pattern.
  useEffect(() => {
    let cancelled = false
    Promise.resolve().then(() => {
      if (!cancelled) setFirebaseReady(readFirebaseConfig() !== null)
    })
    probeDeviceModel().then((status) => {
      if (!cancelled) setDeviceStatus(status)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // ── App Check warm-up as soon as config exists ──────────────
  useEffect(() => {
    if (firebaseReady !== true) return
    let cancelled = false
    getHybridAI()
      .then(() => !cancelled && setAppCheckOk(true))
      .catch((err: unknown) => {
        if (!cancelled) {
          setAppCheckOk(false)
          setError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      cancelled = true
    }
  }, [firebaseReady])

  // ── device model download (user gesture required) ───────────
  const downloadModel = useCallback(async () => {
    setDownloadProgress(0)
    setError(null)
    try {
      const ai = await getHybridAI()
      const { getGenerativeModel, InferenceMode } = await import('firebase/ai')
      const model = getGenerativeModel(ai as never, { mode: InferenceMode.PREFER_ON_DEVICE })
      await model.initializeDeviceModel((p: number) => setDownloadProgress(Math.round(p * 100)))
      setDeviceStatus({ state: 'available' })
      setDownloadProgress(null)
      toast({ title: 'On-device model ready', description: 'Gemini Nano is downloaded and available for local inference.' })
    } catch (err) {
      setDownloadProgress(null)
      setDeviceStatus({ state: 'unavailable' })
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [toast])

  // ── poster generation ───────────────────────────────────────
  const generate = useCallback(async () => {
    const p = prompt.trim()
    if (!p || busy) return
    setBusy(true)
    setError(null)
    setRun(null)
    setEvents([])
    setPreviewSvg(null)
    const ac = new AbortController()
    abortRef.current = ac
    try {
      const result = await generatePoster({
        prompt: p,
        mode,
        signal: ac.signal,
        onInference: (e) => setEvents((prev) => [...prev, e]),
      })
      setRun(result.run)
      if (result.run.pages?.length) {
        const { exportPageToSVG } = await import('@/lib/svg-export')
        const page = result.run.pages[0]
        setPreviewSvg(exportPageToSVG(page, page.width ?? 1080, page.height ?? 1080))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }, [prompt, busy, mode])

  // ── offline / no-AI deterministic draft ─────────────────────
  const draftOffline = useCallback(() => {
    const { pages } = deterministicDraft(prompt.trim() || 'Poster "Untitled" 1080x1350')
    const page = pages[0]
    const rec = toDesignRecord(pages, 'Deterministic draft', page.width ?? 1080, page.height ?? 1080)
    openEditor(rec as never)
  }, [prompt, openEditor])

  const editBlank = useCallback(() => {
    const page = blankPage()
    const rec = toDesignRecord([page], 'Untitled (offline)', page.width ?? 1080, page.height ?? 1080)
    openEditor(rec as never)
  }, [openEditor])

  // ── open AI result in the full editor ───────────────────────
  const openInEditor = useCallback(() => {
    if (!run?.pages?.length) return
    const page = run.pages[0]
    const rec = toDesignRecord(run.pages, 'Hybrid poster', page.width ?? 1080, page.height ?? 1080)
    openEditor(rec as never)
  }, [run, openEditor])

  // ── text tools ──────────────────────────────────────────────
  const runTool = useCallback(
    async (kind: 'rewrite' | 'translate') => {
      const input = toolInput.trim()
      if (!input || toolBusy) return
      setToolBusy(true)
      setToolOutput(null)
      setError(null)
      try {
        const ai = await getHybridAI()
        const opts = { ai, mode }
        const res =
          kind === 'rewrite'
            ? await rewriteText(opts, input)
            : await translateText(opts, input, targetLang, targetLang === 'ko' ? 'Korean' : targetLang)
        if (res.value) {
          setToolOutput({ text: res.value.text, path: res.path, kind })
        } else {
          setError(res.error ?? 'The model did not return usable output.')
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setToolBusy(false)
      }
    },
    [toolInput, toolBusy, mode, targetLang],
  )

  // ── derived UI state ────────────────────────────────────────
  const localCapable = deviceStatus.state === 'available' || deviceStatus.state === 'downloadable'
  const modeBlocked =
    (mode === 'local-only' && deviceStatus.state !== 'available')
      ? 'On-device model not ready — download it first (privacy mode never falls back to cloud).'
      : null
  const lastPath = events.length ? events[events.length - 1].path : null
  const allLocal = events.length > 0 && events.every((e) => e.path === 'on_device')
  const anyCloud = events.some((e) => e.path === 'in_cloud')

  const checks = run?.checks
  const failedChecks = useMemo(() => {
    if (!checks) return []
    return checks.passed ? [] : checks.failures
  }, [checks])

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold leading-tight">Canvix Hybrid</h1>
              <p className="text-xs text-muted-foreground">#BuildHybridAI 2026 edition</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {lastPath && (
              <Badge tone={allLocal ? 'local' : anyCloud ? 'cloud' : 'muted'}>
                <PathIcon path={lastPath} />
                {allLocal ? '100% on-device' : anyCloud ? 'cloud used' : 'inferred'}
              </Badge>
            )}
            <Button variant="ghost" size="sm" onClick={goLanding}>
              <ArrowRight className="mr-1 h-4 w-4" /> {t('Back to Canvix')}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 space-y-6">
        {/* ── 1. environment / onboarding ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Info className="h-4 w-4" /> Environment
          </h2>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="inline-flex items-center gap-1.5">
              {firebaseReady === null ? <Loader2 className="h-4 w-4 animate-spin" /> : firebaseReady ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <XCircle className="h-4 w-4 text-red-500" />}
              Firebase config
            </span>
            <span className="inline-flex items-center gap-1.5">
              {appCheckOk === null ? <Loader2 className="h-4 w-4 animate-spin" /> : appCheckOk ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
              App Check
            </span>
            <span className="inline-flex items-center gap-1.5">
              {deviceStatus.state === 'available' ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : deviceStatus.state === 'no-api' ? <XCircle className="h-4 w-4 text-red-500" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
              On-device model:{' '}
              {deviceStatus.state === 'available' && 'ready'}
              {deviceStatus.state === 'downloadable' && 'needs download'}
              {deviceStatus.state === 'downloading' && 'downloading…'}
              {deviceStatus.state === 'unavailable' && 'unavailable on this device'}
              {deviceStatus.state === 'no-api' && 'Chrome 139+ with the Prompt API flag required'}
            </span>
          </div>
          {deviceStatus.state === 'downloadable' && (
            <div className="space-y-2">
              <Button size="sm" onClick={downloadModel} disabled={downloadProgress !== null}>
                <Download className="mr-1 h-4 w-4" />
                {downloadProgress !== null ? `Downloading… ${downloadProgress}%` : 'Download on-device model (Gemini Nano)'}
              </Button>
              {downloadProgress !== null && <Progress value={downloadProgress} className="h-2" />}
              <p className="text-xs text-muted-foreground">
                Several hundred MB; stays on this device. Required for privacy (local-only) mode.
              </p>
            </div>
          )}
          {firebaseReady === false && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              Firebase is not configured on this deployment. Set the NEXT_PUBLIC_FIREBASE_* variables —
              see docs/HYBRID.md in the repository for the 5-minute setup.
            </div>
          )}
        </section>

        {/* ── 2. mode selector ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold">Inference mode</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {([
              { id: 'auto', icon: RefreshCw, title: 'Auto', desc: 'On-device first, cloud fallback. Best experience.' },
              { id: 'local-only', icon: Lock, title: 'Local-only', desc: 'Privacy mode — prompts never leave this device. No cloud fallback.' },
              { id: 'cloud-only', icon: Cloud, title: 'Cloud-only', desc: 'Always the cloud model. Strongest planner quality.' },
            ] as const).map((m) => (
              <button
                key={m.id}
                onClick={() => setMode(m.id)}
                className={`rounded-lg border p-3 text-left transition-colors ${mode === m.id ? 'border-violet-500 bg-violet-500/10' : 'border-border hover:border-violet-500/50'}`}
              >
                <div className="flex items-center gap-2 text-sm font-medium">
                  <m.icon className="h-4 w-4" /> {m.title}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{m.desc}</p>
              </button>
            ))}
          </div>
          {modeBlocked && (
            <p className="text-xs text-amber-600 dark:text-amber-400">{modeBlocked}</p>
          )}
        </section>

        {/* ── 3. poster generation ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold">Generate a poster</h2>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && generate()}
              placeholder={'e.g. Launch poster for "Canvix Hybrid" — headline "Create Anywhere", warm palette, 1080x1350'}
              disabled={busy}
            />
            <div className="flex gap-2">
              <Button onClick={generate} disabled={busy || !prompt.trim() || !!modeBlocked || firebaseReady !== true}>
                {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1 h-4 w-4" />}
                Generate
              </Button>
              {busy && (
                <Button variant="outline" onClick={() => abortRef.current?.abort()}>
                  Stop
                </Button>
              )}
            </div>
          </div>

          {busy && (
            <p className="text-sm text-muted-foreground">
              Extracting brief → planning (hybrid AI) → compiling → deterministic checks…
            </p>
          )}
          {error && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-400">
              {error}
            </div>
          )}

          {/* preview + validation report */}
          {previewSvg && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                <div
                  className="mx-auto w-full max-w-md [&>svg]:h-auto [&>svg]:w-full"
                  dangerouslySetInnerHTML={{ __html: previewSvg }}
                />
              </div>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {events.map((e, i) => (
                    <Badge key={i} tone={e.path === 'on_device' ? 'local' : 'cloud'}>
                      <PathIcon path={e.path} />
                      {e.op} · {e.path === 'on_device' ? 'device' : 'cloud'}
                      {e.ok ? '' : ' · failed'}
                    </Badge>
                  ))}
                </div>
                {run && (
                  <div className="space-y-1 text-sm">
                    <div className="flex items-center gap-1.5 font-medium">
                      {run.outcome === 'passed' ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-500" />
                      )}
                      Outcome: {run.outcome}
                    </div>
                    {checks && (
                      <p className="text-muted-foreground">
                        {checks.passed
                          ? 'Deterministic checks passed — exact texts preserved, WCAG contrast, text fit, no unintended overlap.'
                          : `Checks failed: ${failedChecks.join('; ')}`}
                      </p>
                    )}
                    {run.warnings.length > 0 && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        Warnings: {run.warnings.join('; ')}
                      </p>
                    )}
                    {allLocal && (
                      <Badge tone="local">
                        <ShieldCheck className="h-3 w-3" /> Privacy: this design never left the device
                      </Badge>
                    )}
                  </div>
                )}
                <Button onClick={openInEditor} disabled={!run?.pages?.length}>
                  <Pencil className="mr-1 h-4 w-4" /> Open in full editor — fully editable
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* ── 4. text tools ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold">On-the-fly text tools</h2>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={toolInput}
              onChange={(e) => setToolInput(e.target.value)}
              placeholder="Paste copy to rewrite or translate…"
              disabled={toolBusy}
            />
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => runTool('rewrite')} disabled={toolBusy || !toolInput.trim()}>
                {toolBusy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />}
                Rewrite
              </Button>
              <div className="flex items-center gap-1">
                <select
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                >
                  <option value="ko">한</option>
                  <option value="en">EN</option>
                  <option value="ja">日</option>
                  <option value="es">ES</option>
                </select>
                <Button size="sm" variant="outline" onClick={() => runTool('translate')} disabled={toolBusy || !toolInput.trim()}>
                  <Languages className="mr-1 h-4 w-4" /> Translate
                </Button>
              </div>
            </div>
          </div>
          {toolOutput && (
            <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <Badge tone={toolOutput.path === 'on_device' ? 'local' : 'cloud'}>
                  {toolOutput.path ? <PathIcon path={toolOutput.path} /> : null}
                  {toolOutput.path === 'on_device' ? 'ran on-device' : 'ran in cloud'}
                </Badge>
                <span className="text-xs text-muted-foreground">{toolOutput.kind}</span>
              </div>
              <p className="text-sm">{toolOutput.text}</p>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(toolOutput.text)
                  toast({ title: 'Copied' })
                }}
              >
                Copy
              </Button>
            </div>
          )}
        </section>

        {/* ── 5. offline ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <WifiOff className="h-4 w-4" /> Offline
          </h2>
          <p className="text-sm text-muted-foreground">
            Canvix&apos;s editor itself never needs the network. Start a blank canvas or a
            deterministic template draft — both fully editable right now, AI or not.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={editBlank}>
              <Pencil className="mr-1 h-4 w-4" /> Blank canvas (works offline)
            </Button>
            <Button variant="outline" size="sm" onClick={draftOffline}>
              <Sparkles className="mr-1 h-4 w-4" /> Deterministic draft (no AI)
            </Button>
          </div>
        </section>

        <footer className="pb-8 text-center text-xs text-muted-foreground">
          <p>
            Canvix Hybrid — Google #BuildHybridAI 2026 entry. All AI inference on this page runs
            through Firebase AI Logic (Gemini Nano on-device + Gemini cloud fallback).
          </p>
        </footer>
      </main>
    </div>
  )
}
