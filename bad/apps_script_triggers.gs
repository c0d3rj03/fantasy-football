/**
 * BaD: Google Apps Script trigger (copy of the code that runs in Apps Script as BaD.gs).
 * No secrets in this file. It reads the same Script properties as the PBR and Ultimate files:
 *   GITHUB_PAT    fine-grained token for c0d3rj03/fantasy-football with "Contents: Read and write"
 *   GITHUB_OWNER  c0d3rj03
 *   GITHUB_REPO   fantasy-football
 *
 * Lives in the "FFL Triggers" project next to Ultimate.gs and PBR.gs; every name here is
 * bad-prefixed so nothing clashes.
 *
 * Setup: run installBadDailyPulseTrigger() once and approve the permissions.
 *
 * Every day at about 3:00 AM Pacific:
 *   bad-pulse-trigger -> bad_pulse.yml: rebuild the Owner Pulse (bad/pulse_data.json, pulse.html).
 *   On Saturday and Sunday it can also post the lineup watch to #general (repo variable BAD_PULSE_SLACK).
 * Reruns are safe, so badPulseRun() can also be run by hand.
 */

const BAD_TZ = 'America/Los_Angeles';
const BAD_PULSE_HOUR = 3; // fires somewhere within 3:00-4:00 AM Pacific (6-7 AM Eastern)

/** Run once by hand. Replaces any earlier BaD pulse trigger so there is exactly one. */
function installBadDailyPulseTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'badPulseRun')
    .forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('badPulseRun')
    .timeBased()
    .everyDays(1)
    .atHour(BAD_PULSE_HOUR)
    .inTimezone(BAD_TZ)
    .create();
  Logger.log(`Installed daily ${BAD_PULSE_HOUR} AM Pacific trigger for badPulseRun.`);
}

/** Called by the daily trigger. Safe to run by hand too. Read-only on MFL. */
function badPulseRun() {
  badDispatchRepositoryEvent('bad-pulse-trigger', {});
}

/** Sends a repository_dispatch event. Event types are league-prefixed so they never start another league's workflows. */
function badDispatchRepositoryEvent(eventType, clientPayload) {
  const props = PropertiesService.getScriptProperties();
  const pat = props.getProperty('GITHUB_PAT');
  const owner = props.getProperty('GITHUB_OWNER');
  const repo = props.getProperty('GITHUB_REPO');
  if (!pat || !owner || !repo) {
    throw new Error('Missing script property: GITHUB_PAT, GITHUB_OWNER, and GITHUB_REPO are required.');
  }
  const response = UrlFetchApp.fetch(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
    method: 'post',
    headers: {
      'Authorization': `Bearer ${pat}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GoogleAppsScript-BadTrigger'
    },
    contentType: 'application/json',
    payload: JSON.stringify({ event_type: eventType, client_payload: clientPayload || {} }),
    muteHttpExceptions: true
  });
  const status = response.getResponseCode();
  if (status === 204) {
    Logger.log(`Dispatched ${eventType}.`);
  } else {
    // Throwing makes Apps Script email the failure to the script owner.
    throw new Error(`Dispatch ${eventType} failed (${status}): ${response.getContentText()}`);
  }
}
