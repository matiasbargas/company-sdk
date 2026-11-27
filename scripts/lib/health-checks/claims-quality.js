'use strict';

/**
 * health-checks/claims-quality.js — check 14 of sdk-health (moved out of health.js per the
 * refactor watch: each new check gets its own module). Layer B quality: citations resolve,
 * claims re-confirmed after their sources moved on, supersede/retire links exist and never cycle.
 */

const { claimsQuality } = require('../claims-quality');
const { readLimits } = require('../limits');

function claimsQualityCheck(projectDir) {
  const q = claimsQuality(projectDir, readLimits(projectDir));
  return { issues: q.issues, notices: q.notices };
}

module.exports = { claimsQualityCheck };
