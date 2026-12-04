# Automated RepairMonitor.org Submissions Setup & Operations Guide

**Cloud Functions:** `configureRepairMonitorCredentials`, `submitToRepairMonitor`, `onSessionFinalizedRepairMonitor`  
**Web UI Location:** `/reports` (*Community Impact & Repair Reports* — Authorised Organisers)  
**Backfill CLI:** `npm run sync-repairmonitor -- <flags>`

---

## 1. Overview

[**RepairMonitor.org**](https://www.repairmonitor.org/) is the global right-to-repair data platform operated by the **Repair Café International Foundation** and part of the **Open Repair Alliance**. Historically, Repair Cafés had to re-enter every repair item one by one through a webform (`/en/node/add/repair`) after each event.

`repair-cafe-manager` automates this workflow asynchronously in the background:
- **Non-Blocking Session Close:** When an organiser clicks **Finalise & Redact Session** on `/frontdesk` (even if the venue Wi-Fi was temporarily offline and syncs later), a 2nd Gen Firestore Cloud Function (`onSessionFinalizedRepairMonitor`) wakes up asynchronously and submits eligible repairs to `repairmonitor.org`.
- **Write-Only Google Cloud Secret Manager Storage:** Your RepairMonitor username and password are stored natively in **Google Cloud Secret Manager** (`repairmonitor-credentials`), never in Firestore or source control, and passwords are never returned to the browser.
- **\$0.00/Month Free Tier Preserved:** Whenever you save or rotate credentials in the Web UI, superseded secret versions are automatically destroyed so active secret versions remain at **1** (well inside Google Cloud's **6 free active secret versions** and **10,000 free access operations** per month).
- **Server-Verified Deduplication:** Before posting any item, the shim queries RepairMonitor's read-only JSON:API (`/en/jsonapi/node/repair`) for your café and session date so retries never create duplicate entries.
- **UK GDPR Compliance:** Submissions run *after* visitor names and phone numbers have been scrubbed to `[REDACTED]`, and RepairMonitor receives zero customer PII.

---

## 2. Step 1: Register for a RepairMonitor.org Account

Before enabling automated submissions, your Repair Café must have an active RepairMonitor account linked to its café profile:

1. Visit **[https://www.repairmonitor.org/en](https://www.repairmonitor.org/en)** (or contact the **Repair Café International Foundation** if your Repair Café is newly registered).
2. Request or activate your Repair Café login credentials (username and password).
3. Sign in manually once in your browser at **[https://www.repairmonitor.org/en/user/login](https://www.repairmonitor.org/en/user/login)** and open **[https://www.repairmonitor.org/en/node/add/repair](https://www.repairmonitor.org/en/node/add/repair)**:
   - Confirm that the **Add new repair** form loads (rather than *Access denied*).
   - Note the 4-digit café prefix shown next to **Ref. number** (for example, `0435_2026_1204_` indicates Café `#0435`). The app will discover this prefix automatically when you verify your credentials in Step 4.

---

## 3. Step 2: Enable Secret Manager & Grant IAM Permissions (`gcloud`)

Because organisers set and rotate RepairMonitor credentials directly from the `/reports` Web UI without redeploying Cloud Functions, the 2nd Gen Cloud Functions runtime service account (`<PROJECT_NUMBER>-compute@developer.gserviceaccount.com`) needs permission to read, write, and destroy versions of the `repairmonitor-credentials` secret in **Google Cloud Secret Manager**.

Run the following commands in your local terminal (replacing `YOUR_PROJECT_ID` with your Firebase project ID from `.firebaserc` or `.env`):

```bash
# 1. Set your Firebase / Google Cloud Project ID
export PROJECT_ID="YOUR_PROJECT_ID"

# 2. Look up your numeric Google Cloud Project Number
export PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format="value(projectNumber)")
echo "Project Number: $PROJECT_NUMBER"

# 3. Enable the Google Cloud Secret Manager API
gcloud services enable secretmanager.googleapis.com --project="$PROJECT_ID"

# 4. Grant Secret Manager Admin to the 2nd Gen Cloud Functions runtime service account
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role="roles/secretmanager.admin"
```

<details>
<summary><strong>Alternative: Configuring the API &amp; IAM Role in the Google Cloud Console (Browser UI)</strong></summary>

1. **Enable the Secret Manager API:**
   - Open the **[Secret Manager API Library page](https://console.cloud.google.com/apis/library/secretmanager.googleapis.com)**.
   - Confirm your Firebase project is selected in the top bar and click **Enable** (if it says **Manage**, it is already enabled).
2. **Grant the IAM Role:**
   - Open the **[Google Cloud IAM Console](https://console.cloud.google.com/iam-admin/iam)**.
   - Locate `<PROJECT_NUMBER>-compute@developer.gserviceaccount.com` (*Compute Engine default service account*). If not visible, tick **Include Google-provided role grants** in the top-right of the table.
   - Click the **Pencil icon (Edit principal)** $\rightarrow$ **+ Add another role**.
   - Filter for **`Secret Manager Admin`** (`roles/secretmanager.admin`), select it, and click **Save**.
</details>

---

## 4. Step 3: Deploy Updated Cloud Functions & Frontend

Build and deploy both the frontend PWA and the new Cloud Functions from your project root:

```bash
# 1. Build frontend and Cloud Functions
npm run build
cd functions && npm run build && cd ..

# 2. Deploy to Firebase Hosting and Cloud Functions
firebase deploy --only functions,hosting
```

---

## 5. Step 4: Populate & Verify Credentials in the Web UI (`/reports`)

1. Open your deployed Repair Café app and sign in with an authorised **Organiser Google Account** (on `/frontdesk` or `/reports`).
2. Navigate to **Reports** (`/reports`) and locate the **RepairMonitor.org Automated Submissions** card above the *Monthly Session Archive* table.
3. Click **Configure Credentials**:
   - Enter your **RepairMonitor Username** (e.g., `Sutton Repair Cafe`).
   - Enter your **RepairMonitor Password**.
   - Keep **Submission Mode After Saving** set to **`Save Draft (Recommended first — lands in Outstanding Repairs queue)`**.
4. Click **Verify & Save to Secret Manager**:
   - The backend Cloud Function performs a **read-only login check** against `repairmonitor.org/en/user/login` and confirms access to `/en/node/add/repair` (submitting zero repair forms).
   - Once verified, it saves your credentials to Google Cloud Secret Manager and displays your discovered café badge (e.g., `Connected: Sutton Repair Cafe (Café #0435)`).
5. Anytime you rotate your password on `repairmonitor.org` in the future, open **Manage Credentials** in `/reports` and save the new password—changes take effect immediately with zero CLI commands or redeployments.

---

## 6. Recommended Safe Rollout Workflow

Because `repairmonitor.org` operates a single live global database without a separate staging server, follow this progressive rollout sequence:

1. **Pre-Flight Dry-Run on a Past Session:**
   - In the *Monthly Session Archive* table on `/reports`, click **Dry-Run** on an official finalised session.
   - This authenticates against `repairmonitor.org`, checks JSON:API deduplication, resolves live product/brand autocomplete terms, runs 100% of client-side form validation, and halts **strictly before** sending any `POST` request.
2. **First Live Session in `Save Draft` Mode:**
   - Leave **Auto-Sync Mode** set to **`Save Draft (Outstanding Repairs Queue)`** for your next Repair Café session.
   - When the session is finalised, eligible items are submitted with `op = "Save draft"`, placing them in your café's private **Outstanding repairs** list (`https://www.repairmonitor.org/en/repairs`) rather than published statistics.
   - Log into `repairmonitor.org` to visually inspect the draft entries and click *Complete repair* (or delete any unwanted test draft).
3. **Promote to `Complete Repair` Mode:**
   - Once satisfied, switch the **Auto-Sync Mode** dropdown on `/reports` to **`Complete Repair (Publish Live)`**. Future finalised official sessions will publish directly to your **Completed repairs** list (`/en/repairs/closed`).

### How Special Items & Edge Cases Are Handled Automatically
- **Test / Training Sessions (`isTest: true`):** Unconditionally blocked from live submission.
- **Taken Home Items (`TAKEN_HOME`):** Deferred when the session closes (`Deferred`). As soon as an organiser resolves the item's final outcome (`FIXED`, `PARTIAL`, `ADVICE_GIVEN`, or `UNFIXABLE`) on the Front Desk **Taken Home** tab, that single item is automatically synced in the background.
- **PAT 1 Quarantined Appliances (`DANGER_DO_NOT_ENERGIZE`):** Included as unfixable (`No way to fix the product`) with the PAT tester's safety notes.
- **Walk-Away Registrations (`REGISTERED` / `WAITING_*` with no repair attempt):** Automatically skipped.

---

## 7. Historical Session Backfill CLI (`sync-repairmonitor`)

To inspect sync states or backfill historical finalised sessions from your terminal using Application Default Credentials (`gcloud auth application-default login` or `GOOGLE_APPLICATION_CREDENTIALS`):

```bash
# 1. List all sessions in Firestore and their current RepairMonitor sync counts
npm run sync-repairmonitor -- --list

# 2. Run a read-only pre-flight Dry-Run for a single historical session (default; zero POSTs)
npm run sync-repairmonitor -- --session 20241012-yourspace --dry-run

# 3. Submit a single historical session as Drafts first
npm run sync-repairmonitor -- --session 20241012-yourspace --confirm --mode SAVE_DRAFT

# 4. Submit a single historical session as Completed Repairs
npm run sync-repairmonitor -- --session 20241012-yourspace --confirm --mode COMPLETE_REPAIR

# 5. Retry only failed items in a session
npm run sync-repairmonitor -- --session 20241012-yourspace --confirm --mode COMPLETE_REPAIR --retry-failed

# 6. Backfill all official finalised sessions chronologically (skips already-synced reference numbers)
npm run sync-repairmonitor -- --all --confirm --mode COMPLETE_REPAIR
```

---

## 8. Troubleshooting

- **`Secret Manager permission denied (HTTP 403)`:** Verify that `secretmanager.googleapis.com` is enabled on your Firebase project and that `<PROJECT_NUMBER>-compute@developer.gserviceaccount.com` holds `roles/secretmanager.admin` (see Section 3). IAM bindings can take up to 60 seconds to propagate.
- **`RepairMonitor login failed`:** Confirm the username and password by logging in manually at `https://www.repairmonitor.org/en/user/login`. Note that RepairMonitor usernames are often the Repair Café name with spaces (e.g., `Sutton Repair Cafe`) rather than an email address.
- **`Partial Failure / Failed (N)` on a session row:** Hover over the red `Failed (N)` badge on `/reports` to view the validation error, then click **Retry Failed** to re-attempt only the failed items without duplicating already-synced items.
