import { useEffect, useState } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from './AuthContext'
import { isAdminUser } from './isAdmin'

// Guards the /admin area. Being signed in is not enough: the account must be on
// the admin allowlist (public.app_admins, read through public.is_admin()), the
// same rule the database policies use. Anyone else is sent to the admin login.
export default function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  // { userId, admin } for the user that was last checked
  const [check, setCheck] = useState(null)

  useEffect(() => {
    if (loading || !user) return
    let cancelled = false
    isAdminUser().then(admin => { if (!cancelled) setCheck({ userId: user.id, admin }) })
    return () => { cancelled = true }
  }, [user, loading])

  const checking = loading || (user && check?.userId !== user.id)
  if (checking) return (
    <div style={{ minHeight: '100vh', background: '#020817', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ width: 40, height: 40, borderRadius: '50%', border: '3px solid rgba(0,212,255,0.2)', borderTopColor: '#00D4FF', animation: 'spin 1s linear infinite' }} />
    </div>
  )
  return user && check.admin ? children : <Navigate to="/admin/login" replace />
}
