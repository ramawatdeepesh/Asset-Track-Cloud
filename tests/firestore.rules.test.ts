import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesSource = fs.readFileSync(rulesPath, 'utf8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf8')) as {
  entities: Record<string, { required?: string[]; properties: Record<string, unknown> }>;
  firestore: Record<string, { schema: { $ref: string } }>;
};

test('Firestore rules enforce default-deny global safety net first', () => {
  const firstMatchIdx = rulesSource.indexOf('match /{document=**}');
  const usersMatchIdx = rulesSource.indexOf('match /users/{userId}');
  assert.ok(firstMatchIdx > 0 && firstMatchIdx < usersMatchIdx);
  assert.match(rulesSource, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('Firestore rules cover every collection declared in firebase-blueprint.json', () => {
  const expectedMatchBlocks = [
    'match /users/{userId}',
    'match /properties/{propertyId}',
    'match /units/{unitId}',
    'match /tenants/{tenantId}',
    'match /obligations/{obligationId}',
    'match /ledger/{entryId}',
    'match /reminders/{reminderId}',
    'match /activity/{eventId}',
    'match /photos/{photoId}',
    'match /attachments/{docId}',
  ];
  assert.equal(Object.keys(blueprint.firestore).length, expectedMatchBlocks.length);
  for (const block of expectedMatchBlocks) {
    assert.ok(rulesSource.includes(block), `Missing match block: ${block}`);
  }
});

test('Dirty Dozen #1-#3: Strict verified owner isolation and zero blanket list/get', () => {
  assert.match(rulesSource, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesSource, /request\.auth\.uid == userId/);
  assert.doesNotMatch(rulesSource, /allow\s+(read|list|get)\s*:\s*if\s+isSignedIn\(\)\s*;/);
  assert.match(rulesSource, /allow list: if isVerifiedOwner\(userId\) && existing\(\)\.ownerId == request\.auth\.uid;/);
  assert.match(rulesSource, /function canDeleteOwnedDoc\(userId, docId\)/);
  assert.match(rulesSource, /\(resource == null \|\| existing\(\)\.ownerId == request\.auth\.uid\)/);
});

test('Dirty Dozen #4-#6: Strict key allowlists, path ID hardening, safe imageUrl, and media bounds', () => {
  assert.match(rulesSource, /id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);
  assert.match(rulesSource, /data\.keys\(\)\.hasAll\(/);
  assert.match(rulesSource, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesSource, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesSource, /\(data\.imageUrl == '' \|\| data\.imageUrl\.matches\('\^https:\/\/\.\*'\)\)/);
  assert.match(rulesSource, /data\.dataUrl\.size\(\) <= 220000/);
  assert.match(rulesSource, /data\.dataUrl\.matches\('\^data:image\/\(jpeg\|webp\|png\);base64,\.\*'\)/);
  assert.match(rulesSource, /data\.dataUrl\.size\(\) <= 450000/);
  assert.match(rulesSource, /data\.dataUrl\.matches\('\^data:\(image\/\(jpeg\|webp\|png\)\|application\/pdf\);base64,\.\*'\)/);
});

test('Dirty Dozen #7-#10: Temporal integrity, immutability, financial sign invariants, and append-only audits', () => {
  assert.match(rulesSource, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  assert.match(rulesSource, /incoming\(\)\.billingCycle == existing\(\)\.billingCycle/);
  assert.match(rulesSource, /incoming\(\)\.dataUrl == existing\(\)\.dataUrl/);
  assert.match(rulesSource, /data\.entryKind == 'payment'[\s\S]*data\.totalAmount > 0/);
  assert.match(rulesSource, /data\.entryKind == 'expense'[\s\S]*data\.rentAmount == 0/);
  assert.match(rulesSource, /data\.entryKind == 'reversal'[\s\S]*data\.totalAmount < 0/);
  assert.match(rulesSource, /existing\(\)\.receiptStatus == 'posted'/);
  assert.match(rulesSource, /incoming\(\)\.receiptStatus == 'reversed'/);
  assert.match(rulesSource, /existing\(\)\.status == 'active'/);
  assert.ok(
    (rulesSource.match(/allow update: if false;/g) || []).length >= 3,
    'Reminders, activity, and attachments collections must block updates'
  );
});

test('Dirty Dozen #11-#12: Full bounded array slot validation and Master Gate relational existence checks', () => {
  assert.match(rulesSource, /function isValidContactNumberList\(items\)/);
  assert.match(rulesSource, /items\.size\(\) <= 5/);
  for (let i = 0; i < 5; i += 1) {
    assert.ok(
      rulesSource.includes(`isValidContactNumber(items[${i}])`),
      `Missing contactNumbers[${i}] validator`
    );
  }
  assert.match(rulesSource, /function isValidPhotoIdList\(ids\)/);
  assert.match(rulesSource, /ids\.size\(\) <= 6/);
  for (let i = 0; i < 6; i += 1) {
    assert.ok(
      rulesSource.includes(`isValidId(ids[${i}])`),
      `Missing photoIds[${i}] validator`
    );
  }
  assert.match(rulesSource, /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);
  assert.match(
    rulesSource,
    /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/properties\/\$\(incoming\(\)\.propertyId\)\)/
  );
  assert.match(
    rulesSource,
    /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/units\/\$\(incoming\(\)\.unitId\)\)/
  );
  assert.match(rulesSource, /isOptionalString\(data, 'consentVersion', 40\)/);
  assert.match(rulesSource, /isOptionalString\(data, 'consentAcceptedAtIso', 64\)/);
  assert.match(
    rulesSource,
    /affectedKeys\(\)\.hasOnly\(\['consentVersion', 'consentAcceptedAtIso', 'updatedAt'\]\)/
  );
});

test('GST profile fields, tenant leaseStart edits, ledger GST sign invariants, and activity unitId are enforced', () => {
  // Profile GST fields
  assert.match(rulesSource, /isOptionalString\(data, 'gstin', 20\)/);
  assert.match(rulesSource, /isOptionalString\(data, 'gstLegalName', 140\)/);
  assert.match(rulesSource, /data\.defaultGstRate in \[0, 5, 12, 18, 28\]/);
  // Tenant leaseStart, gstRate, and gstMode editable on update
  assert.match(rulesSource, /'leaseStart',\s*'leaseEnd',\s*'escalationPercent',\s*'gstRate',\s*'gstMode'/);
  assert.match(rulesSource, /data\.gstRate in \[0, 5, 12, 18, 28\]/);
  assert.match(rulesSource, /data\.gstMode in \['exclusive', 'inclusive'\]/);
  // Ledger GST fields & sign invariants
  assert.match(rulesSource, /isOptionalNumber\(data, 'gstRate', 0, 28\)/);
  assert.match(rulesSource, /data\.gstAmount >= 0/);
  assert.match(rulesSource, /data\.gstAmount <= 0/);
  // Activity unitId for per-unit audit log
  assert.match(rulesSource, /isOptionalString\(data, 'unitId', 128\)/);
  // Blueprint schema stays in sync
  assert.ok(blueprint.entities.UserWorkspace.properties.gstin);
  assert.ok(blueprint.entities.UserWorkspace.properties.defaultGstRate);
  assert.ok(blueprint.entities.Tenant.properties.gstRate);
  assert.ok(blueprint.entities.Tenant.properties.gstMode);
  assert.ok(blueprint.entities.LedgerEntry.properties.gstRate);
  assert.ok(blueprint.entities.LedgerEntry.properties.gstAmount);
  assert.ok(blueprint.entities.ActivityAuditRecord.properties.unitId);
});

test('Advance Rent entryType is permitted in firestore.rules and firebase-blueprint.json', () => {
  assert.match(
    rulesSource,
    /data\.entryType in \['Rent & Utility', 'Advance Rent', 'Utility Bill', 'Maintenance Expense'\]/
  );
  const entryTypeProp = blueprint.entities.LedgerEntry.properties.entryType as {
    enum?: string[];
  };
  assert.ok(Array.isArray(entryTypeProp?.enum));
  assert.ok(entryTypeProp.enum?.includes('Advance Rent'));
});

test('Property googleMapsUrl is validated with https:// and synced in blueprint', () => {
  assert.match(rulesSource, /isOptionalString\(data, 'googleMapsUrl', 500\)/);
  assert.match(rulesSource, /data\.googleMapsUrl\.matches\('\^https:\/\/\.\*'\)/);
  assert.match(rulesSource, /'address', 'googleMapsUrl', 'imageUrl', 'photoId', 'propertyType', 'updatedAt'/);
  assert.ok(blueprint.entities.Property.properties.googleMapsUrl);
});

test('Optional string and number helpers tolerate null values for safe tenant move-out updates', () => {
  assert.match(rulesSource, /function isOptionalString\(data, key, maxLen\)\s*\{\s*return !\(key in data\) \|\| data\[key\] == null \|\|/);
  assert.match(rulesSource, /function isOptionalNumber\(data, key, minVal, maxVal\)\s*\{\s*return !\(key in data\) \|\| data\[key\] == null \|\|/);
  assert.match(rulesSource, /'status', 'unitId', 'vacatedAtIso', 'lastUnitId', 'lastUnitCode',\s*'lastPropertyName', 'settlement', 'updatedAt'/);
});

test('Dedicated move-out validators protect tenants, units, and obligations against untouched legacy fields', () => {
  assert.match(rulesSource, /function isValidTenantMoveOut\(data, userId, tenantId\)/);
  assert.match(rulesSource, /function isValidUnitVacate\(data, userId, unitId\)/);
  assert.match(rulesSource, /function isValidObligationSettlement\(data, userId, obligationId\)/);
  assert.match(rulesSource, /isValidTenantMoveOut\(incoming\(\), userId, tenantId\)/);
  assert.match(rulesSource, /isValidUnitVacate\(incoming\(\), userId, unitId\)/);
  assert.match(rulesSource, /isValidObligationSettlement\(incoming\(\), userId, obligationId\)/);
});




