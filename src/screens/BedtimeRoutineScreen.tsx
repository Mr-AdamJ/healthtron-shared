import { useState } from 'react'
import { bedtimeStore, MAX_BEDTIME_ITEMS, type BedtimeItem } from '../store/bedtimeStore'
import { PageHeader } from '../components/PageHeader'
import { TEAL, CARD_BG, CARD_BORDER, DIM } from '../theme'

interface Props {
  onBack: () => void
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
  <div onClick={disabled ? undefined : onClick} style={{
    width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center",
    cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.15 : 0.4, transition: "opacity 0.15s",
  }}>
    <svg width="12" height="12" viewBox="0 0 12 12">
      {direction === "up"
        ? <path d="M2 8L6 3L10 8" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        : <path d="M2 4L6 9L10 4" fill="none" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  </div>
)

const EditIcon = ({ onClick }: { onClick: () => void }) => (
  <div onClick={onClick} style={{
    width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center",
    cursor: "pointer", flexShrink: 0, borderRadius: 6, background: "rgba(255,255,255,0.04)"
  }}>
    <svg width="13" height="13" viewBox="0 0 16 16">
      <path d="M11.5 1.5L14.5 4.5L5 14H2V11L11.5 1.5Z" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.5 3.5L12.5 6.5" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  </div>
)

export function BedtimeRoutineScreen({ onBack }: Props) {
  const [items, setItems] = useState<BedtimeItem[]>(() => bedtimeStore.getItems())
  const [editing, setEditing] = useState<string | null>(null) // item id being edited inline
  const [editValue, setEditValue] = useState('')
  const [adding, setAdding] = useState(false)
  const [newLabel, setNewLabel] = useState('')

  function persist(next: BedtimeItem[]) {
    bedtimeStore.saveItems(next)
    setItems(next)
  }

  function toggleEnabled(id: string) {
    persist(items.map(item => item.id === id ? { ...item, enabled: !item.enabled } : item))
  }

  function moveItem(id: string, direction: 'up' | 'down') {
    const idx = items.findIndex(item => item.id === id)
    if (idx === -1) return
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1
    if (targetIdx < 0 || targetIdx >= items.length) return

    const next = [...items]
    ;[next[idx], next[targetIdx]] = [next[targetIdx], next[idx]]
    persist(next)
  }

  function startEdit(id: string) {
    const item = items.find(i => i.id === id)
    if (!item) return
    setEditing(id)
    setEditValue(item.label)
  }

  function saveEdit() {
    if (!editing || !editValue.trim()) return
    persist(items.map(item => item.id === editing ? { ...item, label: editValue.trim() } : item))
    setEditing(null)
    setEditValue('')
  }

  function cancelEdit() {
    setEditing(null)
    setEditValue('')
  }

  function commitAdd() {
    if (!newLabel.trim()) return
    persist([...items, { id: bedtimeStore.makeId(), label: newLabel.trim(), enabled: true }])
    setNewLabel('')
    setAdding(false)
  }

  return (
    <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
      <PageHeader title="Bedtime Routine" onBack={onBack} />

      <div style={{ padding: "12px 16px 0" }}>
        <div style={{ fontSize: 12, color: DIM, marginBottom: 16 }}>
          Shows on Home from 8 PM to 2 AM
        </div>

        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: "hidden", marginBottom: 12 }}>
          {items.length === 0 && (
            <div style={{
              padding: "16px 14px",
              color: DIM,
              fontSize: 12,
              textAlign: "center"
            }}>
              No items — tap + Item to add one
            </div>
          )}
          {items.map((item, i) => (
            <div
              key={item.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 14px",
                borderBottom: i < items.length - 1 ? "0.5px solid rgba(255,255,255,0.06)" : "none",
              }}
            >
              {/* Arrows */}
              <div style={{ display: "flex", flexDirection: "column", gap: 0, flexShrink: 0 }}>
                <ArrowButton
                  direction="up"
                  disabled={i === 0}
                  onClick={() => moveItem(item.id, 'up')}
                />
                <ArrowButton
                  direction="down"
                  disabled={i === items.length - 1}
                  onClick={() => moveItem(item.id, 'down')}
                />
              </div>

              {/* Toggle */}
              <Toggle enabled={item.enabled} onToggle={() => toggleEnabled(item.id)} />

              {/* Name or edit input */}
              {editing === item.id ? (
                <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{
                    flex: 1,
                    background: "rgba(255,255,255,0.04)",
                    border: "0.5px solid rgba(93,202,165,0.3)",
                    borderRadius: 8,
                    padding: "6px 10px"
                  }}>
                    <input
                      className="f-in-bare"
                      type="text"
                      value={editValue}
                      autoFocus
                      onChange={(e) => setEditValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveEdit()
                        if (e.key === "Escape") cancelEdit()
                      }}
                      style={{ width: "100%" }}
                    />
                  </div>
                  <span
                    onClick={saveEdit}
                    style={{
                      fontSize: 12,
                      color: TEAL,
                      cursor: "pointer",
                      fontWeight: 500,
                      flexShrink: 0
                    }}
                  >
                    Save
                  </span>
                </div>
              ) : (
                <>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      fontSize: 14,
                      color: item.enabled ? "#fff" : DIM,
                      fontWeight: item.enabled ? 500 : 400
                    }}>
                      {item.label}
                    </div>
                  </div>
                  <EditIcon onClick={() => startEdit(item.id)} />
                </>
              )}
            </div>
          ))}

          {/* Add new item */}
          {adding ? (
            <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "10px 14px", borderTop: items.length > 0 ? "0.5px solid rgba(255,255,255,0.06)" : "none" }}>
              <input
                type="text"
                value={newLabel}
                onChange={e => setNewLabel(e.target.value)}
                placeholder="Activity name"
                autoFocus
                onKeyDown={e => { if (e.key === 'Enter') commitAdd() }}
                style={{
                  flex: 1,
                  background: "rgba(255,255,255,0.04)",
                  border: "0.5px solid rgba(93,202,165,0.3)",
                  borderRadius: 8,
                  padding: "6px 10px",
                  outline: "none",
                  color: "#fff",
                  fontSize: 14,
                  fontFamily: "inherit"
                }}
              />
              <span
                onClick={commitAdd}
                style={{
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: newLabel.trim() ? "pointer" : "default",
                  color: newLabel.trim() ? TEAL : DIM,
                  whiteSpace: "nowrap",
                  flexShrink: 0
                }}
              >
                Add
              </span>
              <span
                onClick={() => { setAdding(false); setNewLabel('') }}
                style={{ fontSize: 12, color: DIM, cursor: "pointer", flexShrink: 0 }}
              >
                Cancel
              </span>
            </div>
          ) : items.length < MAX_BEDTIME_ITEMS ? (
            <div
              onClick={() => { setAdding(true); setNewLabel('') }}
              style={{
                padding: "10px 14px",
                color: TEAL,
                fontSize: 13,
                fontWeight: 500,
                cursor: "pointer",
                borderTop: items.length > 0 ? "0.5px solid rgba(255,255,255,0.06)" : "none"
              }}
            >
              + Item
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
