import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowserEnvironment } from './helpers/mockIndexedDb.ts';
import {
  canCreateProperty,
  canCreateUnit,
  canGenerateMonthlyReport,
  getCachedProEntitlement,
  loadOrCreateDeviceInstallId,
  syncStoreProEntitlement,
  verifyStoredProEntitlement,
} from '../src/services/localLicense.ts';

test('All Pro features are 100% free with unlimited estates, units, and monthly reports', async () => {
  installMockBrowserEnvironment();
  const deviceId = await loadOrCreateDeviceInstallId();
  assert.match(deviceId, /^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  assert.equal(canCreateProperty(0, false), true);
  assert.equal(canCreateProperty(1, false), true);
  assert.equal(canCreateProperty(100, false), true);

  assert.equal(canCreateUnit(0, false), true);
  assert.equal(canCreateUnit(2, false), true);
  assert.equal(canCreateUnit(250, false), true);

  assert.equal(canGenerateMonthlyReport(false), true);
  assert.equal(canGenerateMonthlyReport(true), true);

  const cached = getCachedProEntitlement();
  assert.equal(cached.isPro, true);
  assert.equal(cached.plan, 'lifetime');

  const verified = await verifyStoredProEntitlement();
  assert.equal(verified.isPro, true);

  const synced = await syncStoreProEntitlement();
  assert.equal(synced.isPro, true);
});
