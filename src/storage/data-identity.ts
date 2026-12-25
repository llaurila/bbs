import type { S3Client } from "@aws-sdk/client-s3";

// Resolve only location settings, not credentials. An explicit endpoint takes
// precedence over the SDK's service/profile/environment endpoint provider.
export async function dataIdentity(
  client: S3Client,
  bucket: string,
  root: string,
) {
  const config = client.config;
  const explicit = await config.endpoint?.();
  const endpoint = explicit
    ? [explicit.protocol, explicit.hostname, explicit.port, explicit.path]
    : await config.serviceConfiguredEndpoint?.();
  return JSON.stringify([
    bucket,
    root,
    await config.region(),
    endpoint,
    Boolean(config.forcePathStyle),
  ]);
}
