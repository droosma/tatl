const FINAL = ['Done', 'Failed'];
const SETTINGS = { label: 'Open Settings', href: '/settings.html' };

const REASONS = {
  'speech-not-configured': { text: 'No Azure Speech connection is set up.', action: SETTINGS },
  'speech-auth': { text: 'The Speech key was rejected. Check the key and the endpoint.', action: SETTINGS },
  'speech-unavailable': { text: 'Azure Speech is not available now. Try again later.' },
  'speech-truncated': { text: 'The transcript ends before the audio does. Accept it as it is, or transcribe again.' },
  'speech-empty': { text: 'Azure Speech found no speech. Check the audio and the locales.' },
  'ffmpeg-missing': { text: 'The server cannot find ffmpeg. Ask the server owner to install it.' },
  'ffmpeg-failed': { text: 'ffmpeg could not convert the audio. The file may be damaged.' },
  'original-missing': { text: 'The uploaded file is missing. Upload the recording again.' },
  'claude-not-configured': { text: 'No Claude token is set up.', action: SETTINGS },
  'claude-auth': { text: 'The Claude token was rejected or has expired. Save a new token.', action: SETTINGS },
  'claude-quota': { text: 'The Claude usage limit is reached. Tatl tries again in about an hour.' },
  'claude-missing': { text: 'The server cannot find the Claude Code CLI. Ask the server owner to install it.' },
  'claude-unavailable': { text: 'Claude did not answer in time. Try again later.' },
  'claude-failed': { text: 'Claude could not correct the transcript. Try again. The server log has details.' },
  internal: { text: 'An unexpected error stopped the job. Try again. The server log has details.' },
};

export function reasonView(code) {
  return REASONS[code] ?? { text: 'The job failed for an unknown reason. Try again.' };
}

/** Text for a failed load of one recording: not signed in, not found or other. */
export function loadError(status) {
  if (status === 401) return 'You are not signed in. Sign in on the home page first.';
  if (status === 404) return 'Recording not found.';
  return `The recording did not load (HTTP ${status}). Try again later.`;
}

export function viewModel(recording) {
  const failed = recording.state === 'Failed';
  const truncated = failed && recording.failureReason === 'speech-truncated';
  const blocked = recording.state === 'BlockedAuth' || recording.state === 'BlockedQuota';
  const reason = failed || blocked ? { ...reasonView(recording.failureReason) } : null;
  if (truncated && typeof recording.failureDetail === 'number') {
    reason.text = `Speech covers ${Math.round(recording.failureDetail * 100)}% of the recording. ${reason.text}`;
  }
  return {
    label: recording.state,
    reason,
    showRetry: failed || recording.transcriptOutdated === true,
    retryLabel: truncated || recording.transcriptOutdated === true ? 'Transcribe again' : 'Retry',
    // The Speech response is stored, so a retry pays Azure again.
    retryConfirm: truncated ? 'This calls Azure again. Continue?' : null,
    showAccept: truncated,
    showDownload: recording.state === 'Done',
    poll: !FINAL.includes(recording.state),
  };
}
