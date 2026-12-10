import { copyFile, mkdir } from 'node:fs/promises';

const source = new URL('../vendor/ferrovyn-rpc/', import.meta.url);
const destination = new URL('../dist/', import.meta.url);
await mkdir(destination, { recursive: true });
await Promise.all([
  copyFile(new URL('index.js', source), new URL('rpc.mjs', destination)),
  copyFile(new URL('LICENSE', source), new URL('rpc-LICENSE', destination)),
]);
