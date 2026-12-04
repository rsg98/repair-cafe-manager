/**
 * @file functions/src/repairMonitorSecrets.ts
 *
 * Zero-dependency Google Cloud Secret Manager v1 REST API client for storing,
 * rotating, reading, and destroying RepairMonitor.org credentials from the Web UI.
 *
 * Free Tier Guardrail ($0.00/month):
 * Stores `{ username, password }` as a single JSON secret (`repairmonitor-credentials`)
 * and immediately destroys superseded secret versions whenever credentials are updated,
 * keeping active secret versions permanently <= 1 (within GCP's 6 free versions/month).
 */

import { getApp } from "firebase-admin/app";

export const REPAIRMONITOR_SECRET_ID = "repairmonitor-credentials";

export interface StoredRepairMonitorCredentials {
  username: string;
  password: string;
}

export interface SecretManagerRuntimeOptions {
  fetchImpl?: typeof fetch;
  projectId?: string;
  getAccessToken?: () => Promise<string>;
}

interface MetadataTokenResponse {
  access_token?: string;
}

interface SecretVersionListResponse {
  versions?: Array<{
    name?: string;
    state?: string;
  }>;
}

interface AddSecretVersionResponse {
  name?: string;
}

interface AccessSecretVersionResponse {
  payload?: {
    data?: string;
  };
}

/**
 * Resolves the active Google Cloud / Firebase project ID from Admin SDK config,
 * environment variables, or the Cloud Run / GCE metadata server.
 */
export async function resolveGcpProjectId(
  fetchImpl: typeof fetch = fetch,
  overrideProjectId?: string
): Promise<string> {
  if (overrideProjectId && overrideProjectId.trim()) {
    return overrideProjectId.trim();
  }

  try {
    const appProjectId = getApp().options.projectId;
    if (appProjectId && appProjectId.trim()) {
      return appProjectId.trim();
    }
  } catch {
    // Default app may not specify explicit projectId option
  }

  const envProject =
    process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.FIREBASE_CONFIG_PROJECT_ID;
  if (envProject && envProject.trim()) {
    return envProject.trim();
  }

  // Parse FIREBASE_CONFIG JSON string injected into Cloud Functions if present
  if (process.env.FIREBASE_CONFIG && process.env.FIREBASE_CONFIG.startsWith("{")) {
    try {
      const parsed = JSON.parse(process.env.FIREBASE_CONFIG) as { projectId?: string };
      if (parsed.projectId && parsed.projectId.trim()) {
        return parsed.projectId.trim();
      }
    } catch {
      // Ignore malformed FIREBASE_CONFIG
    }
  }

  // Final fallback: query GCP Compute Metadata server
  const res = await fetchImpl(
    "http://metadata.google.internal/computeMetadata/v1/project/project-id",
    { headers: { "Metadata-Flavor": "Google" } }
  );
  if (res.ok) {
    const text = (await res.text()).trim();
    if (text) return text;
  }

  throw new Error(
    "Unable to resolve Google Cloud Project ID for Secret Manager access."
  );
}

/**
 * Obtains a Google OAuth 2.0 bearer token using Firebase Admin Application Default
 * Credentials (local CLI or Cloud Run) with a metadata server fallback.
 */
export async function resolveGcpAccessToken(
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  try {
    const cred = getApp().options.credential;
    if (cred && typeof cred.getAccessToken === "function") {
      const tokenObj = await cred.getAccessToken();
      if (tokenObj?.access_token) {
        return tokenObj.access_token;
      }
    }
  } catch {
    // Fall through to metadata server
  }

  const res = await fetchImpl(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" } }
  );
  if (!res.ok) {
    throw new Error(
      `Failed to acquire Google Cloud access token (HTTP ${res.status}). Ensure Application Default Credentials are configured.`
    );
  }
  const body = (await res.json()) as MetadataTokenResponse;
  if (!body.access_token) {
    throw new Error("Metadata server returned an empty access_token.");
  }
  return body.access_token;
}

function buildSecretManagerError(status: number, bodyText: string): Error {
  if (status === 403) {
    return new Error(
      "Secret Manager permission denied (HTTP 403). Ensure the Secret Manager API is enabled and the Cloud Functions service account has roles/secretmanager.admin (see docs/REPAIRMONITOR_SETUP.md)."
    );
  }
  return new Error(
    `Secret Manager API error (HTTP ${status}): ${bodyText.slice(0, 300)}`
  );
}

/**
 * Creates or updates `repairmonitor-credentials` in Google Cloud Secret Manager and
 * destroys all superseded versions so active secret versions never exceed 1.
 */
