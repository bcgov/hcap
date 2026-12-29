// Shared MongoDB connection settings for application logging.
// Used by the winston transport (logger.ts) and the TTL index maintenance (mongo-log-ttl.ts).

export const LOG_COLLECTION = 'log';

const DEFAULT_LOG_TTL_DAYS = 90; // ~3 months
const SECONDS_PER_DAY = 60 * 60 * 24;

export const getMongoHost = (): string | undefined => process.env.MONGO_HOST;

export const getMongoDbName = (): string => process.env.MONGO_DB || 'logs';

export const getMongoUri = (): string => {
  const dbServer = process.env.MONGO_HOST;
  const dbPort = process.env.MONGO_PORT || '27017';
  const dbUser = process.env.MONGO_USER;
  const dbPassword = process.env.MONGO_PASSWORD;
  const queryParams =
    typeof process.env.MONGO_REPLICA === 'undefined'
      ? ''
      : `replicaSet=${process.env.MONGO_REPLICA}`;
  return `mongodb://${dbUser}:${dbPassword}@${dbServer}:${dbPort}/${getMongoDbName()}?${queryParams}`;
};

/**
 * Parses MONGO_LOG_TTL_DAYS into a TTL in seconds.
 * - unset or invalid: 90 days (~3 months)
 * - "0": TTL disabled (returns 0)
 */
export const parseLogTtlSeconds = (rawDays: string | undefined): number => {
  if (rawDays === undefined || rawDays.trim() === '') {
    return DEFAULT_LOG_TTL_DAYS * SECONDS_PER_DAY;
  }
  const days = Number(rawDays);
  if (!Number.isFinite(days) || days < 0) {
    return DEFAULT_LOG_TTL_DAYS * SECONDS_PER_DAY;
  }
  return Math.round(days * SECONDS_PER_DAY);
};

export const getLogTtlSeconds = (): number => parseLogTtlSeconds(process.env.MONGO_LOG_TTL_DAYS);
