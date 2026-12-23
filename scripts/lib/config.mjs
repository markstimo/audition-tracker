import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = "0.1.0";

// Placeholder until the neutral organisation and domain are chosen.
// `.invalid` is reserved (RFC 2606) and can never resolve.
export const SCHEMA_BASE_URL = "https://schema.invalid/";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

// Freshness warnings (W801, W802). Time-dependent checks stay warnings so an
// untouched repository does not turn red by itself.
export const STALE_WITH_UPCOMING_DAYS = 30;
export const STALE_OTHERWISE_DAYS = 180;
export const DEADLINE_SOON_DAYS = 14;

export const MAX_DATA_FILE_BYTES = 64 * 1024;

export const ADVISORY_WARNINGS = new Set(["W804", "W806", "W807", "W808"]);

export const EXAMPLE_HOSTS = new Set(["example.org", "example.com", "example.net"]);

// Hosts that many unrelated sites share. A prefix on one of these must include
// a path, or it would allow every site on the host.
export const SHARED_HOSTS = new Set([
  "sites.google.com",
  "docs.google.com",
  "drive.google.com",
  "github.io",
  "www.google.com",
]);
