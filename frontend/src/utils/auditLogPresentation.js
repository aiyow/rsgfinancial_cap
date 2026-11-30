export const entityLabels = { USER_ACCOUNT: 'User account', RESIDENT_REGISTRATION: 'Resident registration', UNIT: 'Unit', UNIT_ASSIGNMENT: 'Unit assignment', BILLING_PERIOD: 'Billing batch', UNIT_BILL: 'SOA', PAYMENT_SUBMISSION: 'Payment', BILLING_ERROR_REPORT: 'Billing error report', SOA_TEMPLATE: 'SOA template', SOA_EMAIL_DELIVERY: 'SOA email', ANALYTICS_IMPORT: 'Analytics import', ANALYTICS: 'Water analytics', PRESCRIPTIVE_RECOMMENDATION: 'Recommendation', METER_READING: 'Meter reading' }
export const actionLabels = { CREATE: 'Created', REGISTER: 'Registered', REAPPLY: 'Reapplied for', CREATE_MANUAL: 'Recorded', UPDATE: 'Updated', DELETE: 'Deleted', DELETED: 'Deleted', END: 'Ended', SUBMIT: 'Submitted', APPROVE: 'Approved', REJECT: 'Rejected', GENERATED: 'Generated', REOPENED: 'Reopened', FORWARDED: 'Forwarded', PUBLISHED: 'Published', UNPUBLISHED: 'Unpublished', SOA_EDITED: 'Corrected', SOA_EDITED_FROM_BILLING_ERROR: 'Corrected from a resident report', IMPORT_READINGS: 'Imported readings for', CORRECT_READINGS: 'Corrected readings for', IMPORT: 'Imported', REPLACE_IMPORT: 'Replaced', CLEAR_IMPORTS: 'Cleared', REFRESH_FORECASTS: 'Refreshed', EDIT_INVOICES: 'Updated invoices for', PAYMENT_REFERENCES_UPDATED: 'Updated payment references for', UPDATE_PROFILE: 'Updated profile for', CHANGE_EMAIL: 'Changed email for', PASSWORD_CHANGE: 'Changed password for', PASSWORD_RESET: 'Reset password for', VERIFY_EMAIL: 'Verified email for', UPLOAD_ASSET: 'Replaced asset for', VIEWED: 'Marked viewed', RESOLVE: 'Resolved', RETRIED: 'Queued email retry for', RESENT: 'Queued email resend for', DELIVERY_COMPLETED: 'Completed email delivery for', REMINDER_DELIVERY: 'Processed reminder for', ASSOCIATION_PENALTY_RECALCULATED: 'Recalculated late penalty for' }
entityLabels.RESIDENT_INVITATION = 'Registration link'
actionLabels.CLAIM = 'Claimed'
actionLabels.REVOKE = 'Revoked'
actionLabels.VIEW_PROOF = 'Viewed proof for'
actionLabels.VIEW_PROOF_OCR = 'Viewed extracted proof text for'
export const roleLabels = { SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', COLLECTOR: 'Billing Associate', RESIDENT: 'Resident', SYSTEM: 'System', UNKNOWN: 'Unknown actor', DELETED: 'Unknown actor' }
const fields = { soaResidentName: 'SOA resident name', id: 'Record ID', entityId: 'Record ID', unitId: 'Unit ID', unitNumber: 'Unit', fullName: 'Name', email: 'Email', isActive: 'Account active', approvalStatus: 'Account approval', emailVerified: 'Email verified', periodStart: 'Period start', periodEnd: 'Period end', dueDate: 'Due date', waterRatePerCubicM: 'Water rate / m³', associationDuesRatePerSqm: 'Association dues rate / m²', latePenaltyPercent: 'Late penalty (%)', latePenaltyAmount: 'Late penalty', status: 'Status', reviewStatus: 'Review status', previousReading: 'Previous reading (m³)', currentReading: 'Current reading (m³)', readingCount: 'Meter readings', billCount: 'SOAs', periodCount: 'Billing periods', warningCount: 'Warnings', removedBills: 'SOAs removed', officialReceiptNo: 'Transaction reference', ocrReferenceNo: 'Receipt reference (OCR)', verifiedReferenceNo: 'Receipt reference (verified)', verifiedAmount: 'Verified amount', paymentPurpose: 'Payment purpose', paymentMethod: 'Payment method', invoiceNumber: 'Invoice number', publishedAt: 'Published at', publishedBy: 'Published by', credentialChanged: 'Password changed', sessionsInvalidated: 'Previous sessions invalidated', billableAreaSqm: 'Billable area (m²)', relationshipType: 'Relationship', isPrimaryPayer: 'Primary payer', occupancyStatus: 'Occupancy', assetPresent: 'Asset available', mimeType: 'File type', originalFilename: 'Filename', receiptOriginalName: 'Receipt filename', forecastsRefreshed: 'Forecasts refreshed', recommendationsRefreshed: 'Recommendations refreshed', soaReissued: 'SOAs reissued', cancelledEmailDeliveries: 'Cancelled email deliveries', queuedEmails: 'Emails queued', unpublishedCount: 'SOAs unpublished' }
const hidden = /password|secret|token|otp|hash|raw_?text|ocrRawText|workbook_?data|buffer|cloudinary|public_?id|receipt_?path|(?:asset|receipt|signed|private|delivery).*url/i
const omitted = /^(createdAt|updatedAt|created_at|updated_at|bills|billIds|readings|periods)$/
export function auditLabel(value, labels = {}) {
  if (labels[value] || fields[value]) return labels[value] || fields[value]
  const text = String(value || 'Not recorded')
  return (/^[A-Z_]+$/.test(text) ? text.toLowerCase() : text).replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())
}
export function auditTime(value) {
  if (!value || Number.isNaN(Date.parse(value))) return 'Not recorded'
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value))
}
export function auditDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(String(value)) || Number.isNaN(Date.parse(String(value).slice(0, 10)))) return 'Not recorded'
  return new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(String(value).slice(0, 10) + 'T00:00:00Z'))
}
export function auditTargetLabel(log) {
  const target = log.context?.target || { ...log.oldValues, ...log.newValues }
  const publication = log.entityName === 'BILLING_PERIOD' && ['PUBLISHED', 'UNPUBLISHED'].includes(log.action)
  const affected = log.context?.affectedTargets || []
  const count = Number(log.context?.affectedCount || log.context?.counts?.[log.action === 'PUBLISHED' ? 'publishedCount' : 'unpublishedCount'] || 0)
  if (publication && count === 1 && affected.length === 1) {
    return auditTargetLabel({ ...log, entityName: 'UNIT_BILL', entityId: affected[0].entityId, context: { target: { ...target, ...affected[0] } } })
  }
  let label = target.label || auditLabel(log.entityName, entityLabels)
  if (publication && count > 0) label = `${count.toLocaleString('en-PH')} ${count === 1 ? 'SOA' : 'SOAs'}`
  if (log.entityName === 'UNIT' && target.unitNumber) label = `Unit ${target.unitNumber}`
  if (target.fullName && ['USER_ACCOUNT', 'RESIDENT_REGISTRATION', 'RESIDENT_INVITATION', 'PAYMENT_SUBMISSION', 'UNIT_ASSIGNMENT', 'UNIT_BILL', 'SOA_EMAIL_DELIVERY', 'BILLING_ERROR_REPORT'].includes(log.entityName)) label += ` for ${target.fullName}`
  if (target.unitNumber && log.entityName !== 'UNIT') label += ` · Unit ${target.unitNumber}`
  if (log.entityName === 'PAYMENT_SUBMISSION') {
    if (target.paymentReference) label += ` · ${target.paymentReference}`
    const amount = target.amount ?? target.detectedAmount
    if (amount !== null && amount !== undefined && String(amount).trim() !== '' && Number.isFinite(Number(amount))) label += ` · ${auditValue(amount, 'amount')}${target.amount == null ? ' detected (unverified)' : ''}`
    const purpose = { WATER: 'Water', ASSOCIATION_DUES: 'Association dues', COMBINED: 'Water + association dues' }[target.paymentPurpose]
    if (purpose) label += ` · ${purpose}`
    const method = { CASH: 'Cash', GCASH: 'GCash', BANK_TRANSFER: 'Bank transfer' }[target.paymentMethod]
    if (method) label += ` · ${method}`
  }
  if (log.entityName === 'USER_ACCOUNT' && target.email) label += ` · ${target.email}`
  if (target.periodStart && target.periodEnd) label += ` · ${auditDate(target.periodStart)} – ${auditDate(target.periodEnd)}`
  else if (target.periodMonth) label += ` · ${target.periodMonth}`
  if (target.relationshipType) label += ` · ${auditLabel(target.relationshipType)}`
  if (target.category) label += ` · ${auditLabel(target.category)}`
  if (target.recommendationType) label += ` · ${auditLabel(target.recommendationType)}`
  if (target.type) label += ` · ${target.type === 'qr' ? 'Payment QR code' : auditLabel(target.type)}`
  if (!target.label && !target.fullName && !target.unitNumber && !target.paymentReference && !target.periodStart && !target.periodMonth && log.entityId != null) label += ` · Identifying details not recorded (record ${log.entityId})`
  return label
}
export function auditSummary(log) {
  const action = log.entityName === 'BILLING_ERROR_REPORT' && log.action === 'CREATE' ? 'SUBMIT' : log.action
  let target = auditTargetLabel(log)
  if (log.entityName === 'PAYMENT_SUBMISSION' && ['EDIT_INVOICES', 'PAYMENT_REFERENCES_UPDATED'].includes(action)) target = target.replace(/^Payment for /, '')
  return `${auditLabel(action, actionLabels)} ${target}`
}
export function auditChangeSummary(log) {
  const changes = (log.context?.changes || []).map(change => {
    const category = { WATER: 'Water', ASSOCIATION_DUES: 'Association dues' }[change.category]
    const field = category && change.field === 'invoiceNumber' ? `${category} invoice` : auditLabel(change.field)
    const value = item => change.field === 'invoiceNumber' && (item === null || item === '') ? 'Not set' : auditValue(item, change.field)
    return `${field}: ${value(change.before)} → ${value(change.after)}`
  })
  const more = (log.context?.changeCount || changes.length) - changes.length
  if (more > 0) changes.push(`${more} more ${more === 1 ? 'field changed' : 'fields changed'}`)
  const counts = log.context?.counts || {}
  const publication = log.entityName === 'BILLING_PERIOD' && ['PUBLISHED', 'UNPUBLISHED'].includes(log.action)
  const affected = log.context?.affectedTargets || []
  if (publication && Number(log.context?.affectedCount) > 1) {
    for (const target of affected) changes.push([target.fullName, target.unitNumber ? `Unit ${target.unitNumber}` : null].filter(Boolean).join(' · ') || 'Identifying details not recorded')
    const remaining = Number(log.context.affectedCount) - affected.length
    if (remaining > 0) changes.push(`${remaining} more ${remaining === 1 ? 'SOA' : 'SOAs'}`)
  }
  for (const [key, label] of [['unpublishedCount', 'SOAs unpublished'], ['billCount', 'SOAs'], ['readingCount', 'meter readings'], ['removedBills', 'SOAs removed'], ['queuedEmails', 'emails queued']]) {
    if (publication && key === 'unpublishedCount') continue
    if (counts[key] !== undefined && counts[key] !== null && Number.isFinite(Number(counts[key]))) changes.push(`${Number(counts[key]).toLocaleString('en-PH')} ${label}`)
  }
  return changes.join(' · ')
}
export function auditValue(value, field = '') {
  if (value === undefined) return 'Not recorded'
  if (value === null || value === '') return 'None'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (Array.isArray(value)) return value.length ? value.map(item => auditValue(item)).join('; ') : 'None'
  if (typeof value === 'object') return Object.entries(value).filter(([key]) => !hidden.test(key) && !omitted.test(key)).map(([key, item]) => `${auditLabel(key)}: ${auditValue(item, key)}`).join(' · ') || 'None'
  if (/Date$|^periodStart$|^periodEnd$/.test(field) && /^\d{4}-\d{2}-\d{2}/.test(value)) return auditDate(value)
  if (/At$/.test(field) && /^\d{4}-\d{2}-\d{2}/.test(value)) return auditTime(value)
  if (/amount|balance|charge|rate/i.test(field) && Number.isFinite(Number(value))) return `₱${Number(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (typeof value === 'number') return value.toLocaleString('en-PH', { maximumFractionDigits: 3 })
  if (/status|purpose|method|role|type/i.test(field) && /^[A-Z_]+$/.test(value)) return auditLabel(value, roleLabels)
  return String(value)
}
function flatten(value, prefix = '', result = {}) {
  for (const [key, item] of Object.entries(value || {})) {
    if (hidden.test(key) || omitted.test(key)) continue
    const path = prefix ? `${prefix}.${key}` : key
    if (item && typeof item === 'object' && !Array.isArray(item)) flatten(item, path, result)
    else result[path] = item
  }
  return result
}
export function auditChanges(before, after) {
  const previous = flatten(before), next = flatten(after)
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(key => JSON.stringify(previous[key]) !== JSON.stringify(next[key])).map(key => ({ key, label: key.split('.').map(part => auditLabel(part)).join(' · '), before: auditValue(previous[key], key.split('.').at(-1)), after: auditValue(next[key], key.split('.').at(-1)) }))
}
