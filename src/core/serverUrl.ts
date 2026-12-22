/** Only a plain https origin (or this computer, for trying it out) is accepted, so a bad build setting can't point requests anywhere odd. */
export const parseServerUrl = (raw: unknown) => {
  const s = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  return /^(https:\/\/[a-z0-9.-]+|http:\/\/(localhost|127\.0\.0\.1))(:\d+)?$/i.test(s) ? s : '';
};
