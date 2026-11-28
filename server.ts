import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Request, type Response } from 'express';
import {
  AssetTrackLicenseService,
  LicenseServiceError,
} from './src/server/licenseService.ts';

export interface CreateAppOptions {
  licenseService?: AssetTrackLicenseService;
  adminSecret?: string;
}

function handleRouteError(res: Response, err: unknown) {
  if (err instanceof LicenseServiceError) {
    res.status(err.statusCode).json({
      ok: false,
      code: err.code,
      error: err.message,
      ...(err.details || {}),
    });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal licensing error.';
  res.status(500).json({ ok: false, code: 'INTERNAL_ERROR', error: message });
}

function constantTimeSecretEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createAssetTrackApp(options: CreateAppOptions = {}) {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  let sharedLicenseService = options.licenseService ?? null;
  const getLicenseService = () => {
    if (!sharedLicenseService) {
      sharedLicenseService = new AssetTrackLicenseService();
    }
    return sharedLicenseService;
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'asset-track-licensing',
      mode: 'offline-first-vault-privacy',
      storesCustomerData: false,
    });
  });

  app.post('/api/license/verify-store', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const result = await getLicenseService().verifyAndBindStorePurchase({
        platform: body.platform as 'android' | 'ios',
        productId: String(body.productId || ''),
        deviceId: String(body.deviceId || ''),
        purchaseToken: typeof body.purchaseToken === 'string' ? body.purchaseToken : undefined,
        transactionId: typeof body.transactionId === 'string' ? body.transactionId : undefined,
        originalTransactionId:
          typeof body.originalTransactionId === 'string'
            ? body.originalTransactionId
            : undefined,
        jwsRepresentation:
          typeof body.jwsRepresentation === 'string' ? body.jwsRepresentation : undefined,
        appAccountToken:
          typeof body.appAccountToken === 'string' ? body.appAccountToken : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/license/status', async (req: Request, res: Response) => {
    try {
      const status = await getLicenseService().getStatusForDevice({
        licenseId: typeof req.query.licenseId === 'string' ? req.query.licenseId : undefined,
        deviceId: String(req.query.deviceId || ''),
      });
      res.json({ ok: true, ...status });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/license/status', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const status = await getLicenseService().getStatusForDevice({
        licenseId: typeof body.licenseId === 'string' ? body.licenseId : undefined,
        deviceId: String(body.deviceId || ''),
      });
      res.json({ ok: true, ...status });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/license/transfer-device', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const result = await getLicenseService().transferLicenseDevice({
        licenseId: String(body.licenseId || ''),
        newDeviceId: String(body.newDeviceId || ''),
        fromDeviceId:
          typeof body.fromDeviceId === 'string' ? body.fromDeviceId : undefined,
        recoveryCode:
          typeof body.recoveryCode === 'string' ? body.recoveryCode : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/license/recover', async (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const result = await getLicenseService().recoverLicense({
        newDeviceId: String(body.newDeviceId || ''),
        licenseId: typeof body.licenseId === 'string' ? body.licenseId : undefined,
        recoveryCode:
          typeof body.recoveryCode === 'string' ? body.recoveryCode : undefined,
        platform:
          body.platform === 'android' || body.platform === 'ios'
            ? body.platform
            : undefined,
        productId: typeof body.productId === 'string' ? body.productId : undefined,
        purchaseToken: typeof body.purchaseToken === 'string' ? body.purchaseToken : undefined,
        transactionId: typeof body.transactionId === 'string' ? body.transactionId : undefined,
        originalTransactionId:
          typeof body.originalTransactionId === 'string'
            ? body.originalTransactionId
            : undefined,
        jwsRepresentation:
          typeof body.jwsRepresentation === 'string' ? body.jwsRepresentation : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/license/revoke', (req: Request, res: Response) => {
    try {
      const expectedSecret = (options.adminSecret ?? process.env.LICENSE_ADMIN_SECRET)?.trim();
      if (!expectedSecret) {
        res.status(503).json({
          ok: false,
          code: 'ADMIN_SECRET_UNCONFIGURED',
          error: 'LICENSE_ADMIN_SECRET is not configured on the server.',
        });
        return;
      }
      const providedSecret = String(req.header('x-license-admin-secret') || '');
      if (!constantTimeSecretEqual(providedSecret, expectedSecret)) {
        res.status(401).json({
          ok: false,
          code: 'UNAUTHORIZED',
          error: 'Invalid licensing administration secret.',
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const updated = getLicenseService().revokeLicense({
        licenseId: String(body.licenseId || ''),
        status: body.status === 'refunded' ? 'refunded' : 'revoked',
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      res.json({ ok: true, entitlementStatus: updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  return app;
}

async function startServer() {
  const app = createAssetTrackApp();
  const httpServer = http.createServer(app);
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));

    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Asset Track server running on http://0.0.0.0:${port}`);
  });
}

const isEntryPoint =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  startServer().catch((err) => {
    console.error('Failed to start Asset Track server:', err);
    process.exit(1);
  });
}
