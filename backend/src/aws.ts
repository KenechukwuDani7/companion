/**
 * AWS credentials.
 *
 * On Cloud Run: workload identity federation. The metadata server gives this service account a
 * Google-signed ID token, and AWS STS swaps it for temporary credentials of AWS_ROLE_ARN.
 * No AWS keys are stored anywhere.
 *
 * Locally: the default AWS credential chain (env vars, ~/.aws).
 */
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { fromWebToken } from "@aws-sdk/credential-providers";
import type { AwsCredentialIdentityProvider } from "@aws-sdk/types";

const METADATA_IDENTITY =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

export function federatedCredentials(roleArn: string, audience: string): AwsCredentialIdentityProvider {
  return async () => {
    const r = await fetch(`${METADATA_IDENTITY}?audience=${encodeURIComponent(audience)}&format=full`, {
      headers: { "Metadata-Flavor": "Google" },
    });
    if (!r.ok) throw new Error(`metadata identity token: HTTP ${r.status}`);
    const webIdentityToken = await r.text();
    return fromWebToken({ roleArn, webIdentityToken, roleSessionName: "companion-cloud-run", durationSeconds: 3600 })();
  };
}

export function awsCredentials(env: NodeJS.ProcessEnv = process.env): AwsCredentialIdentityProvider | undefined {
  const roleArn = env.AWS_ROLE_ARN;
  if (!roleArn) return undefined; // default chain
  return federatedCredentials(roleArn, env.AWS_FEDERATION_AUDIENCE ?? "companion-aws");
}

/** Startup check: which AWS identity we end up as. Free, needs no permissions. Never throws. */
export async function awsIdentity(region: string, credentials?: AwsCredentialIdentityProvider): Promise<{ ok: true; arn: string } | { ok: false; error: string }> {
  try {
    const r = await new STSClient({ region, credentials }).send(new GetCallerIdentityCommand({}));
    return { ok: true, arn: r.Arn ?? "unknown" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
  }
}

export function chatClient(region: string, credentials = awsCredentials()): BedrockRuntimeClient {
  return new BedrockRuntimeClient({ region, credentials, maxAttempts: 3 });
}
