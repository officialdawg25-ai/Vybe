// Supabase Edge Function (Deno). Automatic copying to Cloudflare (migration 53): called by the database every 5 minutes
// while an admin has it on, with a worker key only the database holds. All logic lives in ../_shared.
import { handleMediaMove } from '../_shared/handlers/mediaurl.ts'

Deno.serve(req => handleMediaMove(req, { env: Deno.env.toObject(), fetch }))
