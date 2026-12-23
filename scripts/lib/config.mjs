import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = "0.1.0";

// Placeholder until the neutral organisation and domain are chosen.
// `.invalid` is reserved (RFC 2606) and can never resolve.
export const SCHEMA_BASE_URL = "https://schema.invalid/";

export const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
