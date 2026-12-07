function canonicalCriteria(rubric, rawResponse) {
  const feedback = Array.isArray(rawResponse?.criterion_feedback)
    ? rawResponse.criterion_feedback
    : []
  const feedbackById = new Map(
    feedback.map(item => [String(item?.criterion_id ?? ''), item]),
  )

  if (Array.isArray(rubric) && rubric.length) {
    return rubric.map((item, index) => {
      const ratings = Array.isArray(item.ratings) ? item.ratings : []
      const ratingMaximum = ratings.reduce((maximum, rating) => {
        const points = Number(rating.points)
        return Number.isFinite(points) ? Math.max(maximum, points) : maximum
      }, 0)
      const declared = Number(item.points)
      const maximum = ratingMaximum > 0 ? ratingMaximum : declared
      const id = String(item.id ?? index + 1)
      const scored = feedbackById.get(id)

      return {
        criterion_id: id,
        criterion_name: String(item.description || item.long_description || `Criterion ${index + 1}`),
        description: String(item.long_description || item.description || ''),
        max_score: maximum,
        score: scored ? Number(scored.score) : 0,
        evidence: String(scored?.evidence || ''),
        feedback: String(scored?.feedback || ''),
        ratings: ratings.map(rating => ({
          id: String(rating.id ?? ''),
          description: String(rating.description || ''),
          points: Number(rating.points),
        })).filter(rating => Number.isFinite(rating.points)),
      }
    })
  }

  const generated = rawResponse?.generated_criteria
  if (!Array.isArray(generated) || !generated.length) {
    throw new Error('No Canvas or AI-generated criteria are available for this review.')
  }

  return generated.map((item, index) => {
    const id = String(item.criterion_id ?? '')
    const scored = feedbackById.get(id)
    return {
      criterion_id: id || String(index + 1),
      criterion_name: String(item.criterion_name || `Criterion ${index + 1}`),
      description: String(item.description || ''),
      max_score: Number(item.max_score),
      score: scored ? Number(scored.score) : 0,
      evidence: String(scored?.evidence || ''),
      feedback: String(scored?.feedback || ''),
      ratings: [],
    }
  })
}

export function buildCanvasExaminerCriteria(rubric, rawResponse, savedCriteria = null) {
  const base = canonicalCriteria(rubric, rawResponse)
  if (!Array.isArray(savedCriteria) || !savedCriteria.length) return base

  const savedById = new Map(
    savedCriteria.map(item => [String(item?.criterion_id ?? ''), item]),
  )

  return base.map(item => {
    const saved = savedById.get(item.criterion_id)
    if (!saved) return item
    return {
      ...item,
      criterion_name: String(saved.criterion_name ?? item.criterion_name),
      description: String(saved.description ?? item.description),
      max_score: Number(saved.max_score ?? item.max_score),
      score: Number(saved.score ?? item.score),
      evidence: String(saved.evidence ?? item.evidence),
      feedback: String(saved.feedback ?? item.feedback),
    }
  })
}

export function validateCanvasExaminerCriteria(submitted, rubric, rawResponse, assignmentMaximum) {
  if (!Array.isArray(submitted) || !submitted.length) {
    throw new Error('Examiner criteria are required.')
  }

  const canonical = canonicalCriteria(rubric, rawResponse)
  const canonicalIds = canonical.map(item => item.criterion_id)
  const submittedIds = submitted.map(item => String(item?.criterion_id ?? ''))

  if (
    submitted.length !== canonical.length ||
    new Set(submittedIds).size !== submittedIds.length ||
    canonicalIds.some(id => !submittedIds.includes(id))
  ) {
    throw new Error('Criteria IDs must match the original Canvas or AI-generated criteria. Criteria cannot be added or removed.')
  }

  const canonicalMaximums = canonical.map(item => Number(item.max_score))
  if (
    canonicalIds.some(id => !id.trim()) ||
    new Set(canonicalIds).size !== canonicalIds.length ||
    canonicalMaximums.some(value => !Number.isFinite(value) || value <= 0)
  ) {
    throw new Error('The original Canvas or AI-generated criteria contain invalid IDs or maximum scores. The criteria cannot be reviewed safely.')
  }

  const originalMaximum = canonicalMaximums.reduce((sum, value) => sum + value, 0)
  let editedMaximum = 0
  let awardedTotal = 0

  const validated = canonical.map(original => {
    const item = submitted.find(candidate => String(candidate?.criterion_id ?? '') === original.criterion_id)
    const name = String(item?.criterion_name ?? '').trim()
    const description = String(item?.description ?? '').trim()
    const maximum = Number(item?.max_score)
    const score = Number(item?.score)

    if (!name || name.length > 300) {
      throw new Error(`Criterion ${original.criterion_id} needs a name of 1–300 characters.`)
    }
    if (description.length > 4000) {
      throw new Error(`Criterion ${original.criterion_id} description is too long.`)
    }
    if (!Number.isFinite(maximum) || maximum <= 0) {
      throw new Error(`Criterion ${original.criterion_id} must have a positive maximum score.`)
    }
    if (!Number.isFinite(score) || score < 0 || score > maximum) {
      throw new Error(`Criterion ${original.criterion_id} score must be between 0 and its maximum score.`)
    }

    editedMaximum += maximum
    awardedTotal += score

    return {
      criterion_id: original.criterion_id,
      criterion_name: name,
      description,
      max_score: maximum,
      score,
      evidence: String(item?.evidence ?? '').slice(0, 6000),
      feedback: String(item?.feedback ?? '').slice(0, 6000),
      ratings: original.ratings,
    }
  })

  if (Math.abs(editedMaximum - originalMaximum) > 0.0001) {
    throw new Error(`The total criteria maximum must remain ${originalMaximum} points. Adjust individual criteria without changing the overall allocation.`)
  }

  const maximum = Number(assignmentMaximum)
  if (!Number.isFinite(maximum) || maximum < 0) {
    throw new Error('The Canvas assignment maximum score is unavailable.')
  }
  if (awardedTotal > maximum) {
    throw new Error(`The total criterion score ${awardedTotal} exceeds the Canvas assignment maximum of ${maximum}.`)
  }

  return {
    criteria: validated,
    totalScore: Number(awardedTotal.toFixed(4)),
  }
}
