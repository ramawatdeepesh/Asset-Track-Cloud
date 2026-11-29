# Asset Track Cloud — Firestore Security Specification (Option B: Multi-Tenant Landlords)

## 1. Access Policy Model
- **Model**: Option B — Public Multi-Tenant Landlord Isolation. Any landlord who signs in with a verified Google account (`request.auth.token.email_verified == true`) gets their own strictly isolated workspace at `/users/{userId}`.
- **Default Deny**: All unauthenticated access and all undeclared paths are blocked by a global `match /{document=**} { allow read, write: if false; }` catch-all.
- **Zero Cross-Landlord Visibility**: `/users` cannot be listed (`allow list: if false`). Every subcollection requires `request.auth.uid == userId` and `existing().ownerId == request.auth.uid` on list/delete/update.

## 2. Data Invariants
1. **Strict Owner Isolation (PII Boundary)**: All 10 collections (`UserWorkspace`, `Property`, `Unit`, `Tenant`, `RentObligation`, `LedgerEntry`, `ReminderLogEntry`, `ActivityAuditRecord`, `MediaPhoto`, `CloudAttachment`) live under `/users/{userId}` and carry `ownerId == userId`.
2. **Master Gate Relational Integrity**: Subcollection writes require the parent `/users/{userId}` workspace document (`existsAfter(...)`). Creating a `Unit` or `MediaPhoto` verifies the referenced `Property` exists. Editing a `LedgerEntry` expense verifies both `propertyId` and `unitId` exist in the user's workspace.
3. **Immutable Audit, Financial & Attachment Integrity**:
   - `ReminderLogEntry`, `ActivityAuditRecord`, and `CloudAttachment` documents forbid updates (`allow update: if false`).
   - `LedgerEntry` enforces kind/sign consistency (`payment` > 0 with non-negative rent/utility; `expense` > 0 with `rentAmount == 0`; `reversal` < 0 with non-empty `reversesId`).
   - Posted `payment` records can only transition `receiptStatus` one-way from `'posted'` to `'reversed'`; reversals and already-reversed payments are permanently locked against edits.
   - `MediaPhoto` binary data (`dataUrl`, `mimeType`, `targetType`, `targetId`, `propertyId`) is immutable after creation — only `caption` and `updatedAt` may change; property cover photos enforce `targetId == propertyId`.
   - Ex-tenant (`status == 'ex_tenant'`) records are terminal and cannot be modified.
   - Owner-scoped `delete` is retained on subcollections strictly so encrypted backup restore and workspace reset continue to operate, while still enforcing verified ownership and `(resource == null || existing().ownerId == request.auth.uid)`.
4. **Temporal & Identity Integrity**: `createdAt == request.time` on create and immutable on update. `updatedAt == request.time` on create and update. `ownerId`, `id`, and `billingCycle` (on obligations) remain immutable.
5. **Total Array Guarding & Safe URLs**:
   - Every element of `Unit.photoIds` (all slots 0..5) is validated via `isValidId()`.
   - Every element of `Tenant.contactNumbers` (all slots 0..4) is validated via `isValidContactNumber()`.
   - `Property.imageUrl` permits only `""` or `https://...` URLs (blocking `javascript:` / `data:` injection).
   - `MediaPhoto.dataUrl` is capped at 220,000 chars (`image/jpeg|webp|png` base64); `CloudAttachment.dataUrl` is capped at 450,000 chars (`image/*` or `application/pdf` base64).

## 3. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-Tenant PII Read**: User B attempts `get` or `list` on `/users/userA/tenants/{tenantId}`, `/users/userA/photos/{photoId}`, or `/users/userA/attachments/{docId}`.
2. **Unverified Email Write**: User A with `email_verified: false` attempts to create `/users/userA/properties/prop_1`.
3. **Identity Spoofing on Create**: User A attempts to create `/users/userA/properties/prop_1` or `/users/userA/attachments/doc_1` with `{ ownerId: "userB", ... }`.
4. **Shadow/Ghost Field Injection**: User A attempts to create or update `/users/userA` or `/users/userA/photos/photo_1` with an unexpected field `{ isAdmin: true }`.
5. **Path ID Poisoning**: User A attempts to write to `/users/userA/properties/` with a 500-character or invalid-character ID (`../../admin`).
6. **Oversized String / Unsafe URL / Media Exhaustion**: User A attempts to create a `Property` with `imageUrl: "javascript:alert(1)"`, a `MediaPhoto` with `dataUrl` > 220,000 chars, or a `CloudAttachment` with `dataUrl` > 450,000 chars or non-base64 MIME.
7. **Timestamp Forgery**: User A attempts to create a unit, photo, or attachment with a backdated `createdAt` != `request.time`.
8. **Immutable Field Mutation**: User A attempts to update `/users/userA/units/unit_1` to change `ownerId`/`id`/`createdAt`, update `/users/userA/photos/photo_1` to swap `dataUrl`, or update `/users/userA/attachments/doc_1`.
9. **Financial Sign & Terminal State Violation (Ledger Tampering)**: User A attempts to create a negative payment, positive reversal, expense with non-zero `rentAmount`, edit a reversed payment back to `'posted'`, or convert an expense into a payment.
10. **Append-Only Audit Mutation**: User A attempts to `update` an existing `/users/userA/activity/evt_1` or `/users/userA/reminders/rem_1` document.
11. **Secondary Array Slot Poisoning**: User A attempts to write `Unit.photoIds` with a valid `[0]` and a poisoned `[1]` (e.g., `"../../bad"`), or `Tenant.contactNumbers` with a valid `[0]` and a malformed `[1]`, or exceeding max sizes (6 / 5).
12. **Orphaned Subcollection Write**: User A attempts to create `/users/userA/units/unit_1` or `/users/userA/photos/photo_1`, or update an expense in `/users/userA/ledger/exp_1`, referencing a non-existent `propertyId` or without an existing parent `/users/{userId}` workspace document.
