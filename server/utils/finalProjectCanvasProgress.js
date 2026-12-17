import {
  findCanvasUsersByEmail,
  getCanvasUserProfile,
  listStudentCourseSubmissions,
  listUserEnrollments,
} from '~/server/utils/canvasApi'
import {
  hasActiveStudentEnrollment,
} from '~/server/utils/canvasStudentFeedbackPolicy'
import {
  calculateCanvasMilestoneProgress,
  normalizeCanvasProgressEmail,
} from '~/server/utils/finalProjectCanvasProgressPolicy'

const now = () => new Date().toISOString()

async function writeStatus(service, studentId, values) {
  const { error } = await service
    .from('final_project_canvas_sync_status')
    .upsert({
      sis_student_id: studentId,
      ...values,
      updated_at: now(),
    }, { onConflict: 'sis_student_id' })

  if (error) throw error
}

async function getEnabledBachelorCourseIds(service) {
  const { data: courses, error } = await service
    .from('canvas_assessment_courses')
    .select('canvas_course_id')
    .eq('scope', 'canvas_bachelor')
    .eq('is_enabled', true)

  if (error) throw error

  return [...new Set((courses || [])
    .map(row => Number(row.canvas_course_id))
    .filter(id => Number.isSafeInteger(id) && id > 0))]
}

async function getBachelorMilestones(service, courseIds = null) {
  const enabledCourseIds = courseIds || await getEnabledBachelorCourseIds(service)
  if (!enabledCourseIds.length) return []

  const { data, error } = await service
    .from('final_project_canvas_milestones')
    .select('canvas_course_id, canvas_assignment_id, assignment_name')
    .eq('scope', 'canvas_bachelor')
    .eq('is_enabled', true)
    .in('canvas_course_id', enabledCourseIds)

  if (error) throw error

  const enabled = new Set(enabledCourseIds)
  return (data || []).filter(row =>
    enabled.has(Number(row.canvas_course_id)) &&
    Number.isSafeInteger(Number(row.canvas_assignment_id)) &&
    Number(row.canvas_assignment_id) > 0,
  )
}

async function markManualReview(service, studentId, reason) {
  await writeStatus(service, studentId, {
    status: 'manual_review',
    last_attempt_at: now(),
    last_error: reason,
  })
  return { status: 'manual_review', reason }
}

