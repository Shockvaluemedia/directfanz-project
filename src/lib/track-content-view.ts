const tracked = new Set<string>();

/** Counts one view of an item per page load, however often it is paused and resumed. */
export function trackContentView(contentId: string): void {
  if (tracked.has(contentId)) return;
  tracked.add(contentId);
  fetch('/api/analytics/content', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contentId }),
  })
    .then(response => {
      // Not counted, so the next play may try again.
      if (!response.ok) tracked.delete(contentId);
    })
    .catch(() => {
      // A view that could not be counted must not disturb playback.
      tracked.delete(contentId);
    });
}
