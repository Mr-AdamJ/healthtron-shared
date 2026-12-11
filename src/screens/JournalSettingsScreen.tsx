import { useState } from 'react'
import type { JournalSettings, SectionConfig, QuestionConfig, QuestionType } from '../types/journalSettings'
import { settingsStore } from '../store/settingsStore'
import { PageHeader } from '../components/PageHeader'
import { TEAL, CARD_BG, CARD_BORDER, DIM, LABEL } from '../theme'

interface Props {
  onBack: () => void
}

interface EditTarget {
  sectionId: string
  questionId: string | null  // null = new question
}

function typeLabel(q: QuestionConfig): string {
  if (q.type === 'single-select') return `Single · ${q.options?.length ?? 0} options`
  if (q.type === 'multi-select')  return `Multi · ${q.options?.length ?? 0} options`
  return 'Text'
}

function slugify(label: string): string {
  return label.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'question'
}

function makeNewQuestion(sectionId: string): QuestionConfig {
  return {
    id: `custom_${sectionId}_${Date.now()}`, // temp ID, replaced with slugified label on save
    label: '',
    type: 'single-select',
    options: [],
    colorMode: 'none',
    enabled: true,
    builtIn: false,
  }
}

const Toggle = ({ enabled, onToggle }: { enabled: boolean; onToggle: () => void }) => (
  <div onClick={onToggle} style={{
    width: 40, height: 22, borderRadius: 11, cursor: "pointer", position: "relative", flexShrink: 0,
    background: enabled ? "rgba(93,202,165,0.3)" : "rgba(255,255,255,0.1)", transition: "background 0.2s",
  }}>
    <div style={{
      width: 18, height: 18, borderRadius: "50%", position: "absolute", top: 2,
      left: enabled ? 20 : 2, background: enabled ? TEAL : "rgba(255,255,255,0.3)", transition: "left 0.2s, background 0.2s",
    }} />
  </div>
)