async function resolveCanvasIdentity(service, student) {
  const studentId = student.id
  const sisEmail = normalizeCanvasProgressEmail(student.email)

  if (!sisEmail) {
    return markManualReview(service, studentId, 'SIS student email is missing.')
  }

  const courseIds = await getEnabledBachelorCourseIds(service)
  const milestones = await getBachelorMilestones(service, courseIds)

  if (!courseIds.length) {
    await writeStatus(service, studentId, {
      status: 'unconfigured',
      last_attempt_at: now(),
      last_error: 'No enabled Bachelor Canvas assessment courses are configured.',
    })
    return { status: 'unconfigured' }
  }

  const { data: existingBySis, error: sisLinkError } = await service
    .from('canvas_student_identity_links')
    .select('canvas_student_id, verified_email, verification_method')
    .eq('sis_student_id', studentId)
    .maybeSingle()

  if (sisLinkError) throw sisLinkError

  if (existingBySis) {
    if (
      normalizeCanvasProgressEmail(existingBySis.verified_email) !== sisEmail ||
      existingBySis.verification_method !== 'canvas_primary_email'
    ) {
      return markManualReview(
        service,
        studentId,
        'Existing Canvas identity link does not have a matching verified SIS email and canvas_primary_email verification.',
      )
    }

    const { data: canvasStudent, error: canvasStudentError } = await service
      .from('canvas_students')
      .select('id, canvas_user_id')
      .eq('id', existingBySis.canvas_student_id)
      .maybeSingle()

    if (canvasStudentError) throw canvasStudentError
    if (!canvasStudent) {
      return markManualReview(service, studentId, 'Existing Canvas identity link has no Canvas student record.')
    }

    const profile = await getCanvasUserProfile(canvasStudent.canvas_user_id)
    if (normalizeCanvasProgressEmail(profile?.primary_email) !== sisEmail) {
      return markManualReview(service, studentId, 'Existing Canvas identity no longer matches the SIS email.')
    }

    const enrollments = await listUserEnrollments(canvasStudent.canvas_user_id)
    const enrolled = courseIds.some(courseId =>
      hasActiveStudentEnrollment(enrollments, courseId),
    )

    if (!enrolled) {
      return markManualReview(service, studentId, 'Linked Canvas user has no active StudentEnrollment in a configured Bachelor assessment course.')
    }

    return {
      status: 'linked',
      canvasStudentId: canvasStudent.id,
      canvasUserId: canvasStudent.canvas_user_id,
      milestones,
    }
  }

  const search = await findCanvasUsersByEmail(sisEmail)
  if (search.possiblyTruncated || search.users.length !== 1) {
    return markManualReview(
      service,
      studentId,
      search.possiblyTruncated
        ? 'Canvas returned a full candidate page; exact identity is ambiguous.'
        : search.users.length === 0
          ? 'No exact Canvas email/login match was found.'
          : 'Multiple exact Canvas email/login matches were found.',
    )
  }

  const candidate = search.users[0]
  const canvasUserId = Number(candidate.id)
  if (!Number.isSafeInteger(canvasUserId) || canvasUserId <= 0) {
    return markManualReview(service, studentId, 'Canvas returned an invalid user ID.')
  }

  const profile = await getCanvasUserProfile(canvasUserId)
  if (normalizeCanvasProgressEmail(profile?.primary_email) !== sisEmail) {
    return markManualReview(service, studentId, 'Canvas live profile primary email does not exactly match the SIS email.')
  }

  const enrollments = await listUserEnrollments(canvasUserId)
  const enrolled = courseIds.some(courseId =>
    hasActiveStudentEnrollment(enrollments, courseId),
  )

  if (!enrolled) {
    return markManualReview(service, studentId, 'Canvas user has no active StudentEnrollment in a configured Bachelor assessment course.')
  }

  const { data: canvasStudent, error: upsertStudentError } = await service
    .from('canvas_students')
    .upsert({
      canvas_user_id: canvasUserId,
      name: profile.name || candidate.name || null,
      email: profile.primary_email,
      synced_at: now(),
    }, { onConflict: 'canvas_user_id' })
    .select('id, canvas_user_id')
    .single()

  if (upsertStudentError) throw upsertStudentError

  const { data: existingCanvasLink, error: canvasLinkError } = await service
    .from('canvas_student_identity_links')
    .select('sis_student_id, canvas_student_id')
    .eq('canvas_student_id', canvasStudent.id)
    .maybeSingle()

  if (canvasLinkError) throw canvasLinkError

  if (existingCanvasLink && existingCanvasLink.sis_student_id !== studentId) {
    return markManualReview(service, studentId, 'Canvas identity is already linked to another SIS student.')
  }

  const { error: insertLinkError } = await service
    .from('canvas_student_identity_links')
    .insert({
      sis_student_id: studentId,
      canvas_student_id: canvasStudent.id,
      verified_email: sisEmail,
      verification_method: 'canvas_primary_email',
    })

  if (insertLinkError) {
    // A concurrent onboarding request may have created the same pair.
    const { data: concurrentLink, error: rereadError } = await service
      .from('canvas_student_identity_links')
      .select('sis_student_id, canvas_student_id')
      .eq('sis_student_id', studentId)
      .maybeSingle()

    if (rereadError) throw rereadError
    if (
      concurrentLink?.sis_student_id !== studentId ||
      concurrentLink?.canvas_student_id !== canvasStudent.id
    ) {
      return markManualReview(service, studentId, 'Canvas identity link conflicts with an existing SIS or Canvas link.')
    }
  }

  return {
    status: 'linked',
    canvasStudentId: canvasStudent.id,
    canvasUserId,
    milestones,
  }
}

