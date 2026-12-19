import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterAdminAttendanceByCohort,
  filterAdminAttendanceDisplayRows,
  getAdminAttendanceCohortCategory,
  getAdminAttendanceCohortOptions,
} from '../utils/adminAttendanceCohorts.js'

const graduatedId = '9c3186f0-a1f0-48f2-928f-b563a9ce5398'
const fypId = 'e25152c2-5730-482e-bb5d-021d595b0431'
const activeId = '00000000-0000-0000-0000-000000000001'

test('classifies the mapped graduated and FYP cohorts by ID', () => {
  assert.equal(getAdminAttendanceCohortCategory(graduatedId), 'graduated')
  assert.equal(getAdminAttendanceCohortCategory(fypId), 'final_year_project')
  assert.equal(getAdminAttendanceCohortCategory(activeId), null)
  assert.equal(getAdminAttendanceCohortCategory(null), null)
})

test('hides both excluded categories by default', () => {
  const rows = [
    { id: 'graduated', cohort_id: graduatedId },
    { id: 'fyp', cohort_id: fypId },
    { id: 'active', cohort_id: activeId },
  ]

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows).map(row => row.id),
    ['active'],
  )
})

test('each visibility option can reveal its category independently', () => {
  const rows = [
    { id: 'graduated', cohort_id: graduatedId },
    { id: 'fyp', cohort_id: fypId },
    { id: 'active', cohort_id: activeId },
  ]

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, { hideGraduated: false })
      .map(row => row.id),
    ['graduated', 'active'],
  )

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, { hideFinalYearProject: false })
      .map(row => row.id),
    ['fyp', 'active'],
  )

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, {
      hideGraduated: false,
      hideFinalYearProject: false,
    }).map(row => row.id),
    ['graduated', 'fyp', 'active'],
  )
})

test('summary rows follow the Graduated and FYP visibility checkboxes', () => {
  const rows = [
    { id: 'graduated', cohort_id: graduatedId },
    { id: 'fyp', cohort_id: fypId },
    { id: 'active', cohort_id: activeId },
  ]

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows).map(row => row.id),
    ['active'],
  )

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, {
      hideGraduated: false,
    }).map(row => row.id),
    ['graduated', 'active'],
  )

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, {
      hideFinalYearProject: false,
    }).map(row => row.id),
    ['fyp', 'active'],
  )

  assert.deepEqual(
    filterAdminAttendanceDisplayRows(rows, {
      hideGraduated: false,
      hideFinalYearProject: false,
    }).map(row => row.id),
    ['graduated', 'fyp', 'active'],
  )
})

test('cohort filter matches the selected cohort across programs', () => {
  const rows = [
    { id: 'ai', program: 'AI/ML', cohort: 'Mar 2024' },
    { id: 'data', program: 'Data Science', cohort: 'Mar 2024' },
    { id: 'software', program: 'Software Engineering', cohort: 'Sep 2024' },
  ]

  assert.deepEqual(
    filterAdminAttendanceByCohort(rows, 'Mar 2024').map(row => row.id),
    ['ai', 'data'],
  )

  assert.deepEqual(filterAdminAttendanceByCohort(rows).map(row => row.id), [
    'ai', 'data', 'software',
  ])
})

test('cohort options are unique, non-empty, and naturally sorted', () => {
  const rows = [
    { cohort: 'Mar 2024' },
    { cohort: 'Sep 2023' },
    { cohort: 'Mar 2024' },
    { cohort: '' },
    { cohort: null },
  ]

  assert.deepEqual(
    getAdminAttendanceCohortOptions(rows),
    ['Sep 2023', 'Mar 2024'],
  )
})

test('cohort names and unknown cohort IDs are not guessed or excluded', () => {
  assert.equal(getAdminAttendanceCohortCategory('Mar 2023'), null)
  assert.equal(getAdminAttendanceCohortCategory('Feb 21'), null)
  assert.equal(getAdminAttendanceCohortCategory(activeId), null)
})
