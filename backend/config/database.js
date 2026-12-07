import mongoose from 'mongoose';
import dns from "dns"
dns.setServers(["8.8.8.8"])

/**
 * FAIL FAST RATHER THAN REACH PRODUCTION.
 *
 * `MONGODB_URI` in this deployment's `.env` points at the LIVE Atlas cluster.
 * Nothing in the test suite is supposed to come near it — tests run against
 * `mongodb-memory-server` on 127.0.0.1 (see tests/helpers/mongo.js) and never
 * call this function — but "is not supposed to" is not a guarantee. A stray
 * `import` of a module that calls `connectDatabase` at load time, or a script
 * run with NODE_ENV=test, would otherwise open a connection to the real
 * business data and nobody would find out until something was written.
 *
 * So the rule is stated where the connection is actually made:
 *
 *   NODE_ENV=test       refuse outright. A test that genuinely wants a
 *                       database starts its own in-memory one.
 *   DB_ALLOW_REMOTE     unset, and the URI is not local → refuse. This is the
 *                       guard for a development machine: point at localhost,
 *                       or say explicitly that you meant the remote one.
 *
 * It throws rather than exiting, so a caller that can report the problem gets
 * the chance to.
 */
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '::1'];

export const isLocalMongoUri = (uri) => {
  const text = String(uri ?? '');
  // `mongodb+srv://` is Atlas by construction: there is no local SRV cluster.
  if (/^mongodb\+srv:\/\//i.test(text)) return false;
  const host = text.replace(/^mongodb:\/\//i, '').split('/')[0].split('@').pop();
  return LOCAL_HOSTS.some((h) => host.startsWith(h) || host.startsWith(`${h}:`));
};

export const assertSafeMongoUri = (uri, { env = process.env } = {}) => {
  if (env.NODE_ENV === 'test') {
    throw new Error(
      '[Database] Refusing to connect with NODE_ENV=test. Tests use an in-memory '
      + 'MongoDB (tests/helpers/mongo.js); the configured MONGODB_URI is the live database.',
    );
  }
  if (!isLocalMongoUri(uri) && String(env.DB_ALLOW_REMOTE ?? '').toLowerCase() !== 'true') {
    throw new Error(
      `[Database] Refusing to connect to the non-local database "${String(uri).replace(/\/\/[^@]*@/, '//***@')}". `
      + 'Point MONGODB_URI at a local instance, or set DB_ALLOW_REMOTE=true if you really mean this one.',
    );
  }
};

export const connectDatabase = async () => {
  try {
    const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/erp_portal';
    assertSafeMongoUri(uri);
    await mongoose.connect(uri);
    console.log(`[Database] MongoDB Connected: ${mongoose.connection.host}`);
  } catch (error) {
    console.error(`[Database Error] ${error.message}`);
    process.exit(1);
  }
};
