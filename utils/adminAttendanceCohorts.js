const GRADUATED_COHORT_IDS = new Set([
  '9c3186f0-a1f0-48f2-928f-b563a9ce5398', // AI/ML — Mar 2023
  'e771b893-8d50-4b58-86c5-68653f8a7860', // Data Science — Mar 2023
  '4be5423b-72a4-4e86-88ce-912cc487c43c', // Software Engineering — Mar 2023
])

const FINAL_YEAR_PROJECT_COHORT_IDS = new Set([
  'e25152c2-5730-482e-bb5d-021d595b0431', // AI/ML — Sep 2023
  'd93e5e70-bcd5-48a3-b264-b4df20454fe3', // Data Science — Sep 2023
  '28cb69ef-fee3-4910-89e8-411e3a5fa576', // Software Engineering — Sep 2023
  '09758bf1-cd21-4417-b38b-dca570674d5d', // AI/ML — Mar 2024
  '5b7cc690-c22f-49c2-bc18-eb0d9832afda', // Data Science — Mar 2024
  'fb5591a4-0fa9-4b48-96ba-64f3b51a09c3', // Software Engineering — Mar 2024
])

export function getAdminAttendanceCohortCategory(cohortId) {
  const id = String(cohortId || '').toLowerCase()

  if (GRADUATED_COHORT_IDS.has(id)) return 'graduated'
  if (FINAL_YEAR_PROJECT_COHORT_IDS.has(id)) return 'final_year_project'

  return null
}

export function filterAdminAttendanceDisplayRows(rows, options = {}) {
  const {
    hideGraduated = true,
    hideFinalYearProject = true,
  } = options

  return (rows || []).filter((student) => {
    const category = getAdminAttendanceCohortCategory(student?.cohort_id)

    if (hideGraduated && category === 'graduated') return false
    if (hideFinalYearProject && category === 'final_year_project') return false

    return true
  })
}


export function getAdminAttendanceCohortOptions(rows) {
  return [...new Set(
    (rows || [])
      .map(student => String(student?.cohort || '').trim())
      .filter(Boolean),
  )].sort((a, b) => {
    const parseIntake = value => {
      const match = value.match(/^([A-Za-z]+)\s+(\d{4})$/)
      if (!match) return null

      const month = new Date(`${match[1]} 1, 2000`).getMonth()
      if (Number.isNaN(month)) return null

      return { year: Number(match[2]), month }
    }

    const intakeA = parseIntake(a)
    const intakeB = parseIntake(b)

    if (intakeA && intakeB) {
      return intakeA.year - intakeB.year || intakeA.month - intakeB.month
    }

    return a.localeCompare(b, undefined, {
      numeric: true,
      sensitivity: 'base',
    })
  })
}

export function filterAdminAttendanceByCohort(rows, cohort = 'all') {
  if (!cohort || cohort === 'all') return rows || []
  return (rows || []).filter(student => student?.cohort === cohort)
}
