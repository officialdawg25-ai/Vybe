// Supabase Edge Function (Deno): short-lived media URLs for the safety scanner. Logic in ../_shared/handlers/mediaurl.ts.
import { handleMediaScan } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => handleMediaScan(req, { env: Deno.env.toObject(), fetch }))
