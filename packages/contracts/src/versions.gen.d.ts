// Stands in for src/versions.gen.ts until it is generated (ADR-0055 item 7). TypeScript reads the
// generated file when it is there and this one only when it is not, so an editor or a bare `tsc`
// names what to do instead of a module it can't find. Never put versions here.

/** Contract versions are not generated yet: run `npm run contracts:versions`. */
interface VersionsMissing_RunNpmRunContractsVersions {
  readonly 'versions.gen.ts is missing: run npm run contracts:versions': never;
}
/** Contract versions are not generated yet: run `npm run contracts:versions`. */
export declare const VERSIONS: VersionsMissing_RunNpmRunContractsVersions;
/** Contract versions are not generated yet: run `npm run contracts:versions`. */
export declare const MINORS: VersionsMissing_RunNpmRunContractsVersions;