export async function syncFinalProjectCanvasStudent(service, studentId) {
  const { data: student, error: studentError } = await service
    .from('students')
    .select('id, email')
    .eq('id', studentId)
    .maybeSingle()

  if (studentError) throw studentError
  if (!student) throw new Error('SIS student record was not found.')

  await writeStatus(service, studentId, {
    status: 'pending',
    last_attempt_at: now(),
    last_error: null,
  })

  try {
    const identity = await resolveCanvasIdentity(service, student)
    if (identity.status !== 'linked') return identity

    const milestones = identity.milestones || await getBachelorMilestones(service)
    if (!milestones.length) {
      await writeStatus(service, studentId, {
        status: 'unconfigured',
        last_attempt_at: now(),
        last_error: 'No enabled Bachelor Canvas assessment milestones are configured.',
      })
      return { status: 'unconfigured' }
    }

    const byCourse = new Map()
    for (const milestone of milestones) {
      const courseId = Number(milestone.canvas_course_id)
      const assignmentId = Number(milestone.canvas_assignment_id)
      if (!byCourse.has(courseId)) byCourse.set(courseId, new Set())
      byCourse.get(courseId).add(assignmentId)
    }

    const freshRows = []
    for (const [courseId, assignmentSet] of byCourse) {
      const assignmentIds = [...assignmentSet]
      const submissions = await listStudentCourseSubmissions(
        courseId,
        identity.canvasUserId,
        assignmentIds,
      )

      for (const submission of submissions) {
        const returnedUserId = Number(submission.user_id ?? submission.user?.id)
        const assignmentId = Number(submission.assignment_id)
        if (
          returnedUserId !== Number(identity.canvasUserId) ||
          !assignmentSet.has(assignmentId)
        ) continue

        freshRows.push({
          canvas_course_id: courseId,
          canvas_assignment_id: assignmentId,
          canvas_student_id: identity.canvasStudentId,
          submission_type: submission.submission_type || null,
          submitted_at: submission.submitted_at || null,
          late: Boolean(submission.late),
          seconds_late: Number(submission.seconds_late || 0),
          missing: Boolean(submission.missing),
          workflow_state: submission.workflow_state || null,
          attempt: submission.attempt ?? null,
          score: submission.score ?? null,
          grade: submission.grade == null ? null : String(submission.grade),
          graded_at: submission.graded_at || null,
          excused: Boolean(submission.excused),
          preview_url: submission.preview_url || null,
          synced_at: now(),
        })
      }
    }

    // All Canvas requests have succeeded. Replace this student's configured
    // milestone cache in one database transaction so a failed insert cannot
    // leave the previous cache partially deleted.
    const configuredMilestones = [...byCourse.entries()].flatMap(
      ([courseId, assignmentSet]) => [...assignmentSet].map(assignmentId => ({
        course_id: courseId,
        assignment_id: assignmentId,
      })),
    )

    const { error: replaceError } = await service.rpc(
      'replace_final_project_canvas_submissions',
      {
        p_canvas_student_id: identity.canvasStudentId,
        p_milestones: configuredMilestones,
        p_rows: freshRows,
      },
    )
    if (replaceError) throw replaceError

    await writeStatus(service, studentId, {
      status: 'linked',
      last_attempt_at: now(),
      last_successful_sync_at: now(),
      last_error: null,
    })

    return { status: 'linked', synced: true }
  } catch (error) {
    console.error('Final Project Canvas progress sync failed:', {
      studentId,
      message: error?.message,
    })

    await writeStatus(service, studentId, {
      status: 'sync_error',
      last_attempt_at: now(),
      last_error: String(error?.message || 'Canvas sync failed').slice(0, 1000),
    }).catch(statusError => {
      console.error('Unable to record Canvas progress sync failure:', statusError)
    })

    return { status: 'sync_error', error: error?.message || 'Canvas sync failed' }
  }
}

export async function getFinalProjectCanvasProgress(service, studentId) {
  const [identityResult, statusResult, milestoneResult] = await Promise.all([
    service.from('canvas_student_identity_links')
      .select('canvas_student_id')
      .eq('sis_student_id', studentId)
      .maybeSingle(),
    service.from('final_project_canvas_sync_status')
      .select('status, last_attempt_at, last_successful_sync_at, last_error')
      .eq('sis_student_id', studentId)
      .maybeSingle(),
    getBachelorMilestones(service),
  ])

  if (identityResult.error) throw identityResult.error
  if (statusResult.error) throw statusResult.error

  const status = statusResult.data
  if (!milestoneResult.length) {
    return {
      status: 'unconfigured',
      linked: Boolean(identityResult.data),
      configured: false,
      required: 0,
      submitted: 0,
      percentage: null,
      milestones: [],
      last_successful_sync_at: status?.last_successful_sync_at || null,
      last_error: null,
      stale: false,
    }
  }

  if (!identityResult.data) {
    return {
      status: status?.status || 'pending',
      linked: false,
      configured: true,
      required: milestoneResult.length,
      submitted: 0,
      percentage: null,
      milestones: [],
      last_successful_sync_at: status?.last_successful_sync_at || null,
      last_error: status?.last_error || null,
      stale: Boolean(status?.last_error),
    }
  }

  const grouped = new Map()
  for (const milestone of milestoneResult) {
    const courseId = Number(milestone.canvas_course_id)
    if (!grouped.has(courseId)) grouped.set(courseId, [])
    grouped.get(courseId).push(Number(milestone.canvas_assignment_id))
  }

  const cached = []
  for (const [courseId, assignmentIds] of grouped) {
    const { data, error } = await service
      .from('canvas_submissions')
      .select('canvas_course_id, canvas_assignment_id, submitted_at')
      .eq('canvas_student_id', identityResult.data.canvas_student_id)
      .eq('canvas_course_id', courseId)
      .in('canvas_assignment_id', [...new Set(assignmentIds)])

    if (error) throw error
    cached.push(...(data || []))
  }

  const progress = calculateCanvasMilestoneProgress(milestoneResult, cached)
  const lastSync = status?.last_successful_sync_at || null
  const lastSyncTime = lastSync ? Date.parse(lastSync) : NaN
  const stale = !Number.isFinite(lastSyncTime) ||
    Date.now() - lastSyncTime > 24 * 60 * 60 * 1000 ||
    status?.status === 'sync_error'

  return {
    status: status?.status || 'linked',
    linked: true,
    ...progress,
    last_successful_sync_at: lastSync,
    last_error: status?.last_error || null,
    stale,
  }
}
