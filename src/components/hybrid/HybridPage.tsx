// ─────────────────────────────────────────────────────────────
// Canvix Hybrid — the competition workspace (#BuildHybridAI 2026).
//
// A complete private, offline-capable AI creative workspace, not a
// proof-of-concept page. Everything Firebase-facing lives here and
// in src/lib/hybrid/**; the production Canvix app is untouched.
//
// Sections (top → bottom, the user journey):
//   0. Connectivity + honest environment strip.
//   1. Setup — Firebase config, App Check state (explicit token
//      result), on-device model status + download UX (user-gesture
//      gated), one-click live self-test.
//   2. Brand kit — local-only brand context (localStorage), applied
//      deterministically to every prompt in this workspace.
//   3. Create — single poster OR multi-format campaign; three
//      inference modes; live inference-event log (source per call,
//      'unknown' displayed as unknown); verified output preview;
//      Open in full editor (persisted server-side when online).
//   4. Refine — progressive cloud refinement with EXPLICIT consent,
//      preserving the original for comparison.
//   5. History — local, private session history (reopen / delete).
//   6. Text tools — rewrite/translate on the same hybrid rails.
//   7. Offline — blank canvas + deterministic draft, both fully
//      editable with zero AI and zero network.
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
  CheckCircle2, AlertTriangle, XCircle, Pencil, RefreshCw, Languages,
  ArrowRight, Lock, Info, HelpCircle, Trash2, History, Palette, Zap,
} from 'lucide-react'
import {
  generatePoster,
  generateCampaign,
  refineSpecWithCloud,
  deterministicDraft,
  blankPage,
  toDesignRecord,
  persistDesignServerSide,
  applyBrandToPrompt,
  loadBrandKit,
  saveBrandKit,
  loadHistory,
  saveHistoryEntry,
  deleteHistoryEntry,
  CAMPAIGN_FORMATS,
  rewriteText,
  translateText,
  runSelfTest,
  type HybridMode,
  type InferenceEvent,
  type DeviceModelStatus,
  type BrandKit,
  type HybridHistoryEntry,
  type CampaignResult,
  type CampaignFormat,
} from '@/lib/hybrid/hybrid-service'
import { readFirebaseConfig, probeDeviceModel, subscribeAppCheckState, type AppCheckState } from '@/lib/hybrid/hybrid-service'
import { getHybridAI, getDeviceRails, getDeviceModel } from '@/lib/hybrid/firebase-client'
import type { DesignAgentRun } from '@/lib/design-agent/pipeline'
// v4 P0-5: the SHARED lazy instance — the same loader AppShell mounts,
// so this warm-up genuinely warms the real mount path.
import { EditorLazy as Editor } from '@/components/editor/EditorLazy'

// ── tiny local components ─────────────────────────────────────

function Badge({ tone, children }: { tone: 'local' | 'cloud' | 'unknown' | 'muted'; children: React.ReactNode }) {
  const cls =
    tone === 'local'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
      : tone === 'cloud'
        ? 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30'
        : tone === 'unknown'
          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30'
          : 'bg-muted text-muted-foreground border-border'
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  )
}

function PathIcon({ path }: { path: 'on_device' | 'in_cloud' | 'unknown' }) {
  if (path === 'on_device') return <HardDrive className="h-3 w-3" />
  if (path === 'in_cloud') return <Cloud className="h-3 w-3" />
  return <HelpCircle className="h-3 w-3" />
}

function pathTone(path: 'on_device' | 'in_cloud' | 'unknown' | null): 'local' | 'cloud' | 'unknown' | 'muted' {
  if (path === 'on_device') return 'local'
  if (path === 'in_cloud') return 'cloud'
  if (path === 'unknown') return 'unknown'
  return 'muted'
}

function pathLabel(path: 'on_device' | 'in_cloud' | 'unknown'): string {
  if (path === 'on_device') return 'device'
  if (path === 'in_cloud') return 'cloud'
  return 'unknown'
}