export async function saveCredentialsToSecretManager(
  username: string,
  password: string,
  options: SecretManagerRuntimeOptions = {}
): Promise<void> {
  const cleanUser = username.trim();
  const cleanPass = password;
  if (!cleanUser || !cleanPass) {
    throw new Error("Both RepairMonitor username and password are required.");
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const projectId = await resolveGcpProjectId(fetchImpl, options.projectId);
  const token = options.getAccessToken
    ? await options.getAccessToken()
    : await resolveGcpAccessToken(fetchImpl);

  const authHeaders: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  const secretBaseUrl = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/secrets/${REPAIRMONITOR_SECRET_ID}`;

  // 1. Check whether the parent secret resource exists; create it if HTTP 404
  const getSecretRes = await fetchImpl(secretBaseUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });

  if (getSecretRes.status === 404) {
    const createUrl = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/secrets?secretId=${REPAIRMONITOR_SECRET_ID}`;
    const createRes = await fetchImpl(createUrl, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        replication: { automatic: {} },
      }),
    });
    if (!createRes.ok && createRes.status !== 409) {
      throw buildSecretManagerError(createRes.status, await createRes.text());
    }
  } else if (!getSecretRes.ok) {
    throw buildSecretManagerError(getSecretRes.status, await getSecretRes.text());
  }

  // 2. Add the new JSON secret version
  const jsonPayload = JSON.stringify({
    username: cleanUser,
    password: cleanPass,
  });
  const base64Data = Buffer.from(jsonPayload, "utf8").toString("base64");

  const addVersionRes = await fetchImpl(`${secretBaseUrl}:addVersion`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      payload: { data: base64Data },
    }),
  });
  if (!addVersionRes.ok) {
    throw buildSecretManagerError(
      addVersionRes.status,
      await addVersionRes.text()
    );
  }
  const addedVersion = (await addVersionRes.json()) as AddSecretVersionResponse;
  const newVersionName = addedVersion.name || "";

  // 3. Destroy any older ENABLED or DISABLED versions to keep active versions <= 1 ($0.00/month)
  const listRes = await fetchImpl(`${secretBaseUrl}/versions?pageSize=50`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (listRes.ok) {
    const listData = (await listRes.json()) as SecretVersionListResponse;
    for (const ver of listData.versions ?? []) {
      if (
        ver.name &&
        ver.name !== newVersionName &&
        ver.state !== "DESTROYED"
      ) {
        await fetchImpl(
          `https://secretmanager.googleapis.com/v1/${ver.name}:destroy`,
          {
            method: "POST",
            headers: authHeaders,
            body: "{}",
          }
        ).catch(() => {
          // Non-fatal if an older version was already destroyed concurrently
        });
      }
    }
  }
}

/**
 * Reads the latest RepairMonitor credentials from environment overrides (for local
 * CLI testing) or Google Cloud Secret Manager (`versions/latest:access`).
 */
export async function readCredentialsFromSecretManager(
  options: SecretManagerRuntimeOptions = {}
): Promise<StoredRepairMonitorCredentials | null> {
  // Support optional local CLI environment overrides
  const envUser = process.env.REPAIRMONITOR_USERNAME?.trim();
  const envPass = process.env.REPAIRMONITOR_PASSWORD;
  if (envUser && envPass) {
    return { username: envUser, password: envPass };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const projectId = await resolveGcpProjectId(fetchImpl, options.projectId);
  const token = options.getAccessToken
    ? await options.getAccessToken()
    : await resolveGcpAccessToken(fetchImpl);

  const accessUrl = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/secrets/${REPAIRMONITOR_SECRET_ID}/versions/latest:access`;

  const res = await fetchImpl(accessUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 404 || res.status === 400 || res.status === 412) {
    // Secret does not exist yet or all versions have been destroyed
    return null;
  }
  if (!res.ok) {
    throw buildSecretManagerError(res.status, await res.text());
  }

  const data = (await res.json()) as AccessSecretVersionResponse;
  const encoded = data.payload?.data;
  if (!encoded) {
    return null;
  }

  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const parsed = JSON.parse(decoded) as Partial<StoredRepairMonitorCredentials>;
  if (!parsed.username?.trim() || !parsed.password) {
    return null;
  }

  return {
    username: parsed.username.trim(),
    password: parsed.password,
  };
}

/**
 * Destroys all non-destroyed versions of `repairmonitor-credentials` in Secret Manager.
 */
export async function deleteCredentialsFromSecretManager(
  options: SecretManagerRuntimeOptions = {}
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const projectId = await resolveGcpProjectId(fetchImpl, options.projectId);
  const token = options.getAccessToken
    ? await options.getAccessToken()
    : await resolveGcpAccessToken(fetchImpl);

  const secretBaseUrl = `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/secrets/${REPAIRMONITOR_SECRET_ID}`;

  const listRes = await fetchImpl(`${secretBaseUrl}/versions?pageSize=50`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });

  if (listRes.status === 404) {
    return;
  }
  if (!listRes.ok) {
    throw buildSecretManagerError(listRes.status, await listRes.text());
  }

  const listData = (await listRes.json()) as SecretVersionListResponse;
  for (const ver of listData.versions ?? []) {
    if (ver.name && ver.state !== "DESTROYED") {
      const destroyRes = await fetchImpl(
        `https://secretmanager.googleapis.com/v1/${ver.name}:destroy`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        }
      );
      if (!destroyRes.ok && destroyRes.status !== 400 && destroyRes.status !== 404) {
        throw buildSecretManagerError(
          destroyRes.status,
          await destroyRes.text()
        );
      }
    }
  }
}
