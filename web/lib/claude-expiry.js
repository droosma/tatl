const DAY_MS = 24 * 60 * 60 * 1000;

/** True when the token expires in less than 30 days (or is already expired). */
export function expiresSoon(expiresAbout, now = new Date()) {
  return new Date(expiresAbout).getTime() - now.getTime() < 30 * DAY_MS;
}
