import { useState } from 'react'
import { Toast } from '../components/Toast'
import { PageHeader } from '../components/PageHeader'
import {
  type MacroTargets,
  loadMacroTargets, saveMacroTargets, persistUserSettings,
  calculateFormulaMacros, type FormulaMacros, type FormulaResult,
} from '../store/macroStore'
import { TEAL, BLUE, GREEN, AMBER, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../theme'

interface Props {
  onBack: () => void
}

// ── Helpers ────────────────────────────────────────────────────────────────

function fmtN(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—'
  return Math.round(n).toLocaleString()
}

// Resolve effective numeric value
function effectiveValue(override: string, formulaVal: number | null): number | null {
  const n = parseFloat(override)
  if (!isNaN(n) && n > 0) return Math.round(n)
  return formulaVal
}

// Is the current draft value different from the formula?
function isDirty(draftVal: string, formulaVal: number | null): boolean {
  if (formulaVal === null) return false
  const n = parseFloat(draftVal)
  if (isNaN(n)) return false
  return Math.round(n) !== formulaVal
}

// Editable macro row — defined at module scope so the input keeps focus
// across re-renders of the parent screen (a component declared inside render
// gets a new identity each time, causing React to unmount and remount the
// <input> on every keystroke).
function EditMacroRow({
  dotColor, name, formulaHint, unit, value, onValue, formulaVal,
}: {
  dotColor: string; name: string; formulaHint: string; unit: string;
  value: string; onValue: (v: string) => void; formulaVal: number | null;
}) {
  const dirty = isDirty(value, formulaVal)

  return (
    <div style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
        <div style={{ width: 8, height: 8, borderRadius: "50%", background: dotColor, flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 500, color: "#fff" }}>{name}</div>
          <div style={{ fontSize: 11, color: DIM, marginTop: 1 }}>{formulaHint}</div>
        </div>
        {dirty && (
          <span style={{
            fontSize: 9, fontWeight: 600, color: AMBER,
            background: "rgba(239,159,39,0.1)", borderRadius: 4, padding: "1px 5px",
          }}>
            custom
          </span>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{
          flex: 1,
          background: "rgba(255,255,255,0.04)",
          border: dirty ? `0.5px solid rgba(239,159,39,0.3)` : "0.5px solid rgba(255,255,255,0.12)",
          borderRadius: 8,
          padding: "6px 10px",
          transition: "border-color 0.15s",
        }}>
          <input
            type="number"
            inputMode="numeric"
            value={value}
            onChange={e => onValue(e.target.value)}
            style={{
              background: "transparent",
              border: "none",
              outline: "none",
              color: "#fff",
              fontSize: 13,
              fontWeight: 500,
              width: "100%",
              textAlign: "center",
              fontFamily: "inherit",
            }}
          />
        </div>
        <span style={{ fontSize: 12, color: DIM, width: 28, flexShrink: 0 }}>{unit}</span>
        {formulaVal !== null && (
          <div
            onClick={() => onValue(String(formulaVal))}
            style={{
              height: 36, padding: "0 12px", background: CARD_BG,
              border: dirty ? "0.5px solid rgba(239,159,39,0.3)" : CARD_BORDER,
              borderRadius: 10, display: "flex", alignItems: "center",
              color: dirty ? AMBER : MUTED,
              fontSize: 11, fontWeight: 500, cursor: "pointer",
              whiteSpace: "nowrap", fontFamily: "inherit",
              transition: "color 0.15s, border-color 0.15s",
            }}
          >
            Reset
          </div>
        )}
      </div>
    </div>
  )
}

// ── Main screen ────────────────────────────────────────────────────────────

export function MacroTargetsScreen({ onBack }: Props) {
  const [targets, setTargets] = useState<MacroTargets>(loadMacroTargets)
  const [toastTick, setToastTick] = useState(0)
  const [formulaResult] = useState<FormulaResult>(calculateFormulaMacros)
  const formula: FormulaMacros | null = formulaResult.ok ? formulaResult : null
  const formulaError: string | null = formulaResult.ok ? null : formulaResult.reason
  const [page, setPage] = useState<'overview' | 'edit'>('overview')

  // Edit page draft state — direct gram values per macro
  const [draft, setDraft] = useState<MacroTargets>({ calories: '', protein: '', fat: '', carbs: '', fiber: '' })

  function setDraftKey(key: keyof MacroTargets, value: string) {
    setDraft(prev => ({ ...prev, [key]: value }))
  }

  function openEdit() {
    // Populate draft: use stored override if present, else formula value
    setDraft({
      calories: targets.calories !== '' ? targets.calories : (formula ? String(formula.calories) : ''),
      protein:  targets.protein  !== '' ? targets.protein  : (formula ? String(formula.protein_g) : ''),
      fat:      targets.fat      !== '' ? targets.fat      : (formula ? String(formula.fat_g) : ''),
      carbs:    targets.carbs    !== '' ? targets.carbs    : (formula ? String(formula.carbs_g) : ''),
      fiber:    targets.fiber,
    })
    setPage('edit')
  }

  function saveTargets() {
    if (!formula) return

    // Store override only when it differs from the formula; otherwise clear (use formula)
    const saved: MacroTargets = {
      calories: (formula && Math.round(parseFloat(draft.calories)) === formula.calories) ? '' : draft.calories,
      protein:  (formula && Math.round(parseFloat(draft.protein))  === formula.protein_g) ? '' : draft.protein,
      fat:      (formula && Math.round(parseFloat(draft.fat))      === formula.fat_g) ? '' : draft.fat,
      carbs:    (formula && Math.round(parseFloat(draft.carbs))    === formula.carbs_g) ? '' : draft.carbs,
      fiber:    draft.fiber,
    }

    setTargets(saved)
    saveMacroTargets(saved)
    persistUserSettings('macro_targets').catch(console.error)
    setToastTick(t => t + 1)
    setPage('overview')
  }

  if (!formula) {
    return (
      <div className="screen active" id="screen-macro-targets">
        <PageHeader title="Macro & Calorie Targets" onBack={onBack} />
        <div style={{ padding: '60px 20px', textAlign: 'center', color: MUTED, fontSize: 13, lineHeight: 1.5 }}>
          {formulaError ?? 'Complete Personal Information to see formula-calculated targets.'}
        </div>
      </div>
    )
  }

  // Resolved display values
  const calories = effectiveValue(targets.calories, formula.calories) ?? formula.calories
  const proteinG = effectiveValue(targets.protein, formula.protein_g) ?? formula.protein_g
  const fatG = effectiveValue(targets.fat, formula.fat_g) ?? formula.fat_g
  const carbsG = effectiveValue(targets.carbs, formula.carbs_g) ?? formula.carbs_g
  const fiberG = targets.fiber !== '' ? parseInt(targets.fiber) : null
  const totalG = proteinG + fatG + carbsG

  const surplus = calories - formula.tdee
  const tdeeLabel = `${formula.formulaName} × activity level`

  const macros = [
    { name: "Protein", value: proteinG, unit: "g", formula: `${formula.proteinPerLb} g/lb`, color: BLUE },
    { name: "Carbs", value: carbsG, unit: "g", formula: "remainder", color: GREEN },
    { name: "Fat", value: fatG, unit: "g", formula: "25% of target", color: AMBER },
    { name: "Fiber", value: fiberG, unit: "g", formula: "no formula", color: MUTED },
  ]

  // ============ OVERVIEW PAGE ============
  if (page === 'overview') {
    return (
      <div className="screen active" id="screen-macro-targets">
        {toastTick > 0 && <Toast key={toastTick} />}
        <PageHeader title="Macro & Calorie Targets" onBack={onBack} />
        <div style={{ padding: "12px 16px 0" }}>

          {/* Hero */}
          <div style={{ marginBottom: 4 }}>
            <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>Daily calorie target</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
              <span style={{ fontSize: 28, fontWeight: 500, color: "#fff" }}>{calories.toLocaleString()}</span>
              <span style={{ fontSize: 14, color: DIM }}>kcal / day</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6 }}>
              <div style={{
                display: "inline-block", fontSize: 11,
                color: surplus >= 0 ? TEAL : AMBER,
                background: surplus >= 0 ? "rgba(93,202,165,0.12)" : "rgba(239,159,39,0.12)",
                padding: "3px 10px", borderRadius: 20
              }}>
                {surplus >= 0 ? "+" : ""}{surplus} kcal vs. maintenance
              </div>
            </div>
            <div style={{ fontSize: 12, color: DIM, marginTop: 6 }}>
              TDEE: {formula.tdee.toLocaleString()} kcal · {tdeeLabel}
            </div>
          </div>

          {/* Macro breakdown */}
          <div style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 8, marginTop: 12 }}>
            <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 14 }}>
              Macro breakdown
            </div>
            {macros.map((m, i) => (
              <div key={i} style={{ marginBottom: i < macros.length - 1 ? 12 : 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 5 }}>
                  <span style={{ color: MUTED }}>{m.name}</span>
                  <span style={{ color: "rgba(255,255,255,0.6)" }}>
                    {m.value !== null ? m.value : "—"}{" "}
                    <span style={{ color: "rgba(255,255,255,0.3)" }}>{m.unit} · {m.formula}</span>
                  </span>
                </div>
                <div style={{ height: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3 }}>
                  {m.value !== null && (
                    <div style={{
                      width: `${(m.value / totalG) * 100}%`,
                      height: "100%",
                      background: m.color,
                      borderRadius: 3
                    }} />
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Edit targets */}
          <div
            onClick={openEdit}
            style={{
              textAlign: "center", padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
              color: MUTED, background: "rgba(255,255,255,0.06)", border: CARD_BORDER,
              cursor: "pointer", marginBottom: 8,
            }}
          >
            Edit targets
          </div>

          {/* Guidance */}
          <div style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 8 }}>
            <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
              Guidance
            </div>
            <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
              {formula.insightText}
            </div>
            <div style={{ borderTop: "0.5px solid rgba(255,255,255,0.06)", marginTop: 12, paddingTop: 12 }}>
              <div style={{ fontSize: 12, color: DIM, lineHeight: 1.6 }}>
                Formula error ±300–350 kcal/day. Track weight for 2 weeks — if trend diverges, adjust by ±100–200 kcal via carbs. Recalculate every 4–6 weeks or after a 10–15 lb weight change.
              </div>
            </div>
          </div>

          <div style={{ height: 100 }} />
        </div>
      </div>
    )
  }

  // ============ EDIT PAGE ============

  return (
    <div className="screen active" id="screen-macro-targets">
      <PageHeader title="Edit Targets" onBack={() => setPage('overview')} />
      <div style={{ padding: "12px 16px 0" }}>

        <EditMacroRow
          dotColor={AMBER} name="Calories"
          formulaHint={`Formula: ${fmtN(formula.calories)} kcal`}
          unit="kcal" value={draft.calories}
          onValue={v => setDraftKey('calories', v)}
          formulaVal={formula.calories}
        />
        <EditMacroRow
          dotColor={BLUE} name="Protein"
          formulaHint={`Formula: ${fmtN(formula.protein_g)}g · ${formula.proteinPerLb} g/lb`}
          unit="g" value={draft.protein}
          onValue={v => setDraftKey('protein', v)}
          formulaVal={formula.protein_g}
        />
        <EditMacroRow
          dotColor={AMBER} name="Fat"
          formulaHint={`Formula: ${fmtN(formula.fat_g)}g · 25% of target`}
          unit="g" value={draft.fat}
          onValue={v => setDraftKey('fat', v)}
          formulaVal={formula.fat_g}
        />
        <EditMacroRow
          dotColor={GREEN} name="Carbs"
          formulaHint={`Formula: ${fmtN(formula.carbs_g)}g · remainder`}
          unit="g" value={draft.carbs}
          onValue={v => setDraftKey('carbs', v)}
          formulaVal={formula.carbs_g}
        />
        <EditMacroRow
          dotColor={MUTED} name="Fiber"
          formulaHint="No formula — set manually"
          unit="g" value={draft.fiber}
          onValue={v => setDraftKey('fiber', v)}
          formulaVal={null}
        />

        {/* Save */}
        <div
          onClick={saveTargets}
          style={{
            textAlign: "center",
            padding: 13,
            borderRadius: 12,
            fontSize: 14,
            fontWeight: 500,
            color: "#04342C",
            cursor: "pointer",
            marginBottom: 8,
            background: TEAL,
          }}
        >
          Save targets
        </div>

        <div style={{ height: 100 }} />
      </div>
    </div>
  )
}
