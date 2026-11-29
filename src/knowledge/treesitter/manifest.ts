/**
 * Pinned Tree-sitter runtime and grammars (ADR-019). Downloaded on first use from the npm registry,
 * checked against the registry's published SHA-512 integrity, and each extracted file against its
 * SHA-256 below. Changing a pin is a code change, reviewed like any other: bump `REVISION` so every
 * project re-indexes with the new parsers.
 */
export const REVISION = 1;
export const REGISTRY = 'https://registry.npmjs.org';

export interface PinnedFile {
  /** Path inside the package tarball, under `package/`. */
  from: string;
  /** File name in the cache directory. */
  to: string;
  sha256: string;
}

export interface PinnedPackage {
  name: string;
  version: string;
  /** npm `dist.integrity` of the tarball. */
  integrity: string;
  files: PinnedFile[];
}

export const PACKAGES: readonly PinnedPackage[] = [
  {
    name: 'web-tree-sitter',
    version: '0.27.2',
    integrity: 'sha512-ZRo86GKI4aOSBAqOrPmCtriExI3xIzu1sNw/V6v3b4QGxrEmO19FGwbMNdyhw3MJLAZIw0xAV0oSpqX361eAyQ==',
    files: [
      // Cached as .mjs: the cache directory has no package.json declaring "type": "module".
      { from: 'web-tree-sitter.js', to: 'web-tree-sitter.mjs', sha256: '44626cc32a7b6878a10be084b58b471d9c47c1e2082cd5a5e34c8a41431f0c2d' },
      // Referenced by the runtime's sourceMappingURL; tooling that follows it (test runners, --enable-source-maps) finds it.
      { from: 'web-tree-sitter.js.map', to: 'web-tree-sitter.js.map', sha256: 'c34b375426103389cede93d150908d7ee37ca034798076a08ad2c3a8ff9c89b9' },
      { from: 'web-tree-sitter.wasm', to: 'web-tree-sitter.wasm', sha256: '488beeff7adb7fd7e21e97cc29a43dc6d031977755eda892d6d96c7f456cfdec' },
      { from: 'LICENSE', to: 'LICENSE.web-tree-sitter', sha256: 'c5cfb43042b6b72045f4ba997834d0a7786d2793d91680868b5815b39f14fc78' },
    ],
  },
  {
    name: 'tree-sitter-typescript',
    version: '0.23.2',
    integrity: 'sha512-e04JUUKxTT53/x3Uq1zIL45DoYKVfHH4CZqwgZhPg5qYROl5nQjV+85ruFzFGZxu+QeFVbRTPDRnqL9UbU4VeA==',
    files: [
      { from: 'tree-sitter-typescript.wasm', to: 'tree-sitter-typescript.wasm', sha256: '778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d' },
      { from: 'tree-sitter-tsx.wasm', to: 'tree-sitter-tsx.wasm', sha256: '79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8' },
      { from: 'LICENSE', to: 'LICENSE.tree-sitter-typescript', sha256: '49bf33cf78ef5897e4e161ce1517df7de1ae5042a65b6bcfd44401e0fc606559' },
    ],
  },
  {
    name: 'tree-sitter-javascript',
    version: '0.25.0',
    integrity: 'sha512-1fCbmzAskZkxcZzN41sFZ2br2iqTYP3tKls1b/HKGNPQUVOpsUxpmGxdN/wMqAk3jYZnYBR1dd/y/0avMeU7dw==',
    files: [
      { from: 'tree-sitter-javascript.wasm', to: 'tree-sitter-javascript.wasm', sha256: '5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240' },
      { from: 'LICENSE', to: 'LICENSE.tree-sitter-javascript', sha256: '2e0110e07abef7c2548b26ec9d6969775617ca539a0dc8dbeeb14d6452c711d1' },
    ],
  },
  {
    name: 'tree-sitter-python',
    version: '0.25.0',
    integrity: 'sha512-eCmJx6zQa35GxaCtQD+wXHOhYqBxEL+bp71W/s3fcDMu06MrtzkVXR437dRrCrbrDbyLuUDJpAgycs7ncngLXw==',
    files: [
      { from: 'tree-sitter-python.wasm', to: 'tree-sitter-python.wasm', sha256: '16108b50df4ee9a30168794252ab55e7c93bfc5765d7fa0aa3e335752c515f47' },
      { from: 'LICENSE', to: 'LICENSE.tree-sitter-python', sha256: 'd724405ce238a22c0d35769c5a36b386ad5958192efe8bbb304fb2896254575f' },
    ],
  },
];

/** Tarball URL of a pinned package (unscoped names only). */
export const tarballUrl = (p: PinnedPackage): string => `${REGISTRY}/${p.name}/-/${p.name}-${p.version}.tgz`;
