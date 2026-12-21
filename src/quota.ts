import { UserError } from './errors.ts';

/** GitHub's hourly limit, as its answers say it. */
export interface Quota {
  limit: number;
  remaining: number;
  /** When `remaining` is `limit` again, in milliseconds since 1970. */
  resetAt: number;
}

/** The share of the limit a large sync leaves alone: every tool someone uses GitHub with shares it. */
const RESERVED_SHARE = 0.2;
/** A sync this small goes on when little is left: holding it back would save nothing. */
const SMALL_SYNC = 50;

const README = 'https://github.com/marckraw/usedby#leaving-organizations-out';

export const readQuota = (headers: Headers): Quota | null => {
  const read = (name: string): number => Number(headers.get(`x-ratelimit-${name}`) ?? Number.NaN);
  const quota = {
    limit: read('limit'),
    remaining: read('remaining'),
    resetAt: read('reset') * 1000,
  };
  return Object.values(quota).every(Number.isFinite) ? quota : null;
};

/**
 * Stops a sync that would leave GitHub unusable for the rest of the hour: the limit is the
 * account's, so `gh`, editors and scripts stop working with it. `force` uses what is kept for them,
 * but nobody can use more than there is.
 */
export const checkQuota = ({
  force,
  needed,
  now,
  quota,
}: {
  force: boolean;
  /** Requests the sync has yet to make. */
  needed: number;
  now: Date;
  quota: Quota | null;
}): void => {
  if (quota === null) {
    return;
  }
  const { limit, remaining, resetAt } = quota;
  const reserved = limit * RESERVED_SHARE;
  const isEnough = needed <= remaining;
  if (isEnough && (force || needed <= SMALL_SYNC || needed <= remaining - reserved)) {
    return;
  }

  const options: Array<string> = [];
  const minutes = Math.max(1, Math.ceil((resetAt - now.getTime()) / 60_000));
  const wait = `in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  if (needed <= limit - reserved || (force && needed <= limit)) {
    options.push(`Try again ${wait}.`);
  } else if (!isEnough && needed <= limit) {
    // Even a full hour is too little without --force.
    options.push(`Use "usedby sync --force" ${wait}.`);
  }
  if (isEnough) {
    options.push('Use "usedby sync --force" to sync now anyway.');
  }
  options.push(`Or leave organizations out with "ignoreOrgs": ${README}`);
  throw new UserError(
    [
      `this sync has to read ${needed} repositories, one request each. GitHub has ${remaining} of ${limit} requests left for you this hour, shared by everything that uses your account.`,
      ...options,
    ].join('\n'),
  );
};
