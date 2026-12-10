// Supabase Edge Function (Deno). Logic lives in ../_shared/handlers/push.ts (unit-tested in Node).
import { handlePushSend } from '../_shared/handlers/push.ts'

Deno.serve(req => handlePushSend(req, { env: Deno.env.toObject(), fetch }))
