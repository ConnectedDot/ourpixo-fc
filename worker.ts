interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DRIVE_ROOT_FOLDER_ID?: string;
  GOOGLE_CLIENT_EMAIL?: string;
  GOOGLE_PRIVATE_KEY?: string;
  GOOGLE_PRIVATE_KEY_BASE64?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
}

interface ServiceAccount {
  client_email?: string;
  private_key?: string;
}

interface DriveFile {
  id: string;
  name: string;
  mimeType?: string;
  iconLink?: string;
  thumbnailLink?: string;
  webViewLink?: string;
}

interface DriveFileList {
  files?: DriveFile[];
  nextPageToken?: string;
}

const driveScope = "https://www.googleapis.com/auth/drive.readonly";
let cachedToken: { value: string; expiresAt: number } | undefined;

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function readCredentials(env: Env): { email: string; privateKey: string } {
  let credentials: ServiceAccount = {};
  if (env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
    credentials = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON.trim()) as ServiceAccount;
  }

  const email = (credentials.client_email || env.GOOGLE_CLIENT_EMAIL || "").trim();
  let privateKey = (credentials.private_key || env.GOOGLE_PRIVATE_KEY || "")
    .replace(/^['"]|['"]$/g, "")
    .replace(/\\n/g, "\n")
    .replace(/\r/g, "")
    .trim();

  if (!privateKey && env.GOOGLE_PRIVATE_KEY_BASE64) {
    privateKey = atob(env.GOOGLE_PRIVATE_KEY_BASE64.trim());
  }
  if (!email) throw new Error("Missing GOOGLE_CLIENT_EMAIL");
  if (
    !privateKey.includes("-----BEGIN PRIVATE KEY-----") ||
    !privateKey.includes("-----END PRIVATE KEY-----")
  ) {
    throw new Error("GOOGLE_PRIVATE_KEY is not a valid PEM private key");
  }
  return { email, privateKey };
}

async function getAccessToken(env: Env): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;

  const { email, privateKey } = readCredentials(env);
  const encodedKey = privateKey
    .replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const keyBytes = Uint8Array.from(atob(encodedKey), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const now = Math.floor(Date.now() / 1000);
  const assertionHeader = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const assertionClaims = base64Url(
    JSON.stringify({
      iss: email,
      scope: driveScope,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const unsignedAssertion = `${assertionHeader}.${assertionClaims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsignedAssertion),
  );
  const assertion = `${unsignedAssertion}.${base64Url(new Uint8Array(signature))}`;
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  const tokenBody = (await tokenResponse.json()) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
  };
  if (!tokenResponse.ok || !tokenBody.access_token) {
    throw new Error(tokenBody.error_description || "Google authentication failed");
  }

  cachedToken = {
    value: tokenBody.access_token,
    expiresAt: Date.now() + (tokenBody.expires_in || 3600) * 1000,
  };
  return cachedToken.value;
}

async function driveRequest<T>(env: Env, path: string, params?: URLSearchParams): Promise<T> {
  const url = new URL(`https://www.googleapis.com/drive/v3/${path}`);
  if (params) url.search = params.toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${await getAccessToken(env)}` },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new Error(body.error?.message || `Google Drive request failed: ${response.status}`);
  }
  return (await response.json()) as T;
}

async function listDrive(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const folderId = (url.searchParams.get("folderId") || env.DRIVE_ROOT_FOLDER_ID || "").trim();
  if (!folderId) {
    return Response.json(
      { error: "Missing folderId: configure DRIVE_ROOT_FOLDER_ID in the Worker runtime environment" },
      { status: 400 },
    );
  }

  const requestedPageSize = Number(url.searchParams.get("pageSize") || 100);
  const pageSize = Number.isFinite(requestedPageSize)
    ? Math.min(Math.max(Math.floor(requestedPageSize), 1), 1000)
    : 100;
  const pageToken = url.searchParams.get("pageToken");
  const folderQuery = `'${folderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const fileQuery = `'${folderId}' in parents and mimeType contains 'image/' and trashed=false`;
  const [folderData, fileData] = await Promise.all([
    driveRequest<DriveFileList>(
      env,
      "files",
      new URLSearchParams({
        q: folderQuery,
        fields: "files(id,name,iconLink)",
      }),
    ),
    driveRequest<DriveFileList>(
      env,
      "files",
      new URLSearchParams({
        q: fileQuery,
        orderBy: "createdTime desc",
        pageSize: String(pageSize),
        fields: "nextPageToken,files(id,name,mimeType,thumbnailLink,webViewLink,createdTime)",
        ...(pageToken ? { pageToken } : {}),
      }),
    ),
  ]);

  let totalCount = 0;
  if (!pageToken) {
    const countData = await driveRequest<DriveFileList>(
      env,
      "files",
      new URLSearchParams({
        q: fileQuery,
        fields: "files(id)",
        pageSize: "1000",
      }),
    );
    totalCount = countData.files?.length || 0;
  }

  const folders = (folderData.files || []).map((folder) => ({
    id: folder.id,
    name: folder.name,
    icon: folder.iconLink || null,
  }));
  const files = (fileData.files || []).map((file) => ({
    id: file.id,
    name: file.name,
    mimeType: file.mimeType || "image/jpeg",
    thumb: file.thumbnailLink?.replace(/=s\d+$/, "=s600") || null,
    highResThumb: file.thumbnailLink?.replace(/=s\d+$/, "=s2000") || null,
    viewUrl: `/api/drive/image?id=${encodeURIComponent(file.id)}`,
    downloadUrl: file.webViewLink,
  }));

  return Response.json(
    {
      folderId,
      folders,
      files,
      totalCount,
      nextPageToken: fileData.nextPageToken || null,
    },
    { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=300" } },
  );
}

function fileId(request: Request): string {
  return new URL(request.url).searchParams.get("id")?.trim() || "";
}

async function imageResponse(request: Request, env: Env, thumbnail: boolean): Promise<Response> {
  const id = fileId(request);
  if (!id) return new Response("Missing id", { status: 400 });

  const token = await getAccessToken(env);
  const metadata = await driveRequest<DriveFile>(
    env,
    `files/${encodeURIComponent(id)}`,
    new URLSearchParams({ fields: "name,mimeType,thumbnailLink" }),
  );
  let image: Response | undefined;

  if (thumbnail && metadata.thumbnailLink) {
    const requestedWidth = Number(new URL(request.url).searchParams.get("w") || 350);
    const width = Number.isFinite(requestedWidth)
      ? Math.min(Math.max(Math.floor(requestedWidth), 1), 2000)
      : 350;
    const thumbnailUrl = metadata.thumbnailLink.replace(/=s\d+$/, `=s${width}`);
    const thumbnailResponse = await fetch(thumbnailUrl);
    if (thumbnailResponse.ok) image = thumbnailResponse;
  }

  if (!image) {
    image = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  }
  if (!image.ok) {
    throw new Error(`Google Drive image request failed: ${image.status}`);
  }

  const headers = new Headers({
    "Content-Type": image.headers.get("Content-Type") || metadata.mimeType || "image/jpeg",
    "Cache-Control": thumbnail
      ? "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000"
      : "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
  });
  if (!thumbnail && new URL(request.url).searchParams.get("download") === "true") {
    const safeName = (metadata.name || "faith-city-media.jpg").replace(/[^\x20-\x7E]|["\\]/g, "_");
    headers.set("Content-Disposition", `attachment; filename="${safeName}"`);
  }
  return new Response(image.body, { headers });
}

function errorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : "Server error";
  console.error("Drive API request failed:", message);
  return Response.json({ error: message }, { status: 500 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "GET") {
        return Response.json({ error: "Method not allowed" }, { status: 405 });
      }
      try {
        if (url.pathname === "/api/drive/list") return await listDrive(request, env);
        if (url.pathname === "/api/drive/image") return await imageResponse(request, env, false);
        if (url.pathname === "/api/drive/thumb") return await imageResponse(request, env, true);
        return Response.json({ error: "Not found" }, { status: 404 });
      } catch (error) {
        return errorResponse(error);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
