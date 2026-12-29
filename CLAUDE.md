# GOZIPP — Rules for Claude (token-lean mode)

Claude = **Leader**: plan, decide, review, verify. Local AI team (Ollama on master PC) = **workers**: bulk/mechanical output.
Reply to the user in **Thai, short**. Write code, commits, and these notes in English (fewer tokens).

## 1. Token budget rules (always)
1. Never explore blindly. Use the map in §4 first; then `grep -n` / `sed -n 'A,Bp'` on exact files. No recursive `ls`/`find` of the repo.
2. Never read a whole file > 300 lines. Grep for the symbol, then read only that range.
3. Never read: `node_modules`, `.next*`, `.nxt`, `dist`, `*_bak`, `*.tsbuildinfo`, `package-lock.json`, `.gemini`, `temp.*`, `*.zip`, `*.exe`.
4. Pipe long command output through `| tail -20`, `| head`, `grep -c`, or `--stat`. Never dump logs.
5. Edit with small exact `Edit`/`sed`/python replacements. Never re-print a full file.
6. Review changes with `git diff --stat` then `git diff -- <file>`; not by re-reading files.
7. No restating results, no long summaries. Final reply: what changed, how verified, what's left.
8. Batch independent tool calls in one turn. Don't re-run a check that already passed.
9. Ask one question only when a wrong guess is expensive; otherwise pick the safe default and say so.
10. One task per session. User runs `/clear` between tasks; `/compact` when context is large.

## 2. Delegate to the local AI team
Run on the master PC: `python scripts/local-ai/delegate.py --role <role> --task "<spec>" [--files f1 f2] [--write-to path]`
It prints only a short summary + output path. Read the output file only if needed; review edits via `git diff`.

| Role | Model (env override) | Delegate when |
|------|------|------|
| coder | qwen2.5-coder:32b (`LOCAL_CODER_MODEL`) | boilerplate, CRUD, DTOs, UI components from a clear spec, refactor/split big files |
| tester | qwen2.5-coder:32b | unit/e2e test drafts for a given function |
| reviewer | qwen2.5-coder:32b | first-pass lint/smell review of a diff (Claude only checks flagged items) |
| thai | typhoon (`LOCAL_THAI_MODEL`) | Thai UI copy, notifications, docs, translation |
| summarizer | qwen2.5-coder:32b | summarize a long file/log into ≤20 lines before Claude reads it |

**Claude keeps (never delegate):** auth, RBAC, JWT/secrets, wallet/ledger/points, payment webhooks, dispatch/queue locking, DB migrations, security fixes, final review of every delegated change.

Delegation protocol: (1) Claude writes a precise spec: files, function names, acceptance criteria. (2) Worker runs. (3) Claude checks `git diff --stat`, typecheck, tests. (4) If wrong twice → Claude does it directly.

## 3. Verify cheaply
- Typecheck: `node_modules/.bin/tsc --noEmit -p <pkg>/tsconfig.json > /tmp/tsc.txt 2>&1; grep -c "error TS" /tmp/tsc.txt`
- API tests: `npm run -s test:admin-ops -w @gozipp/api | tail -12` (also test:registration, test:trip-lifecycle, test:service-zones)
- Commit only the files you changed (`git add -- <files>`). The working tree often has the user's own uncommitted edits: if a file you touched was already dirty, commit only your hunk.

