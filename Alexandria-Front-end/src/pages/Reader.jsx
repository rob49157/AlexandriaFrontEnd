import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import * as pdfjsLib from 'pdfjs-dist'
import { useWallet } from '../context/WalletContext'
import WalletSelectModal from '../components/WalletSelectModal'
import { getUpload, getDecryptParams } from '../services/api'
import { openSignedBook } from '../services/lit'
import { deadlineFor, remainingMs } from '../utils/readerDeadline'
import { MOCK_BOOKS } from '../data/mockBooks'
import '../styles/Reader.css'

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

// ── Load steps ────────────────────────────────────────────────────
// The book is decrypted and watermarked on the server (AlexNode
// POST /api/rental/open, KEY-BINDING.md R10): this browser never receives the
// book's key, only its own watermarked copy.
const STEPS = [
  { key: 'params',      label: 'Checking your access'                                   },
  { key: 'signing',     label: "Sign in your wallet to prove it's yours"                },
  { key: 'opening',     label: 'Verifying on-chain access via Lit; watermarking your copy' },
  { key: 'downloading', label: 'Downloading your watermarked copy'                      },
]

// Where "← Back" goes, by the door the Lit Action opened for this reader.
const BACK_PATHS = {
  rental:           '/dashboard/reader',
  uploader:         '/dashboard/archivist',
  librarian_review: '/dashboard/librarian',
}

// Book keys an earlier version of this app kept in IndexedDB (keyStore.js,
// removed 2026-11-29). The browser holds none now; delete what is left, once
// per page load. Deleting a database that does not exist is harmless.
let legacyKeysForgotten = false
function forgetLegacyBookKeys() {
  if (legacyKeysForgotten) return
  legacyKeysForgotten = true
  try {
    indexedDB.deleteDatabase('alexandria-keys')
  } catch {
    // Storage blocked (private window): then nothing was kept either.
  }
}

// ── Countdown ─────────────────────────────────────────────────────
// When the copy closes, and the two clocks that decide it: utils/readerDeadline.js.
function Countdown({ deadline }) {
  const [rem, setRem] = useState(() => remainingMs(deadline))
  useEffect(() => {
    const id = setInterval(() => setRem(remainingMs(deadline)), 1000)
    return () => clearInterval(id)
  }, [deadline])
  if (rem === 0) return <span style={{ color: '#e06060' }}>Expired</span>
  const d = Math.floor(rem / 86_400_000)
  const h = Math.floor((rem % 86_400_000) / 3_600_000)
  const m = Math.floor((rem % 3_600_000) / 60_000)
  const s = Math.floor((rem % 60_000) / 1_000)
  return <span>{d}d {String(h).padStart(2,'0')}:{String(m).padStart(2,'0')}:{String(s).padStart(2,'0')}</span>
}

