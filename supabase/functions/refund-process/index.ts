// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handleRefundProcess } from '../_shared/handlers/refunds.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('refund-process', deps, () => handleRefundProcess(req, deps))
})
