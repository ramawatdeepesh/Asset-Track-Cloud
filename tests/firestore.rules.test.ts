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
});

test('Dirty Dozen #4-#6: Strict key allowlists, path ID hardening, and string bounds', () => {
  assert.match(rulesSource, /id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);
  assert.match(rulesSource, /data\.keys\(\)\.hasAll\(/);
  assert.match(rulesSource, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesSource, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesSource, /data\.dataUrl\.size\(\) <= 220000/);
  assert.match(rulesSource, /data\.dataUrl\.matches\('\^data:image\/\(jpeg\|webp\|png\);base64,\.\*'\)/);
});

test('Dirty Dozen #7-#10: Temporal integrity, immutability, terminal state locking, and append-only audits', () => {
  assert.match(rulesSource, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);
  assert.match(rulesSource, /incoming\(\)\.dataUrl == existing\(\)\.dataUrl/);
  assert.match(rulesSource, /existing\(\)\.receiptStatus == 'posted'/);
  assert.match(rulesSource, /incoming\(\)\.receiptStatus == 'reversed'/);
  assert.match(rulesSource, /existing\(\)\.status == 'active'/);
  assert.ok(
    (rulesSource.match(/allow update: if false;/g) || []).length >= 2,
    'Reminders and activity collections must be append-only'
  );
});

test('Dirty Dozen #11-#12: Array bounding and Master Gate relational existence checks', () => {
  assert.match(rulesSource, /data\.contactNumbers\.size\(\) <= 5/);
  assert.match(rulesSource, /isValidContactNumber\(data\.contactNumbers\[0\]\)/);
  assert.match(rulesSource, /data\.photoIds\.size\(\) <= 6/);
  assert.match(rulesSource, /isValidId\(data\.photoIds\[0\]\)/);
  assert.match(rulesSource, /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\)/);
  assert.match(
    rulesSource,
    /existsAfter\(\/databases\/\$\(database\)\/documents\/users\/\$\(userId\)\/properties\/\$\(incoming\(\)\.propertyId\)\)/
  );
});
