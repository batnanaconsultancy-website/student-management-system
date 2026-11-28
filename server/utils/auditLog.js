import { getRequestHeader } from 'h3'

// server/utils/auditLog.js
// Existing callers remain compatible; idempotencyKey is optional.

export async function writeAuditLog(
  supabase,
  adminEmail,
  action,
  entityType = null,
  entityId = null,
  details = {},
  event = null,
  idempotencyKey = null,
) {
  try {
    const ip = event
      ? (getRequestHeader(event, 'x-forwarded-for') || getRequestHeader(event, 'x-real-ip') || 'unknown')
      : 'unknown'

    const entry = {
      admin_email: adminEmail,
      action,
      entity_type: entityType,
      entity_id: entityId ? String(entityId) : null,
      details,
      ip_address: ip.split(',')[0].trim(),
    }

    const query = idempotencyKey
      ? supabase.from('audit_log').upsert(
          { ...entry, idempotency_key: idempotencyKey },
          { onConflict: 'idempotency_key', ignoreDuplicates: true },
        )
      : supabase.from('audit_log').insert(entry)

    const { error } = await query

    if (error) {
      console.error('[audit_log] Failed to write audit entry:', error)
      return { success: false, error: error.message || 'Audit insert failed.' }
    }

    return { success: true }
  } catch (err) {
    console.error('[audit_log] Failed to write audit entry:', err)
    return { success: false, error: err?.message || 'Audit insert failed.' }
  }
}