const ArrowButton = ({ direction, disabled, onClick }: { direction: 'up' | 'down'; disabled: boolean; onClick: () => void }) => (
  <div onClick={disabled ? undefined : (e) => { e.stopPropagation(); onClick() }} style={{
    width: 32, height: 28, display: "flex", alignItems: "center", justifyContent: "center",
    cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.15 : 0.5, transition: "opacity 0.15s",
  }}>
    <svg width="12" height="12" viewBox="0 0 12 12">
      {direction === "up"
        ? <path d="M2 8L6 3L10 8" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        : <path d="M2 4L6 9L10 4" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  </div>
)

export function JournalSettingsScreen({ onBack }: Props) {
  const [settings, setSettings] = useState<JournalSettings>(() => settingsStore.getSettings())
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null)
  const [draft, setDraft] = useState<QuestionConfig | null>(null)
  const [addingSectionLabel, setAddingSectionLabel] = useState<string | null>(null)
  const [newOptionText, setNewOptionText] = useState('')

  function persist(next: JournalSettings) {
    settingsStore.saveSettings(next)
    setSettings(next)
  }

  // ── Question list actions ─────────────────────────────────────────────────

  function toggleQuestion(sectionId: string, questionId: string) {
    persist({
      ...settings,
      sections: settings.sections.map(s =>
        s.id !== sectionId ? s : {
          ...s,
          questions: s.questions.map(q =>
            q.id !== questionId ? q : { ...q, enabled: !q.enabled }
          ),
        }
      ),
    })
  }

  function startEdit(sectionId: string, questionId: string) {
    const q = settings.sections
      .find(s => s.id === sectionId)
      ?.questions.find(q => q.id === questionId)
    if (!q) return
    setDraft({ ...q, options: [...(q.options ?? [])] })
    setEditTarget({ sectionId, questionId })
    setNewOptionText('')
  }

  function startAdd(sectionId: string) {
    setDraft(makeNewQuestion(sectionId))
    setEditTarget({ sectionId, questionId: null })
    setNewOptionText('')
  }

  // ── Question edit actions ─────────────────────────────────────────────────

  function commitEdit() {
    if (!editTarget || !draft || !draft.label.trim()) return

    const label = draft.label.trim()
    const cleaned = { ...draft, label }

    persist({
      ...settings,
      sections: settings.sections.map(s => {
        if (s.id !== editTarget.sectionId) return s
        if (editTarget.questionId === null) {
          // Assign a stable, readable ID from the label (used as Supabase column name)
          const base = slugify(label)
          const allIds = new Set(settings.sections.flatMap(sec => sec.questions.map(q => q.id)))
          let id = base
          let n = 2
          while (allIds.has(id)) { id = `${base}_${n++}` }
          return { ...s, questions: [...s.questions, { ...cleaned, id }] }
        }
        return {
          ...s,
          questions: s.questions.map(q =>
            q.id !== editTarget.questionId ? q : cleaned
          ),
        }
      }),
    })

    setEditTarget(null)
    setDraft(null)
  }

  function deleteQuestion() {
    if (!editTarget || draft?.builtIn) return
    persist({
      ...settings,
      sections: settings.sections.map(s =>
        s.id !== editTarget.sectionId ? s : {
          ...s,
          questions: s.questions.filter(q => q.id !== editTarget.questionId),
        }
      ),
    })
    setEditTarget(null)
    setDraft(null)
  }

  function toggleOptionEnabled(opt: string) {
    if (!draft) return
    const disabled = draft.disabledOptions ?? []
    const next = disabled.includes(opt) ? disabled.filter(x => x !== opt) : [...disabled, opt]
    setDraft({ ...draft, disabledOptions: next })
  }

  function deleteOption(opt: string) {
    if (!draft) return
    setDraft({
      ...draft,
      options: (draft.options ?? []).filter(o => o !== opt),
      disabledOptions: (draft.disabledOptions ?? []).filter(o => o !== opt),
    })
  }

  function addOption() {
    const val = newOptionText.trim()
    if (!val || !draft) return
    if ((draft.options ?? []).includes(val)) return // prevent duplicates
    setDraft({ ...draft, options: [...(draft.options ?? []), val] })
    setNewOptionText('')
  }

  // ── Section actions ───────────────────────────────────────────────────────

  function commitAddSection() {
    const label = (addingSectionLabel ?? '').trim()
    if (!label) return
    const newSection: SectionConfig = {
      id: `section_${Date.now()}`,
      label,
      questions: [],
      enabled: true,
      builtIn: false,
    }
    persist({ ...settings, sections: [...settings.sections, newSection] })
    setAddingSectionLabel(null)
  }

  function moveQuestion(sectionId: string, questionIdx: number, direction: 'up' | 'down') {
    const targetIdx = direction === 'up' ? questionIdx - 1 : questionIdx + 1
    persist({
      ...settings,
      sections: settings.sections.map((s): SectionConfig => {
        if (s.id !== sectionId) return s
        const qs = [...s.questions]
        if (targetIdx < 0 || targetIdx >= qs.length) return s
        ;[qs[questionIdx], qs[targetIdx]] = [qs[targetIdx], qs[questionIdx]]
        return { ...s, questions: qs }
      }),
    })
  }

  // ── Edit view ─────────────────────────────────────────────────────────────

  if (editTarget && draft) {
    const isNew = editTarget.questionId === null
    const canSave = draft.label.trim().length > 0

    return (
      <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
        <PageHeader
          title={isNew ? 'New Question' : 'Edit Question'}
          onBack={() => { setEditTarget(null); setDraft(null) }}
          rightAction={
            <span
              onClick={canSave ? commitEdit : undefined}
              style={{
                fontSize: 14,
                color: canSave ? TEAL : DIM,
                cursor: canSave ? "pointer" : "default",
                fontWeight: 500
              }}
            >
              Done
            </span>
          }
        />

        <div style={{ padding: "12px 16px 0" }}>
          {/* Label */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
              Label
            </div>
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 4 }}>
              <input
                className="f-in-bare"
                type="text"
                value={draft.label}
                onChange={e => setDraft({ ...draft, label: e.target.value })}
                placeholder="Question label"
                autoFocus={isNew}
                style={{ width: "100%", padding: "10px 12px" }}
              />
            </div>
          </div>

          {/* Format */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
              Format
            </div>
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 12, display: "flex", gap: 6 }}>
              {(['single-select', 'multi-select', 'text'] as QuestionType[]).map(t => {
                const label = t === 'single-select' ? 'Single select' : t === 'multi-select' ? 'Multi-select' : 'Text box'
                const active = draft.type === t
                return (
                  <div
                    key={t}
                    onClick={() => setDraft({
                      ...draft,
                      type: t,
                      options: t === 'text' ? undefined : (draft.options ?? []),
                    })}
                    style={{
                      flex: 1,
                      textAlign: "center",
                      padding: "8px 0",
                      borderRadius: 10,
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: "pointer",
                      userSelect: "none" as const,
                      background: active ? "rgba(93,202,165,0.15)" : "rgba(255,255,255,0.04)",
                      color: active ? TEAL : DIM,
                      border: active ? "0.5px solid rgba(93,202,165,0.3)" : "0.5px solid rgba(255,255,255,0.08)",
                    }}
                  >
                    {label}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Options (only for Single/Multi) */}
          {draft.type !== 'text' && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
                Options
              </div>
              <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: "hidden" }}>
                {(draft.options ?? []).map((opt, i) => {
                  const off = draft.disabledOptions?.includes(opt)
                  return (
                    <div
                      key={i}
                      onClick={() => toggleOptionEnabled(opt)}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "12px 14px",
                        borderBottom: "0.5px solid rgba(255,255,255,0.06)",
                        cursor: "pointer",
                        userSelect: "none",
                        opacity: off ? 0.4 : 1,
                        transition: "opacity 0.15s",
                      }}
                    >
                      <span style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: off ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.7)",
                        textDecoration: off ? "line-through" : "none",
                      }}>{opt}</span>
                      <span
                        onClick={e => { e.stopPropagation(); deleteOption(opt) }}
                        style={{ fontSize: 14, color: DIM, cursor: "pointer", padding: "0 4px" }}
                      >
                        ×
                      </span>
                    </div>
                  )
                })}

                {/* Add option input */}
                <div style={{ display: "flex", alignItems: "center", padding: "8px 14px", gap: 8 }}>
                  <input
                    type="text"
                    value={newOptionText}
                    placeholder="Option name"
                    onChange={e => setNewOptionText(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && addOption()}
                    style={{
                      flex: 1,
                      background: "transparent",
                      border: "none",
                      outline: "none",
                      color: "#fff",
                      fontSize: 13,
                      fontWeight: 500,
                      padding: "6px 0",
                      fontFamily: "inherit",
                    }}
                  />
                  <span
                    onClick={addOption}
                    style={{
                      fontSize: 13,
                      color: TEAL,
                      cursor: "pointer",
                      fontWeight: 500,
                      flexShrink: 0,
                    }}
                  >
                    Add
                  </span>
                </div>

                <div
                  onClick={addOption}
                  style={{
                    padding: "12px 14px",
                    cursor: "pointer",
                    borderTop: "0.5px solid rgba(255,255,255,0.06)",
                  }}
                >
                  <span style={{ fontSize: 13, color: TEAL }}>+ Add option</span>
                </div>
              </div>
            </div>
          )}

          {/* Text box explanation */}
          {draft.type === 'text' && (
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: DIM }}>
                Text box questions have a free-form text input. No options needed.
              </div>
            </div>
          )}

          {/* Delete — custom questions only */}
          {!isNew && !draft.builtIn && (
            <div style={{ marginTop: 20, marginBottom: 12 }}>
              <div
                onClick={deleteQuestion}
                style={{
                  textAlign: "center",
                  padding: 11,
                  borderRadius: 10,
                  fontSize: 13,
                  fontWeight: 500,
                  color: "#fff",
                  cursor: "pointer",
                  background: "rgba(255,59,48,0.15)",
                  border: "0.5px solid rgba(255,59,48,0.3)",
                }}
              >
                Delete Question
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── List view ─────────────────────────────────────────────────────────────

  return (
    <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
      <PageHeader title="Journal Setup" onBack={onBack} />

      <div style={{ padding: "4px 16px 0" }}>
        {settings.sections.map((section, si) => (
          <div key={section.id}>
            <div style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: si === 0 ? 12 : 20,
              marginBottom: 8,
              padding: "0 4px"
            }}>
              <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase" }}>
                {section.label}
              </div>
              <div
                onClick={() => startAdd(section.id)}
                style={{ fontSize: 12, color: TEAL, cursor: "pointer" }}
              >
                + Question
              </div>
            </div>

            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: "hidden" }}>
              {section.questions.length === 0 && (
                <div style={{
                  padding: "16px 14px",
                  color: DIM,
                  fontSize: 12,
                  textAlign: "center"
                }}>
                  No questions — tap + Question to add one
                </div>
              )}
              {section.questions.map((q, qi) => (
                <div
                  key={q.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "10px 14px",
                    borderBottom: qi < section.questions.length - 1 ? "0.5px solid rgba(255,255,255,0.06)" : "none",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 0, flexShrink: 0 }}>
                    <ArrowButton
                      direction="up"
                      disabled={qi === 0}
                      onClick={() => moveQuestion(section.id, qi, 'up')}
                    />
                    <ArrowButton
                      direction="down"
                      disabled={qi === section.questions.length - 1}
                      onClick={() => moveQuestion(section.id, qi, 'down')}
                    />
                  </div>
                  <Toggle
                    enabled={q.enabled}
                    onToggle={() => toggleQuestion(section.id, q.id)}
                  />
                  <div
                    style={{ flex: 1, minWidth: 0, cursor: "pointer" }}
                    onClick={() => startEdit(section.id, q.id)}
                  >
                    <div style={{
                      fontSize: 14,
                      color: q.enabled ? "#fff" : DIM,
                      fontWeight: q.enabled ? 500 : 400
                    }}>
                      {q.label}
                    </div>
                    <div style={{ fontSize: 12, color: DIM, marginTop: 2 }}>
                      {typeLabel(q)}
                    </div>
                  </div>
                  <span style={{ fontSize: 13, color: "rgba(255,255,255,0.2)", flexShrink: 0 }}>›</span>
                </div>
              ))}
            </div>
          </div>
        ))}

        <div style={{ padding: "20px 4px 12px" }}>
          {addingSectionLabel !== null ? (
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: "10px 14px" }}>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <input
                  type="text"
                  value={addingSectionLabel}
                  onChange={e => setAddingSectionLabel(e.target.value)}
                  placeholder="Section name"
                  autoFocus
                  onKeyDown={e => { if (e.key === 'Enter') commitAddSection() }}
                  style={{
                    flex: 1,
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 500,
                    padding: "6px 0",
                    fontFamily: "inherit",
                  }}
                />
                <span
                  onClick={commitAddSection}
                  style={{
                    fontSize: 14,
                    fontWeight: 600,
                    cursor: addingSectionLabel.trim() ? "pointer" : "default",
                    color: addingSectionLabel.trim() ? TEAL : DIM,
                    whiteSpace: "nowrap",
                  }}
                >
                  Add
                </span>
                <span
                  onClick={() => setAddingSectionLabel(null)}
                  style={{ fontSize: 14, color: DIM, cursor: "pointer" }}
                >
                  Cancel
                </span>
              </div>
            </div>
          ) : (
            <span
              onClick={() => setAddingSectionLabel('')}
              style={{ fontSize: 13, color: TEAL, cursor: "pointer" }}
            >
              + Add section
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
