import { supabase } from './supabase'

/** Whether to show the way into the administration (any administrator role; before update 131, staff only). */
export async function adminAccess(): Promise<boolean> {
  const { data } = await supabase.rpc('has_admin_access')
  if (typeof data === 'boolean') return data
  return Boolean((await supabase.rpc('is_staff')).data)
}
