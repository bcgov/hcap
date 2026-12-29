import { planTtlIndex, TTL_INDEX_NAME } from '../mongo-log-ttl';
import { parseLogTtlSeconds } from '../mongo-config';

const THREE_MONTHS = 90 * 24 * 60 * 60;

describe('parseLogTtlSeconds', () => {
  it('defaults to 90 days when unset or blank', () => {
    expect(parseLogTtlSeconds(undefined)).toBe(THREE_MONTHS);
    expect(parseLogTtlSeconds('')).toBe(THREE_MONTHS);
    expect(parseLogTtlSeconds('  ')).toBe(THREE_MONTHS);
  });

  it('defaults to 90 days when invalid', () => {
    expect(parseLogTtlSeconds('abc')).toBe(THREE_MONTHS);
    expect(parseLogTtlSeconds('-5')).toBe(THREE_MONTHS);
    expect(parseLogTtlSeconds('Infinity')).toBe(THREE_MONTHS);
  });

  it('converts days to seconds', () => {
    expect(parseLogTtlSeconds('30')).toBe(30 * 24 * 60 * 60);
    expect(parseLogTtlSeconds('0.5')).toBe(12 * 60 * 60);
  });

  it('returns 0 to disable the TTL', () => {
    expect(parseLogTtlSeconds('0')).toBe(0);
  });
});

describe('planTtlIndex', () => {
  const idIndex = { name: '_id_', key: { _id: 1 } };

  it('creates the index when there is no timestamp index', () => {
    expect(planTtlIndex([], THREE_MONTHS)).toEqual({ action: 'create' });
    expect(planTtlIndex([idIndex], THREE_MONTHS)).toEqual({ action: 'create' });
  });

  it('does nothing when the TTL already matches', () => {
    const indexes = [
      idIndex,
      { name: TTL_INDEX_NAME, key: { timestamp: -1 }, expireAfterSeconds: THREE_MONTHS },
    ];
    expect(planTtlIndex(indexes, THREE_MONTHS)).toEqual({ action: 'none' });
  });

  it('recreates a non-TTL timestamp index (the existing production state)', () => {
    const indexes = [idIndex, { name: TTL_INDEX_NAME, key: { timestamp: -1 } }];
    expect(planTtlIndex(indexes, THREE_MONTHS)).toEqual({
      action: 'recreate',
      dropName: TTL_INDEX_NAME,
    });
  });

  it('recreates the index when the TTL value changed', () => {
    const indexes = [{ name: TTL_INDEX_NAME, key: { timestamp: -1 }, expireAfterSeconds: 60 }];
    expect(planTtlIndex(indexes, THREE_MONTHS)).toEqual({
      action: 'recreate',
      dropName: TTL_INDEX_NAME,
    });
  });

  it('finds a timestamp index that has a different name', () => {
    const indexes = [{ name: 'custom_ts', key: { timestamp: 1 } }];
    expect(planTtlIndex(indexes, THREE_MONTHS)).toEqual({
      action: 'recreate',
      dropName: 'custom_ts',
    });
  });

  it('ignores compound indexes that merely include timestamp', () => {
    const indexes = [{ name: 'level_1_timestamp_-1', key: { level: 1, timestamp: -1 } }];
    expect(planTtlIndex(indexes, THREE_MONTHS)).toEqual({ action: 'create' });
  });
});

