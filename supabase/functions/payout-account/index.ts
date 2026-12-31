// Supabase Edge Function (Deno). All logic lives in ../_shared so it can be unit-tested in Node.
import { guard } from '../_shared/http.ts'
import { handlePayoutAccount } from '../_shared/handlers/payouts.ts'

Deno.serve(req => {
  const deps = { env: Deno.env.toObject(), fetch }
  return guard('payout-account', deps, () => handlePayoutAccount(req, deps))
})
