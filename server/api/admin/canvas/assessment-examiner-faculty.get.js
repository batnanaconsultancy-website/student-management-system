import { createError, getQuery } from 'h3'
import { serverSupabaseClient, serverSupabaseServiceRole } from '#supabase/server'
import { requireCanvasAssessmentAdmin } from '~/server/utils/canvasAssessmentAuth'

export default defineEventHandler(async (event) => {
  const userClient = await serverSupabaseClient(event)
  await requireCanvasAssessmentAdmin(event, userClient)

  const query = getQuery(event)
  const term = typeof query.q === 'string' ? query.q.trim() : ''

  if (term.length < 2) {
    throw createError({ statusCode: 400, statusMessage: 'Enter at least two characters to search.' })
  }

  if (term.length > 150) {
    throw createError({ statusCode: 400, statusMessage: 'Search term is too long.' })
  }

  const safeTerm = term.replace(/[%_\\]/g, '').trim()
  if (safeTerm.length < 2) {
    throw createError({ statusCode: 400, statusMessage: 'Enter at least two searchable characters.' })
  }

  const service = await serverSupabaseServiceRole(event)
  const pattern = `%${safeTerm}%`

  const [nameResult, emailResult] = await Promise.all([
    service.from('faculty')
      .select('id, name, email')
      .eq('is_active', true)
      .eq('staff_type', 'teaching')
      .ilike('name', pattern)
      .order('name', { ascending: true })
      .limit(20),

    service.from('faculty')
      .select('id, name, email')
      .eq('is_active', true)
      .eq('staff_type', 'teaching')
      .ilike('email', pattern)
      .order('email', { ascending: true })
      .limit(20),
  ])

  if (nameResult.error || emailResult.error) {
    console.error('Canvas Examiner Faculty search failed:', {
      nameError: nameResult.error?.message,
      emailError: emailResult.error?.message,
    })
    throw createError({ statusCode: 500, statusMessage: 'Faculty search failed.' })
  }

  const facultyById = new Map()
  for (const faculty of [...(nameResult.data || []), ...(emailResult.data || [])]) {
    facultyById.set(faculty.id, faculty)
  }

  const facultyRows = [...facultyById.values()]
    .sort((a, b) => (a.name || '').localeCompare(b.name || '') || (a.email || '').localeCompare(b.email || ''))
    .slice(0, 20)

  if (!facultyRows.length) return { data: [] }

  // The Examiner directory is small; load it before matching normalized
  // emails so legacy casing or surrounding whitespace cannot hide an identity.
  const { data: examinerRows, error: examinerError } = await service
    .from('examiners')
    .select('id, email, is_active')

  if (examinerError) {
    console.error('Canvas Examiner identity lookup failed:', examinerError.message)
    throw createError({ statusCode: 500, statusMessage: 'Examiner identity lookup failed.' })
  }

  const examinersByEmail = new Map()
  for (const examiner of examinerRows || []) {
    const email = (examiner.email || '').trim().toLowerCase()
    if (!examinersByEmail.has(email)) examinersByEmail.set(email, [])
    examinersByEmail.get(email).push(examiner)
  }

  return {
    data: facultyRows.map(faculty => {
      const matches = examinersByEmail.get((faculty.email || '').trim().toLowerCase()) || []

      return {
        id: faculty.id,
        name: faculty.name,
        email: faculty.email,
        examiner: matches.length === 1
          ? { id: matches[0].id, isActive: matches[0].is_active === true }
          : null,
        examinerConflict: matches.length > 1,
      }
    }),
  }
})
