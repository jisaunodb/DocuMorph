export const config = {
  api: {
    bodyParser: false,
  },
};

let cachedAppPromise = null;

async function getApp() {
  if (!cachedAppPromise) {
    cachedAppPromise = import('./_app.mjs').then((mod) => mod.default || mod);
  }
  return cachedAppPromise;
}

/**
 * Vercel Serverless Function entry point (zero top-level npm imports).
 * Lazy-loads the pre-bundled ESM Express app (api/_app.mjs) so:
 *  1. Extensionless TS imports never trigger ERR_MODULE_NOT_FOUND in Node ESM.
 *  2. ESM-only packages (archiver, bcryptjs, nodemailer, @google/genai) load cleanly.
 *  3. Any runtime/module initialization error returns structured JSON instead of an
 *     opaque FUNCTION_INVOCATION_FAILED crash page.
 */
export default async function handler(req, res) {
  try {
    const app = await getApp();

    await new Promise((resolve, reject) => {
      const done = () => {
        res.off('finish', done);
        res.off('close', done);
        res.off('error', onErr);
        resolve();
      };
      const onErr = (err) => {
        res.off('finish', done);
        res.off('close', done);
        res.off('error', onErr);
        reject(err);
      };

      if (res.writableEnded) {
        return resolve();
      }

      res.on('finish', done);
      res.on('close', done);
      res.on('error', onErr);

      try {
        app(req, res);
      } catch (err) {
        onErr(err);
      }
    });
  } catch (err) {
    cachedAppPromise = null;
    console.error('[DocuMorph Vercel Entry Error]', err);

    if (!res.headersSent && !res.writableEnded) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          code: err?.code || 'VERCEL_INIT_ERROR',
          errorName: err?.name || 'Error',
          message: err?.message || 'Serverless function failed to initialize.',
        })
      );
    }
  }
}
