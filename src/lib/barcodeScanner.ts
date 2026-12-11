// Reads retail barcodes (EAN-13, UPC-A, EAN-8, UPC-E) from the live camera
// or a photo.
//
// The browser's own BarcodeDetector is used where it exists (Chrome, Android);
// iPhone Safari has none, so there the pure-JavaScript ZXing reader decodes
// video frames drawn to a canvas. ZXing is loaded only when this runs, and is
// plain JavaScript, so the site's Content-Security-Policy (script-src 'self',
// no WebAssembly) needs no change. A code is accepted once it has a valid
// check digit and was read twice in a row, which filters ZXing's rare
// misreads of a blurry frame.

import { normalizeBarcode } from '../../supabase/functions/_shared/food.ts'

export interface BarcodeHit {
  /** Digits as printed on the package. */
  text: string
  /** 'ean_13' | 'ean_8' | 'upc_a' | 'upc_e' */
  format: string
  /** GTIN-13, the key food-lookup uses. */
  gtin13: string
}

type Decode = (source: HTMLVideoElement | ImageBitmap | HTMLCanvasElement) => Promise<{ text: string; format: string } | null>

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e']

interface NativeDetector { detect(src: unknown): Promise<{ rawValue: string; format: string }[]> }
interface NativeDetectorCtor {
  new (opts: { formats: string[] }): NativeDetector
  getSupportedFormats?: () => Promise<string[]>
}

async function nativeDecoder(): Promise<Decode | null> {
  const Ctor = (globalThis as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector
  if (!Ctor) return null
  try {
    const supported = (await Ctor.getSupportedFormats?.()) ?? FORMATS
    const formats = FORMATS.filter(f => supported.includes(f))
    if (!formats.length) return null
    const detector = new Ctor({ formats })
    return async src => {
      const hits = await detector.detect(src)
      const hit = hits.find(h => FORMATS.includes(h.format))
      return hit ? { text: hit.rawValue, format: hit.format } : null
    }
  } catch {
    return null
  }
}

async function zxingDecoder(): Promise<Decode> {
  const z = await import('@zxing/library')
  const hints = new Map<unknown, unknown>()
  hints.set(z.DecodeHintType.POSSIBLE_FORMATS, [z.BarcodeFormat.EAN_13, z.BarcodeFormat.EAN_8, z.BarcodeFormat.UPC_A, z.BarcodeFormat.UPC_E])
  hints.set(z.DecodeHintType.TRY_HARDER, true)
  const reader = new z.MultiFormatOneDReader(hints as Map<never, never>)
  const formatName = (f: number) =>
    f === z.BarcodeFormat.EAN_13 ? 'ean_13' : f === z.BarcodeFormat.EAN_8 ? 'ean_8'
      : f === z.BarcodeFormat.UPC_A ? 'upc_a' : f === z.BarcodeFormat.UPC_E ? 'upc_e' : 'unknown'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!

  return async src => {
    const w = src instanceof HTMLVideoElement ? src.videoWidth : src.width
    const h = src instanceof HTMLVideoElement ? src.videoHeight : src.height
    if (!w || !h) return null
    // Live video: decode the middle band (where the on-screen frame is) at up
    // to 1000 px across. A still photo: the whole picture.
    const scale = Math.min(1, 1000 / w)
    const bandH = Math.round(h * (src instanceof HTMLVideoElement ? 0.6 : 1))
    canvas.width = Math.round(w * scale)
    canvas.height = Math.round(bandH * scale)
    ctx.drawImage(src, 0, Math.round((h - bandH) / 2), w, bandH, 0, 0, canvas.width, canvas.height)
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const lum = new Uint8ClampedArray(width * height)
    for (let i = 0, j = 0; j < lum.length; i += 4, j++) {
      lum[j] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000
    }
    const bitmap = new z.BinaryBitmap(new z.HybridBinarizer(new z.RGBLuminanceSource(lum, width, height)))
    try {
      const r = reader.decode(bitmap, hints as Map<never, never>)
      return { text: r.getText(), format: formatName(r.getBarcodeFormat()) }
    } catch {
      return null // NotFound / checksum / format errors: no barcode in this frame
    } finally {
      reader.reset()
    }
  }
}

async function getDecoder(): Promise<Decode> {
  return (await nativeDecoder()) ?? zxingDecoder()
}

const toHit = (r: { text: string; format: string } | null): BarcodeHit | null => {
  if (!r) return null
  const gtin13 = normalizeBarcode(r.text, r.format)
  return gtin13 ? { ...r, gtin13 } : null
}

export class CameraUnavailableError extends Error {}

/** Starts the rear camera in `video` and calls onHit once with the first
 *  barcode read twice in a row. Returns stop(). */
export async function startScanner(video: HTMLVideoElement, onHit: (hit: BarcodeHit) => void): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraUnavailableError('This browser can’t use the camera.')
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    })
  } catch (e) {
    const name = e instanceof Error ? e.name : ''
    throw new CameraUnavailableError(name === 'NotAllowedError'
      ? 'Camera access is off for HealthTRON. Allow it in Settings, or type the barcode.'
      : 'Couldn’t start the camera. Type the barcode instead.')
  }
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    stream.getTracks().forEach(t => t.stop())
    video.srcObject = null
  }
  video.srcObject = stream
  video.muted = true
  video.setAttribute('playsinline', '')
  await video.play().catch(() => { /* autoplay can reject; frames still arrive */ })

  const decode = await getDecoder()
  let last: string | null = null
  const tick = async () => {
    if (stopped) return
    let hit: BarcodeHit | null = null
    try { hit = toHit(await decode(video)) } catch { hit = null }
    if (stopped) return
    if (hit && hit.gtin13 === last) {
      stop()
      navigator.vibrate?.(40)
      onHit(hit)
      return
    }
    last = hit?.gtin13 ?? null
    timer = setTimeout(tick, hit ? 30 : 140)
  }
  timer = setTimeout(tick, 300)
  return stop
}

/** A barcode from a still photo (the fallback when the live camera won't
 *  start), trying the photo upright and turned a quarter. */
export async function decodeImageFile(file: File): Promise<BarcodeHit | null> {
  const decode = await getDecoder()
  const bitmap = await createImageBitmap(file)
  try {
    const upright = toHit(await decode(bitmap))
    if (upright) return upright
    const c = document.createElement('canvas')
    c.width = bitmap.height
    c.height = bitmap.width
    const ctx = c.getContext('2d')!
    ctx.translate(c.width / 2, c.height / 2)
    ctx.rotate(Math.PI / 2)
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2)
    return toHit(await decode(c))
  } finally {
    bitmap.close()
  }
}
