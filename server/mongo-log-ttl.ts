import { MongoClient } from 'mongodb';
import logger from './logger';
import {
  LOG_COLLECTION,
  getLogTtlSeconds,
  getMongoDbName,
  getMongoHost,
  getMongoUri,
} from './mongo-config';

// Same name and key that winston-mongodb uses for its own timestamp index.
export const TTL_INDEX_NAME = 'timestamp_1';
const TTL_INDEX_KEY = { timestamp: -1 } as const;

// MongoDB server error codes
const NAMESPACE_NOT_FOUND = 26;
const INDEX_NOT_FOUND = 27;

export interface IndexInfo {
  name?: string;
  key?: Record<string, unknown>;
  expireAfterSeconds?: number;
}

export type TtlIndexPlan =
  | { action: 'none' }
  | { action: 'create' }
  | { action: 'recreate'; dropName: string };

const isTimestampIndex = (index: IndexInfo): boolean => {
  const keys = Object.keys(index.key || {});
  return index.name === TTL_INDEX_NAME || (keys.length === 1 && keys[0] === 'timestamp');
};

/**
 * Decides what is needed so that the log collection has a timestamp index
 * expiring after `ttlSeconds`. Pure function so it can be unit tested.
 *
 * MongoDB 4.4 cannot convert a non-TTL index to a TTL index in place, so a
 * mismatch is resolved by dropping and recreating the index.
 */
export const planTtlIndex = (indexes: IndexInfo[], ttlSeconds: number): TtlIndexPlan => {
  const existing = indexes.find(isTimestampIndex);
  if (!existing) {
    return { action: 'create' };
  }
  if (existing.expireAfterSeconds === ttlSeconds) {
    return { action: 'none' };
  }
  return { action: 'recreate', dropName: existing.name as string };
};

const errorCode = (err: unknown): number | undefined => (err as { code?: number })?.code;

/**
 * Makes sure the log collection's timestamp index expires documents after the
 * configured TTL (MONGO_LOG_TTL_DAYS, default 90). Idempotent and safe to run
 * from several server replicas at once. Never throws: a failure is logged and the
 * application keeps starting.
 *
 * winston-mongodb only applies `expireAfterSeconds` when it creates the collection,
 * so this is what updates an already existing collection on deploy.
 */
export const ensureLogTtlIndex = async (): Promise<void> => {
  const ttlSeconds = getLogTtlSeconds();
  if (!getMongoHost() || process.env.NODE_ENV === 'test' || ttlSeconds <= 0) {
    return;
  }

  const client = new MongoClient(getMongoUri(), { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const collection = client.db(getMongoDbName()).collection(LOG_COLLECTION);

    let indexes: IndexInfo[] = [];
    try {
      indexes = (await collection.indexes()) as IndexInfo[];
    } catch (err) {
      // Collection does not exist yet (nothing has been logged); createIndex will create it.
      if (errorCode(err) !== NAMESPACE_NOT_FOUND) throw err;
    }

    const plan = planTtlIndex(indexes, ttlSeconds);
    if (plan.action === 'none') {
      return;
    }

    if (plan.action === 'recreate') {
      try {
        await collection.dropIndex(plan.dropName);
      } catch (err) {
        // Another replica may have dropped it already.
        if (errorCode(err) !== INDEX_NOT_FOUND) throw err;
      }
    }

    await collection.createIndex(TTL_INDEX_KEY, {
      name: TTL_INDEX_NAME,
      expireAfterSeconds: ttlSeconds,
      background: true,
    });
    logger.info(
      `Mongo log TTL index ${plan.action === 'create' ? 'created' : 'updated'}: ` +
        `${LOG_COLLECTION}.${TTL_INDEX_NAME} expires after ${ttlSeconds}s`,
    );
  } catch (err) {
    logger.error('Failed to ensure Mongo log TTL index', err);
  } finally {
    await client.close().catch(() => undefined);
  }
};
