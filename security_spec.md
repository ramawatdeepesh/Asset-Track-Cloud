# Asset Track Cloud — Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict Owner Isolation (PII Boundary)**: Every portfolio entity (`UserWorkspace`, `Property`, `Unit`, `Tenant`, `RentObligation`, `LedgerEntry`, `ReminderLogEntry`, `ActivityAuditRecord`, `MediaPhoto`) lives under `/users/{userId}` and carries `ownerId == userId`. Only the verified authenticated owner (`request.auth.uid == userId && request.auth.token.email_verified == true`) may read, list, create, update, or delete their own records.
2. **Master Gate Relational Integrity**: Subcollection documents (`/properties`, `/units`, `/tenants`, `/obligations`, `/ledger`, `/reminders`, `/activity`, `/photos`) require the parent `/users/{userId}` workspace document to exist (`existsAfter(...)`) on writes, and child records referencing `propertyId` (including `Unit` and `MediaPhoto`) verify the referenced property exists on create.
3. **Immutable Audit & Reversal Integrity**: `ReminderLogEntry` and `ActivityAuditRecord` documents are append-only (`allow update: if false`). `LedgerEntry` records cannot be altered in amount/date/mode; only a `posted` payment entry can transition its `receiptStatus` to terminal state `reversed`. Once `receiptStatus == 'reversed'`, no further updates are permitted. `MediaPhoto` binary data (`dataUrl`, `mimeType`, `targetType`, `targetId`, `propertyId`) is immutable after creation — only `caption` and `updatedAt` may be updated.
4. **Temporal & Identity Integrity**: `createdAt` must equal `request.time` on create and remain immutable on update. `updatedAt` must equal `request.time` on create and update. `ownerId` and `id` must match the path variables and remain immutable.
5. **Bounded Payload & Path Variable Hardening**: All document IDs match `^[a-zA-Z0-9_\-]+$` with `size() <= 128`. Every string and list has explicit upper bounds (`Unit.photoIds.size() <= 6`, `MediaPhoto.dataUrl.size() <= 220000` with image data URL prefix validation) to prevent resource exhaustion / Denial-of-Wallet attacks.

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-Tenant PII Read**: User B attempts `get` or `list` on `/users/userA/tenants/{tenantId}` or `/users/userA/photos/{photoId}`.
2. **Unverified Email Write**: User A with `email_verified: false` attempts to create `/users/userA/properties/prop_1`.
3. **Identity Spoofing on Create**: User A attempts to create `/users/userA/properties/prop_1` or `/users/userA/photos/photo_1` with `{ ownerId: "userB", ... }`.
4. **Shadow/Ghost Field Injection**: User A attempts to create or update `/users/userA` or `/users/userA/photos/photo_1` with an unexpected field `{ isAdmin: true }`.
5. **Path ID Poisoning**: User A attempts to write to `/users/userA/properties/` with a 500-character or invalid-character ID (`../../admin`).
6. **Oversized String / Media Exhaustion**: User A attempts to create a property with `name` of 2,000 characters or a `MediaPhoto` with `dataUrl` exceeding 220,000 characters or non-image URI (`javascript:...`).
7. **Timestamp Forgery**: User A attempts to create a unit or photo with a backdated client timestamp `createdAt` not equal to `request.time`.
8. **Immutable Field Mutation**: User A attempts to update `/users/userA/units/unit_1` to change `ownerId`/`id`/`createdAt`, or update `/users/userA/photos/photo_1` to swap `dataUrl` or `targetId`.
9. **Terminal State Violation (Ledger Tampering)**: User A attempts to update a `LedgerEntry` whose `receiptStatus == 'reversed'` back to `'posted'` or alter `totalAmount`.
10. **Append-Only Audit Mutation**: User A attempts to `update` an existing `/users/userA/activity/evt_1` or `/users/userA/reminders/rem_1` document.
11. **Unbounded Array Injection**: User A attempts to write a `Tenant` document with `contactNumbers` > 5 items, or a `Unit` document with `photoIds` > 6 items or non-string IDs.
12. **Orphaned Subcollection Write**: User A attempts to create `/users/userA/units/unit_1` or `/users/userA/photos/photo_1` referencing a non-existent `propertyId` or without an existing parent `/users/{userId}` workspace document.
