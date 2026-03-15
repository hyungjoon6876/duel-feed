export const SUPPORTED_JOB_VERSIONS = [1] as const;

export function isSupportedJobVersion(version: number): version is (typeof SUPPORTED_JOB_VERSIONS)[number] {
  return SUPPORTED_JOB_VERSIONS.includes(version as (typeof SUPPORTED_JOB_VERSIONS)[number]);
}