describe('ensureLogTtlIndex', () => {
  const originalEnv = process.env;

  const loadWithMongo = (collection: Record<string, jest.Mock>) => {
    const close = jest.fn().mockResolvedValue(undefined);
    const MongoClient = jest.fn().mockImplementation(() => ({
      connect: jest.fn().mockResolvedValue(undefined),
      db: () => ({ collection: () => collection }),
      close,
    }));
    jest.resetModules();
    jest.doMock('mongodb', () => ({ MongoClient }));
    jest.doMock('../logger', () => ({
      __esModule: true,
      default: { info: jest.fn(), error: jest.fn() },
    }));
    // eslint-disable-next-line global-require
    return { ensureLogTtlIndex: require('../mongo-log-ttl').ensureLogTtlIndex, MongoClient, close };
  };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      MONGO_HOST: 'mongo',
      MONGO_USER: 'u',
      MONGO_PASSWORD: 'p',
      MONGO_DB: 'hcap',
    };
    delete process.env.MONGO_LOG_TTL_DAYS;
  });

  afterEach(() => {
    process.env = originalEnv;
    jest.dontMock('mongodb');
    jest.dontMock('../logger');
  });

  it('drops the non-TTL index and recreates it with the TTL', async () => {
    const collection = {
      indexes: jest.fn().mockResolvedValue([{ name: 'timestamp_1', key: { timestamp: -1 } }]),
      dropIndex: jest.fn().mockResolvedValue({}),
      createIndex: jest.fn().mockResolvedValue('timestamp_1'),
    };
    const { ensureLogTtlIndex, close } = loadWithMongo(collection);

    await ensureLogTtlIndex();

    expect(collection.dropIndex).toHaveBeenCalledWith('timestamp_1');
    expect(collection.createIndex).toHaveBeenCalledWith(
      { timestamp: -1 },
      { name: 'timestamp_1', expireAfterSeconds: THREE_MONTHS, background: true },
    );
    expect(close).toHaveBeenCalled();
  });

  it('does not touch the collection when the TTL already matches', async () => {
    const collection = {
      indexes: jest
        .fn()
        .mockResolvedValue([
          { name: 'timestamp_1', key: { timestamp: -1 }, expireAfterSeconds: THREE_MONTHS },
        ]),
      dropIndex: jest.fn(),
      createIndex: jest.fn(),
    };
    const { ensureLogTtlIndex } = loadWithMongo(collection);

    await ensureLogTtlIndex();

    expect(collection.dropIndex).not.toHaveBeenCalled();
    expect(collection.createIndex).not.toHaveBeenCalled();
  });

  it('creates the index when the collection does not exist yet', async () => {
    const collection = {
      indexes: jest.fn().mockRejectedValue(Object.assign(new Error('ns not found'), { code: 26 })),
      dropIndex: jest.fn(),
      createIndex: jest.fn().mockResolvedValue('timestamp_1'),
    };
    const { ensureLogTtlIndex } = loadWithMongo(collection);

    await ensureLogTtlIndex();

    expect(collection.dropIndex).not.toHaveBeenCalled();
    expect(collection.createIndex).toHaveBeenCalledTimes(1);
  });

  it('tolerates another replica having dropped the index first', async () => {
    const collection = {
      indexes: jest.fn().mockResolvedValue([{ name: 'timestamp_1', key: { timestamp: -1 } }]),
      dropIndex: jest.fn().mockRejectedValue(Object.assign(new Error('not found'), { code: 27 })),
      createIndex: jest.fn().mockResolvedValue('timestamp_1'),
    };
    const { ensureLogTtlIndex } = loadWithMongo(collection);

    await expect(ensureLogTtlIndex()).resolves.toBeUndefined();
    expect(collection.createIndex).toHaveBeenCalledTimes(1);
  });

  it('never throws and still closes the client when mongo fails', async () => {
    const collection = {
      indexes: jest.fn().mockRejectedValue(new Error('boom')),
      dropIndex: jest.fn(),
      createIndex: jest.fn(),
    };
    const { ensureLogTtlIndex, close } = loadWithMongo(collection);

    await expect(ensureLogTtlIndex()).resolves.toBeUndefined();
    expect(collection.createIndex).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('does nothing when the TTL is disabled', async () => {
    process.env.MONGO_LOG_TTL_DAYS = '0';
    const collection = { indexes: jest.fn(), dropIndex: jest.fn(), createIndex: jest.fn() };
    const { ensureLogTtlIndex, MongoClient } = loadWithMongo(collection);

    await ensureLogTtlIndex();

    expect(MongoClient).not.toHaveBeenCalled();
  });

  it('does nothing without MONGO_HOST', async () => {
    delete process.env.MONGO_HOST;
    const collection = { indexes: jest.fn(), dropIndex: jest.fn(), createIndex: jest.fn() };
    const { ensureLogTtlIndex, MongoClient } = loadWithMongo(collection);

    await ensureLogTtlIndex();

    expect(MongoClient).not.toHaveBeenCalled();
  });
});