## 4. Project map (don't rediscover)
- `packages/api/` NestJS, flat files: `*.controller.ts`, `*.service.ts`, `dtos.ts`, `auth/`, `common/guards.ts` (AuthGuard, RolesGuard deny-by-default), `common/utils/crypto.ts`, `credit.service.ts` (ledger, FOR UPDATE + Redis lock). Global prefix `api/v1`.
- `apps/web-passenger/` Next.js: `src/features/*`, `src/components/PassengerApp.tsx` (1.7k lines), `src/features/booking/HomeView.tsx` (2.45k).
- `apps/mobile-driver/` Next.js + Capacitor: `src/components/DriverApp.tsx` (2.55k lines).
- `apps/web-admin/` Next.js: `src/components/admin/*`, own API routes `src/app/api/v1/**` guarded by `src/lib/adminGuard.ts`; JWT via `getJwtSecret()` in `src/lib/auth.ts` (no fallback).
- Driver live connection: `apps/mobile-driver/src/services/socket.ts` (Socket.IO to `packages/api/app.gateway.ts`, no Supabase); it queues messages until the server sends `SESSION_READY`.
- Ratings: passenger→driver `POST /passenger/ride/:tripId/rate` (`trips.passenger_rating`); driver→passenger `POST /driver/trips/:tripId/rate` (`trips.driver_rating`, `driver_note`).
- DB: PostgreSQL (+ Supabase client in web-admin), Redis. Specs: `PRODUCT.md`, `*_FEATURES_SPEC.md` (some sections outdated: MySQL/7 roles).
- Business rules: GP 0%, passenger pays driver cash/PromptPay; platform only charges system-fee points (reserve → commit/release), charged as trips.credits_used, never trips.fare.
- Passengers pay for the app with GOZIPP Pass (days: `payments/pass-packages.ts`, `passenger-pass.service.ts`, web `features/pass/`), on by default; rides then cost 0 points. `PASSENGER_PASS_ENABLED=false` restores the points rule above. Passengers earn points from referrals (admin sets days and/or points), paid only after the friend's first completed ride that driver GPS proves (`common/ride-proof.ts`), and exchange a chosen amount for days in the wallet: admin promotion `pass_point_offer`, else 3 points = 1 day.
- Driver UI money rule: show the estimated fare on the job offer card only; never show earnings (dashboard, history, end-of-trip). Driver wallet = points only (`drivers.points_balance`, `driver_wallet` ledger, awarded for RECRUIT/share); no payout, no withdrawal UI, no cash, no unpaid-fare handling.
- Invites: `referral.service.ts`/`referral.controller.ts`, codes `P-`(passenger)/`D-`(driver) unique in DB; driver earns `config:driver_referral_points` (default 0), and a first ride driven by the inviting driver waits for an admin decision.
- Driver rewards: `driver-reward.service.ts` (tables `driver_rewards`, `driver_reward_claims`), admin tab `DriverRewardsPanel.tsx`, app `RewardsSheet.tsx`. Admin creates rewards (e.g. 1000 points = gift card); points are taken when the driver claims, staff deliver (code encrypted) or refund. Test: `test/driver-reward.test.cjs` with `REWARD_TEST_DATABASE_URL`.
- One person, two accounts (same phone): `role-switch.service.ts` hands a session to the other app with a one-time code (`#switch=`); a PIN is needed once, then `drivers.linked_passenger_id` joins them. Drivers riding as passengers cannot work (`assertNotRiding`). The driver app never uses cookies (Bearer only): `access_token` on `.gozipp.app` belongs to the passenger app. Staff use `admin_access_token`/`admin_refresh_token`; `common/cookie.util.ts` picks the session by admin route or `ADMIN_ORIGINS`, so always read cookies through `sessionCookie(req)`.
- Known open items: two auth stacks (Next routes + Nest) to unify; role aliases SUPER/SUPERADMIN/SUPER_ADMIN.

## 5. Environment notes
- Production boot fails unless `DB_*`, `REDIS_URL`, `JWT_SECRET` (>=64), `WALLET_SECRET`, `PIN_PEPPER` (>=32), `ALLOWED_ORIGINS` are set. `NEST_API_URL` only affects web apps (localhost fallback). Full matrix: `ENVIRONMENT_MATRIX.md`.
- Cowork/cloud sessions cannot `git push` and cannot reach the user's local Ollama; delegation works only in Claude Code running on the master PC.
- Deleting is blocked in Cowork: git leaves `.lock` files; rename them `.git/stale-*` (only your own leftovers).