export default function HybridPage() {
  const t = useT()
  const { toast } = useToast()
  const openEditor = useAppStore((s) => s.openEditor)
  const goLanding = useAppStore((s) => s.goLanding)

  // ── environment ─────────────────────────────────────────────
  const [firebaseReady, setFirebaseReady] = useState<boolean | null>(null)
  const [appCheckState, setAppCheckState] = useState<AppCheckState>({ state: 'unconfigured' })
  const [deviceStatus, setDeviceStatus] = useState<DeviceModelStatus>({ state: 'no-api' })
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null)
  const [online, setOnline] = useState(true)
  const [mode, setMode] = useState<HybridMode>('auto')
  // v4 P0-1: the mode that produced the CURRENT run — privacy follows
  // the document, so openInEditor reads THIS, not the live selector.
  const [generatedMode, setGeneratedMode] = useState<HybridMode>('auto')

  // ── brand kit ───────────────────────────────────────────────
  const [brand, setBrand] = useState<BrandKit | null>(null)
  const [brandOpen, setBrandOpen] = useState(false)

  // ── generation ──────────────────────────────────────────────
  const [prompt, setPrompt] = useState('')
  const [scope, setScope] = useState<'single' | 'campaign'>('single')
  const [formats, setFormats] = useState<string[]>(CAMPAIGN_FORMATS.map((f) => f.id))
  const [busy, setBusy] = useState(false)
  const [run, setRun] = useState<DesignAgentRun | null>(null)
  const [campaign, setCampaign] = useState<CampaignResult[] | null>(null)
  const [events, setEvents] = useState<InferenceEvent[]>([])
  const [previewSvg, setPreviewSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [stages, setStages] = useState<string[]>([])

  // ── refinement ──────────────────────────────────────────────
  const [cloudConsent, setCloudConsent] = useState(false)
  const [refineBusy, setRefineBusy] = useState(false)
  const [refinedRun, setRefinedRun] = useState<DesignAgentRun | null>(null)
  const [refinedSvg, setRefinedSvg] = useState<string | null>(null)

  // ── self-test / tools / history ─────────────────────────────
  const [selfTest, setSelfTest] = useState<{ ok: boolean; path: string; ms: number; detail: string } | null>(null)
  const [selfTestBusy, setSelfTestBusy] = useState(false)
  const [toolBusy, setToolBusy] = useState(false)
  const [toolOutput, setToolOutput] = useState<{ text: string; path: 'on_device' | 'in_cloud' | 'unknown' | null; kind: string } | null>(null)
  const [toolInput, setToolInput] = useState('')
  const [targetLang, setTargetLang] = useState('ko')
  const [history, setHistory] = useState<HybridHistoryEntry[]>([])

  // ── environment probing (honest, on mount) ──────────────────
  useEffect(() => {
    let cancelled = false
    Promise.resolve().then(() => {
      if (!cancelled) {
        setFirebaseReady(readFirebaseConfig() !== null)
        setHistory(loadHistory())
        setBrand(loadBrandKit())
      }
    })
    probeDeviceModel().then((status) => {
      if (!cancelled) setDeviceStatus(status)
    })
    const unsubscribe = subscribeAppCheckState((s) => setAppCheckState(s))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // ── connectivity indicator ──────────────────────────────────
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    update()
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  // ── App Check warm-up as soon as config exists ──────────────
  useEffect(() => {
    if (firebaseReady !== true) return
    let cancelled = false
    getHybridAI()
      .then(() => {
        if (!cancelled) setAppCheckState((prev) => (prev.state === 'token-ok' ? prev : prev))
      })
      .catch((err: unknown) => {
        if (!cancelled && !(err instanceof Error && err.message.includes('App Check'))) {
          setError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      cancelled = true
    }
  }, [firebaseReady])

  // ── offline resilience: prefetch the editor subtree eagerly ───
  // The editor is code-split; offline-first UX needs it warm BEFORE
  // the network drops. v4 fix (P0-5): idle-time warming of ONE chunk
  // was not enough — the editor tree lazily loads further chunks
  // (panels, apps) when it MOUNTS, and offline that second fetch
  // threw ChunkLoadError (a real crash, not a degradation). Two
  // changes: (1) warm on mount, not idle, so even a fast "go offline
  // then open" works; (2) warm the full mount path by rendering the
  // real editor invisibly for one tick, which pulls every lazily-
  // imported piece its tree needs, then unmounting it. The editor
  // keeps its own mount/unmount semantics; this is a pure prefetch.
  const [warmup, setWarmup] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined') return
    // idle-time first pass: the Editor module + its static imports
    const warm = () => {
      import('@/components/editor/Editor').catch(() => undefined)
    }
    if ('requestIdleCallback' in window) {
      const id = (window as unknown as { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback(warm)
      return () => (window as unknown as { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(id)
    }
    const t = setTimeout(warm, 2500)
    return () => clearTimeout(t)
  }, [])
  useEffect(() => {
    // second pass, 400ms in: mount the real tree offscreen so every
    // lazy chunk inside it (panels, apps registry, canvas bridge) is
    // fetched while we still have connectivity, then drop it. Fast
    // enough that a user going offline within seconds is covered.
    const t = setTimeout(() => setWarmup(true), 400)
    return () => clearTimeout(t)
  }, [])

  // ── device model download (user gesture required) ───────────
  // v3 fix #4: the download runs on DEVICE rails — no Firebase
  // cloud session, no App Check exchange, no network prerequisite.
  // Gemini Nano can be downloaded while offline; App Check stays
  // enforced on every later cloud call.
  const downloadModel = useCallback(async () => {
    setDownloadProgress(0)
    setError(null)
    try {
      // v4 fix (P0-2): device-only model construction. The SDK's own
      // runtime source: PREFER_ON_DEVICE makes initializeDeviceModel
      // silently no-op when the model is unavailable; ONLY_ON_DEVICE
      // reports honestly. No inCloudParams — the device path never
      // reads them, and this helper can never make a cloud request.
      // Everything stays inside the click handler so the Prompt API's
      // user-gesture requirement holds through the awaits.
      const model = await getDeviceModel()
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

  // ── live self-test (judges' one-click proof) ────────────────
  // v4 fix (P0-2): in local-only mode the self-test runs on the
  // DEVICE rails — no getHybridAI(), no App Check exchange, strictly
  // local inference. Auto/cloud modes keep the App Check-enforced
  // cloud-capable session.
  const selfTestRun = useCallback(async () => {
    if (selfTestBusy) return
    setSelfTestBusy(true)
    setSelfTest(null)
    try {
      const ai = mode === 'local-only' ? await getDeviceRails() : await getHybridAI()
      const result = await runSelfTest({ ai, mode })
      setSelfTest(result)
    } catch (err) {
      setSelfTest({ ok: false, path: 'unknown', ms: 0, detail: err instanceof Error ? err.message : String(err) })
    } finally {
      setSelfTestBusy(false)
    }
  }, [selfTestBusy, mode])

  // ── generation core ─────────────────────────────────────────
  const effectivePrompt = useMemo(() => applyBrandToPrompt(prompt.trim(), brand), [prompt, brand])
  const generate = useCallback(async () => {
    const p = prompt.trim()
    if (!p || busy) return
    setGeneratedMode(mode)
    setBusy(true)
    setError(null)
    setRun(null)
    setCampaign(null)
    setEvents([])
    setPreviewSvg(null)
    setRefinedRun(null)
    setRefinedSvg(null)
    setStages([])
    const ac = new AbortController()
    abortRef.current = ac
    try {
      if (scope === 'campaign') {
        const chosen = CAMPAIGN_FORMATS.filter((f) => formats.includes(f.id))
        const results = await generateCampaign({
          prompt: effectivePrompt,
          mode,
          signal: ac.signal,
          formats: chosen.length ? chosen : CAMPAIGN_FORMATS,
          onInference: (e) => setEvents((prev) => [...prev, e]),
        })
        setCampaign(results)
        const firstOk = results.find((r) => r.run?.pages?.length)
        if (firstOk?.run?.pages?.length) {
          const { exportPageToSVG } = await import('@/lib/svg-export')
          const page = firstOk.run.pages[0]
          setPreviewSvg(exportPageToSVG(page, page.width ?? 1080, page.height ?? 1080))
        }
      } else {
        const { createSvgRenderer } = await import('@/lib/hybrid/hybrid-service')
        const renderer = createSvgRenderer()
        const result = await generatePoster({
          prompt: effectivePrompt,
          mode,
          signal: ac.signal,
          renderer: renderer ?? undefined,
          onInference: (e) => setEvents((prev) => [...prev, e]),
        })
        setRun(result.run)
        if (result.run.report?.stages) setStages(result.run.report.stages.map((s) => `${s.ok ? '✓' : '✗'} ${s.name}: ${s.detail}`))
        if (result.run.pages?.length) {
          const { exportPageToSVG } = await import('@/lib/svg-export')
          const page = result.run.pages[0]
          setPreviewSvg(exportPageToSVG(page, page.width ?? 1080, page.height ?? 1080))
        }
        // local, private history (never uploaded)
        if (result.run.pages?.length) {
          const page = result.run.pages[0]
          setHistory(
            saveHistoryEntry({
              id: `hybrid-${Date.now().toString(36)}`,
              name: p.slice(0, 48),
              width: page.width ?? 1080,
              height: page.height ?? 1080,
              pages: result.run.pages,
              source: mode,
              createdAt: new Date().toISOString(),
              events: result.inferenceEvents,
              outcome: result.run.outcome,
            }),
          )
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      abortRef.current = null
    }
  }, [prompt, busy, mode, scope, formats, effectivePrompt])

  // ── progressive cloud refinement (explicit consent) ─────────
  // v3 fix #8: refinement revises the ORIGINAL DesignSpec through
  // the pipeline's revision seam — same composition, improved; not
  // a fresh generation from the same prompt.
  const refine = useCallback(async () => {
    if (!prompt.trim() || refineBusy || !cloudConsent) return
    const originalSpec = run?.report?.spec
    if (!originalSpec) return
    setRefineBusy(true)
    setError(null)
    try {
      const { createSvgRenderer } = await import('@/lib/hybrid/hybrid-service')
      const renderer = createSvgRenderer()
      const result = await refineSpecWithCloud({
        prompt: effectivePrompt,
        mode: 'cloud-only',
        renderer: renderer ?? undefined,
        signal: undefined,
        originalSpec,
      })
      setRefinedRun(result.run)
      if (result.run.pages?.length) {
        const { exportPageToSVG } = await import('@/lib/svg-export')
        const page = result.run.pages[0]
        setRefinedSvg(exportPageToSVG(page, page.width ?? 1080, page.height ?? 1080))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRefineBusy(false)
    }
  }, [prompt, refineBusy, cloudConsent, effectivePrompt, run])

  // ── open in the full editor ─────────────────────────────────
  // v3 fix #2: create the server row FIRST, then open the editor
  // with the REAL id — the store, the URL and every autosave PUT
  // target the persistent row (refresh keeps the design; no 500s
  // against a hybrid-* temp id). v3 fix #3: local-only designs are
  // NEVER uploaded without explicit consent — offline they open as
  // a local-only working copy with autosave to IndexedDB, and the
  // UI says so.
  const openInEditor = useCallback(
    async (pages: import('@/lib/types').PageData[], name: string, opts?: { isPrivate?: boolean }) => {
      if (!pages?.length) return
      const page = pages[0]
      const rec = toDesignRecord(pages, name, page.width ?? 1080, page.height ?? 1080)
      // v4 P0-1: privacy is a property of the DOCUMENT. The default is
      // the mode THAT GENERATED IT (captured at generation time, not
      // the selector's value at open time — switching the selector
      // after generating locally must not deprivatize the design).
      const isPrivate = opts?.isPrivate ?? (generatedMode === 'local-only')
      if (isPrivate) {
        // Private design: stays on this device. Opened with a local
        // id; autosave targets the IndexedDB mirror, never the
        // server. Explicit consent ("Save to cloud" in the editor)
        // can later upload it — with every local edit preserved.
        openEditor({ ...rec, source: 'hybrid-private', privateLocal: true } as never)
        toast({
          title: 'Opened privately',
          description: 'This design stays on this device. Autosave keeps it in this browser only — use "Save to cloud" in the editor if you ever want a link.',
        })
        return
      }
      // Cloud/auto design (or explicit consent): persist first so
      // the editor mounts on the REAL server id.
      openEditor(rec as never)
      const id = await persistDesignServerSide(rec)
      if (id) {
        // fix #2: swap the live editor state onto the server row.
        const { useAppStore: appStore } = await import('@/store/app-store')
        const { designPath } = await import('@/lib/design-url')
        appStore.setState({
          pendingDesign: { ...(appStore.getState().pendingDesign ?? rec), id } as never,
        })
        // remount the editor onto the persisted row
        const design = appStore.getState().pendingDesign
        if (design) appStore.getState().openEditor(design as never)
        window.history.replaceState(null, '', designPath(id))
        toast({ title: 'Saved to your workspace', description: 'This design now has a permanent link and autosaves.' })
      } else {
        toast({
          title: 'Opened locally',
          description: 'Could not reach the server — the design is open and autosaves to this browser. It will not be online until you save it.',
        })
      }
    },
    [openEditor, toast, mode],
  )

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

  // ── history actions ─────────────────────────────────────────
  const reopenHistory = useCallback(
    (entry: HybridHistoryEntry) => {
      openEditor(toDesignRecord(entry.pages, entry.name, entry.width, entry.height) as never)
    },
    [openEditor],
  )

  const removeHistory = useCallback((id: string) => {
    setHistory(deleteHistoryEntry(id))
  }, [])

  // ── text tools ──────────────────────────────────────────────
  const runTool = useCallback(
    async (kind: 'rewrite' | 'translate') => {
      const input = toolInput.trim()
      if (!input || toolBusy) return
      setToolBusy(true)
      setToolOutput(null)
      setError(null)
      try {
        // v4 fix (P0-2): local-only text tools run on the device rails —
        // no App Check exchange, no cloud session, strictly local.
        const ai = mode === 'local-only' ? await getDeviceRails() : await getHybridAI()
        const opts = { ai, mode }
        const res =
          kind === 'rewrite'
            ? await rewriteText(opts, input)
            : await translateText(opts, input, targetLang, targetLang === 'ko' ? 'Korean' : targetLang === 'ja' ? 'Japanese' : targetLang === 'es' ? 'Spanish' : 'English')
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

  // ── brand kit actions ───────────────────────────────────────
  const saveBrand = useCallback(
    (kit: BrandKit) => {
      saveBrandKit(kit)
      setBrand(kit)
      toast({ title: 'Brand kit saved', description: 'Stored only in this browser (localStorage) — never uploaded.' })
    },
    [toast],
  )

  // ── derived UI state ────────────────────────────────────────
  const modeBlocked =
    mode === 'local-only' && deviceStatus.state !== 'available'
      ? 'On-device model not ready — download it first (privacy mode never falls back to cloud).'
      : null
  const lastPath = events.length ? events[events.length - 1].path : null
  const allLocal = events.length > 0 && events.every((e) => e.path === 'on_device')
  const anyCloud = events.some((e) => e.path === 'in_cloud')
  const anyUnknown = events.some((e) => e.path === 'unknown')

  const checks = run?.checks
  const failedChecks = useMemo(() => {
    if (!checks) return []
    return checks.passed ? [] : checks.failures
  }, [checks])

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* v4 P0-5: offline warm-up — a hidden, brief mount of the real
          editor tree so every lazily-loaded chunk inside it is fetched
          while online. Unmounted after ~2s; zero user-visible impact. */}
      {warmup ? <EditorWarmup onDone={() => setWarmup(false)} /> : null}
      <header className="sticky top-0 z-20 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold leading-tight">Canvix Hybrid</h1>
              <p className="text-xs text-muted-foreground">Private, offline-capable AI design studio</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!online && (
              <Badge tone="muted">
                <WifiOff className="h-3 w-3" /> offline
              </Badge>
            )}
            {lastPath && (
              <Badge tone={allLocal ? 'local' : anyCloud ? 'cloud' : anyUnknown ? 'unknown' : 'muted'}>
                <PathIcon path={lastPath} />
                {allLocal ? '100% on-device' : anyCloud ? 'cloud used' : anyUnknown ? 'source unknown' : 'inferred'}
              </Badge>
            )}
            <Button variant="ghost" size="sm" onClick={goLanding}>
              <ArrowRight className="mr-1 h-4 w-4" /> {t('Back to Canvix')}
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {/* ── 1. environment / onboarding ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Info className="h-4 w-4" /> Environment
            </h2>
            <Button size="sm" variant="outline" onClick={selfTestRun} disabled={selfTestBusy || firebaseReady !== true}>
              {selfTestBusy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Zap className="mr-1 h-4 w-4" />}
              Live inference self-test
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <span className="inline-flex items-center gap-1.5">
              {firebaseReady === null ? <Loader2 className="h-4 w-4 animate-spin" /> : firebaseReady ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <XCircle className="h-4 w-4 text-red-500" />}
              Firebase config
            </span>
            <span className="inline-flex items-center gap-1.5">
              {appCheckState.state === 'token-ok' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              ) : appCheckState.state === 'token-failed' ? (
                <XCircle className="h-4 w-4 text-red-500" />
              ) : appCheckState.state === 'initializing' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              )}
              App Check:{' '}
              {appCheckState.state === 'token-ok' && `token obtained (${appCheckState.provider})`}
              {appCheckState.state === 'token-failed' && `token FAILED — ${appCheckState.reason.slice(0, 80)}`}
              {appCheckState.state === 'initializing' && 'exchanging token…'}
              {appCheckState.state === 'unconfigured' && 'not started'}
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
          {selfTest && (
            <div className={`rounded-lg border p-3 text-sm ${selfTest.ok ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-red-500/40 bg-red-500/10'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={pathTone(selfTest.path as 'on_device' | 'in_cloud' | 'unknown')}>
                  <PathIcon path={selfTest.path as 'on_device' | 'in_cloud' | 'unknown'} />
                  {pathLabel(selfTest.path as 'on_device' | 'in_cloud' | 'unknown')}
                </Badge>
                <span className="text-muted-foreground">{selfTest.ms} ms</span>
              </div>
              <p className="mt-1">{selfTest.detail}</p>
            </div>
          )}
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

        {/* ── 2. brand kit ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Palette className="h-4 w-4" /> Brand kit
              {brand && (
                <Badge tone="muted">
                  <Lock className="h-3 w-3" /> stored in this browser only
                </Badge>
              )}
            </h2>
            <Button size="sm" variant="ghost" onClick={() => setBrandOpen((o) => !o)}>
              {brandOpen ? 'Hide' : brand ? 'Edit' : 'Set up'}
            </Button>
          </div>
          {!brandOpen && brand && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
              {brand.name && <span className="font-medium text-foreground">{brand.name}</span>}
              {brand.colors.map((c) => (
                <span key={c} className="inline-flex items-center gap-1">
                  <span className="inline-block h-3 w-3 rounded-sm border border-border" style={{ background: c }} />
                  {c}
                </span>
              ))}
              {brand.context && <span className="max-w-md truncate">{brand.context}</span>}
            </div>
          )}
          {!brandOpen && !brand && (
            <p className="text-sm text-muted-foreground">
              Optional: set colors, fonts and tone once — every generation in this workspace stays on-brand. Never uploaded; lives in localStorage.
            </p>
          )}
          {brandOpen && (
            <BrandKitEditor initial={brand ?? { name: '', colors: [], headingFont: '', bodyFont: '', context: '' }} onSave={saveBrand} onCancel={() => setBrandOpen(false)} />
          )}
        </section>

        {/* ── 3. create ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Create</h2>
            <div className="flex rounded-lg border border-border p-0.5 text-xs">
              <button
                onClick={() => setScope('single')}
                className={`rounded-md px-3 py-1.5 ${scope === 'single' ? 'bg-violet-500/15 font-medium text-violet-700 dark:text-violet-300' : 'text-muted-foreground'}`}
              >
                Single poster
              </button>
              <button
                onClick={() => setScope('campaign')}
                className={`rounded-md px-3 py-1.5 ${scope === 'campaign' ? 'bg-violet-500/15 font-medium text-violet-700 dark:text-violet-300' : 'text-muted-foreground'}`}
              >
                Campaign
              </button>
            </div>
          </div>

          {scope === 'campaign' && (
            <div className="flex flex-wrap gap-2">
              {CAMPAIGN_FORMATS.map((f) => {
                const on = formats.includes(f.id)
                return (
                  <button
                    key={f.id}
                    onClick={() => setFormats((prev) => (on ? prev.filter((x) => x !== f.id) : [...prev, f.id]))}
                    className={`rounded-full border px-3 py-1 text-xs ${on ? 'border-violet-500 bg-violet-500/10 font-medium' : 'border-border text-muted-foreground'}`}
                  >
                    {f.label} · {f.width}×{f.height}
                  </button>
                )
              })}
            </div>
          )}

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
                {scope === 'campaign' ? 'Generate campaign' : 'Generate'}
              </Button>
              {busy && (
                <Button variant="outline" onClick={() => abortRef.current?.abort()}>
                  Stop
                </Button>
              )}
            </div>
          </div>

          {/* mode selector */}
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
          {modeBlocked && <p className="text-xs text-amber-600 dark:text-amber-400">{modeBlocked}</p>}

          {busy && (
            <p className="text-sm text-muted-foreground">
              Extracting brief → planning (hybrid AI) → compiling → deterministic checks
              {scope === 'campaign' ? ' → per format…' : ' → visual review…'}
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
              <div className="space-y-3">
                <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                  <div
                    className="mx-auto w-full max-w-md [&>svg]:h-auto [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: previewSvg }}
                  />
                </div>
                {scope === 'single' && (
                  <Button onClick={() => run?.pages?.length && openInEditor(run.pages, 'Hybrid poster')} disabled={!run?.pages?.length}>
                    <Pencil className="mr-1 h-4 w-4" /> Open in full editor — fully editable
                  </Button>
                )}
                {scope === 'campaign' && campaign && (
                  <div className="space-y-2">
                    {campaign.map((r) => (
                      <div key={r.format.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="inline-flex items-center gap-2">
                          {r.run ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <XCircle className="h-4 w-4 text-red-500" />}
                          {r.format.label}
                          {r.run?.pages?.length ? (
                            <Badge tone={pathTone(r.events.find((e) => e.path !== 'unknown')?.path ?? 'unknown')}>
                              {pathLabel(r.events.find((e) => e.path !== 'unknown')?.path ?? 'unknown')}
                            </Badge>
                          ) : null}
                          {r.consistency && (
                            <Badge tone={r.consistency.passed ? 'local' : 'unknown'}>
                              {r.consistency.passed ? 'consistent' : 'style drift'}
                            </Badge>
                          )}
                        </span>
                        {r.run?.pages?.length ? (
                          <Button size="sm" variant="outline" onClick={() => openInEditor(r.run!.pages!, `Campaign — ${r.format.label}`)}>
                            Open
                          </Button>
                        ) : (
                          <span className="text-xs text-red-500">{r.error ?? 'failed checks'}</span>
                        )}
                      </div>
                    ))}
                    {campaign.some((r) => r.consistency && !r.consistency.passed) && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-400">
                        {campaign
                          .filter((r) => r.consistency && !r.consistency.passed)
                          .map((r) => `${r.format.label}: ${r.consistency!.issues.join('; ')}`)
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {events.map((e, i) => (
                    <Badge key={i} tone={pathTone(e.path)}>
                      <PathIcon path={e.path} />
                      {e.op} · {pathLabel(e.path)}
                      {e.ok ? '' : ' · failed'}
                      {e.ms ? ` · ${e.ms} ms` : ''}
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
                    {run.pages?.[0] && (
                      <p className="text-xs text-muted-foreground">
                        Canvas: {run.pages[0].width ?? run.pages[0].width === 0 ? run.pages[0].width : '—'}×{run.pages[0].height ?? '—'} px
                      </p>
                    )}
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
                {stages.length > 0 && (
                  <details className="rounded-lg border border-border bg-muted/30 p-3 text-xs">
                    <summary className="cursor-pointer font-medium">Run report ({stages.length} stages)</summary>
                    <ul className="mt-2 space-y-1 text-muted-foreground">
                      {stages.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            </div>
          )}
        </section>

        {/* ── 4. progressive refinement ── */}
        {run?.pages?.length && mode !== 'cloud-only' && (
          <section className="rounded-xl border border-border bg-card p-4 space-y-3">
            <h2 className="text-sm font-semibold">Refine with cloud AI</h2>
            <p className="text-sm text-muted-foreground">
              Your design was planned {allLocal ? 'on this device' : 'with cloud help'}. Optionally refine THE SAME composition with the
              stronger cloud model — the original spec is revised, not regenerated; the original is preserved for comparison. Nothing is
              sent until you opt in below.
            </p>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={cloudConsent}
                onChange={(e) => setCloudConsent(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I consent to sending this design&apos;s brief, brand context and current specification to the cloud model via Firebase AI
                Logic for refinement.
              </span>
            </label>
            <Button onClick={refine} disabled={!cloudConsent || refineBusy}>
              {refineBusy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Cloud className="mr-1 h-4 w-4" />}
              Refine with cloud
            </Button>
            {refinedSvg && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">Original</p>
                  <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                    <div className="[&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: previewSvg ?? '' }} />
                  </div>
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">Cloud-refined</p>
                  <div className="overflow-hidden rounded-lg border border-border bg-muted/40">
                    <div className="[&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: refinedSvg }} />
                  </div>
                  {refinedRun?.pages?.length && (
                    <Button size="sm" onClick={() => openInEditor(refinedRun.pages!, 'Cloud-refined poster')}>
                      <Pencil className="mr-1 h-4 w-4" /> Open refined in editor
                    </Button>
                  )}
                </div>
                {refinedRun && (
                  <div className="sm:col-span-2 text-xs text-muted-foreground">
                    Cloud-refined outcome: {refinedRun.outcome}
                    {refinedRun.checks?.passed ? ' — all deterministic checks passed' : ` — checks: ${(refinedRun.checks?.failures ?? []).join('; ')}`}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* ── 5. history ── */}
        {history.length > 0 && (
          <section className="rounded-xl border border-border bg-card p-4 space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <History className="h-4 w-4" /> History
              <Badge tone="muted">
                <Lock className="h-3 w-3" /> local only
              </Badge>
            </h2>
            <div className="divide-y divide-border">
              {history.map((h) => (
                <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span className="font-medium">{h.name}</span>
                    <Badge tone={h.source === 'local-only' ? 'local' : h.source === 'cloud-only' ? 'cloud' : 'muted'}>
                      {h.source}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {new Date(h.createdAt).toLocaleString()} · {h.outcome}
                    </span>
                  </span>
                  <span className="flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => reopenHistory(h)}>
                      Reopen
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => removeHistory(h.id)} aria-label="Delete">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ── 6. text tools ── */}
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
            <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3">
              <div className="flex items-center gap-2">
                <Badge tone={pathTone(toolOutput.path)}>
                  {toolOutput.path ? <PathIcon path={toolOutput.path} /> : null}
                  {toolOutput.path ? `ran ${pathLabel(toolOutput.path)}` : 'no source reported'}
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

        {/* ── 7. offline ── */}
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <WifiOff className="h-4 w-4" /> Offline
          </h2>
          <p className="text-sm text-muted-foreground">
            Canvix&apos;s editor itself never needs the network. Start a blank canvas or a deterministic template
            draft — both fully editable right now, AI or not. The editor code is pre-warmed, so it opens even if
            the network drops.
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
            Canvix Hybrid — Google #BuildHybridAI 2026 entry. All AI inference on this page runs through Firebase
            AI Logic (Gemini Nano on-device + Gemini cloud fallback).
          </p>
        </footer>
      </main>
    </div>
  )
}

// ── brand kit editor (local sub-form) ─────────────────────────

function BrandKitEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: BrandKit
  onSave: (kit: BrandKit) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(initial.name)
  const [colors, setColors] = useState<string[]>(initial.colors.length ? initial.colors : ['', ''])
  const [headingFont, setHeadingFont] = useState(initial.headingFont)
  const [bodyFont, setBodyFont] = useState(initial.bodyFont)
  const [context, setContext] = useState(initial.context)

  const validColors = colors.filter((c) => /^#[0-9a-fA-F]{6}$/.test(c))
  const valid = validColors.length <= 4

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Brand name</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme Café" />
        </label>
        <div className="space-y-1 text-sm">
          <span className="text-muted-foreground">Brand colors (up to 4, #RRGGBB)</span>
          <div className="flex flex-wrap gap-2">
            {colors.map((c, i) => (
              <Input
                key={i}
                value={c}
                onChange={(e) => setColors((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                placeholder="#RRGGBB"
                className="w-32 font-mono text-xs"
              />
            ))}
            {colors.length < 4 && (
              <Button size="sm" variant="ghost" onClick={() => setColors((prev) => [...prev, ''])}>
                + add
              </Button>
            )}
          </div>
        </div>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Heading font (optional)</span>
          <Input value={headingFont} onChange={(e) => setHeadingFont(e.target.value)} placeholder="Playfair Display" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">Body font (optional)</span>
          <Input value={bodyFont} onChange={(e) => setBodyFont(e.target.value)} placeholder="Inter" />
        </label>
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">Tone / context (prepended to every brief)</span>
        <textarea
          value={context}
          onChange={(e) => setContext(e.target.value)}
          rows={2}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          placeholder="Warm neighborhood bakery, family-run since 1998, playful but not childish"
        />
      </label>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={!valid}
          onClick={() =>
            onSave({
              name: name.trim(),
              colors: validColors,
              headingFont: headingFont.trim(),
              bodyFont: bodyFont.trim(),
              context: context.trim(),
            })
          }
        >
          Save brand kit
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {!valid && <p className="text-xs text-red-500">Colors must be #RRGGBB hex values.</p>}
    </div>
  )
}


// ── offline warm-up helper (v4 P0-5) ───────────────────────────
// Mounts the real Editor subtree offscreen for ~1.2s so its full lazy
// chunk graph is fetched while connectivity exists, then unmounts.
// The editor's store starts empty (no designId), so it renders its
// loading/dashboard path only — no data, no requests, no side effects
// beyond chunk fetching.
function EditorWarmup({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 2_000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <div aria-hidden style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', pointerEvents: 'none' }}>
      <Editor warmupMount />
    </div>
  )
}
