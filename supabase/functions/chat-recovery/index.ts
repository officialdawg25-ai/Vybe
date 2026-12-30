// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleChatRecovery } from '../_shared/handlers/recovery.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('chat-recovery', deps, () => handleChatRecovery(req, deps))
})
