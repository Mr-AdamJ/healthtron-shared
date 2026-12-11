import { useState, useEffect } from 'react'
import { DateHeader } from '../components/DateHeader'
import { Toast } from '../components/Toast'
import { PageHeader } from '../components/PageHeader'
import type { JournalEntry } from '../types/journal'
import type { QuestionConfig } from '../types/journalSettings'
import { journalStore } from '../store/journalStore'
import { settingsStore } from '../store/settingsStore'
import { TEAL, BLUE, CARD_BG, CARD_BORDER, SUBTLE_BG, DIM, MUTED, LABEL } from '../theme'
import { toDateStr } from '../lib/dates'

// ── Built-in question IDs map 1-to-1 to JournalEntry fields ───────────────
const BUILTIN_IDS = new Set([
  'sleepRating', 'sleepLocation', 'sleepEase', 'physicalSymptoms', 'sleepNotes',
  'bedActivities', 'digestion', 'alcohol', 'recharge', 'supplements',
])

function getVal(q: QuestionConfig, entry: JournalEntry): string | string[] | undefined {
  if (BUILTIN_IDS.has(q.id)) return (entry as unknown as Record<string, unknown>)[q.id] as string | string[] | undefined
  return (entry.extras ?? {})[q.id]
}

function patchVal(q: QuestionConfig, entry: JournalEntry, val: string | string[] | undefined): Partial<JournalEntry> {
  if (BUILTIN_IDS.has(q.id)) return { [q.id]: val }
  const extras = { ...(entry.extras ?? {}) }
  if (val === undefined) delete extras[q.id]
  else extras[q.id] = val
  return { extras }
}

function patchSingle(q: QuestionConfig, entry: JournalEntry, option: string): Partial<JournalEntry> {
  const cur = getVal(q, entry) as string | undefined
  return patchVal(q, entry, cur === option ? undefined : option)
}

function patchMulti(q: QuestionConfig, entry: JournalEntry, option: string): Partial<JournalEntry> {
  const cur = (getVal(q, entry) as string[] | undefined) ?? []
  const next = cur.includes(option) ? cur.filter(x => x !== option) : [...cur, option]
  return patchVal(q, entry, next)
}

interface Props {
  today: Date
  initialDate?: Date
  onViewHistory: () => void
  onSave?: () => void
  onBack: () => void
  embedded?: boolean
}

// Local date components, never toISOString(): DateHeader's calendar builds
// dates at LOCAL MIDNIGHT, which is the previous UTC day anywhere east of
// UTC — at +02:00 a picked date opened (and saved) the day before.
function toKey(d: Date) { return toDateStr(d) }

