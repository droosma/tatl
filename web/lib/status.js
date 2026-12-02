const FINAL = ['Done', 'Failed'];

export function viewModel(recording) {
  const failed = recording.state === 'Failed';
  return {
    label: failed && recording.failureReason ? `${recording.state}: ${recording.failureReason}` : recording.state,
    showRetry: failed,
    showDownload: recording.state === 'Done',
    poll: !FINAL.includes(recording.state),
  };
}
