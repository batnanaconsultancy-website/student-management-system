import test from 'node:test'
import assert from 'node:assert/strict'
import {
  filterAdminAttendanceDisplayRows,
  getAdminAttendanceCohortCategory,
  isAdminAttendanceSummaryEligible,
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

test('summary eligibility always excludes both categories, independent of visibility', () => {
  const rows = [
    { cohort_id: graduatedId },
    { cohort_id: fypId },
    { cohort_id: activeId },
  ]

  for (const options of [
    {},
    { hideGraduated: false },
    { hideFinalYearProject: false },
    { hideGraduated: false, hideFinalYearProject: false },
  ]) {
    filterAdminAttendanceDisplayRows(rows, options)

    assert.deepEqual(
      rows.filter(isAdminAttendanceSummaryEligible).map(row => row.cohort_id),
      [activeId],
    )
  }
})

test('cohort names and unknown cohort IDs are not guessed or excluded', () => {
  assert.equal(getAdminAttendanceCohortCategory('Mar 2023'), null)
  assert.equal(getAdminAttendanceCohortCategory('Feb 21'), null)
  assert.equal(getAdminAttendanceCohortCategory(activeId), null)
})
