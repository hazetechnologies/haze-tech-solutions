import { supabase } from './supabase'

// The ONE browser-side admin check. It asks the database's public.is_admin(),
// which is true only for accounts on the public.app_admins allowlist (F-0219).
// Never infer "admin" from the absence of a clients/affiliates row: public
// sign-up is open, so that rule made every new account an admin.
// Fails closed: any error means "not an admin".
export async function isAdminUser() {
  try {
    const { data, error } = await supabase.rpc('is_admin')
    return !error && data === true
  } catch {
    return false
  }
}
