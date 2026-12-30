// server/student/duplicate-tracks.get.js
// GET /api/student/duplicate-tracks
// Returns only the logged-in student's own duplicate-track report rows.
import { createError } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import { resolveStudentViewContext } from '~/server/utils/studentView'
import { resolveSeason03TrackState } from '~/server/utils/season03Tracks'

export default defineEventHandler(async (event) => {
  const authenticatedClient = await serverSupabaseClient(event)
  const context = await resolveStudentViewContext(event, authenticatedClient)
  const supabase = context.dataClient
  const student = context.student

  const { data, error } = await supabase
    .from('student_duplicate_project_report')
    .select('*')
    .eq('student_id', student.id)
    .order('scraped_at', { ascending: false })

  if (error) throw createError({ statusCode: 500, statusMessage: error.message })

  const { data: extraTracks, error: extraTrackError } = await supabase
    .from('student_extra_track_progress')
    .select('*')
    .eq('student_id', student.id)
    .order('scraped_at', { ascending: false })

  if (extraTrackError) {
    throw createError({ statusCode: 500, statusMessage: extraTrackError.message })
  }

  const season03TrackState = await resolveSeason03TrackState(
    supabase,
    student.id,
    student.program_id,
  )
  const primarySeason03Slug = season03TrackState.primaryTrack?.slug

  const visibleExtraTracks = (extraTracks || []).filter((track) => (
    !track.track_slug.startsWith('season-03-') ||
    track.track_slug !== primarySeason03Slug
  ))

  return {
    data: data || [],
    extra_tracks: visibleExtraTracks,
    season03_primary_track: season03TrackState.primaryTrack
      ? {
          slug: season03TrackState.primaryTrack.slug,
          name: season03TrackState.primaryTrack.name,
        }
      : null,
  }
})
