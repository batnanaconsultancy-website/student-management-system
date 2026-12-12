import { serverSupabaseClient } from '#supabase/server'
import { isSeasonCompleted } from '~/server/utils/seasonCompletion'
import { resolveStudentViewContext } from '~/server/utils/studentView'

export default defineEventHandler(async (event) => {
  try {
    const authenticatedClient = await serverSupabaseClient(event)
    const context = await resolveStudentViewContext(event, authenticatedClient)
    const client = context.dataClient

    // Load only the student bound to the authenticated account or the
    // server-validated Student View session. Never accept a target ID
    // from the browser for this dashboard request.
    const { data: studentData, error: studentError } = await client
      .from('students')
      .select(`
        *,
        programs:program_id ( id, name ),
        cohorts:cohort_id ( id, name )
      `)
      .eq('id', context.student.id)
      .maybeSingle()

    if (studentError) {
      console.error('Error fetching student data:', studentError)
      throw createError({ statusCode: 500, statusMessage: studentError.message })
    }

    if (!studentData) {
      throw createError({ statusCode: 404, statusMessage: 'Student not found for this email' })
    }

    // Fetch completed projects count
    const { count: completedProjects } = await client
      .from('student_project_completion')
      .select('*', { count: 'exact', head: true })
      .eq('student_id', studentData.id)
      .eq('is_completed', true)

    // Fetch overall progress (average of all season progress)
    const { data: progressData } = await client
      .from('student_season_progress')
      .select('progress_percentage')
      .eq('student_id', studentData.id)

    let overallProgress = 0
    if (progressData && progressData.length > 0) {
      const total = progressData.reduce((sum, row) => sum + parseFloat(row.progress_percentage), 0)
      overallProgress = Math.round(total / progressData.length)
    }

    // Fetch season progress with season names
    const { data: seasonProgressData } = await client
      .from('student_season_progress')
      .select(`
        season_id,
        progress_percentage,
        is_completed,
        seasons!inner(id, name)
      `)
      .eq('student_id', studentData.id)

    const seasonProgress = (seasonProgressData || []).map(item => ({
      season_id: item.season_id,
      season_name: item.seasons?.name || 'Unknown Season',
      progress_percentage: Math.round(parseFloat(item.progress_percentage)),
      is_completed: isSeasonCompleted(item.progress_percentage, item.is_completed)
    }))

    // Fetch all seasons for the student's program
    const { data: programSeasons } = await client
      .from('seasons')
      .select('id, name, program_id')
      .eq('program_id', studentData.program_id)

    // Filter seasons (exclude Final Project, Onboarding, dedupe Season 03)
    let filteredSeasons = (programSeasons || []).filter(
      s => s.name !== 'Final Project' && s.name !== 'Onboarding'
    )
    const seen = new Set()
    filteredSeasons = filteredSeasons.filter(s => {
      const match = s.name.match(/^Season 03 Software Engineer( .+)?$/)
      if (match) {
        if (seen.has('Season 03')) return false
        seen.add('Season 03')
        return true
      }
      return true
    })

    // Count completed seasons (using the same 75%-or-flagged rule as everywhere else)
    const completedSeasonsCount = seasonProgress.filter(sp => sp.is_completed).length

    // Use the same authoritative attendance ledger summary as Student
    // Assessment. Live attendance audit records are deliberately excluded.
    const { data: attendanceRows, error: attendanceError } =
      await authenticatedClient.rpc('get_assessment_student_attendance_v2', {
        p_student_id: studentData.id,
      })

    if (attendanceError) {
      console.error('Student dashboard attendance query failed:', attendanceError)

      const isNotFound = attendanceError.code === 'P0002'
      const isForbidden = attendanceError.code === '42501'

      throw createError({
        statusCode: isNotFound ? 404 : isForbidden ? 403 : 500,
        statusMessage: isNotFound
          ? 'Student record not found'
          : isForbidden
            ? 'You are not authorised to view this attendance summary'
            : 'Unable to load attendance summary',
      })
    }

    const attendance = attendanceRows?.[0]

    if (!attendance) {
      throw createError({
        statusCode: 404,
        statusMessage: 'Student attendance summary not found',
      })
    }

    const toNumber = value => Number(value ?? 0)
    const toNullableNumber = value =>
      value == null ? null : Number(value)
    const usesLedger = Boolean(attendance.uses_ledger)

    // Keep this mapping aligned with /api/student/assessment.
    const cohortAttendance = {
      uses_ledger: usesLedger,
      cohort_size: toNumber(attendance.cohort_size),

      workshops: {
        count: toNumber(attendance.workshops),
        max: toNumber(attendance.workshops_max),
        percent: toNumber(attendance.workshops_percent),
        points: usesLedger ? toNumber(attendance.workshops) * 3 : null,
      },

      mentoring: {
        count: toNumber(attendance.mentoring),
        max: toNumber(attendance.mentoring_max),
        percent: toNumber(attendance.mentoring_percent),
        points: usesLedger ? toNumber(attendance.mentoring) * 3 : null,
      },

      standups: {
        count: toNumber(attendance.standups),
        max: toNumber(attendance.standups_max),
        percent: toNumber(attendance.standups_percent),
        points: usesLedger ? toNumber(attendance.standups) : null,
      },

      squad_meetings: {
        count: toNumber(attendance.squad_meetings),
        max: toNumber(attendance.squad_meetings_max),
        percent: toNumber(attendance.squad_meetings_percent),
        points: usesLedger ? toNumber(attendance.squad_meetings) * 2 : null,
      },

      overall: {
        count: toNumber(attendance.overall),
        max: toNumber(attendance.overall_max),
        percent: toNumber(attendance.overall_percent),
      },

      total_points: toNullableNumber(attendance.actual_points),
      reporting_date: attendance.reporting_date || null,
      calendar_coverage_status: attendance.calendar_coverage_status || null,

      scheduled: {
        workshops: {
          attended: toNullableNumber(attendance.scheduled_workshops_attended),
          total: toNullableNumber(attendance.scheduled_workshops_total),
          percent: toNullableNumber(attendance.scheduled_workshops_percent),
        },
        mentoring: {
          attended: toNullableNumber(attendance.scheduled_mentoring_attended),
          total: toNullableNumber(attendance.scheduled_mentoring_total),
          percent: toNullableNumber(attendance.scheduled_mentoring_percent),
        },
        standups: {
          attended: toNullableNumber(attendance.scheduled_standups_attended),
          total: toNullableNumber(attendance.scheduled_standups_total),
          percent: toNullableNumber(attendance.scheduled_standups_percent),
        },
        squad_meetings: {
          attended: toNullableNumber(attendance.scheduled_squad_meetings_attended),
          total: toNullableNumber(attendance.scheduled_squad_meetings_total),
          percent: toNullableNumber(attendance.scheduled_squad_meetings_percent),
        },
      },
    }

    return {
      data: {
        ...studentData,
        program_name: studentData.programs?.name,
        cohort_name: studentData.cohorts?.name,
        completed_projects: completedProjects || 0,
        progress: overallProgress,
        season_progress: seasonProgress,
        all_program_seasons: programSeasons || [],
        filtered_seasons: filteredSeasons,
        total_seasons: filteredSeasons.length,
        completed_seasons: completedSeasonsCount,
        cohort_attendance: cohortAttendance,
        is_student_view: context.isStudentView,
        student_view: context.isStudentView ? {
          session_id: context.session.id,
          started_at: context.session.started_at,
          expires_at: context.session.expires_at,
          reason: context.session.reason
        } : null
      }
    }
  } catch (err) {
    console.error('Student dashboard handler error:', err)
    throw createError({
      statusCode: err.statusCode || 500,
      statusMessage: err?.message || 'Internal server error'
    })
  }
})
