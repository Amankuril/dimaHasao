import { propertyService } from '../services/apiService';

/*
 * apiService rejects with the server's error body, or with a bare string when no
 * JSON came back (timeout, dropped connection, a proxy's HTML error page). Screens
 * read `e?.message`, which a string doesn't have, so every transport failure
 * surfaced as the same "Failed to load property details" with no hint why.
 */
export function loadErrorText(e, fallback) {
  const reason = typeof e === 'string' ? e : e?.message;
  if (!reason || /network error|timed out|timeout|cancelled/i.test(reason) || /^\s*</.test(reason)) {
    return 'Could not reach the server. Check your connection and try again.';
  }
  return reason || fallback;
}

/** Property details with one retry when the first attempt fails before the server answers. */
export function getPropertyDetailsWithRetry(id) {
  return propertyService.getDetails(id).catch((first) => {
    if (typeof first === 'string') return propertyService.getDetails(id);
    throw first;
  });
}
