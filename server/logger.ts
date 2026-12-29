import winston, { format } from 'winston';
import 'winston-mongodb';
import { getLogTtlSeconds, getMongoHost, getMongoUri } from './mongo-config';

const { timestamp, combine, printf } = format;

const formatWithTimestamp = printf(({ level, message, label: _label, timestamp: _timestamp }) => {
  const newMessage = typeof message === 'string' ? message : JSON.stringify(message);
  return `${_timestamp} | [${_label || 'console'}] ${level}: ${newMessage}`;
});

if (getMongoHost() && process.env.NODE_ENV !== 'test') {
  const ttlSeconds = getLogTtlSeconds();
  winston.add(
    new winston.transports.MongoDB({
      db: getMongoUri(),
      // Only applied by winston-mongodb when it creates the collection. Existing
      // collections are kept in sync by ensureLogTtlIndex (mongo-log-ttl.ts) at startup.
      ...(ttlSeconds > 0 ? { expireAfterSeconds: ttlSeconds } : {}),
    }),
  );
}

winston.add(
  new winston.transports.Console({
    format: combine(timestamp(), formatWithTimestamp),
  }),
);

export default winston;
