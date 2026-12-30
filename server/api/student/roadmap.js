import { serverSupabaseClient } from '#supabase/server'
import { resolveStudentViewContext } from '~/server/utils/studentView'
import { isSeasonCompleted } from '~/server/utils/seasonCompletion'
import {
  resolveSeason03TrackState,
  SOFTWARE_ENGINEERING_PROGRAM_ID,
  AI_ML_PROGRAM_ID,
} from '~/server/utils/season03Tracks'
const SOFTWARE_ENGINEERING_SEASON_02_ID = '24bd0610-96bf-4ce9-8eb4-d8289d51a51b'
const SOFTWARE_ENGINEERING_SEASON_02_PROJECT_NAMES = new Set([
  'My Allocine Se',
  'My Bc',
  'My Bsq',
  'My Css Is Easy I Se',
  'My Curl',
  'My Hamming Dna Se',
  'My Levenshtein Se',
  'My Libasm',
  'My Malloc',
  'My Mouse',
  'My Roman Numerals Converter Se',
  'My Sqlite Se',
  'My Zsh',
  'Ruby Quest01 Se',
  'Ruby Quest02 Se',
  'Ruby Quest03 Se',
  'Ruby Quest04 Se',
  'Ruby Quest05 Se',
  'Ruby Quest06 Se',
])

export default defineEventHandler(async (event) => {
  try {
    const authenticatedClient = await serverSupabaseClient(event)
    const context = await resolveStudentViewContext(event, authenticatedClient)
    const client = context.dataClient
    const studentData = context.student

    // Fetch the student's existing season progress.
    const { data: progressData, error: progressError } = await client
      .from('student_season_progress')
      .select('*, seasons(id, name)')
      .eq('student_id', studentData.id)

    if (progressError) {
      throw createError({
        statusCode: 500,
        statusMessage: 'Failed to load student season progress',
      })
    }

    const season03TrackState = await resolveSeason03TrackState(
      client,
      studentData.id,
      studentData.program_id,
    )
    const primarySeason03Track = season03TrackState.primaryTrack
    const isSeason03TrackProgram = [
      SOFTWARE_ENGINEERING_PROGRAM_ID,
      AI_ML_PROGRAM_ID,
    ].includes(studentData.program_id)

    // Only return seasons scheduled for this student's cohort AND programme.
    const { data: cohortSeasons, error: seasonsError } = await client
      .from('program_cohort_seasons')
      .select(`
        *,
        seasons (
          name
        )
      `)
      .eq('cohort_id', studentData.cohort_id)
      .eq('program_id', studentData.program_id)
      .order('start_date', { ascending: true })

    if (seasonsError) {
      throw createError({
        statusCode: 500,
        statusMessage: 'Failed to load scheduled programme seasons',
      })
    }

    // Fetch all projects belonging to the student's programme.
    const { data: projectsData, error: projectsError } = await client
      .from('projects')
      .select('id, name, season_id')
      .eq('program_id', studentData.program_id)

    if (projectsError) {
      throw createError({
        statusCode: 500,
        statusMessage: 'Failed to load programme projects',
      })
    }

    // Fetch completed project records for this student.
    const { data: completedProjectsData, error: completionsError } = await client
      .from('student_project_completion')
      .select('project_id, is_completed')
      .eq('student_id', studentData.id)
      .eq('is_completed', true)

    if (completionsError) {
      throw createError({
        statusCode: 500,
        statusMessage: 'Failed to load student project completion records',
      })
    }

    const completedProjectIds = new Set(
      (completedProjectsData || []).map((completion) => completion.project_id),
    )

    // SIS has one scheduled Season 03 record. Track selection filters its
    // projects, not the season schedule itself.
    const seasons = (cohortSeasons || []).map((season) => {
      const progress = (progressData || []).find(
        (item) => item.season_id === season.season_id,
      )

      const seasonProjects = (projectsData || [])
        .filter((project) => {
          if (project.season_id !== season.season_id) return false

          // Season 02 SE keeps its existing primary project allowlist.
          if (
            studentData.program_id === SOFTWARE_ENGINEERING_PROGRAM_ID &&
            season.season_id === SOFTWARE_ENGINEERING_SEASON_02_ID
          ) {
            return SOFTWARE_ENGINEERING_SEASON_02_PROJECT_NAMES.has(project.name)
          }

          // Season 03 shows only projects belonging to the student's primary
          // started track. With no recorded track, retain the season card empty.
          if (
            isSeason03TrackProgram &&
            season.seasons?.name === 'Season 03'
          ) {
            return Boolean(
              primarySeason03Track?.projectNames.includes(project.name),
            )
          }

          return true
        })
        .map((project) => ({
          ...project,
          is_completed: completedProjectIds.has(project.id),
        }))

      const completedProjectCount = seasonProjects.filter(
        (project) => project.is_completed,
      ).length
      const isSeason03TrackSeason = (
        isSeason03TrackProgram &&
        season.seasons?.name === 'Season 03'
      )
      const seasonProgressPercentage = isSeason03TrackSeason
        ? (primarySeason03Track?.progress_percentage ?? '0.00')
        : (progress?.progress_percentage ?? '0.00')
      const seasonIsCompleted = isSeason03TrackSeason
        ? isSeasonCompleted(seasonProgressPercentage, false)
        : isSeasonCompleted(progress?.progress_percentage, progress?.is_completed)
      const isCurrentSeason = Boolean(studentData.current_season_id) &&
        season.season_id === studentData.current_season_id
      const isInProgress = !seasonIsCompleted && (
        isCurrentSeason || (isSeason03TrackSeason && Boolean(primarySeason03Track))
      )
      const status = seasonIsCompleted
        ? 'Completed'
        : isInProgress
          ? 'In Progress'
          : 'Not Started'

      return {
        ...season,
        name: season.seasons?.name || 'Season',
        progress_percentage: seasonProgressPercentage,
        is_completed: seasonIsCompleted,
        status,
        completion_date: isSeason03TrackSeason ? null : (progress?.completion_date || null),
        projects: seasonProjects,
        completed_project_count: completedProjectCount,
        remaining_project_count: seasonProjects.length - completedProjectCount,
      }
    })

    return {
      data: seasons,
      is_student_view: context.isStudentView === true,
      is_software_engineering: studentData.program_id === SOFTWARE_ENGINEERING_PROGRAM_ID,
      season03_track: {
        primary_track_slug: primarySeason03Track?.slug || null,
        primary_track_name: primarySeason03Track?.name || null,
        order_ambiguous: season03TrackState.orderAmbiguous,
      },
    }
  } catch (err) {
    console.error('Student roadmap handler error:', err)
    throw createError({
      statusCode: err.statusCode || 500,
      statusMessage: err.statusMessage || err.message || 'Internal server error',
    })
  }
})
