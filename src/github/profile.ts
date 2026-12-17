// The GitHub investigation profile only exists once an immutable image digest is resolved.
import type { ExecutionProfile } from "../domain.js";
import { InfrastructureFailure } from "../execution/docker/args.js";
import type { ImageIdentityProvenance } from "../execution/docker/cli.js";
import { DEFAULT_GITHUB_PROFILE } from "./incident.js";

/**
 * The Mission 002 runner image. A tag is only a lookup key here: the digest it resolves to is the
 * identity that reaches the profile, and a tag that cannot be resolved is a hard failure.
 */
export const DEFAULT_RUNNER_IMAGE = "gatekeeper-vitest-runner:2.0.0";

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

export type DigestResolver = (imageReference: string) => Promise<string>;

export interface ResolvedGitHubProfile {
  readonly profile: ExecutionProfile;
  readonly imageReference: string;
  readonly digest: string;
  /** Whether the digest is a registry manifest digest or a local image ID. Never conflated. */
  readonly provenance: ImageIdentityProvenance;
}

/**
 * Resolves the tag to its immutable digest and returns the profile that carries it.
 * There is deliberately no fallback: without a digest the caller cannot plan an execution, and a
 * profile with `container: null` would let the Docker adapter report `image_digest: skipped`.
 */
export async function resolveGitHubProfile(
  imageReference: string,
  resolveDigest: DigestResolver,
  provenance: ImageIdentityProvenance = "local-image-id"
): Promise<ResolvedGitHubProfile> {
  let digest: string;
  try {
    digest = await resolveDigest(imageReference);
  } catch (error) {
    throw new InfrastructureFailure(
      `cannot resolve an immutable digest for '${imageReference}'; refusing to plan an investigation without one`,
      error instanceof Error ? error.message : String(error)
    );
  }
  if (!DIGEST_PATTERN.test(digest)) {
    throw new InfrastructureFailure(
      `'${imageReference}' resolved to '${digest}', which is not an immutable sha256 digest`
    );
  }
  return {
    profile: { ...DEFAULT_GITHUB_PROFILE, container: { reference: imageReference, digest } },
    imageReference,
    digest,
    provenance: provenance ?? "local-image-id"
  };
}
