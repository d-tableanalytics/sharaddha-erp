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
 *   NODE_ENV=test         refuse outright. A test that genuinely wants a
 *                         database starts its own in-memory one.
 *   NODE_ENV=production   allow. A deployed server is SUPPOSED to talk to the
 *                         remote cluster; refusing there is an outage, not a
 *                         safeguard.
 *   anything else         if the URI is not local and DB_ALLOW_REMOTE is not
 *                         "true" → refuse. This is the guard for a development
 *                         machine: point at localhost, or say explicitly that
 *                         you meant the remote one.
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
  // A DEPLOYED SERVER'S DATABASE IS REMOTE — THAT IS THE POINT.
  //
  // The check below exists for a developer's machine, where a stray run must
  // not reach Atlas. In production the remote cluster IS the configured
  // database, so applying it there turns a safety net into an outage: the
  // process exits before it listens and nginx answers 502 on every route,
  // `/health` included. Production is exempted here rather than by setting
  // DB_ALLOW_REMOTE in a server .env that deploys never touch — a guard that
  // only holds while somebody remembers an undocumented variable is not a
  // guard, it is a trap.
  if (env.NODE_ENV === 'production') return;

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