export function JournalScreen({ today, initialDate, onViewHistory, onSave, onBack, embedded }: Props) {
  // Parent should pass a `key` based on initialDate to reset state on date change
  const [current, setCurrent] = useState(initialDate ?? new Date(today))
  const [entry, setEntry] = useState<JournalEntry>(() =>
    journalStore.getOrEmpty(toKey(initialDate ?? today))
  )
  const [toastTick, setToastTick] = useState(0)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [settings] = useState(() => settingsStore.getSettings())

  // Fetch entry from Supabase if not in cache (older than 90-day sync window)
  useEffect(() => {
    const key = toKey(current)
    if (!journalStore.get(key) && journalStore.hasEntry(key)) {
      journalStore.fetchEntry(key).then(fetched => {
        if (fetched) setEntry(fetched)
      }).catch(console.error)
    }
  }, [current])

  function patch(p: Partial<JournalEntry>) {
    setEntry(prev => ({ ...prev, ...p }))
  }

  async function handleSave() {
    setSaveError(null)
    try {
      await journalStore.save({ ...entry, date: toKey(current) }, settings)
      setToastTick(t => t + 1)
      onSave?.()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save')
    }
  }

  function handleImportYesterday() {
    const prev = new Date(current)
    prev.setDate(prev.getDate() - 1)
    const prevEntry = journalStore.get(toKey(prev))
    if (!prevEntry) return
    setEntry(e => ({
      ...e,
      sleepRating: prevEntry.sleepRating,
      sleepLocation: prevEntry.sleepLocation,
      sleepEase: prevEntry.sleepEase,
      physicalSymptoms: [...prevEntry.physicalSymptoms],
      sleepNotes: prevEntry.sleepNotes,
      bedActivities: [...prevEntry.bedActivities],
      digestion: prevEntry.digestion,
      alcohol: prevEntry.alcohol,
      recharge: prevEntry.recharge,
      supplements: [...prevEntry.supplements],
      extras: { ...prevEntry.extras },
    }))
  }

  function getChipStyle(_q: QuestionConfig, _option: string, isSelected: boolean): React.CSSProperties {
    if (embedded) {
      const base: React.CSSProperties = {
        padding: "7px 14px",
        borderRadius: 22,
        fontSize: 12,
        fontWeight: isSelected ? 600 : 500,
        cursor: "pointer",
        userSelect: "none",
        transition: "all 0.15s",
        whiteSpace: "nowrap",
      }
      if (!isSelected) {
        return {
          ...base,
          background: "rgba(255,255,255,0.05)",
          color: "rgba(255,255,255,0.4)",
          border: "0.5px solid rgba(255,255,255,0.12)",
        }
      }
      return {
        ...base,
        background: TEAL,
        color: "#000",
        border: `0.5px solid ${TEAL}`,
      }
    }

    const baseStyle: React.CSSProperties = {
      padding: "5px 12px",
      borderRadius: 20,
      fontSize: 11,
      cursor: "pointer",
      userSelect: "none",
      transition: "all 0.2s"
    }

    if (!isSelected) {
      return {
        ...baseStyle,
        background: SUBTLE_BG,
        color: DIM,
        border: "0.5px solid rgba(255,255,255,0.08)"
      }
    }

    return {
      ...baseStyle,
      background: TEAL,
      color: "#000",
      border: `0.5px solid ${TEAL}`
    }
  }

  const questionLabelStyle: React.CSSProperties = embedded
    ? { fontSize: 14, fontWeight: 500, color: "#fff", marginBottom: 10 }
    : { fontSize: 12, color: MUTED, marginBottom: 8 }
  const chipGap = embedded ? 8 : 6

  function renderQuestion(q: QuestionConfig) {
    const val = getVal(q, entry)

    if (q.type === 'text') {
      return (
        <div key={q.id} style={{ marginBottom: 14 }}>
          <div style={questionLabelStyle}>{q.label}</div>
          <input
            type="text"
            placeholder={q.placeholder ?? 'Optional…'}
            value={(val as string) ?? ''}
            onChange={e => patch(patchVal(q, entry, e.target.value))}
            style={{
              width: "100%",
              padding: "8px 12px",
              background: SUBTLE_BG,
              border: "0.5px solid rgba(255,255,255,0.08)",
              borderRadius: 8,
              color: "#fff",
              fontSize: 12,
              fontFamily: "inherit"
            }}
          />
        </div>
      )
    }

    if (q.type === 'single-select') {
      // Show disabled options only if already selected (preserves historical data)
      const opts = (q.options ?? []).filter(o =>
        !q.disabledOptions?.includes(o) || val === o
      )
      return (
        <div key={q.id} style={{ marginBottom: 14 }}>
          <div style={questionLabelStyle}>{q.label}</div>
          <div style={{ display: "flex", gap: chipGap, flexWrap: "wrap" }}>
            {opts.map(opt => (
              <div
                key={opt}
                style={getChipStyle(q, opt, val === opt)}
                onClick={() => patch(patchSingle(q, entry, opt))}
              >{opt}</div>
            ))}
          </div>
        </div>
      )
    }

    if (q.type === 'multi-select') {
      const arr = (val as string[] | undefined) ?? []
      // Show disabled options only if already selected (preserves historical data)
      const opts = (q.options ?? []).filter(o =>
        !q.disabledOptions?.includes(o) || arr.includes(o)
      )
      return (
        <div key={q.id} style={{ marginBottom: 14 }}>
          <div style={questionLabelStyle}>{q.label}</div>
          <div style={{ display: "flex", gap: chipGap, flexWrap: "wrap" }}>
            {opts.map(opt => (
              <div
                key={opt}
                style={getChipStyle(q, opt, arr.includes(opt))}
                onClick={() => patch(patchMulti(q, entry, opt))}
              >{opt}</div>
            ))}
          </div>
        </div>
      )
    }

    return null
  }

  return (
    <>
      {!embedded && <PageHeader title="Journal" onBack={onBack} />}

      {!embedded && (
        <DateHeader
          current={current}
          today={today}
          onChange={d => { setCurrent(d); setEntry(journalStore.getOrEmpty(toKey(d))) }}
        />
      )}

      <div className={embedded ? undefined : "screen-body"} style={{ padding: embedded ? "0 0 8px" : "8px 16px 88px", color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
        {/* Top bar with import button */}
        <div style={embedded
          ? { display: "flex", justifyContent: "flex-end", alignItems: "center", padding: "4px 18px 14px" }
          : { display: "flex", justifyContent: "flex-end", alignItems: "center", marginBottom: 12, padding: "0 2px" }
        }>
          <div
            onClick={handleImportYesterday}
            style={embedded ? {
              fontSize: 11,
              fontWeight: 600,
              color: TEAL,
              cursor: "pointer",
              padding: "5px 12px",
              background: "rgba(93,202,165,0.08)",
              borderRadius: 20,
              border: "0.5px solid rgba(93,202,165,0.4)",
            } : {
              fontSize: 11,
              color: BLUE,
              cursor: "pointer",
              padding: "5px 12px",
              background: "rgba(133,183,235,0.1)",
              borderRadius: 12,
              border: "0.5px solid rgba(133,183,235,0.2)"
            }}
          >
            Import Yesterday
          </div>
        </div>

        {/* Section cards */}
        {settings.sections.filter(s => s.enabled).map(section => {
          const qs = section.questions.filter(q => q.enabled)
          if (qs.length === 0) return null
          return (
            <div
              key={section.id}
              style={embedded ? {
                margin: "0 14px 10px",
                background: "#222",
                borderRadius: 14,
                padding: "14px 16px",
                border: "0.5px solid rgba(255,255,255,0.06)",
              } : {
                background: CARD_BG,
                borderRadius: 16,
                padding: 16,
                border: CARD_BORDER,
                marginBottom: 8
              }}
            >
              <div style={embedded ? {
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 1,
                color: "rgba(255,255,255,0.5)",
                textTransform: "uppercase",
                marginBottom: 14,
              } : {
                fontSize: 11,
                letterSpacing: 0.5,
                color: LABEL,
                textTransform: "uppercase",
                marginBottom: 14
              }}>
                <span>{section.label}</span>
                {embedded && <span style={{ flex: 1, height: 0.5, background: "rgba(255,255,255,0.1)" }} />}
              </div>

              {qs.map(q => renderQuestion(q))}
            </div>
          )
        })}

        {/* Error message */}
        {saveError && (
          <div style={{ margin: embedded ? '8px 18px' : '8px 0', fontSize: 12, color: '#FF3B30', textAlign: 'center' }}>
            {saveError}
          </div>
        )}

        {/* Save button */}
        <div
          onClick={handleSave}
          style={embedded ? {
            textAlign: "center",
            padding: 12,
            margin: "4px 18px 8px",
            borderRadius: 24,
            fontSize: 13,
            fontWeight: 700,
            color: "#000",
            cursor: "pointer",
            transition: "background 0.2s",
            background: TEAL,
          } : {
            textAlign: "center",
            padding: 11,
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 500,
            color: "#04342C",
            cursor: "pointer",
            marginBottom: 8,
            transition: "background 0.2s",
            background: TEAL
          }}
        >
          Save Journal
        </div>

        {/* View history link */}
        <div
          onClick={onViewHistory}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            fontSize: 12,
            color: LABEL,
            cursor: "pointer",
            padding: "8px 0",
            marginBottom: 8
          }}
        >
          <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
            <circle cx="6.5" cy="6.5" r="6" stroke="currentColor" strokeWidth="1"/>
            <path d="M6.5 3.5V7l2 1.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
          </svg>
          View history
        </div>

        {toastTick > 0 && <Toast key={toastTick} />}
      </div>
    </>
  )
}
