import { APP_ORIGIN, EXTRA_APP_ORIGINS } from './site.ts'

const ALLOWED_ORIGINS = [
  APP_ORIGIN,
  ...EXTRA_APP_ORIGINS,
  'http://localhost:5173',
  'http://localhost:5174',
]

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin') ?? ''
  // Only echo the origin if it's allowlisted; otherwise return just Vary so
  // the browser blocks the response without us inadvertently authorizing a
  // different deployment URL.
  if (ALLOWED_ORIGINS.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Vary': 'Origin',
    }
  }
  return { 'Vary': 'Origin' }
}
