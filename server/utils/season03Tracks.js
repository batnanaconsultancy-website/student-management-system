import { createError } from 'h3'

export const SOFTWARE_ENGINEERING_PROGRAM_ID = '07bc935a-c743-4cab-b10c-a1d231eaf3e2'

export const SEASON_03_TRACKS = [
  {
    slug: 'season-03-software-engineer-cpp',
    name: 'Season 03 Software Engineer CPP',
    projectNames: [
      'Cpp Quest01', 'Cpp Quest02', 'Cpp Quest03', 'Cpp Quest04',
      'Cpp Quest05', 'Cpp Quest06', 'My Abstract Vm', 'My Cpp Redis Client',
      'My Cpp Redis Server', 'My Ftp', 'My Skype', 'My String',
    ],
  },
  {
    slug: 'season-03-software-engineer-golang',
    name: 'Season 03 Software Engineer Golang',
    projectNames: [
      'Golang Quest01', 'Golang Quest02', 'Golang Quest03',
      'Golang Quest04', 'Golang Quest05', 'My Forward Proxy',
      'My Ftp Go', 'My Golang Square', 'My Levenshtein Go',
      'My Url Shortener',
    ],
  },
  {
    slug: 'season-03-software-engineer-rust',
    name: 'Season 03 Software Engineer Rust',
    projectNames: [
      'My Cat', 'My Levenshtein', 'My Ping Server', 'My Redis Client',
      'My Redis Server', 'My Rust Mastermind', 'My String Rust',
      'My Tokio', 'Rust Quest01', 'Rust Quest02', 'Rust Quest03',
      'Rust Quest04', 'Rust Quest05', 'Rust Quest06', 'Rust Quest07',
      'Rust Quest08', 'Rust Quest09',
    ],
  },
  {
    slug: 'season-03-backend',
    name: 'Season 03 Backend',
    projectNames: [
      'My Api', 'My Backend Dropbox', 'My Backend Yelp', 'My Basecamp 2',
    ],
  },
  {
    slug: 'season-03-fullstack-java',
    name: 'Season 03 Fullstack Java',
    projectNames: [
      'Give Me The Code', 'It Works On My Machine', 'Java Quest01',
      'Java Quest02', 'Java Quest03', 'Java Quest04', 'Java Quest05',
      'Lets Put This Together', 'My Coffee Chat', 'My Design Pattern',
      'My Framework', 'My Java Mastermind', 'My Multithread',
      'My Spring Portfolio', 'National Parks Uml', 'Not So Simple Chat',
      'Package It', 'Taking Care Of Business', 'Web Coffee Chat',
      'Web Spring Coffee',
    ],
  },
]


export async function resolveSeason03TrackState(client, studentId, programId) {
  if (programId !== SOFTWARE_ENGINEERING_PROGRAM_ID) {
    return {
      primaryTrack: null,
      availableTracks: [],
      extraTracks: [],
      orderAmbiguous: false,
    }
  }

  const { data: progressRows, error } = await client
    .from('student_extra_track_progress')
    .select('*')
    .eq('student_id', studentId)
    .in('track_slug', SEASON_03_TRACKS.map((track) => track.slug))
    .order('created_at', { ascending: true })

  if (error) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Failed to load Season 03 track enrolments',
    })
  }

  const trackBySlug = new Map(
    SEASON_03_TRACKS.map((track) => [track.slug, track]),
  )
  const availableTracks = (progressRows || [])
    .filter((row) => trackBySlug.has(row.track_slug))
    .map((row) => ({ ...trackBySlug.get(row.track_slug), ...row }))

  const firstSeenTimes = availableTracks.map((track) => {
    const timestamp = track.created_at ? Date.parse(track.created_at) : NaN
    return Number.isFinite(timestamp) ? timestamp : null
  })
  const hasUnknownFirstSeenTime = firstSeenTimes.some((timestamp) => timestamp === null)
  const earliestTime = hasUnknownFirstSeenTime || firstSeenTimes.length === 0
    ? null
    : Math.min(...firstSeenTimes)
  const earliestRows = earliestTime === null
    ? []
    : availableTracks.filter(
        (track) => Date.parse(track.created_at) === earliestTime,
      )
  const orderAmbiguous = hasUnknownFirstSeenTime || earliestRows.length > 1
  const primaryTrack = orderAmbiguous ? null : (earliestRows[0] || null)

  return {
    primaryTrack,
    availableTracks,
    extraTracks: primaryTrack
      ? availableTracks.filter((track) => track.track_slug !== primaryTrack.slug)
      : availableTracks,
    orderAmbiguous,
  }
}
