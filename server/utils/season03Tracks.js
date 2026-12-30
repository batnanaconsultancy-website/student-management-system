import { createError } from 'h3'

export const SOFTWARE_ENGINEERING_PROGRAM_ID = '07bc935a-c743-4cab-b10c-a1d231eaf3e2'
export const AI_ML_PROGRAM_ID = 'bd715dd5-dc5a-414a-98f9-660274fd60e0'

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

export const AI_ML_SEASON_03_TRACKS = [
  {
    slug: 'season-03-data-science',
    name: 'Season 03 Data Science',
    projectNames: [],
  },
  {
    slug: 'season-03-machine-learning',
    name: 'Season 03 Machine Learning',
    projectNames: [
      'Visa For Lisa', 'Classically Punk', 'My Paypal', 'Atari Games',
    ],
  },
  {
    slug: 'season-03-agentic-ai',
    name: 'Season 03 Agentic AI',
    projectNames: [
      '007 008', 'Engineering Intelligence', 'Evaluating The Trading Floor',
      'Help Desk System', 'Help Desk System Part Two', 'Look Whos Talking',
      'Look Whos Talking Two', 'Monitoring The Trading Floor',
      'Orchestrating Travel', 'Portfolio Intelligence', 'Protecting The Universe',
      'Skynet One', 'Skynet Two', 'Smart Home Thermostat',
      'Super Not Super Travel Agent Part Three', 'Super Travel Agent Part One',
      'Super Travel Agent Part Two', 'T Onethousand', 'T Sixhundred',
      'Testing The Trading Floor', 'The Investment Portfolio Manager',
      'Travel Agent', 'Travel Agent Part Two',
      'Upgrading The Investment Portfolio Manager', 'Zero To Sixty',
      'Zero To Sixty One',
    ],
  },
  {
    slug: 'season-03-ai-application-developer',
    name: 'Season 03 AI Application Developer',
    projectNames: [
      'Arcane App', 'Bindings Of Distillation', 'Chains Of Logic',
      'Chronicles Of The Llm', 'Codex Of Inference', 'Conjuring Augmentation',
      'Enchantment Of Recall', 'First Invocation', 'Glyphs Of Logic',
      'Grimoire Of Training', 'Hall Of Artifacts', 'Mystic Loops',
      'Runes Of Prediction', 'Sanctum Of Deployment', 'Scrolls Of Retrieval',
      'Sigil Of Sequence', 'Spark Of Creation', 'Spells Of Evaluation',
      'Stairs Of Logic', 'Walls Of Logic', 'Wand Of Truth',
    ],
  },
  {
    slug: 'season-03-ai-engineering',
    name: 'Season 03 AI Engineering',
    projectNames: [
      '007 008 Ai S3', 'Evaluating The Trading Floor Ai S3',
      'Help Desk System Ai S3', 'Legal Document Processing Ai S3',
      'Legal Document Processing Part Two Ai S3',
      'Look Whos Talking Ai S3', 'Look Whos Talking Two Ai S3',
      'Monitoring The Trading Floor Ai S3', 'Mystic Loops Ai S3',
      'Orchestrating Travel Ai S3', 'Portfolio Intelligence Ai S3',
      'Protecting The Universe Ai S3', 'Runes Of Prediction Ai S3',
      'Skynet One Ai S3', 'Skynet Two Ai S3', 'Smart Home Thermostat Ai S3',
      'Super Not Super Travel Agent Part Three Ai S3',
      'Super Travel Agent Part One Ai S3',
      'Super Travel Agent Part Two Ai S3', 'T Sixhundred Ai S3',
      'Testing The Trading Floor Ai S3',
      'The Investment Portfolio Manager Ai S3', 'Travel Agent Ai S3',
      'Travel Agent Part Two Ai S3',
      'Upgrading The Investment Portfolio Manager Ai S3',
      'Zero To Sixty Ai S3', 'Zero To Sixty One Ai S3',
    ],
  },
  {
    slug: 'season-03-backend',
    name: 'Season 03 Backend',
    projectNames: [],
  },
  {
    slug: 'season-03-fullstack-java',
    name: 'Season 03 Fullstack Java',
    projectNames: [],
  },
]

function resolveEarliestTrack(availableTracks) {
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

  return {
    primaryTrack: orderAmbiguous ? null : (earliestRows[0] || null),
    orderAmbiguous,
  }
}

export async function resolveSeason03TrackState(client, studentId, programId) {
  const tracks = programId === SOFTWARE_ENGINEERING_PROGRAM_ID
    ? SEASON_03_TRACKS
    : programId === AI_ML_PROGRAM_ID
      ? AI_ML_SEASON_03_TRACKS
      : []

  if (tracks.length === 0) {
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
    .in('track_slug', tracks.map((track) => track.slug))
    .order('created_at', { ascending: true })

  if (error) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Failed to load Season 03 track enrolments',
    })
  }

  const trackBySlug = new Map(tracks.map((track) => [track.slug, track]))
  const availableTracks = (progressRows || [])
    .filter((row) => trackBySlug.has(row.track_slug))
    .map((row) => ({ ...trackBySlug.get(row.track_slug), ...row }))

  let primaryTrack
  let orderAmbiguous

  if (programId === AI_ML_PROGRAM_ID) {
    // Data Science is the designated AI/ML primary whenever it is recorded.
    primaryTrack = availableTracks.find(
      (track) => track.track_slug === 'season-03-data-science',
    ) || null

    if (primaryTrack) {
      orderAmbiguous = false
    } else {
      ({ primaryTrack, orderAmbiguous } = resolveEarliestTrack(availableTracks))
    }
  } else {
    ({ primaryTrack, orderAmbiguous } = resolveEarliestTrack(availableTracks))
  }

  return {
    primaryTrack,
    availableTracks,
    extraTracks: primaryTrack
      ? availableTracks.filter((track) => track.track_slug !== primaryTrack.slug)
      : availableTracks,
    orderAmbiguous,
  }
}