// ── Component ─────────────────────────────────────────────────────
export default function Reader() {
  const { arweaveHash } = useParams()
  const navigate        = useNavigate()
  const { address, signer, restoring } = useWallet()
  const [showWalletSelect, setShowWalletSelect] = useState(false)

  const [bookTitle,    setBookTitle]    = useState('')
  // When this copy must close ({ wallMs, perfMs }, see deadlineFor), or null for
  // an uploader's copy. Not a dependency of the pipeline below, which sets it:
  // that would re-run the whole open (and its signature prompt) the moment it
  // arrived.
  const [deadline,     setDeadline]     = useState(null)

  // Flow state
  const [loadPhase,    setLoadPhase]    = useState('idle')  // idle|params|signing|opening|downloading|ready|error
  const [doneSteps,    setDoneSteps]    = useState([])
  const [downloadPct,  setDownloadPct]  = useState(0)
  const [loadError,    setLoadError]    = useState(null)
  // Which door the Lit Action let this reader through: rental | uploader |
  // librarian_review. From the server's answer (X-Granted-Via), the same verdict
  // that chose the watermark stamped on every page.
  const [accessMode,   setAccessMode]   = useState('rental')

  // PDF state
  const [pdfDoc,       setPdfDoc]       = useState(null)
  const [totalPages,   setTotalPages]   = useState(0)
  const [currentPage,  setCurrentPage]  = useState(1)
  const [scale,        setScale]        = useState(1.25)
  const [rendering,    setRendering]    = useState(false)

  const canvasRef      = useRef(null)
  const containerRef   = useRef(null)
  const renderTaskRef  = useRef(null)
  // pdf.js moves the watermarked bytes into its worker, so the copy lives there.
  // Destroying the loading task is what frees it.
  const loadingTaskRef = useRef(null)

  // ── Loading pipeline ──
  useEffect(() => {
    // After a reload the wallet reconnects a moment after first render. Wait for
    // it instead of failing with "connect your wallet".
    if (restoring) return undefined
    let cancelled = false

    const run = async () => {
      // The Lit Action only knows a reader by their signature, so there is no
      // reading without a connected wallet that can sign.
      if (!address || !signer) {
        throw new Error('Connect your wallet to open this book.')
      }
      const walletAddr = address
      forgetLegacyBookKeys()

      // Fetch book title for UI
      getUpload(arweaveHash)
        .then(data => { if (!cancelled && data?.title) setBookTitle(data.title) })
        .catch(() => {
          const mock = MOCK_BOOKS.find(b => b.arweaveHash === arweaveHash)
          if (!cancelled && mock) setBookTitle(mock.title)
        })

      // Step 1: the free access check, and what the reader signs over: the
      // sealed envelope and the server's session key.
      setLoadPhase('params')
      const clockAnchor = performance.now()
      const decryptParams = await getDecryptParams(arweaveHash, walletAddr)
      if (cancelled) return
      setDoneSteps(['params'])

      // Steps 2–4: sign; the server has Lit check the chain, decrypts the book
      // and watermarks every page with this wallet; download that copy.
      const { pdfBytes, grantedVia } = await openSignedBook({
        arweaveHash,
        sealedKey: decryptParams.litEncryptedKeyId,
        sessionKeyHash: decryptParams.sessionKeyHash,
        signer,
        address: walletAddr,
        onStage: (stage) => {
          if (cancelled) return
          if (stage === 'opening') setDoneSteps(s => [...s, 'signing'])
          if (stage === 'downloading') setDoneSteps(s => [...s, 'opening'])
          setLoadPhase(stage)
        },
        onProgress: (fraction) => { if (!cancelled) setDownloadPct(Math.round(fraction * 100)) },
      })
      if (cancelled) return
      setAccessMode(grantedVia)
      setDeadline(deadlineFor(grantedVia, decryptParams, clockAnchor))
      setDoneSteps(s => [...s, 'downloading'])

      // Step 5: Render in PDF.js. This transfers `pdfBytes` to the worker:
      // from here its buffer is detached and empty on this side.
      const task = pdfjsLib.getDocument({ data: pdfBytes })
      loadingTaskRef.current = task
      const doc  = await task.promise
      if (cancelled) return

      setPdfDoc(doc)
      setTotalPages(doc.numPages)
      setLoadPhase('ready')
    }

    run().catch(err => {
      if (!cancelled) {
        setLoadPhase('error')
        setLoadError(err.message || 'Failed to open the book.')
      }
    })

    return () => {
      cancelled = true
      // Frees the book held by the pdf.js worker, and the worker itself.
      if (loadingTaskRef.current) {
        loadingTaskRef.current.destroy().catch(() => {})
        loadingTaskRef.current = null
      }
    }
  }, [arweaveHash, address, signer, restoring])

  // ── Render page on canvas ──
  useEffect(() => {
    if (!pdfDoc || loadPhase !== 'ready' || !canvasRef.current) return
    let cancelled = false

    const render = async () => {
      setRendering(true)
      if (renderTaskRef.current) {
        try { renderTaskRef.current.cancel() }
        // eslint-disable-next-line no-empty
        catch {}
      }
      try {
        const page     = await pdfDoc.getPage(currentPage)
        const viewport = page.getViewport({ scale })
        const canvas   = canvasRef.current
        if (!canvas || cancelled) return
        canvas.width  = viewport.width
        canvas.height = viewport.height
        const task = page.render({ canvasContext: canvas.getContext('2d'), viewport })
        renderTaskRef.current = task
        await task.promise
      } catch (e) {
        if (e?.name !== 'RenderingCancelledException') console.error(e)
      } finally {
        if (!cancelled) setRendering(false)
      }
    }

    render()
    return () => { cancelled = true }
  }, [pdfDoc, currentPage, scale, loadPhase])

  // ── Keyboard navigation ──
  useEffect(() => {
    const handle = (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown')  setCurrentPage(p => Math.min(p + 1, totalPages))
      if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')    setCurrentPage(p => Math.max(p - 1, 1))
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [totalPages])

  // ── Close the copy when access ends ──
  // A rental at its expiry; a review copy when its window or challenge review
  // closes (resolveChallenge() can end it sooner: the next open is refused). An
  // uploader's copy has no deadline. Leaving the Reader frees the book (cleanup
  // above). The check runs in this browser, so it keeps honest readers to the
  // rental, not a determined one: see KEY-BINDING.md R10.
  useEffect(() => {
    if (!deadline) return undefined
    const leave = () => navigate(accessMode === 'librarian_review' ? BACK_PATHS.librarian_review : `/book/${arweaveHash}`)
    if (remainingMs(deadline) === 0) {
      leave()
      return undefined
    }
    const id = setInterval(() => {
      if (remainingMs(deadline) === 0) leave()
    }, 5_000)
    return () => clearInterval(id)
  }, [deadline, accessMode, arweaveHash, navigate])

  const zoomIn  = useCallback(() => setScale(s => Math.min(+(s + 0.25).toFixed(2), 2.5)), [])
  const zoomOut = useCallback(() => setScale(s => Math.max(+(s - 0.25).toFixed(2), 0.5)), [])
  const backToBook = useCallback(() => navigate(`/book/${arweaveHash}`), [arweaveHash, navigate])
  // Back to the dashboard tab that lists this book for this reader: renters see
  // their rentals, archivists their uploads, librarians their review queue.
  const goBack = useCallback(() => navigate(BACK_PATHS[accessMode] || BACK_PATHS.rental), [accessMode, navigate])

  // ── Render ──
  if (loadPhase !== 'ready' && loadPhase !== 'error') {
    return (
      <div className="reader-load">
        <div className="reader-load__card">
          <div className="reader-load__spinner" />
          <p className="reader-load__title">
            {bookTitle ? `Opening: ${bookTitle}` : 'Opening book…'}
          </p>
          <div className="reader-load__steps">
            {STEPS.map(({ key, label }) => {
              const done   = doneSteps.includes(key)
              const active = loadPhase === key
              return (
                <div key={key} className={`reader-load__step${done ? ' reader-load__step--done' : active ? ' reader-load__step--active' : ''}`}>
                  <span className="reader-load__step-icon">
                    {done ? '✓' : active ? <span className="reader-load__spin" /> : '○'}
                  </span>
                  <span className="reader-load__step-label">
                    {label}{key === 'downloading' && active ? ` (${downloadPct}%)` : ''}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  if (loadPhase === 'error') {
    const btnStyle = { background: 'var(--accent)', border: 'none', borderRadius: '8px', color: '#0a0a12', fontWeight: 700, padding: '0.625rem 1.5rem', cursor: 'pointer' }
    return (
      <div className="reader-load">
        <div className="reader-load__card">
          <p style={{ color: '#e06060', marginBottom: '1rem', fontWeight: 600 }}>Failed to unlock book</p>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1.5rem', lineHeight: 1.5 }}>
            {loadError}
          </p>
          {/* This page has no navbar, so a wallet that didn't reconnect (e.g. locked) connects here */}
          {!address && (
            <button onClick={() => setShowWalletSelect(true)} style={{ ...btnStyle, marginRight: '0.75rem' }}>
              Connect Wallet
            </button>
          )}
          <button onClick={backToBook} style={btnStyle}>
            ← Back to Book
          </button>
          {showWalletSelect && <WalletSelectModal onClose={() => setShowWalletSelect(false)} />}
        </div>
      </div>
    )
  }

  return (
    <div className="reader">
      {/* ── Top bar ── */}
      <header className="reader__topbar">
        <button className="reader__back" onClick={goBack}>← Back</button>
        <span className="reader__book-title">{bookTitle || arweaveHash}</span>
        <div className="reader__expiry">
          {accessMode === 'librarian_review' ? (
            <>
              <span className="reader__expiry-label">Librarian review copy</span>
              <span className="reader__expiry-timer">
                {deadline ? <>closes in <Countdown deadline={deadline} /></> : 'every page is watermarked'}
              </span>
            </>
          ) : deadline ? (
            <>
              <span className="reader__expiry-label">Expires in</span>
              <span className="reader__expiry-timer"><Countdown deadline={deadline} /></span>
            </>
          ) : accessMode === 'uploader' ? (
            <>
              <span className="reader__expiry-label">Your upload</span>
              <span className="reader__expiry-timer">permanent access</span>
            </>
          ) : null}
        </div>
      </header>

      {/* ── Canvas area ── */}
      <div className="reader__canvas-area" ref={containerRef}>
        {rendering && <div className="reader__page-spinner"><span className="reader-load__spin" /></div>}
        <canvas ref={canvasRef} className="reader__canvas" />
      </div>

      {/* ── Control bar ── */}
      <footer className="reader__controlbar">
        <button
          className="reader__ctrl-btn"
          onClick={() => setCurrentPage(p => Math.max(p - 1, 1))}
          disabled={currentPage <= 1}
          aria-label="Previous page"
        >‹</button>

        <span className="reader__page-info">
          Page <strong>{currentPage}</strong> of {totalPages}
        </span>

        <button
          className="reader__ctrl-btn"
          onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))}
          disabled={currentPage >= totalPages}
          aria-label="Next page"
        >›</button>

        <div className="reader__divider" />

        <button className="reader__ctrl-btn reader__ctrl-btn--zoom" onClick={zoomOut} disabled={scale <= 0.5} aria-label="Zoom out">−</button>
        <span className="reader__zoom-label">{Math.round(scale * 100)}%</span>
        <button className="reader__ctrl-btn reader__ctrl-btn--zoom" onClick={zoomIn}  disabled={scale >= 2.5} aria-label="Zoom in">+</button>
      </footer>
    </div>
  )
}
