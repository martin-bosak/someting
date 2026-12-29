import { z } from "zod";

// Compose passes unset optional vars as "" (`${FOO:-}`). Zod's `.optional()`
// only accepts undefined, so blank strings must be treated as missing.
const blankToUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema);

const optionalNonEmpty = (schema: z.ZodString) => blankToUndefined(schema.optional());

const isTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  ADMIN_USERNAME: z.string().min(1).default("admin"),
  ADMIN_PASSWORD: z.string().min(12),
  SESSION_SECRET: blankToUndefined(z.string().min(32).optional()),
  HOSTING_ROOT: z.string().min(1).default("/srv/hosting"),
  CREATE_SITE_SCRIPT: z.string().min(1).default("/srv/hosting/bin/create-site.sh"),
  DEPLOY_SCRIPT: z.string().min(1).default("/srv/hosting/bin/deploy-site.sh"),
  WEDOS_WAPI_USER: z.string().optional(),
  WEDOS_WAPI_PASSWORD: z.string().optional(),
  WEDOS_A_RECORD_IP: z.string().optional(),
  // "Identifier" and "Secret key" from the Active24 customer center; they
  // authenticate against rest.active24.cz (not api.active24.com, which wants a
  // Bearer token and rejects this pair with TOKEN_INVALID).
  ACTIVE24_API_ID: z.string().optional(),
  ACTIVE24_API_SECRET: z.string().optional(),
  ACTIVE24_API_BASE: optionalNonEmpty(z.string().url()),
  ACTIVE24_A_RECORD_IP: z.string().optional(),
  GITHUB_WEBHOOK_SECRET: optionalNonEmpty(z.string().min(16)),
  ALERT_WEBHOOK_URL: optionalNonEmpty(z.string().url()),
  BACKUP_DIR: z.string().min(1).default("/srv/hosting/backups"),
  // Containers attached to every site's own network (see ensureSiteNetworks).
  CADDY_CONTAINER: z.string().min(1).default("hosting-caddy"),
  POSTGRES_CONTAINER: z.string().min(1).default("someting-postgres-1"),
  MANAGEMENT_HOST: z.string().min(1).default("localhost"),
  // IANA zone the Monitoring page uses to cut database activity into calendar days.
  MONITORING_TIMEZONE: blankToUndefined(
    z.string().refine(isTimeZone, "must be an IANA time zone, e.g. Europe/Prague").default("Europe/Prague"),
  ),
});

export const config = envSchema.parse(process.env);
