
const DEFAULT_BASE_URL = "https://3.25.132.153";

export const BASE_URL = (
  process.env.EXPO_PUBLIC_BASE_URL || DEFAULT_BASE_URL
).replace(/\/+$/, "");

const configuredApiUrl = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, "") || BASE_URL;

export const API_URL = configuredApiUrl.endsWith("/api/v1")
  ? configuredApiUrl
  : `${configuredApiUrl}/api/v1`;
